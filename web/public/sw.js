// The portal's service worker. It makes the portal installable and shows push notifications.
// It deliberately caches nothing, so staff always get live data and the latest version.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});

// A notification arrives: show it. The text is short on purpose, since a lock screen shows it to anyone holding the phone.
self.addEventListener('push', (e) => {
  let n = {};
  try { n = e.data ? e.data.json() : {}; } catch { n = {}; }
  const link = typeof n.link === 'string' && n.link.startsWith('/') ? n.link : '/';
  e.waitUntil(self.registration.showNotification(n.title || 'Greater Peace CDC portal', {
    body: n.body || '', icon: '/icons/icon-192.png', badge: '/icons/icon-192.png', data: { link },
  }));
});

// The person taps it: bring the portal forward on the right page, or open it.
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const link = (e.notification.data && e.notification.data.link) || '/';
  e.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of open) { if ('focus' in c) { await c.focus(); if ('navigate' in c) await c.navigate(link).catch(() => {}); return; } }
    await self.clients.openWindow(link);
  })());
});
