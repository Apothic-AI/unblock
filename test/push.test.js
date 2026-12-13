/**
 * Web Push (VAPID) for new asks (swarm-ziih8).
 *
 * Hermetic: the push transport is injected and captures requests instead of
 * touching the network, and the captured body is decrypted receiver-side
 * with the subscription's own private key — so the encryption is proved by
 * an independent path, not by the sender agreeing with itself.
 */
import assert from 'node:assert/strict'
import http from 'node:http'
import { createDecipheriv, createECDH, createHmac, createPublicKey, generateKeyPairSync, randomBytes, verify } from 'node:crypto'
import { chmodSync, existsSync, mkdtempSync, rmSync, statSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const stateDir = mkdtempSync(join(tmpdir(), 'unblock-push-'))
const configDir = join(stateDir, 'config')
const vapidFile = join(stateDir, 'secrets', 'unblock-vapid-private.json')
process.env.UNBLOCK_STATE_DIR = stateDir
process.env.UNBLOCK_CONFIG_DIR = configDir
process.env.UNBLOCK_SECRET_BACKEND = 'env'
process.env.UNBLOCK_VAPID_PRIVATE_KEY_FILE = vapidFile
process.env.UNBLOCK_VAPID_SUBJECT = 'mailto:test@example.com'
delete process.env.UNBLOCK_PUBLIC_ORIGIN
delete process.env.UNBLOCK_TRUSTED_PROXY
delete process.env.UNBLOCK_ALLOWED_USERS
delete process.env.UNBLOCK_VAPID_ENABLED

const PUBLIC_HOST = 'studio.tailf266ac.ts.net'
const PUBLIC_ORIGIN = `https://${PUBLIC_HOST}:8797`
const ALLOWED_USER = 'a.neyman17@gmail.com'

mkdirSync(configDir, { recursive: true })
writeFileSync(join(configDir, 'config.json'), JSON.stringify({
  public_origin: PUBLIC_ORIGIN, trusted_proxy: 'tailscale', allowed_users: [ALLOWED_USER],
}))

const { startDaemon, loadOrCreateSecret } = await import('../src/daemon.js')
const { Store } = await import('../src/store.js')
const { loadOrGenerateVapidKeys, validatePushSubscription, sendPushNotification, sendToSubscriptions } =
  await import('../src/push.js')
const authSecret = loadOrCreateSecret()

/** Captures every send instead of delivering; `status` is mutable per test. */
const sent = []
const transportState = { status: 201 }
async function fakeTransport(url, init) {
  sent.push({ url, headers: init.headers, body: Buffer.from(init.body) })
  return { status: transportState.status }
}

let daemon

function raw(pathname, { method = 'GET', headers = {}, body } = {}) {
  const payload = body ? JSON.stringify(body) : undefined
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port: daemon.port, path: pathname, method,
        headers: { ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}), ...headers } },
      (res) => {
        let text = ''
        res.setEncoding('utf8')
        res.on('data', (chunk) => (text += chunk))
        res.on('end', () => {
          let json = null
          try { json = JSON.parse(text) } catch { /* html */ }
          resolve({ status: res.statusCode, json, text })
        })
      })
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

function makeSubscription(endpoint = 'https://push.example/sub/1') {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const jwk = publicKey.export({ format: 'jwk' })
  const p256dh = Buffer.concat([
    Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url'),
  ]).toString('base64url')
  const auth = randomBytes(16).toString('base64url')
  return { endpoint, keys: { p256dh, auth }, privateKey }
}

async function createPageAsk(title) {
  const { status, json } = await raw('/api/asks', {
    method: 'POST', headers: authed(),
    body: {
      ask: {
        kind: 'page', title, purpose: 'decision', only_you: 'judgment',
        why: 'Push must announce this ask to the subscribed phone.',
        tried: ['Checked the CLI and API; neither can contact the owner directly.'],
        project: 'push-test',
      },
      origin: { session_id: `push-${Math.random()}` },
    },
  })
  assert.equal(status, 201, JSON.stringify(json))
  return json
}

async function markReady(ticket) {
  const { status, json } = await raw(`/api/asks/${ticket}/update`, { method: 'POST', headers: authed(), body: { ready: true } })
  assert.equal(status, 200, JSON.stringify(json))
  await daemon.flushPushNotifications()
}

/** Receiver-side aes128gcm decryption (RFC 8291/8188), independent of the sender. */
function decryptPush(body, uaPrivateKey, authB64) {
  const salt = body.subarray(0, 16)
  const idlen = body[20]
  const senderPub = body.subarray(21, 21 + idlen)
  const ciphertext = body.subarray(21 + idlen)
  const pubJwk = createPublicKey(uaPrivateKey).export({ format: 'jwk' })
  const uaPub = Buffer.concat([Buffer.from([4]), Buffer.from(pubJwk.x, 'base64url'), Buffer.from(pubJwk.y, 'base64url')])
  const ecdh = createECDH('prime256v1')
  ecdh.setPrivateKey(Buffer.from(uaPrivateKey.export({ format: 'jwk' }).d, 'base64url'))
  const shared = ecdh.computeSecret(senderPub)
  const extract = (s, ikm) => createHmac('sha256', s).update(ikm).digest()
  const expand = (prk, info, len) => {
    let out = Buffer.alloc(0); let t = Buffer.alloc(0)
    for (let i = 1; out.length < len; i++) {
      t = createHmac('sha256', prk).update(Buffer.concat([t, info, Buffer.from([i])])).digest()
      out = Buffer.concat([out, t])
    }
    return out.subarray(0, len)
  }
  // RFC 8291 aes128gcm derivation, written from the spec text (not copied
  // from src/push.js — a shared wrong copy passed a first version of this
  // test while pywebpush/http_ece refused both directions; see DECISIONS).
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPub, senderPub])
  const prkKey = expand(extract(Buffer.from(authB64, 'base64url'), shared), keyInfo, 32)
  const prk = extract(salt, prkKey)
  const cek = expand(prk, Buffer.from('Content-Encoding: aes128gcm\0'), 16)
  const nonce = expand(prk, Buffer.from('Content-Encoding: nonce\0'), 12)
  const decipher = createDecipheriv('aes-128-gcm', cek, nonce)
  decipher.setAuthTag(ciphertext.subarray(ciphertext.length - 16))
  const plain = Buffer.concat([decipher.update(ciphertext.subarray(0, ciphertext.length - 16)), decipher.final()])
  assert.equal(plain[plain.length - 1], 2, 'last-record delimiter')
  return plain.subarray(0, plain.length - 1).toString('utf8')
}

test.before(async () => {
  daemon = await startDaemon({ port: 0, pushTransport: fakeTransport })
})
test.after(async () => {
  await daemon.close()
  rmSync(stateDir, { recursive: true, force: true })
})

test('vapid: keypair generated once at 0600, public key served only to a proved human', async () => {
  assert.ok(existsSync(vapidFile), 'private key file created')
  assert.equal(statSync(vapidFile).mode & 0o777, 0o600, 'private key file mode')
  const head = viaTailnet()
  const { status, json } = await raw('/api/push/vapid-public-key', { headers: head })
  assert.equal(status, 200, JSON.stringify(json))
  assert.equal(json.enabled, true)
  assert.match(json.public_key, /^[A-Za-z0-9_-]{87}$/)
  assert.ok(json.public_key.startsWith('B'), 'uncompressed EC point')
  // The bearer alone (an agent) may not take the public key: subscribe/unsubscribe
  // are human surfaces, the same rule as approval writes.
  const bearer = await raw('/api/push/vapid-public-key', { headers: authed() })
  assert.equal(bearer.status, 403)
  assert.equal(bearer.json.code, 'HUMAN_ONLY')
  const anon = await raw('/api/push/vapid-public-key', { headers: { Host: `${PUBLIC_HOST}:8797` } })
  assert.equal(anon.status, 401)
})

test('subscribe: payload validation, identity refusal, and host/origin gates unchanged', async () => {
  const sub = makeSubscription()
  // Bearer-only cannot subscribe.
  const bearer = await raw('/api/push/subscriptions', { method: 'POST', headers: authed(), body: { subscription: sub } })
  assert.equal(bearer.status, 403)
  assert.equal(bearer.json.code, 'HUMAN_ONLY')
  // Anonymous cannot.
  const anon = await raw('/api/push/subscriptions', { method: 'POST', headers: { Host: `${PUBLIC_HOST}:8797` }, body: { subscription: sub } })
  assert.equal(anon.status, 401)
  // Evil Host refused before anything (swarm-diot4 gate intact).
  const evil = await raw('/api/push/subscriptions', {
    method: 'POST',
    headers: { Host: 'evil.example', 'tailscale-user-login': ALLOWED_USER },
    body: { subscription: sub },
  })
  assert.equal(evil.status, 403)
  assert.equal(evil.json.error, 'invalid host')
  // Opaque origin without identity refused (swarm-78h1l gate intact).
  const nullOrigin = await raw('/api/push/subscriptions', {
    method: 'POST', headers: { Host: `${PUBLIC_HOST}:8797`, Origin: 'null' }, body: { subscription: sub },
  })
  assert.equal(nullOrigin.status, 403)
  assert.equal(nullOrigin.json.error, 'invalid origin')
  // Malformed subscriptions are 400 with a named code.
  for (const bad of [
    { endpoint: 'http://push.example/sub/1', keys: sub.keys },
    { endpoint: 'not a url', keys: sub.keys },
    { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh } },
    { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: 'AAAA' } },
    { endpoint: sub.endpoint, keys: { p256dh: 'AAAA', auth: sub.keys.auth } },
    null,
  ]) {
    const { status, json } = await raw('/api/push/subscriptions', {
      method: 'POST', headers: viaTailnet(), body: { subscription: bad },
    })
    assert.equal(status, 400, JSON.stringify(bad))
    assert.equal(json.code, 'INVALID_SUBSCRIPTION')
  }
  // Wrong-port loopback origin refused (pattern pinned by host.test.js).
  const wrongPort = await raw('/api/push/vapid-public-key', {
    headers: { Host: `127.0.0.1:${daemon.port}`, Origin: 'http://127.0.0.1:9999' },
  })
  assert.equal(wrongPort.status, 403)
  assert.equal(wrongPort.json.error, 'invalid origin')
})

test('send on new ask: page becoming ready pushes a decryptable, VAPID-signed notification', async () => {
  transportState.status = 201
  sent.length = 0
  const sub = makeSubscription('https://push.example/sub-ready')
  const ok = await raw('/api/push/subscriptions', {
    method: 'POST', headers: viaTailnet(),
    body: { subscription: { endpoint: sub.endpoint, keys: sub.keys } },
  })
  assert.equal(ok.status, 201, JSON.stringify(ok.json))
  assert.equal(ok.json.keys_echoed, undefined, 'subscription secrets are never echoed')

  const ask = await createPageAsk('Push ready ping')
  await daemon.flushPushNotifications()
  assert.equal(sent.length, 0, 'a draft page ask is not yet waiting, so no push')

  await markReady(ask.ticket)
  assert.equal(sent.length, 1)
  const call = sent[0]
  assert.equal(call.url, sub.endpoint)
  assert.equal(call.headers['Content-Encoding'], 'aes128gcm')
  assert.match(call.headers.Authorization, /^WebPush /)
  assert.match(call.headers['Crypto-Key'], /^p256ecdsa=[A-Za-z0-9_-]{87}$/)

  // VAPID JWT verifies against the served public key, aud is the endpoint origin.
  const jwt = call.headers.Authorization.slice('WebPush '.length)
  const [headB64, payloadB64, sigB64] = jwt.split('.')
  const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString())
  assert.equal(payload.aud, 'https://push.example')
  assert.equal(payload.sub, 'mailto:test@example.com')
  assert.ok(payload.exp * 1000 > Date.now() && payload.exp <= Date.now() / 1000 + 24 * 3600 + 5)
  const { status: keyStatus, json: keyJson } = await raw('/api/push/vapid-public-key', { headers: viaTailnet() })
  assert.equal(keyStatus, 200)
  const pubJwk = JSON.parse(JSON.stringify({ kty: 'EC', crv: 'P-256' }))
  const point = Buffer.from(keyJson.public_key, 'base64url')
  pubJwk.x = point.subarray(1, 33).toString('base64url')
  pubJwk.y = point.subarray(33, 65).toString('base64url')
  const vapidPublic = createPublicKey({ key: pubJwk, format: 'jwk' })
  assert.ok(verify('sha256', Buffer.from(`${headB64}.${payloadB64}`), { key: vapidPublic, dsaEncoding: 'ieee-p1363' }, Buffer.from(sigB64, 'base64url')))

  const text = decryptPush(call.body, sub.privateKey, sub.keys.auth)
  const notification = JSON.parse(text)
  assert.equal(notification.ticket, ask.ticket)
  assert.match(notification.body, /Push ready ping/)
})

test('expired endpoint (410) is pruned and never sent to again', async () => {
  transportState.status = 410
  sent.length = 0
  const sub = makeSubscription('https://push.example/sub-gone')
  const ok = await raw('/api/push/subscriptions', {
    method: 'POST', headers: viaTailnet(),
    body: { subscription: { endpoint: sub.endpoint, keys: sub.keys } },
  })
  assert.equal(ok.status, 201, JSON.stringify(ok.json))
  await markReady((await createPageAsk('Gone endpoint ask')).ticket)
  assert.equal(sent.filter((c) => c.url === sub.endpoint).length, 1)
  sent.length = 0
  await markReady((await createPageAsk('Second ask after prune')).ticket)
  assert.equal(sent.filter((c) => c.url === sub.endpoint).length, 0, 'pruned endpoint receives nothing further')
  transportState.status = 201
})

test('unsubscribe removes only the caller identity subscription', async () => {
  const sub = makeSubscription('https://push.example/sub-unsub')
  const ok = await raw('/api/push/subscriptions', {
    method: 'POST', headers: viaTailnet(),
    body: { subscription: { endpoint: sub.endpoint, keys: sub.keys } },
  })
  assert.equal(ok.status, 201)
  const bearer = await raw('/api/push/subscriptions', {
    method: 'DELETE', headers: authed(), body: { endpoint: sub.endpoint },
  })
  assert.equal(bearer.status, 403)
  const gone = await raw('/api/push/subscriptions', {
    method: 'DELETE', headers: viaTailnet(), body: { endpoint: sub.endpoint },
  })
  assert.equal(gone.status, 200, JSON.stringify(gone.json))
  assert.equal(gone.json.removed, true)
  sent.length = 0
  await markReady((await createPageAsk('After unsubscribe')).ticket)
  assert.equal(sent.filter((c) => c.url === sub.endpoint).length, 0)
})

test('no required-fields regression: an empty page submission is still accepted', async () => {
  const ask = await createPageAsk('Empty submission with push wired')
  await markReady(ask.ticket)
  const { status, json } = await raw(`/api/asks/${ask.ticket}/submit`, {
    method: 'POST',
    headers: viaTailnet({ Origin: 'null', 'Content-Type': 'application/json', Accept: 'application/json' }),
    body: {},
  })
  assert.notEqual(json?.error, 'invalid origin')
  assert.equal(status, 200, JSON.stringify(json))
})

test('store: subscriptions persist per identity, upsert by endpoint, delete is identity-scoped', () => {
  const store = new Store(join(stateDir, 'push-store.db'))
  try {
    const a = makeSubscription('https://push.example/store-a')
    const b = makeSubscription('https://push.example/store-b')
    store.savePushSubscription('session:alex@example.com', { endpoint: a.endpoint, keys: a.keys })
    store.savePushSubscription('session:alex@example.com', { endpoint: a.endpoint, keys: a.keys })
    store.savePushSubscription('tailnet:alex@example.com', { endpoint: b.endpoint, keys: b.keys })
    assert.equal(store.pushSubscriptionsFor('session:alex@example.com').length, 1, 'upsert, not duplicate')
    assert.equal(store.pushSubscriptions().length, 2)
    assert.equal(store.deletePushSubscription('tailnet:alex@example.com', a.endpoint), false, 'wrong identity cannot delete')
    assert.equal(store.deletePushSubscription('session:alex@example.com', a.endpoint), true)
    assert.deepEqual(store.pushSubscriptionsFor('session:alex@example.com'), [])
    assert.equal(store.deletePushSubscriptionByEndpoint(b.endpoint), true)
    assert.equal(store.pushSubscriptions().length, 0)
  } finally {
    store.close()
  }
})

test('unit: subscription validation accepts https, refuses plaintext off loopback', () => {
  const sub = makeSubscription()
  assert.deepEqual(validatePushSubscription({ endpoint: sub.endpoint, keys: sub.keys }), { endpoint: sub.endpoint, keys: sub.keys })
  assert.throws(() => validatePushSubscription({ endpoint: 'http://push.example/x', keys: sub.keys }))
  assert.throws(() => validatePushSubscription({ endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: 'short' } }))
  assert.throws(() => validatePushSubscription(null))
})

test('unit: key-absent degradation — no key, no send, no throw, no file written when disabled', async () => {
  const disabledFile = join(stateDir, 'secrets', 'never-created.json')
  assert.equal(loadOrGenerateVapidKeys({ file: disabledFile, enabled: false }), null)
  assert.equal(existsSync(disabledFile), false)
  // An unwritable location degrades to null rather than taking the daemon down.
  const blocker = join(stateDir, 'secrets', 'blocker-file')
  writeFileSync(blocker, 'x')
  assert.equal(loadOrGenerateVapidKeys({ file: join(blocker, 'vapid.json'), enabled: true }), null)
  // Sending with no keys is a recorded skip, not an attempt.
  let calls = 0
  const result = await sendToSubscriptions(
    [{ endpoint: 'https://push.example/x', keys: makeSubscription().keys }],
    { title: 't', body: 'b' },
    { vapid: null, transport: async () => { calls++; return { status: 201 } } },
  )
  assert.equal(calls, 0)
  assert.deepEqual(result, { sent: 0, pruned: 0, failed: 0, skipped: true })
  // A single send maps 410 to gone:true so the caller prunes.
  const keys = loadOrGenerateVapidKeys({ file: vapidFile, enabled: true })
  assert.ok(keys)
  const gone = await sendPushNotification({
    subscription: { endpoint: 'https://push.example/gone', keys: makeSubscription().keys },
    payload: { title: 't' }, vapid: keys, subject: 'mailto:test@example.com',
    transport: async () => ({ status: 410 }),
  })
  assert.equal(gone.ok, false)
  assert.equal(gone.gone, true)
})

test('unit: config carries vapid_subject, vapid_private_key_file and vapid_enabled', async () => {
  const { applyConfig } = await import('../src/config.js')
  const dir = mkdtempSync(join(tmpdir(), 'unblock-push-config-'))
  try {
    const path = join(dir, 'config.json')
    writeFileSync(path, JSON.stringify({
      vapid_subject: 'mailto:ops@example.com',
      vapid_private_key_file: '/tmp/somewhere/vapid-private.json',
      vapid_enabled: false,
    }))
    const env = {}
    const applied = applyConfig({ env, path })
    assert.equal(env.UNBLOCK_VAPID_SUBJECT, 'mailto:ops@example.com')
    assert.equal(env.UNBLOCK_VAPID_PRIVATE_KEY_FILE, '/tmp/somewhere/vapid-private.json')
    assert.equal(env.UNBLOCK_VAPID_ENABLED, 'false')
    assert.ok(applied.applied.includes('UNBLOCK_VAPID_SUBJECT'))
    // An invalid subject is refused by the normalizer, leaving the env unset.
    writeFileSync(path, JSON.stringify({ vapid_subject: 'not a contact' }))
    const env2 = {}
    applyConfig({ env: env2, path })
    assert.equal(env2.UNBLOCK_VAPID_SUBJECT, undefined)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
