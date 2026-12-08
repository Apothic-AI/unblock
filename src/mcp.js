import { filerPid, laneIdentity } from './origin-process.js'
import http from 'node:http'
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import readline from 'node:readline'

import { daemonRoot } from './config.js'
import { ONLY_YOU_REASONS, REMOVED_FIELD_EDITS, removedFieldEditsMessage } from './schema.js'
import { register, watcher } from '../hooks/lib.js'

const PROTOCOL_VERSION = '2025-06-18'
const SERVER_INFO = { name: 'unblock', version: '0.1.0' }
const HOST = '127.0.0.1'
/**
 * The directory this module was loaded from, read once.
 *
 * `origin()` records the filer's cwd, and this module is also loaded by the
 * daemon, which moves its own cwd off the launch directory after startup
 * (swarm-80z). Reading it lazily would make an ask filed over the daemon's
 * `/mcp` transport claim the state dir as its origin — a value that also decides
 * the queue's project grouping. Captured here it is the launch directory, which
 * is what it has always been.
 */
const LOADED_CWD = process.cwd()
/** Start the daemon from the configured canonical checkout when there is one. */
function daemonPath() {
  const root = daemonRoot()
  return root ? join(root, 'src', 'daemon.js') : join(dirname(fileURLToPath(import.meta.url)), 'daemon.js')
}

function stateDir() {
  return (
    process.env.UNBLOCK_STATE_DIR ||
    join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'unblock')
  )
}

function configuredPort() {
  try {
    return JSON.parse(readFileSync(join(stateDir(), 'daemon.json'), 'utf8')).port
  } catch {
    return Number(process.env.UNBLOCK_PORT || 4488)
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Where to send the human for one ask.
 *
 * ONE link per install, not one per ask. When the daemon has a canonical
 * origin — a tailnet host where a trusted proxy already identifies the viewer —
 * every park points at that same stable URL with the ticket in the fragment.
 * It is bookmarkable, it survives restarts, and a person who has answered once
 * already has it open.
 *
 * Minting a fresh token per park was the old behaviour and it was wrong: a new
 * unguessable URL every time is useless as a bookmark, and it trains the human
 * to click whatever link an agent hands them. Tokens still exist, but as a
 * SHARING mechanism (send one ask to someone off the tailnet), not the front
 * door — and they are the fallback when no canonical origin is configured.
 */
async function answerLink(ticket) {
  try {
    const health = await daemonFetch('/health')
    if (health?.public_origin) {
      return { url: `${health.public_origin.replace(/\/$/, '')}/#ask=${ticket}`, canonical: true }
    }
  } catch {
    /* fall through to a token */
  }
  const link = await daemonFetch('/links', {
    method: 'POST',
    body: JSON.stringify({ ticket, ttl_seconds: 900 }),
  })
  return { url: link.url, canonical: false }
}

/** The daemon's local secret, re-read each call so a restart is picked up. */
function daemonAuth() {
  if (process.env.UNBLOCK_AUTH) return process.env.UNBLOCK_AUTH
  try {
    return JSON.parse(readFileSync(join(stateDir(), 'daemon.json'), 'utf8')).auth ?? null
  } catch {
    return null
  }
}

async function daemonFetch(pathname, options = {}) {
  let lastError
  for (let attempt = 0; attempt < 27; attempt += 1) {
    const port = configuredPort()
    try {
      const auth = daemonAuth()
      const response = await fetch(`http://${HOST}:${port}/api${pathname}`, {
        ...options,
        signal: options.signal || AbortSignal.timeout(5000),
        headers: {
          'Content-Type': 'application/json',
          ...(auth ? { Authorization: `Bearer ${auth}` } : {}),
          ...(options.headers || {}),
        },
      })
      const body = await response.json()
      if (!response.ok) {
        const error = new Error(body.error || `daemon returned ${response.status}`)
        error.status = response.status
        error.data = body
        throw error
      }
      return body
    } catch (error) {
      if (error.status) throw error
      lastError = error
      if (attempt === 0) {
        spawn(process.execPath, [daemonPath()], {
          detached: true,
          stdio: 'ignore',
          env: process.env,
        }).unref()
      }
      await sleep(200)
    }
  }
  throw new Error(`unblock daemon did not start: ${lastError?.message || 'unknown error'}`)
}

function origin(identity = process.env) {
  return {
    agent: process.env.UNBLOCK_AGENT || 'claude',
    pid: identity === process.env && !process.argv.includes('--http') ? filerPid() : undefined,
    ...laneIdentity(identity),
    tab_id: identity.HERDR_TAB_ID,
    workspace_id: identity.HERDR_WORKSPACE_ID,
    session_id: identity.HERDR_SESSION_ID || identity.CLAUDE_SESSION_ID,
    cwd: LOADED_CWD,
    kind: process.env.UNBLOCK_ORIGIN_KIND,
  }
}

const askProperties = {
  // Blocker = the human must DO something only they can do (supply a key,
  // click a console button, confirm an act). No recommendation is possible.
  // Decision = the human must DECIDE; the agent has a view and every field
  // MUST carry recommend {value, why}. The daemon rejects a mismatch, so this
  // is a real contract, not a hint.
  purpose: { type: 'string', enum: ['blocker', 'decision', 'consent', 'spend', 'message', 'question', 'permission'], default: 'blocker' },
  // A page ask carries an agent-authored HTML page INSTEAD of fields: the page is the
  // question. Set kind 'page' and the tool creates a page DIRECTORY the agent then edits; the human answers on
  // that page and the submission comes back as the answer, with no polling on your side.
  // The project this ask files under — the queue page groups and filters by
  // it. One short name per workstream, reused across asks. Defaults to
  // $UNBLOCK_PROJECT when unset.
  project: { type: 'string', maxLength: 64 },
  level: { type: 'string', enum: ['P1', 'P2', 'P3', 'P4'], description:
    'P1 a real person or money is waiting, or something is down;\n' +
    'P2 holds up a lane or a build;\n' +
    'P3 a scope round, or something shipped to review;\n' +
    'P4 decide when it suits you.' },
  title: { type: 'string', maxLength: 90 },
  only_you: { type: 'string', enum: ONLY_YOU_REASONS, description: 'What only the human can do: credential, their own account click, spend, message to a real person, or product judgment.' },
  tried: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'string', minLength: 20, maxLength: 400 }, description: 'What you already tried using CLI, API, computer use or docs and why that did not clear the blocker.' },
  why: { type: 'string', maxLength: 1200 },
  summary: { type: 'string', maxLength: 140 },
  minutes: { type: 'integer', minimum: 1, maximum: 240, description: 'How many minutes Alex should expect to spend (1-240).' },
  after: { type: 'string', maxLength: 140 },
  blocks: { anyOf: [{ type: 'string', maxLength: 200 }, { type: 'array', maxItems: 5, items: { type: 'string', maxLength: 60 } }], description: 'What work waits for this answer (one short line; older clients may send a list).' },
  permission: { type: 'object', properties: { tool: { type: 'string' }, command: { type: 'string', maxLength: 2000 }, path: { type: 'string' }, summary: { type: 'string', maxLength: 200 } }, required: ['tool', 'summary'] },
  consent_blocked_by: { type: 'string', enum: ['sign_in', 'not_signed_in', 'no_browser', 'types_secret', 'device'] },
  plan: { type: 'object', properties: { site: { type: 'string' }, start_url: { type: 'string' }, steps: { type: 'array', items: { type: 'string' } }, changes: { type: 'string' }, untouched: { type: 'string' } }, required: ['site', 'start_url', 'steps', 'changes', 'untouched'] },
  spend: { type: 'object', properties: { item: { type: 'string' }, vendor: { type: 'string' }, vendor_url: { type: 'string' }, amount_cents: { type: 'integer' }, currency: { type: 'string' }, cap_cents: { type: 'integer' }, why: { type: 'string' } }, required: ['item', 'vendor', 'vendor_url', 'amount_cents', 'currency', 'cap_cents', 'why'] },
  message: { type: 'object', properties: { to: { type: 'string' }, via: { type: 'string', enum: ['email', 'slack', 'linkedin', 'sms', 'other'] }, subject: { type: 'string' }, text: { type: 'string' } }, required: ['to', 'via', 'text'] },
  steps: { type: 'array', items: { type: 'string' }, maxItems: 12 },
  links: {
    type: 'array',
    items: {
      type: 'object',
      properties: { url: { type: 'string' }, label: { type: 'string' } },
      required: ['url'],
    },
  },
  closes_on: { type: 'array', maxItems: 5, items: { type: 'string' }, description: 'Close this ask by itself when any of these PRs or issues merges or closes, or when this scope comment is resolved.' },
  ttl_seconds: { type: 'number', exclusiveMinimum: 0 },
}

const askSchema = { type: 'object', properties: askProperties, required: ['title', 'why'] }

const TOOLS = [
  { name: 'unblock_keep', description: 'Keep an open ask in today’s queue and claim its liveness.', inputSchema: { type: 'object', properties: { ticket: { type: 'string' } }, required: ['ticket'] } },
  {
    name: 'unblock_file',
    description: 'Only for what only the human can do: their credential or sign-in, a click in their own account, spend, a message to a real person, or a product call. Clicks in a signed-in site are consent asks; signing in or out is never consent. Try the CLI, API, computer use and docs first and list those attempts in `tried`. For a question that needs a richer surface than fields — a form of your own design, formatted information, media, a chart, an embedded artefact — file a PAGE ask instead: set kind: \'page\' set kind: \'page\'. The tool creates a per-ticket directory and a starter index.html and returns the path; edit that file in place, put assets beside it, then call unblock_update with ready: true to put it in the human\'s queue. The answer arrives through unblock_check like any other; you do not need to watch it.',
    inputSchema: askSchema,
  },
  {
    name: 'unblock_park',
    description: 'Only for what only the human can do: their credential or sign-in, a click in their own account, spend, a message to a real person, or a product call. Clicks in a signed-in site are consent asks; signing in or out is never consent. Try the CLI, API, computer use and docs first and list those attempts in `tried`. With kind: \'page\' this files a page ask and BLOCKS until the human answers or sends it back. Because it blocks, it publishes the starter page into the human queue before it waits — you cannot author the page while the call holds, so a park\'s page is the starter page. Use unblock_file when the page needs authoring first: it leaves the ask in draft, and unblock_update {ticket, ready: true} publishes it. The answer returns from this call (no monitor, no polling).',
    inputSchema: askSchema,
  },
  {
    name: 'unblock_check',
    description:
      'Collect answered requests previously filed by this agent, and see what is part way filled in on the ones still open.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'unblock_peek',
    description:
      'Read what the human has typed into an open ask so far — drafts and per-field context — without consuming the answer. Use it while they are still on the page, then unblock_update to follow up.',
    inputSchema: {
      type: 'object',
      properties: { ticket: { type: 'string' } },
      required: ['ticket'],
    },
  },
  {
    name: 'unblock_update',
    description:
      'Revise an OPEN ask in place: restate why, reword steps or links, or revise the metadata. Fields cannot be edited through an update: the page is the form. The ticket, the page they have open and every draft on a field you do not touch all survive. Cancelling and refiling loses all three.',
    inputSchema: {
      type: 'object',
      properties: {
        ticket: { type: 'string' },
        level: askProperties.level,
        title: askProperties.title,
        why: askProperties.why,
        steps: askProperties.steps,
        links: askProperties.links,
        closes_on: askProperties.closes_on,
        tried: askProperties.tried,
        only_you: askProperties.only_you,
        summary: askProperties.summary, minutes: askProperties.minutes, after: askProperties.after, blocks: askProperties.blocks,
        permission: askProperties.permission,
        plan: askProperties.plan, spend: askProperties.spend, message: askProperties.message,
        consent_blocked_by: askProperties.consent_blocked_by,
        // Same field shape as unblock_file, validated by the same schema — a
        // revision can never reach a shape a fresh ask could not.
        // The draft -> ready transition for a page ask: until it is set the ask is not in
        // the operator's queue and cannot be answered, because the page is still being written.
        ready: { type: 'boolean', description: 'For a page ask: mark the page finished so it enters the human queue. Idempotent; ignored for other kinds.' },
      },
      required: ['ticket'],
    },
  },
  {
    name: 'unblock_cancel',
    description: 'Withdraw an open request.',
    inputSchema: {
      type: 'object',
      properties: { ticket: { type: 'string' }, note: { type: 'string' } },
      required: ['ticket'],
    },
  },
  {
    name: 'unblock_scope_approve',
    description: 'relay an approval Alex gave in chat; quote is his exact words, never a paraphrase; at is when he said it',
    inputSchema: {
      type: 'object',
      properties: { slug: { type: 'string' }, quote: { type: 'string' }, at: { type: 'string' } },
      required: ['slug', 'quote'],
      additionalProperties: false,
    },
  },
  {
    name: 'unblock_scope_unapprove',
    description: 'Take back a scope approval the PM relayed from chat.',
    inputSchema: {
      type: 'object',
      properties: { slug: { type: 'string' }, reason: { type: 'string' } },
      required: ['slug', 'reason'],
      additionalProperties: false,
    },
  },
]

function textResult(text, data) {
  return { content: [{ type: 'text', text }], ...(data === undefined ? {} : { structuredContent: data }) }
}

function answerText(ask) {
  if (ask.status === 'bounced') {
    const lines = [`${ask.ticket} was SENT BACK: ${ask.reply ?? '(no note)'}`]
    // Notes typed against individual fields before the bounce still carry
    // signal — often they ARE the reason it came back.
    for (const [name, note] of Object.entries(ask.field_context || {})) {
      lines.push(`${name} (their context): ${note}`)
    }
    return lines.join('\n')
  }
  const lines = [`${ask.ticket}: ${ask.title}`]
  for (const field of ask.fields) {
    const note = ask.field_context?.[field.name]
    if (!(field.name in ask.answers)) {
      if (note) lines.push(`${field.name} (unanswered, their context): ${note}`)
      continue
    }
    const value = ask.answers[field.name]
    if (ask.answer_is_ref?.[field.name]) {
      lines.push(`${field.name}: ${value.store} reference ${value.ref}`)
      if (value.hint) lines.push(`  ${value.hint}`)
      if (value.resolve) lines.push(`  Resolve without printing: ${value.resolve}`)
    } else if (value === null) {
      // An explicit skip is a real response: they saw the question and chose
      // not to answer it. Do not re-ask; proceed without this value.
      lines.push(`${field.name}: (skipped — they chose not to answer)`)
    } else if (value && typeof value === 'object' && '$bounce' in value) {
      // They rejected this one question rather than accepting it as asked. The
      // rest of the ask still stands; rework only this question, and do not
      // treat its recommendation as accepted.
      const why = typeof value.$bounce === 'string' ? ` — they said: ${value.$bounce}` : ''
      if ('value' in value) {
        // A bounce WITH an answer: "this is roughly right, but come back to me
        // before you use it." Use the value, then re-ask before committing.
        lines.push(`${field.name}: ${JSON.stringify(value.value)} — SENT BACK for rework${why}`)
        lines.push('  Their value stands as a draft. Re-ask this question with their note addressed before you act on it.')
      } else {
        lines.push(`${field.name}: SENT BACK, not answered${why}`)
        lines.push('  Rework this question (or drop it); its recommendation was NOT accepted.')
      }
    } else {
      lines.push(`${field.name}: ${JSON.stringify(value)}`)
    }
    if (note) lines.push(`  their context: ${note}`)
  }
  if (ask.reply) lines.push(`they also said: ${ask.reply}`)
  return lines.join('\n')
}

/**
 * What the human has typed so far, without consuming anything.
 *
 * A draft is not an answer: they are mid-thought, they may change it, and they
 * have not pressed the button. Read it to decide what to ASK next, never to act
 * on as though it were decided. Secrets never draft, so a secret field here is
 * always empty.
 */
function draftText(ask) {
  const lines = [`${ask.ticket}: ${ask.title} — ${ask.status}`]
  for (const field of ask.fields) {
    const value = ask.draft?.[field.name]
    const note = ask.field_context?.[field.name]
    if (value === undefined && note === undefined) {
      lines.push(`${field.name}: (nothing yet)`)
      continue
    }
    if (value !== undefined) lines.push(`${field.name}: ${JSON.stringify(value)} (draft, not submitted)`)
    if (note !== undefined) lines.push(`  their context: ${note}`)
  }
  if (ask.draft_reply) lines.push(`they are writing: ${ask.draft_reply}`)
  lines.push(
    ask.draft_updated_at
      ? `last typed at ${new Date(ask.draft_updated_at).toISOString()}`
      : 'they have not typed anything yet',
  )
  return lines.join('\n')
}

async function createAsk(args, identity) {
  const project = identity.UNBLOCK_PROJECT || undefined
  // kind and fields left the tool surface: every ask an agent files is a page,
  // and the page is the question. An old client that still sends either is
  // REFUSED with the reason rather than silently ignored, so it cannot believe
  // it filed a field ask.
  if (args.kind !== undefined || args.fields !== undefined) {
    throw new Error('kind and fields are no longer part of filing: every ask you file is a page. Remove them and call again; the tool returns a page directory to edit, and unblock_update ready: true puts it in the queue.')
  }
  return daemonFetch('/asks', {
    method: 'POST',
    body: JSON.stringify({ ask: { project, ...args, kind: 'page' }, origin: origin(identity) }),
  })
}

export class McpConnection {
  constructor(send) {
    this.send = send
    this.clientCapabilities = {}
    this.nextId = 1
    this.pending = new Map()
  }

  request(method, params) {
    const id = `unblock-${this.nextId++}`
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.send({ jsonrpc: '2.0', id, method, params })
    })
  }

  notify(method, params = {}) {
    this.send({ jsonrpc: '2.0', method, params })
  }

  async callTool(name, args, request, identity = process.env) {
    if (name === 'unblock_file') {
      // Filing leaves the ask in DRAFT. A page ask is authored AFTER it is filed, so publishing
      // here would put an unauthored starter page in the operator's queue and make the documented
      // `unblock_update {ready:true}` step a no-op (swarm-830g). `ready` is not a filing argument:
      // refuse it by name rather than forward a flag the daemon ignores (the swarm-5uk3 rule — an
      // argument a caller passes is honoured or refused, never quietly discarded).
      if (args.ready !== undefined) {
        throw new Error('ready is not a filing argument: unblock_file leaves the page ask in draft. File it, author the page, then call unblock_update {ticket, ready: true} to publish it.')
      }
      let ask
      try {
        ask = await createAsk(args, identity)
      } catch (error) {
        if (error.status === 409 && error.data?.ticket) {
          const link = await answerLink(error.data.ticket)
          error.message = `${error.message} ${link.url}`
        }
        throw error
      }
      // A filed ask needs something WATCHING it: pane-wake.js is the process that
      // delivers the answer into this pane, and it is spawned from a registry entry naming
      // the pane. Nothing created one for an MCP-filed ask, so the answer could sit in the
      // queue while the agent waited — which is why the contract promises the answer arrives
      // without any agent-side monitor. A failure here must never lose the ask: it is filed
      // already, and unblock_check still collects it.
      let delivery = ''
      if (identity?.HERDR_PANE_ID) {
        try {
          register(ask.ticket, String(identity.HERDR_PANE_ID), 'filed')
          watcher(ask.ticket)
          delivery = ' Your answer will be delivered into this pane.'
        } catch { /* filed either way; unblock_check still works */ }
      }
      // The tool description promises the page path, and the documented flow is file -> author ->
      // publish. Returning only the ticket left an MCP client with no path to author, and the
      // old sentence never mentioned the draft state the operator was about to see.
      const page = ask.page ?? null
      return textResult(
        `Filed ${ask.ticket} as a DRAFT. Author ${page?.file ?? 'the page file the daemon returned'}, then call unblock_update {ticket: "${ask.ticket}", ready: true} to put it in the human's queue.${delivery}`,
        { ticket: ask.ticket, page },
      )
    }

    if (name === 'unblock_keep') {
      const body = await daemonFetch(`/asks/${encodeURIComponent(args.ticket)}/keep`, { method: 'POST', body: JSON.stringify({ pid: origin(identity).pid ?? null }) })
      return textResult(`Kept ${body.ask.ticket}.`, { ask: body.ask })
    }

    if (name === 'unblock_cancel') {
      const body = await daemonFetch(`/asks/${encodeURIComponent(args.ticket)}/cancel`, {
        method: 'POST',
        // swarm-j545: the actor travels with the reason. An MCP agent cancelling its
        // own ask names the lane that asked, so the record says who withdrew it.
        body: JSON.stringify({ note: args.note, actor: laneIdentity(identity).lane_name || 'mcp' }),
      })
      return textResult(`Cancelled ${body.ask.ticket}.`, { ask: body.ask })
    }

    if (name === 'unblock_peek') {
      const ask = await daemonFetch(`/asks/${encodeURIComponent(args.ticket)}`)
      return textResult(draftText(ask), { ask })
    }

    if (name === 'unblock_update') {
      // swarm-5uk3: three arguments the callee REFUSES were still forwarded from here, and
      // one the tool ADVERTISES (`ready`) was silently dropped. Both halves are the same
      // defect the filing path already refuses by name (see createAsk): an argument a caller
      // passes must be honoured or refused — never quietly discarded, and never forwarded so
      // that the refusal arrives from a process the caller did not call. The list and the
      // sentence are imported from the schema, so this guard cannot drift from the daemon's.
      const fieldEdits = REMOVED_FIELD_EDITS.filter((key) => args[key] !== undefined)
      if (fieldEdits.length) {
        throw new Error(`${removedFieldEditsMessage(fieldEdits)}. Nothing was sent: edit the page and call unblock_update with ready: true, and file a NEW ask when the question itself must change.`)
      }
      const body = await daemonFetch(`/asks/${encodeURIComponent(args.ticket)}/update`, {
        method: 'POST',
        body: JSON.stringify({
          // swarm-5uk3: `level` was the SECOND advertised argument this handler dropped —
          // the structural arm in test/mcp-update-arguments.test.js found it after `ready`,
          // because it compares the tool's own inputSchema with what the callee receives
          // instead of trusting this list to be complete.
          level: args.level,
          title: args.title,
          why: args.why,
          steps: args.steps,
          links: args.links,
          closes_on: args.closes_on,
          tried: args.tried,
          only_you: args.only_you,
          summary: args.summary, minutes: args.minutes, after: args.after, blocks: args.blocks,
          permission: args.permission,
          plan: args.plan, spend: args.spend, message: args.message,
          consent_blocked_by: args.consent_blocked_by,
          // The draft -> ready transition. Advertised in this tool's own inputSchema and
          // required by every page-ask instruction in the docs; it was missing here, so
          // `unblock_update ready: true` over MCP answered "nothing to update" and a page
          // ask could never be published through the surface agents actually use.
          ready: args.ready,
        }),
      })
      // A page ask has NO field list — the page is the question — so the old sentence read
      // "it now asks: ." for every ask a client may now file. Say what is true of the shape
      // that came back instead of naming an empty list (and do not assume `fields` exists).
      const names = (body.ask.fields ?? []).map((field) => field.name).join(', ')
      return textResult(
        names
          ? `Updated ${body.ask.ticket}; it now asks: ${names}. Their page picks it up on its own — do not re-park.`
          : `Updated ${body.ask.ticket}. Their page picks it up on its own — do not re-park.`,
        { ask: body.ask },
      )
    }

    if (name === 'unblock_check') {
      const query = new URLSearchParams(Object.entries(origin(identity)).filter(([, value]) => value != null))
      const pending = await daemonFetch(`/pending?${query}`)
      const collected = []
      for (const ask of pending.asks) {
        const body = await daemonFetch(`/asks/${encodeURIComponent(ask.ticket)}/collect`, {
          method: 'POST',
          body: '{}',
        })
        collected.push(body.ask)
      }
      // Asks nobody has submitted yet, but which someone is visibly part way
      // through. Reporting them is what stops an agent re-asking a question
      // the human is in the middle of answering.
      const drafts = (pending.open || []).filter((ask) => ask.draft_updated_at)
      // Every open ask, with the link the human answers it at. A park whose
      // result the agent never saw (the harness backgrounded the call, the
      // session was resumed) is otherwise unrecoverable: the agent knows it
      // asked something and cannot say where, so it guesses a URL or asks
      // again.
      const open = []
      for (const ask of pending.open || []) {
        const link = await answerLink(ask.ticket)
        open.push({ ticket: ask.ticket, title: ask.title, url: link.url, draft_updated_at: ask.draft_updated_at ?? null })
      }
      // An answered ask that could not be handed back to its lane is neither waiting
      // on the human nor delivered to the agent. It used to be silent here too
      // (swarm-28q); collecting it by ticket is the repair.
      const queue = await daemonFetch('/asks?profile=*')
      const undelivered = (queue.asks || []).filter((ask) => ask.delivery === 'none' && ask.status === 'answered')
      if (collected.length === 0 && drafts.length === 0 && open.length === 0 && undelivered.length === 0) {
        return textResult('No answered requests are waiting.', { asks: [], drafts: [], open: [], undelivered: [] })
      }
      const sections = []
      if (collected.length > 0) sections.push(collected.map(answerText).join('\n\n'))
      if (drafts.length > 0) {
        sections.push(
          ['Still open, and being filled in right now:', ...drafts.map(draftText)].join('\n'),
        )
      }
      if (open.length > 0) {
        sections.push(
          ['Open, answer links:', ...open.map((ask) => `- ${ask.ticket} "${ask.title}" → ${ask.url}`)].join('\n'),
        )
      }
      if (undelivered.length > 0) {
        sections.push(
          ['Answered, but never delivered to the lane that filed them (collect by ticket):',
            ...undelivered.map((ask) => `- ${ask.ticket} "${ask.title}" — ${ask.delivery_reason ?? 'not delivered'}`)].join('\n'),
        )
      }
      return textResult(sections.join('\n\n'), { asks: collected, drafts, open, undelivered })
    }

    if (name === 'unblock_park') {
      // Park BLOCKS: nobody can author or answer it while this call waits, so the starter page
      // is the question and it must be in the queue BEFORE the wait starts. Measured before this
      // fix (swarm-830g): park filed a draft and polled for up to 24h on a page absent from
      // /api/asks?profile=* — a wait on a question nobody could see. The CLI park publishes in
      // the same place (bin/unblock.js `park`); this is the same contract on the MCP surface.
      if (args.ready !== undefined) {
        throw new Error('ready is not a park argument: unblock_park publishes its starter page before it waits. Use unblock_file when the page needs authoring first.')
      }
      let ask
      try {
        ask = await createAsk(args, identity)
      } catch (error) {
        if (error.status === 409 && error.data?.ticket) {
          const link = await answerLink(error.data.ticket)
          error.message = `${error.message} ${link.url}`
        }
        throw error
      }
      if (ask.status === 'draft') {
        const published = await daemonFetch(`/asks/${encodeURIComponent(ask.ticket)}/update`, {
          method: 'POST', body: JSON.stringify({ ready: true }),
        })
        ask = published.ask ?? published
      }
      const link = await answerLink(ask.ticket)
      if (this.clientCapabilities.elicitation) {
        try {
          await this.request('elicitation/create', {
            mode: 'url',
            message: `${ask.title}: ${ask.why}`,
            url: link.url,
            elicitationId: ask.ticket,
          })
        } catch {
          // A declined or unsupported elicitation still leaves polling as the reliable path.
        }
      }
      let lastProgress = Date.now()
      const deadline = ask.expires_at || Date.now() + 24 * 60 * 60 * 1000
      for (;;) {
        const current = await daemonFetch(`/asks/${encodeURIComponent(ask.ticket)}`)
        if (current.status === 'answered') {
          const collected = await daemonFetch(`/asks/${encodeURIComponent(ask.ticket)}/collect`, {
            method: 'POST',
            body: '{}',
          })
          return textResult(answerText(collected.ask), { ask: collected.ask })
        }
        if (current.status === 'bounced') {
          // Not an error and not an answer. The human read the ask, decided it
          // was the wrong question, and sent it back with a note. Resume, take
          // the note seriously, and ask again properly — do not re-park with
          // the same question.
          await daemonFetch(`/asks/${encodeURIComponent(ask.ticket)}/collect`, {
            method: 'POST',
            body: '{}',
          }).catch(() => {})
          return textResult(
            [
              `${current.ticket} was SENT BACK, not answered.`,
              `They said: ${current.reply ?? '(no note)'}`,
              '',
              'Rewrite the ask to address that and park again. Do not repeat the same question.',
            ].join('\n'),
            { ask: current, bounced: true },
          )
        }
        if (['cancelled', 'expired', 'orphaned'].includes(current.status)) {
          throw new Error(`ask ${current.ticket} is ${current.status}`)
        }
        if (Date.now() >= deadline) {
          throw new Error(`timed out waiting for ${current.ticket}`)
        }
        if (Date.now() - lastProgress >= 20_000) {
          this.notify('notifications/progress', {
            progressToken: request?.params?._meta?.progressToken || ask.ticket,
            progress: Math.floor((Date.now() - ask.created_at) / 1000),
            message: `Waiting for ${ask.ticket}`,
          })
          lastProgress = Date.now()
        }
        await sleep(3000)
      }
    }

    if (name === 'unblock_scope_approve') {
      if (typeof args.quote !== 'string' || !args.quote.trim()) throw new Error('quote is required')
      const payload = { by: 'alex', quote: args.quote }
      if (args.at !== undefined) payload.at = args.at
      if (identity.HERDR_PANE_ID) payload.pane = identity.HERDR_PANE_ID
      const body = await daemonFetch(`/scope/${encodeURIComponent(args.slug)}/pm-approve`, { method: 'POST', body: JSON.stringify(payload) })
      return textResult(`approved ${args.slug} r${body.revision} (${body.approval.at_et}, ${body.approval.open} open)`, { approval: body.approval })
    }

    if (name === 'unblock_scope_unapprove') {
      if (typeof args.reason !== 'string' || !args.reason.trim()) throw new Error('reason is required')
      const payload = { reason: args.reason }
      if (identity.HERDR_PANE_ID) payload.pane = identity.HERDR_PANE_ID
      const body = await daemonFetch(`/scope/${encodeURIComponent(args.slug)}/unapprove`, { method: 'POST', body: JSON.stringify(payload) })
      return textResult(`unapproved ${args.slug}`, { revision: body.revision })
    }

    throw new Error(`unknown tool: ${name}`)
  }

  async handle(message, identity = process.env) {
    if (message.id !== undefined && (message.result !== undefined || message.error !== undefined) && !message.method) {
      const pending = this.pending.get(String(message.id))
      if (!pending) return
      this.pending.delete(String(message.id))
      if (message.error) pending.reject(new Error(message.error.message || 'client request failed'))
      else pending.resolve(message.result)
      return
    }
    if (!message.method) return
    if (message.id === undefined) return

    let result
    try {
      if (message.method === 'initialize') {
        this.clientCapabilities = message.params?.capabilities || {}
        result = {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
        }
      } else if (message.method === 'ping') {
        result = {}
      } else if (message.method === 'tools/list') {
        result = { tools: TOOLS }
      } else if (message.method === 'tools/call') {
        result = await this.callTool(message.params?.name, message.params?.arguments || {}, message, identity)
      } else {
        this.send({
          jsonrpc: '2.0',
          id: message.id,
          error: { code: -32601, message: `Method not found: ${message.method}` },
        })
        return
      }
      this.send({ jsonrpc: '2.0', id: message.id, result })
    } catch (error) {
      this.send({
        jsonrpc: '2.0',
        id: message.id,
        error: { code: -32000, message: error.message, data: error.data },
      })
    }
  }
}

export function startStdio() {
  const connection = new McpConnection((message) => process.stdout.write(`${JSON.stringify(message)}\n`))
  const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
  input.on('line', (line) => {
    if (!line.trim()) return
    let message
    try {
      message = JSON.parse(line)
    } catch {
      process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' } })}\n`)
      return
    }
    connection.handle(message)
  })
  return connection
}

function isLoopbackHost(host) {
  if (!host) return false
  const hostname = String(host).replace(/:\d+$/, '').replace(/^\[|\]$/g, '')
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1'
}

function isLoopbackOrigin(origin) {
  try {
    return isLoopbackHost(new URL(origin).host)
  } catch {
    return false
  }
}

export function createHttpHandler() {
  return async (req, res) => {
    if (req.method !== 'POST') return res.writeHead(405, { Allow: 'POST' }).end()
    // Reject browser cross-origin writes and DNS rebinding, just as the
    // standalone HTTP transport does. The daemon binds only to loopback.
    if (!isLoopbackHost(req.headers.host) || (req.headers.origin && !isLoopbackOrigin(req.headers.origin))) {
      return res.writeHead(403).end()
    }
    if (!String(req.headers['content-type'] || '').includes('application/json')) {
      return res.writeHead(415).end()
    }
    const chunks = []
    let received = 0
    for await (const chunk of req) {
      received += chunk.length
      if (received > 1_000_000) {
        res.writeHead(413).end()
        req.destroy()
        return
      }
      chunks.push(chunk)
    }
    let message
    try {
      message = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      if (!message || typeof message !== 'object' || Array.isArray(message)) throw new Error('Invalid request')
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' })
      return res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' } }))
    }
    // Stateless Streamable HTTP: no per-tab server or retained session state.
    // Each request owns its reply callback and identity, including concurrent calls.
    const identity = {
      HERDR_PANE_ID: req.headers['x-herdr-pane'],
      UNBLOCK_LANE_NAME: req.headers['x-unblock-origin'],
      CLAUDE_SESSION_ID: req.headers['x-claude-session'],
      HERDR_SESSION_ID: req.headers['x-herdr-session'],
      UNBLOCK_PROJECT: req.headers['x-unblock-project'],
    }
    let response
    const connection = new McpConnection((payload) => {
      if (payload.id === message.id && !payload.method) response = payload
    })
    await connection.handle(message, identity)
    res.writeHead(response ? 200 : 202, { 'Content-Type': 'application/json' })
    res.end(response ? JSON.stringify(response) : '')
  }
}

export async function startHttp({ port = configuredPort() + 1 } = {}) {
  const handle = createHttpHandler()
  const server = http.createServer((req, res) => {
    if (req.url !== '/mcp') return res.writeHead(404).end()
    handle(req, res).catch(() => res.writeHead(500).end())
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, HOST, resolve)
  })
  return { server, port: server.address().port, close: () => new Promise((resolve) => server.close(resolve)) }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes('--http')) await startHttp({})
  else startStdio()
}
