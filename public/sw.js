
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
    data: {
      url: payload.url || '/welcome',
    },
  }

  event.waitUntil(
    self.registration.showNotification(title, options)
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()

  const target = new URL(
    event.notification.data?.url || '/welcome',
    self.location.origin
  )

  const safeUrl = target.origin === self.location.origin
    ? target.href
    : self.location.origin + '/welcome'

  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true })
      .then((windowClients) => {
        for (const client of windowClients) {
          if (client.url.startsWith(self.location.origin) && 'focus' in client) {
            return client.focus().then(() => client.navigate(safeUrl))
          }
        }

        return clients.openWindow(safeUrl)
      })
  )
})
