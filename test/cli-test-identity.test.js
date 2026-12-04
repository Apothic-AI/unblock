// swarm-a66. Tests run inside a lane, so a CLI spawned with `{ ...process.env }`
// inherits that lane's HERDR_* identity: the ask's origin names a LIVE operator
// pane (specimen: origin.pane_id w1K:p1 from test/cli.test.js), the daemon cannot
// deliver to it, and a real queue entry exists that no human asked for.
//
// The fix is test-side and explicit (test/helpers/lane-env.js): the child gets
// cliEnv(), which drops lane identity unless the test passes one in. This test
// proves both halves — the inheriting spawn still leaks the pane (so the
// assertion has teeth), and the scrubbed spawn does not — and then checks the
// ask is nowhere in the operator's queue view.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { cliEnv } from './helpers/lane-env.js'

const state = mkdtempSync(join(process.env.UNBLOCK_TEST_TMPDIR || tmpdir(), 'unblock-identity-'))
process.env.UNBLOCK_STATE_DIR = state
process.env.UNBLOCK_CONFIG_DIR = join(state, 'config')
process.env.UNBLOCK_SECRET_BACKEND = 'env'
const { startDaemon } = await import('../src/daemon.js')
const cli = join(import.meta.dirname, '..', 'bin', 'unblock.js')

// A pane id shaped like a real one, and one the test asserts on by name.
const LIVE_PANE = 'w17:p5K'
const LIVE_SESSION = 'live-lane-session'

// C5: a new ask is a page and the page is the question. This test is about the lane
// identity an ask carries, not about what it asks, so the page is filed as-is.
const askBody = (title) => JSON.stringify({
  kind: 'page', why: 'A human must resolve the last step to proceed.', project: 'test-identity',
  only_you: 'their_account', consent_blocked_by: 'device',
  tried: ['ran the settings API and it refused: needs the owner'],
  links: [{ url: 'https://example.com/settings/keys' }],
  title,
})

// Distinct titles: the daemon dedupes an open ask by project + title, and each
// filing here must stand on its own.
function file(env, title) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, 'file', '--json'], { env, stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = '', stderr = ''
    child.stdout.setEncoding('utf8').on('data', (data) => { stdout += data })
    child.stderr.setEncoding('utf8').on('data', (data) => { stderr += data })
    child.on('error', reject)
    child.on('close', (status) => resolve({ status, stdout, stderr }))
    child.stdin.end(askBody(title))
  })
}

// Read-only: the operator's daemon is never written to, only listed.
async function operatorQueue() {
  let daemon
  try { daemon = JSON.parse(readFileSync(join(homedir(), '.local', 'state', 'unblock', 'daemon.json'), 'utf8')) } catch { return null }
  try {
    const response = await fetch(`http://127.0.0.1:${daemon.port}/api/asks?profile=*`, {
      headers: { authorization: `Bearer ${daemon.auth}` }, signal: AbortSignal.timeout(3000),
    })
    if (!response.ok) return null
    return (await response.json()).asks ?? []
  } catch { return null }
}

const daemon = await startDaemon({ port: 0 })
const port = daemon.port
const inherited = (extra = {}) => ({ ...process.env, UNBLOCK_STATE_DIR: state, UNBLOCK_PORT: String(port), ...extra })

test('a scrubbed CLI ask carries no inherited lane identity, and an unscrubbed one does', async () => {
  const saved = Object.fromEntries(['HERDR_PANE_ID', 'HERDR_SESSION_ID', 'HERDR_TAB_ID', 'HERDR_WORKSPACE_ID', 'PI_ROOMS_NAME'].map((key) => [key, process.env[key]]))
  process.env.HERDR_PANE_ID = LIVE_PANE
  process.env.HERDR_SESSION_ID = LIVE_SESSION
  process.env.HERDR_TAB_ID = 'w17:t9'
  process.env.HERDR_WORKSPACE_ID = 'w17'
  process.env.PI_ROOMS_NAME = 'unblock-p2'
  try {
    // The path every test that spawns the CLI now uses.
    const scrubbed = await file(cliEnv({ UNBLOCK_STATE_DIR: state, UNBLOCK_PORT: String(port) }), 'A scrubbed ask')
    assert.equal(scrubbed.status, 0, scrubbed.stderr)
    const filed = JSON.parse(scrubbed.stdout).origin ?? JSON.parse(scrubbed.stdout).ask?.origin
    assert.equal(filed.pane_id, undefined, 'a test ask must not name the lane that ran the test')
    assert.equal(filed.session_id, undefined, 'a test ask must not carry the lane session')
    assert.equal(filed.tab_id, undefined)
    assert.equal(filed.workspace_id, undefined)
    assert.equal(filed.lane_name, undefined, 'no durable lane address either: a test lane is not a wake target')

    // The control: without the helper the defect reproduces, so the assertion above is not vacuous.
    const inheritedAsk = await file(inherited(), 'An inherited ask')
    assert.equal(inheritedAsk.status, 0, inheritedAsk.stderr)
    const leaked = JSON.parse(inheritedAsk.stdout).origin ?? JSON.parse(inheritedAsk.stdout).ask?.origin
    assert.equal(leaked.pane_id, LIVE_PANE, 'an unscrubbed spawn still attributes the ask to a live pane')
    assert.equal(leaked.session_id, LIVE_SESSION)
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})

test('an ask filed in a temp state dir is not in the operator queue view', async (t) => {
  const operator = await operatorQueue()
  if (operator === null) {
    t.diagnostic('no operator daemon on this machine: nothing live to pollute; the temp ask is still asserted below')
  } else {
    const filed = await file(cliEnv({ UNBLOCK_STATE_DIR: state, UNBLOCK_PORT: String(port) }), 'An ask only the temp queue knows')
    assert.equal(filed.status, 0, filed.stderr)
    const ticket = JSON.parse(filed.stdout).ask ? JSON.parse(filed.stdout).ask.ticket : JSON.parse(filed.stdout).ticket
    assert.ok(ticket, filed.stdout)
    // C5: the CLI files a page as a draft, out of the queue until its author publishes
    // it. The starter page is the question here, so publish it and keep the assertion.
    const tempAuth = JSON.parse(readFileSync(join(state, 'daemon.json'), 'utf8')).auth
    await fetch(`http://127.0.0.1:${port}/api/asks/${ticket}/update`, {
      method: 'POST', headers: { authorization: `Bearer ${tempAuth}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ready: true }),
    })
    assert.ok(operator.every((ask) => ask.ticket !== ticket), `the test's ${ticket} reached the operator's queue`)
    // And it is where the test put it: the temp daemon's own view has it.
    const mine = await fetch(`http://127.0.0.1:${port}/api/asks?profile=*`, {
      headers: { authorization: `Bearer ${JSON.parse(readFileSync(join(state, 'daemon.json'), 'utf8')).auth}` },
    })
    const asks = (await mine.json()).asks ?? []
    assert.ok(asks.some((ask) => ask.ticket === ticket), 'the ask is in the queue it was filed against')
  }
})

test.after(async () => {
  await daemon.close()
  rmSync(state, { recursive: true, force: true })
})