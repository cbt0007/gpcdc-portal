// Minimal service worker: makes the portal installable. It deliberately caches nothing,
// so staff always get live data and the latest version. Push notifications are added here later.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});
