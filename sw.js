/* Staging service worker — scope-safe on GitHub Pages project URLs. */
var CACHE = 'khasrana-test-v147';
var scope = self.registration.scope;
var shell = ['','index.html','manifest.webmanifest','icon-192.png','icon-512.png','maskable-512.png','assets/basra/basra-overlay.js','khx/src/khx.css','khx/src/khx.js','khx/catalog.js','khx-adapter.js'].map(function(p){return new URL(p,scope).href;});
self.addEventListener('install',function(e){e.waitUntil(caches.open(CACHE).then(function(c){return c.addAll(shell);}).then(function(){return self.skipWaiting();}));});
self.addEventListener('activate',function(e){e.waitUntil(caches.keys().then(function(keys){return Promise.all(keys.filter(function(k){return k.indexOf('khasrana-test-')===0&&k!==CACHE;}).map(function(k){return caches.delete(k);}));}).then(function(){return self.clients.claim();}));});
self.addEventListener('fetch',function(e){
  var req=e.request,u=new URL(req.url);if(req.method!=='GET'||!u.href.startsWith(scope))return;
  if(/\/(version\.json|[^/]+\.apk)$/.test(u.pathname))return;
  if(req.mode==='navigate'){
    e.respondWith(fetch(req).then(function(res){if(res.ok){var copy=res.clone();e.waitUntil(caches.open(CACHE).then(function(c){return c.put(new URL('index.html',scope).href,copy);}));}return res;}).catch(function(){return caches.match(new URL('index.html',scope).href);}));return;
  }
  // Use query-versioned network assets while online; precached shell only as offline fallback.
  if(shell.indexOf(u.origin+u.pathname)!==-1){e.respondWith(fetch(req).catch(function(){return caches.match(u.origin+u.pathname);}));}
});
