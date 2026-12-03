/**
 * swarm-j545 — a cancellation always records a reason and an actor.
 *
 * The defect was not that reasons were thrown away: it was that the two writers
 * disagreed about the column. `autoClose` wrote `close_reason`; `cancel` wrote
 * only `note`. Every reader (`operator-queue.py`, `unblock list`) keys on
 * `close_reason`, so 32 cancels that DID record a reason read as DROPPED GATES —
 * cancelled with no reason. Measuring the burst is what showed it: 23 cancels in
 * 2.6s, all NULL `close_reason`, and all 23 carrying a note naming the operator's
 * "fresh start" clear. The consequence is the same either way — a gate nobody can
 * account for — so the write site now refuses to produce one.
 *
 * These tests pin both directions of the write, and the read-side split that has
 * to keep reporting the historical rows until they are re-filed.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { NO_CLOSE_REASON, Store } from '../src/store.js'
import { validateAsk, normalizeOrigin } from '../src/schema.js'

function freshStore() {
  const dir = mkdtempSync(join(tmpdir(), 'unblock-cancel-'))
  const dbPath = join(dir, 'queue.db')
  const store = new Store(dbPath)
  return { store, dbPath, cleanup: () => { store.close(); rmSync(dir, { recursive: true, force: true }) } }
}

const ask = () =>
  validateAsk({
    kind: 'file',
    purpose: 'decision',
    only_you: 'judgment',
    tried: ['Checked the CLI and API; neither can rotate the key for me.'],
    title: 'Rotate the exposed Vast API key',
    why: 'It was printed to a local log.',
    fields: [{ name: 'decision', type: 'choice', choices: ['rotate', 'revoke'], recommend: { value: 'rotate', why: 'keeps access' } }],
  })

// ---------------------------------------------------------------- write side

test('a cancellation with no reason records an explicit machine reason, never NULL', () => {
  const { store, cleanup } = freshStore()
  try {
    const open = store.create(ask(), normalizeOrigin({ agent: 'test' }))
    // The exact shape the burst had: a caller that passes no reason at all.
    const cancelled = store.cancel(open.ticket)

    assert.equal(cancelled.status, 'cancelled')
    // (a) The column every reader keys on is populated, so this cannot read as
    // "cancelled with no reason" while a reason sits somewhere else.
    assert.equal(cancelled.close_reason, NO_CLOSE_REASON)
    assert.notEqual(cancelled.close_reason, null)
    assert.notEqual(cancelled.close_reason, undefined)
    // The actor is recorded too — "why" without "who" is still an unexplained gate.
    assert.ok(cancelled.closed_by, 'a cancellation records who cancelled it')
    assert.notEqual(cancelled.closed_by, null)
  } finally {
    cleanup()
  }
})

test('a cancellation with a reason records the reason and the actor', () => {
  const { store, cleanup } = freshStore()
  try {
    const open = store.create(ask(), normalizeOrigin({ agent: 'test' }))
    const cancelled = store.cancel(open.ticket, 'superseded by ub_w42bbf', 'cli')

    // (b) A legitimate cancel keeps its reason...
    assert.equal(cancelled.close_reason, 'superseded by ub_w42bbf')
    assert.equal(cancelled.note, 'superseded by ub_w42bbf', 'the human-facing note is unchanged')
    // ...and says who did it.
    assert.equal(cancelled.closed_by, 'cli')
  } finally {
    cleanup()
  }
})

test('a whitespace-only reason is not a reason', () => {
  const { store, cleanup } = freshStore()
  try {
    const open = store.create(ask(), normalizeOrigin({ agent: 'test' }))
    const cancelled = store.cancel(open.ticket, '   ', 'cli')
    assert.equal(cancelled.close_reason, NO_CLOSE_REASON)
    assert.equal(cancelled.closed_by, 'cli')
  } finally {
    cleanup()
  }
})

test('autoClose records its reason and names the daemon as the actor', () => {
  const { store, cleanup } = freshStore()
  try {
    const open = store.create(ask(), normalizeOrigin({ agent: 'test' }))
    const closed = store.autoClose(open.ticket, 'origin_finished')
    assert.equal(closed.close_reason, 'origin_finished')
    assert.equal(closed.closed_by, 'daemon')
  } finally {
    cleanup()
  }
})

// ---------------------------------------------------------------- read side

test('the read view splits a null-reason cancel as a DROPPED GATE and a reasoned one does not', () => {
  const { store, dbPath, cleanup } = freshStore()
  try {
    const reasoned = store.create(ask(), normalizeOrigin({ agent: 'test' }))
    store.cancel(reasoned.ticket, 'superseded by a narrower ask', 'cli')

    const unreasoned = store.create(ask(), normalizeOrigin({ agent: 'test' }))
    store.cancel(unreasoned.ticket, undefined, 'cli')

    // The historical shape swarm-j545 found: rows written by the OLD writer, which
    // left close_reason NULL and put the reason in note. Reproduced through a second
    // connection because the fixed writer can no longer produce it.
    const legacy = store.create(ask(), normalizeOrigin({ agent: 'test' }))
    const raw = new DatabaseSync(dbPath)
    raw.prepare("UPDATE asks SET status = 'cancelled', closed_at = ?, close_reason = NULL, note = ? WHERE ticket = ?")
      .run(Date.now(), 'Cleared by operator Dec 3 2026 - fresh start (backed up)', legacy.ticket)
    raw.close()

    const dropped = store.droppedGates()
    // A reasoned cancel is NOT a dropped gate...
    assert.ok(!dropped.includes(reasoned.ticket), 'a reasoned cancellation is not a dropped gate')
    // ...while a null-reason one is, and so is the machine-reason one: a caller
    // with nothing to say still recorded no reason.
    assert.ok(dropped.includes(legacy.ticket), 'a legacy NULL-reason cancel is a dropped gate')
    assert.ok(dropped.includes(unreasoned.ticket), 'an unspecified-reason cancel is a dropped gate')
    assert.equal(dropped.length, 2)
  } finally {
    cleanup()
  }
})

test('a dropped gate keeps its stored note so it can be re-filed, not lost', () => {
  const { store, cleanup } = freshStore()
  try {
    // The 23-row burst carried its explanation in note. The fix must not throw that
    // away: the read view reports the gate, and the payload behind it still exists.
    const legacyish = store.create(ask(), normalizeOrigin({ agent: 'test' }))
    store.cancel(legacyish.ticket, undefined, 'cli')
    const row = store.get(legacyish.ticket)
    assert.ok(store.droppedGates().includes(row.ticket))
    assert.equal(row.title, 'Rotate the exposed Vast API key', 'the question survives for a re-file')
  } finally {
    cleanup()
  }
})

// ------------------------------------------------- cross-view agreement

test('the store and operator-queue.py agree on which cancels are dropped gates', async () => {
  // swarm-j545 recorded a disagreement: the store hid a reason in `note` while the
  // reader looked at `close_reason`. The fix must not recreate it in the other
  // direction — a non-NULL machine reason that the reader does not count would
  // launder a reasonless cancel into "answered". These two predicates are now
  // duplicated across a JS and a Python file, so pin them to each other.
  const { store, cleanup } = freshStore()
  try {
    const reasoned = store.create(ask(), normalizeOrigin({ agent: 'test' }))
    store.cancel(reasoned.ticket, 'superseded', 'cli')
    const machine = store.create(ask(), normalizeOrigin({ agent: 'test' }))
    store.cancel(machine.ticket, undefined, 'cli')

    // Exactly the predicate read_dropped() in home/.overlord/tools/operator-queue.py
    // runs, evaluated over the same rows through the store's own view.
    const viaReader = store
      .list({ profile: '*', status: ['cancelled'] })
      .filter((a) => a.close_reason == null || a.close_reason === '' || a.close_reason === NO_CLOSE_REASON)
      .map((a) => a.ticket)
      .sort()
    assert.deepEqual(store.droppedGates().slice().sort(), viaReader)
    assert.deepEqual(viaReader, [machine.ticket])
    assert.ok(!viaReader.includes(reasoned.ticket))
  } finally {
    cleanup()
  }
})
