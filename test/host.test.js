/**
 * The tailnet boundary: which Host and Origin headers the daemon serves, whose
 * proxy identity it trusts, and what a capability link can reach. These are
 * the checks that were missing when a daemon with no public origin 403'd every
 * hosted link for a day.
 */
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const stateDir = mkdtempSync(join(tmpdir(), 'unblock-host-'))
const configDir = join(stateDir, 'config')
process.env.UNBLOCK_STATE_DIR = stateDir
process.env.UNBLOCK_CONFIG_DIR = configDir
process.env.UNBLOCK_SECRET_BACKEND = 'env'
// The daemon reads these from the config file, exactly as production does.
delete process.env.UNBLOCK_PUBLIC_ORIGIN
delete process.env.UNBLOCK_TRUSTED_PROXY
delete process.env.UNBLOCK_ALLOWED_USERS

const PUBLIC_HOST = 'studio.tailf266ac.ts.net'
const PUBLIC_ORIGIN = `https://${PUBLIC_HOST}:8797`
const ALLOWED_USER = 'a.neyman17@gmail.com'

const { mkdirSync } = await import('node:fs')
mkdirSync(configDir, { recursive: true })
writeFileSync(
  join(configDir, 'config.json'),
  JSON.stringify({ public_origin: PUBLIC_ORIGIN, trusted_proxy: 'tailscale', allowed_users: [ALLOWED_USER] }),
)

const { startDaemon, loadOrCreateSecret } = await import('../src/daemon.js')
const authSecret = loadOrCreateSecret()

let daemon

/**
 * Raw request with full control over headers. node:http rather than fetch,
 * because undici silently drops a caller-set Host header — which would make
 * every host check below pass against loopback and prove nothing.
 */
function raw(pathname, { method = 'GET', headers = {}, body } = {}) {
  const payload = body ? JSON.stringify(body) : undefined
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: daemon.port,
        path: pathname,
        method,
        headers: {
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...headers,
        },
      },
      (res) => {
        let text = ''
        res.setEncoding('utf8')
        res.on('data', (chunk) => (text += chunk))
        res.on('end', () => {
          let json = null
          try {
            json = JSON.parse(text)
          } catch {
            /* html */
          }
          resolve({ status: res.statusCode, json, text })
        })
      },
    )
    req.on('error', reject)
    if (payload) req.write(payload)
    req.end()
  })
}

const authed = (extra = {}) => ({ Authorization: `Bearer ${authSecret}`, ...extra })
const viaTailnet = (extra = {}) => ({
  Host: `${PUBLIC_HOST}:8797`,
  'tailscale-user-login': ALLOWED_USER,
  'tailscale-user-name': 'Alex',
  ...extra,
})

const textField = (name, extras = {}) => ({ name, type: 'text', label: name, required: true, ...extras })

async function createAsk(ask, origin = { session_id: `s-${Math.random()}` }) {
  ask = { only_you: ask.purpose === 'decision' ? 'judgment' : 'message', tried: ['Checked the CLI and API; neither can contact the owner directly.'], ...ask }
  const { status, json } = await raw('/api/asks', { method: 'POST', headers: authed(), body: { ask, origin } })
  assert.equal(status, 201, JSON.stringify(json))
  return json
}

test.before(async () => {
  daemon = await startDaemon({ port: 0 })
})
test.after(async () => {
  await daemon.close()
  rmSync(stateDir, { recursive: true, force: true })
})

test('health reports the origin it took from the config file', async () => {
  const { status, json } = await raw('/api/health')
  assert.equal(status, 200)
  assert.equal(json.public_origin, PUBLIC_ORIGIN)
  assert.equal(json.trusted_proxy, 'tailscale')
  assert.equal(json.config.present, true)
  assert.ok(json.config.applied.includes('UNBLOCK_PUBLIC_ORIGIN'))
})

test('Host: loopback names and the configured tailnet host are served', async () => {
  for (const host of ['127.0.0.1', 'localhost', `${PUBLIC_HOST}:8797`, PUBLIC_HOST]) {
    const { status } = await raw('/api/health', { headers: { Host: host } })
    assert.equal(status, 200, `Host ${host}`)
  }
})

test('Host: anything else is refused before authentication runs', async () => {
  for (const host of ['evil.example', 'evil.tailf266ac.ts.net:8797', `${PUBLIC_HOST}.evil.example`, 'xstudio.tailf266ac.ts.net']) {
    const { status, json } = await raw('/api/health', { headers: { Host: host } })
    assert.equal(status, 403, `Host ${host}`)
    assert.equal(json.error, 'invalid host')
    // Even a valid daemon secret does not help on the wrong host.
    const authedTry = await raw('/api/asks', { headers: authed({ Host: host }) })
    assert.equal(authedTry.status, 403)
  }
})
test('proxy identity: trusted only on the public host, only for an allowed login', async () => {
  // Right host, right user: the canonical page and its API answer without a token.
  const page = await raw('/', { headers: viaTailnet() })
  assert.equal(page.status, 200)
  assert.match(page.text, /__UNBLOCK_BOOT__/)
  assert.match(page.text, new RegExp(ALLOWED_USER.replace('.', '\\.')))
  const queue = await raw('/api/queue', { headers: viaTailnet() })
  assert.equal(queue.status, 200)
  assert.ok(Array.isArray(queue.json.asks))

  // Same headers on a loopback Host: a local process cannot forge its way in.
  const forged = await raw('/api/queue', { headers: { 'tailscale-user-login': ALLOWED_USER } })
  assert.equal(forged.status, 401)

  // Right host, wrong user.
  const stranger = await raw('/api/queue', { headers: viaTailnet({ 'tailscale-user-login': 'someone@else.example' }) })
  assert.equal(stranger.status, 401)

  // Right host, no identity header (a Funnel hit would look like this).
  const anonymous = await raw('/api/queue', { headers: { Host: `${PUBLIC_HOST}:8797` } })
  assert.equal(anonymous.status, 401)
  const root = await raw('/', { headers: { Host: `${PUBLIC_HOST}:8797` } })
  assert.equal(root.status, 401) // no panel for an unidentified viewer
})

// swarm-diot4: validateOriginHeader allowed only http://127.0.0.1:<port> plus the
// exact public origin, while validateHostHeader also serves localhost/::1. A
// browser on http://localhost:<port> therefore passed Host and was refused 403
// invalid origin on every submit, though the same page on 127.0.0.1 worked.
// Loopback origins must pass on a loopback Host, at this daemon's own port;
// everything else about the gate is unchanged.
test('Origin: loopback names pass on a loopback Host at the daemon port', async () => {
  const port = daemon.port
  const loopbackOrigins = [
    `http://127.0.0.1:${port}`,
    `http://localhost:${port}`,
    `http://[::1]:${port}`,
  ]
  for (const origin of loopbackOrigins) {
    for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]) {
      const { status, json } = await raw('/api/health', { headers: { Host: host, Origin: origin } })
      assert.equal(status, 200, `Host ${host} Origin ${origin}: ${JSON.stringify(json)}`)
    }
  }
  // The submit disposition itself: past the origin gate, an empty answer body
  // is answered 400 ticket-required — never 403 invalid-origin. Authed, so the
  // 400 is the handler's verdict and not an auth refusal in disguise.
  for (const host of [`127.0.0.1:${port}`, `localhost:${port}`]) {
    const name = host.startsWith('localhost') ? 'localhost' : '127.0.0.1'
    const { status, json } = await raw('/api/answer', {
      method: 'POST',
      headers: authed({ Host: host, Origin: `http://${name}:${port}` }),
      body: {},
    })
    assert.equal(status, 400, `POST /api/answer Host ${host}: ${JSON.stringify(json)}`)
    assert.equal(json.error, 'ticket is required')
  }
})

// swarm-78h1l (Android): the exact-tailnet Origin passes (above), but three
// non-exact shapes a phone browser/WebView can send were refused 403 invalid
// origin at the gate, measured live against 127.0.0.1:4488 before this fix:
// (a) a trailing slash on the sandboxed submit path (`.../submit/`, `.../page/`)
//     — the page form's relative action can resolve with one;
// (b) `Origin: null` on the panel's own write routes (POST /api/answer,
//     /api/draft, /api/client-log) even with a proved tailnet identity — an
//     opaque-origin fetch has no serialised origin to compare exactly;
// (c) an upper-case Host (`VICI...:4488`) — hostnames are case-insensitive and
//     `new URL(...).hostname` lower-cases the Origin side, so only the Host
//     side refused. Each arm below was RED pre-fix (403) and is GREEN here;
//     the refusals that must survive are pinned in the same block.
test('Origin: Android shapes — slash submit, null panel writes with identity, upper-case Host', async () => {
  const port = daemon.port
  // (a) Trailing slash on the sandboxed submit surfaces: normalized before
  // routing, so the slashed path reaches the SAME handlers as the unslashed
  // one. The verdict pinned here is the handler's (400 EMPTY_SUBMISSION on
  // an empty body), not merely past-the-gate — pre-routing-fix the slashed
  // submit passed the origin gate and then 404'd in routeTicket.
  const pageAsk = await createAsk({ kind: 'page', title: 'Slash submit', why: 'Why this page exists and what answering it decides.', tried: ['Checked the CLI and API; neither can contact the owner directly.'], only_you: 'judgment', purpose: 'decision', project: 'checkout' })
  await raw(`/api/asks/${pageAsk.ticket}/update`, { method: 'POST', headers: authed(), body: { ready: true } })
  for (const suffix of ['submit/', 'page/', 'page.html/']) {
    const { status, json } = await raw(`/api/asks/${pageAsk.ticket}/${suffix}`, {
      method: 'POST',
      headers: viaTailnet({ Origin: 'null', 'Content-Type': 'application/json' }),
      body: {},
    })
    assert.equal(status, 400, `POST /api/asks/<page>/${suffix} Origin null: ${JSON.stringify(json)}`)
    assert.equal(json?.code, 'EMPTY_SUBMISSION', `POST /api/asks/<page>/${suffix} Origin null`)
  }
  // Slashed panel writes route identically: 400 ticket-required, never 403/404.
  const slashedAnswer = await raw('/api/answer/', { method: 'POST', headers: viaTailnet({ Origin: 'null' }), body: {} })
  assert.equal(slashedAnswer.status, 400)
  assert.equal(slashedAnswer.json.error, 'ticket is required')
  // (b) Opaque origin on panel writes WITH a proved human identity passes the
  // gate: /api/answer answers 400 ticket-required (the handler verdict),
  // /api/draft and /api/client-log proceed past the gate.
  for (const path of ['/api/answer', '/api/answer/', '/api/draft', '/api/client-log']) {
    const { status, json } = await raw(path, {
      method: 'POST',
      headers: viaTailnet({ Origin: 'null' }),
      body: {},
    })
    assert.notEqual(status, 403, `POST ${path} Origin null + identity: ${JSON.stringify(json)}`)
    assert.notEqual(json?.error, 'invalid origin', `POST ${path} Origin null + identity`)
  }
  const answer = await raw('/api/answer', { method: 'POST', headers: viaTailnet({ Origin: 'null' }), body: {} })
  assert.equal(answer.status, 400)
  assert.equal(answer.json.error, 'ticket is required')
  // (d) Opaque-origin GETs with proved identity: ask page load itself
  // (measured Firefox Android navigate, Origin null) and panel reads.
  for (const path of [, '/api/queue', '/api/session']) {
    const { status, json } = await raw(path, { headers: viaTailnet({ Origin: 'null' }) })
    assert.notEqual(json?.error, 'invalid origin', )
  }
  // (c) Upper-case Host is the same host.
  const upper = await raw('/api/health', { headers: { Host: `${PUBLIC_HOST.toUpperCase()}:8797`, Origin: PUBLIC_ORIGIN } })
  assert.equal(upper.status, 200, `upper-case Host: ${JSON.stringify(upper.json)}`)
  // Refusals that must survive: opaque origin WITHOUT a proved identity, and
  // opaque origin on routes outside the two confined lists.
  const anon = await raw('/api/answer', { method: 'POST', headers: { Host: `${PUBLIC_HOST}:8797`, Origin: 'null' }, body: {} })
  assert.equal(anon.status, 403)
  assert.equal(anon.json.error, 'invalid origin')
  for (const [method, path] of [['POST', '/api/asks'], ['POST', '/api/links'], ['GET', '/api/health'], ['POST', '/api/asks/ub_test/cancel']]) {
    const { status, json } = await raw(path, { method, headers: viaTailnet({ Origin: 'null' }), body: {} })
    assert.equal(status, 403, `${method} ${path} Origin null + identity`)
    assert.equal(json.error, 'invalid origin')
  }
  // And an ordinary (non-null) wrong origin is still refused even with identity.
  const evil = await raw('/api/answer', { method: 'POST', headers: viaTailnet({ Origin: 'https://evil.example' }), body: {} })
  assert.equal(evil.status, 403)
  assert.equal(evil.json.error, 'invalid origin')
  void port
})

test('Origin: non-loopback, wrong-port, and loopback-on-tailnet origins still refused', async () => {
  const port = daemon.port
  const refused = [
    // External origin on a loopback Host.
    { Host: `127.0.0.1:${port}`, Origin: 'https://evil.example' },
    // Loopback name at somebody else's port is not this daemon's origin.
    { Host: `localhost:${port}`, Origin: `http://localhost:${port + 1}` },
    { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port + 1}` },
    // A loopback Origin presented on the tailnet Host is not a loopback request.
    { Host: `${PUBLIC_HOST}:8797`, Origin: `http://localhost:${port}` },
    // The public origin over plain http is not the exact public origin.
    { Host: `${PUBLIC_HOST}:8797`, Origin: `http://${PUBLIC_HOST}:8797` },
    // Opaque origin stays confined to the sandboxed page surfaces.
    { Host: `127.0.0.1:${port}`, Origin: 'null' },
  ]
  for (const headers of refused) {
    const { status, json } = await raw('/api/health', { headers })
    assert.equal(status, 403, JSON.stringify(headers))
    assert.equal(json.error, 'invalid origin', JSON.stringify(headers))
  }
  // Controls, each of which could have failed: the exact public origin on the
  // public host still passes, and a request with no Origin at all is unchanged.
  const tailnet = await raw('/api/health', { headers: { Host: `${PUBLIC_HOST}:8797`, Origin: PUBLIC_ORIGIN } })
  assert.equal(tailnet.status, 200)
  const noOrigin = await raw('/api/health', { headers: { Host: `localhost:${port}` } })
  assert.equal(noOrigin.status, 200)
})
