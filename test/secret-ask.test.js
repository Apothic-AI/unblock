import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { validateAsk, normalizeOrigin } from '../src/schema.js'
import { Store, secretRecords } from '../src/store.js'
import { renderPageTemplate } from '../src/page-template.js'

// `secret` is an ask-level property: set when the ask is filed, it decides
// masking and storage for the whole answer. It is not a field type, and it is
// never inferred from a name or from the question text. These cases sit beside
// the existing field-secret suite, which must keep passing unchanged.

const gate = { only_you: 'message', tried: ['Checked the CLI and API; neither can do this for the human.'] }
const askBody = (over = {}) => ({ ...gate, title: 'Something', why: 'It unblocks the work.', fields: [{ name: 'answer', type: 'text', label: 'Answer' }], ...over })

test('secret is set at file time and never inferred from the question', () => {
  assert.equal(validateAsk(askBody()).secret, false)
  assert.equal(validateAsk(askBody({ secret: true })).secret, true)
  assert.equal(validateAsk(askBody({ title: 'Rotate the secret key', why: 'A secret needs handling.' })).secret, false, 'the text never sets the flag')
  assert.throws(() => validateAsk(askBody({ secret: 'yes' })), /true or false/, 'it is a boolean, not a hint')
})

test('the store persists and hydrates the ask-level flag', () => {
  const dir = mkdtempSync(join(tmpdir(), 'unblock-secret-'))
  const store = new Store(join(dir, 'queue.db'))
  try {
    const on = store.create(validateAsk(askBody({ secret: true })), normalizeOrigin({ agent: 'claude' }))
    // The store refuses a second open ask for the same filer; retire the first.
    store.cancel(on.ticket)
    const off = store.create(validateAsk(askBody()), normalizeOrigin({ agent: 'claude' }))
    assert.equal(on.secret, true)
    assert.equal(off.secret, false)
    assert.equal(store.get(on.ticket).secret, true)
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }) }
})

test('a secret answer is committed as a reference the retirement sweep can see', () => {
  const dir = mkdtempSync(join(tmpdir(), 'unblock-secret-'))
  const store = new Store(join(dir, 'queue.db'))
  try {
    const ask = store.create(validateAsk(askBody({ secret: true })), normalizeOrigin({ agent: 'claude' }))
    const record = { store: 'env', ref: 'ref-1', resolve: 'printenv UNBLOCK_TEST_KEY' }
    const { ask: answered } = store.answer(ask.ticket, { answer: { ref: record.ref, store: record.store, resolve: record.resolve } }, { refs: { answer: true }, puts: [record] })
    assert.equal(answered.answer_is_ref.answer, true, 'stored by reference, not inline')
    assert.equal(secretRecords(answered).length, 1, 'the retirement sweep finds it without knowing any field type')
    assert.equal(JSON.stringify(answered.answers).includes('hunter2'), false, 'the value is not in the record')
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }) }
})

test('the page masks the answer only when the ask is secret', () => {
  assert.match(renderPageTemplate({ secret: true }), /class="answer secret"/)
  assert.match(renderPageTemplate({}), /class="answer"/)
  assert.doesNotMatch(renderPageTemplate({}), /answer secret/)
})

test('an answer to a secret ask never lands in SQLite as plain text', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'unblock-secret-daemon-'))
  const previous = { state: process.env.UNBLOCK_STATE_DIR, backend: process.env.UNBLOCK_SECRET_BACKEND, config: process.env.UNBLOCK_CONFIG_DIR }
  process.env.UNBLOCK_STATE_DIR = dir
  process.env.UNBLOCK_CONFIG_DIR = join(dir, 'config')
  process.env.UNBLOCK_SECRET_BACKEND = 'env'
  const { startDaemon, loadOrCreateSecret } = await import('../src/daemon.js')
  const daemon = await startDaemon({ port: 0 })
  try {
    const auth = loadOrCreateSecret()
    const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${auth}` }
    // C5: a filing is a page, and the secret is an ASK-level attribute rather than a field
    // type — so the page carries it and every posted value is stored as a reference, which
    // is exactly what this test asserts. Published because a page is a draft until it is.
    const filed = await fetch(`http://127.0.0.1:${daemon.port}/api/asks`, {
      method: 'POST', headers, body: JSON.stringify({
        ask: { ...gate, kind: 'page', secret: true, title: 'Something', why: 'It unblocks the work.' },
        origin: normalizeOrigin({ agent: 'claude' }),
      }),
    })
    const created = await filed.json()
    assert.equal(filed.status, 201, JSON.stringify(created))
    await fetch(`http://127.0.0.1:${daemon.port}/api/asks/${created.ticket}/update`, {
      method: 'POST', headers, body: JSON.stringify({ ready: true }),
    })
    const ask = created
    const answered = await fetch(`http://127.0.0.1:${daemon.port}/api/asks/${ask.ticket}/answer`, {
      method: 'POST', headers, body: JSON.stringify({ values: { answer: 'hunter2' }, revision: ask.revision }),
    })
    assert.equal(answered.status, 200, await answered.text())
    const stored = new Store(join(dir, 'queue.db'))
    const back = stored.get(ask.ticket)
    stored.close()
    assert.equal(back.answer_is_ref.answer, true, 'the daemon swapped it for a reference')
    assert.equal(typeof back.answers.answer.ref, 'string')
    assert.equal(readFileSync(join(dir, 'queue.db')).includes(Buffer.from('hunter2')), false, 'the plaintext is not in the database')
  } finally {
    await daemon.close()
    if (previous.state === undefined) delete process.env.UNBLOCK_STATE_DIR; else process.env.UNBLOCK_STATE_DIR = previous.state
    if (previous.backend === undefined) delete process.env.UNBLOCK_SECRET_BACKEND; else process.env.UNBLOCK_SECRET_BACKEND = previous.backend
    if (previous.config === undefined) delete process.env.UNBLOCK_CONFIG_DIR; else process.env.UNBLOCK_CONFIG_DIR = previous.config
    rmSync(dir, { recursive: true, force: true })
  }
})
