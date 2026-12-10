// Offline shell for the installable app. Pages are network-first (fresh when online),
// static assets are served from cache and refreshed in the background, and songs
// and videos always stream from the network (they use range requests and are large).
const CACHE = "ecu-links-v12";
const SHELL = [
  "./",
  "index.html",
  "mecu-interactive/",
  "assets/css/site.css",
  "assets/css/studio.css",
  "assets/css/media.css",
  "assets/css/instagram.css",
  "assets/js/i18n.js",
  "assets/js/player.js",
  "assets/js/motion.js",
  "assets/js/features.js",
  "assets/js/nav.js",
  "assets/js/media.js",
  "assets/js/instagram.js",
  "assets/js/studio.js",
  "assets/fonts/sora-0.woff2",
  "assets/fonts/sora-1.woff2",
  "images/favicon.svg",
  "images/profile-320.webp",
  "images/profile-640.webp",
  "images/qr.svg",
  "images/mecu/mark.webp",
  "images/mecu/wordmark.webp",
  "images/covers/amor-por-aqui-amor-por-alla.jpg",
  "images/covers/my-life.jpg",
  "images/covers/millones-mas.jpg",
  "images/covers/entre-la-multitud-600.jpg",
];

self.addEventListener("install", (event) => {
  // "reload" skips the browser's HTTP cache (GitHub Pages keeps files for 10 minutes), so a new
  // version never stores the previous release's CSS and JS.
  event.waitUntil(caches.open(CACHE)
    .then((cache) => cache.addAll(SHELL.map((url) => new Request(url, { cache: "reload" }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== location.origin || url.pathname.includes("/audio/") || url.pathname.includes("/media/")) return;

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(request, copy));
          return response;
        })
        .catch(() => caches.match(request).then((hit) => hit || caches.match("index.html")))
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((hit) => {
      // "no-cache" revalidates with the server (a cheap 304 when nothing changed).
      const network = fetch(request, { cache: "no-cache" }).then((response) => {
        if (response.ok) caches.open(CACHE).then((cache) => cache.put(request, response.clone()));
        return response;
      }).catch(() => hit);
      return hit || network;
    })
  );
});
