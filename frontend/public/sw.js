// FretFlow Service Worker — lightweight pass-through for native PWA installability
self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (event) => {
  // Strictly pass through all network requests (live API, audio stems, Next.js assets)
  event.respondWith(fetch(event.request));
});
