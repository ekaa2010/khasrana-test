/* KHASRANA v144 — adapter between the LOCKED KHVisual components (khx,
 * installed as-is) and the real staging economy/tournament stack.
 * The components render only; every money/competition effect goes through
 * the server ops below and the view is re-fed with the server snapshot.
 * Billing stays OFF: subscribe / buy-coins are disabled by the components
 * themselves while billingEnabled=false. */
(function () {
  'use strict';
  var WS_URL = (location.protocol === 'https:' || location.protocol === 'file:')
    ? 'wss://khasrana-server-staging.onrender.com' : 'ws://127.0.0.1:8905';
  var CAT = window.KHM_CATALOG;
  var raw = null;              // normalized economy snapshot
  var tnyList = [], tnyHistory = [], tnyHall = null, lbRows = [], tnyDetail = null;
  var view = null, sceneView = null, busy = false, lastLevel = null;
  var ui = {
    selectedEffect: 'dragon', quantity: 1, tournamentId: null,
    form: { name: '', size: 8, visibility: 'private', date: '', time: '' },
    shopTab: 'effects', tourTab: 'official', historyTab: 'current', rankTab: 'weekly', bracketRound: 0, bracketGroup: 0
  };
  // Absolute asset base: khx.css consumes var(--bg) URLs relative to the
  // STYLESHEET (khx/src/), so a relative assetBase 404s every backdrop.
  var ASSET_BASE = new URL('khx/assets/', document.baseURI).href;

  function $(s, r) { return (r || document).querySelector(s); }
  // The actual v145 app uses its own GoTrue session, not an sb-* SDK key.
  // A signed-out native session must never fall back to another cached account.
  function session() {
    try {
      if (typeof window.acctAuthToken === 'function') {
        var live = window.acctSession;
        var token = window.acctAuthToken();
        return live && live.uid && token ? { uid: live.uid, guest: !!live.guest, access_token: token } : null;
      }
      var s = JSON.parse(localStorage.getItem('khasrana_session') || 'null');
      return s && s.uid && s.access_token ? { uid: s.uid, guest: !!s.guest, access_token: s.access_token } : null;
    } catch (e) { return null; }
  }
  function myUid() { var s = session(); return s && s.uid || null; }
  function myName() {
    var p = window.acctProfile, el = $('#homeName');
    return el && el.textContent.trim() || p && (p.display_name || p.username) || (window.me && (me.username || me.name)) || 'لاعب';
  }
  function sessionKey() { var s = session(); return s ? s.uid + ':' + Number(s.guest) : ''; }
  function toast(msg) { var t = $('#khxToast'); if (!t) { t = document.createElement('div'); t.id = 'khxToast'; t.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%) translateY(20px);background:#2b1a10;color:#f3e2b3;border:1px solid #c9a227;border-radius:999px;padding:9px 18px;font-size:14px;z-index:99999;opacity:0;pointer-events:none;transition:.25s'; document.body.appendChild(t); } t.textContent = msg; t.style.opacity = '1'; t.style.transform = 'translateX(-50%)'; clearTimeout(t._h); t._h = setTimeout(function () { t.style.opacity = '0'; }, 2600); }

  function req(type, fields) {
    return new Promise(function (resolve) {
      var s = session(); if (!s) return resolve({ ok: false, error: 'NO_SESSION' });
      var ws; try { ws = new WebSocket(WS_URL); } catch (e) { return resolve({ ok: false, error: 'WS' }); }
      var done = false, id = 'r' + Math.random().toString(36).slice(2, 9);
      var to = setTimeout(function () { fin({ ok: false, error: 'TIMEOUT' }); }, 20000);
      function fin(v) { if (done) return; done = true; clearTimeout(to); try { ws.close(); } catch (e) {} resolve(v); }
      ws.onopen = function () { ws.send(JSON.stringify(Object.assign({ t: type, req: id, authToken: s.access_token }, fields || {}))); };
      ws.onmessage = function (ev) { try { var m = JSON.parse(ev.data); if (m.req === id) fin(m); } catch (e) {} };
      ws.onerror = function () { fin({ ok: false, error: 'WS' }); };
      ws.onclose = function () { fin({ ok: false, error: 'CLOSED' }); };
    });
  }
  var econ = function (op, f) { return req('econ', Object.assign({ op: op }, f || {})); };
  var tny = function (op, f) { return req('tny', Object.assign({ op: op }, f || {})); };

  var PERMS = ['avatar_prince', 'avatar_king', 'ring_silver', 'ring_gold', 'cards_royal', 'table_night', 'theme_cafe', 'theme_palace', 'theme_dragon'];
  var REASONS = { welcome: 'مكافأة الترحيب', daily: 'المكافأة اليومية', mission: 'مكافأة مهمة', free_match: 'مكافأة ماتش أونلاين', royal_entry: 'حجز ماتش ملكي', royal_payout: 'أرباح ماتش ملكي', tournament_create: 'رسم إنشاء بطولة', tournament_entry: 'رسم دخول بطولة', tournament_refund: 'استرداد بطولة', tournament_prize: 'جائزة بطولة', qa_funding: 'شحن اختبار', tutorial: 'مكافأة التعليم' };
  function reasonLabel(r) { if (!r) return 'معاملة'; if (r.indexOf('shop:') === 0) return 'شراء من المتجر'; if (r.indexOf('subscribe:') === 0) return 'اشتراك عضوية'; if (r.indexOf('mission:') === 0) return 'مكافأة مهمة'; return REASONS[r] || 'معاملة'; }
  function normalize(s) {
    if (!s || typeof s !== 'object') return null;
    var earned = typeof s.royalEligible === 'number' ? s.royalEligible : (s.coins || 0);
    var inv = s.inventory || {};
    var cairoDate = new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Cairo',year:'numeric',month:'2-digit',day:'2-digit'});
    function dayKey(value){var d=new Date(value);return Number.isNaN(d.getTime())?'':cairoDate.format(d);}
    var todayCairo = dayKey(Date.now());
    return {
      coins: s.coins || 0, earned: earned,
      xp: s.xp || 0, rank: s.rank || 0, wins: s.wins || 0, played: s.played || 0,
      level: Math.floor((s.xp || 0) / 100) + 1,
      inventory: inv, owned: PERMS.filter(function (k) { return inv[k] > 0; }),
      plan: s.plan || null, planUntil: s.planUntil || null, adfree: !!s.adfree,
      missionsRaw: s.missions || null,
      dailyClaimed: (s.ledger || []).some(function (e) { return e.reason === 'daily' && dayKey(e.created_at) === todayCairo; }),
      ledger: (s.ledger || []).map(function (e) { return { name: reasonLabel(e.reason), delta: e.delta, date: String(e.created_at || '').slice(0, 10) }; })
    };
  }
  function errText(e) { return { INSUFFICIENT_COINS: 'رصيدك مش كفاية', ALREADY_OWNED: 'عندك المنتج ده أصلًا', TIER_LOCKED: 'المستوى ده لسه مقفول عليك', MISSION_INCOMPLETE: 'المهمة لسه ما كملتش', NO_SESSION: 'سجّل دخولك الأول', AUTH: 'جلسة الدخول انتهت — سجّل تاني', NOT_OPEN: 'البطولة مش مفتوحة للانضمام', NOT_IN: 'إنت مش مشارك في البطولة', TOO_FEW: 'لازم ينضم لاعبان على الأقل', ALREADY_DRAWN: 'القرعة اتسحبت بالفعل', BAD_SIZE: 'عدد اللاعبين غير متاح', ECONOMY_OFF: 'الاقتصاد مقفول دلوقتي', PRODUCT_NOT_ENABLED: 'المنتج ده مش مفعّل لسه', SERVER_EVIDENCE_REQUIRED: 'المكافأة دي بتتأكد من السيرفر', TOURNEY_OFF: 'البطولات مقفولة دلوقتي', TOURNEY_TEMPORARY: 'حصلت مشكلة مؤقتة — جرّب تاني', NOT_FOUND: 'مش موجودة', FULL: 'البطولة كملت', ALREADY_JOINED: 'إنت مشترك أصلًا', NOT_JOINED: 'إنت مش مشترك', BAD_STATE: 'الحالة ما تسمحش دلوقتي', NOT_ORGANIZER: 'المنظم بس يقدر يعمل كده', TIMEOUT: 'الاتصال بطيء — جرّب تاني', WS: 'مفيش اتصال بالسيرفر', CLOSED: 'الاتصال اتقطع — جرّب تاني' }[e] || ('حصلت مشكلة: ' + e); }

  /* ---------- snapshot -> KHVisual state ---------- */
  var AVATARS = [['turban', 'العمامة'], ['floral', 'الزهور'], ['fez', 'الطربوش'], ['blue', 'الأزرق'], ['cap', 'الكاب'], ['red', 'الأحمر'], ['elder', 'الكبير'], ['prince', 'الأمير']];
  var MISSIONS = [['daily_play3', 'العب 3 مباريات أونلاين'], ['daily_win2', 'اكسب مباراتين أونلاين'], ['weekly_play20', 'العب 20 ماتش أونلاين في الأسبوع']];
  // The native account is the sole authority for the displayed identity.
  function nativeAvatarKey() {
    var av = $('#homeAvatar');
    if (av && av.querySelector('img')) return 'native:photo';
    var id = av && av.dataset.rv5Character;
    if (!id) { try { id = typeof window.acctProfileAvatar === 'function' ? window.acctProfileAvatar() : window.myAvatar; } catch (e) {} }
    return 'native:' + (id || 'moalem');
  }
  function nativeAvatarCatalog() {
    return (Array.isArray(window.AVATARS) ? window.AVATARS : []).map(function (a) {
      return { id: a.id, name: a.name, avatar: 'native:' + a.id, nativeId: a.id };
    });
  }
  function nativeIdentitySignature() {
    var av = $('#homeAvatar'), image = av && av.querySelector('img');
    return [sessionKey(), myName(), nativeAvatarKey(), image && image.getAttribute('src') || '', av && av.className || ''].join('|');
  }
  function skinNow() { var a = document.documentElement.getAttribute('data-skin') || document.documentElement.getAttribute('data-app'); return a === 'a22' ? 'rose-cafe' : a === 'a23' ? 'carnival' : 'cafe'; }
  function frameNow() { if (!raw) return 'avatars/frame-bronze'; return raw.plan === 'monthly' ? 'avatars/frame-monthly' : raw.plan === 'weekly' ? 'avatars/frame-weekly' : 'avatars/frame-bronze'; }
  function quoteFor(id, qty) {
    var f = null; CAT.fx.forEach(function (x) { if (x.sku === id) f = x; });
    if (!f) return null;
    // mirror the server RPC exactly: ceil(price*qty*bundlePct*memberPct/10000)
    var memberPct = (raw && raw.plan === 'monthly' && raw.planUntil && new Date(raw.planUntil) > new Date()) ? 85 : 100;
    var total = Math.ceil(f.price * qty * (CAT.bundles[qty] || 100) * memberPct / 10000);
    return { id: 'q' + Math.random().toString(36).slice(2, 9), productId: id, quantity: qty, total: total };
  }
  function person(name, i) { return { name: name || 'لاعب', avatar: 'avatars/avatar-' + AVATARS[(i || 0) % AVATARS.length][0], rank: (i || 0) + 1, points: 0 }; }
  function tnyStatusAr(t) { return { open: 'مفتوحة', waiting: 'في الانتظار', drawn: 'اتسحبت القرعة', running: 'جارية', playing: 'جارية', finished: 'منتهية', cancelled: 'ملغاة' }[t.status] || t.status; }
  function buildState(route) {
    var r = raw || { coins: 0, xp: 0, wins: 0, played: 0, level: 1, inventory: {}, owned: [], ledger: [], dailyClaimed: false, missionsRaw: null, plan: null };
    var missions = MISSIONS.filter(function(m){return r.missionsRaw && r.missionsRaw[m[0]];}).map(function (m) {
      var p = r.missionsRaw[m[0]];
      return { id: m[0], name: m[1], done: p.progress || 0, total: p.target || 1, reward: p.prize || 0, claimed: !!p.claimed, period: m[0].indexOf('weekly_') === 0 ? 'weekly' : 'daily' };
    });
    function tourneyItem(t) {
      var cup = t.kind === 'custom' ? 'prince' : (t.kind === 'free' ? 'daily' : t.kind);
      return { id: t.id, name: t.name, fee: t.entryFee || 0, asset: 'royal/cup-' + cup, size: t.size, joined: (t.entrants || []).length, status: tnyStatusAr(t), when: '—', mine: !!myUid() && (t.organizer === myUid() || (t.entrants || []).some(function (e) { return e.uid === myUid(); })), joinedByMe: !!myUid() && (t.entrants || []).some(function (e) { return e.uid === myUid(); }), organizerByMe: !!myUid() && t.organizer === myUid(), kind: t.kind, rawStatus: t.status };
    }
    var tourneysAll = tnyList.map(tourneyItem);
    var tourneys = tourneysAll;
    if (route === 'tournament-list') {
      if (ui.tourTab === 'mine') tourneys = tourneysAll.filter(function (t) { return t.mine; });
      else if (ui.tourTab === 'friends') tourneys = tourneysAll.filter(function (t) { return t.kind === 'custom' && !t.mine; });
      else tourneys = tourneysAll.filter(function (t) { return t.kind !== 'custom'; });
    } else if (route === 'tournament-history') {
      if (ui.historyTab === 'upcoming') tourneys = tourneysAll.filter(function (t) { return t.rawStatus === 'open' || t.rawStatus === 'waiting'; });
      else if (ui.historyTab === 'past') tourneys = tnyHistory.filter(function(t){return ['finished','cancelled'].includes(t.status);}).map(tourneyItem);
      else tourneys = tourneysAll.filter(function (t) { return t.rawStatus === 'running' || t.rawStatus === 'drawn'; });
    }
    var det = tnyDetail && tnyDetail._selectedId === ui.tournamentId ? tnyDetail : null, parts = [], tournamentRounds = [], champ = null, runner = null, myTournamentMatch = null;
    // Do not assign illustrative shop portraits to real tournament participants.
    var ownUid = myUid();
    function tournamentPerson(e) {
      if (!e) return null;
      if (ownUid && e.uid === ownUid) return { name: myName(), native: true, avatar: nativeAvatarKey() };
      var id = e.avatarId || e.avatar;
      var knownId = nativeAvatarCatalog().some(function (a) { return a.id === id; });
      return { name: e.name || 'لاعب', nativeId: knownId ? id : null, initialOnly: !knownId };
    }
    if (det) {
      var entrants = det.entrants || [], byUid = Object.create(null);
      parts = entrants.map(tournamentPerson);
      entrants.forEach(function (e, i) { byUid[e.uid] = parts[i]; });
      var rounds = det.rounds || [];
      tournamentRounds = rounds.map(function (round, roundIndex) {
        return (round || []).map(function (m) {
          function participant(uid,name) {
            if (!uid) return null;
            return Object.assign({},byUid[uid] || tournamentPerson({uid:uid,name:name}),{won:m.winner===uid,eliminated:!!m.winner&&m.winner!==uid});
          }
          var a=participant(m.a,m.aName), b=participant(m.b,m.bName);
          if (ownUid && m.a && m.b && !m.winner && roundIndex===rounds.length-1 && ['running','drawn'].includes(det.status) && (m.a===ownUid||m.b===ownUid)) {
            var count=Number(det.size)/Math.pow(2,roundIndex);
            myTournamentMatch={ id:m.id, me:m.a===ownUid?a:b, opponent:m.a===ownUid?b:a, roundName:count===2?'النهائي':count===4?'نصف النهائي':count===8?'ربع النهائي':'دور '+count };
          }
          return { id:m.id, a:a, b:b };
        });
      });
      if (det.champion) champ = byUid[det.champion.uid] || tournamentPerson(det.champion);
      if (det.runnerUp) runner = byUid[det.runnerUp.uid] || tournamentPerson(det.runnerUp);
    }
    var lb = lbRows.map(function (x, i) { return Object.assign(tournamentPerson({uid:x.user_id||x.uid,name:x.username||x.name,avatarId:x.avatarId}),{rank:i+1,points:x.points}); });
    var myRank = 0; lbRows.forEach(function (x, i) { if ((x.user_id || x.uid) === myUid()) myRank = i + 1; });
    return {
      demo: false, route: route || 'store',
      player: { name: myName(), avatar: nativeAvatarKey(), frame: frameNow(), native: true },
      balance: r.coins, balanceKnown: !!raw && lastSnapOk, level: r.level, xp: r.xp % 100, xpGoal: 100,
      stats: { wins: r.wins, played: r.played, rate: r.played ? Math.round(100 * r.wins / r.played) : 0 },
      effects: CAT.fx.map(function (f) { return { id: f.sku, name: f.name, price: f.price, asset: f.art, kind: 'use' }; }),
      inventory: r.inventory, missions: missions, ledger: r.ledger,
      dailyReward: 20, dailyClaimed: r.dailyClaimed,
      selectedEffect: ui.selectedEffect, quantity: ui.quantity,
      purchaseQuote: quoteFor(ui.selectedEffect, ui.quantity),
      theme: skinNow(), enabledThemes: ['cafe', 'rose-cafe', 'carnival'],
      ownedLooks: r.owned,
      avatarCatalog: nativeAvatarCatalog(),
      royalAvatarCatalog: AVATARS.map(function (a) { return { id: a[0], name: a[1], avatar: 'avatars/avatar-' + a[0] }; }),
      tourneys: tourneys, selectedTournament: det?tourneyItem(det):tourneysAll.find(function(t){return t.id===ui.tournamentId;}), tournamentId: ui.tournamentId,
      shopTab: ui.shopTab, inventoryTab: ui.inventoryTab, memberTab: ui.memberTab, tourTab: ui.tourTab, historyTab: ui.historyTab, rankTab: ui.rankTab,
      participants: parts, tournamentRounds: tournamentRounds, myTournamentMatch: myTournamentMatch, matchAccessVerified: !!(det && det.secureMatchRoom === true), canDraw: !!(det&&ownUid&&parts.length>=2&&['open','waiting'].includes(det.status)&&(det.organizer===ownUid||(!det.organizer&&(det.entrants||[]).some(function(e){return e.uid===ownUid;})))), bracketRound: ui.bracketRound, bracketGroup: ui.bracketGroup,
      tournament: det ? { name: det.name, size: det.size, private: false, when: '—', fee: det.entryFee || 0, code: det.code || '' } : undefined,
      champion: champ, runnerUp: runner, third: null,
      league: Object.keys(CAT.royal).map(function (k) { var t = CAT.royal[k]; return { name: t.name, fee: Number(k), asset: t.art, require: t.played ? t.played + ' مباريات أونلاين' : t.wins + ' انتصارات' }; }),
      ready: det ? (det.entrants || []).some(function (e) { return e.uid === myUid() && e.ready; }) : false,
      drawn: det ? ['running','drawn','finished'].includes(det.status) && (det.rounds || []).length > 0 : false,
      form: ui.form, seasonEnd: 'نهاية الأسبوع الحالي',
      leaderboard: lb, playerRank: myRank,
      champions: tnyHall && tnyHall.length ? tnyHall.slice(0, 3).map(function (h, i) { return person(h.name, i); }) : [],
      hallHistory: tnyHall && tnyHall.length ? tnyHall.map(function (h) { return { name: h.tournament, asset: 'royal/cup-prince' }; }) : [],
      achievements: [
        { asset: 'props/badge-hand', name: 'أول فوز أونلاين', done: Math.min(1, r.wins), total: 1 },
        { asset: 'props/badge-cards', name: '10 انتصارات', done: Math.min(10, r.wins), total: 10 },
        { asset: 'prince/official-crown', name: '100 مباراة أونلاين', done: Math.min(100, r.played), total: 100 },
        { asset: 'props/mission-scroll', name: 'العب أول ماتش أونلاين', done: Math.min(1, r.played), total: 1 }
      ],
      game: {},
      shopEnabled: lastSnapOk, billingEnabled: false, royalEnabled: lastSnapOk,
      dailyEnabled: lastSnapOk, drawEnabled: lastTourneyOk, tournamentEnabled: lastSnapOk && lastTourneyOk,
      notice: ''
    };
  }

  var lastSnapOk = false, lastTourneyOk = false, activeSessionKey = null, refreshPromise = null, refreshKey = null;
  function reconcileAuth() {
    var key = sessionKey();
    if (activeSessionKey === key) return false;
    activeSessionKey = key;
    raw = null; tnyList = []; tnyHistory = []; tnyHall = null; lbRows = []; tnyDetail = null;
    lastSnapOk = false; lastTourneyOk = false; lastLevel = null; ui.tournamentId = null;
    ui.buyIntent = null; ui.buyEvent = null;
    paintChip();
    return true;
  }
  function refreshAll() {
    reconcileAuth();
    var key = sessionKey();
    if (!key) return Promise.resolve({ ok: false, error: 'NO_SESSION' });
    if (refreshPromise && refreshKey === key) return refreshPromise;
    refreshKey = key;
    var promise = Promise.all([econ('snapshot'), tny('list'), tny('hall'), tny('leaderboard'), econ('missions'), tny('history')]).then(function (rs) {
      if (key !== sessionKey() || key !== activeSessionKey) return { ok: false, error: 'SESSION_CHANGED' };
      lastSnapOk = !!rs[0].ok; lastTourneyOk = !!rs[1].ok;
      if (rs[0].ok) raw = normalize(rs[0].snapshot);
      if (rs[4].ok && raw) raw.missionsRaw = rs[4].missions;
      if (rs[1].ok) tnyList = rs[1].tournaments || [];
      if (rs[2].ok) tnyHall = rs[2].champions || [];
      if (rs[3].ok) lbRows = rs[3].rows || [];
      if (rs[5].ok) tnyHistory = rs[5].tournaments || [];
      paintChip();
      return rs[0];
    }).finally(function () { if (refreshPromise === promise) { refreshPromise = null; refreshKey = null; } });
    refreshPromise = promise;
    return promise;
  }
  function refreshDetail() {
    if (!ui.tournamentId) return Promise.resolve();
    var id=ui.tournamentId,key=sessionKey();return tny('detail', { id: id }).then(function (r) { if (id===ui.tournamentId&&key===sessionKey()) tnyDetail=r.ok&&r.tournament?Object.assign({},r.tournament,{_selectedId:id}):null; });
  }
  function setSt(patch) { if (view) { builtForRoute = view._route || 'store'; view.setState(Object.assign(buildState(view._route || 'store'), patch || {})); } }
  function refreshView(route, notice) {
    var target=view,ticket=openTicket,key=sessionKey(),startRoute=view&&view._route;
    return refreshAll().then(function () { return refreshDetail(); }).then(function () {
      if (!view || target!==view || ticket!==openTicket || key!==sessionKey()) return;
      var st = buildState((view._route===startRoute?route:view._route) || view._route || 'store');
      if (notice) st.notice = notice;
      else if (!lastSnapOk && session()) st.notice = 'الاتصال اتقطع — البيانات مش محدثة';
      if (view) view.setState(st);
    });
  }

  /* ---------- hosts ---------- */
  function extHost() {
    var h = $('#khxHost');
    if (!h) {
      h = document.createElement('div'); h.id = 'khxHost';
      h.style.cssText = 'position:fixed;inset:0;z-index:99990;display:none';
      document.body.appendChild(h);
    }
    return h;
  }
  var builtForRoute = null, openTicket = 0;
  function openExt(route) {
    reconcileAuth();
    var h = extHost(), ticket = ++openTicket;
    if (view) { view.destroy(); view = null; }
    h.style.display = 'flex';
    var st = buildState(route || 'store');
    st.notice = session() ? 'جاري تحديث بيانات الحساب…' : 'سجّل دخول بحسابك عشان تستخدم المتجر والمحفظة والبطولات';
    builtForRoute = st.route;
    view = window.KHVisual.mount(h, { state: st, assetBase: ASSET_BASE, onAction: onAction, onRender: function (s) {
      if (!view) return;
      view._route = s.route;
      paintActualProfile(h);
      if ((s.route === 'tournament-list' || s.route === 'tournament-history') && builtForRoute !== s.route) { builtForRoute = s.route; setSt({}); }
    } });
    view._route = st.route; paintActualProfile(h);
    refreshAll().then(function (r) {
      if (!view || ticket !== openTicket) return;
      var currentRoute = view._route || st.route;
      if (currentRoute === 'tournament-overview' && !ui.tournamentId) {
        var selected = tnyList.find(function(t){return t.kind === 'prince';}) || tnyList[0];
        if (selected) {ui.tournamentId=selected.id;}
      }
      if (currentRoute.indexOf('tournament-')===0 && ui.tournamentId) refreshDetail().then(function(){if(view&&ticket===openTicket&&view._route.indexOf('tournament-')===0)setSt({});});
      setSt({ notice: !session() ? st.notice : !r.ok ? errText(r.error) : '' });
    });
  }
  var avatarCloneSerial = 0, lastIdentity = null;
  function cloneNativeAvatar(actual, cssClass) {
    var av = actual.cloneNode(true), ids = new Map(), prefix = 'khx-av-' + (++avatarCloneSerial) + '-';
    av.removeAttribute('id');
    // Native SVG uses ids for gradients: avoid duplicate IDs between visible screens.
    av.querySelectorAll('[id]').forEach(function (node) { var old = node.id; ids.set(old, prefix + old); node.id = prefix + old; });
    av.querySelectorAll('*').forEach(function (node) {
      Array.from(node.attributes).forEach(function (attr) {
        if (attr.name === 'id') return;
        var value = attr.value;
        ids.forEach(function (next, old) { value = value.split('url(#'+old+')').join('url(#'+next+')'); if (value === '#'+old) value = '#'+next; });
        if (value !== attr.value) node.setAttribute(attr.name, value);
      });
    });
    av.className = cssClass;
    av.removeAttribute('style');
    av.setAttribute('aria-hidden','true');
    // Preserve native avatar art even if it is supplied by the home skin CSS.
    var bg = getComputedStyle(actual).backgroundImage;
    if (bg && bg !== 'none') av.style.backgroundImage = bg;
    var originalArt = actual.querySelector('svg,img'), copyArt = av.querySelector('svg,img');
    if (originalArt && copyArt && getComputedStyle(originalArt).opacity === '0') copyArt.style.opacity = '0';
    return av;
  }
  function paintActualProfile(host) {
    var actual = $('#homeAvatar');
    if (!host) return;
    if (actual) host.querySelectorAll('.actual-profile-avatar').forEach(function (target) {
      target.replaceChildren(cloneNativeAvatar(actual, 'owner-native-avatar'));
    });
    host.querySelectorAll('[data-native-avatar]').forEach(function(target) {
      var id = target.dataset.nativeAvatar;
      if (typeof window.paintAvatarEx !== 'function') return;
      var av = document.createElement('span'); av.className = 'owner-native-avatar';
      window.paintAvatarEx(av, id, null, '؟'); target.replaceChildren(av);
    });
    lastIdentity = nativeIdentitySignature();
  }
  // Account login/photo/character changes must appear in any open extension,
  // without resetting the screen on every redundant native repaint.
  function syncActualProfile() {
    if (view && nativeIdentitySignature() !== lastIdentity) setSt({});
  }
  if (typeof MutationObserver === 'function') {
    var nativeProfile = $('#homeProfileBtn');
    if (nativeProfile) new MutationObserver(syncActualProfile).observe(nativeProfile, {subtree:true,childList:true,attributes:true,characterData:true});
  }
  function closeExt() { ++openTicket; if (ui.royalQueued) { ui.royalQueued = false; clearTimeout(royalPoll); tny('royal_cancel'); } if (view) { view.destroy(); view = null; } var h = $('#khxHost'); if (h) h.style.display = 'none'; }
  // Anchor scenes to the real existing table, without replacing seats or cards.
  var sceneTimer = null;
  function sceneHost() {
    var h = $('#khxScene');
    if (!h) { h = document.createElement('div'); h.id = 'khxScene'; document.body.appendChild(h); }
    h.style.cssText = 'position:fixed;z-index:99980;display:none;background:transparent;overflow:hidden';
    return h;
  }
  function fitScene(h) {
    var table = $('#stage .table3d'), r = table && table.getBoundingClientRect();
    if (r && r.width > 0 && r.height > 0) {
      h.style.marginLeft = '0'; h.style.left = r.left + 'px'; h.style.top = r.top + 'px';
      h.style.width = r.width + 'px'; h.style.height = r.height + 'px';
    } else {
      h.style.left = '50%'; h.style.top = '12%'; h.style.width = 'min(94vw,440px)';
      h.style.height = '76%'; h.style.marginLeft = 'max(-47vw,-220px)';
    }
  }
  function showScene(route, ms, patch) {
    // No Prince artwork at match start or between rounds. Native deal/round flow owns these.
    if (route === 'match-opening' || route === 'round-result') return;
    hideScene();
    var h = sceneHost(); fitScene(h); h.style.display = 'block';
    var st = Object.assign(buildState(route), patch || {});
    // No invented scores/reward values in production. A caller may supply
    // the canonical engine's real result payload when explicitly available.
    if (!patch || !patch.game) st.game = {};
    sceneView = window.KHVisual.mount(h, { state: st, assetBase: ASSET_BASE, onAction: function (a) {
      if (a.action === 'scene-replay' || a.action === 'scene-home') {
        var id = a.action === 'scene-replay' ? '#matchAgainBtn' : '#matchExitBtn';
        var nativeButton = $(id); hideScene();
        if (nativeButton && !nativeButton.disabled && nativeButton.getClientRects().length) nativeButton.click();
        return;
      }
      if (a.action === 'scene-results') { hideScene(); openExt('tournament-champion'); return; }
      if (a.action === 'exit' || a.action === 'scene-next' || a.action === 'tutorial-next') hideScene();
    } });
    if (ms) sceneTimer = setTimeout(hideScene, ms);
  }
  function hideScene() {
    clearTimeout(sceneTimer); sceneTimer = null;
    if (sceneView) { sceneView.destroy(); sceneView = null; }
    var h = $('#khxScene'); if (h) h.style.display = 'none';
  }
  window.addEventListener('resize', function () { var h = $('#khxScene'); if (h && h.style.display === 'block') fitScene(h); });
  // Re-skin the original match result in place; server/engine retain all totals,
  // tie semantics, rematch consent, reward validation and native buttons.
  function decorateNativeResult(winnerSeatPos) {
    var panel = $('#matchPanel'), title = $('#matchPanelTitle');
    if (!panel || !title) return;
    var existing = panel.querySelector('.khx-native-illustration');
    if (existing) existing.remove();
    var oldMessage=panel.querySelector('.khx-native-message');if(oldMessage)oldMessage.remove();
    panel.classList.remove('khx-native-result'); title.classList.remove('khx-native-hide-title');
    if (!winnerSeatPos) return; // tie or unknown: preserve original native result.
    var route = winnerSeatPos === 'me' ? 'match-win' : 'match-defeat';
    var image = document.createElement('img'); image.className = 'khx-native-illustration';
    image.alt = route === 'match-win' ? 'كسبت الماتش!' : 'الماتش خلص';
    image.onload = function () { if (!image.isConnected) return; panel.classList.add('khx-native-result'); title.classList.add('khx-native-hide-title'); };
    image.onerror = function () { image.remove(); };
    panel.insertBefore(image, title);
    if(route==='match-defeat'){
      var message=document.createElement('p');message.className='khx-native-message';message.textContent='ماتش جميل! المرة الجاية حظ أوفر إن شاء الله.';title.after(message);
    }
    var body=panel.querySelector('#matchPanelBody'),cards=panel.querySelectorAll('.mp-score-card');
    // Use the canonical table, including online and 3/4 player totals; keep the entire original breakdown.
    if(!cards.length&&body){
      var table=body.querySelector('table');
      if(table&&table.rows.length>1){
        var names=table.rows[0].cells,totals=table.rows[table.rows.length-1].cells;
        if(names.length===totals.length&&names.length>=3&&names.length<=5){
          var compact=document.createElement('div');compact.className='mp-score-cards';
          for(var i=1;i<names.length;i++){
            var card=document.createElement('div'),name=document.createElement('span'),value=document.createElement('strong');
            card.className='mp-score-card';name.className='mp-score-name';value.className='mp-score-value';
            name.textContent=names[i].textContent;value.textContent=totals[i].textContent;card.append(name,value);compact.appendChild(card);
          }
          var details=document.createElement('details'),summary=document.createElement('summary');details.className='mp-detail';summary.textContent='تفاصيل النتيجة';details.appendChild(summary);table.before(compact,details);details.appendChild(table);cards=compact.querySelectorAll('.mp-score-card');
        }
      }
    }
    var seatNames=['me','top','left','right'];
    cards.forEach(function(card,i){
      var n=card.querySelector('.mp-score-name'),name=n&&n.textContent.trim();
      var seat=seatNames.find(function(k){var el=$('#name-'+k);return el&&el.textContent.trim()===name;});
      if(!seat&&panel.dataset.rv6Mode==='cpu'&&cards.length===2)seat=['me','top'][i];
      var a=seat&&$('#seat-'+seat+' .avatar');if(!a||card.querySelector('.khx-result-avatar'))return;
      var copy=cloneNativeAvatar(a,'khx-result-avatar');card.prepend(copy);
    });
    image.src = ASSET_BASE + 'locked/' + route + '.webp';
  }

  /* ---------- actions ---------- */
  function guard(fn) { if (busy) return; busy = true; fn(function () { busy = false; }); }
  function onAction(a) {
    var action = a.action, value = a.value, route = a.route;
    if (view) view._route = route;
    switch (action) {
      case 'exit': closeExt(); return;
      case 'shop-tab':
        // per the pack contract, non-effects tabs ARE the dedicated routes;
        // the store itself always shows effects, so its tab state stays 'effects'
        ui.shopTab = 'effects';
        if (value !== 'effects' && view) view.navigate(value);
        setSt({ shopTab: 'effects' }); return;
      case 'inventory-tab': ui.inventoryTab = value; setSt({ inventoryTab: value }); return;
      case 'member-tab': ui.memberTab = value; setSt({ memberTab: value }); return;
      case 'tour-tab': ui.tourTab = value; setSt({ tourTab: value }); return;
      case 'rank-tab': ui.rankTab = value; setSt({ rankTab: value }); return;
      case 'history-tab': ui.historyTab = value; setSt({ historyTab: value }); return;
      case 'bracket-round': ui.bracketRound = Math.max(0, Number(value) || 0); ui.bracketGroup = 0; setSt({}); return;
      case 'bracket-group': ui.bracketGroup = Math.max(0, Number(value) || 0); setSt({}); return;
      case 'qty': ui.quantity = Number(value) || 1; setSt({ quantity: ui.quantity, purchaseQuote: quoteFor(ui.selectedEffect, ui.quantity) }); return;
      case 'product': case 'effect-preview':
        ui.selectedEffect = value; ui.quantity = 1;
        if (view) view.navigate('effect-detail');
        setSt({ selectedEffect: value, quantity: 1, purchaseQuote: quoteFor(value, 1) }); return;
      case 'close-effect': setSt({ previewEffect: null }); return;
      case 'field': if (value && value.key) { ui.form[value.key] = value.value; } return;
      case 'tour-size': ui.form.size = Number(value) || 8; setSt({ form: ui.form }); return;
      case 'tour-vis': ui.form.visibility = value; setSt({ form: ui.form }); return;
      case 'purchase': guard(function (done) {
        var intent = ui.selectedEffect + ':' + ui.quantity;
        if (ui.buyIntent !== intent) { ui.buyIntent = intent; ui.buyEvent = (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) { var r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16); }); }
        econ('buy', { sku: ui.selectedEffect, qty: ui.quantity, event: ui.buyEvent }).then(function (r) {
          done();
          if (r.ok) { raw = normalize(r.snapshot) || raw; ui.buyIntent = null; refreshView('store', 'تم الشراء بنجاح'); }
          else setSt({ notice: errText(r.error) });
        });
      }); return;
      case 'daily': guard(function (done) {
        econ('daily').then(function (r) { done(); if (r.ok) { raw = normalize(r.snapshot) || raw; refreshView('missions', 'استلمت المكافأة اليومية +20'); } else setSt({ notice: errText(r.error) }); });
      }); return;
      case 'mission': guard(function (done) {
        var m = MISSIONS.find(function(m){return m[0]===value;}) || (/^\d+$/.test(String(value)) ? MISSIONS[Number(value)] : null); if (!m) { done(); return; }
        econ('mission', { mission: m[0] }).then(function (r) { done(); if (r.ok) { raw = normalize(r.snapshot) || raw; refreshView('missions', 'مبروك! مكافأة المهمة اتضافت'); } else setSt({ notice: errText(r.error) }); });
      }); return;
      case 'theme': {
        var ok = false;
        try { var ds = window.COMPLETE_DESIGNS || []; for (var i = 0; i < ds.length; i++) if (ds[i].id === value && typeof window.applyBundle === 'function') { applyBundle(ds[i]); ok = true; } } catch (e) {}
        setSt({ theme: skinNow(), notice: ok ? 'اتفعّل الثيم' : 'الثيم ده بيتبدل من إعدادات اللعبة' }); return;
      }
      case 'avatar': {
        // Reuse the actual game picker and existing account synchronization.
        // No separate khx_avatar preference, no purchase of an unequippable avatar.
        var allowed = nativeAvatarCatalog().some(function(a){return a.id===value;});
        var nativeButton = allowed && Array.from(document.querySelectorAll('#avatarPicker [data-avatar]')).find(function(b){return b.dataset.avatar===value;});
        if (!nativeButton) { setSt({notice:'الأفاتار الملكي للمعاينة فقط حتى ربطه بالحساب'}); return; }
        if (nativeAvatarKey() === 'native:photo') { setSt({notice:'صورة حسابك هي الأساسية — غيّرها من حسابي'}); return; }
        nativeButton.click();
        if (typeof window.homePaintProfile === 'function') window.homePaintProfile();
        setSt({notice:'جارٍ حفظ الشخصية في حسابك…'}); return;
      }
      case 'frame': setSt({ notice: 'الإطارات بتتفعّل مع العضوية أو الشراء من المتجر' }); return;
      case 'equip': setSt({ notice: 'المؤثرات بتُستخدم من جوه الماتش أثناء اللعب' }); return;
      case 'subscribe': case 'buy-coins': setSt({ notice: 'الدفع الحقيقي مقفول لحد اعتماد منفصل' }); return;
      case 'royal': guard(function (done) {
        var tier = buildState().league[Number(value) || 0]; if (!tier) { done(); return; }
        var need = CAT.royal[tier.fee] || {};
        if (raw && ((need.played && raw.played < need.played) || (need.wins && raw.wins < need.wins))) {
          done();
          setSt({ notice: 'المستوى ده لسه مقفول عليك — محتاج ' + (need.played ? need.played + ' مباريات أونلاين' : need.wins + ' انتصارات') });
          return;
        }
        tny('royal_queue', { stake: tier.fee }).then(function (r) {
          done();
          if (!r.ok) { setSt({ notice: errText(r.error) }); return; }
          if (r.status === 'matched' && r.code) { closeExt(); joinRoom(r.code); }
          else { ui.royalQueued = true; setSt({ notice: 'بندور على خصم في نفس المستوى…' }); pollRoyal(); }
        });
      }); return;
      case 'tour': { var ticket=openTicket, target=view; ui.tournamentId=value; ui.bracketRound=0; ui.bracketGroup=0; refreshDetail().then(function(){if(view&&target===view&&ticket===openTicket&&ui.tournamentId===value){view.navigate('tournament-detail');setSt({});}}); return; }
      case 'join':
        if (route === 'tournament-detail') { if (view) view.navigate('tournament-join-confirm'); return; }
        guard(function (done) {
          tny('join', { id: ui.tournamentId }).then(function (r) {
            done();
            if (r.ok) refreshView('tournament-waiting', 'انضميت للبطولة');
            else setSt({ notice: errText(r.error) });
          });
        }); return;
      case 'leave-tour': guard(function (done) {
        tny('leave', { id: ui.tournamentId }).then(function (r) { done(); if (r.ok) refreshView('tournament-list', 'خرجت من البطولة'); else setSt({ notice: errText(r.error) }); });
      }); return;
      case 'review-create':
        if (!ui.form.name || !ui.form.name.trim()) { setSt({ notice: 'ادخل اسم البطولة الأول' }); return; }
        setSt({ form: ui.form });
        if (view) view.navigate('tournament-create-confirm'); return;
      case 'create': guard(function (done) {
        tny('create', { name: ui.form.name || 'بطولة الأصدقاء', size: Number(ui.form.size) || 8, visibility: ui.form.visibility || 'private' }).then(function (r) {
          done();
          if (r.ok) { ui.tournamentId = r.tournament.id; refreshView('tournament-detail', 'اتعملت البطولة'); }
          else setSt({ notice: errText(r.error) });
        });
      }); return;
      case 'draw': guard(function (done) {
        tny('draw', { id: ui.tournamentId }).then(function (r) { done(); if (r.ok) refreshView('tournament-bracket', 'القرعة اتسحبت'); else setSt({ notice: errText(r.error) }); });
      }); return;
      case 'refresh-tourney': refreshView(route); return;
      case 'ready': guard(function (done) {
        if(!buildState(route).myTournamentMatch){done();setSt({notice:'لا توجد مباراة متاحة لك'});return;}
        tny('ready', { id: ui.tournamentId }).then(function (r) { done(); refreshView('tournament-ready', r.ok ? 'تمام، إنت جاهز' : errText(r.error)); });
      }); return;
      case 'tournament-match': guard(function(done){
        var st=buildState(route),m=st.myTournamentMatch,key=sessionKey(),ticket=openTicket;
        if(!m||m.id!==value||!st.ready||!st.matchAccessVerified){done();setSt({notice:'مباراتك ليست جاهزة'});return;}
        tny('match_room',{id:ui.tournamentId,matchId:m.id}).then(function(r){done();if(key!==sessionKey()||ticket!==openTicket)return;if(r.ok&&r.code){closeExt();joinRoom(r.code);}else setSt({notice:errText(r.error)});});
      }); return;
      case 'copy-invite': case 'share-invite': {
        var code = (tnyDetail && tnyDetail.code) || '';
        if (navigator.clipboard && code) navigator.clipboard.writeText(code).catch(function () {});
        setSt({ notice: code ? ('كود الدعوة: ' + code) : 'البطولات الرسمية من غير كود دعوة' }); return;
      }
      case 'tutorial-next': setSt({ notice: 'التعليم الكامل جوه اللعبة من زرار «إزاي تلعب»' }); return;
      case 'native': {
        closeExt();
        var nativeIds={cpu:'#playCpuBtn',online:'#onlineBtn',friends:'#homeFriendsNavBtn',settings:'#homeGearBtn',invites:'#homeNotifInvites','friends-requests':'#homeNotifFriends',profile:'#homeProfileBtn'};
        var n=nativeIds[value]&&$(nativeIds[value]);if(n&&!n.disabled)n.click();return;
      }
      default: refreshView(route); return;
    }
  }
  var royalPoll = null;
  function pollRoyal() {
    clearTimeout(royalPoll);
    royalPoll = setTimeout(function () {
      tny('royal_status').then(function (r) {
        if (r.ok && r.status === 'matched' && r.code) { ui.royalQueued = false; closeExt(); joinRoom(r.code); }
        else if (r.ok && r.status === 'queued') pollRoyal();
      });
    }, 3000);
  }
  function joinRoom(code) {
    try {
      if (typeof window.joinRoomByCode === 'function') { window.joinRoomByCode(code); return; }
    } catch (e) {}
    toast('الماتش الملكي جاهز — كود الغرفة: ' + code);
  }

  /* ---------- independent wallet button inside the visual profile frame ---------- */
  function paintChip() {
    var chip = $('#khCoinChip');
    if (chip) {
      var text = raw && lastSnapOk ? Number(raw.coins || 0).toLocaleString('en') : '—';
      chip.style.setProperty('--coin-chars', String(Math.max(3,text.length)));
      var number = chip.querySelector('.kh-coin-value');
      if (number) number.textContent = text;
      chip.setAttribute('aria-label','المحفظة ورصيد الكوينز: ' + text);
    }
    var daily = $('#khDailyMissionStatus');
    if (daily) daily.textContent = raw && raw.dailyClaimed ? 'تم الاستلام اليوم ✓' : 'مكافأة الدخول اليومي';
  }
  function mountChip() {
    var top = $('#startHome .home-top'), prof = $('#homeProfileBtn');
    if (!top || !prof || $('#khCoinChip')) return;
    var chip = document.createElement('button'); chip.type = 'button'; chip.id = 'khCoinChip';
    var icon = document.createElement('img'); icon.src = ASSET_BASE+'royal/coin-stack.webp'; icon.alt = '';
    var number = document.createElement('span'); number.className='kh-coin-value'; number.textContent='—';
    var plus=document.createElement('span'); plus.className='kh-coin-plus'; plus.textContent='+';plus.setAttribute('aria-hidden','true');
    chip.append(icon,number,plus);
    chip.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); openExt('wallet'); }, true);
    // Sibling control — never nest a button within the profile button.
    prof.after(chip);
    paintChip();
  }
  function mountDaily() {
    var leader = $('#homeLeaderBtn');
    if (!leader || !leader.parentElement || $('#khDailyMission')) return;
    var daily = document.createElement('button'); daily.type='button';daily.id='khDailyMission';
    daily.innerHTML='<img alt="" src="'+ASSET_BASE+'props/mission-scroll.webp"><span class="mission-text"><b>المهمة اليومية</b><small id="khDailyMissionStatus">مكافأة الدخول اليومي</small></span><span class="mission-chevron" aria-hidden="true">‹</span>';
    daily.addEventListener('click',function(){openExt('missions');});
    var stage=leader.closest('.ref-v2-home-stage');if(stage&&leader.parentElement.parentElement===stage)stage.insertBefore(daily,leader.parentElement);else leader.parentElement.insertBefore(daily,leader);
    var ribbon=$('#homeStoreBtn .soon-ribbon');if(ribbon)ribbon.textContent='جديد';
    paintChip();
  }

  /* ---------- hooks ---------- */
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('#homeStoreBtn,#storeBtn,#homeTourneyBtn,#tourneyBtn,[data-act="tourney"]');
    if (!b) return;
    e.preventDefault(); e.stopPropagation();
    openExt(b.id === 'homeTourneyBtn' || b.id === 'tourneyBtn' || b.dataset.act === 'tourney' ? 'tournament-overview' : 'store');
  }, true);
  mountChip(); mountDaily();
  setInterval(function () {
    mountChip(); mountDaily(); syncActualProfile();
    if (reconcileAuth()) { refreshAll().then(function(){if(view)setSt({notice:session()?'':'سجّل دخولك الأول'});}); }
    if (raw) {
      if (lastLevel == null) { lastLevel = raw.level; return; }
      if (raw.level > lastLevel) { if ($('#matchPanel.show')) return; lastLevel = raw.level; showScene('level-up', 3200); }
    }
  }, 4000);
  var _showEnd = window.showMatchEnd;
  if (typeof _showEnd === 'function') {
    window.showMatchEnd = function (title, html, winnerSeatPos) {
      hideScene();
      var r = _showEnd.apply(this, arguments);
      try { decorateNativeResult(winnerSeatPos); } catch (e) { console.warn('KHX result visual:', e); }
      refreshAll();
      return r;
    };
  }
  // The real startMatch/showModal remain untouched: dealing and round transitions
  // are native. Prince artwork is applied only to the final match result above.
  window.KHX = { open: openExt, close: closeExt, refresh: refreshAll, scene: showScene, _view: function () { return view; },
    _go: function (id, route) { ui.tournamentId = id; return refreshDetail().then(function () { if (view) { view.navigate(route); setSt({ tournamentId: id }); } }); } };
})();


