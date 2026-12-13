import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { validateAsk, normalizeOrigin } from '../src/schema.js'
import { Store } from '../src/store.js'
import { renderPageTemplate } from '../src/page-template.js'
import { isEmptySubmission } from '../src/page-submit.js'
import { originFinishedText } from '../src/pane-notice.js'

// C3: kind 'page' filable beside file and park, additively. Nothing that
// concerns a file or park ask is changed here.

const gate = { only_you: 'judgment', tried: ['The spec and past steers do not settle this.'], purpose: 'decision' }
const pageBody = (over = {}) => ({ kind: 'page', ...gate, title: 'Pick the rollout', why: 'Two plans, one call.', ...over })

function freshStore() {
  const dir = mkdtempSync(join(tmpdir(), 'unblock-page-'))
  return { store: new Store(join(dir, 'queue.db')), dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

test('a page is filed as a draft and becomes open when marked ready', () => {
  const { store, cleanup } = freshStore()
  try {
    const ask = store.create(validateAsk(pageBody()), normalizeOrigin({ agent: 'claude' }))
    assert.equal(ask.kind, 'page')
    assert.equal(ask.status, 'draft', 'a page is authored after it is filed')
    assert.equal(store.setReady(ask.ticket).status, 'open')
  } finally { store.close(); cleanup() }
})

test('the starter page is dark and carries an always-available notes box', () => {
  const html = renderPageTemplate({ title: 'Pick', why: 'Two plans.', ticket: 'ub_test' })
  assert.match(html, /color-scheme: dark/)
  assert.match(html, /#0d1117/)
  assert.doesNotMatch(html, /<textarea id="notes" name="notes" required/)
  assert.match(html, /Additional notes</)
})

test('an empty submission is refused, and that is the only content rule', () => {
  assert.equal(isEmptySubmission({ fields: {} }), true)
  assert.equal(isEmptySubmission({ fields: { notes: '   ' } }), true, 'whitespace is empty')
  assert.equal(isEmptySubmission({ fields: { notes: 'x' } }), false, 'one character is enough')
  assert.equal(isEmptySubmission({ fields: {}, files: [{ filename: 'a.png' }] }), false, 'an attachment is a submission')
})

test('a page submission records every posted name with no content validation', () => {
  const { store, cleanup } = freshStore()
  try {
    const ask = store.create(validateAsk(pageBody()), normalizeOrigin({ agent: 'claude' }))
    store.setReady(ask.ticket)
    const { ask: answered, complete } = store.answer(ask.ticket, { answer: 'plan B', od_name: { any: ['shape', 1] }, blank: '' })
    assert.equal(complete, true)
    assert.equal(answered.answers.answer, 'plan B')
    assert.deepEqual(answered.answers.od_name, { any: ['shape', 1] }, 'arbitrary JSON is recorded as posted')
    assert.equal(answered.answers.blank, '', 'even an empty value is kept rather than filtered')
  } finally { store.close(); cleanup() }
})

test('a per-field bounce is refused for a page ask', () => {
  const { store, cleanup } = freshStore()
  try {
    const ask = store.create(validateAsk(pageBody()), normalizeOrigin({ agent: 'claude' }))
    store.setReady(ask.ticket)
    assert.throws(
      () => store.answer(ask.ticket, { answer: 'plan B' }, { fieldBounce: { answer: 'wrong question' } }),
      (error) => error.code === 'PAGE_NO_FIELD_BOUNCE' && /per field/.test(error.message),
    )
  } finally { store.close(); cleanup() }
})

test('a routed page answer carries the submission', () => {
  const { store, cleanup } = freshStore()
  try {
    const ask = store.create(validateAsk(pageBody()), normalizeOrigin({ agent: 'claude' }))
    store.setReady(ask.ticket)
    const { ask: answered } = store.answer(ask.ticket, { answer: 'plan B', notes: 'after the freeze' }, { reply: 'and tell ops' })
    const text = originFinishedText(answered)
    assert.match(text, /after the freeze/)
    assert.match(text, /plan B/)
    assert.match(text, /reply: and tell ops/)
    assert.match(text, /ub_/)
  } finally { store.close(); cleanup() }
})
