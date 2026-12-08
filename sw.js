/* Khasrana service worker — v111.
   Purpose: after one successful online load, the game shell is cached so
   an offline reload still opens the game and local (computer) play works
   for a visitor whose session is already saved on the device.

   Hard rules:
   - version.json is NEVER intercepted (the in-app update check must
     always hit the network; a cached copy could block updates forever).
   - The APK is NEVER intercepted or cached.
   - Cross-origin requests (Supabase account API, the game server /
     WebSocket, Metered TURN, Google Fonts) are NEVER intercepted —
     the handler simply does not call respondWith for them.
   - Non-GET requests are NEVER intercepted.
   - Navigations are network-first (a new release is never blocked by
     the cache while online) with the cached shell as the offline
     fallback. Pre-cached shell assets are cache-first.
   The cache name carries the app version; on activate every older
   cache is deleted, so an upgrade can never serve a stale shell. */
var CACHE = "khasrana-test-v145";
var SHELL = [
  "/",
  "/index.html",
  "/manifest.webmanifest",
  "/icon-192.png",
  "/icon-512.png",
  "/maskable-512.png",
  "/assets/basra/basra-overlay.js"
];

self.addEventListener("install", function (e) {
  e.waitUntil(
    caches.open(CACHE)
      .then(function (c) { return c.addAll(SHELL); })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener("activate", function (e) {
  e.waitUntil(
    caches.keys()
      .then(function (keys) {
        return Promise.all(keys.map(function (k) {
          if (k !== CACHE) return caches.delete(k);
        }));
      })
      .then(function () { return self.clients.claim(); })
  );
});

self.addEventListener("fetch", function (e) {
  var req = e.request;
  if (req.method !== "GET") return;                       // non-GET: untouched
  var url;
  try { url = new URL(req.url); } catch (err) { return; }
  if (url.origin !== self.location.origin) return;        // cross-origin: untouched
  if (url.pathname === "/version.json") return;            // update checks: network only
  if (url.pathname === "/khasrana.apk") return;            // the APK: never cached

  if (req.mode === "navigate") {
    // Network-first: online always gets the freshest page; the cached
    // shell only answers when the network is gone.
    e.respondWith(
      fetch(req).then(function (res) {
        var copy = res.clone();
        caches.open(CACHE).then(function (c) {
          c.put("/index.html", copy);
          c.put("/", copy.clone());
        });
        return res;
      }).catch(function () {
        return caches.match("/index.html", { ignoreSearch: true })
          .then(function (m) { return m || caches.match("/", { ignoreSearch: true }); });
      })
    );
    return;
  }

  if (SHELL.indexOf(url.pathname) !== -1) {
    // Pre-cached shell assets: cache-first (they only change with a
    // release, and a release bumps the cache name above).
    e.respondWith(
      caches.match(req, { ignoreSearch: true }).then(function (m) {
        return m || fetch(req).then(function (res) {
          var copy = res.clone();
          caches.open(CACHE).then(function (c) { c.put(url.pathname, copy); });
          return res;
        });
      })
    );
  }
  // Any other same-origin GET: not intercepted — straight to network.
});
