// swarm-830g — filing must leave a page ask in DRAFT, and park must publish before it waits.
//
// MEASURED BEFORE THE FIX (base c2c54d45a, real daemon + real stdio src/mcp.js, scratch state):
//
//   1. `unblock_file` PUBLISHED AT FILING. src/mcp.js:397-409 called POST /asks/<ticket>/update
//      {ready:true} whenever the created ask was a draft, so the ask read status 'open' on the
//      very next GET and was in the operator's default queue. The documented flow — file, author
//      the page, `unblock_update {ready:true}` — had already put an UNAUTHORED starter page in
//      front of the operator, and its publish step was a no-op.
//   2. `unblock_park` did the opposite: it filed a draft and then blocked for up to 24h. The
//      operator's queue (/api/asks?profile=*, default statuses open/answered/bounced) did not
//      contain it, so park waited on a page nobody could see or answer. The brief calls
//      publish-before-wait an invariant; it was not one, so this fixture asserts it.
//   3. `unblock list` dropped drafts entirely. An ask created through POST /api/asks reads 'draft'
//      (src/store.js:454), and the CLI requested only the default statuses and filtered status
//      'open' into its "today" band, so a forgotten publish was invisible to the one view the
//      operator reads. That is the objection the decision had to answer, and the answer is that a
//      draft is SHOWN, with its state and a printed count.
//
// The four arms are the deciders for A1-A4; test 2 refuses a filing argument the tool no longer
// reads, the same silence swarm-5uk3 closed for `unblock_update` (src/mcp.js:450-470), rather than
// re-solving it. Everything here is a temp state dir on port 0, loopback only — never the
// operator's live queue.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import readline from 'node:readline'
import test from 'node:test'
import { joinChild, within } from './helpers/bounded.mjs'

const PACKAGE = new URL('..', import.meta.url)
const CLI = join(PACKAGE.pathname, 'bin', 'unblock.js')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** A state dir and an env for it, with pane identity stripped so nothing spawns a watcher. */
function scratch() {
  const state = mkdtempSync(join(tmpdir(), 'unblock-mcp-file-draft-'))
  mkdirSync(state, { recursive: true, mode: 0o700 })
  const env = {
    ...process.env,
    UNBLOCK_STATE_DIR: state,
    UNBLOCK_CONFIG_DIR: join(state, 'config'),
    UNBLOCK_SECRET_BACKEND: 'env',
    UNBLOCK_LIVEDOC_APPROVALS: '0',
  }
  for (const key of ['HERDR_PANE_ID', 'HERDR_SESSION_ID', 'HERDR_TAB_ID', 'HERDR_WORKSPACE_ID', 'UNBLOCK_PROJECT', 'UNBLOCK_PORT', 'UNBLOCK_AUTH']) delete env[key]
  return { state, env }
}

/** The real stdio server, spoken to over JSON-RPC exactly as pi does. */
function startMcp(env) {
  const child = spawn(process.execPath, ['src/mcp.js'], { cwd: PACKAGE, env, stdio: ['pipe', 'pipe', 'pipe'] })
  const pending = new Map()
  const lines = readline.createInterface({ input: child.stdout })
  lines.on('line', (line) => {
    let message
    try { message = JSON.parse(line) } catch { return }
    pending.get(message.id)?.(message)
    pending.delete(message.id)
  })
  let id = 0
  const request = (method, params = {}, timeoutMs = 5000) => new Promise((resolve, reject) => {
    const requestId = ++id
    const timer = setTimeout(() => reject(new Error(`stdio ${method} timed out`)), timeoutMs)
    pending.set(requestId, (message) => { clearTimeout(timer); resolve(message) })
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params })}\n`)
  })
  return {
    request,
    call: (name, args, timeoutMs) => request('tools/call', { name, arguments: args }, timeoutMs),
    stop: async () => {
      lines.close()
      try { await joinChild(child, { label: 'node src/mcp.js child' }) } catch { /* reported by the caller */ }
    },
  }
}

/**
 * A REAL daemon in this process, on a scratch state dir and an ephemeral port.
 *
 * `page()` creates an ask the way a non-MCP client does — POST /api/asks — so the list arm can
 * price the listing path against a draft without borrowing the MCP defect it is meant to catch.
 */
async function bootDaemon(state, env) {
  for (const [key, value] of Object.entries(env)) process.env[key] = value
  const { startDaemon } = await import('../src/daemon.js')
  const daemon = await startDaemon({ port: 0 })
  const auth = JSON.parse(readFileSync(join(state, 'daemon.json'), 'utf8')).auth
  const base = `http://127.0.0.1:${daemon.port}`
  const json = async (path, init = {}) => {
    const response = await fetch(base + path, {
      ...init,
      headers: { Authorization: `Bearer ${auth}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
    })
    return { status: response.status, body: await response.json() }
  }
  const page = async (title, { ready = false } = {}) => {
    const created = await json('/api/asks', {
      method: 'POST',
      body: JSON.stringify({
        ask: {
          kind: 'page', purpose: 'question', title,
          why: 'A page ask created over HTTP, which is what leaves it in draft.',
          steps: ['none'], tried: ['created through POST /api/asks'], only_you: 'judgment',
        },
        origin: { agent: 'fixture' },
      }),
    })
    assert.equal(created.status, 201, JSON.stringify(created.body))
    if (!ready) return created.body
    const published = await json(`/api/asks/${created.body.ticket}/update`, { method: 'POST', body: JSON.stringify({ ready: true }) })
    assert.equal(published.status, 200, JSON.stringify(published.body))
    return published.body.ask
  }
  /** The operator's default queue: the GET the CLI and the panel both use. */
  const queue = async () => (await json('/api/asks?profile=*')).body.asks
  return {
    daemon, json, page, queue,
    port: daemon.port,
    stop: () => within('daemon.close()', 10000, daemon.close()),
  }
}

/** Run the real CLI against the scratch daemon; no inherited pane identity. */
function runCli(env, args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], { cwd: PACKAGE, env, stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => child.kill('SIGKILL'), 15000)
    child.stdout.setEncoding('utf8').on('data', (data) => { stdout += data })
    child.stderr.setEncoding('utf8').on('data', (data) => { stderr += data })
    child.on('error', reject)
    child.on('close', (status) => { clearTimeout(timer); resolve({ status, stdout, stderr }) })
    child.stdin.end(input)
  })
}

const ASK = {
  title: 'Pick the rollout plan',
  why: 'Two plans, one call. A human must decide which one ships.',
  only_you: 'message',
  tried: ['I read both plans and either works technically.'],
}

async function withFixture(t, run) {
  const { state, env } = scratch()
  const daemon = await bootDaemon(state, env)
  const mcp = startMcp(env)
  t.after(async () => {
    try { await mcp.stop() } finally { await daemon.stop(); rmSync(state, { recursive: true, force: true }) }
  })
  await mcp.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fixture', version: '0' } })
  return run({ state, env, daemon, mcp })
}

test('unblock_file leaves the page ask in draft and out of the operator queue (A1/A2)', async (t) => {
  await withFixture(t, async ({ daemon, mcp }) => {
    const filed = await mcp.call('unblock_file', ASK)
    assert.ok(filed.result, `filing must succeed: ${JSON.stringify(filed.error)}`)
    const ticket = filed.result.structuredContent.ticket
    const text = filed.result.content[0].text

    // Filing returns the page to author, and says it is a draft. The tool description promises
    // both; before the fix the sentence never named the draft transition and the path was absent.
    assert.match(text, /draft/i, 'filing says the ask is a draft')
    assert.match(text, /unblock_update/, 'and names the publish step')
    const page = filed.result.structuredContent.page
    assert.ok(page?.file, 'filing returns the page file the description promises')
    assert.ok(existsSync(page.file), `the starter page exists at ${page.file}`)

    const ask = await daemon.json(`/api/asks/${ticket}`)
    assert.equal(ask.body.status, 'draft', 'the ask is not published at filing')
    assert.equal((await daemon.queue()).some((row) => row.ticket === ticket), false, 'and it is not in the operator default queue')

    // POSITIVE CONTROL: absent from the default queue must not mean absent from the daemon.
    const all = await daemon.json('/api/asks?profile=*&status=open,answered,bounced,draft')
    assert.equal(all.body.asks.find((row) => row.ticket === ticket)?.status, 'draft', 'the ask exists, as a draft')

    const published = await mcp.call('unblock_update', { ticket, ready: true })
    assert.ok(published.result, `ready:true must publish: ${JSON.stringify(published.error)}`)
    assert.equal(published.result.structuredContent.ask.status, 'open', 'ready:true is the draft -> open transition')
    assert.ok((await daemon.queue()).some((row) => row.ticket === ticket), 'and only then does it enter the queue')
  })
})

test('unblock_file refuses `ready` instead of publishing at filing (swarm-5uk3 silence)', async (t) => {
  await withFixture(t, async ({ daemon, mcp }) => {
    const refusedTitle = 'Refused: ready at filing'
    const refused = await mcp.call('unblock_file', { ...ASK, title: refusedTitle, ready: true })
    assert.ok(refused.error, `ready is not a filing argument and must be refused: ${JSON.stringify(refused.result)}`)
    assert.match(refused.error.message, /ready/, 'the refusal names the argument the caller sent')
    assert.match(refused.error.message, /unblock_update/, 'and names the publish route that does read it')
    const all = await daemon.json('/api/asks?profile=*&status=open,answered,bounced,draft')
    assert.equal(all.body.asks.some((row) => row.title === refusedTitle), false, 'a refused filing writes nothing')

    // POSITIVE CONTROL: the same tool, same args minus `ready`, does file.
    const accepted = await mcp.call('unblock_file', { ...ASK, title: 'Accepted: no ready at filing' })
    assert.ok(accepted.result, `a filing without ready must still work: ${JSON.stringify(accepted.error)}`)
    const acceptedTicket = accepted.result.structuredContent.ticket
    assert.ok(acceptedTicket, 'and it names the filed ticket')
    assert.ok(accepted.result.structuredContent.page?.file, 'and hands back the page to author')
    assert.equal((await daemon.json(`/api/asks/${acceptedTicket}`)).body.status, 'draft', 'the accepted filing is a draft')
  })
})

test('unblock list shows drafts by default and prints a draft count (A3)', async (t) => {
  await withFixture(t, async ({ daemon, env }) => {
    const draft = await daemon.page('Draft: forgotten publish')
    const open = await daemon.page('Open: published deliberately', { ready: true })
    assert.equal(draft.status, 'draft')
    assert.equal(open.status, 'open', 'the positive control is really in the queue')

    const cliEnv = { ...env, UNBLOCK_PORT: String(daemon.port) }
    const plain = await runCli(cliEnv, ['list'])
    assert.equal(plain.status, 0, plain.stderr)
    assert.match(plain.stdout, new RegExp(draft.ticket), 'a draft is shown by default, not hidden')
    assert.match(plain.stdout, new RegExp(open.ticket), 'and the open ask is shown beside it')
    assert.match(plain.stdout, /\bdraft\b/i, 'the draft row carries its own state')
    assert.match(plain.stdout, /\b\d+\s+draft\b/i, `the summary prints a draft count: ${JSON.stringify(plain.stdout)}`)

    const json = await runCli(cliEnv, ['list', '--json'])
    assert.equal(json.status, 0, json.stderr)
    const listed = JSON.parse(json.stdout).asks
    assert.equal(listed.find((row) => row.ticket === draft.ticket)?.status, 'draft', 'the JSON view carries the draft too')
    assert.equal(listed.find((row) => row.ticket === open.ticket)?.status, 'open', 'and the open ask is unchanged')
  })
})

test('unblock_park publishes its starter page before it waits (A4)', async (t) => {
  await withFixture(t, async ({ daemon, mcp }) => {
    const title = 'Park: publish before waiting'
    // Park blocks by design. Start it, observe what the OPERATOR can see, then end the wait.
    const parking = mcp.call('unblock_park', { ...ASK, title }, 20000)
    let filed
    try {
      // Poll until the ask is OPEN, not merely until it exists: this fixture must not mistake the
      // microsecond between create (draft) and publish for the invariant failing. The invariant is
      // that the publish happens BEFORE the wait, so a bounded wait here is the assertion.
      for (let i = 0; i < 100 && filed?.status !== 'open'; i += 1) {
        const all = await daemon.json('/api/asks?profile=*&status=open,answered,bounced,draft')
        filed = all.body.asks.find((row) => row.title === title)
        if (filed?.status !== 'open') await sleep(50)
      }
      assert.ok(filed, 'park filed an ask')
      // This is the whole arm: park waits on a page, so the page must be answerable while it waits.
      // A draft here is a 24h wait on a question the operator cannot see or answer.
      assert.equal(filed.status, 'open', 'park publishes before it waits, not after')
      assert.ok((await daemon.queue()).some((row) => row.ticket === filed.ticket), 'and the operator default queue holds it')
    } finally {
      // End the wait even on RED: a draft cannot be cancelled (store.cancel refuses non-open), so
      // publish it first. Without this the park child would outlive the test as an unhandled rejection.
      if (filed && filed.status === 'draft') {
        await daemon.json(`/api/asks/${filed.ticket}/update`, { method: 'POST', body: JSON.stringify({ ready: true }) })
      }
      if (filed && ['open', 'draft'].includes(filed.status)) {
        const cancelled = await daemon.json(`/api/asks/${filed.ticket}/cancel`, {
          method: 'POST', body: JSON.stringify({ note: 'fixture ends the wait' }),
        })
        assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body))
      }
    }
    const settled = await parking
    assert.ok(settled.error, `a cancelled park must stop, not keep waiting: ${JSON.stringify(settled.result)}`)
    assert.match(settled.error.message, /cancelled/, 'and name the state it woke on')
  })
})
