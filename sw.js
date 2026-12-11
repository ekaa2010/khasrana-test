/* Production service worker — scope-safe on GitHub Pages project URLs. */
var CACHE = 'khasrana-staging-v157-r1';
var scope = self.registration.scope;
var root = new URL('',scope).href;
var index = new URL('index.html',scope).href;
var shell = ['','index.html','manifest.webmanifest','icon-192.png','icon-512.png','maskable-512.png','assets/basra/basra-overlay.js','khx/src/khx.css','khx/src/khx.js','khx/catalog.js','khx-adapter.js'].map(function(p){return new URL(p,scope).href;});
self.addEventListener('install',function(e){e.waitUntil(caches.open(CACHE).then(function(c){return c.addAll(shell.map(function(url){return new Request(url,{cache:"reload"});}));}).then(function(){return self.skipWaiting();}));});
self.addEventListener('activate',function(e){e.waitUntil(caches.keys().then(function(keys){return Promise.all(keys.filter(function(k){return k.indexOf('khasrana-staging-v')===0&&k!==CACHE;}).map(function(k){return caches.delete(k);}));}).then(function(){return self.clients.claim();}));});
function cached(key){return caches.open(CACHE).then(function(c){return c.match(key);});}
function save(key,copy){return caches.open(CACHE).then(function(c){return c.put(key,copy);}).catch(function(){});}
function fallback(res){return cached(index).then(function(m){return m||cached(root);}).then(function(m){return m||res||Response.error();});}
self.addEventListener('fetch',function(e){
  var req=e.request,u=new URL(req.url);if(req.method!=='GET'||!u.href.startsWith(scope))return;
  if(/\/(version\.json|[^/]+\.apk)$/i.test(u.pathname))return;
  var key=u.origin+u.pathname;
  if(req.mode==='navigate'){
    // Privacy and other URLs must never replace the offline game.
    if(key!==root&&key!==index)return;
    e.respondWith(fetch(req,{cache:"reload"}).then(function(res){
      if(res.status>=500)return fallback(res);
      if(!res.ok||!/^text\/html(?:\s*;|$)/i.test(res.headers.get('content-type')||''))return res;
      var indexCopy=res.clone(),rootCopy=res.clone();
      return Promise.all([save(index,indexCopy),save(root,rootCopy)]).then(function(){return res;});
    }).catch(function(){return fallback();}));return;
  }
  // Preserve production's network-first behavior for query-versioned assets.
  if(shell.indexOf(key)!==-1){e.respondWith(fetch(req,{cache:"reload"}).then(function(res){
    if(res.status>=500)return cached(key).then(function(m){return m||res;});
    if(!res.ok)return res;
    return save(key,res.clone()).then(function(){return res;});
  }).catch(function(){return cached(key).then(function(m){return m||Response.error();});}));}
});
