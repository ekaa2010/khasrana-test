'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const code=fs.readFileSync(path.join(__dirname,'../khx-adapter.js'),'utf8');
const catalog={window:{}};vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../khx/catalog.js'),'utf8'),catalog);
class El{
 constructor(tag){this.tagName=tag;this.children=[];this.dataset={};this.attrs={};this.q={};this.hidden=false;}
 append(...items){for(const x of items){this.children.push(x);x.parent=this;}}
 appendChild(x){this.append(x);return x;}
 replaceChildren(){this.children=[]}
 setAttribute(k,v){this.attrs[k]=v;}
 querySelector(k){return this.q[k]||(this.q[k]=new El('mock'));}
 addEventListener(){}
 focus(){}
 remove(){if(this.parent)this.parent.children=this.parent.children.filter(x=>x!==this);}
}
const grid=new El('grid'),box=new El('box'),body=new El('body'),note=new El('p'),sent=[],requests=[];
const win={gameMode:'cpu',S:{players:[{}, {seat:'top'}]},plTarget:{fxCpuIdx:1,fxOnTable:true,fxPos:'top'},fxLastSentAt:0,FX_COOLDOWN:0,ensureAudio(){},plClose(){},fxPlayScene(...a){sent.push(a)},ws:{readyState:1},wsSend(x){sent.push(x)},onlinePhase:'playing',mySeat:0};
const ctx={window:win,document:{createElement:t=>new El(t),body},CAT:catalog.window.KHM_CATALOG,ASSET_BASE:'',lastSnapOk:true,raw:{coins:100,fxCatalogVersion:2,inventory:{dragon:2}},activeSessionKey:'user',sessionKey:()=> 'user',session:()=>({uid:'user'}),reconcileAuth(){},normalize:s=>s,paintChip(){},view:null,setSt(){},quoteFor:(sku,qty)=>({total:catalog.window.KHM_CATALOG.fx.find(f=>f.sku===sku).price*qty}),FX_CATALOG_VERSION:2,fxCatalogReady:()=>ctx.raw.fxCatalogVersion===2,stock:sku=>ctx.raw.inventory[sku]||0,wireFxName:sku=>sku==='chicken'?'chickenfly':sku,effect:sku=>catalog.window.KHM_CATALOG.fx.find(f=>f.sku===sku),eventId:()=> 'new-event-'+requests.length,toast(){},errText:e=>e,$:k=>({'#plFxGrid':grid,'#plFxBox':box,'#plFxNote':note,'#khFxInventoryLink':null}[k]||null),fxPending:null,clearTimeout(){},setTimeout(){},econ:(op,args)=>{requests.push({op,args});let inventory={...ctx.raw.inventory};if(op==='buy'){inventory[args.sku]=(inventory[args.sku]||0)+args.qty;return Promise.resolve({ok:true,snapshot:{coins:95,fxCatalogVersion:2,inventory}})}if(op==='consume_local_fx'){inventory[args.sku]--;return Promise.resolve({ok:true,snapshot:{coins:ctx.raw.coins,fxCatalogVersion:2,inventory}})}return Promise.resolve({ok:true,snapshot:ctx.raw});}};
vm.createContext(ctx);
vm.runInContext(code.slice(code.indexOf('  var profileFxLoading='),code.indexOf('  var nativePlOpen='))+'\n'+code.slice(code.indexOf('  function sendPaidFx('),code.indexOf("  if(typeof nativeMessage==='function')")),ctx);
const card=sku=>grid.children.find(c=>c.dataset.sku===sku);
(async()=>{
 ctx.renderPaidPicker();assert.equal(grid.children.length,18);
 for(const f of ctx.CAT.fx){let [send,buy]=card(f.sku).children;assert.ok(send.children.some(x=>x.className==='kh-fx-price'&&x.textContent.includes(f.price+' كوينز')));assert.ok(send.children.some(x=>x.className==='kh-fx-quantity'&&x.textContent.startsWith('عندك: ')));assert.equal(send.disabled,f.sku!=='dragon');assert.equal(buy.disabled,false);}
 ctx.sendPaidFx('laugh',win.plTarget);assert.equal(requests.length,0,'zero stock cannot send');
 // purchase remains in profile; no spending until explicit confirm
 card('laugh').children[1].onclick();assert.equal(requests.length,0);let dialog=body.children[0];assert.equal(dialog.id,'khFxPurchase');dialog.querySelector('.kh-fx-buy-confirm').onclick();await Promise.resolve();assert.equal(requests.length,1);assert.equal(ctx.raw.inventory.laugh,1);assert.equal(card('laugh').children[0].disabled,false);assert.equal(body.children.length,0);
 // CPU send now consumes purchased stock using authoritative server before playing
 card('laugh').children[0].onclick();await Promise.resolve();assert.equal(requests[1].op,'consume_local_fx');assert.equal(ctx.raw.inventory.laugh,0);assert.equal(card('laugh').children[0].disabled,true);assert.deepEqual(sent[0],['me','top','laugh']);
 // v153: classic is a separate item. Purchasing and spending it cannot affect cinematic stock.
 ctx.sendPaidFx('classic_dragon',win.plTarget);assert.equal(requests.length,2);
 card('classic_dragon').children[1].onclick();body.children[0].querySelector('.kh-fx-buy-confirm').onclick();await Promise.resolve();assert.equal(requests[2].args.sku,'classic_dragon');assert.equal(ctx.raw.inventory.classic_dragon,1);assert.equal(ctx.raw.inventory.dragon,2);
 win.fxLastSentAt=0;card('classic_dragon').children[0].onclick();await Promise.resolve();assert.equal(requests[3].op,'consume_local_fx');assert.equal(requests[3].args.sku,'classic_dragon');assert.equal(ctx.raw.inventory.classic_dragon,0);assert.equal(ctx.raw.inventory.dragon,2);assert.deepEqual(sent[1],['me','top','classic_dragon']);
 // online send preserves selected target, event id, and does not decrement locally
 win.gameMode='online';win.plTarget={fxAbs:3,fxPos:'right',fxOnTable:true};win.fxLastSentAt=0;ctx.renderPaidPicker();card('dragon').children[0].onclick();
 assert.equal(sent[2].t,'fx');assert.equal(sent[2].to,3);assert.equal(sent[2].fx,'dragon');assert.equal(typeof sent[2].event,'string');assert.equal(sent[2].fxCatalogVersion,2);assert.equal(ctx.raw.inventory.dragon,2);
 ctx.raw.fxCatalogVersion=undefined;ctx.renderPaidPicker();assert.ok(grid.children.every(c=>c.children[0].disabled&&c.children[1].disabled));
 assert.doesNotMatch(code,/mountQuickFx|khFxQuick|khQuickFx/);
 console.log('PASS 18 cards with price/count; no-stock locked; explicit purchase; same profile; CPU stock consumption; online selected target and authoritative echo');
})().catch(e=>{console.error(e);process.exitCode=1});
