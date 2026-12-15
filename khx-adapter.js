/* KHASRANA v144 (V159 performance update) — adapter between the LOCKED KHVisual components (khx,
 * installed as-is) and the official economy stack.
 * The components render only; every money/competition effect goes through
 * the server ops below and the view is re-fed with the server snapshot.
 * Billing stays OFF: subscribe / buy-coins are disabled by the components
 * themselves while billingEnabled=false. */
(function () {
  'use strict';
  var WS_URL = (location.protocol === 'https:' || location.protocol === 'file:')
    ? 'wss://khasrana-server-staging.onrender.com' : 'ws://127.0.0.1:8080';
  var CAT = window.KHM_CATALOG, FX_CATALOG_VERSION = 2;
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

  /* V159: ONE economy socket per signed-in account, reused for every request (V158 opened and closed a new
   * WebSocket per request: a TLS + upgrade handshake each time, six of them in parallel on every refresh).
   * Requests are multiplexed by their req id; every message still carries the CURRENT account token and the
   * server re-validates it per message, so authentication is exactly as strict as before. The socket belongs to
   * one session key: when the account changes it is closed and every pending reply is discarded. */
  var link = null, reqSeq = 0;
  setInterval(function () { if (link && link.key === '__warm__' && Date.now() - (link.born || 0) > 60000) linkDrop('CLOSED'); }, 15000);
  function linkDrop(error) {
    var L = link; link = null; if (!L) return;
    try { L.ws.onclose = null; L.ws.close(); } catch (e) {}
    var ps = []; L.pending.forEach(function (fin) { ps.push(fin); }); L.pending.clear();
    ps.forEach(function (fin) { fin({ ok: false, error: error || 'CLOSED' }); });
  }
  var linkStats = { opened: 0, closed: 0 };
  // V159 R2 (F2): a socket opened while the player is on the sign-in screen (no account yet) is adopted by the
  // first account that signs in, so the first wallet read does not pay the TLS + upgrade handshake.
  function warmLink() { if (!link && !sessionKey() && navigator.onLine !== false) linkFor('__warm__'); }
  function linkFor(key) {
    if (link && link.key === key && link.ws.readyState <= 1) return link;
    if (link && link.key === '__warm__' && key !== '__warm__' && link.ws.readyState <= 1 && link.pending.size === 0) { link.key = key; return link; }
    linkDrop('CLOSED');
    var L = { key: key, ws: null, pending: new Map(), queue: [], born: Date.now() };
    try { L.ws = new WebSocket(WS_URL); linkStats.opened++; } catch (e) { return null; }
    L.ws.onopen = function () { if (link !== L) return; L.queue.splice(0).forEach(function (x) { try { L.ws.send(x); } catch (e) {} }); };
    L.ws.onmessage = function (ev) { var m; try { m = JSON.parse(ev.data); } catch (e) { return; } var fin = m && L.pending.get(m.req); if (fin) fin(m); };
    L.ws.onerror = function () {};
    L.ws.addEventListener('close', function () { linkStats.closed++; });
    L.ws.onclose = function () { if (link === L) link = null; var ps = []; L.pending.forEach(function (fin) { ps.push(fin); }); L.pending.clear(); ps.forEach(function (fin) { fin({ ok: false, error: 'CLOSED' }); }); };
    link = L; return L;
  }
  // A phone that slept or changed network keeps a socket that looks open but is dead: drop it after a real
  // background period or a network change so the next request opens a fresh one instead of waiting 20 s.
  var hiddenAt = 0;
  document.addEventListener('visibilitychange', function () { if (document.hidden) hiddenAt = Date.now(); else if (hiddenAt && Date.now() - hiddenAt > 20000) { linkDrop('CLOSED'); resumeRefresh(); } });
  window.addEventListener('online', function () { linkDrop('CLOSED'); resumeRefresh(); });
  window.addEventListener('offline', function () { linkDrop('CLOSED'); });
  // V159 addendum (owner review note): returning from the background or regaining the network must REFRESH the
  // wallet at once, without opening the store — dropping the dead socket alone left the pre-sleep balance on
  // the chip until some later action happened to reload it. loadGroup/afterBackground are hoisted declarations.
  function resumeRefresh() { try { if (sessionKey()) loadGroup('wallet', true).then(afterBackground); } catch (e) {} }
  function sendOnce(type, fields, key, s, timeoutMs) {
    return new Promise(function (resolve) {
      var L = linkFor(key); if (!L) return resolve({ ok: false, error: 'WS' });
      var id = 'r' + (++reqSeq) + Math.random().toString(36).slice(2, 7), done = false;
      var to = setTimeout(function () { fin({ ok: false, error: 'TIMEOUT' }); if (link === L) linkDrop('CLOSED'); }, timeoutMs || 20000);
      function fin(v) { if (done) return; done = true; clearTimeout(to); L.pending.delete(id); resolve(v); }
      L.pending.set(id, fin);
      var msg = JSON.stringify(Object.assign({ t: type, req: id, authToken: s.access_token }, fields || {}));
      if (L.ws.readyState === 1) { try { L.ws.send(msg); } catch (e) { fin({ ok: false, error: 'CLOSED' }); } } else L.queue.push(msg);
    });
  }
  function tokenExpiresSoon(tok) {
    try { var b = String(tok).split('.')[1].replace(/-/g, '+').replace(/_/g, '/'); while (b.length % 4) b += '='; var p = JSON.parse(atob(b)); return typeof p.exp === 'number' && p.exp * 1000 - Date.now() < 60000; } catch (e) { return false; }
  }
  function refreshToken(force) {
    try {
      if (force && typeof window.acctRefresh === 'function') return Promise.resolve(window.acctRefresh()).catch(function () {});
      if (typeof window.acctEnsureFreshToken === 'function') return Promise.resolve(window.acctEnsureFreshToken()).catch(function () {});
    } catch (e) {}
    return Promise.resolve();
  }
  // Retried once on a dropped socket: only operations that are idempotent on the server (same event id).
  var RETRY_OPS = { snapshot: 1, missions: 1, buy: 1, consume_local_fx: 1, daily: 1, list: 1, hall: 1, history: 1, leaderboard: 1, detail: 1, royal_status: 1 };
  function req(type, fields, opts) {
    var s = session(); if (!s) return Promise.resolve({ ok: false, error: 'NO_SESSION' });
    var key = sessionKey(), op = fields && fields.op, timeout = opts && opts.timeout;
    var pre = tokenExpiresSoon(s.access_token) ? refreshToken(false) : Promise.resolve();
    return pre.then(function () {
      if (sessionKey() !== key) return { ok: false, error: 'SESSION_CHANGED' };
      var s1 = session(); if (!s1) return { ok: false, error: 'NO_SESSION' };
      return sendOnce(type, fields, key, s1, timeout).then(function (r) {
        if (sessionKey() !== key) return { ok: false, error: 'SESSION_CHANGED' };
        if (r && (r.error === 'CLOSED' || r.error === 'WS') && RETRY_OPS[op]) return sendOnce(type, fields, key, session() || s1, timeout);
        if (r && r.error === 'AUTH') {
          // expired / rotated token: refresh once (the app's single-flight refresh) and resend the SAME request
          return refreshToken(true).then(function () {
            var s2 = session();
            if (sessionKey() !== key || !s2 || s2.access_token === s1.access_token) return r;
            return sendOnce(type, fields, key, s2, timeout);
          });
        }
        return r;
      });
    }).then(function (r) { return sessionKey() !== key ? { ok: false, error: 'SESSION_CHANGED' } : r; });
  }
  var econ = function (op, f, o) { return req('econ', Object.assign({ op: op, fxCatalogVersion: FX_CATALOG_VERSION }, f || {}), o); };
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
      inventory: inv, fxCatalogVersion: s.fxCatalogVersion, owned: PERMS.filter(function (k) { return inv[k] > 0; }),
      plan: s.plan || null, planUntil: s.planUntil || null, adfree: !!s.adfree,
      missionsRaw: s.missions || null,
      dailyClaimed: (s.ledger || []).some(function (e) { return e.reason === 'daily' && dayKey(e.created_at) === todayCairo; }),
      ledger: (s.ledger || []).map(function (e) { return { name: reasonLabel(e.reason), delta: e.delta, date: String(e.created_at || '').slice(0, 10) }; })
    };
  }
  function errText(e) { return { INSUFFICIENT_COINS: 'رصيدك مش كفاية', ALREADY_OWNED: 'عندك المنتج ده أصلًا', TIER_LOCKED: 'المستوى ده لسه مقفول عليك', MISSION_INCOMPLETE: 'المهمة لسه ما كملتش', NO_STOCK: 'المؤثر خلص — اشترِ قطعة جديدة', NO_SESSION: 'سجّل دخولك الأول', AUTH: 'جلسة الدخول انتهت — سجّل تاني', NOT_OPEN: 'البطولة مش مفتوحة للانضمام', NOT_IN: 'إنت مش مشارك في البطولة', TOO_FEW: 'لازم ينضم لاعبان على الأقل', ALREADY_DRAWN: 'القرعة اتسحبت بالفعل', BAD_SIZE: 'عدد اللاعبين غير متاح', ECONOMY_OFF: 'الاقتصاد مقفول دلوقتي', BILLING_DISABLED: 'الدفع الحقيقي غير مفعّل', RATE_LIMIT: 'طلبات كتير — استنى دقيقة وجرّب تاني', PRODUCT_NOT_ENABLED: 'المنتج ده مش مفعّل لسه', FX_UPDATE_REQUIRED: 'حدّث اللعبة لآخر إصدار عشان تستخدم المتجر', SERVER_EVIDENCE_REQUIRED: 'المكافأة دي بتتأكد من السيرفر', TOURNEY_OFF: 'البطولات مقفولة دلوقتي', TOURNEY_TEMPORARY: 'حصلت مشكلة مؤقتة — جرّب تاني', NOT_FOUND: 'مش موجودة', FULL: 'البطولة كملت', ALREADY_JOINED: 'إنت مشترك أصلًا', NOT_JOINED: 'إنت مش مشترك', BAD_STATE: 'الحالة ما تسمحش دلوقتي', NOT_ORGANIZER: 'المنظم بس يقدر يعمل كده', TIMEOUT: 'الاتصال بطيء — جرّب تاني', WS: 'مفيش اتصال بالسيرفر', CLOSED: 'الاتصال اتقطع — جرّب تاني', SESSION_CHANGED: 'الحساب اتغيّر — جرّب تاني' }[e] || ('حصلت مشكلة: ' + e); }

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
      balance: r.coins, balanceKnown: snapKnown(), level: r.level, xp: r.xp % 100, xpGoal: 100,
      stats: { wins: r.wins, played: r.played, rate: r.played ? Math.round(100 * r.wins / r.played) : 0 },
      effects: CAT.fx.map(function (f) { return { id: f.sku, name: f.name, price: f.price, asset: f.art, kind: 'use', edition:f.edition }; }),
      inventory: Object.assign({},r.inventory), fxCatalogReady: fxCatalogReady(), missions: missions, ledger: r.ledger,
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
      shopEnabled: snapKnown() && fxCatalogReady() && !ui.buying, billingEnabled: false, royalEnabled: false,
      dailyEnabled: lastSnapOk, drawEnabled: lastTourneyOk, tournamentEnabled: lastSnapOk && lastTourneyOk,
      notice: ''
    };
  }

  /* V159 data model.
   * - lastSnapOk: the wallet in memory was confirmed by the server in this session.
   * - snapSrc 'cache': the last server-confirmed wallet of THIS account (localStorage, keyed by uid) shown at once,
   *   refreshed in the background. Never shown for another account; never used for money decisions (the server is).
   * - Every reply is applied only if it still belongs to the current session (sessionKey at send time).
   * - Ordering: a plain wallet read is discarded when any purchase/consume was in flight while it ran or completed
   *   after it was sent — a slow read can never overwrite a newer result; a reconcile read follows instead.
   * - Groups (wallet / missions / tournaments / leaderboard) load on demand, so the coins never wait for the
   *   tournament and leaderboard queries. */
  var lastSnapOk = false, lastTourneyOk = false, activeSessionKey = null, snapSrc = null;
  var mutGen = 0, inflightMut = 0, reconcileTimer = null, groupAt = {}, groupP = {};
  var CACHE_PREFIX = 'khx_wallet_v159:', CACHE_MAX_AGE = 7 * 86400000;
  /* V159 R2 (F2): only a balance the SERVER confirmed in this session is ever shown. The R1 per-account cache
   * (shown dimmed on relaunch) is withdrawn: an old value is still an unconfirmed one. Old cache keys are erased. */
  function snapKnown() { return !!raw && lastSnapOk; }
  try { Object.keys(localStorage).forEach(function (k) { if (k.indexOf(CACHE_PREFIX) === 0) localStorage.removeItem(k); }); } catch (e) {}
  function cacheSave(key, s) {
    return;   // R2: disabled (see snapKnown)
    if (!key || !s) return;
    try { localStorage.setItem(CACHE_PREFIX + key, JSON.stringify({ at: Date.now(), s: { coins: s.coins, royalEligible: s.royalEligible, xp: s.xp, rank: s.rank, played: s.played, wins: s.wins, plan: s.plan, planUntil: s.planUntil, adfree: s.adfree, inventory: s.inventory, fxCatalogVersion: s.fxCatalogVersion } })); } catch (e) {}
  }
  function cacheLoad(key) {
    try { var c = JSON.parse(localStorage.getItem(CACHE_PREFIX + key) || 'null'); if (!c || !c.s || Date.now() - c.at > CACHE_MAX_AGE) return null; return c.s; } catch (e) { return null; }
  }
  function reconcileAuth() {
    var key = sessionKey();
    if (activeSessionKey === key) return false;
    activeSessionKey = key;
    if (!(link && link.key === '__warm__')) linkDrop('SESSION_CHANGED');   // the old account's socket and replies die here (an unused warm socket is kept for the new account)
    raw = null; pendingMissions = null; tnyList = []; tnyHistory = []; tnyHall = null; lbRows = []; tnyDetail = null;
    lastSnapOk = false; lastTourneyOk = false; lastLevel = null; ui.tournamentId = null; snapSrc = null;
    ui.buyIntent = null; ui.buyEvent = null; ui.buying = false; groupAt = {}; groupP = {};
    mutGen++; inflightMut = 0; clearTimeout(reconcileTimer); reconcileTimer = null; clearTimeout(pendTimer); pendTimer = null;
    paintChip();
    return true;
  }
  // Server-confirmed snapshot from a purchase / consume / reward reply: newest truth for this account.
  function applyMutation(snapshot, key) {
    if (key !== sessionKey() || key !== activeSessionKey) return false;
    var next = normalize(snapshot); if (!next) return false;
    if (raw && raw.missionsRaw) next.missionsRaw = raw.missionsRaw;
    mutGen++; raw = next; lastSnapOk = true; snapSrc = 'server'; groupAt.wallet = Date.now();
    cacheSave(key, snapshot); paintChip(); resolvePending(snapshot, key); return true;
  }
  function mutationStart() { inflightMut++; }
  // V159 R2: a mutation whose reply carried the server snapshot needs no follow-up read (it spent the read budget
  // for nothing); a read follows only after a failure, a timeout, an echo without snapshot, or overlapping mutations.
  function mutationEnd(r) { inflightMut = Math.max(0, inflightMut - 1); if (!(r && r.ok && r.snapshot) || inflightMut > 0 || reconcileTimer) scheduleReconcile(900); }
  function scheduleReconcile(ms) {
    clearTimeout(reconcileTimer);
    reconcileTimer = setTimeout(function () { reconcileTimer = null; if (inflightMut > 0) { scheduleReconcile(600); return; } loadGroup('wallet', true).then(afterBackground); }, ms || 900);
  }
  function afterBackground() { paintChip(); if (view) setSt({}); renderPaidPicker(); }
  function readWallet(key) {
    var gen = mutGen, busyAtSend = inflightMut > 0;
    return econ('snapshot').then(function (r) {
      if (key !== sessionKey() || key !== activeSessionKey) return { ok: false, error: 'SESSION_CHANGED' };
      if (!r.ok) { if (!raw || snapSrc !== 'server') lastSnapOk = false; return r; }
      if (busyAtSend || inflightMut > 0 || gen !== mutGen) { scheduleReconcile(600); return { ok: true, stale: true }; }
      var next = normalize(r.snapshot); if (!next) return { ok: false, error: 'BAD_SNAPSHOT' };
      if (raw && raw.missionsRaw) next.missionsRaw = raw.missionsRaw;
      raw = next; lastSnapOk = true; snapSrc = 'server'; cacheSave(key, r.snapshot); paintChip(); resolvePending(r.snapshot, key);
      return r;
    });
  }
  var GROUP_TTL = { wallet: 15000, missions: 30000, tny: 15000, lb: 60000 };
  function loadGroup(g, force) {
    var key = sessionKey();
    if (!key) return Promise.resolve({ ok: false, error: 'NO_SESSION' });
    if (groupP[g] && groupP[g].key === key) return groupP[g].p;
    if (!force && groupAt[g] && Date.now() - groupAt[g] < GROUP_TTL[g]) return Promise.resolve({ ok: true, fresh: true });
    var p;
    if (g === 'wallet') p = readWallet(key);
    else if (g === 'missions') p = econ('missions').then(function (r) { if (key === sessionKey() && r.ok) { if (raw) raw.missionsRaw = r.missions; else pendingMissions = r.missions; } return r; });
    else if (g === 'tny') p = Promise.all([tny('list'), tny('hall'), tny('history')]).then(function (rs) {
      if (key !== sessionKey()) return { ok: false, error: 'SESSION_CHANGED' };
      lastTourneyOk = !!rs[0].ok; if (rs[0].ok) tnyList = rs[0].tournaments || []; if (rs[1].ok) tnyHall = rs[1].champions || []; if (rs[2].ok) tnyHistory = rs[2].tournaments || [];
      return rs[0];
    });
    else p = tny('leaderboard').then(function (r) { if (key === sessionKey() && r.ok) lbRows = r.rows || []; return r; });
    var entry = { key: key, p: null };
    entry.p = p.then(function (r) { if (key === sessionKey() && r && r.ok) groupAt[g] = Date.now(); return r; }, function () { return { ok: false, error: 'WS' }; })
      .then(function (r) { if (groupP[g] === entry) delete groupP[g]; return r; });
    groupP[g] = entry; return entry.p;
  }
  var pendingMissions = null;
  /* V159 R2 (F3): every money operation is written to localStorage BEFORE it is sent, keyed by environment +
   * account, with its event id. Its outcome is then learned from the SERVER only: the reply, or — after a lost
   * reply, airplane mode or an app restart — an idempotent re-send of the SAME event id, whose reply is the
   * authoritative outcome (already executed -> the original result; never executed -> it executes exactly
   * once). A ledger row in a snapshot CONFIRMS a purchase, but its absence proves nothing: kh_econ_snapshot
   * returns only the last 30 ledger rows. An operation whose outcome stays unknown is kept pending
   * («قيد التحقق») — never declared unexecuted, never given a new event id. Nothing is debited/credited
   * locally. Once resolved, a new tap is a new purchase. */
  var ENV_ID = (function () { try { return new URL(WS_URL).host; } catch (e) { return 'ws'; } })();
  var PEND_PREFIX = 'khx_pending_v159r2:', pendTimer = null, PAGE_ID = Math.random().toString(36).slice(2);
  function pendStoreKey(key) { return PEND_PREFIX + ENV_ID + ':' + (key || sessionKey()); }
  // The in-memory mirror is authoritative for this page: a failed localStorage write (quota, private mode)
  // must not silently lose a pending operation — it stays recoverable for the session, and the failure is
  // flagged for QA. The persisted copy (capped at 20) is what survives an app restart.
  var pendMem = {}, pendPersistFailed = false, pendWarned = false;
  // A2 closure: ids this page has definitively resolved and dropped (pendGone), and ids of buy
  // operations that reached a CERTAIN outcome in this page (pendRetired). pendGone stops another
  // tab's stale copy from resurrecting a resolved operation through the union save below;
  // pendRetired forces the store/card to mint a FRESH event id for the next intentional purchase
  // (A3) instead of re-presenting an already-settled one. The persisted list is never truncated:
  // every unresolved operation is written out in full.
  var pendGone = {}, pendRetired = {};
  function pendList(key) { var sk = pendStoreKey(key), mem = pendMem[sk] || null, stored = null;
    try { var a = JSON.parse(localStorage.getItem(sk) || '[]'); if (Array.isArray(a)) stored = a; } catch (e) {}
    if (!mem && !stored) return [];
    // Merge memory with storage on every read: an operation written by another tab (or restored
    // before this page first looked) is seen live, not only after a reload. This page's drops
    // (pendGone) stay dropped.
    var gone = pendGone[sk] || {}, byId = {};
    (stored || []).forEach(function (x) { if (x && x.id && !gone[x.id]) byId[x.id] = x; });
    (mem || []).forEach(function (x) { if (x && x.id && !gone[x.id]) byId[x.id] = x; });
    var merged = Object.keys(byId).map(function (id) { return byId[id]; });
    pendMem[sk] = merged.slice(); return merged; }
  function pendSave(list, key) { var sk = pendStoreKey(key), gone = pendGone[sk] || {}, now = Date.now(), stored = [];
    Object.keys(gone).forEach(function (id) { if (now - gone[id] > 3600000) delete gone[id]; });
    try { var a = JSON.parse(localStorage.getItem(sk) || '[]'); if (Array.isArray(a)) stored = a; } catch (e) {}
    var byId = {};
    stored.forEach(function (x) { if (x && x.id && !gone[x.id]) byId[x.id] = x; });
    list.forEach(function (x) { if (x && x.id && !gone[x.id]) byId[x.id] = x; });
    var merged = Object.keys(byId).map(function (id) { return byId[id]; });
    pendMem[sk] = merged.slice();
    try { if (merged.length) { localStorage.setItem(sk, JSON.stringify(merged)); pendPersistFailed = false; } else localStorage.removeItem(sk); }
    catch (e) { pendPersistFailed = true; if (!pendWarned) { pendWarned = true; try { toast('تنبيه: مش قادر أحفظ العمليات المعلقة على الجهاز — لو قفلت اللعبة دلوقتي ممكن ما تتسترجعش'); } catch (x) {} } }
    return merged; }
  // Review fix (2026-12-15): while the persist-failure flag is set, a purchase gate re-probes storage
  // with a real write under the pending-key prefix: storage that recovered clears the flag and the
  // purchase proceeds; storage still broken keeps the block. (With an empty pending list pendSave
  // never runs again, so without this probe the flag could outlive a transient failure.)
  function pendStorageBlocked(key) { if (!pendPersistFailed) return false; try { var pk = pendStoreKey(key) + 'p'; localStorage.setItem(pk, '1'); localStorage.removeItem(pk); pendPersistFailed = false; } catch (e) {} return pendPersistFailed; }
  function pendAdd(e, key) { var sk = pendStoreKey(key); if (pendGone[sk]) delete pendGone[sk][e.id]; var l = pendList(key).filter(function (x) { return x.id !== e.id; }); e.at = e.at || Date.now(); e.page = PAGE_ID;   // 'inflight' only counts inside the page that sent it
    l.push(e); pendSave(l, key); }
  function pendDrop(id, key) { var sk = pendStoreKey(key), op = pendList(key).filter(function (x) { return x.id === id; })[0];
    (pendGone[sk] = pendGone[sk] || {})[id] = Date.now(); if (op && op.kind === 'buy') pendRetired[id] = Date.now();
    pendSave(pendList(key).filter(function (x) { return x.id !== id; }), key); }
  function pendFind(kind, sku, qty, key) { return pendList(key).filter(function (x) { return x.kind === kind && x.sku === sku && (qty == null || x.qty === qty); })[0] || null; }
  // Errors after which the server certainly did NOT execute the operation.
  var NOT_EXECUTED = { RATE_LIMIT: 1, INSUFFICIENT_COINS: 1, NO_STOCK: 1, BAD_BUY: 1, BAD_EVENT: 1, PRODUCT_NOT_ENABLED: 1, FX_UPDATE_REQUIRED: 1, NOT_CONSUMABLE: 1, ECONOMY_OFF: 1, NO_SESSION: 1, EVENT_CONFLICT: 1, BAD_SKU: 1 };
  function pendSettle(id, r, key) { if (r && (r.ok || NOT_EXECUTED[r.error])) pendDrop(id, key); }
  // Settle a finished BUY send. The record is dropped only on a CERTAIN outcome: a first send refused with
  // RATE_LIMIT certainly never executed, but the same refusal on a REUSED event id proves nothing about the
  // original execution — the operation then stays pending for authoritative resolution (pendResolveBuy).
  function pendAfterReply(e, r, key, reused) {
    if (r && (r.ok || (NOT_EXECUTED[r.error] && !(reused && r.error === 'RATE_LIMIT')))) { pendDrop(e.id, key); return; }
    pendAdd({ id: e.id, kind: e.kind, sku: e.sku, qty: e.qty, at: e.at, inflight: false }, key);
  }
  function pendStampTry(e, key) { var l = pendList(key); for (var i = 0; i < l.length; i++) if (l[i].id === e.id) l[i].lastTry = Date.now(); pendSave(l, key); e.lastTry = Date.now(); }
  // P0 + A1: the authoritative resolution of an unresolved buy. Re-sending the SAME event id is
  // answered idempotently by the server: an event that executed (or is in flight) is billed to the
  // read budget, an event that never executed is billed as a new money operation — either way the
  // reply is the truth: ok = it executed (now or before, charged exactly once); a certain-refusal
  // error = it never executed; anything else (timeout, dropped socket, RATE_LIMIT) = still unknown,
  // so the operation stays pending. An offline intent therefore may execute when the connection
  // returns; the player is told so at creation time and confirmed here when it lands.
  function pendResolveBuy(e, key) {
    mutationStart();
    econ('buy', { sku: e.sku, qty: e.qty, event: e.id }, { timeout: 12000 }).then(function (r) {
      mutationEnd(r);
      if (key !== sessionKey()) return;
      if (r.ok) {
        pendDrop(e.id, key);
        if (r.snapshot) applyMutation(r.snapshot, key);
        try { toast('اتأكد شراء ' + fxName(e.sku) + ' ×' + e.qty + ' ✓'); } catch (x) {}
        if (view) setSt({ notice: 'اتأكد شراء ' + fxName(e.sku) + ' ×' + e.qty + ' ✓' });
      } else if (r.error && NOT_EXECUTED[r.error] && r.error !== 'RATE_LIMIT') {
        pendDrop(e.id, key);
        try { toast('شراء ' + fxName(e.sku) + ' ما تمّش — ما اتخصمش منك حاجة'); } catch (x) {}
        if (view) setSt({ notice: 'شراء ' + fxName(e.sku) + ' ما تمّش — ما اتخصمش منك حاجة' });
      } else scheduleReconcile(1500);
    });
  }
  function fxName(sku) { var f = CAT.fx.filter(function (x) { return x.sku === sku; })[0]; return f ? f.name : sku; }
  // Resolve open operations against a server-confirmed snapshot of THIS account. A buy found in the
  // snapshot ledger is confirmed; a buy NOT found there is NOT thereby unexecuted (the ledger is only the
  // last 30 rows) — it is resolved authoritatively by pendResolveBuy, throttled per operation.
  function resolvePending(snapshot, key) {
    var list = pendList(key); if (!list.length || !snapshot) return;
    var led = Array.isArray(snapshot.ledger) ? snapshot.ledger : [], now = Date.now(), keep = [], msgs = [], resolving = [];
    list.forEach(function (e) {
      if (e.kind === 'buy') {
        var hit = led.some(function (l) { return l && typeof l.event === 'string' && l.event.indexOf(':buy:buy:' + e.id) > 0; });
        if (hit) msgs.push('اتأكد شراء ' + fxName(e.sku) + ' ×' + e.qty + ' ✓');
        else { keep.push(e); if (!(e.inflight && e.page === PAGE_ID) && (e.page !== PAGE_ID || !e.lastTry || now - e.lastTry > 15000)) resolving.push(e); }
      } else if (now - e.at > 15000 && !(e.inflight && e.page === PAGE_ID)) msgs.push('اتحدّث رصيد ' + fxName(e.sku) + ' من السيرفر');   // FX use: the inventory in the snapshot is the truth
      else keep.push(e);
    });
    var sk2 = pendStoreKey(key);
    list.forEach(function (e) { if (keep.indexOf(e) < 0) { (pendGone[sk2] = pendGone[sk2] || {})[e.id] = Date.now(); if (e.kind === 'buy') pendRetired[e.id] = Date.now(); } });
    pendSave(keep, key);
    if (msgs.length) { try { toast(msgs.join(' — ')); } catch (e) {} if (view) setSt({ notice: msgs.join(' — ') }); }
    resolving.forEach(function (e) { pendStampTry(e, key); pendResolveBuy(e, key); });
    clearTimeout(pendTimer); pendTimer = null;
    if (keep.length) pendTimer = setTimeout(function () { if (key === sessionKey()) loadGroup('wallet', true).then(afterBackground); }, 16000);
  }
  function pendingSummary(key) { return pendList(key).map(function (e) { return { kind: e.kind, sku: e.sku, qty: e.qty, ageMs: Date.now() - e.at }; }); }
  function groupsFor(route) {
    route = route || 'store';
    var g = [];
    if (/^(missions|home-additions|achievements|profile)/.test(route)) g.push('missions');
    if (/^(tournament-|hall-of-fame|royal)/.test(route)) g.push('tny');
    if (/^(leaderboard|royal-season|hall-of-fame|profile)/.test(route)) g.push('lb');
    return g;
  }
  // Wallet first (paints the coins as soon as it lands), then what the screen needs; the rest idles in later.
  function refreshForRoute(route, force, onEach) {
    reconcileAuth();
    var key = sessionKey();
    if (!key) return Promise.resolve({ ok: false, error: 'NO_SESSION' });
    var w = loadGroup('wallet', force).then(function (r) { if (pendingMissions && raw) { raw.missionsRaw = pendingMissions; pendingMissions = null; } if (onEach) onEach('wallet'); return r; });
    var need = groupsFor(route).map(function (g) { return loadGroup(g, force).then(function () { if (pendingMissions && raw) { raw.missionsRaw = pendingMissions; pendingMissions = null; } if (onEach) onEach(g); }); });
    return Promise.all([w].concat(need)).then(function (rs) { return rs[0]; });
  }
  function refreshAll() {   // KHX.refresh(): everything, wallet first
    var r = refreshForRoute('store', true);
    ['missions', 'tny', 'lb'].forEach(function (g) { loadGroup(g, true); });
    return r;
  }
  function refreshDetail() {
    if (!ui.tournamentId) return Promise.resolve();
    var id=ui.tournamentId,key=sessionKey();return tny('detail', { id: id }).then(function (r) { if (id===ui.tournamentId&&key===sessionKey()) tnyDetail=r.ok&&r.tournament?Object.assign({},r.tournament,{_selectedId:id}):null; });
  }
  function setSt(patch) { if (view) { builtForRoute = view._route || 'store'; view.setState(Object.assign(buildState(view._route || 'store'), patch || {})); } }
  function refreshView(route, notice, force) {
    var target=view,ticket=openTicket,key=sessionKey(),startRoute=view&&view._route;
    return refreshForRoute(route || (view && view._route), force !== false).then(function () { return refreshDetail(); }).then(function () {
      if (!view || target!==view || ticket!==openTicket || key!==sessionKey()) return;
      var st = buildState((view._route===startRoute?route:view._route) || view._route || 'store');
      if (notice) st.notice = notice;
      else if (!snapKnown() && session()) st.notice = 'الاتصال اتقطع — البيانات مش محدثة';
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
    closeEffectPreview();
    reconcileAuth();
    var h = extHost(), ticket = ++openTicket;
    if (view) { view.destroy(); view = null; }
    h.style.display = 'flex';
    var st = buildState(route || 'store');
    st.notice = !session() ? 'سجّل دخول بحسابك عشان تستخدم المتجر والمحفظة والبطولات' : snapKnown() ? '' : 'جاري تحديث بيانات الحساب…';
    builtForRoute = st.route;
    view = window.KHVisual.mount(h, { state: st, assetBase: ASSET_BASE, onAction: onAction, onRender: function (s) {
      if (!view) return;
      view._route = s.route;
      paintActualProfile(h);
      if ((s.route === 'tournament-list' || s.route === 'tournament-history') && builtForRoute !== s.route) { builtForRoute = s.route; setSt({}); }
    } });
    view._route = st.route; paintActualProfile(h);
    refreshForRoute(st.route, false, function () { if (view && ticket === openTicket) setSt({}); }).then(function (r) {
      if (!view || ticket !== openTicket) return;
      var currentRoute = view._route || st.route;
      if (currentRoute === 'tournament-overview' && !ui.tournamentId) {
        var selected = tnyList.find(function(t){return t.kind === 'prince';}) || tnyList[0];
        if (selected) {ui.tournamentId=selected.id;}
      }
      if (currentRoute.indexOf('tournament-')===0 && ui.tournamentId) refreshDetail().then(function(){if(view&&ticket===openTicket&&view._route.indexOf('tournament-')===0)setSt({});});
      setSt({ notice: !session() ? st.notice : (!r.ok && !snapKnown()) ? errText(r.error) : '' });
      // idle-load the other groups so moving between screens never waits
      setTimeout(function () { if (view && ticket === openTicket) ['missions', 'tny', 'lb'].forEach(function (g) { loadGroup(g, false).then(function () { if (view && ticket === openTicket && groupsFor(view._route).indexOf(g) >= 0) setSt({}); }); }); }, 400);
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
  function closeExt() { closeEffectPreview(); ++openTicket; if (ui.royalQueued) { ui.royalQueued = false; clearTimeout(royalPoll); tny('royal_cancel'); } if (view) { view.destroy(); view = null; } var h = $('#khxHost'); if (h) h.style.display = 'none'; }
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
    var resultSkin = skinNow(), themedResult = resultSkin !== 'cafe';
    var image = document.createElement('img'); image.className = 'khx-native-illustration';
    image.alt = route === 'match-win' ? 'كسبت الماتش!' : 'الماتش خلص';
    image.onload = function () { if (!image.isConnected) return; panel.classList.add('khx-native-result'); if (!themedResult) title.classList.add('khx-native-hide-title'); };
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
    image.src = ASSET_BASE + (themedResult ? 'theme-assets/' + resultSkin + '/frog.webp' : 'locked/' + route + '.webp');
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
      case 'effect-preview': openEffectPreview(value); return;
      case 'product':
        ui.selectedEffect = value; ui.quantity = 1;
        if (view) view.navigate('effect-detail');
        setSt({ selectedEffect: value, quantity: 1, purchaseQuote: quoteFor(value, 1) }); return;
      case 'close-effect': setSt({ previewEffect: null }); return;
      case 'field': if (value && value.key) { ui.form[value.key] = value.value; } return;
      case 'tour-size': ui.form.size = Number(value) || 8; setSt({ form: ui.form }); return;
      case 'tour-vis': ui.form.visibility = value; setSt({ form: ui.form }); return;
      case 'purchase': guard(function (done) {
        if(!fxCatalogReady()){done();setSt({notice:errText('FX_UPDATE_REQUIRED')});return;}
        var intent = ui.selectedEffect + ':' + ui.quantity, open = pendFind('buy', ui.selectedEffect, ui.quantity);
        if (!open && pendStorageBlocked(sessionKey())) { done(); setSt({ notice: 'التخزين مش متاح على الجهاز — وقّفت الشراء الجديد لحد ما التخزين يرجع، عشان ما تضيعش عملية معلقة' }); return; }
        if (!open && pendList(sessionKey()).length >= 20) { done(); setSt({ notice: 'عندك عمليات معلقة كتير لسه ما اتحسمتش — استنى لما تتأكد وحاول تاني' }); return; }
        if (open) { ui.buyIntent = intent; ui.buyEvent = open.id; }   // R2: the same unresolved purchase -> same event id
        else if (ui.buyIntent !== intent || !ui.buyEvent || pendRetired[ui.buyEvent]) { ui.buyIntent = intent; ui.buyEvent = eventId(); }   // A3: a settled event is retired — a fresh tap is a fresh purchase
        var bkey = sessionKey(), bticket = openTicket, bev = ui.buyEvent;
        var bsku = ui.selectedEffect, bqty = ui.quantity, reused = !!open;
        pendAdd({ id: bev, kind: 'buy', sku: bsku, qty: bqty, at: open && open.at, inflight: true }, bkey);
        ui.buying = true; setSt({ notice: 'جاري تأكيد الشراء…' });   // V159: instant feedback; the button is disabled (shopEnabled=false)
        mutationStart();
        econ('buy', { sku: ui.selectedEffect, qty: ui.quantity, event: ui.buyEvent }, { timeout: 12000 }).then(function (r) {
          done(); ui.buying = false; mutationEnd(r);
          pendAfterReply({ id: bev, kind: 'buy', sku: bsku, qty: bqty, at: (pendFind('buy', bsku, bqty, bkey) || {}).at }, r, bkey, reused);
          if (bkey !== sessionKey()) return;
          if (!r.ok && !NOT_EXECUTED[r.error]) { setSt({ notice: 'الشراء قيد التحقق — انقطع الاتصال أثناء الشراء؛ العملية محفوظة وهتتحسم تلقائيًا أول ما الاتصال يرجع (خصم مرة واحدة بس، ومفيش خصم مكرر لو ضغطت تاني)' }); scheduleReconcile(1500); return; }
          if (r.ok && applyMutation(r.snapshot, bkey)) {
            ui.buyIntent = null; ui.buyEvent = null;
            if (view && bticket === openTicket) { var st = buildState('inventory'); st.notice = reused ? 'اتأكد الشراء السابق ✓ (ما اتخصمش مرتين) — اضغط شراء تاني لو عايز كمية كمان' : 'تم الشراء ✓ — جرّب المؤثر مجانًا هنا'; view.setState(st); }
            renderPaidPicker();
          }
          else setSt({ notice: errText(r.error) });
        });
      }); return;
      case 'daily': guard(function (done) {
        var dkey = sessionKey(); setSt({ notice: 'جاري الاستلام…' }); mutationStart();
        econ('daily').then(function (r) { done(); mutationEnd(r); if (dkey !== sessionKey()) return; if (r.ok && applyMutation(r.snapshot, dkey)) { setSt({ notice: 'استلمت المكافأة اليومية +20' }); loadGroup('missions', true).then(function () { if (view) setSt({ notice: 'استلمت المكافأة اليومية +20' }); }); } else setSt({ notice: errText(r.error) }); });
      }); return;
      case 'mission': guard(function (done) {
        var m = MISSIONS.find(function(m){return m[0]===value;}) || (/^\d+$/.test(String(value)) ? MISSIONS[Number(value)] : null); if (!m) { done(); return; }
        var mkey = sessionKey(); setSt({ notice: 'جاري الاستلام…' }); mutationStart();
        econ('mission', { mission: m[0] }).then(function (r) { done(); mutationEnd(r); if (mkey !== sessionKey()) return; if (r.ok && applyMutation(r.snapshot, mkey)) { loadGroup('missions', true).then(function () { if (view) setSt({ notice: 'مبروك! مكافأة المهمة اتضافت' }); }); } else setSt({ notice: errText(r.error) }); });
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
        if(!lastTourneyOk){done();setSt({notice:'الغرف الملكية غير مفعّلة حاليًا'});return;}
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
      case 'tutorial-next': closeExt(); if(typeof window.tutStart==='function')window.tutStart(); return;
      case 'native': {
        closeExt();
        var nativeIds={cpu:'#playCpuBtn',online:'#onlineBtn',friends:'#homeFriendsNavBtn',settings:'#homeGearBtn',invites:'#homeNotifInvites','friends-requests':'#homeNotifFriends',profile:'#homeProfileBtn'};
        var n=nativeIds[value]&&$(nativeIds[value]);if(n&&!n.disabled)n.click();return;
      }
      default: refreshView(route, null, false); return;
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
      var text = snapKnown() ? Number(raw.coins || 0).toLocaleString('en') : '—';
      chip.dataset.src = !snapKnown() ? '' : lastSnapOk ? 'server' : 'cache';
      chip.style.opacity = chip.dataset.src === 'cache' ? '0.6' : '';   // R2: a cached value is shown dimmed until the server confirms it
      chip.title = chip.dataset.src === 'cache' ? 'آخر رصيد مؤكد — جاري التحديث' : '';   // V159: cached = last server-confirmed value of this account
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


  /* v148: a free, isolated animated shop preview and server-confirmed use. */
  var previewLayer = null, previewTimer = null, fxPending = null;
  function effect(sku) { return CAT.fx.find(function(f){return f.sku===sku;}); }
  function fxCatalogReady(){return !!raw && raw.fxCatalogVersion===FX_CATALOG_VERSION;}
  function renderSku(sku){var f=effect(sku);return f&&f.renderSku||sku;}
  function wireFxName(sku){return sku==='chicken'?'chickenfly':sku;}
  function stock(sku){return snapKnown()&&fxCatalogReady()?Math.max(0,Number(raw.inventory[sku])||0):null;}
  function eventId(){return window.crypto&&crypto.randomUUID?crypto.randomUUID():'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,function(c){var n=Math.random()*16|0;return (c==='x'?n:n&3|8).toString(16);});}
  /* v149 premium compositor. One render path for shop preview and confirmed match echoes.
   * The approved transparent catalog sprites are animated with per-SKU particles,
   * table-sized paths, impact rings and sound; no game state is changed. */
  var fxImages={}, fxScenes=new WeakMap();
  var fxStyles={
    dragon:{c:['#49e7a4','#ffd88b','#ff6826'],ms:3400,hit:.64,count:42,sound:['sfxRoar','sfxFireHiss']},
    wave:{c:['#2dc5fa','#e5fcff','#1a7dbe'],ms:2600,hit:.58,count:38,sound:['sfxWhoosh','sfxSplash']},
    bomb:{c:['#ffb43c','#fff5bb','#687582'],ms:2350,hit:.55,count:46,sound:['sfxWhoosh','sfxBoom']},
    punch:{c:['#ffb738','#fff6d5','#f75d35'],ms:1500,hit:.51,count:26,sound:['sfxWhoosh','sfxPunchSnd']},
    freeze:{c:['#adf1ff','#ffffff','#4cc6ef'],ms:2400,hit:.50,count:34,sound:['sfxFreezeSnd','sfxCrack']},
    chicken:{c:['#fff2cc','#f6b94c','#fff'],ms:2300,hit:.64,count:24,sound:['sfxWhoosh','sfxPlop']},
    tomato:{c:['#ff3434','#fdb66b','#72cc55'],ms:1650,hit:.54,count:28,sound:['sfxWhoosh','sfxSplat']},
    hearts:{c:['#ff65a6','#ffd4ed','#fb316d'],ms:2200,hit:.58,count:28,sound:['sfxWhoosh','sfxSparkle']},
    laugh:{c:['#ffd46b','#fff0ae','#ff9c3c'],ms:2150,hit:.48,count:24,sound:['sfxWhoosh','premiumLaugh']},
    shock:{c:['#fffbd6','#cfb1ff','#7dbbff'],ms:1800,hit:.48,count:28,sound:['sfxWhoosh','sfxCrack']}
  };
  function fxImage(sku){if(!fxImages[sku]){var im=new Image();im.src=ASSET_BASE+effect(sku).art+'.webp';fxImages[sku]=im;}return fxImages[sku];}
  function fxSound(n){try{if(n==='premiumLaugh'&&window.fxSndOk&&window.fxSndOk()&&window.audioCtx&&window.tone){var t=window.audioCtx.currentTime;[330,305,360,285,245].forEach(function(f,i){window.tone(f,f*.68,t+i*.14,.12,'triangle',.08);if(window.noiseHit)window.noiseHit(t+i*.14,.075,950,620,.032);});}else if(typeof window[n]==='function')window[n]();}catch(e){}}
  function playEffectArt(host,sku,from,to,table){
    var f=effect(sku),style=fxStyles[sku];if(!f||!style||!host||!from||!to)return false;
    var prev=fxScenes.get(host);if(prev)prev();
    var h=host.getBoundingClientRect(),a=from.getBoundingClientRect(),b=to.getBoundingClientRect();
    if(!h.width||!h.height||!b.width||!b.height)return false;
    var x=a.left+a.width/2-h.left,y=a.top+a.height/2-h.top,tx=b.left+b.width/2-h.left,ty=b.top+b.height/2-h.top;
    var tb=(table||host).getBoundingClientRect(),cx=tb.left+tb.width/2-h.left,cy=tb.top+tb.height/2-h.top;
    var scene=document.createElement('canvas');scene.className='kh-premium-canvas';scene.setAttribute('aria-hidden','true');host.appendChild(scene);
    var ctx=scene.getContext('2d');if(!ctx){scene.remove();return false;}
    var reduced=window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches,ms=reduced?450:style.ms;
    var dpr=Math.min(window.devicePixelRatio||1,1.5,Math.sqrt(900000/(h.width*h.height))),w=h.width,H=h.height,U=Math.max(.6,Math.min(1.5,w/375,H/320));
    scene.width=Math.round(w*dpr);scene.height=Math.round(H*dpr);ctx.setTransform(dpr,0,0,dpr,0,0);
    var art=fxImage(sku),start=0,frame=0,hit=false,closed=false,anim=[],live=host.id==='fxLayer',modeRef=window.gameMode,matchRef=window.S,roomRef=window.roomCode;
    var clamp=function(v){return Math.max(0,Math.min(1,v));},lerp=function(a,b,t){return a+(b-a)*t;},ease=function(v){v=clamp(v);return v*v*(3-2*v);};
    var particles=Array.from({length:style.count},function(_,i){return {a:i*2.39996,s:.4+(i%9)/10,r:3+(i%5),color:style.c[i%3],delay:(i%7)*.015};});
    function stop(){if(closed)return;closed=true;cancelAnimationFrame(frame);anim.forEach(function(a){a.cancel();});scene.remove();if(fxScenes.get(host)===stop)fxScenes.delete(host);}
    function glow(px,py,r,c,alpha){ctx.save();ctx.globalAlpha=alpha;var g=ctx.createRadialGradient(px,py,0,px,py,r);g.addColorStop(0,c);g.addColorStop(1,'rgba(0,0,0,0)');ctx.fillStyle=g;ctx.fillRect(px-r,py-r,2*r,2*r);ctx.restore();}
    function ring(px,py,r,col,alpha){ctx.save();ctx.globalAlpha=alpha;ctx.strokeStyle=col;ctx.shadowColor=col;ctx.shadowBlur=13;ctx.lineWidth=3*U;ctx.beginPath();ctx.ellipse(px,py,r,Math.max(2,r*.68),0,0,Math.PI*2);ctx.stroke();ctx.restore();}
    function sprite(px,py,size,angle,opacity,flip){if(!art.complete||!art.naturalWidth)return;ctx.save();ctx.globalAlpha=opacity;ctx.translate(px,py);ctx.rotate(angle);if(flip)ctx.scale(-1,1);ctx.shadowColor=style.c[0];ctx.shadowBlur=13*U;var ratio=art.naturalHeight/art.naturalWidth;ctx.drawImage(art,-size/2,-size*ratio/2,size,size*ratio);ctx.restore();}
    function heart(px,py,r,c,alpha){ctx.save();ctx.globalAlpha=alpha;ctx.fillStyle=c;ctx.translate(px,py);ctx.scale(r/12,r/12);ctx.beginPath();ctx.moveTo(0,5);ctx.bezierCurveTo(-20,-7,-6,-17,0,-7);ctx.bezierCurveTo(6,-17,20,-7,0,5);ctx.fill();ctx.restore();}
    function burst(q){particles.forEach(function(p,i){var f=clamp((q-p.delay)/(1-p.delay));if(f<=0||f>=1)return;var r=(14+f*(sku==='bomb'?160:sku==='wave'?145:105)*p.s)*U,px=tx+Math.cos(p.a)*r,py=ty+Math.sin(p.a)*r*.75+(sku==='chicken'?f*36:0);ctx.save();ctx.globalAlpha=(1-f)*.95;ctx.fillStyle=p.color;ctx.shadowColor=p.color;ctx.shadowBlur=8;if(sku==='hearts'){ctx.restore();heart(px,py,p.r*2.8*U,p.color,1-f);return;}ctx.translate(px,py);ctx.rotate(p.a+f*3);if(sku==='freeze'||sku==='shock'){ctx.fillRect(-p.r,-p.r*2,p.r*1.5,p.r*4);}else if(sku==='chicken'){ctx.beginPath();ctx.ellipse(0,0,p.r*2.8,p.r*.6,0,0,Math.PI*2);ctx.fill();}else{ctx.beginPath();ctx.arc(0,0,p.r*U*(1-f*.4),0,Math.PI*2);ctx.fill();}ctx.restore();});}
    function impact(){if(hit)return;hit=true;fxSound(style.sound[1]);if(reduced)return;var wobble=sku==='wave'||sku==='bomb'||sku==='punch'||sku==='dragon';if(wobble&&table&&table.animate)anim.push(table.animate([{translate:'0px 0px'},{translate:'-4px 2px'},{translate:'4px -2px'},{translate:'-2px 1px'},{translate:'0px 0px'}],{duration:400,easing:'ease-out'}));if(to.animate)anim.push(to.animate([{scale:'1'},{scale:sku==='laugh'?'1.19':'1.09',rotate:'-5deg'},{scale:'1',rotate:'0deg'}],{duration:440}));}
    function tick(now){if(closed||!host.isConnected||!to.isConnected||!scene.isConnected||(live&&(window.gameMode!==modeRef||(modeRef==='cpu'&&window.S!==matchRef)||(modeRef==='online'&&window.roomCode!==roomRef)))){stop();return;}if(!start){start=now;fxSound(style.sound[0]);}var t=clamp((now-start)/ms),f=clamp(t/style.hit),z=clamp((t-style.hit)/(1-style.hit)),size=Math.min(w*.45,142*U),px=lerp(x,tx,ease(f)),py=lerp(y,ty,ease(f))-Math.sin(f*Math.PI)*65*U;
      ctx.clearRect(0,0,w,H);if(reduced){sprite(tx,ty,size,0,1-t,false);if(t>.5)impact();}else{
        if(t<style.hit){if(sku==='dragon'||sku==='chicken'){var theta=Math.atan2((y-cy)/(tb.height*.42||1),(x-cx)/(tb.width*.42||1))+f*Math.PI*2;var orbX=cx+Math.cos(theta)*tb.width*.40,orbY=cy+Math.sin(theta)*tb.height*.38;var mix=ease((f-.78)/.22);px=lerp(orbX,tx,mix);py=lerp(orbY,ty+30*U,mix);size*=sku==='dragon'?1.1:.78;for(var k=1;k<8;k++){var q=theta-k*.17;glow(cx+Math.cos(q)*tb.width*.4,cy+Math.sin(q)*tb.height*.38,19*U,style.c[k%3],.21*(1-k/8));}}
          if(sku==='wave'){var ww=Math.max(50,tb.width*.83),wy=lerp(y,ty,f);ctx.save();ctx.globalAlpha=.73;var grad=ctx.createLinearGradient(0,wy-45*U,0,wy+65*U);grad.addColorStop(0,'#e8ffff');grad.addColorStop(.32,'#2dc5fa');grad.addColorStop(1,'#1a7dbe00');ctx.fillStyle=grad;ctx.beginPath();ctx.moveTo(cx-ww/2,wy+45*U);for(var j=0;j<=16;j++){var xx=cx-ww/2+ww*j/16;ctx.lineTo(xx,wy+Math.sin(j*.75+t*24)*13*U-14*U);}ctx.lineTo(cx+ww/2,wy+65*U);ctx.closePath();ctx.fill();ctx.restore();py=wy;size=Math.min(w*.65,190*U);}
          if(sku==='hearts')for(var j=0;j<8;j++){var v=clamp(f-j*.055);heart(lerp(x,tx,v)+Math.sin(j*2+v*7)*25*U,lerp(y,ty,v)-Math.sin(v*Math.PI)*55*U,9*U,style.c[j%3],.85);}
          glow(px,py,size*.73,style.c[0],.28);sprite(px,py,size*(.65+.35*Math.sin(f*Math.PI/2)),sku==='bomb'?f*Math.PI*2:sku==='tomato'?f*3:sku==='laugh'?Math.sin(f*22)*.12:0,Math.min(1,t*12),px>tx);
        }
        if(t>=style.hit){impact();glow(tx,ty,(36+z*100)*U,style.c[0],(1-z)*.63);ring(tx,ty,(12+z*116)*U,style.c[1],(1-z)*.88);if(z>.10)ring(tx,ty,(10+(z-.10)*105)*U,style.c[0],(1-z)*.45);burst(z);
          if(sku==='dragon'&&z<.54){var fx=tx+Math.min(90,tb.width*.22)*U,fy=ty+56*U;sprite(fx,fy,size*.95,-.2,1-z,true);for(var i=0;i<18;i++){var k=(z*3+i*.071)%1;glow(lerp(fx-20,tx,k)+Math.sin(i*2.4)*14*U*k,lerp(fy-10,ty,k), (12+k*22)*U,style.c[i%3],(1-z)*.60);}}
          if(sku==='freeze'&&z<.86){ctx.save();ctx.globalAlpha=.62*(1-z);ctx.fillStyle='#b7f6ff';ctx.strokeStyle='#fff';ctx.lineWidth=2;ctx.shadowColor='#6ef4ff';ctx.shadowBlur=12;ctx.beginPath();for(var j=0;j<12;j++){var angle=j*Math.PI/6,rr=(b.width*.61+((j%2)*12))*U;ctx.lineTo(tx+Math.cos(angle)*rr,ty+Math.sin(angle)*rr);}ctx.closePath();ctx.fill();ctx.stroke();for(var j=0;j<6;j++){ctx.beginPath();ctx.moveTo(tx,ty);ctx.lineTo(tx+Math.cos(j*1.7)*b.width*.6,ty+Math.sin(j*1.7)*b.height*.6);ctx.stroke();}ctx.restore();}
          if(sku==='shock'&&z<.65){ctx.save();ctx.strokeStyle=style.c[0];ctx.shadowColor=style.c[2];ctx.shadowBlur=15;ctx.lineWidth=3*U;for(var j=0;j<4;j++){ctx.beginPath();ctx.moveTo(tx,ty);for(var i=1;i<6;i++){var angle=j*1.57;ctx.lineTo(tx+Math.cos(angle)*i*15*U+Math.sin(i*5+j+t*25)*9*U,ty+Math.sin(angle)*i*15*U+Math.cos(i*4+t*22)*9*U);}ctx.stroke();}ctx.restore();}
          if(sku==='laugh'||sku==='chicken'||sku==='punch')sprite(tx,ty-13*U,size*(1.04+Math.sin(z*18)*.08),Math.sin(z*16)*.1,(1-z)*.92,false);
        }
      }if(t<1)frame=requestAnimationFrame(safeTick);else stop();}
    function safeTick(now){try{tick(now);}catch(e){stop();console.warn('KH premium effect:',sku,e);}}
    fxScenes.set(host,stop);frame=requestAnimationFrame(safeTick);return true;
  }
  function closeEffectPreview(){
    clearTimeout(previewTimer);previewTimer=null;
    if(previewLayer){var fx=previewLayer.querySelector('.kh-preview-fx'),stop=fx&&fxScenes.get(fx);if(stop)stop();previewLayer.remove();previewLayer=null;}
  }
  function openEffectPreview(sku){
    try{window.ensureAudio();}catch(e){}
    var f=effect(sku);if(!f)return;fxImage(sku);closeEffectPreview();
    var host=document.createElement('div');host.id='khEffectPreview';host.className='kh-effect-preview';host.setAttribute('role','dialog');host.setAttribute('aria-modal','true');host.setAttribute('aria-label','معاينة '+f.name);
    host.innerHTML='<div class="kh-preview-panel"><header><b></b><button type="button" class="kh-preview-close" aria-label="إغلاق">×</button></header><p>تجربة مجانية — لا تخصم كوينز ولا تستهلك أي قطعة</p><div class="kh-preview-table"><div class="kh-preview-opponent">👤<small>الخصم</small></div><div class="kh-preview-cards">♠ ♦ ♣</div><div class="kh-preview-me">👤<small>أنت</small></div><div class="kh-preview-fx"></div></div><p class="kh-preview-stock"></p><div class="kh-preview-buttons"><button type="button" class="kh-preview-again">▶ جرّب تاني</button><button type="button" class="kh-preview-done">رجوع</button></div></div>';
    host.querySelector('header b').textContent=f.name;
    var n=stock(sku);host.querySelector('.kh-preview-stock').textContent=(n===null?'':('في مقتنياتك: '+n+' · '))+'داخل المباراة اضغط على صورة الخصم لاستخدام المؤثر.';
    var launch=function(){try{window.ensureAudio();}catch(e){}var fx=host.querySelector('.kh-preview-fx');if(f.edition==='classic'){
      var old=host.querySelector('iframe');if(old)old.remove();
      var frame=document.createElement('iframe');frame.className='kh-classic-frame';frame.title='معاينة المؤثر الأصلي (بدون صوت)';frame.sandbox='allow-scripts';frame.src=new URL('khx/classic-preview.html?fx='+encodeURIComponent(wireFxName(renderSku(sku))),document.baseURI).href;
      host.querySelector('.kh-preview-table').appendChild(frame);
    }else playEffectArt(fx,sku,host.querySelector('.kh-preview-me'),host.querySelector('.kh-preview-opponent'),host.querySelector('.kh-preview-table'));};
    host.querySelector('.kh-preview-close').onclick=closeEffectPreview;host.querySelector('.kh-preview-done').onclick=closeEffectPreview;host.querySelector('.kh-preview-again').onclick=launch;
    host.addEventListener('click',function(e){if(e.target===host)closeEffectPreview();});document.body.appendChild(host);previewLayer=host;host.querySelector('.kh-preview-again').focus();
    previewTimer=setTimeout(launch,160);
  }
  var profileFxLoading=false,profileFxEpoch=0,fxPurchase=null,fxBuyPending=false,fxBuyEvents=new Map(),localFxEvents=new Map(),localFxMatch=null;
  function applyFxSnapshot(snapshot,key){var ok=applyMutation(snapshot,key);if(ok&&view)setSt({});return ok;}
  // V159: background wallet read (deduplicated, ordered); resolves true when the wallet is known for this account.
  function refreshFxStock(force){
    reconcileAuth();
    if(!session())return Promise.resolve(false);
    var key=sessionKey();
    return loadGroup('wallet',force!==false).then(function(r){return key===sessionKey()&&snapKnown()&&!!(r&&r.ok||lastSnapOk);});
  }
  function fxNote(msg){var n=$('#plFxNote');if(n)n.textContent=msg;}
  function fxPrice(f){return quoteFor(f.sku,1).total;}
  function renderPaidPicker(){
    var grid=$('#plFxGrid'),box=$('#plFxBox');if(!grid||!box||box.hidden)return;
    grid.replaceChildren();
    var blocked=profileFxLoading||!session()||!snapKnown()||!fxCatalogReady()||fxBuyPending||!!fxPending;
    CAT.fx.forEach(function(f){
      var n=profileFxLoading?null:stock(f.sku),card=document.createElement('div');card.className='kh-paid-effect';card.dataset.sku=f.sku;if(f.edition)card.dataset.edition=f.edition;
      var send=document.createElement('button');send.type='button';send.className='fx-pick kh-fx-send';send.disabled=blocked||n===null||n<=0;
      send.setAttribute('aria-label','إرسال '+f.name+' للاعب، السعر '+fxPrice(f)+' كوينز، عندك '+(n===null?'غير معروف':n));
      var img=document.createElement('img');img.src=ASSET_BASE+f.art+'.webp';img.alt='';var label=document.createElement('span');label.className='fx-lab';label.textContent=f.name;
      var price=document.createElement('span');price.className='kh-fx-price';price.textContent='🪙 '+fxPrice(f)+' كوينز';
      var qty=document.createElement('small');qty.className='kh-fx-quantity';qty.textContent=(n===null?'عندك: —':'عندك: '+n);
      var act=document.createElement('span');act.className='kh-fx-action';act.textContent=n===null?'جاري التحديث':fxPending&&fxPending.fx===wireFxName(f.sku)?'جاري الإرسال…':n>0?'إرسال':'اشترِ الأول';
      send.append(img,label,price,qty,act);send.onclick=function(){window.fxSend(wireFxName(f.sku));};
      var buy=document.createElement('button');buy.type='button';buy.className='kh-fx-buy';buy.textContent=n>0?'+ شراء':'شراء';
      buy.setAttribute('aria-label','شراء '+f.name);buy.disabled=blocked;buy.onclick=function(){openProfilePurchase(f);};
      card.append(send,buy);grid.appendChild(card);
    });
    var title=box.querySelector('.pl-fx-title');if(title)title.textContent='تفاعلات مجنونة 😜 — الأصلي والسينمائي';
    var old=$('#khFxInventoryLink');if(old)old.remove();
  }
  function closeProfilePurchase(){if(fxBuyPending)return;if(fxPurchase){fxPurchase.remove();fxPurchase=null;}}
  function openProfilePurchase(f){
    if(!f||profileFxLoading||!session()||!snapKnown()||!fxCatalogReady()||fxBuyPending||fxPending)return;closeProfilePurchase();
    var key=sessionKey(),host=document.createElement('div'),qty=1;host.id='khFxPurchase';host.setAttribute('role','dialog');host.setAttribute('aria-modal','true');
    host.innerHTML='<div class="kh-fx-buy-panel"><header><b>شراء مؤثر</b><button type="button" class="kh-fx-buy-close" aria-label="إلغاء">×</button></header><img alt="" class="kh-fx-buy-art"><h3></h3><p class="kh-fx-buy-stock"></p><div class="kh-fx-buy-qty" aria-label="اختيار الكمية"></div><p class="kh-fx-buy-total"></p><p class="kh-fx-buy-balance"></p><div class="kh-fx-buy-actions"><button type="button" class="kh-fx-buy-confirm">تأكيد الشراء</button><button type="button" class="kh-fx-buy-cancel">إلغاء</button></div><p class="kh-fx-buy-status" role="status"></p></div>';
    host.querySelector('h3').textContent=f.name;host.querySelector('.kh-fx-buy-art').src=ASSET_BASE+f.art+'.webp';
    var confirm=host.querySelector('.kh-fx-buy-confirm'),status=host.querySelector('.kh-fx-buy-status'),row=host.querySelector('.kh-fx-buy-qty'),cancel=host.querySelector('.kh-fx-buy-cancel'),x=host.querySelector('.kh-fx-buy-close');
    [1,5,10,25].forEach(function(n){var b=document.createElement('button');b.type='button';b.textContent=n;b.onclick=function(){qty=n;paint();};row.appendChild(b);});
    function paint(){var cost=quoteFor(f.sku,qty).total,balance=snapKnown()?raw.coins:null;host.querySelector('.kh-fx-buy-stock').textContent='المتوفر عندك: '+(stock(f.sku)??'—');host.querySelector('.kh-fx-buy-total').textContent='الإجمالي: '+cost+' كوينز';host.querySelector('.kh-fx-buy-balance').textContent='رصيدك: '+(balance===null?'—':balance+' كوينز');Array.from(row.children).forEach(function(b){b.setAttribute('aria-pressed',String(Number(b.textContent)===qty));b.disabled=fxBuyPending;});confirm.disabled=fxBuyPending||key!==sessionKey()||balance===null||balance<cost;cancel.disabled=x.disabled=fxBuyPending;}
    x.onclick=cancel.onclick=closeProfilePurchase;host.addEventListener('click',function(e){if(e.target===host)closeProfilePurchase();});
    confirm.onclick=function(){
      if(fxBuyPending||key!==sessionKey()||confirm.disabled)return;
      var intent=key+':'+f.sku+':'+qty,open=pendFind('buy',f.sku,qty,key),reused=!!open,memo=fxBuyEvents.get(intent);
      if(memo&&pendRetired[memo]){fxBuyEvents.delete(intent);memo=null;}   // A3: settled event retired — fresh purchase, fresh id
      if(!open&&pendStorageBlocked(key)){status.textContent='التخزين مش متاح على الجهاز — وقّفت الشراء الجديد لحد ما التخزين يرجع، عشان ما تضيعش عملية معلقة';return;}
      if(!open&&pendList(key).length>=20){status.textContent='عندك عمليات معلقة كتير لسه ما اتحسمتش — استنى لما تتأكد وحاول تاني';return;}
      var event=(open&&open.id)||memo||eventId();fxBuyEvents.set(intent,event);fxBuyPending=true;
      pendAdd({id:event,kind:'buy',sku:f.sku,qty:qty,at:open&&open.at,inflight:true},key);status.textContent='جاري تأكيد الشراء…';paint();renderPaidPicker();mutationStart();
      econ('buy',{sku:f.sku,qty:qty,event:event},{timeout:12000}).then(function(r){
        fxBuyPending=false;mutationEnd(r);
        pendAfterReply({id:event,kind:'buy',sku:f.sku,qty:qty,at:(pendFind('buy',f.sku,qty,key)||{}).at},r,key,reused);
        if(key!==sessionKey()){closeProfilePurchase();return;}
        if(r.ok){fxBuyEvents.delete(intent);applyFxSnapshot(r.snapshot,key);closeProfilePurchase();renderPaidPicker();fxNote(reused?'اتأكد الشراء السابق ✓ (ما اتخصمش مرتين) — اشتري تاني لو عايز كمية كمان':'تم الشراء ✓ — المؤثر جاهز للإرسال');toast('تم شراء '+f.name+' ✓');}
        else{if(NOT_EXECUTED[r.error])fxBuyEvents.delete(intent);status.textContent=NOT_EXECUTED[r.error]?errText(r.error):errText(r.error)+' — الشراء قيد التحقق؛ الضغط تاني يعيد نفس العملية من غير خصم مكرر';paint();renderPaidPicker();if(!NOT_EXECUTED[r.error])scheduleReconcile(1500);}
      });
    };
    document.body.appendChild(host);fxPurchase=host;paint();confirm.focus();
  }
  var nativePlOpen=window.plOpen,nativeFxPlay=window.fxPlayScene,nativeMessage=window.onlineOnMessage;
  if(typeof nativePlOpen==='function')window.plOpen=function(){
    var result=nativePlOpen.apply(this,arguments),epoch=++profileFxEpoch;profileFxLoading=false;
    if(fxPending&&fxPending.key!==sessionKey()){clearTimeout(fxPending.timer);fxPending=null;}
    if($('#plFxBox')&&!$('#plFxBox').hidden){
      reconcileAuth();profileFxLoading=!!session()&&!snapKnown();renderPaidPicker();
      if(!session()){fxNote('سجّل دخولك لشراء وإرسال المؤثرات');return result;}
      // V159: a known wallet (server-confirmed or this account's cached one) renders at once; a background read refreshes it.
      fxNote(profileFxLoading?'جاري تحديث مقتنياتك…':!fxCatalogReady()?errText('FX_UPDATE_REQUIRED'):'كل إرسال يستخدم قطعة واحدة من المؤثر المحدد');
      refreshFxStock(false).then(function(ok){if(epoch!==profileFxEpoch)return;profileFxLoading=false;if($('#playerOverlay.show')){renderPaidPicker();if(!fxPending&&!fxBuyPending)fxNote(ok&&!fxCatalogReady()?errText('FX_UPDATE_REQUIRED'):ok?'كل إرسال يستخدم قطعة واحدة من المؤثر المحدد':'تعذر تحديث المقتنيات — افتح الملف تاني');}});
    }
    return result;
  };
  if(typeof nativeFxPlay==='function')window.fxPlayScene=function(from,to,id){
    var sku=id==='chickenfly'?'chicken':id,a=$('#seat-'+from+' .av-wrap'),b=$('#seat-'+to+' .av-wrap');
    var f=effect(sku);if(f&&f.edition==='classic')return nativeFxPlay.call(this,from,to,wireFxName(renderSku(sku)));
    if(a&&b&&from!==to&&playEffectArt($('#fxLayer'),sku,a,b,$('.table3d')))return;
    return nativeFxPlay.apply(this,arguments);
  };
  function sendPaidFx(id,target){
    var sku=id==='chickenfly'?'chicken':id,f=effect(sku),key=sessionKey();
    if(!f||!target||!target.fxOnTable){fxNote('اختار خصم موجود في الماتش');return;}
    if(fxPending&&fxPending.key!==key){clearTimeout(fxPending.timer);fxPending=null;}
    if(fxPending||fxBuyPending||profileFxLoading){fxNote('استنى تأكيد العملية السابقة');return;}
    if(!fxCatalogReady()){fxNote(errText('FX_UPDATE_REQUIRED'));return;}
    if(!key||!snapKnown()||!stock(sku)){fxNote('اشتري المؤثر الأول');return;}
    var now=Date.now();if(now-window.fxLastSentAt<window.FX_COOLDOWN){fxNote('استنى شوية بين التفاعلات');return;}
    if(window.gameMode==='cpu'){
      var match=window.S,idx=target.fxCpuIdx;
      if(!target.fxPos||idx<=0||!match||match.over||!match.players[idx]||match.players[idx].seat!==target.fxPos)return;
      if(localFxMatch!==match){localFxMatch=match;localFxEvents.clear();}
      var intent=key+':'+sku+':'+target.fxPos,ev=localFxEvents.get(intent)||eventId();localFxEvents.set(intent,ev);
      var pending={event:ev,key:key,fx:id,local:true};fxPending=pending;window.fxLastSentAt=now;window.ensureAudio();fxNote('جاري تأكيد الاستخدام…');renderPaidPicker();mutationStart();
      pendAdd({id:ev,kind:'local_fx',sku:sku,inflight:true},key);
      econ('consume_local_fx',{sku:sku,event:ev},{timeout:12000}).then(function(r){
        pendSettle(ev,r,key);if(!(r.ok||NOT_EXECUTED[r.error]))pendAdd({id:ev,kind:'local_fx',sku:sku,inflight:false},key);
        if(fxPending===pending)fxPending=null;mutationEnd(r);
        if(key!==sessionKey())return;
        if(r.ok){localFxEvents.delete(intent);applyFxSnapshot(r.snapshot,key);if(window.gameMode==='cpu'&&window.S===match&&!match.over){if(window.plTarget&&window.plTarget.fxPos===target.fxPos)window.plClose();window.fxPlayScene('me',target.fxPos,id);}toast('تم استخدام المؤثر ✓');}
        else{if(!['TIMEOUT','CLOSED','WS','ECONOMY_TEMPORARY'].includes(r.error))localFxEvents.delete(intent);fxNote(errText(r.error));scheduleReconcile(50);}
        renderPaidPicker();
      });return;
    }
    if(window.gameMode!=='online'||window.onlinePhase!=='playing'||!Number.isInteger(target.fxAbs)||target.fxAbs===window.mySeat||!window.ws||window.ws.readyState!==1){fxNote('المؤثرات تستخدم أثناء مباراة أونلاين متصلة');return;}
    var ev=eventId();window.fxLastSentAt=now;window.ensureAudio();
    var pending={event:ev,fx:id,key:key,sku:sku,gen0:mutGen};fxPending=pending;mutationStart();pendAdd({id:ev,kind:'online_fx',sku:sku,inflight:true},key);
    pending.timer=setTimeout(function(){if(fxPending===pending){fxPending=null;pendAdd({id:ev,kind:'online_fx',sku:sku,inflight:false},key);mutationEnd();renderPaidPicker();toast('لم يصل تأكيد المؤثر — تحقق من مقتنياتك');}},12000);
    if(window.wsSend({t:'fx',fx:id,to:target.fxAbs,event:ev,fxCatalogVersion:FX_CATALOG_VERSION})===false){clearTimeout(pending.timer);fxPending=null;pendDrop(ev,key);mutationEnd();fxNote(errText('CLOSED'));renderPaidPicker();return;}
    fxNote('جاري تأكيد الاستخدام…');renderPaidPicker();window.plClose();
  }
  window.fxSend=function(id){sendPaidFx(id,window.plTarget);};
  if(typeof nativeMessage==='function')window.onlineOnMessage=function(m){
    var pending=fxPending,matched=pending&&!pending.local&&pending.key===sessionKey()&&m&&((m.t==='fx'&&m.from===window.mySeat&&m.event===pending.event)||(m.t==='fx-denied'&&(m.event===pending.event||(!m.event&&m.fx===pending.fx))));
    if(matched){
      clearTimeout(pending.timer);fxPending=null;pendDrop(pending.event,pending.key);
      // V159: the echo is the server's proof of exactly one debit for this event: show it now (unless a newer
      // server snapshot already arrived meanwhile), then a background read confirms the exact inventory.
      if(m.t==='fx'&&raw&&raw.inventory&&pending.gen0===mutGen&&Number(raw.inventory[pending.sku])>0){raw.inventory=Object.assign({},raw.inventory);raw.inventory[pending.sku]=Number(raw.inventory[pending.sku])-1;mutGen++;}
      mutationEnd();renderPaidPicker();toast(m.t==='fx'?'تم إرسال المؤثر ✓':'لم يتم إرسال المؤثر — تحقق من مقتنياتك');
    }
    if(m&&m.t==='fx-denied')return;
    return nativeMessage.apply(this,arguments);
  };
  // The native tutorial engine remains unchanged. Put its existing
  // instructions into the layout, never over the cards and never behind the HUD.
  (function dockTutorial(){
    var stage=$('#stage'),layer=$('#tutLayer'),arena=stage&&stage.querySelector('.arena');
    if(!stage||!layer||!arena)return;
    var top=layer.querySelector('.tut-top'),coach=$('#tutCoach'),score=$('#tutScore');
    if(!top||!coach||!score)return;
    var dock=document.createElement('div');dock.id='khTutorialDock';dock.hidden=true;stage.insertBefore(dock,arena);
    var original=[top,coach,score];
    function update(){
      var on=document.body.classList.contains('tut-on');
      if(on){if(top.parentNode!==dock)dock.append(top,coach,score);dock.hidden=false;stage.classList.toggle('kh-tutorial-score',!score.hidden);}
      else{if(top.parentNode===dock)original.forEach(function(el){layer.appendChild(el);});dock.hidden=true;stage.classList.remove('kh-tutorial-score');}
    }
    new MutationObserver(update).observe(document.body,{attributes:true,attributeFilter:['class']});
    new MutationObserver(update).observe(score,{attributes:true,attributeFilter:['hidden']});
    update();
  })();
  document.addEventListener('keydown',function(e){if(e.key==='Escape'&&(previewLayer||fxPurchase)){e.stopPropagation();closeEffectPreview();closeProfilePurchase();}},true);

  /* ---------- hooks ---------- */
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('#homeStoreBtn,#storeBtn,#homeTourneyBtn,#hubTourneyBtn,#tourneyBtn,[data-act="tourney"]');
    if (!b) return;
    e.preventDefault(); e.stopPropagation();
    openExt(b.id === 'homeTourneyBtn' || b.id === 'hubTourneyBtn' || b.id === 'tourneyBtn' || b.dataset.act === 'tourney' ? 'tournament-overview' : 'store');
  }, true);
  window.openTournament=function(){openExt('tournament-overview');};
  mountChip(); mountDaily();
  setInterval(function () {
    mountChip(); mountDaily(); syncActualProfile();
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
      loadGroup('wallet', true).then(afterBackground);                   // rewards: refresh in the background
      setTimeout(function () { loadGroup('wallet', true).then(afterBackground); }, 5000);   // queued free-match reward
      return r;
    };
  }
  /* V159: the account is detected the moment it changes (login, restore, sign-out, switch) — V158 looked every
   * 4000 ms. The check is a string compare; acctSaveSession (every session write) also triggers it at once. */
  function onAuthMaybeChanged() {
    if (!reconcileAuth()) return;
    if (!sessionKey()) { if (view) setSt({ notice: 'سجّل دخولك الأول' }); return; }
    if (view) setSt({});
    refreshForRoute(view ? view._route : 'store', true, function () { if (view) setSt({}); });
  }
  setInterval(onAuthMaybeChanged, 250);
  ['pointerdown', 'keydown', 'focusin'].forEach(function (ev) { document.addEventListener(ev, function () { try { warmLink(); } catch (e) {} }, { capture: true, passive: true }); });
  if (typeof window.acctSaveSession === 'function') {
    var nativeSave = window.acctSaveSession;
    window.acctSaveSession = function () { var r = nativeSave.apply(this, arguments); setTimeout(onAuthMaybeChanged, 0); return r; };
  }
  onAuthMaybeChanged();
  /* V159: warm every effect image in the background (idle time, a few at a time) so the first send/preview
   * never waits for a download and the app start is not slowed. Sounds are synthesized (nothing to fetch). */
  (function preloadFx() {
    var list = CAT.fx.map(function (f) { return f.sku; }), i = 0;
    var idle = window.requestIdleCallback || function (fn) { return setTimeout(fn, 200); };
    function step() { for (var k = 0; k < 3 && i < list.length; k++, i++) { try { fxImage(list[i]); } catch (e) {} } if (i < list.length) idle(step, { timeout: 2000 }); }
    setTimeout(function () { idle(step, { timeout: 3000 }); }, 1500);
  })();
  // The real startMatch/showModal remain untouched: dealing and round transitions
  // are native. Prince artwork is applied only to the final match result above.
  window.KHX = { open: openExt, close: closeExt, refresh: refreshAll, scene: showScene, _view: function () { return view; },
    _perf: function () { return { src: snapSrc, known: snapKnown(), server: lastSnapOk, coins: raw && raw.coins, inv: raw && raw.inventory, link: !!link && link.ws.readyState, linkKey: link && link.key, linkPending: link ? link.pending.size : 0, linkQueue: link ? link.queue.length : 0, sockets: { opened: linkStats.opened, closed: linkStats.closed }, inflight: inflightMut, key: activeSessionKey, pending: pendingSummary(), pendPersistFailed: pendPersistFailed }; },
    _go: function (id, route) { ui.tournamentId = id; return refreshDetail().then(function () { if (view) { view.navigate(route); setSt({ tournamentId: id }); } }); } };
})();


