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
