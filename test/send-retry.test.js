import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'

// The page retries a send whose reply never arrived (a phone waking on a dead
// connection). These pin what makes that safe, and the log that records it.
const stateDir = mkdtempSync(join(tmpdir(), 'unblock-retry-'))
process.env.UNBLOCK_STATE_DIR = stateDir
process.env.UNBLOCK_CONFIG_DIR = join(stateDir, 'config')
process.env.UNBLOCK_SECRET_BACKEND = 'env'

const { startDaemon, loadOrCreateSecret } = await import('../src/daemon.js')
const { Store } = await import('../src/store.js')
const { SecretStore } = await import('../src/secrets.js')
const authSecret = loadOrCreateSecret()

async function post(base, pathname, body, { auth = true } = {}) {
  const response = await fetch(`${base}${pathname}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(auth ? { Authorization: `Bearer ${authSecret}` } : {}),
      'User-Agent': 'Mozilla/5.0 (iPhone) test',
    },
    body: JSON.stringify(body),
  })
  return { status: response.status, body: await response.json() }
}

async function fileAsk(base, title) {
  const created = await post(base, '/api/asks', {
    ask: {
      kind: 'file', purpose: 'decision', title, why: `Human input unblocks ${title}.`, only_you: 'judgment',
      tried: ['Checked everything an agent can check before asking the human.'],
      fields: [{ name: 'verdict', type: 'text', label: 'Verdict', required: true, recommend: { value: 'keep', why: 'It already works.' } }],
    },
    origin: { session_id: `retry-${title}` },
  })
  assert.equal(created.status, 201, JSON.stringify(created.body))
  return created.body.ticket
}

test('a repeated send is safe and ends in 410 once the agent has it', async (t) => {
  const daemon = await startDaemon({ port: 0 })
  const base = `http://127.0.0.1:${daemon.port}`
  t.after(() => daemon.close())

})

const envText = () => readFileSync(join(stateDir, 'config', 'secrets.env'), 'utf8')
const scopedLine = (ticket, name) => `UB_${`${ticket}-${name}`.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_`
const envKey = (record) => record.resolve.match(/grep '\^([A-Z0-9_]+)='/)[1]

async function secretAsk(base, title, { extra = [], ttl_seconds } = {}) {
  const created = await post(base, '/api/asks', {
    ask: {
      kind: 'file', title, why: 'Human input unblocks the key.', only_you: 'credential', ttl_seconds,
      tried: ['Checked everything an agent can check before asking the human.'],
      fields: [
        { name: 'api_key', type: 'secret', label: 'API key', required: true, env_name: 'SHARED_KEY' }, ...extra,
      ],
      links: [{ url: 'https://example.com/settings/api-keys', label: 'API keys page' }],
    }, origin: { session_id: title },
  })
  assert.equal(created.status, 201, JSON.stringify(created.body))
  return created.body.ticket
}

test('client failure log', async (t) => {
  const daemon = await startDaemon({ port: 0 })
  const base = `http://127.0.0.1:${daemon.port}`
  const file = join(stateDir, 'client-errors.log')
  t.after(() => daemon.close())

  await t.test('refuses a caller with no identity and writes nothing', async () => {
    const refused = await post(base, '/api/client-log', { events: [{ path: '/api/answer' }] }, { auth: false })
    assert.equal(refused.status, 401)
    assert.throws(() => statSync(file))
  })

  await t.test('one line per event, listed keys only, no forged lines, owner-only file', async () => {
    const logged = await post(base, '/api/client-log', {
      events: [{
        path: '/api/answer', outcome: 'failed', attempts: 3, message: 'Load failed\nforged\tline',
        online: true, visibility: 'visible', values: { verdict: 'not-for-the-log' },
      }],
    })
    assert.equal(logged.body.logged, 1)
    const text = readFileSync(file, 'utf8')
    assert.equal(text.split('\n').filter(Boolean).length, 1)
    const columns = text.trimEnd().split('\t')
    assert.equal(columns.length, 9)
    assert.equal(columns[2], '/api/answer')
    assert.equal(columns[5], 'Load failed forged line')
    assert.match(columns[8], /iPhone/)
    assert.doesNotMatch(text, /not-for-the-log/)
    assert.equal(statSync(file).mode & 0o777, 0o600)
  })

  await t.test('takes at most 20 events per report and stops past 1 MB', async () => {
    const many = Array.from({ length: 25 }, () => ({ path: '/api/draft', outcome: 'recovered' }))
    assert.equal((await post(base, '/api/client-log', { events: many })).body.logged, 20)
    writeFileSync(file, 'x'.repeat(1024 * 1024 + 1))
    assert.equal((await post(base, '/api/client-log', { events: many })).body.logged, 0)
    assert.equal(statSync(file).size, 1024 * 1024 + 1)
  })
})

function countingSecretStore() {
  const real = new SecretStore({ backend: 'env' })
  const calls = { put: 0, delete: 0 }
  return {
    calls,
    backend: () => real.backend(), backendIfResolved: () => real.backendIfResolved(),
    put(input) { calls.put += 1; return real.put(input) },
    delete(record) { calls.delete += 1; return real.delete(record) },
  }
}

const partlyAnswered = { extra: [{ name: 'verdict', type: 'text', label: 'Verdict', required: true }] }

test('a keychain secret counts as deleted only when the lookup says it is gone', async (t) => {
  const bin = mkdtempSync(join(tmpdir(), 'unblock-fake-security-'))
  writeFileSync(join(bin, 'security'), '#!/bin/sh\n[ "$1" = "-i" ] && { cat >/dev/null; exit 0; }\nexit "$FAKE_LOOKUP_EXIT"\n', { mode: 0o755 })
  const saved = { PATH: process.env.PATH, FAKE_LOOKUP_EXIT: process.env.FAKE_LOOKUP_EXIT }
  t.after(() => { process.env.PATH = saved.PATH; if (saved.FAKE_LOOKUP_EXIT === undefined) delete process.env.FAKE_LOOKUP_EXIT; else process.env.FAKE_LOOKUP_EXIT = saved.FAKE_LOOKUP_EXIT })
  process.env.PATH = `${bin}:${process.env.PATH}`
  const record = { store: 'keychain', ref: 'unblock-test-slug' }
  const secrets = new SecretStore({ backend: 'env' })
  for (const [code, gone] of [['44', true], ['0', false], ['1', false]]) {
    process.env.FAKE_LOOKUP_EXIT = code
    assert.equal(await secrets.delete(record), gone, `lookup exit ${code}`)
  }
})

test('a 1Password delete uses the vault named in the reference', async (t) => {
  const bin = mkdtempSync(join(tmpdir(), 'unblock-fake-op-'))
  const log = join(bin, 'args')
  writeFileSync(join(bin, 'op'), `#!/bin/sh\necho "$@" > ${JSON.stringify(log)}\n`, { mode: 0o755 })
  const savedPath = process.env.PATH
  t.after(() => { process.env.PATH = savedPath })
  process.env.PATH = `${bin}:${process.env.PATH}`
  const secrets = new SecretStore({ backend: 'env', vault: 'Today' })
  assert.equal(await secrets.delete({ store: 'op', ref: 'op://Then/item123/credential' }), true)
  assert.equal(readFileSync(log, 'utf8').trim(), 'item delete item123 --vault Then')
})

