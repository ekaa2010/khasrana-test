"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const source = process.argv[2] || require("node:path").join(__dirname, "../sw.js");
const origin = "https://khasrana.test";
const scope = origin + "/khasrana-test/";
const handlers = {}, stores = new Map();
const keyOf = req => new URL(typeof req === "string" ? req : req.url, scope).pathname;
let remote = {body:"game",status:200,type:"text/html"};
let offline = false;
function bucket(name) {
  if (!stores.has(name)) stores.set(name,new Map());
  const entries = stores.get(name);
  return {
    match:async req => entries.get(keyOf(req))?.clone(),
    put:async(req,res)=>{const copy=res.clone();await res.text();entries.set(keyOf(req),copy);},
    addAll:async paths=>{for(const path of paths) entries.set(keyOf(path),new Response("game",{headers:{"Content-Type":"text/html"}}));},
  };
}
const caches={
  open:async name=>bucket(name),
  keys:async()=>[...stores.keys()],
  delete:async name=>stores.delete(name),
  match:async req=>{for(const n of stores.keys()){const hit=await bucket(n).match(req);if(hit)return hit;}}
};
vm.runInNewContext(fs.readFileSync(source,"utf8"),{
  URL,Request,Response,caches,self:{location:{origin},registration:{scope},addEventListener:(name,fn)=>handlers[name]=fn,skipWaiting(){},clients:{claim(){}}},
  fetch:async()=>{if(offline)throw Error("offline");return new Response(remote.body,{status:remote.status,headers:{"Content-Type":remote.type}});},
});
async function fire(name) {
 let task;handlers[name]({waitUntil:p=>task=p});await task;
}
async function request(path,mode="navigate",method="GET"){
 let task;handlers.fetch({request:{url:new URL(path,scope).href,method,mode},respondWith:p=>task=p,waitUntil(){}});
 return task ? (await task).text():null;
}
(async()=>{
 await fire("install");await fire("activate");
 assert.equal(await request(""),"game");
 assert.equal(await request("privacy.html"),null,"privacy must never replace the cached game shell");
 assert.equal(await request("khasrana-v140.apk"),null,"versioned APK downloads bypass the worker");
 assert.equal(await request("version.json","cors"),null);
 assert.equal(await request("","navigate","POST"),null);
 assert.equal(await request("https://external.test/","navigate"),null);
 assert.equal(await request("missing"),null,"unrelated navigation is not the game shell");
 remote={body:"new game",status:200,type:"text/html"};assert.equal(await request("index.html"),"new game");
 remote={body:"gateway error",status:503,type:"text/html"};assert.equal(await request(""),"new game","server error should fall back to good shell");
 remote={body:"not an HTML page",status:200,type:"application/json"};assert.equal(await request(""),"not an HTML page");
 offline=true;assert.equal(await request(""),"new game","non-HTML response must not poison cache");
 assert.equal(await request("index.html"),"new game");
 await caches.open("unrelated-cache");await caches.open("khasrana-test-v146");await caches.open("khasrana-v140");await fire("activate");
 assert.ok(stores.has("unrelated-cache"),"do not remove unrelated service-worker caches");
 assert.ok(!stores.has("khasrana-test-v146"));assert.ok(stores.has("khasrana-v140"));
 console.log("PASS staging service-worker checks: update, privacy, APK, failed requests, offline shell, safe cleanup.");
})().catch(e=>{console.error(e);process.exitCode=1});
