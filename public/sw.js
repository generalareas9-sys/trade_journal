
self.addEventListener('install', () => {
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim())
})

function isSafeInAppDestination(value) {
  if (typeof value !== 'string'
    || value.length > 500
    || !value.startsWith('/')
    || value.startsWith('//')
    || value.includes('\\')
    || /[\u0000-\u001f\u007f]/.test(value)) {
    return false
  }

  try {
    const target = new URL(value, self.location.origin)
    return target.origin === self.location.origin
  } catch {
    return false
  }
}

function getSafeDestination(value) {
  return isSafeInAppDestination(value) ? value : '/welcome'
}

self.addEventListener('push', (event) => {
  let payload = {}

  try {
    payload = event.data ? event.data.json() : {}
  } catch {
    payload = {
      title: 'TradeJournal',
      body: event.data ? event.data.text() : 'You have a new notification.',
    }
  }

  const title = payload.title || 'TradeJournal'
  const options = {
    body: payload.body || 'You have a new update.',
    icon: '/icon-v4-192.png',
    badge: '/icon-v4-192.png',
    ...(typeof payload.id === 'string' ? { tag: `announcement-${payload.id}` } : {}),
    data: {
      url: getSafeDestination(payload.url),
    },
  }

  event.waitUntil(
    self.registration.showNotification(title, options)
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()

  const safeUrl = getSafeDestination(event.notification.data?.url)
  const target = new URL(safeUrl, self.location.origin).href

  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true })
      .then((windowClients) => {
        for (const client of windowClients) {
          if ((client.url === self.location.origin || client.url.startsWith(self.location.origin + '/')) && 'focus' in client) {
            return client.focus().then(() => client.navigate(target))
          }
        }

        return clients.openWindow(target)
      })
  )
})
