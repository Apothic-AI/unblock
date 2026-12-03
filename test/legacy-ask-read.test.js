import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { validateAsk, normalizeOrigin } from '../src/schema.js'
import { Store } from '../src/store.js'

// C4 removes how NEW asks are created, not how OLD rows are read. A legacy
// file/park ask with fields must still hydrate, render its fields and accept
// its answers. These tests exist to prove that, not to preserve filing.

const dir = () => mkdtempSync(join(tmpdir(), 'unblock-legacy-'))

test('a legacy file ask with fields still reads, fields and all', () => {
  const state = dir()
  const store = new Store(join(state, 'queue.db'))
  try {
    const legacy = store.create(validateAsk({
      kind: 'file', purpose: 'decision', only_you: 'judgment',
      tried: ['Checked the CLI and the API; neither can decide this for the human.'],
      title: 'Pick a name', why: 'It unblocks the release.',
      fields: [{ name: 'name', type: 'text', label: 'Name', recommend: { value: 'A', why: 'short' } }],
    }), normalizeOrigin({ agent: 'claude' }))
    const back = store.get(legacy.ticket)
    assert.equal(back.kind, 'file')
    assert.equal(back.fields.length, 1)
    assert.equal(back.fields[0].name, 'name')
    assert.equal(back.fields[0].recommend.value, 'A')
    const { ask: answered } = store.answer(legacy.ticket, { name: 'A' })
    assert.equal(answered.answers.name, 'A')
  } finally { store.close(); rmSync(state, { recursive: true, force: true }) }
})

test('a legacy park ask with fields still reads after the surface change', () => {
  const state = dir()
  const store = new Store(join(state, 'queue.db'))
  try {
    const legacy = store.create(validateAsk({
      kind: 'park', purpose: 'blocker', only_you: 'message',
      tried: ['Checked the CLI and the API; neither can clear this for the human.'],
      title: 'Send the message', why: 'Nothing else can move it.',
      fields: [{ name: 'sent', type: 'confirm', label: 'Message sent' }],
    }), normalizeOrigin({ agent: 'claude' }))
    const back = store.get(legacy.ticket)
    assert.equal(back.kind, 'park')
    assert.equal(back.fields[0].type, 'confirm')
    assert.equal(store.list().some((ask) => ask.ticket === legacy.ticket), true, 'still in the queue read path')
  } finally { store.close(); rmSync(state, { recursive: true, force: true }) }
})
