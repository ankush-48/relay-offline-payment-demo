// Retire the original worker. The Next.js shell has a dedicated asset-only cache.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    await caches.delete("relay-shell-v2");
    await self.clients.claim();
    await self.registration.unregister();
  })());
});
