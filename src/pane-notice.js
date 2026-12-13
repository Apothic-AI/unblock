/** The question watcher and daemon both deliver through the same pane transport. */
import { spawn } from 'node:child_process'
import { openSync, closeSync, statSync, unlinkSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { homedir, hostname } from 'node:os'
import { validScopeHost } from './scope-doc.js'
import { deliverNotice, noticeRecipient, roomsRoot } from './rooms-notice.js'
import { readFileSync, readdirSync } from 'node:fs'

export function promptPane(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.HERDR_BIN_PATH || 'herdr', args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    const timer = setTimeout(() => child.kill(), 5000)
    child.stdout.on('data', (chunk) => { output += chunk.toString() })
    child.stderr.on('data', () => {}) // May include secrets; never log it.
    child.on('error', reject)
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0) resolve(output)
      else reject(new Error('herdr command failed'))
    })
  })
}

/** Share the permission watcher's per-pane lock and prompt re-check. */
export function lockPane(pane) {
  const state = process.env.UNBLOCK_STATE_DIR || join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'unblock')
  const directory = join(state, 'pane-asks')
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const path = join(directory, `lock-${pane.replace(/[^a-z0-9_-]/gi, '_')}`)
  try {
    const fd = openSync(path, 'wx', 0o600)
    return () => { closeSync(fd); try { unlinkSync(path) } catch {} }
  } catch {
    try {
      if (Date.now() - statSync(path).mtimeMs > 60000) {
        unlinkSync(path)
        return lockPane(pane)
      }
    } catch {}
    return null
  }
}

/** Only send when the pane exists and is not showing a permission prompt. */
export async function guardedAnswerNotice(pane, ticket) {
  const unlock = lockPane(pane)
  if (!unlock) return 'busy'
  try {
    let details
    try {
      details = JSON.parse(await promptPane(['pane', 'get', pane]))
    } catch {
      // A disconnected herdr server is not proof that the pane is gone.
      return 'busy'
    }
    if (!details.result?.pane) return 'missing'
    // Busy or blocked panes may display permission controls; never prompt them.
    if (details.result.pane.agent_status !== 'idle') return 'busy'
    let visible
    try {
      visible = await promptPane(['pane', 'read', pane, '--source', 'visible'])
    } catch {
      return 'busy'
    }
    if (visible.includes('Do you want to')) return 'busy'
    try {
      await promptPane(['agent', 'prompt', pane, `[unblock ${ticket}] Your answer is ready. Call unblock_check to collect it.`])
      return 'sent'
    } catch {
      return 'busy'
    }
  } finally { unlock() }
}

/** Return a stale open ask to its filing lane through hook delivery. */
export async function recheckNotice(ask, afterMs = 30 * 60 * 1000) {
  const age = afterMs < 3600000 ? `${Math.max(1, Math.round(afterMs / 60000))} min` : `${Math.round(afterMs / 3600000)} h`
  const text = `[unblock ${ask.ticket}] "${ask.title}" has waited ${age} for Alex. If it is still needed, run: unblock keep ${ask.ticket}. If it is handled or moot, close it with unblock_cancel (or: unblock close ${ask.ticket} <reason>). If his past answers settle it, quote his answer and its date in the note.`
  return postNotice(ask, 'unblock-recheck', text)
}

export function originFinishedText(ask) {
  // A page ask has no field list -- the page owns its names -- so the submission
  // ITSELF is what the notice has to carry. Rendering only declared fields sent
  // "origin finished; act or drop:" followed by nothing.
  const answers = ask.fields.length
    ? ask.fields.filter((field) => Object.hasOwn(ask.answers, field.name)).map((field) =>
        field.type === 'secret'
          ? field.label + ': (secret; collect with unblock_check ' + ask.ticket + ')'
          : field.label + ': ' + (typeof ask.answers[field.name] === 'string' ? ask.answers[field.name] : JSON.stringify(ask.answers[field.name])))
    : Object.entries(ask.answers ?? {}).map(([name, value]) => name + ': ' + (typeof value === 'string' ? value : JSON.stringify(value)))
  if (!ask.fields.length && ask.reply) answers.push('reply: ' + ask.reply)
  return ('[unblock ' + ask.ticket + '] Alex answered "' + ask.title + '" after the lane that filed it finished (origin finished; act or drop): ' + answers.join('; ')).slice(0, 700)
}

export async function originFinishedNotice(ask) {
  return postNotice(ask, 'unblock-origin-finished', originFinishedText(ask))
}

/**
 * Send one notice to the lane that filed the ask.
 *
 * The fleet has no `lane-post` binary, so spawning one is why an answer to a
 * finished origin was stored and nobody was told. pi-rooms is the transport
 * that exists: the notice becomes a message in that lane's inbox, where it
 * waits for the lane's next session — the semantics a finished origin needs.
 *
 * `UNBLOCK_LANE_POST_BIN` remains an explicit operator override: when it is set,
 * that binary is used exactly as before. It is unset in this fleet (there is
 * nothing to point at), so the default route is pi-rooms.
 *
 * Never throws into the answer path: the answer is already saved, and the worst
 * case here is an honest failure outcome plus one log line naming what is
 * missing.
 */
async function postNotice(ask, topic, text) {
  const pane = ask?.origin?.pane_id
  const override = process.env.UNBLOCK_LANE_POST_BIN
  if (override) return postLane(ask, override, pane, topic, text)
  const recipient = noticeRecipient(ask)
  if (!recipient) {
    console.error(`unblock: ${topic} for ${ask?.ticket ?? 'an ask'} not delivered: no pi-rooms recipient (lane_name=${ask?.origin?.lane_name ?? '-'}; pane ${pane ?? '-'} has no registration)`)
    return 'no-recipient'
  }
  return deliverNotice({ to: recipient.name, topic, text })
}

/** The explicit-override path: spawn the binary the operator named. */
function postLane(ask, bin, pane, topic, text) {
  if (!pane) return Promise.resolve('no-recipient')
  return new Promise((resolve) => {
    const child = spawn(bin,
      ['post', '--to', pane, '--from', 'unblock', '--kind', 'task',
        '--topic', topic, '--wake', 'auto', text],
      { stdio: 'ignore' })
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      resolve('failed')
    }, 5000)
    child.on('error', (error) => {
      clearTimeout(timer)
      // ENOENT says the hook-delivery binary is not installed on this host: a
      // configuration fact, not a fact about the pane. Reporting it as a delivery
      // failure is what turned three configuration errors into 'origin_unreachable'
      // and silently moved live asks out of Alex's queue. Say 'unavailable' so the
      // caller can record it without blaming the lane. See swarm-lyh.
      if (error?.code === 'ENOENT') console.error(`unblock: ${topic} for ${ask?.ticket ?? 'an ask'} has no transport: ${bin} not found on this host`)
      resolve(error?.code === 'ENOENT' ? 'unavailable' : 'failed')
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve(code === 0 ? 'sent' : 'failed')
    })
  })
}

export function remoteScopeHost(host) {
  if (!validScopeHost(host)) throw new Error('invalid scope host')
  return host !== undefined && !['localhost', hostname(), hostname().split('.')[0]].includes(host)
}

/** SSH runs a shell remotely, so quote every argument rather than joining raw text. */
export function scopePostCommand(bin, args, host) {
  if (!remoteScopeHost(host)) return { bin, args }
  const quote = value => "'" + String(value).replaceAll("'", "'\\''") + "'"
  const bulletinHome = process.env.UNBLOCK_REMOTE_BULLETIN_HOME
  const prefix = bulletinHome ? `env LANE_BULLETIN_HOME=${quote(bulletinHome)} ` : ''
  return { bin: 'ssh', args: ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '--', host, prefix + '"$HOME/.local/bin/lane-post" ' + args.map(quote).join(' ')] }
}

/** Registry entries (pi-rooms) with liveness by pid. */
function registryEntries() {
  try {
    return readdirSync(join(roomsRoot(), 'registry')).filter((f) => f.endsWith('.json')).flatMap((f) => {
      try { return [JSON.parse(readFileSync(join(roomsRoot(), 'registry', f), 'utf8'))] } catch { return [] }
    })
  } catch { return [] }
}
function alive(entry) {
  if (!entry?.pid) return false
  try { process.kill(entry.pid, 0); return true } catch { return false }
}

/**
 * Tom, 2026-12-13: if the filing lane is gone, deliver to its leader; if
 * both are gone, to Overlord. Leader = the *-leader lane registered in the
 * same herdr workspace as the filing pane. A live lane gets a pane prompt
 * when idle, else its pi-rooms inbox; a gone lane is skipped, not waited on.
 * Overlord is the last resort and gets the inbox even if not currently live.
 */
export async function answerNoticeChain(ask) {
  const entries = registryEntries()
  const byName = new Map(entries.map((e) => [e.name, e]))
  const lane = ask?.origin?.lane_name
  const workspaceId = String(ask?.origin?.pane_id || '').split(String.fromCharCode(58))[0]
  const leader = entries.find((e) => e.workspaceId === workspaceId && /-leader$/.test(e.name || ''))
  const candidates = []
  for (const name of [lane, leader?.name, 'overlord']) {
    if (name && !candidates.includes(name)) candidates.push(name)
  }
  for (const name of candidates) {
    const entry = byName.get(name)
    const isLast = name === 'overlord'
    if (!isLast && entry && !alive(entry)) continue
    if (!isLast && !entry) continue // unregistered = gone, escalate
    if (entry && alive(entry) && entry.paneId) {
      const outcome = await guardedAnswerNotice(entry.paneId, ask.ticket)
      if (outcome === 'sent') return { outcome: 'sent', to: name, via: 'pane' }
      if (outcome === 'missing' && !isLast) continue
    }
    const outcome = deliverNotice({ to: name, topic: 'unblock-answer', text: originFinishedText(ask) })
    if (outcome === 'sent') return { outcome: 'sent', to: name, via: 'inbox' }
  }
  return { outcome: 'no-recipient', to: null, via: null }
}
