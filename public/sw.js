/*
 * The shop's service worker. It does one thing: show order notifications.
 *
 * Deliberately no fetch handler and no caching. The site is server-rendered
 * with live stock, and a worker that served pages from a cache would show a
 * customer yesterday's availability. Notifications only need `push` and
 * `notificationclick`.
 *
 * Served from the site root so its scope covers /order, which is where a
 * notification leads.
 */

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : '' };
  }
  const title = typeof data.title === 'string' && data.title ? data.title : 'As-Subkī Books';
  event.waitUntil(
    self.registration.showNotification(title, {
      body: typeof data.body === 'string' ? data.body : '',
      icon: '/icon-192.png',
      tag: typeof data.tag === 'string' ? data.tag : undefined,
      renotify: typeof data.tag === 'string',
      data: { url: typeof data.url === 'string' ? data.url : '/order' },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  let target;
  try {
    target = new URL(event.notification.data && event.notification.data.url ? event.notification.data.url : '/order', self.location.origin);
  } catch {
    target = new URL('/order', self.location.origin);
  }
  // Only ever this site. A link written for another of its hostnames (www,
  // the .com) keeps its path and query - the reference and token - and opens
  // here instead.
  if (target.origin !== self.location.origin) {
    target = new URL(target.pathname + target.search + target.hash, self.location.origin);
  }

  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of windows) {
        if (client.url === target.href && 'focus' in client) return client.focus();
      }
      // An open tab on the same order with another anchor: bring it to the
      // front on the new page rather than opening a second copy.
      for (const client of windows) {
        const at = new URL(client.url);
        if (at.pathname === target.pathname && at.search === target.search && 'navigate' in client) {
          // navigate() refuses a window this worker does not control; fall
          // through to opening a new one rather than opening nothing.
          try {
            await client.navigate(target.href);
            return client.focus();
          } catch {
            break;
          }
        }
      }
      return self.clients.openWindow(target.href);
    })(),
  );
});
