// swarm-28q: an answered ask that never reaches its lane must record that fact and
// be visible on a surface a human or lane reads.
//
// Measured before this test existed: an ask filed from a shell script has no
// verified pid on its origin, so routeFinished returned early — no notice, no
// "no pi-rooms recipient" line, and the ask absent from `unblock check`. The
// live specimen (ub_2fdkfn) sat at status `answered`, `routed_at` NULL, in no
// lane's inbox and in no listing. The answer existed in the database and nowhere
// else.
//
// Three outcomes, three recorded states, and they are asserted apart because each
// names a different repair:
//   routed          -> routed_at set, no delivery failure
//   no-recipient    -> delivery none + 'no_recipient'
//   unarmed-origin  -> delivery none + 'unarmed_origin'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const stateDir = mkdtempSync(join(tmpdir(), 'unblock-undelivered-'))
const scopingDir = join(stateDir, 'scoping')
const roomsDir = join(stateDir, 'rooms')
mkdirSync(scopingDir)
mkdirSync(roomsDir)
process.env.UNBLOCK_STATE_DIR = stateDir
process.env.UNBLOCK_CONFIG_DIR = join(stateDir, 'config')
process.env.UNBLOCK_SECRET_BACKEND = 'env'
process.env.UNBLOCK_SCOPING_DIR = scopingDir
process.env.UNBLOCK_LIVEDOC_APPROVALS = '0'
process.env.UNBLOCK_LINK_CHECK_MS = '1'
// Nothing here may read or write the operator's real pi-rooms store.
process.env.PI_ROOMS_DIR = roomsDir
for (const name of [
  'UNBLOCK_PORT', 'UNBLOCK_AUTH', 'UNBLOCK_ORIGIN_PID', 'HERDR_SESSION_ID', 'CLAUDE_SESSION_ID',
  // A lane name in this shell would make every origin addressable and hide the
  // no-recipient case behind the test runner's own environment.
  'UNBLOCK_LANE_NAME', 'HERDR_LANE_NAME', 'LANE_NAME', 'PI_ROOMS_NAME',
  // The default route must be pi-rooms, not the operator's lane-post override.
  'UNBLOCK_LANE_POST_BIN',
]) delete process.env[name]

// herdr stub: arming an origin asks this server which pane owns the pid.
const panePids = join(stateDir, 'pane-pids.json')
const members = new Map()
function paneMember(pane, pid) {
  members.set(pane, [...new Set([...(members.get(pane) || []), pid])])
  writeFileSync(panePids, JSON.stringify(Object.fromEntries(members)))
}
const herdr = join(stateDir, 'herdr-stub')
writeFileSync(herdr, `#!${process.execPath}
const fs = require('node:fs')
if (process.argv[3] === 'process-info') {
  const pane = process.argv[5]
  const pids = JSON.parse(fs.readFileSync(${JSON.stringify(panePids)}, 'utf8'))[pane] || []
  console.log(JSON.stringify({ result: { process_info: { pane_id: pane, foreground_processes: pids.map(pid => ({ pid, name: 'node' })) } } }))
} else console.log(JSON.stringify({ result: { pane: { agent_status: 'idle' } } }))
`)
writeFileSync(panePids, '{}')
chmodSync(herdr, 0o700)
process.env.HERDR_BIN_PATH = herdr

const cli = fileURLToPath(new URL('../bin/unblock.js', import.meta.url))
const { startDaemon, loadOrCreateSecret } = await import('../src/daemon.js')
const authSecret = loadOrCreateSecret()

const OFF = String(60 * 60 * 1000)
async function daemonWith(env) {
  const defaults = { UNBLOCK_SWEEP_MS: OFF, UNBLOCK_RECHECK_AFTER_MS: OFF, UNBLOCK_RECHECK_REPLY_MS: OFF }
  for (const [name, value] of Object.entries({ ...defaults, ...env })) process.env[name] = value
  const daemon = await startDaemon({ port: 0 })
  return { daemon, base: `http://127.0.0.1:${daemon.port}` }
}
async function json(base, pathname, options = {}) {
  const response = await fetch(`${base}${pathname}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authSecret}`, ...(options.headers || {}) },
  })
  return { response, body: await response.json() }
}
// C5: a new ask is a page, and the page is the question. A page is filed as a draft
// while its author writes it; a fixture that needs an open ask publishes the starter.
const decision = (title) => ({
  kind: 'page', purpose: 'decision', title, why: `The lane needs a call on ${title}.`,
  only_you: 'judgment', tried: ['The spec and past steers do not settle this.'],
})
async function file(base, ask, origin) {
  const res = await json(base, '/api/asks', { method: 'POST', body: JSON.stringify({ ask, origin }) })
  assert.equal(res.response.status, 201, JSON.stringify(res.body))
  if (res.body.status !== 'draft') return res.body
  const published = await json(base, `/api/asks/${res.body.ticket}/update`, { method: 'POST', body: JSON.stringify({ ready: true }) })
  return published.body.ask
}
const get = async (base, ticket) => (await json(base, `/api/asks/${ticket}`)).body
async function answer(base, ticket) {
  const res = await json(base, `/api/asks/${ticket}/answer`, { method: 'POST', body: JSON.stringify({ values: { answer: 'blue-7Q' } }) })
  assert.equal(res.response.status, 200, JSON.stringify(res.body))
  return res.body.ask
}
function cliEnv(extra = {}) {
  const env = { ...process.env, ...extra }
  for (const name of ['UNBLOCK_ORIGIN_PID', 'UNBLOCK_PORT', 'UNBLOCK_AUTH']) if (!(name in extra)) delete env[name]
  return env
}
// Async: the daemon runs in this process, so a blocking spawnSync would starve it.
function cliCommand(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args, '--json'], { env: cliEnv(), stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = '', stderr = ''
    const timer = setTimeout(() => child.kill(), 20000)
    child.stdout.setEncoding('utf8').on('data', (c) => { stdout += c })
    child.stderr.setEncoding('utf8').on('data', (c) => { stderr += c })
    child.on('error', reject)
    child.on('close', (status) => {
      clearTimeout(timer)
      assert.equal(status, 0, `unblock ${args.join(' ')} failed: ${stderr}`)
      resolve(JSON.parse(stdout))
    })
  })
}
// A process that stays alive until the test tells it to exit.
function sleeper() {
  const child = spawn(process.execPath, ['-e', 'process.stdin.resume(); process.stdin.on("end", () => process.exit(0))'], { stdio: ['pipe', 'ignore', 'ignore'] })
  const exited = new Promise((resolve) => child.once('exit', resolve))
  return { pid: child.pid, stop: async () => { child.stdin.end(); await exited } }
}
const inbox = (lane) => {
  const box = join(roomsDir, 'inbox', lane)
  return existsSync(box) ? readdirSync(box).filter((f) => f.endsWith('.json')) : []
}

test('routed: an answer to a finished, addressable lane is routed and records no delivery failure', async () => {
  const { daemon, base } = await daemonWith({})
  const seat = sleeper()
  try {
    paneMember('w6Z:p1', seat.pid)
    const ask = await file(base, decision('Route the wake'), { agent: 'pi', pane_id: 'w6Z:p1', pid: seat.pid, lane_name: 'wake-lane' })
    assert.equal(ask.origin.pid_verified, true, 'the origin is armed, so this exercises the routed path')
    await seat.stop()
    await answer(base, ask.ticket)
    const now = await get(base, ask.ticket)
    assert.equal(now.status, 'orphaned', 'a routed answer leaves the human queue')
    assert.ok(now.routed_at, 'and records when it was routed')
    assert.equal(now.delivery, undefined, 'a delivered answer carries no delivery failure')
    assert.equal(now.delivery_reason, undefined)
    assert.equal(now.undelivered_at, undefined)
    assert.equal(inbox('wake-lane').length, 1, 'the answer reached the lane through pi-rooms')
  } finally {
    await seat.stop()
    await daemon.close()
  }
})

test('no-recipient: an answered ask with no pi-rooms address records the outcome and is surfaced', async () => {
  const { daemon, base } = await daemonWith({})
  const seat = sleeper()
  try {
    paneMember('w6Z:p2', seat.pid)
    // No lane_name and no registry registration for this pane: the notice can be
    // attempted and has nowhere to go.
    const ask = await file(base, decision('Deliver to nobody'), { agent: 'pi', pane_id: 'w6Z:p2', pid: seat.pid })
    assert.equal(ask.origin.pid_verified, true)
    await seat.stop()
    await answer(base, ask.ticket)
    const now = await get(base, ask.ticket)
    assert.equal(now.delivery, 'none', 'the failure is recorded on the ask')
    assert.equal(now.delivery_reason, 'no_recipient', 'and names why, distinct from an unarmed origin')
    assert.equal(now.routed_at, undefined, 'it was not routed')
    assert.ok(now.undelivered_at, 'the outcome carries a timestamp')
    assert.equal(now.status, 'answered', 'the answer stays collectable')

    const aside = await cliCommand(['list', '--aside'])
    const listed = aside.asks.find((a) => a.ticket === ask.ticket)
    assert.ok(listed, '`unblock list --aside` surfaces an answered, undelivered ask')
    assert.equal(listed.delivery, 'none')
    const check = await cliCommand(['check'])
    const reported = check.undelivered.find((a) => a.ticket === ask.ticket)
    assert.ok(reported, '`unblock check` reports it instead of saying nothing is waiting')
    assert.equal(reported.delivery_reason, 'no_recipient')
  } finally {
    await seat.stop()
    await daemon.close()
  }
})

test('unarmed-origin: an answered ask whose origin never armed records unarmed_origin, not no_recipient', async () => {
  const { daemon, base } = await daemonWith({})
  try {
    // The ub_2fdkfn shape: filed from a shell, so the origin records no pid and
    // nothing proves the lane outlived the answer.
    const ask = await file(base, decision('Answer to an unarmed origin'), { agent: 'pi', pane_id: 'w6Z:p3', lane_name: 'shell-lane' })
    assert.equal(ask.origin.pid_verified, undefined, 'the origin was refused, which is the specimen shape')
    await answer(base, ask.ticket)
    const now = await get(base, ask.ticket)
    assert.equal(now.delivery, 'none')
    assert.equal(now.delivery_reason, 'unarmed_origin', 'the unarmed path keeps its own reason')
    assert.equal(now.routed_at, undefined)
    assert.equal(now.status, 'answered', 'the answer stays collectable by ticket')
    assert.deepEqual(inbox('shell-lane'), [], 'nothing was delivered to a lane that was never addressable that way')
    const check = await cliCommand(['check'])
    assert.ok(check.undelivered.some((a) => a.ticket === ask.ticket && a.delivery_reason === 'unarmed_origin'))
  } finally {
    await daemon.close()
  }
})

test('a recorded outcome is written once, so a later sweep cannot overwrite the reason', async () => {
  const { daemon, base } = await daemonWith({ UNBLOCK_SWEEP_MS: '150' })
  try {
    const ask = await file(base, decision('Record once'), { agent: 'pi', pane_id: 'w6Z:p4' })
    await answer(base, ask.ticket)
    const first = await get(base, ask.ticket)
    assert.equal(first.delivery_reason, 'unarmed_origin')
    await new Promise((resolve) => setTimeout(resolve, 400))
    await daemon.sweep()
    const later = await get(base, ask.ticket)
    assert.equal(later.delivery_reason, 'unarmed_origin', 'the recorded reason is durable')
    assert.equal(later.undelivered_at, first.undelivered_at, 'and is not restamped by a sweep')
    assert.equal(readFileSync(panePids, 'utf8') !== '', true)
  } finally {
    await daemon.close()
  }
})