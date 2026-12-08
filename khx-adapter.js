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
  var tnyList = [], tnyHall = null, lbRows = [], tnyDetail = null;
  var view = null, sceneView = null, busy = false, lastLevel = null;
  var ui = {
    selectedEffect: 'dragon', quantity: 1, tournamentId: null,
    form: { name: '', size: 8, visibility: 'private', date: '', time: '' },
    avatar: localStorage.getItem('khx_avatar') || 'turban',
    shopTab: 'effects', tourTab: 'official', historyTab: 'current', rankTab: 'weekly'
  };
  // Absolute asset base: khx.css consumes var(--bg) URLs relative to the
  // STYLESHEET (khx/src/), so a relative assetBase 404s every backdrop.
  var ASSET_BASE = new URL('khx/assets/', document.baseURI).href;

  function $(s, r) { return (r || document).querySelector(s); }
  function session() { try { for (var i = 0; i < localStorage.length; i++) { var k = localStorage.key(i); if (/^sb-.*-auth-token$/.test(k)) { var v = JSON.parse(localStorage.getItem(k)); if (v && v.access_token) return v; } } } catch (e) {} return null; }
  function myUid() { var s = session(); return (window.me && me.uid) || (s && s.user && s.user.id) || null; }
  function myName() { return (window.me && (me.username || me.name)) || 'لاعب'; }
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
    var todayCairo = new Date(Date.now() + 2 * 3600 * 1000).toISOString().slice(0, 10);
    return {
      coins: s.coins || 0, earned: earned,
      xp: s.xp || 0, rank: s.rank || 0, wins: s.wins || 0, played: s.played || 0,
      level: Math.floor((s.xp || 0) / 100) + 1,
      inventory: inv, owned: PERMS.filter(function (k) { return inv[k] > 0; }),
      plan: s.plan || null, planUntil: s.planUntil || null, adfree: !!s.adfree,
      missionsRaw: s.missions || null,
      dailyClaimed: (s.ledger || []).some(function (e) { return e.reason === 'daily' && String(e.created_at || '').slice(0, 10) === todayCairo; }),
      ledger: (s.ledger || []).map(function (e) { return { name: reasonLabel(e.reason), delta: e.delta, date: String(e.created_at || '').slice(0, 10) }; })
    };
  }
  function errText(e) { return { INSUFFICIENT_COINS: 'رصيدك مش كفاية', ALREADY_OWNED: 'عندك المنتج ده أصلًا', TIER_LOCKED: 'المستوى ده لسه مقفول عليك', MISSION_INCOMPLETE: 'المهمة لسه ما كملتش', NO_SESSION: 'سجّل دخولك الأول', ECONOMY_OFF: 'الاقتصاد مقفول دلوقتي', PRODUCT_NOT_ENABLED: 'المنتج ده مش مفعّل لسه', SERVER_EVIDENCE_REQUIRED: 'المكافأة دي بتتأكد من السيرفر', TOURNEY_OFF: 'البطولات مقفولة دلوقتي', TOURNEY_TEMPORARY: 'حصلت مشكلة مؤقتة — جرّب تاني', NOT_FOUND: 'مش موجودة', FULL: 'البطولة كملت', ALREADY_JOINED: 'إنت مشترك أصلًا', NOT_JOINED: 'إنت مش مشترك', BAD_STATE: 'الحالة ما تسمحش دلوقتي', NOT_ORGANIZER: 'المنظم بس يقدر يعمل كده', TIMEOUT: 'الاتصال بطيء — جرّب تاني', WS: 'مفيش اتصال بالسيرفر', CLOSED: 'الاتصال اتقطع — جرّب تاني' }[e] || ('حصلت مشكلة: ' + e); }

  /* ---------- snapshot -> KHVisual state ---------- */
  var AVATARS = [['turban', 'العمامة'], ['floral', 'الزهور'], ['fez', 'الطربوش'], ['blue', 'الأزرق'], ['cap', 'الكاب'], ['red', 'الأحمر'], ['elder', 'الكبير'], ['prince', 'الأمير']];
  var MISSIONS = [['daily_play3', 'العب 3 مباريات أونلاين'], ['daily_win2', 'اكسب مباراتين أونلاين'], ['weekly_play20', 'العب 20 ماتش أونلاين في الأسبوع']];
  function skinNow() { var a = document.documentElement.getAttribute('data-skin'); return a === 'a22' ? 'rose-cafe' : a === 'a23' ? 'carnival' : 'cafe'; }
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
  function tnyStatusAr(t) { return { open: 'مفتوحة', waiting: 'في الانتظار', drawn: 'اتسحبت القرعة', running: 'جارية', playing: 'جارية', finished: 'منتهية' }[t.status] || t.status; }
  function buildState(route) {
    var r = raw || { coins: 0, xp: 0, wins: 0, played: 0, level: 1, inventory: {}, owned: [], ledger: [], dailyClaimed: false, missionsRaw: null, plan: null };
    var missions = MISSIONS.map(function (m) {
      var p = (r.missionsRaw || {})[m[0]] || {};
      return { name: m[1], done: p.progress || 0, total: p.target || 1, reward: p.prize || 0, claimed: !!p.claimed };
    });
    var tourneysAll = tnyList.map(function (t) {
      var cup = t.kind === 'custom' ? 'prince' : (t.kind === 'free' ? 'daily' : t.kind);
      return { id: t.id, name: t.name, fee: t.entryFee || 0, asset: 'royal/cup-' + cup, size: t.size, joined: (t.entrants || []).length, status: tnyStatusAr(t), when: '—', mine: t.organizer === myUid() || (t.entrants || []).some(function (e) { return e.uid === myUid(); }), kind: t.kind, rawStatus: t.status };
    });
    var tourneys = tourneysAll;
    if (route === 'tournament-list') {
      if (ui.tourTab === 'mine') tourneys = tourneysAll.filter(function (t) { return t.mine; });
      else if (ui.tourTab === 'friends') tourneys = tourneysAll.filter(function (t) { return t.kind === 'custom' && !t.mine; });
      else tourneys = tourneysAll.filter(function (t) { return t.kind !== 'custom'; });
    } else if (route === 'tournament-history') {
      if (ui.historyTab === 'upcoming') tourneys = tourneysAll.filter(function (t) { return t.rawStatus === 'open' || t.rawStatus === 'waiting'; });
      else if (ui.historyTab === 'past') tourneys = (tnyHall || []).map(function (h, i) { return { id: 'hall-' + i, name: h.tournament, fee: 0, asset: 'royal/cup-prince', size: 0, joined: 0, status: 'انتهت · البطل: ' + h.name, when: '—', mine: false, kind: 'official', rawStatus: 'finished' }; });
      else tourneys = tourneysAll.filter(function (t) { return t.rawStatus === 'running' || t.rawStatus === 'drawn'; });
    }
    var det = tnyDetail, parts = [], bracket = null, champ = null, runner = null;
    if (det) {
      parts = (det.entrants || []).map(function (e, i) { return person(e.name, i); });
      var byUid = {}; (det.entrants || []).forEach(function (e, i) { byUid[e.uid] = parts[i]; });
      var rounds = det.rounds || [];
      if (rounds.length) {
        var left = [], right = [];
        (rounds[0] || []).forEach(function (m, i) {
          var pp = [m.a, m.b].filter(Boolean).map(function (u) { return byUid[u] || person(m.a === u ? m.aName : m.bName, i); });
          (i % 2 === 0 ? left : right).push.apply(i % 2 === 0 ? left : right, pp);
        });
        var lastM = (rounds[rounds.length - 1] || [])[0];
        var fin = lastM ? [lastM.a, lastM.b].filter(Boolean).map(function (u) { return byUid[u] || person(lastM.a === u ? lastM.aName : lastM.bName, 0); }) : [];
        bracket = { left: left, right: right, semiLeft: fin.slice(0, 1), semiRight: fin.slice(1), finalists: fin };
      }
      if (det.champion) champ = person(det.champion.name, 0);
      if (det.runnerUp) runner = person(det.runnerUp.name, 1);
    }
    var lb = lbRows.map(function (x, i) { return { name: x.username || x.name, avatar: 'avatars/avatar-' + AVATARS[i % AVATARS.length][0], rank: i + 1, points: x.points }; });
    var myRank = 0; lbRows.forEach(function (x, i) { if ((x.user_id || x.uid) === myUid()) myRank = i + 1; });
    return {
      demo: false, route: route || 'store',
      player: { name: myName(), avatar: 'avatars/avatar-' + ui.avatar, frame: frameNow() },
      balance: r.coins, level: r.level, xp: r.xp % 100, xpGoal: 100,
      stats: { wins: r.wins, played: r.played, rate: r.played ? Math.round(100 * r.wins / r.played) : 0 },
      effects: CAT.fx.map(function (f) { return { id: f.sku, name: f.name, price: f.price, asset: f.art, kind: 'use' }; }),
      inventory: r.inventory, missions: missions, ledger: r.ledger,
      dailyReward: 20, dailyClaimed: r.dailyClaimed,
      selectedEffect: ui.selectedEffect, quantity: ui.quantity,
      purchaseQuote: quoteFor(ui.selectedEffect, ui.quantity),
      theme: skinNow(), enabledThemes: ['cafe', 'rose-cafe', 'carnival'],
      ownedLooks: r.owned,
      avatarCatalog: AVATARS.map(function (a) { return { id: a[0], name: a[1], avatar: 'avatars/avatar-' + a[0] }; }),
      tourneys: tourneys, tournamentId: ui.tournamentId,
      shopTab: ui.shopTab, tourTab: ui.tourTab, historyTab: ui.historyTab, rankTab: ui.rankTab,
      participants: parts, bracket: bracket,
      tournament: det ? { name: det.name, size: det.size, private: det.kind === 'custom', when: '—', fee: det.entryFee || 0, code: det.code || '' } : undefined,
      champion: champ, runnerUp: runner, third: null,
      league: Object.keys(CAT.royal).map(function (k) { var t = CAT.royal[k]; return { name: t.name, fee: Number(k), asset: t.art, require: t.played ? t.played + ' مباريات أونلاين' : t.wins + ' انتصارات' }; }),
      ready: det ? (det.entrants || []).some(function (e) { return e.uid === myUid() && e.ready; }) : false,
      drawn: det ? (det.rounds || []).length > 0 : false,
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
      game: { target: 100, playerLoss: 0, opponentLoss: 0, playerCards: 0, opponentCards: 0, penalty: 10 },
      shopEnabled: true, billingEnabled: false, royalEnabled: true,
      dailyEnabled: true, drawEnabled: true, tournamentEnabled: true,
      notice: ''
    };
  }

  var lastSnapOk = false;
  function refreshAll() {
    return Promise.all([econ('snapshot'), tny('list'), tny('hall'), tny('leaderboard'), econ('missions')]).then(function (rs) {
      lastSnapOk = !!rs[0].ok;
      if (rs[0].ok) raw = normalize(rs[0].snapshot);
      if (rs[4].ok && raw) raw.missionsRaw = rs[4].missions;
      if (rs[1].ok) tnyList = rs[1].tournaments || [];
      if (rs[2].ok) tnyHall = rs[2].champions || [];
      if (rs[3].ok) lbRows = rs[3].rows || [];
      paintChip();
      return rs[0];
    });
  }
  function refreshDetail() {
    if (!ui.tournamentId) return Promise.resolve();
    return tny('detail', { id: ui.tournamentId }).then(function (r) { if (r.ok) tnyDetail = r.tournament; });
  }
  function setSt(patch) { if (view) { builtForRoute = view._route || 'store'; view.setState(Object.assign(buildState(view._route || 'store'), patch || {})); } }
  function refreshView(route, notice) {
    return refreshAll().then(function () { return refreshDetail(); }).then(function () {
      var st = buildState(route || (view && view._route) || 'store');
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
      h.style.cssText = 'position:fixed;inset:0;z-index:99990;background:#17100b;display:none';
      document.body.appendChild(h);
    }
    return h;
  }
  var builtForRoute = null;
  function openExt(route) {
    var h = extHost(); h.style.display = 'block';
    refreshAll().then(function () {
      var st = buildState(route || 'store');
      builtForRoute = st.route;
      view = window.KHVisual.mount(h, { state: st, assetBase: ASSET_BASE, onAction: onAction, onRender: function (s) {
        if (!view) return;
        view._route = s.route;
        // list/history content is filtered per route+tab at build time, and
        // khx navigates internally — rebuild locally when landing on them
        if ((s.route === 'tournament-list' || s.route === 'tournament-history') && builtForRoute !== s.route) { builtForRoute = s.route; setSt({}); }
      } });
      view._route = st.route;
      if (!session()) setSt({ notice: 'إنت داخل كضيف — سجّل دخول بحسابك عشان تستخدم المتجر والمحفظة والبطولات' });
      else if (!lastSnapOk) setSt({ notice: 'مفيش اتصال بالسيرفر — البيانات المعروضة قديمة، جرّب تاني بعد شوية' });
    });
  }
  function closeExt() { if (ui.royalQueued) { ui.royalQueued = false; clearTimeout(royalPoll); tny('royal_cancel'); } if (view) { view.destroy(); view = null; } var h = $('#khxHost'); if (h) h.style.display = 'none'; }
  function sceneHost() {
    var h = $('#khxScene');
    if (!h) {
      h = document.createElement('div'); h.id = 'khxScene';
      h.style.cssText = 'position:fixed;inset:0;z-index:99980;display:none;background:rgba(10,5,2,.45)';
      document.body.appendChild(h);
    }
    return h;
  }
  function showScene(route, ms) {
    var h = sceneHost(); h.style.display = 'block';
    var st = buildState(route);
    sceneView = window.KHVisual.mount(h, { state: st, assetBase: ASSET_BASE, onAction: function (a) { if (a.action === 'exit') hideScene(); } });
    if (ms) setTimeout(hideScene, ms);
  }
  function hideScene() { if (sceneView) { sceneView.destroy(); sceneView = null; } var h = $('#khxScene'); if (h) h.style.display = 'none'; }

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
      case 'inventory-tab': setSt({ inventoryTab: value }); return;
      case 'member-tab': setSt({ memberTab: value }); return;
      case 'tour-tab': ui.tourTab = value; setSt({ tourTab: value }); return;
      case 'rank-tab': ui.rankTab = value; setSt({ rankTab: value }); return;
      case 'history-tab': ui.historyTab = value; setSt({ historyTab: value }); return;
      case 'bracket-round': setSt({ bracketRound: Number(value) || 1 }); return;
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
        var m = MISSIONS[Number(value) || 0]; if (!m) { done(); return; }
        econ('mission', { mission: m[0] }).then(function (r) { done(); if (r.ok) { raw = normalize(r.snapshot) || raw; refreshView('missions', 'مبروك! مكافأة المهمة اتضافت'); } else setSt({ notice: errText(r.error) }); });
      }); return;
      case 'theme': {
        var ok = false;
        try { var ds = window.COMPLETE_DESIGNS || []; for (var i = 0; i < ds.length; i++) if (ds[i].id === value && typeof window.applyBundle === 'function') { applyBundle(ds[i]); ok = true; } } catch (e) {}
        setSt({ theme: skinNow(), notice: ok ? 'اتفعّل الثيم' : 'الثيم ده بيتبدل من إعدادات اللعبة' }); return;
      }
      case 'avatar': {
        if (value === 'prince' && raw && raw.owned.indexOf('avatar_prince') < 0) {
          guard(function (done) {
            econ('buy', { sku: 'avatar_prince', qty: 1, event: (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : 'a0000000-0000-4000-8000-000000000001' }).then(function (r) {
              done();
              if (r.ok) { raw = normalize(r.snapshot) || raw; ui.avatar = 'prince'; localStorage.setItem('khx_avatar', 'prince'); refreshView('avatars', 'اشتريت أفاتار الأمير واتفعّل'); }
              else setSt({ notice: errText(r.error) });
            });
          }); return;
        }
        ui.avatar = value; localStorage.setItem('khx_avatar', value); setSt({}); return;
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
      case 'tour': ui.tournamentId = value; refreshDetail().then(function () { if (view) view.navigate('tournament-detail'); setSt({ tournamentId: value }); }); return;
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
      case 'ready': guard(function (done) {
        tny('ready', { id: ui.tournamentId }).then(function (r) { done(); refreshView('tournament-ready', r.ok ? 'تمام، إنت جاهز' : errText(r.error)); });
      }); return;
      case 'copy-invite': case 'share-invite': {
        var code = (tnyDetail && tnyDetail.code) || '';
        if (navigator.clipboard && code) navigator.clipboard.writeText(code).catch(function () {});
        setSt({ notice: code ? ('كود الدعوة: ' + code) : 'البطولات الرسمية من غير كود دعوة' }); return;
      }
      case 'tutorial-next': setSt({ notice: 'التعليم الكامل جوه اللعبة من زرار «إزاي تلعب»' }); return;
      case 'native': closeExt(); return;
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
      if (typeof window.joinRoomByCode === 'function') { joinRoomByCode(code); return; }
      if (typeof window.joinRoom === 'function') { joinRoom(code); return; }
    } catch (e) {}
    toast('الماتش الملكي جاهز — كود الغرفة: ' + code);
  }

  /* ---------- home coin chip (same placement as v143) ---------- */
  function paintChip() {
    var chip = $('#khCoinChip'); if (!chip || !raw) return;
    chip.innerHTML = '<img src="khx/assets/royal/coin-stack.webp" style="width:15px;height:15px;vertical-align:-3px" alt=""> ' + Number(raw.coins || 0).toLocaleString('en');
  }
  function mountChip() {
    var top = document.querySelector('.home-top');
    var prof = document.querySelector('.home-profile');
    if (!top || !prof || $('#khCoinChip')) return;
    var chip = document.createElement('button'); chip.type = 'button'; chip.id = 'khCoinChip';
    chip.style.cssText = 'position:absolute;top:7px;inset-inline-end:10px;z-index:5;background:rgba(0,0,0,.35);border:1px solid #c9a227;color:#f3e2b3;border-radius:999px;padding:1px 8px;font-size:12px;cursor:pointer;white-space:nowrap';
    chip.textContent = '…';
    chip.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); openExt('wallet'); }, true);
    if (getComputedStyle(prof).position === 'static') prof.style.position = 'relative';
    prof.appendChild(chip);
    refreshAll();
  }

  /* ---------- hooks ---------- */
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('#homeStoreBtn,#storeBtn,#homeTourneyBtn,#tourneyBtn,[data-act="tourney"]');
    if (!b) return;
    e.preventDefault(); e.stopPropagation();
    openExt(b.id === 'homeTourneyBtn' || b.id === 'tourneyBtn' || b.dataset.act === 'tourney' ? 'tournament-list' : 'store');
  }, true);
  setInterval(function () {
    mountChip();
    if (raw) {
      if (lastLevel == null) { lastLevel = raw.level; return; }
      if (raw.level > lastLevel) { lastLevel = raw.level; showScene('level-up', 2600); }
    }
  }, 4000);
  var _showEnd = window.showMatchEnd;
  if (typeof _showEnd === 'function') {
    window.showMatchEnd = function () {
      var r = _showEnd.apply(this, arguments);
      try {
        var totals = window.lastTotals || null;
        var mySeat = (window.me && typeof me.seat === 'number') ? me.seat : 0;
        if (Array.isArray(totals) && totals.length) {
          var min = Math.min.apply(null, totals);
          var win = totals[mySeat] === min && totals.filter(function (x) { return x === min; }).length === 1;
          setTimeout(function () { showScene(win ? 'match-win' : 'match-defeat'); }, 600);
        }
      } catch (e) {}
      refreshAll();
      return r;
    };
  }
  var _start = window.startMatch;
  if (typeof _start === 'function') {
    window.startMatch = function () {
      var r = _start.apply(this, arguments);
      try { showScene('match-opening', 2400); } catch (e) {}
      return r;
    };
  }
  window.KHX = { open: openExt, close: closeExt, refresh: refreshAll, scene: showScene, _view: function () { return view; },
    _go: function (id, route) { ui.tournamentId = id; return refreshDetail().then(function () { if (view) { view.navigate(route); setSt({ tournamentId: id }); } }); } };
})();
