'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {createCanvas,Image}=require('@napi-rs/canvas');
const source=fs.readFileSync(path.join(__dirname,'../khx-adapter.js'),'utf8');
const code=source.slice(source.indexOf('  var fxImages='),source.indexOf('  function closeEffectPreview()'));
const skuList=['dragon','wave','bomb','punch','freeze','chicken','tomato','hearts','laugh','shock'];
const root=path.join(__dirname,'../khx/assets');
class LocalImage extends Image {set src(v){super.src=fs.readFileSync(path.join(root,v));}get complete(){return true;}}
let pending=new Map(),id=0,errs=[],shots=[],sounds=[];
function makeContainer(width,height,left=0,top=0){return {isConnected:true,children:[],getBoundingClientRect:()=>({left,top,width,height}),appendChild(c){this.children.push(c);c.parent=this;c.isConnected=true;},animate(){return {cancel(){}}}};}
const globals={window:{devicePixelRatio:1,matchMedia:()=>({matches:false})},document:{createElement(){let c=createCanvas(1,1);c.setAttribute=()=>{};c.remove=function(){this.isConnected=false;this.parent.children=this.parent.children.filter(x=>x!==this);};return c;}},Image:LocalImage,ASSET_BASE:'',effect:s=>skuList.includes(s)?{art:'effects/'+s}:null,requestAnimationFrame(cb){pending.set(++id,cb);return id;},cancelAnimationFrame(i){pending.delete(i);},console:{warn(...a){errs.push(a)}},Math};
for(const n of ['sfxRoar','sfxFireHiss','sfxWhoosh','sfxSplash','sfxBoom','sfxPunchSnd','sfxFreezeSnd','sfxCrack','sfxPlop','sfxSplat','sfxSparkle'])globals.window[n]=()=>sounds.push(n);
vm.createContext(globals);vm.runInContext(code,globals);
for(const [w,h] of [[390,780],[320,220]])for(const sku of skuList){
 const host=makeContainer(w,h),start=makeContainer(50,50,w/2-25,h-60),end=makeContainer(50,50,w/2-25,10);
 assert.equal(globals.playEffectArt(host,sku,start,end,host),true);
 let drawn=false;
 for(let t=1;t<5000;t+=125){let a=[...pending];pending.clear();for(const [,cb] of a)cb(t);if(host.children.length){let c=host.children[0],data=c.getContext('2d').getImageData(0,0,c.width,c.height).data;for(let i=3;i<data.length;i+=4)if(data[i]>20){drawn=true;break;}}}
 assert.ok(drawn,'visible pixels: '+sku);assert.equal(host.children.length,0,'cleanup '+sku);assert.equal(pending.size,0);
}
assert.equal(errs.length,0,JSON.stringify(errs));assert.ok(sounds.length>10);
assert.ok(source.includes("playEffectArt($('#fxLayer'),sku,a,b,$('.table3d'))"));
assert.ok(source.includes("playEffectArt(fx,sku,host.querySelector('.kh-preview-me')"));
assert.ok(source.includes("window.plOpen=function()"));
assert.ok(source.includes("window.wsSend({t:'fx',fx:id,to:target.fxAbs,event:ev,fxCatalogVersion:FX_CATALOG_VERSION})"));
console.log('PASS 10 premium scenes × 2 viewport sizes, visible pixels, no render errors, cleanup, shared preview/live route, direct match shortcut');
