// swarm-5uk3 — the MCP update surface must keep every promise its schema makes.
//
// MEASURED BEFORE THE FIX (pre-change master b88fcff32, real daemon + real stdio
// mcp.js), because the bead's wording ("silently ignored") was not what the code did:
//
//   1. `add_fields` / `remove_fields` / `replace_fields` were FORWARDED by
//      src/mcp.js:469-471. The callee refused them by name (src/schema.js:734-740), so a
//      caller did get a refusal — from a process it did not call, for a rule no part of
//      the tool surface had told it. Forwarding is the thing that makes the refusal
//      depend on which daemon is listening: a callee that stopped refusing, or a caller
//      talking to anything else, turns the argument into silence.
//   2. `ready` was the reverse: advertised by this tool's own inputSchema
//      (src/mcp.js:243), named in the unblock_file/unblock_park descriptions and in
//      page-template.js, and DROPPED by the handler's forward list. Measured:
//      `unblock_update {ticket, ready: true}` answered
//        "nothing to update — pass a changed ask property (…)"
//      and the ask stayed in draft. A page ask could not be published over MCP at all.
//   2b. The structural arm below (test 2) then found a FOURTH: `level` was advertised and
//      dropped the same way, so a priority change sent with a revision was silently
//      discarded while the revision itself applied. Neither the bead nor a reading of the
//      forward list named it; comparing the tool's schema with what the callee receives did.
//   3. The success sentence read "it now asks: ." for every page ask, because a page ask
//      has no field list and the message named one anyway.
//
// This file is the control for all of them. Tests 1, 2 and 3 are the deciders, and all
// four tests were measured RED against b88fcff32 (4 fail / 0 pass) and green after. Test 4
// is the end-to-end contract rather than a decider for the REFUSAL — its behavioural
// assertions (refused, `why` unchanged, revision unchanged) also pass on the old code,
// because the callee refused these keys before the fix too; it is red on the old code only
// for the sentence, and it is here so that a future change which moves the guard cannot
// leave the two layers disagreeing about what the caller is told.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import readline from 'node:readline'
import test from 'node:test'
import { joinChild, within } from './helpers/bounded.mjs'

const PACKAGE = new URL('..', import.meta.url)
const REMOVED = ['add_fields', 'remove_fields', 'replace_fields']

/** A state dir and an env for it, with the pane identity stripped so nothing spawns a watcher. */
function scratch() {
  const state = mkdtempSync(join(tmpdir(), 'unblock-mcp-update-'))
  mkdirSync(state, { recursive: true, mode: 0o700 })
  const env = { ...process.env, UNBLOCK_STATE_DIR: state, UNBLOCK_CONFIG_DIR: join(state, 'config'), UNBLOCK_SECRET_BACKEND: 'env', UNBLOCK_LIVEDOC_APPROVALS: '0' }
  for (const key of ['HERDR_PANE_ID', 'HERDR_SESSION_ID', 'HERDR_TAB_ID', 'HERDR_WORKSPACE_ID', 'UNBLOCK_PROJECT', 'UNBLOCK_PORT', 'UNBLOCK_AUTH']) delete env[key]
  return { state, env }
}

/**
 * A callee that ACCEPTS every update and records what it was sent.
 *
 * This is deliberately more permissive than src/daemon.js, and that is the point: the
 * property under test is that the MCP layer refuses a removed argument ITSELF rather
 * than delegating the refusal. A double that refused would make the test pass for the
 * daemon's reason and would never notice the forwarding coming back.
 */
async function recordingCallee() {
  const requests = []
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => { raw += chunk })
    req.on('end', () => {
      let body = null
      try { body = JSON.parse(raw || '{}') } catch { body = raw }
      requests.push({ method: req.method, path: req.url, body })
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ask: { ticket: 'ub_stub', kind: 'page', status: 'open', fields: [], revision: 2 } }))
    })
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const { port } = server.address()
  return { port, requests, close: () => within('recording callee close', 5000, new Promise((resolve) => server.close(resolve))) }
}

/** The real stdio server, spoken to over JSON-RPC exactly as pi does. */
function startMcp(env) {
  const child = spawn(process.execPath, ['src/mcp.js'], { cwd: PACKAGE, env, stdio: ['pipe', 'pipe', 'pipe'] })
  const pending = new Map()
  const lines = readline.createInterface({ input: child.stdout })
  lines.on('line', (line) => {
    let message
    try { message = JSON.parse(line) } catch { return }
    pending.get(message.id)?.(message)
    pending.delete(message.id)
  })
  let id = 0
  const request = (method, params = {}) => new Promise((resolve, reject) => {
    const requestId = ++id
    const timer = setTimeout(() => reject(new Error(`stdio ${method} timed out`)), 5000)
    pending.set(requestId, (message) => { clearTimeout(timer); resolve(message) })
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params })}\n`)
  })
  return {
    request,
    call: (name, args) => request('tools/call', { name, arguments: args }),
    stop: async () => {
      lines.close()
      try { await joinChild(child, { label: 'node src/mcp.js child' }) } catch { /* reported by the caller */ }
    },
  }
}

/** A plausible value for one advertised property, derived from the schema, not from a copy of the tool. */
function sampleFor(schema) {
  const first = schema?.type ? schema : (schema?.anyOf?.[0] ?? {})
  if (first.enum) return first.enum[0]
  switch (first.type) {
    case 'string': return 'sample'
    case 'integer':
    case 'number': return 1
    case 'boolean': return true
    case 'array': return []
    case 'object': return {}
    default: return 'sample'
  }
}

async function bootDaemon(state, env) {
  for (const [key, value] of Object.entries(env)) process.env[key] = value
  const { startDaemon } = await import('../src/daemon.js')
  const daemon = await startDaemon({ port: 0 })
  const auth = JSON.parse(readFileSync(join(state, 'daemon.json'), 'utf8')).auth
  const base = `http://127.0.0.1:${daemon.port}`
  const json = async (path, init = {}) => {
    const response = await fetch(base + path, { ...init, headers: { Authorization: `Bearer ${auth}`, 'Content-Type': 'application/json', ...(init.headers || {}) } })
    return { status: response.status, body: await response.json() }
  }
  /** A page ask created the way a non-MCP client creates one, which is what leaves it in draft. */
  const draftPage = async () => {
    const created = await json('/api/asks', {
      method: 'POST',
      body: JSON.stringify({
        ask: {
          kind: 'page', purpose: 'question', title: `Draft ${Date.now()}`,
          why: 'A page ask created over HTTP, then published with the MCP tool.',
          steps: ['none'], tried: ['created through POST /api/asks'], only_you: 'judgment',
        },
        origin: { agent: 'fixture' },
      }),
    })
    assert.equal(created.status, 201, JSON.stringify(created.body))
    return created.body
  }
  return { daemon, json, draftPage, stop: () => within('daemon.close()', 10000, daemon.close()) }
}

test('a removed field-edit argument is refused by the tool and never reaches the callee', async (t) => {
  const { state, env } = scratch()
  const callee = await recordingCallee()
  writeFileSync(join(state, 'daemon.json'), JSON.stringify({ port: callee.port, auth: 'stub-token', pid: process.pid }), { mode: 0o600 })
  const mcp = startMcp(env)
  t.after(async () => {
    try { await mcp.stop() } finally { await callee.close(); rmSync(state, { recursive: true, force: true }) }
  })
  await mcp.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fixture', version: '0' } })

  for (const key of REMOVED) {
    const response = await mcp.call('unblock_update', { ticket: 'ub_stub', why: 'Measured: the caller passed a removed key.', [key]: [] })
    assert.ok(response.error, `${key} must be refused, not accepted: ${JSON.stringify(response.result)}`)
    assert.match(response.error.message, new RegExp(key), 'the refusal names the argument the caller sent')
    assert.match(response.error.message, /removed in C4/, 'and says why it is gone')
    assert.match(response.error.message, /the page is the form/, 'and what the repair is')
    assert.equal(callee.requests.length, 0, `${key} must not be forwarded: the callee was asked ${JSON.stringify(callee.requests)}`)
  }

  // POSITIVE CONTROL. Without it, "0 requests" is also what an unwired recorder reports.
  const legit = await mcp.call('unblock_update', { ticket: 'ub_stub', why: 'A legitimate revision.' })
  assert.ok(legit.result, `a legitimate update must still work: ${JSON.stringify(legit.error)}`)
  assert.equal(callee.requests.length, 1, 'the recorder is wired and sees the legitimate update')
  assert.equal(callee.requests[0].body.why, 'A legitimate revision.')
  for (const key of REMOVED) assert.equal(Object.hasOwn(callee.requests[0].body, key), false, `${key} is not in the forwarded body`)
})

test('every argument the update tool advertises reaches the callee', async (t) => {
  const { state, env } = scratch()
  const callee = await recordingCallee()
  writeFileSync(join(state, 'daemon.json'), JSON.stringify({ port: callee.port, auth: 'stub-token', pid: process.pid }), { mode: 0o600 })
  const mcp = startMcp(env)
  t.after(async () => {
    try { await mcp.stop() } finally { await callee.close(); rmSync(state, { recursive: true, force: true }) }
  })
  await mcp.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fixture', version: '0' } })

  const tools = (await mcp.request('tools/list', {})).result.tools
  const update = tools.find((tool) => tool.name === 'unblock_update')
  assert.ok(update, 'unblock_update is offered')
  const advertised = Object.keys(update.inputSchema.properties).filter((key) => key !== 'ticket')
  assert.ok(advertised.includes('ready'), 'the tool advertises ready — this is the argument the handler dropped')

  const args = { ticket: 'ub_stub' }
  for (const key of advertised) args[key] = sampleFor(update.inputSchema.properties[key])
  const response = await mcp.call('unblock_update', args)
  assert.ok(response.result, `an update using only advertised arguments must be accepted: ${JSON.stringify(response.error)}`)
  assert.equal(callee.requests.length, 1, 'exactly one update reached the callee')
  const body = callee.requests[0].body
  const dropped = advertised.filter((key) => !Object.hasOwn(body, key))
  assert.deepEqual(dropped, [], `the handler dropped advertised arguments: ${dropped.join(', ')} — each one is a promise the tool makes and the callee never hears`)
  const invented = Object.keys(body).filter((key) => !advertised.includes(key))
  assert.deepEqual(invented, [], `the handler forwards arguments it does not advertise: ${invented.join(', ')}`)
})

test('ready: true publishes a draft page ask, and the reply does not name a field list a page does not have', async (t) => {
  const { state, env } = scratch()
  const daemon = await bootDaemon(state, env)
  const mcp = startMcp(env)
  t.after(async () => {
    try { await mcp.stop() } finally { await daemon.stop(); rmSync(state, { recursive: true, force: true }) }
  })
  await mcp.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fixture', version: '0' } })

  const ask = await daemon.draftPage()
  assert.equal(ask.status, 'draft', 'the ask is out of the queue until the page is finished')

  const response = await mcp.call('unblock_update', { ticket: ask.ticket, ready: true })
  assert.ok(response.result, `ready: true must be honoured: ${JSON.stringify(response.error)}`)
  assert.equal(response.result.structuredContent.ask.status, 'open', 'ready is the draft -> open transition')
  const text = response.result.content[0].text
  assert.doesNotMatch(text, /it now asks:\s*\./, 'a page ask has no fields, so the reply must not name an empty list')
  assert.match(text, new RegExp(`^Updated ${ask.ticket}\\.`), text)
  assert.equal((await daemon.json(`/api/asks/${ask.ticket}`)).body.status, 'open', 'and the queue now holds it')

  // The second dropped argument, same arm: an advertised priority change must land.
  const levelled = await mcp.call('unblock_update', { ticket: ask.ticket, level: 'P1' })
  assert.ok(levelled.result, `level must be honoured: ${JSON.stringify(levelled.error)}`)
  assert.equal(levelled.result.structuredContent.ask.level, 'P1', 'level reached the callee')
})

test('end to end, a removed field-edit argument is refused and the ask is unchanged', async (t) => {
  // NOT a decider (see the header): the callee refused these keys before the fix too.
  // It is the contract arm — a caller must be told, by name, that nothing was written.
  const { state, env } = scratch()
  const daemon = await bootDaemon(state, env)
  const mcp = startMcp(env)
  t.after(async () => {
    try { await mcp.stop() } finally { await daemon.stop(); rmSync(state, { recursive: true, force: true }) }
  })
  await mcp.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fixture', version: '0' } })

  const ask = await daemon.draftPage()
  await daemon.json(`/api/asks/${ask.ticket}/update`, { method: 'POST', body: JSON.stringify({ ready: true }) })
  const before = (await daemon.json(`/api/asks/${ask.ticket}`)).body

  const response = await mcp.call('unblock_update', { ticket: ask.ticket, why: 'This must not be written.', add_fields: [] })
  assert.ok(response.error, 'the caller must be told, not quietly ignored')
  assert.match(response.error.message, /add_fields/)
  assert.match(response.error.message, /Nothing was sent/)

  const after = (await daemon.json(`/api/asks/${ask.ticket}`)).body
  assert.equal(after.why, before.why, 'the refused update is a no-op')
  assert.equal(after.revision, before.revision, 'and it does not bump the revision the human is looking at')
})
