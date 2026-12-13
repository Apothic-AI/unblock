/**
 * Web Push subscription from the panel (swarm-ziih8).
 *
 * Subscribing happens ONLY from an explicit button click: Notification
 * permission is never requested on page load, and where the browser has
 * no push support (older iOS Safari outside an installed PWA, in-app
 * WebViews) the control explains instead of failing silently.
 *
 * iOS note (CANNOT MEASURE on the leader's phone): Safari supports Web
 * Push only for an *installed* PWA (iOS 16.4+), and only when the page is
 * served over HTTPS from the public origin — which this daemon is, via
 * the tailnet. A browser tab on iOS will report no support; that is the
 * platform limit, not a bug to retry around.
 */
import { api, BASE } from './api'

export interface VapidPublicKey {
  enabled: boolean
  public_key: string | null
  subject: string
}

export type PushState =
  | { kind: 'unsupported'; reason: string }
  | { kind: 'unavailable'; reason: string }
  | { kind: 'idle' }
  | { kind: 'working' }
  | { kind: 'subscribed' }
  | { kind: 'denied'; reason: string }
  | { kind: 'error'; reason: string }

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4)
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/')
  const rawData = window.atob(base64)
  const outputArray = new Uint8Array(rawData.length)
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i)
  }
  return outputArray
}

/**
 * The service worker must be at the origin root to scope the whole panel.
 * The daemon serves the built web root at `/`, and Vite copies `public/`
 * verbatim into `dist/`, so `/service-worker.js` is that file. Under the
 * `/u/<token>` share-link base the same root path still serves (the token
 * route serves static assets), and registration uses the absolute path.
 */
export async function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator)) return null
  try {
    return await navigator.serviceWorker.register('/service-worker.js', { scope: '/' })
  } catch {
    return null
  }
}

export function pushSupport(): { supported: boolean; reason: string } {
  if (typeof window === 'undefined') return { supported: false, reason: 'not in a browser' }
  if (!('serviceWorker' in navigator)) return { supported: false, reason: 'this browser has no service workers' }
  if (!('PushManager' in window)) {
    return { supported: false, reason: 'this browser has no Web Push (on iPhone, add Unblock to the Home Screen first)' }
  }
  if (!window.isSecureContext) return { supported: false, reason: 'push needs HTTPS' }
  return { supported: true, reason: '' }
}

/** Current subscription for this browser, without prompting for anything. */
export async function currentSubscription(): Promise<PushSubscription | null> {
  if (!pushSupport().supported) return null
  const registration = await registerServiceWorker()
  if (!registration) return null
  return registration.pushManager.getSubscription()
}

export async function subscribeToPush(): Promise<PushState> {
  const support = pushSupport()
  if (!support.supported) return { kind: 'unsupported', reason: support.reason }
  try {
    const key = await api<VapidPublicKey>('/api/push/vapid-public-key')
    if (!key.enabled || !key.public_key) {
      return { kind: 'unavailable', reason: 'push is not set up on this daemon yet — the queue still works without it' }
    }
    const permission = await Notification.requestPermission()
    if (permission !== 'granted') {
      return { kind: 'denied', reason: 'notifications were not allowed — you can allow them in the browser site settings' }
    }
    const registration = await registerServiceWorker()
    if (!registration) return { kind: 'error', reason: 'could not register the service worker' }
    const subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(key.public_key) as BufferSource,
    })
    await api('/api/push/subscriptions', { subscription: subscription.toJSON() })
    return { kind: 'subscribed' }
  } catch (error) {
    return { kind: 'error', reason: error instanceof Error ? error.message : 'could not subscribe' }
  }
}

export async function unsubscribeFromPush(): Promise<PushState> {
  const subscription = await currentSubscription()
  if (!subscription) return { kind: 'idle' }
  try {
    await api('/api/push/subscriptions', { endpoint: subscription.endpoint }, { retry: false }).catch(() => undefined)
    await subscription.unsubscribe()
    return { kind: 'idle' }
  } catch (error) {
    return { kind: 'error', reason: error instanceof Error ? error.message : 'could not unsubscribe' }
  }
}

/** Whether this browser already holds a subscription (checked without prompting). */
export async function isSubscribed(): Promise<boolean> {
  try {
    return Boolean(await currentSubscription())
  } catch {
    return false
  }
}

export { BASE }
