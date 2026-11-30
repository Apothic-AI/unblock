// swarm-80z. A daemon must not pin the directory it was launched from, and a test
// instance must not outlive its test.
//
// Measured: pid 3601955 was launched from
// `~/Code/yellowstone-wt/unblock-p2/src/herdr-plugins/unblock` on 2026-11-28 and was
// still there 1d15h later, which is why that worktree could not be removed while 86
// others could — `grep -n chdir src/daemon.js` returned nothing. Beside it, five
// scratch state dirs from test instances, one of them with a daemon still in it.
//
// Two independent guards, because either alone is defeatable:
//   - the daemon moves its cwd to the state dir it owns (survives any launcher), and
//     exits when that state dir disappears (survives a SIGKILLed test process);
//   - the test helper reaps its child on exit, failure and interrupt, and also reaps
//     the daemon the CLI detaches into the same state dir.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, readlinkSync, realpathSync, rmSync } from 'node:fs'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import { bootDaemonInstance, ROOT, stopDaemonInstance, untilGone } from './helpers/daemon-instance.mjs'

const HELPER = pathToFileURL(join(import.meta.dirname, 'helpers', 'daemon-instance.mjs')).href
const PATHS = pathToFileURL(join(ROOT, 'plugin', 'paths.js')).href
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function until(check, ms, what) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const value = await check()
    if (value) return value
    await sleep(25)
  }
  assert.fail(`${what} did not happen within ${ms}ms`)
}

/** The cwd the kernel reports for a process, or null where /proc is unavailable. */
function processCwd(pid) {
  try {
    return realpathSync(readlinkSync(`/proc/${pid}/cwd`))
  } catch {
    return null
  }
}

/**
 * A runner that starts an instance with the shared helper and then ends the way the
 * test asks it to — normally, or on a signal — leaving the reaping to the helper.
 * It prints the pids it started so the test can assert on them afterwards.
 */
function spawnRunner(source, { env = {} } = {}) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', source], {
    cwd: ROOT,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  child.stdout.setEncoding('utf8').on('data', (data) => { output += data })
  child.stderr.setEncoding('utf8').on('data', (data) => { output += data })
  const closed = new Promise((resolve) => child.on('close', (code, signal) => resolve({ code, signal })))
  const printed = async () => {
    const line = await until(() => output.split('\n').find((entry) => entry.startsWith('{')), 30_000, 'the runner to report its pids')
    return JSON.parse(line)
  }
  return { child, closed, output: () => output, printed }
}

test('a daemon leaves the directory it was launched from and keeps serving', async () => {
  const daemon = await bootDaemonInstance({ cwd: ROOT })
  try {
    const cwd = await until(() => processCwd(daemon.pid), 10_000, 'the daemon cwd')
    if (cwd === null) return // no /proc on this host: the guard is asserted where it is readable
    assert.equal(cwd, realpathSync(daemon.state), 'the daemon moves into the state dir it owns')
    assert.ok(!cwd.startsWith(ROOT + sep), `a daemon must not pin the checkout it was launched from, got ${cwd}`)
    const health = await fetch(`${daemon.base}/api/health`, { headers: { authorization: `Bearer ${daemon.auth}` } })
    assert.equal(health.status, 200, 'the daemon still serves after the move')
  } finally {
    await stopDaemonInstance(daemon)
  }
})

test('a daemon exits when its state dir disappears', async () => {
  const daemon = await bootDaemonInstance()
  const port = daemon.port
  rmSync(daemon.state, { recursive: true, force: true })
  const result = await Promise.race([daemon.closed, sleep(15_000).then(() => null)])
  if (result === null) {
    daemon.child.kill('SIGKILL')
    assert.fail(`the daemon kept serving a state dir that no longer exists:\n${daemon.output()}`)
  }
  assert.equal(result.code, 0, `losing the state dir is a clean exit:\n${daemon.output()}`)
  assert.match(daemon.output(), /state dir .* is gone; exiting/)
  const answered = await fetch(`http://127.0.0.1:${port}/api/health`).then(() => true, () => false)
  assert.equal(answered, false, 'the port is released, not left listening')
  assert.equal(existsSync(join(daemon.state, 'daemon.json')), false, 'no record outlives the dir')
})

test('the helper reaps its child when the runner exits', async () => {
  const runner = spawnRunner(`
    import { bootDaemonInstance } from ${JSON.stringify(HELPER)}
    const instance = await bootDaemonInstance()
    console.log(JSON.stringify({ pid: instance.pid, state: instance.state }))
    process.exit(0)
  `)
  const { pid } = await runner.printed()
  const result = await runner.closed
  assert.equal(result.code, 0, runner.output())
  assert.ok(await untilGone(pid, 5000), `the reaper must kill the daemon when the runner exits:\n${runner.output()}`)
})

test('the helper reaps its child when the runner is interrupted', async () => {
  const runner = spawnRunner(`
    import { bootDaemonInstance } from ${JSON.stringify(HELPER)}
    const instance = await bootDaemonInstance()
    console.log(JSON.stringify({ pid: instance.pid, state: instance.state }))
  `)
  const { pid } = await runner.printed()
  // The bypass the specimen came through: a reaper reachable only from the test
  // body never runs when the runner is signalled instead of exiting.
  runner.child.kill('SIGTERM')
  const result = await runner.closed
  assert.equal(result.signal, null, 'the runner handles the signal instead of dying on it')
  assert.equal(result.code, 143, runner.output())
  assert.ok(await untilGone(pid, 5000), `the reaper must kill the daemon when the runner is interrupted:\n${runner.output()}`)
})

test('the helper reaps the daemon the CLI detaches into the same state dir', async () => {
  // The specimen shape: the CLI's `daemon()` in plugin/paths.js starts one detached
  // with cwd = the checkout and the inherited scratch state dir when the port stops
  // answering. No test body ever had a handle on that process.
  const runner = spawnRunner(`
    import { readFileSync, readlinkSync, realpathSync } from 'node:fs'
    import { bootDaemonInstance } from ${JSON.stringify(HELPER)}
    import { daemon } from ${JSON.stringify(PATHS)}
    const instance = await bootDaemonInstance()
    process.env.UNBLOCK_STATE_DIR = instance.state
    process.env.UNBLOCK_CONFIG_DIR = instance.state + '/config'
    process.env.UNBLOCK_PORT = '0'
    instance.child.kill('SIGKILL')
    await new Promise((resolve) => setTimeout(resolve, 300))
    try { await daemon({ start: true, timeoutMs: 6000 }) } catch { /* the client gives up; the daemon it spawned does not */ }
    let record = null
    for (let i = 0; i < 200 && !record; i += 1) {
      try {
        const parsed = JSON.parse(readFileSync(instance.state + '/daemon.json', 'utf8'))
        if (parsed.pid !== instance.pid) record = parsed
      } catch { /* not written yet */ }
      if (!record) await new Promise((resolve) => setTimeout(resolve, 50))
    }
    // Read the kernel's cwd here, while the daemon is certainly alive: this process
    // exits (and the reaper fires) as soon as it has printed.
    let cwd = null
    for (let i = 0; i < 200 && cwd === null; i += 1) {
      try { cwd = realpathSync(readlinkSync('/proc/' + record.pid + '/cwd')) } catch { /* still starting */ }
      if (cwd === null) await new Promise((resolve) => setTimeout(resolve, 50))
    }
    console.log(JSON.stringify({ pid: instance.pid, detached: record?.pid ?? null, state: instance.state, stateReal: realpathSync(instance.state), cwd }))
    process.exit(0)
  `)
  const { pid, detached, stateReal, cwd } = await runner.printed()
  assert.ok(Number.isInteger(detached), `the CLI did not detach a daemon into the scratch dir:\n${runner.output()}`)
  assert.notEqual(detached, pid, 'the detached daemon is a different process from the one the helper started')
  // A detached auto-start must not pin the checkout either.
  if (cwd !== null) assert.equal(cwd, stateReal, 'the detached daemon moves into its state dir too')
  await runner.closed
  assert.ok(await untilGone(detached, 5000), `the reaper must kill the detached daemon too:\n${runner.output()}`)
  assert.ok(await untilGone(pid, 5000), 'and the one the helper started')
})
