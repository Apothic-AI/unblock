// swarm-d1n. src/daemon.js had exactly two ways out: losing the port race to a
// healthy daemon, and SIGINT/SIGTERM. A daemon that a CLI, an MCP start or a test
// caused to start therefore outlived its client and the test, still listening:
// specimen daemon 3105691 held 127.0.0.1:39139 after both the park client and the
// runner were gone, and each run accumulated one more listener and state dir.
//
// UNBLOCK_IDLE_EXIT_MS is the exit window. Unset (the default, and what the
// supervised production unit runs with) means resident: the daemon only stops on a
// signal. When set, the daemon exits 0 after that many milliseconds with no client
// and no request — where a client is a request in flight or any open event stream.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { cliEnv } from './helpers/lane-env.js'

const ROOT = join(import.meta.dirname, '..')
const DAEMON = join(ROOT, 'src', 'daemon.js')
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

// The daemon as a separate process, because an idle exit calls process.exit and an
// in-process daemon would take the test runner with it. That is also the shape the
// defect had: a process nobody's harness owned.
async function boot(extra = {}) {
  const state = mkdtempSync(join(tmpdir(), 'unblock-idle-'))
  const child = spawn(process.execPath, [DAEMON], {
    cwd: ROOT,
    env: { ...cliEnv(), UNBLOCK_STATE_DIR: state, UNBLOCK_CONFIG_DIR: join(state, 'config'), UNBLOCK_SECRET_BACKEND: 'env', UNBLOCK_PORT: '0', ...extra },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  child.stdout.setEncoding('utf8').on('data', (data) => { output += data })
  child.stderr.setEncoding('utf8').on('data', (data) => { output += data })
  const closed = new Promise((resolve) => child.on('close', (code, signal) => resolve({ code, signal })))
  const record = await until(() => {
    try { return JSON.parse(readFileSync(join(state, 'daemon.json'), 'utf8')) } catch { return null }
  }, 20_000, 'the daemon record')
  assert.ok(record.port > 0, 'the daemon bound a port')
  const alive = () => child.exitCode === null && child.signalCode === null
  const stop = async () => {
    if (alive()) child.kill('SIGTERM')
    const result = await closed
    rmSync(state, { recursive: true, force: true })
    return result
  }
  return { child, state, record, closed, alive, stop, output: () => output }
}

test('with no window set the daemon stays resident, as production runs it', async () => {
  const daemon = await boot()
  try {
    await sleep(2500)
    assert.ok(daemon.alive(), `a daemon with no idle window must stay up:\n${daemon.output()}`)
  } finally {
    const result = await daemon.stop()
    assert.equal(result.code, 0, 'SIGTERM still shuts it down cleanly')
  }
})

test('with a small window the daemon exits 0 on its own and leaves no port record', async () => {
  const daemon = await boot({ UNBLOCK_IDLE_EXIT_MS: '300' })
  const result = await Promise.race([daemon.closed, sleep(15_000).then(() => null)])
  if (result === null) {
    daemon.child.kill('SIGKILL')
    assert.fail(`the daemon did not exit within 15s despite UNBLOCK_IDLE_EXIT_MS=300:\n${daemon.output()}`)
  }
  assert.equal(result.code, 0, `an idle exit is clean:\n${daemon.output()}`)
  assert.match(daemon.output(), /no clients and no requests for 300 ms/)
  assert.equal(existsSync(join(daemon.state, 'daemon.json')), false, 'the port record is dropped on the way out')
  rmSync(daemon.state, { recursive: true, force: true })
})

test('a connected client keeps the daemon up until it disconnects', async () => {
  const daemon = await boot({ UNBLOCK_IDLE_EXIT_MS: '1200' })
  const stream = await new Promise((resolve, reject) => {
    const request = http.get({
      host: '127.0.0.1', port: daemon.record.port, path: '/api/events',
      headers: { authorization: `Bearer ${daemon.record.auth}` },
    }, (response) => resolve({ request, response }))
    request.on('error', reject)
  })
  try {
    assert.equal(stream.response.statusCode, 200)
    // Well past the window, with nothing but the open stream.
    await sleep(2200)
    assert.ok(daemon.alive(), `an open event stream is a client:\n${daemon.output()}`)
  } finally {
    stream.request.destroy()
  }
  const result = await Promise.race([daemon.closed, sleep(15_000).then(() => null)])
  if (result === null) {
    daemon.child.kill('SIGKILL')
    assert.fail(`the daemon did not exit after its last client left:\n${daemon.output()}`)
  }
  assert.equal(result.code, 0, daemon.output())
  rmSync(daemon.state, { recursive: true, force: true })
})