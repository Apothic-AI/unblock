// Owner: yellowstone scope-reply-race (swarm-ar8e, 2026-12-04).
// Contract: a reply turn ends the live item the responder that STREAMED it owns. Two responders
// can answer one comment — the lane (`T1@<at>@<pane>`) and the responder answerer
// (`T1@<at>@Responder`) — and each owns one item. The reply path used to pick the item to finish
// with `item.id.startsWith(`${thread}@${to}`)`, which is a prefix, not an identity test: the two
// ids share that prefix, and `.find` over the Map returns whichever was upserted first, so a
// lane's terminal `done` could be applied to the responder's item (`terminal(previous)` then
// drops it) and the lane's own item never finished.
//
// These two tests own the thread on purpose — that is the subject — so they run with the
// responder ON, unlike the sibling files' `laneOnly` fixtures.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chmodSync, existsSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { anchorInSection } from '../src/scope-doc.js'
import { human, startScopeHarness } from './scope-harness.js'
import { authToken } from '../plugin/paths.js'

const at = '2026-10-03T23:10:00Z'
const PANE = 'w5H:pQA'
const sections = [
  { id: 'title', heading: 'Rooms', body_md: 'How rooms render agents.' },
  { id: 'body', heading: 'Body', body_md: 'The reducer folds deltas into turns. Voice comes last.' },
]
const source = realpathSync(mkdtempSync(join(tmpdir(), 'live-owner-src-')))
const ANSWER = 'Voice waits for the phone page.'
const LANE = 'The reducer lives in reducer.ts and folds deltas.'

// A stand-in for the responder: its first text delta, then (with a gate) it waits for a file to
// appear before finishing. The gate is what makes "the lane replies while the responder is still
// streaming" an ordering the test chooses instead of one it hopes for.
function installAnswerer(dir, gate) {
  const bin = join(dir, `answerer-${gate ? 'gated' : 'plain'}`)
  writeFileSync(bin, `#!/usr/bin/env node
const fs = require('node:fs')
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
const chunks = ${JSON.stringify([ANSWER.slice(0, 12), ANSWER.slice(12)])}
process.stdin.resume(); process.stdin.on('end', () => {
  out({ type: 'system', subtype: 'init' })
  out({ type: 'stream_event', event: { type: 'message_start', message: { content: [] } } })
  out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: chunks[0] } } })
  const rest = () => {
    out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: chunks[1] } } })
    out({ type: 'result', subtype: 'success', is_error: false, result: chunks.join('') })
    process.exit(0)
  }
  const gate = ${JSON.stringify(gate ?? null)}
  if (!gate) { setTimeout(rest, 300); return }
  const wait = () => { if (fs.existsSync(gate)) return rest(); setTimeout(wait, 40) }
  wait()
})
`)
  chmodSync(bin, 0o700)
  return bin
}

async function boot(scope, gate) {
  const h = await startScopeHarness(scope)
  const dir = dirname(process.env.HERDR_BIN_PATH)
  const lanePost = join(dir, 'lane-post-stub')
  writeFileSync(lanePost, `#!/bin/sh\necho "b-20261003231000-$$"\n`)
  chmodSync(lanePost, 0o700)
  Object.assign(process.env, { UNBLOCK_ANSWERER_BIN: installAnswerer(dir, gate), UNBLOCK_LANE_POST_BIN: lanePost, UNBLOCK_SUPERVISED: '1' })
  const lane = () => ({ authorization: `Bearer ${authToken()}` }) // the lane's own token, as the CLI sends it
  const get = async () => (await h.request(`/api/scope/${scope.slug}`, { headers: human })).json
  const items = async () => (await get()).items.filter((item) => item.thread === 'T1')
  const ask = () => h.request(`/api/scope/${scope.slug}/threads`, { method: 'POST', headers: human,
    body: { text: 'Where does the reducer live?', client_id: 'c-1', anchor: anchorInSection(sections[1], 'The reducer folds deltas into turns') } })
  const typing = (doing) => h.request(`/api/scope/${scope.slug}/threads/T1/typing`, { method: 'POST', headers: lane(), body: { doing } })
  const reply = () => h.request(`/api/scope/${scope.slug}/threads/T1/reply`, { method: 'POST', headers: lane(), body: { text: LANE } })
  const until = async (check, what, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await check()) return; await new Promise((r) => setTimeout(r, 40)) } assert.fail(`${what} not reached within ${ms}ms`) }
  // Settle-then-assert, so a failure prints the item chains that prove the mechanism instead of
  // only saying a condition never held.
  const settle = async (check, ms = 3000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await check()) return true; await new Promise((r) => setTimeout(r, 40)) } return false }
  return { h, get, items, ask, typing, reply, until, settle, dir }
}

// The item `by` names the responder that streamed it, which is the identity the reply must use.
// `at(-1)` on a filtered chain is only ever that responder's own last event.
const chain = (items, by) => items.filter((item) => item.by === by)
const dump = (items) => JSON.stringify(items.map((item) => ({ id: item.id, by: item.by, status: item.status, text: item.text, error: item.error })))

test('a lane reply finishes the lane own item, not the responder item already done on the same comment', async () => {
  const slug = 'live-own-done'
  const t = await boot({ version: 2, slug, title: 'Rooms', pane: PANE, revision: 1, updated_at: at, doc: { sections }, threads: [] })
  try {
    await new Promise((r) => setTimeout(r, 200))
    assert.ok([200, 201].includes((await t.ask()).status))
    // The responder answers and finishes FIRST, so its item is terminal (done) before the lane
    // posts. Under the prefix match the lane's `done` then lands on that item and is dropped by
    // `terminal(previous)`: the lane's own item is never finished. That is the swallow.
    await t.until(async () => chain(await t.items(), 'Responder').some((i) => i.status === 'done'), 'responder done')
    const typing = await t.typing('Reading reducer.ts')
    assert.equal(typing.status, 200, typing.text)
    const laneItem = chain(await t.items(), PANE)
    assert.equal(laneItem.length, 1, 'the lane owns exactly one item on T1')
    assert.ok(['thinking', 'streaming'].includes(laneItem[0].status))

    const posted = await t.reply()
    assert.equal(posted.status, 200, posted.text)
    await t.settle(async () => chain(await t.items(), PANE).at(-1)?.status === 'done')
    const items = await t.items()
    assert.equal(chain(items, PANE).at(-1)?.status, 'done', `the lane's own item must finish; items were ${dump(items)}`)
    assert.equal(chain(items, PANE).at(-1).text, LANE, 'the lane item carries the lane reply')
    assert.equal(chain(items, 'Responder').at(-1).text, ANSWER, 'the responder item keeps its own answer')
    // Exactly two chains, both finished, one per responder: neither reply closed the other's intent.
    const byId = new Map()
    for (const item of items) byId.set(item.id, item)
    assert.equal(byId.size, 2, `one item per responder, saw ${[...byId.keys()].join(', ')}`)
    for (const item of byId.values()) assert.equal(item.status, 'done')
  } finally { await t.h.close() }
})

test('a lane reply mid-stream does not overwrite the responder item with the lane text', async () => {
  const slug = 'live-own-live'
  const gate = join(mkdtempSync(join(tmpdir(), 'live-own-gate-')), 'release')
  const t = await boot({ version: 2, slug, title: 'Rooms', pane: PANE, revision: 1, updated_at: at, doc: { sections }, threads: [] }, gate)
  try {
    await new Promise((r) => setTimeout(r, 200))
    assert.ok([200, 201].includes((await t.ask()).status))
    // The responder streams its first delta and then waits on the gate, so it is NOT terminal
    // when the lane replies: the last-writer-wins case, where the lane's `done` is applied to the
    // responder's live item and the responder's own answer is dropped when it finally arrives.
    await t.until(async () => chain(await t.items(), 'Responder').some((i) => i.status === 'streaming'), 'responder streaming')
    assert.equal((await t.typing('Reading reducer.ts')).status, 200)
    assert.equal((await t.reply()).status, 200)

    writeFileSync(gate, '')
    await t.settle(async () => {
      const items = await t.items()
      return chain(items, PANE).at(-1)?.status === 'done' && chain(items, 'Responder').at(-1)?.status === 'done'
    })
    const items = await t.items()
    assert.deepEqual(items.map((item) => item.status), ['done', 'done'], `both chains must finish; items were ${dump(items)}`)
    assert.equal(chain(items, 'Responder').at(-1).text, ANSWER, 'the responder item keeps the responder answer')
    assert.equal(chain(items, PANE).at(-1).text, LANE, 'the lane item carries the lane reply')
    for (const item of items) assert.ok(['done'].includes(item.status), `every item finished, ${item.id} was ${item.status}`)
  } finally { await t.h.close() }
})
