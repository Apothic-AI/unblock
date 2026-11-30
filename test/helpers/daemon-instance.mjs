/**
 * A daemon instance for a test, and the reaper that guarantees it does not
 * outlive the test (swarm-80z).
 *
 * Measured defect: five scratch state dirs from test instances, all created in a
 * three-minute window on 2026-11-28, and one of them — `park-dbg2-ZMQzzr` — still
 * had a daemon in it 1d15h after its test ended: 0 established connections, a
 * queue file unlinked underneath it, and the cwd of the worktree it was launched
 * from pinned the whole time. Four of the five reaped correctly, so the reaper
 * was not missing; it was bypassable. Two ways:
 *
 *   1. It ran in the test body, so a failing test, a killed runner, or an
 *      interrupt skipped it. The bypassable shape is a `stop()` that only the
 *      happy path reaches.
 *   2. It only knew about the daemon it started. When the port stops answering,
 *      the CLI's `daemon()` in plugin/paths.js starts one DETACHED, with
 *      `cwd` = the checkout and the inherited environment — including the
 *      scratch `UNBLOCK_STATE_DIR`. That is the specimen exactly: a separate
 *      `node .../src/daemon.js` process that no test body had a handle on.
 *
 * So the reaper here is registered once per process and runs on `exit` and on
 * SIGINT/SIGTERM/SIGHUP, reaps the child, then any daemon named by the scratch
 * `daemon.json` that is not that child (the detached one), then removes the
 * scratch dir. It is the second defence that matters most: the daemon exits by
 * itself when its state dir disappears (src/daemon.js, `onStateDirGone`), and
 * that one survives a SIGKILLed runner, which no parent-side reaper can.
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cliEnv } from './lane-env.js'

export const ROOT = join(import.meta.dirname, '..', '..')
const DAEMON = join(ROOT, 'src', 'daemon.js')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** Every instance this process started and has not yet reaped. */
const live = new Set()
/** Scratch state dirs this process created, including in-process daemons'. */
const scratchDirs = new Set()
let handlersInstalled = false

/**
 * Register a scratch state dir for removal when this process ends.
 *
 * For a daemon this helper does not spawn — `test/helpers/tui-fixture.mjs` runs one
 * in-process — the process cannot leak, but the directory does: 919 `unblock-frame-*`
 * dirs had accumulated in the temp dir by 2026-11-30, from a fixture that created one
 * per boot and removed none.
 */
export function trackScratchDir(dir) {
  installHandlers()
  scratchDirs.add(dir)
  return dir
}

const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/**
 * Kill a process and its group, synchronously, so it also works from an `exit`
 * handler. The child is spawned detached, which makes it the leader of its own
 * group: killing `-pid` takes any helper it spawned with it, and cannot reach
 * this test process.
 */
function killSync(pid) {
  if (!pid || pid === process.pid) return
  try { process.kill(-pid, 'SIGKILL') } catch { /* not a group leader */ }
  try { process.kill(pid, 'SIGKILL') } catch { /* already gone */ }
}

/** A detached daemon that the CLI started into this instance's state dir, if any. */
function detachedDaemonPid(state) {
  try {
    const record = JSON.parse(readFileSync(join(state, 'daemon.json'), 'utf8'))
    return Number.isInteger(record?.pid) ? record.pid : null
  } catch {
    return null
  }
}

function reapSync(instance) {
  killSync(instance.pid)
  const detached = detachedDaemonPid(instance.state)
  if (detached && detached !== instance.pid) killSync(detached)
  try { rmSync(instance.state, { recursive: true, force: true }) } catch { /* best effort in an exit handler */ }
  instance.reaped = true
}

function reapAllSync() {
  for (const instance of live) reapSync(instance)
  live.clear()
  for (const dir of scratchDirs) {
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* best effort in an exit handler */ }
  }
  scratchDirs.clear()
}

function installHandlers() {
  if (handlersInstalled) return
  handlersInstalled = true
  // A test that fails throws through here; a runner that is interrupted does not
  // run `exit` at all, so the signals are handled explicitly.
  process.on('exit', reapAllSync)
  for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) {
    process.once(signal, () => {
      reapAllSync()
      process.exit(code)
    })
  }
}

async function until(check, ms, what) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const value = await check()
    if (value) return value
    await sleep(25)
  }
  throw new Error(`${what} did not happen within ${ms}ms`)
}

/**
 * Start a daemon as its own process on a scratch state dir.
 *
 * `UNBLOCK_PORT` defaults to 0 (an ephemeral port the kernel picks) — never the
 * production 4488 — and the record in the scratch dir names the port it got.
 */
export async function bootDaemonInstance({ env = {}, cwd = ROOT } = {}) {
  installHandlers()
  const state = mkdtempSync(join(tmpdir(), 'unblock-instance-'))
  const child = spawn(process.execPath, [DAEMON], {
    cwd,
    // Detached so the reaper can kill the whole group without touching the runner,
    // and so a daemon that outlives a SIGKILLed runner has no controlling terminal.
    detached: true,
    env: {
      ...cliEnv(),
      UNBLOCK_STATE_DIR: state,
      UNBLOCK_CONFIG_DIR: join(state, 'config'),
      UNBLOCK_SECRET_BACKEND: 'env',
      UNBLOCK_PORT: '0',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  child.stdout.setEncoding('utf8').on('data', (data) => { output += data })
  child.stderr.setEncoding('utf8').on('data', (data) => { output += data })
  const closed = new Promise((resolve) => child.on('close', (code, signal) => resolve({ code, signal })))
  const instance = {
    child,
    pid: child.pid,
    state,
    closed,
    reaped: false,
    output: () => output,
    alive: () => !instance.reaped && alive(instance.pid),
    record: null,
  }
  live.add(instance)
  try {
    instance.record = await until(() => {
      try { return JSON.parse(readFileSync(join(state, 'daemon.json'), 'utf8')) } catch { return null }
    }, 20_000, 'the daemon record')
  } catch (error) {
    reapSync(instance)
    live.delete(instance)
    throw new Error(`${error.message}\n${output}`)
  }
  instance.port = instance.record.port
  instance.base = `http://127.0.0.1:${instance.port}`
  instance.auth = instance.record.auth
  return instance
}

/**
 * Stop the instance and prove it is gone. Safe to call twice, and safe after the
 * daemon has already exited by itself.
 */
export async function stopDaemonInstance(instance) {
  if (instance.reaped) return { code: instance.child.exitCode, signal: instance.child.signalCode }
  if (instance.alive()) instance.child.kill('SIGTERM')
  const result = await Promise.race([instance.closed, sleep(15_000).then(() => null)])
  if (result === null) killSync(instance.pid)
  const detached = detachedDaemonPid(instance.state)
  if (detached && detached !== instance.pid) killSync(detached)
  instance.reaped = true
  live.delete(instance)
  scratchDirs.delete(instance.state)
  rmSync(instance.state, { recursive: true, force: true })
  await assertGone(instance.pid)
  return result ?? { code: null, signal: 'SIGKILL' }
}

/** Resolve true once the pid is gone, false if it is still there at the deadline. */
export async function untilGone(pid, ms = 5000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (!alive(pid)) return true
    await sleep(25)
  }
  return !alive(pid)
}

/**
 * Throw unless the pid is gone. A killed process is a zombie until its parent
 * reaps it, so this waits rather than reading one `kill(pid, 0)`.
 */
export async function assertGone(pid, what = `pid ${pid}`) {
  if (await untilGone(pid)) return
  killSync(pid)
  throw new Error(`${what} was still alive after its test ended`)
}
