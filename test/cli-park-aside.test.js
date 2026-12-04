// park must reach an outcome, not poll a question nobody can see. Before this,
// an ask the operator set aside kept status 'open' and park polled every 3 s up
// to its 24 h deadline (swarm-eec: a live specimen sat 4 h 31 m on exactly that).
// The state is the same when an ask is set aside, kept, and hidden again, so both
// branches are asserted here, and 'answered' stays the outcome that returns words.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { cliEnv } from './helpers/lane-env.js'

const state = mkdtempSync(join(process.env.UNBLOCK_TEST_TMPDIR || tmpdir(), 'unblock-park-'))
process.env.UNBLOCK_STATE_DIR = state
process.env.UNBLOCK_CONFIG_DIR = join(state, 'config')
process.env.UNBLOCK_SECRET_BACKEND = 'env'
const { startDaemon } = await import('../src/daemon.js')
const cli = join(import.meta.dirname, '..', 'bin', 'unblock.js')
// One body per test: the daemon dedupes a second identical open ask, which would
// point a later park at an earlier test's ticket.
const body = (title, key) => JSON.stringify({
  // C5: a new ask is a page. `unblock park` publishes the page before it waits,
  // because a draft would never be answerable while the call blocks.
  ask: {
    kind: 'page', purpose: 'question', why: 'A human must choose before the next step.', project: 'park-aside',
    only_you: 'judgment', title,
  },
  // One agent identity per test: an agent may be parked on only one ask at a time.
  origin: { agent: 'cli', session_id: `cli-park-aside-${key}` },
})

const daemon = await startDaemon({ port: 0 })
const port = daemon.port
const auth = () => JSON.parse(readFileSync(join(state, 'daemon.json'), 'utf8')).auth
const api = async (path, body = {}) => {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${auth()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: response.status, json: await response.json() }
}
const asks = async () => {
  const response = await fetch(`http://127.0.0.1:${port}/api/asks?profile=*`, { headers: { authorization: `Bearer ${auth()}` } })
  return (await response.json()).asks ?? []
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// park polls every 3 s in production. A test that changes the ask's state itself
// needs a cadence that can observe the change promptly, not wait the round out.
function park(title, key, extra = {}) {
  const child = spawn(process.execPath, [cli, 'park', '--json'], {
    env: { ...cliEnv(), UNBLOCK_STATE_DIR: state, UNBLOCK_PORT: String(port), UNBLOCK_PARK_POLL_MS: '400', ...extra },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let stdout = '', stderr = ''
  child.stdout.setEncoding('utf8').on('data', (data) => { stdout += data })
  child.stderr.setEncoding('utf8').on('data', (data) => { stderr += data })
  const done = new Promise((resolve, reject) => {
    child.on('error', reject)
    child.on('close', (status) => resolve({ status, stdout, stderr }))
  })
  child.stdin.end(body(title, key))
  return { child, done }
}

async function filedTicket(parked, title) {
  const end = Date.now() + 15_000
  while (Date.now() < end) {
    const found = (await asks()).find((ask) => ask.title === title && ask.status === 'open')
    if (found) return found.ticket
    await sleep(25)
  }
  parked.child.kill()
  const result = await parked.done.catch(() => ({ stderr: '' }))
  assert.fail(`park filed no ask within 15s: ${result.stderr}`)
}

// A branch that never fires must fail the test, not hang the runner.
async function finished(parked, within = 15_000) {
  const outcome = await Promise.race([
    parked.done,
    sleep(within).then(() => null),
  ])
  if (!outcome) {
    parked.child.kill()
    await parked.done.catch(() => {})
    assert.fail(`park did not reach an outcome within ${within}ms`)
  }
  return outcome
}

test('park returns the answer when the ask is answered', async () => {
  const parked = park('Answered ask', 'answered')
  try {
    const ticket = await filedTicket(parked, 'Answered ask')
    assert.equal((await api(`/api/asks/${ticket}/answer`, { values: { answer: 'the parked value' } })).status, 200)
    const result = await finished(parked)
    assert.equal(result.status, 0, result.stderr)
    assert.equal(JSON.parse(result.stdout).ask.status, 'collected')
    assert.match(result.stdout, /the parked value/)
  } finally {
    parked.child.kill()
    await parked.done.catch(() => {})
  }
})

test('park exits with the set-aside reason instead of polling to the deadline', async () => {
  const parked = park('Set aside ask', 'aside')
  try {
    const ticket = await filedTicket(parked, 'Set aside ask')
    assert.equal((await api(`/api/asks/${ticket}/aside`, { reason: 'operator set this aside' })).status, 200)
    const started = Date.now()
    const result = await finished(parked, 10_000)
    assert.equal(result.status, 7, `a set-aside ask is its own outcome, not a timeout: ${result.stderr}`)
    assert.match(result.stderr, new RegExp(`ask ${ticket} is set aside \\(operator set this aside\\)`))
    assert.match(result.stderr, new RegExp(`unblock keep ${ticket}`))
    assert.ok(Date.now() - started < 10_000)
  } finally {
    parked.child.kill()
    await parked.done.catch(() => {})
  }
})

test('park reports the same state when an ask is kept and hidden again', async () => {
  // Production cadence: the aside/keep/aside triple must land between two polls, so this
  // case uses the 3 s interval a real park uses rather than the fast one the others set.
  const parked = park('Re-hidden ask', 'rehidden', { UNBLOCK_PARK_POLL_MS: '3000' })
  try {
    const ticket = await filedTicket(parked, 'Re-hidden ask')
    // Shown again, then hidden again: one request each, well inside the 3 s poll window,
    // so the poll that sees the ask sees the LAST state, not the first aside.
    assert.equal((await api(`/api/asks/${ticket}/aside`, { reason: 'first sweep' })).status, 200)
    assert.equal((await api(`/api/asks/${ticket}/keep`, {})).status, 200)
    assert.equal((await api(`/api/asks/${ticket}/aside`, { reason: 'weekly sweep again' })).status, 200)
    const result = await finished(parked, 20_000)
    assert.equal(result.status, 7, `a re-hidden ask is the same outcome: ${result.stderr}`)
    // Which poll wins is a race between the test's three requests and the cadence; the
    // state it reports is not. Both readings are the same set-aside outcome, so assert
    // that, the ticket and the way back — not the specific sweep that happened to be seen.
    assert.match(result.stderr, new RegExp(`ask ${ticket} is set aside \\((?:first sweep|weekly sweep again)\\)`))
    assert.match(result.stderr, new RegExp(`unblock keep ${ticket}`))
  } finally {
    parked.child.kill()
    await parked.done.catch(() => {})
  }
})

test('park still fails when the ask is cancelled', async () => {
  const parked = park('Cancelled ask', 'cancelled')
  try {
    const ticket = await filedTicket(parked, 'Cancelled ask')
    assert.equal((await api(`/api/asks/${ticket}/cancel`, { note: 'no longer needed' })).status, 200)
    const result = await finished(parked, 10_000)
    assert.equal(result.status, 5, result.stderr)
  } finally {
    parked.child.kill()
    await parked.done.catch(() => {})
  }
})

test.after(async () => {
  await daemon.close()
  rmSync(state, { recursive: true, force: true })
})
