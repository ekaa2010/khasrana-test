const assert=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');const K=require('../src/khx.js');
let pass=0; function test(name,fn){fn();console.log('PASS',name);pass++}
const live={...K.makeDemo(),demo:false,route:'store',balance:245,balanceKnown:true,player:{name:'راشد',avatar:'avatars/avatar-turban'},participants:[],bracket:null,tourneys:[{id:'p1',name:'كأس الأمير',asset:'royal/cup-prince',fee:200,joined:0,size:8}],tournamentId:'p1',ledger:[{name:'مكافأة التعليم',delta:50,date:'2026-12-07'}],missions:[{name:'العب 3 مباريات أونلاين',done:1,total:3,reward:30},{name:'اكسب مباراتين أونلاين',done:0,total:2,reward:45},{name:'العب 20 ماتش أونلاين في الأسبوع',done:2,total:20,reward:150,period:'weekly'}],game:{}};
const assets=new Set();const asset=id=>{assets.add(id);return '../assets/'+id+'.webp'};
const render=(r,state=live)=>K.render(r,{...state,route:r},asset);
test('all original 40 routes render with live-shaped state',()=>{assert.equal(Object.keys(K.routes).length,40);for(const r of Object.keys(K.routes)){const html=render(r);assert.ok(html.includes('data-route="'+r+'"'));assert.ok(!html.includes('undefined.webp'));}});
test('wallet: server number, exact cleaned art, no mock 195',()=>{const h=render('wallet');assert.match(h,/approved-v146\/wallet-balance\.webp/);assert.match(h,/>245<\/b>/);assert.ok(!h.includes('>195<'));assert.match(h,/مكافأة التعليم/);});
test('store: same original four graphic cards and actual product price',()=>{const h=render('store');for(const e of ['dragon','bomb','punch','wave'])assert.match(h,new RegExp('skin-'+e));assert.match(h,/aria-label="25 كوينز">25/);});
test('missions: only actual rows / actual progress and reward',()=>{const h=render('missions');assert.match(h,/1 \/ 3/);assert.match(h,/30 كوينز/);assert.match(h,/150 كوينز/);assert.equal((h.match(/class="mission-row owner-mission/g)||[]).length,3);const empty=render('missions',{...live,missions:[]});assert.equal((empty.match(/class="mission-row owner-mission/g)||[]).length,0);});
test('bracket: no mock participants, eight slots, true cup',()=>{let h=render('tournament-overview');assert.equal((h.match(/class="tourney-slot /g)||[]).length,8);assert.ok(!h.includes('محمود'));assert.match(h,/المقاعد قبل القرعة/);assert.match(h,/royal\/cup-prince\.webp/);h=render('tournament-overview',{...live,participants:[{name:'لاعب حقيقي & صديق',avatar:'avatars/avatar-fez'}]});assert.match(h,/لاعب حقيقي &amp; صديق/);});
test('root back closes extension; internal back retains prior screen',()=>{let events=[];const host={innerHTML:'',addEventListener(){},removeEventListener(){}};let v=K.mount(host,{state:{...live,route:'wallet'},onAction:a=>events.push(a.action)});v.dispatch('back');assert.deepEqual(events,['exit']);v.destroy();events=[];v=K.mount(host,{state:{...live,route:'store'},onAction:a=>events.push(a.action)});v.navigate('effect-detail');v.dispatch('back');assert.equal(v.getState().route,'store');assert.deepEqual(events,[]);v.dispatch('back');assert.deepEqual(events,['exit']);v.destroy();});
test('root home from any extension uses native exit',()=>{let event;const host={innerHTML:'',addEventListener(){},removeEventListener(){}};let v=K.mount(host,{state:{...live,route:'tournament-overview'},onAction:a=>event=a});v.navigate('home-additions');assert.equal(event.action,'exit');assert.equal(v.getState().route,'tournament-overview');v.destroy();});
test('new reference assets all present and are WebP',()=>{const root=path.join(__dirname,'../assets/approved-v146');for(const file of fs.readdirSync(root)){let b=fs.readFileSync(path.join(root,file));assert.equal(b.toString('ascii',0,4),'RIFF');assert.equal(b.toString('ascii',8,12),'WEBP');}for(const a of assets)if(a.startsWith('approved-v146/'))assert.ok(fs.existsSync(path.join(__dirname,'../assets',a+'.webp')),a);let css=fs.readFileSync(path.join(__dirname,'../src/khx.css'),'utf8');for(const m of css.matchAll(/\.\.\/assets\/approved-v146\/([\w-]+\.webp)/g))assert.ok(fs.existsSync(path.join(root,m[1])),m[1]);});
test('CPU result no unverified rewards are inserted',()=>{let h=render('match-win',{...live,game:{playerLoss:28,opponentLoss:52}});assert.ok(!h.includes('class="result-rewards"'));assert.match(h,/>28<\/b>/);assert.match(h,/>52<\/b>/);});
test('all live self-portraits share the native profile, never the old sample avatar',()=>{
 const state={...live,player:{name:'راشد',avatar:'native:moalem',native:true},avatarCatalog:[{id:'moalem',name:'المعلم',avatar:'native:moalem',nativeId:'moalem'}],royalAvatarCatalog:[{id:'prince',name:'الأمير',avatar:'avatars/avatar-prince'}]};
 for(const r of ['themes','avatars','memberships','profile','tournament-overview']){let h=render(r,state);assert.match(h,/actual-profile-avatar/);assert.doesNotMatch(h,/avatars\/avatar-turban\.webp/);}
 const h=render('avatars',state);assert.match(h,/data-native-avatar="moalem"/);assert.match(h,/data-value="moalem" disabled>مفعّل/);assert.match(h,/معاينة فقط/);assert.doesNotMatch(h,/data-value="prince"/);
 const photo=render('avatars',{...state,player:{name:'راشد',avatar:'native:photo',native:true}});assert.match(photo,/صورة حسابك الحالية/);assert.match(photo,/data-value="moalem" disabled/);
 assert.match(render('store',state),/data-action="native" data-value="profile"/);
});
test('match start and rounds have no live prince artwork, final match retains both approved images',()=>{
 for(const r of ['match-opening','round-result'])assert.doesNotMatch(render(r),/result-card|result-illustration/);
 for(const r of ['match-win','match-defeat'])assert.match(render(r),new RegExp('locked/'+r+'\.webp'));
 const adapter=fs.readFileSync(path.join(__dirname,'../../khx-adapter.js'),'utf8');
 assert.doesNotMatch(adapter,/window\.startMatch\s*=|window\.showModal\s*=/);
 assert.match(adapter,/route === 'match-opening' \|\| route === 'round-result'/);
 assert.match(adapter,/window\.showMatchEnd = function/);
});
test('wallet button is a sibling of the profile and reads exact balance; profile has three reserved regions',()=>{
 const adapter=fs.readFileSync(path.join(__dirname,'../../khx-adapter.js'),'utf8'),css=fs.readFileSync(path.join(__dirname,'../src/khx.css'),'utf8');
 assert.match(adapter,/prof\.after\(chip\)/);assert.doesNotMatch(adapter,/prof\.appendChild\(chip\)/);assert.doesNotMatch(adapter,/localStorage\.getItem\('khx_avatar'\)/);assert.match(adapter,/Number\(raw\.coins \|\| 0\)\.toLocaleString\('en'\)/);
 assert.match(css,/left:36%!important;right:auto!important;top:16%!important;width:21\.8%;height:68%/);
 for(const [w,h] of [[320,512],[360,560],[390,705],[412,760],[480,870]]){
   const ph=h*.065, left=w*.333, width=w*.651, x=w*.36, cw=w*.218;
   assert.ok(x>=left && x+cw<=left+width);
   assert.ok(.16*ph+.68*ph<ph);
   assert.ok(x+cw<left+width*.382);
 }
});
test('tournament tree uses actual identity, stable stage tabs and split groups',()=>{
 const me={name:'راشد',native:true,avatar:'native:moalem'};
 const other={name:'لاعب حقيقي',initialOnly:true};
 const st={...live,player:me,participants:[me,other],drawn:false,tournamentRounds:[]};
 for(const route of ['tournament-overview','tournament-list','tournament-bracket','tournament-create']) {
  const h=render(route,st);assert.match(h,/class="tourney-head"/);assert.match(h,/class="tourney-wallet"/);assert.match(h,/>245<\/b>/);assert.match(h,/actual-profile-avatar/);
  assert.doesNotMatch(h,/owner-tools|locked\/bracket-cup|approved-v146\/tournament-bracket/);
 }
 const h=render('tournament-bracket',st);assert.match(h,/لاعب حقيقي/);assert.match(h,/participant-initial/);assert.match(h,/شجرة البطولة/);assert.ok(!h.includes('locked/tournament-bracket.webp'));
 const drawn=render('tournament-bracket',{...st,drawn:true,bracketRound:2,tournamentRounds:[[],[],[{a:me,b:other}]]});
 assert.equal((drawn.match(/class="tourney-slot /g)||[]).length,2);assert.match(drawn,/aria-selected="true" data-action="bracket-round" data-value="2"/);assert.match(drawn,/راشد/);assert.match(drawn,/لاعب حقيقي/);
 const big=render('tournament-bracket',{...st,participants:Array.from({length:16},(_,i)=>({name:'لاعب '+(i+1),initialOnly:true})),tourneys:[{...st.tourneys[0],size:16}],bracketGroup:1});
 assert.equal((big.match(/class="tourney-slot /g)||[]).length,8);assert.match(big,/مجموعة 2 \/ 2/);assert.match(big,/لاعب 16/);assert.doesNotMatch(big,/>لاعب 1<\//);
});
console.log(`${pass}/13 PASS`);
