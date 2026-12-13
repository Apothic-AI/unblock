/* Unblock service worker — push display only (swarm-ziih8).
 *
 * No fetch handler and no caching: the panel must always come from the
 * daemon, and a stale cached shell after a deploy is a worse failure than
 * no offline support. This worker exists so the browser can receive Web
 * Push while the page is closed.
 *
 * Served by the daemon from the web root at /service-worker.js (the root
 * scope). A worker registered under a subpath cannot receive pushes for
 * pages outside that subpath, which is why the scope matters more than
 * the filename.
 */

self.addEventListener('push', (event) => {
  let payload = {}
  try {
    payload = event.data ? event.data.json() : {}
  } catch {
    payload = { body: event.data ? event.data.text() : '' }
  }
  const title = typeof payload.title === 'string' && payload.title ? payload.title : 'New ask waiting'
  const body = typeof payload.body === 'string' && payload.body ? payload.body : 'An ask is waiting in Unblock.'
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: '/favicon.svg',
      badge: '/favicon.svg',
      tag: typeof payload.ticket === 'string' ? payload.ticket : undefined,
      data: { url: typeof payload.url === 'string' ? payload.url : '/' },
    }),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const path = event.notification.data?.url || '/'
  const url = new URL(path, self.location.origin).href
  // Focus an existing Unblock window if there is one; otherwise open one.
  // The daemon's index is the queue — the ticket rides along for the page.
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) {
          client.focus()
          if ('navigate' in client) client.navigate(url).catch(() => {})
          return undefined
        }
      }
      return self.clients.openWindow(url)
    }),
  )
})
