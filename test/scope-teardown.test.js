// Owner: scope-teardown (swarm-rsw3, 2026-12-04).
// Contract: startScopeHarness().close() returns only after every process the harness's daemon started has EXITED, so
// the temp root it removes has no live writer in it. A teardown that removes a directory still in use is not litter:
// it damages whatever else is running, which is why the ENOTEMPTY landed on a different explainer-answer test each run.
// These fixtures keep a writer alive past close() on purpose, so the ordering is asserted, not hoped for.
//
// Both stubs write into the harness temp root (the directory close() removes) and record their own pid and the moment
// they finish in an evidence dir OUTSIDE that root, so each assertion is "this pid had already exited when close()
// returned" — a fact read from the process table, never a sleep.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { anchorInSection } from '../src/scope-doc.js'
import { human, startScopeHarness } from './scope-harness.js'

const at = '2026-12-04T00:00:00Z'
const sections = [{ id: 'title', heading: 'Teardown', body_md: 'The doc the writer answers against.' }]
// A real source dir: an explainer refuses `sources: []`, and the answerer's cwd is the first one.
const source = realpathSync(mkdtempSync(join(tmpdir(), 'teardown-src-')))
writeFileSync(join(source, 'writer.ts'), 'export const writes = true\n')
const explainer = (slug) => ({ version: 2, slug, title: 'Teardown', pane: 'w5H:pQA', kind: 'explainer',
  sources: [source], revision: 1, updated_at: at, doc: { sections }, threads: [] })

const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
async function until(check, what, ms = 8000) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) { if (check()) return; await new Promise((resolve) => setTimeout(resolve, 20)) }
  assert.fail(`${what} not reached within ${ms}ms`)
}

// One evidence dir per test: the stubs are the only writers, and a dir shared across tests is a dir the previous
// test's cleanup deletes underneath the next one.
function evidenceDir() {
  const dir = mkdtempSync(join(tmpdir(), 'teardown-evidence-'))
  const file = join(dir, 'events.log')
  const events = () => { try { return readFileSync(file, 'utf8') } catch { return '' } }
  const pidOf = (label) => Number(events().match(new RegExp(`^${label} pid=(\\d+)$`, 'm'))?.[1] ?? 0)
  return { dir, file, events, pidOf }
}

// An answerer that answers at once, so the daemon reaches the fire-and-forget lane-post below.
function installFastAnswerer(dir, evidence) {
  const bin = join(dir, 'fast-answerer-stub')
  writeFileSync(bin, `#!/usr/bin/env node
const fs = require('node:fs')
fs.appendFileSync(${JSON.stringify(evidence)}, 'fast-answerer pid=' + process.pid + '\\n')
process.stdin.setEncoding('utf8')
process.stdin.on('data', () => {})
process.stdin.on('end', () => {
  // Flush before exiting: a pipe write is asynchronous, and exiting first loses the result.
  process.stdout.write(JSON.stringify({ type: 'result', is_error: false, result: 'Answer: yes, it waits.' }) + '\\n', () => process.exit(0))
})
`)
  chmodSync(bin, 0o700)
  return bin
}

// An answerer that writes into the harness temp root for 600 ms and refuses SIGTERM. 600 ms is deliberately longer
// than the 5 x 50 ms retries the harness used to rely on: a retry cannot outlast a writer, it only loses the same
// race more slowly.
function installSlowWriter(dir, evidence) {
  const bin = join(dir, 'slow-answerer-stub')
  writeFileSync(bin, `#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path')
const evidence = ${JSON.stringify(evidence)}
const temp = path.dirname(process.env.UNBLOCK_SCOPING_DIR)
const writer = path.join(temp, 'writer')
fs.mkdirSync(writer, { recursive: true })
const log = (line) => fs.appendFileSync(evidence, line + '\\n')
log('answerer pid=' + process.pid)
process.on('SIGTERM', () => log('answerer ignored sigterm pid=' + process.pid))
let n = 0
const timer = setInterval(() => { for (let i = 0; i < 5; i++) { n += 1; fs.writeFileSync(path.join(writer, 'w-' + n), 'x') } }, 1)
process.stdin.resume()
setTimeout(() => { clearInterval(timer); log('answerer done pid=' + process.pid); process.exit(0) }, 600)
`)
  chmodSync(bin, 0o700)
  return bin
}

// A lane-post that keeps writing into the harness temp root for 600 ms. The daemon fires this process from settle()
// and never awaits it — "a slow lane-post never holds the queue" — so it is the other way a writer outlives close().
function installSlowLanePost(dir, evidence) {
  const bin = join(dir, 'slow-lane-post-stub')
  writeFileSync(bin, `#!/bin/sh
temp=$(dirname "$UNBLOCK_SCOPING_DIR")
printf 'lane-post pid=%s\\n' "$$" >> ${JSON.stringify(evidence)}
i=0
while [ $i -lt 60 ]; do
  i=$((i + 1))
  printf 'x' > "$temp/post-$i"
  sleep 0.01
done
printf 'lane-post done pid=%s\\n' "$$" >> ${JSON.stringify(evidence)}
echo b-20261204000000-$$
`)
  chmodSync(bin, 0o700)
  return bin
}

const cleanup = (temp, evidence, pid) => {
  // A red run leaves the stub and its temp root behind; reap the pid the fixture recorded (never a pattern) and
  // remove the roots, so a failure is the assertion, not litter the next run trips over.
  if (pid && alive(pid)) process.kill(pid, 'SIGKILL')
  if (temp) rmSync(temp, { recursive: true, force: true })
  if (evidence) rmSync(evidence, { recursive: true, force: true })
}

test('close waits for an answerer it spawned: a writer that outlives close() is gone before the temp root is removed', async () => {
  const evidence = evidenceDir()
  const h = await startScopeHarness(explainer('teardown-child'))
  const temp = dirname(process.env.UNBLOCK_SCOPING_DIR)
  const dir = dirname(process.env.HERDR_BIN_PATH)
  let pid = 0
  try {
    Object.assign(process.env, {
      UNBLOCK_ANSWERER_BIN: installSlowWriter(dir, evidence.file),
      UNBLOCK_LANE_POST_BIN: join(dir, 'no-lane-post-here'),
      UNBLOCK_EXPLAINER_TIMEOUT_MS: '60000',
    })
    const asked = await h.request('/api/scope/teardown-child/threads', { method: 'POST', headers: human,
      body: { text: 'does close wait for the answerer?', client_id: 'c-1', anchor: anchorInSection(sections[0], 'writer') } })
    assert.ok([200, 201].includes(asked.status), asked.text)
    await until(() => /^answerer pid=/m.test(evidence.events()), 'the writing answerer to start')
    pid = evidence.pidOf('answerer')
    assert.ok(pid > 0, `no pid in ${evidence.events()}`)
    assert.equal(alive(pid), true, 'the fixture writer must be alive when close() is called, or it proves nothing')

    await h.close()

    assert.equal(alive(pid), false, `the answerer ${pid} was still running when close() returned, so close() removed a directory still in use`)
    assert.match(evidence.events(), /^answerer done pid=/m, 'the writer had not finished its writes when close() returned')
  } finally {
    cleanup(temp, evidence.dir, pid)
  }
})

test('close waits for the lane-post it fired and did not await, before removing the directory that post writes into', async () => {
  const evidence = evidenceDir()
  const h = await startScopeHarness(explainer('teardown-post'))
  const temp = dirname(process.env.UNBLOCK_SCOPING_DIR)
  const dir = dirname(process.env.HERDR_BIN_PATH)
  let pid = 0
  try {
    Object.assign(process.env, {
      UNBLOCK_ANSWERER_BIN: installFastAnswerer(dir, evidence.file),
      UNBLOCK_LANE_POST_BIN: installSlowLanePost(dir, evidence.file),
      UNBLOCK_EXPLAINER_TIMEOUT_MS: '60000',
    })
    const asked = await h.request('/api/scope/teardown-post/threads', { method: 'POST', headers: human,
      body: { text: 'does close wait for the lane-post?', client_id: 'p-1', anchor: anchorInSection(sections[0], 'writer') } })
    assert.ok([200, 201].includes(asked.status), asked.text)
    await until(() => /^lane-post pid=/m.test(evidence.events()), 'the lane-post to start writing')
    pid = evidence.pidOf('lane-post')
    assert.ok(pid > 0, `no pid in ${evidence.events()}`)
    assert.equal(alive(pid), true, 'the fixture lane-post must be alive when close() is called, or it proves nothing')

    await h.close()

    assert.equal(alive(pid), false, `the lane-post ${pid} was still running when close() returned, so close() removed a directory still in use`)
    assert.match(evidence.events(), /^lane-post done pid=/m, 'the lane-post had not finished its writes when close() returned')
  } finally {
    cleanup(temp, evidence.dir, pid)
  }
})
