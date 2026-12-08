'use strict';
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const html=fs.readFileSync(require('node:path').join(__dirname,'../index.html'),'utf8');
let src=html.match(/<script id="kh133deal">([\s\S]*?)<\/script>/)[1];
// Test the real scheduler/deduplication independently of DOM clone rendering.
const at=src.indexOf('  function runDeal(mode,withFloor,current){'),end=src.indexOf('  window.khDealLocal=',at);
assert.ok(at>0&&end>at);
src=src.slice(0,at)+'  function runDeal(mode,withFloor,current){ clearPending(); if(current()) calls.push({mode,withFloor,at:Date.now()});dealUntil=0; }\n'+src.slice(end);
let now=0,seq=0,timers=new Map(),classes=new Set(),calls=[],busy=0;
function setTimeoutMock(fn,ms){timers.set(++seq,{fn,at:now+ms});return seq}
function advance(ms){const end=now+ms;while(true){let e=[...timers].filter(([,t])=>t.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];if(!e)break;timers.delete(e[0]);now=e[1].at;e[1].fn()}now=end}
let stage={classList:{add:x=>classes.add(x),remove:x=>classes.delete(x)}},menu={classList:{contains:()=>false}};
let ctx={window:{matchMedia:()=>({matches:false}),khThrow:{busyUntil:()=>busy}},document:{getElementById:id=>id==='stage'?stage:menu,body:{classList:{contains:()=>false}}},Date:{now:()=>now},setTimeout:setTimeoutMock,clearTimeout:id=>timers.delete(id),calls,gameMode:'cpu',gameStarted:true,S:{dealSeq:1,lastPlayedId:-1},O:null,roomCode:'room',khThrow:{busyUntil:()=>busy}};
vm.createContext(ctx);vm.runInContext(src,ctx);
ctx.window.khDealLocal();ctx.window.khDealLocal();advance(1);assert.deepEqual(calls.map(c=>[c.mode,c.withFloor]),[['local',true]]);
// Human/bot last-card throw: do not distribute during a 600ms animation.
ctx.S.dealSeq=2;ctx.S.lastPlayedId=12;busy=601;ctx.window.khDealLocal();ctx.window.khDealLocal();advance(500);
assert.equal(calls.length,1);assert.equal(ctx.window.khDealBlocked(),true);assert.ok(classes.has('kh-deal-pending'));
advance(200);assert.equal(calls.length,2);assert.equal(calls[1].withFloor,false);assert.ok(calls[1].at>600);assert.equal(ctx.window.khDealBlocked(),false);
ctx.window.khDealLocal();advance(500);assert.equal(calls.length,2);
// Replacing the match with the same round/deal number starts exactly once.
ctx.S={dealSeq:1,lastPlayedId:-1};ctx.window.khDealLocal();advance(1);assert.equal(calls.length,3);
ctx.gameMode='online';let m={matchKey:'match1',round:1,deckCount:40,phase:'playing',players:[{handCount:4},{handCount:4}],yourHand:[1,2,3,4]};ctx.O=m;ctx.window.khDealOnline(m);ctx.window.khDealOnline(m);advance(1);assert.equal(calls.length,4);
m={...m,deckCount:32,lastEvent:{player:0,card:{id:9}}};ctx.O=m;busy=now+500;ctx.window.khDealOnline(m);ctx.window.khDealOnline(m);advance(300);assert.equal(calls.length,4);advance(300);assert.equal(calls.length,5);assert.equal(calls[4].withFloor,false);
// A duplicate snapshot or normal play cannot trigger a deal.
ctx.window.khDealOnline(m);advance(100);assert.equal(calls.length,5);
m={...m,lastEvent:{player:1,card:{id:13}},players:[{handCount:4},{handCount:3}]};ctx.O=m;ctx.window.khDealOnline(m);advance(100);assert.equal(calls.length,5);
// Rejoin mid-match: no false initial shuffle.
ctx.O={...m,matchKey:'other',players:[{handCount:4},{handCount:4}]};ctx.window.khDealOnline(ctx.O);advance(100);assert.equal(calls.length,5);
// Actual runDeal riffles only when withFloor.
let anim=html.slice(html.indexOf('    var t = 60;',html.indexOf('id="kh133deal"')),html.indexOf('    var dealStart',html.indexOf('id="kh133deal"')));
assert.match(anim,/if \(withFloor\)/);assert.doesNotMatch(anim,/else\s*\{/);
console.log('PASS explicit local deals, repeated renders, throw-before-redeal, no mid-round shuffle, online duplicate/reconnect, new match.');
