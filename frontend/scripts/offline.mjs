import { readdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";

const html = await readFile("out/index.html");
const staticFiles = (await readdir("out/_next/static", { recursive: true }))
  .map((name) => name.replaceAll("\\", "/"))
  .filter((name) => /\.(js|css|woff2)$/.test(name))
  .map((name) => "/_next/static/" + name);
const version = createHash("sha256").update(html).update(staticFiles.join()).digest("hex").slice(0, 16);

await writeFile("out/relay-sw.js", `
const cacheName = "relay-next-${version}";
const assets = new Set(${JSON.stringify(staticFiles)});
self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(cacheName).then((cache) => cache.addAll(["/", ...assets])));
  self.skipWaiting();
});
self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith("relay-") && key !== cacheName)
      .map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || event.request.method !== "GET") return;
  if (url.pathname === "/" && event.request.mode === "navigate") {
    event.respondWith(fetch(event.request).catch(async () => (await caches.open(cacheName)).match("/")));
  } else if (assets.has(url.pathname)) {
    event.respondWith((async () => (await (await caches.open(cacheName)).match(url.pathname))
      ?? fetch(event.request))());
  }
});
`);
