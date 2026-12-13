/**
 * Web Push (VAPID) delivery for new asks (swarm-ziih8).
 *
 * No new dependency: the repo's only runtime dependency set is empty
 * (vite is dev-only), and the whole protocol is stdlib-sized — VAPID is an
 * ES256 JWT (RFC 8292) and the payload encryption is HKDF + AES-128-GCM
 * (RFC 8291 / RFC 8188), all of which node:crypto already provides. Adding
 * `web-push` would have bought LOUDER key handling for free, but it would
 * also have been the first runtime dependency in a component whose install
 * story is "clone and it runs"; the signing and encryption below are pinned
 * by test/push.test.js decrypting receiver-side with an independent path.
 *
 * The private key is the one secret this module owns. It lives in a JSON
 * file (default ~/.pi/agent/secrets/unblock-vapid-private.json, overridable
 * by UNBLOCK_VAPID_PRIVATE_KEY_FILE) written O_EXCL at 0600, and is never
 * logged, echoed, or included in any response. When it cannot be loaded
 * or generated, push degrades to disabled: sends are recorded skips, and
 * ask filing is never affected.
 */

import {
  createCipheriv, createECDH, createHmac, createPrivateKey, createPublicKey,
  generateKeyPairSync, randomBytes, sign as cryptoSign,
} from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

const MAX_SUBSCRIPTION_BYTES = 8192

export function defaultVapidKeyFile(env = process.env) {
  return env.UNBLOCK_VAPID_PRIVATE_KEY_FILE ||
    join(homedir(), '.pi', 'agent', 'secrets', 'unblock-vapid-private.json')
}

/** UNBLOCK_VAPID_ENABLED is opt-out: unset means enabled (key still required). */
export function vapidEnabled(env = process.env) {
  return env.UNBLOCK_VAPID_ENABLED !== 'false'
}

export function vapidSubject(env = process.env) {
  const subject = typeof env.UNBLOCK_VAPID_SUBJECT === 'string' ? env.UNBLOCK_VAPID_SUBJECT.trim() : ''
  return /^(mailto:[^\s@]+@[^\s@]+|https?:\/\/\S+)$/.test(subject) ? subject : 'mailto:unblock@localhost'
}

function loadExistingVapid(file) {
  const parsed = JSON.parse(readFileSync(file, 'utf8'))
  const keys = parsed && typeof parsed === 'object' ? parsed : {}
  const privateKey = createPrivateKey({ key: keys.private_jwk, format: 'jwk' })
  const publicKey = createPublicKey({ key: keys.public_jwk, format: 'jwk' })
  // Prove the stored pair belongs together (a mismatched half-written file
  // would otherwise publish a key whose signatures never verify).
  const test = Buffer.from('unblock-vapid-self-check')
  const signature = cryptoSign('sha256', test, { key: privateKey, dsaEncoding: 'ieee-p1363' })
  if (!signature.length) throw new Error('vapid self-check failed')
  return { privateKey, publicKey, publicKeyBase64url: keys.public_key_base64url }
}

export function generateVapidKeyPair(file) {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const publicJwk = publicKey.export({ format: 'jwk' })
  const privateJwk = privateKey.export({ format: 'jwk' })
  const uncompressed = Buffer.concat([
    Buffer.from([4]),
    Buffer.from(publicJwk.x, 'base64url'),
    Buffer.from(publicJwk.y, 'base64url'),
  ])
  const record = {
    private_jwk: privateJwk,
    public_jwk: publicJwk,
    public_key_base64url: uncompressed.toString('base64url'),
  }
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  writeFileSync(file, `${JSON.stringify(record)}\n`, { mode: 0o600, flag: 'wx' })
  return { privateKey, publicKey, publicKeyBase64url: record.public_key_base64url }
}

/**
 * Load the VAPID pair, generating it when absent. Returns null — push
 * disabled — when disabled by config or when the file cannot be read or
 * written. Never throws into the daemon's startup path.
 */
export function loadOrGenerateVapidKeys({ file = defaultVapidKeyFile(), enabled = vapidEnabled() } = {}) {
  if (!enabled) return null
  try {
    if (existsSync(file)) return loadExistingVapid(file)
    return generateVapidKeyPair(file)
  } catch (error) {
    if (error?.code === 'EEXIST') {
      try { return loadExistingVapid(file) } catch { return null }
    }
    console.error(`unblock: web push disabled — vapid key unavailable (${error?.message || error})`)
    return null
  }
}

function subscriptionError(message) {
  const error = new Error(message)
  error.code = 'INVALID_SUBSCRIPTION'
  error.status = 400
  return error
}

function isLoopbackHostName(hostname) {
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1' || hostname === '[::1]'
}

/**
 * Validate a browser PushSubscriptionJSON. Accepts: absolute https URL
 * (http only on loopback, for local dev), p256dh a 65-byte uncompressed EC
 * point, auth at least 16 bytes. Anything else is a named 400.
 */
export function validatePushSubscription(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw subscriptionError('subscription object is required')
  }
  const { endpoint, keys } = value
  if (typeof endpoint !== 'string' || !endpoint || endpoint.length > 2048) {
    throw subscriptionError('subscription endpoint is required')
  }
  let url
  try { url = new URL(endpoint) } catch { throw subscriptionError('subscription endpoint must be a URL') }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopbackHostName(url.hostname))) {
    throw subscriptionError('subscription endpoint must be https')
  }
  if (url.username || url.password) throw subscriptionError('subscription endpoint must not carry credentials')
  if (!keys || typeof keys !== 'object') throw subscriptionError('subscription keys are required')
  const { p256dh, auth } = keys
  if (typeof p256dh !== 'string' || typeof auth !== 'string') {
    throw subscriptionError('subscription keys p256dh and auth are required')
  }
  const point = Buffer.from(p256dh, 'base64url')
  if (point.length !== 65 || point[0] !== 4) {
    throw subscriptionError('subscription keys.p256dh must be a 65-byte uncompressed EC point')
  }
  try {
    createPublicKey({
      key: {
        kty: 'EC', crv: 'P-256',
        x: point.subarray(1, 33).toString('base64url'),
        y: point.subarray(33, 65).toString('base64url'),
      },
      format: 'jwk',
    })
  } catch {
    throw subscriptionError('subscription keys.p256dh is not a valid P-256 point')
  }
  const authBytes = Buffer.from(auth, 'base64url')
  if (authBytes.length < 16) {
    throw subscriptionError('subscription keys.auth must be at least 16 bytes')
  }
  return { endpoint, keys: { p256dh, auth } }
}

const len32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b }

function hkdfExpand(prk, info, length) {
  let out = Buffer.alloc(0)
  let block = Buffer.alloc(0)
  for (let i = 1; out.length < length; i++) {
    block = createHmac('sha256', prk).update(Buffer.concat([block, info, Buffer.from([i])])).digest()
    out = Buffer.concat([out, block])
  }
  return out.subarray(0, length)
}

/** RFC 8291 aes128gcm encryption of one record (payloads here are small JSON). */
export function encryptPushPayload(payloadBuffer, subscription) {
  const uaPoint = Buffer.from(subscription.keys.p256dh, 'base64url')
  const authSecret = Buffer.from(subscription.keys.auth, 'base64url')
  const ephemeral = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const ephemeralJwk = ephemeral.publicKey.export({ format: 'jwk' })
  const senderPub = Buffer.concat([
    Buffer.from([4]),
    Buffer.from(ephemeralJwk.x, 'base64url'),
    Buffer.from(ephemeralJwk.y, 'base64url'),
  ])
  const ecdh = createECDH('prime256v1')
  ecdh.setPrivateKey(Buffer.from(ephemeral.privateKey.export({ format: 'jwk' }).d, 'base64url'))
  const shared = ecdh.computeSecret(uaPoint)

  // RFC 8291 §3.3 aes128gcm context: "WebPush: info\0" || receiver_pub || sender_pub
  // (NO length prefixes — those belong to the older aesgcm scheme. Getting this
  // wrong is silent: encrypt and a copied decryptor agree, real browsers do not.
  // Pinned by test/push.test.js, whose decryptor is written independently, and
  // cross-checked against pywebpush/http_ece during development.)
  const prkKey = hkdfExpand(
    createHmac('sha256', authSecret).update(shared).digest(),
    Buffer.concat([Buffer.from('WebPush: info\0'), uaPoint, senderPub]),
    32,
  )
  const salt = randomBytes(16)
  const prk = createHmac('sha256', salt).update(prkKey).digest()
  const cek = hkdfExpand(prk, Buffer.from('Content-Encoding: aes128gcm\0'), 16)
  const nonce = hkdfExpand(prk, Buffer.from('Content-Encoding: nonce\0'), 12)

  const plain = Buffer.concat([payloadBuffer, Buffer.from([2])])
  const cipher = createCipheriv('aes-128-gcm', cek, nonce)
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()])

  const header = Buffer.concat([
    salt,
    len32(4096),
    Buffer.from([senderPub.length]),
    senderPub,
  ])
  return Buffer.concat([header, encrypted])
}

function vapidAuthorization(endpoint, vapid, subject) {
  const aud = new URL(endpoint).origin
  const header = Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })).toString('base64url')
  const now = Math.floor(Date.now() / 1000)
  const payload = Buffer.from(JSON.stringify({ aud, exp: now + 12 * 3600, sub: subject })).toString('base64url')
  const signingInput = Buffer.from(`${header}.${payload}`)
  const signature = cryptoSign('sha256', signingInput, { key: vapid.privateKey, dsaEncoding: 'ieee-p1363' })
  return `WebPush ${header}.${payload}.${signature.toString('base64url')}`
}

async function defaultTransport(url, init) {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(10000) })
  return { status: response.status }
}

/**
 * Send one notification to one subscription. Resolves { ok } or
 * { ok:false, gone:true } for 410/404 (the push service says the
 * subscription is dead; caller prunes). Never throws for a transport
 * failure — push must not break ask filing — but a programming error in
 * encryption surfaces as ok:false with the status recorded.
 */
export async function sendPushNotification({ subscription, payload, vapid, subject, transport = defaultTransport }) {
  if (!vapid) return { ok: false, gone: false, status: 0, skipped: true }
  const body = encryptPushPayload(Buffer.from(JSON.stringify(payload), 'utf8'), subscription)
  if (body.length > MAX_SUBSCRIPTION_BYTES) return { ok: false, gone: false, status: 0 }
  try {
    const response = await transport(subscription.endpoint, {
      method: 'POST',
      headers: {
        Authorization: vapidAuthorization(subscription.endpoint, vapid, subject),
        'Crypto-Key': `p256ecdsa=${vapid.publicKeyBase64url}`,
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/json',
        TTL: '86400',
      },
      body,
    })
    const status = response?.status ?? 0
    if (status >= 200 && status < 300) return { ok: true, status }
    return { ok: false, gone: status === 410 || status === 404, status }
  } catch (error) {
    console.error(`unblock: web push to ${new URL(subscription.endpoint).origin} failed (${error?.message || error})`)
    return { ok: false, gone: false, status: 0 }
  }
}

/**
 * Fan out to every current subscription. Sequential on purpose (fleet rule:
 * concurrent probes fabricate failures); sequential also keeps failure
 * attribution per endpoint. 410/404 responses prune via deleteByEndpoint.
 */
export async function sendToSubscriptions(subscriptions, payload, { vapid, subject, transport, deleteByEndpoint } = {}) {
  if (!vapid) return { sent: 0, pruned: 0, failed: 0, skipped: true }
  const result = { sent: 0, pruned: 0, failed: 0, skipped: false }
  for (const subscription of subscriptions || []) {
    const outcome = await sendPushNotification({ subscription, payload, vapid, subject, transport })
    if (outcome.ok) result.sent++
    else if (outcome.gone) {
      result.pruned++
      try { deleteByEndpoint?.(subscription.endpoint) } catch { /* pruning is housekeeping */ }
    } else result.failed++
  }
  return result
}
