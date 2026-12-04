import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createVoiceSession } from '../src/voice.js'

const state = mkdtempSync(join(process.env.UNBLOCK_TEST_TMPDIR || tmpdir(), 'unblock-voice-stories-'))
process.env.UNBLOCK_STATE_DIR = state
process.env.UNBLOCK_CONFIG_DIR = join(state, 'config')
process.env.UNBLOCK_SECRET_BACKEND = 'env'
process.env.UNBLOCK_PUBLIC_ORIGIN = 'https://studio.tailnet.test:8797'
process.env.UNBLOCK_TRUSTED_PROXY = 'tailscale'
process.env.UNBLOCK_ALLOWED_USERS = 'viewer@example.test'
process.env.UNBLOCK_ISSUE_DRY = '1'
const { startDaemon, loadOrCreateSecret } = await import('../src/daemon.js')
const auth = { Authorization: `Bearer ${loadOrCreateSecret()}` }
const human = { Host: 'studio.tailnet.test:8797', 'tailscale-user-login': 'viewer@example.test' }
let daemon
let nextId = 0
const field = (name, extra = {}) => ({ name, label: name, type: 'text', required: true, ...extra })
const choice = (name, extra = {}) => ({ name, label: name, type: 'choice', required: true,
  choices: [{ value: 'x', label: 'Option X' }, { value: 'y', label: 'Option Y' }], ...extra })

test.before(async () => { daemon = await startDaemon({ port: 0 }) })
test.after(async () => { await daemon.close(); rmSync(state, { recursive: true, force: true }) })

function raw(path, { method = 'GET', body, headers = auth } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body)
    const req = http.request({ host: '127.0.0.1', port: daemon.port, path, method,
      headers: { ...headers, ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}) } }, (res) => {
      const chunks = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString()
        resolve({ status: res.statusCode, json: JSON.parse(text) })
      })
    })
    req.on('error', reject)
    req.end(payload)
  })
}
const post = (path, body, headers) => raw(path, { method: 'POST', body, headers })
const getAsk = async (ticket) => {
  const result = await raw(`/api/asks/${ticket}`)
  assert.equal(result.status, 200)
  return result.json
}
async function file({ title, fields = [field('answer')], project = 'Studio', ...extra } = {}) {
  const id = ++nextId
  const result = await post('/api/asks', { ask: { kind: 'file', purpose: 'question', title: title || `Voice story ${id}`,
    why: 'The owner needs to decide how this should work.', project, fields, ...extra }, origin: { session_id: `voice-story-${id}` } })
  assert.equal(result.status, 201, JSON.stringify(result.json))
  return result.json
}
async function screen() {
  const id = ++nextId
  const result = await post('/api/asks', { ask: { kind: 'file', purpose: 'blocker', title: `Credential request ${id}`,
    why: 'The agent needs access to finish this task.', project: 'Keys', only_you: 'credential',
    tried: ['Checked the available CLI and no usable credential was found.'],
    links: [{ url: 'https://example.test/settings/keys', label: 'Key settings' }],
    fields: [field('api_key', { type: 'secret' })] }, origin: { session_id: `voice-story-${id}` } })
  assert.equal(result.status, 201, JSON.stringify(result.json))
  return result.json
}
function voice(tickets, overrides = {}) {
  const visible = new Set(tickets.map((item) => item.ticket))
  const request = async (path, body) => {
    const result = await post(path, body, human)
    if (result.status >= 400) {
      const error = new Error(result.json.error)
      error.code = result.json.code
      throw error
    }
    return result.json
  }
  return createVoiceSession({
    getAsks: async () => (await raw('/api/queue')).json.asks.filter((ask) => visible.has(ask.ticket)),
    postAnswer: (body) => request('/api/answer', body),
    fileIssue: (issue) => request('/api/voice/issue', issue),
    ...overrides,
  })
}
const answers = (value, context) => ({ n: 1, answers: [{ field: '1', value, ...(context ? { context } : {}) }] })

// Each story uses asks filed through the agent API and checks the same durable store the panel reads.
test('19. end call sends the goodbye UI', async () => {
  assert.deepEqual((await voice([]).handle('end_call', {})).ui, { do: 'end_call' })
})

test('issue endpoint enforces the human path and validates the body', async () => {
  assert.equal((await post('/api/voice/issue', { title: 'Valid', details: '', about: 'other' })).status, 403)
  for (const issue of [{ title: ' ', details: '', about: 'other' }, { title: 'x'.repeat(121), details: '', about: 'other' },
    { title: 'Valid', details: 'x'.repeat(4001), about: 'other' }, { title: 'Valid', details: '', about: 'invalid' }]) {
    assert.equal((await post('/api/voice/issue', issue, human)).status, 400)
  }
})

test('issue endpoint never retries a timed-out create, even with label in stderr', async () => {
  const calls = []
  const previousDry = process.env.UNBLOCK_ISSUE_DRY
  delete process.env.UNBLOCK_ISSUE_DRY
  const issueDaemon = await startDaemon({ port: 0, issueRunner: async (binary, argv) => {
    calls.push(argv)
    const error = new Error(`Command failed: ${binary} ${argv.join(' ')}`)
    error.killed = true
    error.signal = 'SIGTERM'
    error.stderr = 'could not add label dogfood-unblock'
    throw error
  } })
  try {
    const payload = JSON.stringify({ title: 'Show dates', details: 'Please show dates.', about: 'dashboard' })
    const result = await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: issueDaemon.port, path: '/api/voice/issue', method: 'POST',
        headers: { ...human, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } }, (res) => {
        const chunks = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString()) }))
      })
      req.on('error', reject)
      req.end(payload)
    })
    assert.deepEqual(result, { status: 502, json: { error: 'Could not file the issue' } })
    assert.equal(calls.length, 1)
  } finally {
    await issueDaemon.close()
    if (previousDry === undefined) delete process.env.UNBLOCK_ISSUE_DRY
    else process.env.UNBLOCK_ISSUE_DRY = previousDry
  }
})

test('issue endpoint passes exact argv and body to the injected runner and retries a missing label once', async () => {
  const calls = []
  const runner = async (binary, argv, body) => {
    calls.push({ binary, argv, body })
    if (calls.length === 1) { const error = new Error(`Command failed: gh ${argv.join(' ')}`); error.stderr = 'could not add label dogfood-unblock'; throw error }
    return 'https://github.com/shelf-group/agent-rails/issues/3812\n'
  }
  const previousDry = process.env.UNBLOCK_ISSUE_DRY
  const previousGh = process.env.UNBLOCK_GH
  delete process.env.UNBLOCK_ISSUE_DRY
  // The binary is injected, so name it here instead of inferring which `gh` this
  // machine happens to have: the assertion is about argv/body/retry, not discovery.
  process.env.UNBLOCK_GH = '/opt/unblock-test/bin/gh'
  const issueDaemon = await startDaemon({ port: 0, issueRunner: runner })
  try {
    const request = await new Promise((resolve, reject) => {
      const payload = JSON.stringify({ title: 'Show dates', details: 'Please show dates on the answered list.', about: 'dashboard', ticket: 'ub_abc123' })
      const req = http.request({ host: '127.0.0.1', port: issueDaemon.port, path: '/api/voice/issue', method: 'POST',
        headers: { ...human, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } }, (res) => {
        const chunks = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString()) }))
      })
      req.on('error', reject)
      req.end(payload)
    })
    assert.deepEqual(request, { status: 200, json: { number: 3812, url: 'https://github.com/shelf-group/agent-rails/issues/3812' } })
    assert.equal(calls.length, 2)
    assert.equal(calls[0].binary, '/opt/unblock-test/bin/gh')
    assert.deepEqual(calls[0].argv, ['issue', 'create', '-R', 'shelf-group/agent-rails', '--title', '[dashboard] Show dates', '--body-file', '-', '--label', 'dogfood-unblock'])
    assert.deepEqual(calls[1].argv, calls[0].argv.slice(0, -2))
    assert.match(calls[0].body, /^Filed by voice from the unblock panel by viewer@example\.test at \d{4}-\d\d-\d\dT[^\n]+\.\nAbout: dashboard\nOn screen: ub_abc123\n\nPlease show dates on the answered list\.\n\nPick-up: triage like any dogfood issue; comment 'fixed in <version>' when live\.\n$/)
    assert.equal(calls[1].body, calls[0].body)
  } finally {
    await issueDaemon.close()
    if (previousDry === undefined) delete process.env.UNBLOCK_ISSUE_DRY
    else process.env.UNBLOCK_ISSUE_DRY = previousDry
    if (previousGh === undefined) delete process.env.UNBLOCK_GH
    else process.env.UNBLOCK_GH = previousGh
  }
})
