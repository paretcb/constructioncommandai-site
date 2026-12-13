/* Lets the app open without signal. The page itself is fetched fresh whenever there is a connection, so an
   update reaches people the next time they open it; the saved copy is used when there is none (or it is very slow). */
const CACHE = "cca-app-f39b8fd597";
const FILES = ["./", "manifest.webmanifest", "icons/icon-180.png", "icons/icon-192.png", "icons/icon-512.png",
  "fonts/montserrat-latin-wght.woff2", "fonts/inter-latin-wght.woff2"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  /* only this app's old copies: other pages on the same address may keep their own */
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith("cca-app-") && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener("fetch", e => {
  const r = e.request;
  if (r.method !== "GET" || new URL(r.url).origin !== location.origin) return;
  if (r.mode === "navigate") {
    e.respondWith((async () => {
      const saved = await caches.match("./");
      const fresh = fetch(r).then(async x => { if (x.ok) (await caches.open(CACHE)).put("./", x.clone()); return x; });
      if (!saved) return fresh;
      fresh.catch(() => {});
      const slow = new Promise(ok => setTimeout(() => ok(saved), 3000));
      return Promise.race([fresh, slow]).catch(() => saved);
    })());
    return;
  }
  e.respondWith(caches.match(r).then(x => x || fetch(r)));
});
