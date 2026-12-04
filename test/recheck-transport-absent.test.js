// The recheck nudge is the feature: "this has waited, keep or close it". When it cannot be
// delivered, the old code counted three failed deliveries, stamped set_aside_at with
// set_aside_reason='origin_unreachable', and dropped the ask out of today's queue — a
// configuration absence recorded as a fact about the lane, which is how 16 real asks were
// hidden and then closed by hand (swarm-lyh).
//
// This scenario forces each way delivery can fail and proves the outcome is an error on the
// ask, visible while the ask stays in the queue, never a set-aside and never 'no_reply':
//   1. the hook-delivery binary is not installed  -> transport_unavailable, no failure count
//   2. the binary exists and exits non-zero       -> delivery_failed, three attempts, then stop
//   3. an operator keeps the ask                  -> the error clears and the nudge resumes
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const stateDir = mkdtempSync(join(tmpdir(), 'unblock-recheck-error-'))
Object.assign(process.env, {
  UNBLOCK_STATE_DIR: stateDir,
  UNBLOCK_CONFIG_DIR: join(stateDir, 'config'),
  UNBLOCK_SECRET_BACKEND: 'env',
  UNBLOCK_RECHECK_AFTER_MS: '300',
  // Long enough that nothing here can become the legitimate 'no_reply' set-aside.
  UNBLOCK_RECHECK_REPLY_MS: String(60 * 60 * 1000),
  UNBLOCK_SWEEP_MS: String(60 * 60 * 1000),
})
const absentBin = join(stateDir, 'no-such-directory', 'lane-post')
const failingBin = join(stateDir, 'lane-post-fails')
const workingBin = join(stateDir, 'lane-post-works')
writeFileSync(failingBin, '#!/bin/sh\nexit 1\n')
writeFileSync(workingBin, '#!/bin/sh\nexit 0\n')
chmodSync(failingBin, 0o700)
chmodSync(workingBin, 0o700)
process.env.UNBLOCK_LANE_POST_BIN = absentBin

const { startDaemon, loadOrCreateSecret } = await import('../src/daemon.js')
const authSecret = loadOrCreateSecret()
const cli = fileURLToPath(new URL('../bin/unblock.js', import.meta.url))

async function json(base, pathname, options = {}) {
  const response = await fetch(`${base}${pathname}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authSecret}`, ...(options.headers || {}) },
  })
  return { response, body: await response.json() }
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
// C5: a new ask is a page; filed as a draft until its author publishes it. These tests
// are about the recheck notice, so each one files and publishes, and nothing else changes.
const decision = (title) => ({
  kind: 'page', purpose: 'decision', title, why: `The lane needs a call on ${title}.`,
  only_you: 'judgment', tried: ['The spec and past steers do not settle this.'],
})
async function filed(base, ask, origin) {
  const { body } = await json(base, '/api/asks', { method: 'POST', body: JSON.stringify({ ask, origin }) })
  assert.equal(body.ticket !== undefined, true, JSON.stringify(body))
  if (body.status !== 'draft') return body
  const updated = await json(base, `/api/asks/${body.ticket}/update`, { method: 'POST', body: JSON.stringify({ ready: true }) })
  return updated.body.ask
}

/** Run a command without blocking this process's event loop: the daemon under test runs in it. */
function run(args, env = process.env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('close', (status) => resolve({ status, stdout, stderr }))
  })
}

/** Run the sweep with console.error captured, so the operator-facing log line is asserted too. */
async function sweepCapturingLog(daemon) {
  const lines = []
  const original = console.error
  console.error = (...args) => { lines.push(args.join(' ')) }
  try { await daemon.sweep() } finally { console.error = original }
  return lines.join('\n')
}

test('an undeliverable recheck is an error on the ask, not a set-aside and not no_reply', async () => {
  const daemon = await startDaemon({ port: 0 })
  const base = `http://127.0.0.1:${daemon.port}`
  try {
    const absent = await filed(base, decision('Pick the release note'), { agent: 'claude', pane_id: 'w5H:pT1' })
    await wait(350)

    // 1. No transport installed. The absence is recorded once and stops the retry loop, but
    // the ask stays exactly where Alex can see it, with nothing blamed on the pane.
    const log = await sweepCapturingLog(daemon)
    const one = (await json(base, `/api/asks/${absent.ticket}`)).body
    assert.equal(one.status, 'open')
    assert.equal(one.set_aside_at, undefined, 'the ask does not leave today\'s queue')
    assert.equal(one.set_aside_reason, undefined, 'and no reason is recorded about the lane')
    assert.equal(one.recheck_failures, 0, 'an absent binary is not a failed delivery attempt')
    assert.ok(one.recheck_error_at, 'the ask says why the reminder never arrived')
    assert.equal(one.recheck_error_reason, 'transport_unavailable')
    assert.match(log, /no transport: .*lane-post not found/, 'the log names the binary it tried')

    // The error is visible where the operator looks, and the ask is in the band they read.
    const listed = await run([cli, 'list'])
    assert.equal(listed.status, 0, listed.stderr)
    assert.match(listed.stdout, new RegExp(absent.ticket), 'the ask is still in `unblock list`')
    assert.match(listed.stdout, /recheck not delivered: transport_unavailable/)

    // 2. A transport that exists and refuses the notice: three attempts, then give up — as an
    // error, with the ask still in the queue. This is the case that used to become
    // set_aside_reason='origin_unreachable' after three rounds.
    process.env.UNBLOCK_LANE_POST_BIN = failingBin
    const refused = await filed(base, decision('Pick the empty state copy'), { agent: 'claude', pane_id: 'w5H:pT2' })
    await wait(350)
    for (let i = 0; i < 4; i += 1) await sweepCapturingLog(daemon)
    const two = (await json(base, `/api/asks/${refused.ticket}`)).body
    assert.equal(two.recheck_failures, 3, 'three delivery attempts, then no more')
    assert.equal(two.recheck_error_reason, 'delivery_failed')
    assert.ok(two.recheck_error_at)
    assert.equal(two.set_aside_at, undefined, 'a delivery failure never hides the ask')
    assert.notEqual(two.set_aside_reason, 'no_reply', 'and is never recorded as "no reply yet"')
    assert.notEqual(two.set_aside_reason, 'origin_unreachable', 'nor as a statement about the pane')
    assert.equal(two.status, 'open')
    assert.equal(two.rechecked_at, undefined, 'nothing was delivered, so nothing claims it was')

    // 3. `keep` is "put it back in today's queue". It clears the recorded error, so a nudge
    // that could not be delivered resumes instead of being suppressed forever.
    process.env.UNBLOCK_LANE_POST_BIN = workingBin
    const kept = await json(base, `/api/asks/${absent.ticket}/keep`, { method: 'POST', body: '{}' })
    assert.equal(kept.response.status, 200, JSON.stringify(kept.body))
    assert.equal(kept.body.ask.recheck_error_at, undefined, 'keep clears the recorded delivery error')
    assert.equal(kept.body.ask.recheck_unavailable_at, undefined)
    await sweepCapturingLog(daemon)
    const after = (await json(base, `/api/asks/${absent.ticket}`)).body
    assert.ok(after.rechecked_at, 'the nudge resumes once a transport exists')
    assert.equal(after.recheck_error_at, undefined)
  } finally {
    await daemon.close()
  }
})
