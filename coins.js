// coins.js - Coin economy, shop and cosmetics for Read Mind and Win: Number Duel
// Watches the game from the outside (reads gameConfig / gameState), so script.js needs no edits.
// Wallets are stored per player name in localStorage. Cosmetic only; no gameplay advantage.
(function () {
  'use strict';

  const WALLET_KEY = 'quantum_core_wallet';
  const ACTIVE_KEY = 'quantum_core_active_profile';

  // Ranked (Play Online) economy: everyone pays 25 when the match starts, only the winner gets paid back.
  // Net result: 3 players +25 / -25, 4 players +50 / -25, 5 players +75 / -25. No other coins move in online matches.
  const RANKED = { fee: 25, prize: { 3: 50, 4: 75, 5: 100 } };
  // Permanent shop mission: +20 coins the first time you ever finish a match with each new friend (no limit on how many friends)
  const FRIEND_REWARD = 20;
  // Name Change Card: the only way to change your display name
  const NAME_CARD_PRICE = 1000;
  const EARN = { roundWin: 1, finish: 5, matchWin: 20, streakStep: 5, streakCap: 25 };

  // Anti-farming rules for local and friends matches (Play Online is not affected)
  const FARM = {
    dailyCap: 100,                                  // most coins one name can earn per day outside Play Online
    botPay: { easy: 0.25, medium: 0.5, hard: 1 },   // share of rewards when bots are in the match
    repeatPay: [1, 0.5, 0.25, 0]                    // same group again today: 1st, 2nd, 3rd, 4th+ match
  };

  const CATS = [
    { id: 'plasma', label: 'Plasma' },
    { id: 'halo', label: 'Halos' },
    { id: 'burst', label: 'Bursts' },
    { id: 'core', label: 'Reactor' },
    { id: 'title', label: 'Titles' },
    { id: 'friend', label: 'Play with a new friend' },
    { id: 'name', label: 'Name Card' }
  ];

  const ITEMS = {
    plasma: [
      { id: 'green', name: 'Green Core', price: 0, css: '#39ff14', note: 'Default' },
      { id: 'cyan', name: 'Cyan Plasma', price: 50, css: '#00e5ff', note: 'Also unlocked by 1 win' },
      { id: 'purple', name: 'Purple Void', price: 120, css: '#9333ea', note: 'Also unlocked by 3 wins' },
      { id: 'orange', name: 'Orange Fire', price: 200, css: '#ff4c29', note: 'Also unlocked by 5 wins' },
      { id: 'red', name: 'Red Fusion', price: 300, css: '#ff073a', note: 'Also unlocked by 7 wins' },
      { id: 'gold', name: 'Gold Overlord', price: 600, css: '#ffd700', note: 'Also unlocked by 10 wins' }
    ],
    halo: [
      { id: 'spin', name: 'Spin Ring', price: 0, note: 'Default round-win ring' },
      { id: 'double', name: 'Double Ring', price: 150, note: 'Two counter-rotating rings' },
      { id: 'flame', name: 'Flame Ring', price: 250, note: 'A burning ring that sheds embers' }
    ],
    burst: [
      { id: 'sparks', name: 'Sparks', price: 0, note: 'Default' },
      { id: 'confetti', name: 'Confetti', price: 100, note: 'Colorful paper rain' },
      { id: 'stars', name: 'Stars', price: 180, note: 'Glittering star shapes' },
      { id: 'lightning', name: 'Lightning', price: 300, note: 'Branching electric bolts' }
    ],
    core: [
      { id: 'cyan', name: 'Cyan', price: 0, css: '#00e5ff', hex: 0x00e5ff, note: 'Default' },
      { id: 'violet', name: 'Violet', price: 150, css: '#9d4dff', hex: 0x9d4dff, note: 'Background reactor color' },
      { id: 'amber', name: 'Amber', price: 150, css: '#ffb000', hex: 0xffb000, note: 'Background reactor color' },
      { id: 'magenta', name: 'Magenta', price: 200, css: '#ff2bd6', hex: 0xff2bd6, note: 'Background reactor color' },
      { id: 'rainbow', name: 'Rainbow Cycle', price: 500, css: 'linear-gradient(135deg,#ff3b3b,#ffd23f,#39ff14,#00e5ff,#9d4dff,#ff2bd6)', hex: 'rainbow', note: 'Slowly cycles every color' }
    ],
    title: [
      { id: 'rookie', name: 'Rookie Player', price: 40, note: 'Shown under your name' },
      { id: 'rationalist', name: 'Rationalist', price: 80, note: 'Shown under your name' },
      { id: 'mindreader', name: 'Mind Reader', price: 150, note: 'Shown under your name' },
      { id: 'overlord', name: 'Core Overlord', price: 400, note: 'Shown under your name' }
    ]
  };

  const EARN_TEXT = '+1 per round won, +5 for finishing a match, +20 for winning it plus +5 per win already in your streak (bonus capped at +25). ' +
    'Limits: up to ' + FARM.dailyCap + ' coins per day from local and friends matches. Bots pay 25% (Easy), 50% (Medium) or 100% (Hard). ' +
    'Each day, matches pay 100%, 50%, 25%, then nothing. Only a new player in a friend room restarts this. ' +
    'Permanent mission: +' + FRIEND_REWARD + ' coins for a new friend you finish a friend-room match with (up to 3 a day, the same friend never pays twice). ' +
    'Only your own profile earns.' + (typeof ONLINE_QUEUE_ENABLED !== 'undefined' && ONLINE_QUEUE_ENABLED ? ' Play Online has no daily limit.' : '');

  /* ---------------- Wallet storage ---------------- */
  let wallet = { v: 1, p: {} };
  try {
    const raw = localStorage.getItem(WALLET_KEY);
    if (raw) { const w = JSON.parse(raw); if (w && w.p) wallet = w; }
  } catch (e) { /* private mode or blocked storage: wallet lives in memory only */ }

  function save() { try { localStorage.setItem(WALLET_KEY, JSON.stringify(wallet)); } catch (e) {} }
  function blank() {
    return {
      coins: 0, earned: 0,
      owned: { plasma: [], halo: ['spin'], burst: ['sparks'], core: ['cyan'], title: [] },
      eq: { halo: 'spin', burst: 'sparks', core: 'cyan', title: '' }
    };
  }
  // One wallet per browser: whatever name is in use maps to it, so renaming keeps coins, items and limits
  function keyOf(name) {
    if (name !== activeName()) return name;
    if (!wallet.p._me && wallet.p[name]) { wallet.p._me = wallet.p[name]; delete wallet.p[name]; save(); }
    return '_me';
  }
  function peek(name) { return wallet.p[keyOf(name)] || null; }

  /* ---------------- Server wallet (server.js / Supabase) ---------------- */
  // Only active when server.js has a Supabase URL and key; otherwise everything stays offline.
  const S = () => (window.Server && window.Server.enabled ? window.Server : null);
  let chain = Promise.resolve();   // server calls run one after another so balances never arrive out of order
  function queue(fn) { chain = chain.then(fn).catch(() => {}); return chain; }
  // Copy the server's wallet into the local cache, which is what the shop and the coin chip show
  function applyServer(w, name) {
    if (!w) return w;
    const a = acct(name || activeName());
    const b = blank();
    a.coins = w.coins; a.earned = w.earned;
    a.owned = Object.assign(b.owned, w.owned || {});
    a.eq = Object.assign(b.eq, w.eq || {});
    save();
    updateChip(true);
    return w;
  }
  function syncWallet() {
    const s = S();
    if (s) queue(() => s.wallet(activeName()).then((w) => applyServer(w)));
  }
  function acct(name) {
    const key = keyOf(name);
    if (!wallet.p[key]) wallet.p[key] = blank();
    const a = wallet.p[key], b = blank();
    a.owned = Object.assign({}, b.owned, a.owned);
    a.eq = Object.assign({}, b.eq, a.eq);
    if (typeof a.coins !== 'number') a.coins = 0;
    if (typeof a.earned !== 'number') a.earned = 0;
    if (!a.friends || typeof a.friends !== 'object') a.friends = {};
    return a;
  }

  /* ---------------- Identity ---------------- */
  function mode() { return window.Network ? window.Network.getMode() : 'local'; }
  function activeName() {
    if (mode() !== 'local') return (window.Network.getDisplayName() || 'Player');
    let n = null;
    try { n = localStorage.getItem(ACTIVE_KEY); } catch (e) {}
    if (n) return n;
    const el = document.getElementById('node-name-0');
    return (el && el.value.trim()) || 'Player 1';
  }
  function cleanName(s) { return String(s || '').trim().slice(0, 20); }

  // Humans on this device who can earn coins. Online, only your own seat counts.
  function eligible() {
    if (typeof gameConfig === 'undefined' || !gameConfig.players) return [];
    if (gameConfig.ranked) return [];   // Play Online: only the entry fee and winner payout, no extra earnings
    // Only your own profile earns: no extra coins for adding more human seats on one device
    const me = activeName();
    // The seat must be this player's own seat (matched by seat id, not just by name), so another player using the same name earns nothing here
    return gameConfig.players.filter((p) => p.type === 'human' && p.name === me && (typeof myPlayerId === 'undefined' || myPlayerId === null || p.id === myPlayerId));
  }

  /* ---------------- Anti-farming ---------------- */
  function today() {
    const d = new Date();
    return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
  }
  // Daily record per name: coins earned today and how many matches with each group
  function dayRec(a) {
    const t = today();
    if (!a.day || a.day.d !== t) a.day = { d: t, n: 0, groups: {} };
    if (!a.day.groups) a.day.groups = {};
    return a.day;
  }
  // Only real players make a group: bots, difficulty and player count never restart the 3 paid matches.
  // A match with nobody new (same players, or fewer) continues the group that already holds them.
  function groupOf(name) {
    const day = dayRec(acct(name));
    if (!day.played) day.played = [];
    const now = mode() === 'local' ? [] : gameConfig.players.filter((p) => p.type === 'human' && !isMySeat(p))
      .map(idOf);
    const known = day.played.filter((g) => now.every((n) => g.who.includes(n))).sort((x, y) => y.n - x.n)[0];
    return known || { who: now, n: 0 };
  }
  // Pay rate for this match, worked out once when the first reward comes in
  let matchRate = {};
  function rateFor(name) {
    if (matchRate[name] !== undefined) return matchRate[name];
    let r = 1;
    if (gameConfig.players.some((p) => p.type !== 'human')) {
      const lvl = mode() !== 'local' ? 'hard' : (gameConfig.aiLevel || 'medium');   // online rooms always use hard bots
      r *= FARM.botPay[lvl] !== undefined ? FARM.botPay[lvl] : 0.5;
    }
    const seen = groupOf(name).n;
    r *= FARM.repeatPay[Math.min(seen, FARM.repeatPay.length - 1)];
    matchRate[name] = r;
    return r;
  }
  function countMatch(name) {
    const g = groupOf(name), day = dayRec(acct(name));
    if (!day.played.includes(g)) day.played.push(g);
    g.n++;
    save();
  }
  const capNoticeShown = {};
  // Applies the match rate and the daily cap; returns the whole coins to give now
  function limited(name, raw) {
    const a = acct(name), day = dayRec(a);
    a.frac = (a.frac || 0) + raw * rateFor(name);
    let give = Math.floor(a.frac + 1e-9);
    a.frac -= give;
    const left = Math.max(0, FARM.dailyCap - day.n);
    if (give > left) { give = left; a.frac = 0; }
    day.n += give;
    if (left === 0 && raw > 0 && capNoticeShown[name] !== day.d) {
      capNoticeShown[name] = day.d;
      popup(null, 'coin-chip', 'Daily limit', (typeof ONLINE_QUEUE_ENABLED !== 'undefined' && ONLINE_QUEUE_ENABLED) ? 'Play Online for more coins' : 'Come back tomorrow for more', 'loss');
    }
    save();
    return give;
  }

  /* ---------------- Missions (one at a time, in order) ---------------- */
  // Finish the current mission to get a small reward; the next one appears at once. Progress counts from when a mission starts.
  // Only local / friends matches count (not Play Online). Rewards are paid in full and do not use up the daily limit.
  // roundWin ctx: { pick, target, avg, exact, level }   matchEnd ctx: { won, level, streak }   level: easy | medium | hard | none (no bots)
  const LV = { none: 0, easy: 1, medium: 2, hard: 3 };
  const MISSIONS = [
    { text: 'Win 1 round', reward: 5, goal: 1, on: 'roundWin', check: () => true },
    { text: 'Win 3 rounds', reward: 8, goal: 3, on: 'roundWin', check: () => true },
    { text: 'Finish a match', reward: 10, goal: 1, on: 'matchEnd', check: () => true },
    { text: 'Win a round with a pick under 20', reward: 10, goal: 1, on: 'roundWin', check: (c) => c.pick < 20 },
    { text: 'Win 10 rounds', reward: 12, goal: 10, on: 'roundWin', check: () => true },
    { text: 'Win a match', reward: 20, goal: 1, on: 'matchEnd', check: (c) => c.won },
    { text: 'Win a round with a pick over 50', reward: 12, goal: 1, on: 'roundWin', check: (c) => c.pick > 50 },
    { text: 'Win 2 matches in a row', reward: 25, goal: 2, on: 'matchEnd', value: (c) => (c.won ? c.streak : 0) },
    { text: 'Win a match against Medium or Hard bots', reward: 30, goal: 1, on: 'matchEnd', check: (c) => c.won && LV[c.level] >= 2 },
    { text: 'Win 25 rounds', reward: 30, goal: 25, on: 'roundWin', check: () => true },
    { text: 'Win a match against Hard bots', reward: 40, goal: 1, on: 'matchEnd', check: (c) => c.won && c.level === 'hard' },
    { text: 'Win a round by hitting the exact target', reward: 40, goal: 1, on: 'roundWin', check: (c) => c.exact },
    { text: 'Win 3 matches in a row', reward: 50, goal: 3, on: 'matchEnd', value: (c) => (c.won ? c.streak : 0) },
    { text: 'Win 50 rounds', reward: 50, goal: 50, on: 'roundWin', check: () => true },
    { text: 'Win 5 matches', reward: 60, goal: 5, on: 'matchEnd', check: (c) => c.won }
  ];
  function missionOf(name) {
    const a = acct(name);
    if (!a.mission || typeof a.mission.i !== 'number') a.mission = { i: 0, p: 0 };
    return a.mission;
  }
  function addMission(name, kind, ctx) {
    const mi = missionOf(name), m = MISSIONS[mi.i];
    if (!m || m.on !== kind) return;
    if (m.value) mi.p = Math.max(mi.p, Math.min(m.goal, m.value(ctx) | 0));
    else if (m.check(ctx)) mi.p = Math.min(m.goal, mi.p + 1);
    if (mi.p >= m.goal) {
      const a = acct(name);
      a.coins += m.reward; a.earned += m.reward;
      mi.i += 1; mi.p = 0;
      save();
      const srv = S();
      if (srv && name === activeName()) queue(() => srv.earn(m.reward).then((w) => applyServer(w, name)));
      if (name === activeName()) updateChip(true);
      popup(null, 'coin-chip', '+' + m.reward, 'Mission complete: ' + m.text);
      ching();
      const nx = MISSIONS[mi.i];
      if (nx) setTimeout(() => popup(null, 'coin-chip', 'New', 'Mission: ' + nx.text, 'loss'), 1700);
    } else save();
  }
  function aiLevelNow() {
    if (typeof gameConfig === 'undefined' || !gameConfig.players.some((p) => p.type !== 'human')) return 'none';
    return mode() !== 'local' ? 'hard' : (gameConfig.aiLevel || 'medium');
  }
  function missionHTML(name) {
    const mi = missionOf(name), m = MISSIONS[mi.i], total = MISSIONS.length;
    const road = MISSIONS.map((_, k) => '<i class="' + (k < mi.i ? 'done' : k === mi.i ? 'cur' : '') + '"></i>').join('');
    const head = '<div class="mc-head"><h3>Mission</h3><span class="mc-count">' + Math.min(mi.i + 1, total) + ' / ' + total + '</span></div>';
    if (!m) {
      return head + '<div class="mc-body"><div class="mc-emblem mc-done">&#9733;</div><div class="mc-main"><div class="mc-title">All missions complete</div>' +
        '<div class="mc-sub">You finished every mission. Well played!</div></div></div><div class="mc-road">' + road + '</div>';
    }
    const pct = Math.round(100 * mi.p / m.goal), nx = MISSIONS[mi.i + 1];
    return head +
      '<div class="mc-body">' +
        '<div class="mc-emblem">' + (mi.i + 1) + '</div>' +
        '<div class="mc-main">' +
          '<div class="mc-title">' + m.text + '</div>' +
          '<div class="mc-bar"><i style="width:' + pct + '%"></i></div>' +
          '<div class="mc-sub"><b>' + mi.p + ' / ' + m.goal + '</b>' + (nx ? ' &middot; Next: ' + nx.text : ' &middot; Final mission') + '</div>' +
        '</div>' +
        '<div class="mc-reward"><i class="coin-ico"></i><b>+' + m.reward + '</b><small>reward</small></div>' +
      '</div>' +
      '<div class="mc-road">' + road + '</div>';
  }

  /* ---------------- Permanent mission: play with a new friend ---------------- */
  // Every different friend (another human in a local or friends match) pays FRIEND_REWARD coins once, forever.
  // Never paid in Play Online (ranked) matches, and the same friend never pays twice. Not limited by the daily cap.
  function friendKey(n) { return String(n || '').trim().toLowerCase(); }
  // Friends are recognised by the private id each browser sends when it joins a room, not by name: changing a name never makes
  // the same person look like a new friend, and two different people may share a name. Records saved by name before still count.
  function cleanUid(u) { return typeof QCId !== 'undefined' ? QCId.clean(u) : ''; }
  function myUid() { return typeof QCId !== 'undefined' ? QCId.get() : ''; }
  function isMySeat(p) {
    const u = cleanUid(p.uid);
    if (u && u === myUid()) return true;
    return typeof myPlayerId !== 'undefined' && myPlayerId !== null && p.id === myPlayerId;
  }
  function idOf(p) { const u = cleanUid(p.uid); return u ? 'id:' + u : friendKey(p.name); }
  function friendMission(name) {
    if (typeof gameConfig === 'undefined' || !gameConfig.players || gameConfig.ranked || mode() === 'local') return;
    const a = acct(name), fresh = [];
    gameConfig.players.forEach((p) => {
      if (p.type !== 'human' || isMySeat(p)) return;
      const k = idOf(p), legacy = friendKey(p.name);
      if (!k || a.friends[k] || (k !== legacy && a.friends[legacy]) || fresh.some((f) => f.k === k)) return;
      if (!cleanUid(p.uid) && legacy === friendKey(name)) return;   // no id (older version) and the same name as mine: not counted
      fresh.push({ k, label: p.name });
    });
    const day = dayRec(a);
    fresh.splice(Math.max(0, 3 - (day.fb || 0)));
    day.fb = (day.fb || 0) + fresh.length;
    fresh.forEach((f, i) => {
      a.friends[f.k] = { name: f.label, t: Date.now() };
      a.coins += FRIEND_REWARD; a.earned += FRIEND_REWARD;
      save();
      matchEarn[name] = (matchEarn[name] || 0) + FRIEND_REWARD;
      const srv = S();
      if (srv && name === activeName()) queue(() => srv.earn(FRIEND_REWARD).then((w) => applyServer(w, name)));
      if (name === activeName()) updateChip(true);
      setTimeout(() => { popup(null, 'coin-chip', '+' + FRIEND_REWARD, 'New friend: ' + f.label); ching(); }, 900 + i * 1200);
    });
  }
  function friendMissionHTML(name) {
    const a = peek(name), list = a && a.friends ? Object.keys(a.friends) : [], n = list.length;
    const names = list.slice(-5).map((k) => a.friends[k].name || k).reverse().join(', ');
    return '<div class="shop-mission-ico">&#128101;</div>' +
      '<div class="shop-mission-main">' +
        '<div class="shop-mission-title">Mission: Play with a new friend</div>' +
        '<div class="shop-mission-sub">Finish a match with a friend you have never played with. Friend rooms only, up to 3 new friends a day. The same friend never pays again. Play Online does not count.</div>' +
        '<div class="shop-mission-sub"><b>' + n + '</b> friend' + (n === 1 ? '' : 's') + ' so far (+' + (n * FRIEND_REWARD) + ' coins)' + (names ? ' &middot; ' + names.replace(/</g, '&lt;') : '') + '</div>' +
      '</div>' +
      '<div class="mc-reward"><i class="coin-ico"></i><b>+' + FRIEND_REWARD + '</b><small>3 a day max</small></div>';
  }

  /* ---------------- Hooks into existing profile / theme code ---------------- */
  const origGetProfile = typeof window.getProfile === 'function' ? window.getProfile : null;
  const origUnlocked = typeof window.getUnlockedThemes === 'function' ? window.getUnlockedThemes : null;

  if (origGetProfile) {
    // Tag each returned profile with its owner's name (non-enumerable, so saves are unaffected)
    window.getProfile = function (name) {
      const p = origGetProfile(name);
      try { Object.defineProperty(p, '__name', { value: name, enumerable: false, configurable: true }); } catch (e) {}
      return p;
    };
  }
  if (origUnlocked) {
    // Bought plasma colors join the colors unlocked by winning
    window.getUnlockedThemes = function (profile) {
      const list = origUnlocked(profile);
      const a = profile && profile.__name ? peek(profile.__name) : null;
      if (!a || !a.owned.plasma.length) return list;
      const have = new Set(list.map((t) => t.value));
      const out = list.slice();
      ITEMS.plasma.forEach((it) => {
        if (a.owned.plasma.includes(it.id) && !have.has(it.id)) out.push({ value: it.id, name: it.name });
      });
      const order = ITEMS.plasma.map((i) => i.id);
      out.sort((x, y) => order.indexOf(x.value) - order.indexOf(y.value));
      return out;
    };
  }
  function refreshNodeRows() {
    if (typeof updateNodeRowProfileDetails !== 'function' || typeof gameConfig === 'undefined') return;
    for (let i = 0; i < (gameConfig.nodeCount || 0); i++) {
      try { updateNodeRowProfileDetails(i); } catch (e) {}
    }
  }

  /* ---------------- Ownership helpers ---------------- */
  function findItem(cat, id) { return (ITEMS[cat] || []).find((i) => i.id === id); }
  function isOwned(name, cat, it) {
    if (it.price === 0) return true;
    const a = peek(name);
    if (a && a.owned[cat] && a.owned[cat].includes(it.id)) return true;
    if (cat === 'plasma' && origUnlocked && window.getProfile) {
      return origUnlocked(window.getProfile(name)).some((t) => t.value === it.id);
    }
    return false;
  }
  function isEquipped(name, cat, it) {
    if (cat === 'plasma') return (window.getProfile ? window.getProfile(name).selectedTheme : 'green') === it.id;
    const a = peek(name);
    return (a ? a.eq : blank().eq)[cat] === it.id;
  }
  function equippedFor(name) {
    const a = peek(name);
    return a ? a.eq : blank().eq;
  }

  /* ---------------- Sound ---------------- */
  let lastChing = 0;
  function ching() {
    const now = Date.now();
    if (now - lastChing < 120) return;
    lastChing = now;
    if (typeof canPlayAudio !== 'function' || !canPlayAudio()) return;
    try {
      const a = window.quantumAudio; a.init();
      const c = a.ctx; if (!c) return;
      if (c.state === 'suspended') c.resume();
      [988, 1319].forEach((f, i) => {
        const o = c.createOscillator(), g = c.createGain(), t = c.currentTime + i * 0.07;
        o.type = 'square'; o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.05, t + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
        o.connect(g); g.connect(c.destination); o.start(t); o.stop(t + 0.2);
      });
    } catch (e) {}
  }

  /* ---------------- DOM: coin chip, popups, shop ---------------- */
  document.body.classList.add('has-coins');

  const chip = document.createElement('button');
  chip.type = 'button'; chip.id = 'coin-chip'; chip.className = 'coin-chip';
  chip.title = 'Open the coin shop';
  chip.innerHTML = '<i class="coin-ico"></i><span id="coin-chip-val">0</span><small id="coin-chip-name"></small><em class="coin-chip-shop">Shop</em>';
  chip.setAttribute('aria-label', 'Open the coin shop');
  document.body.appendChild(chip);
  const chipVal = chip.querySelector('#coin-chip-val');
  const chipName = chip.querySelector('#coin-chip-name');

  let shown = 0, shownFor = null, tweenId = 0;
  function updateChip(bump) {
    const name = activeName();
    const a = peek(name), target = a ? a.coins : 0;
    chipName.textContent = name;
    if (shownFor !== name) { shownFor = name; shown = target; chipVal.textContent = target; return; }
    if (shown === target) return;
    const from = shown, t0 = performance.now(), dur = 500;
    cancelAnimationFrame(tweenId);
    const step = (now) => {
      const k = Math.min(1, (now - t0) / dur);
      shown = Math.round(from + (target - from) * k);
      chipVal.textContent = shown;
      if (k < 1) tweenId = requestAnimationFrame(step);
    };
    tweenId = requestAnimationFrame(step);
    if (bump) { chip.classList.remove('bump'); void chip.offsetWidth; chip.classList.add('bump'); }
  }

  const stacks = {};
  function popup(playerId, anchorId, text, label, cls) {
    let rc = null;
    if (playerId != null) {
      const w = document.querySelector('#player-card-' + playerId + ' .plasma-tube-wrapper');
      if (w) rc = w.getBoundingClientRect();
    }
    if (!rc && anchorId) {
      const el = document.getElementById(anchorId);
      if (el) rc = el.getBoundingClientRect();
    }
    if (!rc) rc = { left: innerWidth / 2 - 20, top: innerHeight / 2, width: 40, height: 0 };
    const key = playerId != null ? 'p' + playerId : anchorId || 'x';
    const n = stacks[key] = (stacks[key] || 0) + 1;
    setTimeout(() => { stacks[key] = Math.max(0, (stacks[key] || 1) - 1); }, 700);
    const el = document.createElement('div');
    el.className = 'coin-pop' + (cls ? ' ' + cls : '');
    el.innerHTML = '<i class="coin-ico"></i>' + text + (label ? '<small>' + label + '</small>' : '');
    el.style.left = (rc.left + rc.width / 2) + 'px';
    el.style.top = (rc.top + Math.min(rc.height * 0.25, 60) - (n - 1) * 26) + 'px';
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 1600);
  }

  const shop = document.createElement('div');
  shop.id = 'shop-modal'; shop.className = 'turn-overlay shop-modal'; shop.style.display = 'none'; shop.style.zIndex = '200';
  shop.innerHTML =
    '<div class="glass-panel shop-panel" role="dialog" aria-label="Coin shop">' +
      '<div class="turn-instruction shop-title">COIN SHOP</div>' +
      '<div class="shop-top">' +
        '<label class="shop-profile">Profile <input type="text" id="shop-profile" list="shop-profiles" maxlength="20" autocomplete="off"><datalist id="shop-profiles"></datalist></label>' +
        '<div class="shop-balance"><i class="coin-ico"></i><b id="shop-balance">0</b></div>' +
      '</div>' +
      '<div class="shop-tabs" id="shop-tabs"></div>' +
      '<div class="shop-msg" id="shop-msg" aria-live="polite"></div>' +
      '<div class="shop-grid" id="shop-grid"></div>' +
      '<p class="shop-earn"><b>How to earn:</b> ' + EARN_TEXT + '</p>' +
      '<button type="button" id="shop-close" class="btn btn-center">Close Shop</button>' +
    '</div>';
  document.body.appendChild(shop);

  const shopTabs = shop.querySelector('#shop-tabs');
  const shopGrid = shop.querySelector('#shop-grid');
  const shopMsg = shop.querySelector('#shop-msg');
  const shopProfile = shop.querySelector('#shop-profile');
  let tab = 'plasma', msgTimer = 0;

  function say(text, bad) {
    shopMsg.textContent = text;
    shopMsg.className = 'shop-msg' + (bad ? ' bad' : '');
    clearTimeout(msgTimer);
    msgTimer = setTimeout(() => { shopMsg.textContent = ''; }, 2600);
  }

  function previewHTML(cat, it) {
    if (cat === 'plasma') return '<div class="shop-prev prev-tube" style="--c:' + it.css + '"></div>';
    if (cat === 'halo') return '<div class="shop-prev prev-halo halo-' + it.id + '"></div>';
    if (cat === 'burst') return '<div class="shop-prev prev-burst burst-' + it.id + '"></div>';
    if (cat === 'core') return '<div class="shop-prev prev-core" style="background:' + it.css + '"></div>';
    return '<div class="shop-prev prev-title">' + it.name + '</div>';
  }

  function renderShop() {
    const name = activeName(), a = peek(name), coins = a ? a.coins : 0;
    shop.querySelector('#shop-balance').textContent = coins;
    shopProfile.value = name;
    shopProfile.disabled = true;   // the shop always uses your own wallet

    const names = new Set(Object.keys(wallet.p).filter((n) => n !== '_me'));
    try { Object.keys(JSON.parse(localStorage.getItem('quantum_core_profiles') || '{}')).forEach((n) => names.add(n)); } catch (e) {}
    shop.querySelector('#shop-profiles').innerHTML = Array.from(names).map((n) => '<option value="' + n.replace(/"/g, '&quot;') + '">').join('');

    shopTabs.innerHTML = CATS.map((c) =>
      '<button type="button" class="btn ' + (c.id === tab ? '' : 'btn-secondary') + ' shop-tab" data-tab="' + c.id + '">' + c.label + '</button>').join('');

    shopGrid.classList.toggle('shop-grid-single', tab === 'friend' || tab === 'name');
    if (tab === 'name') {
      shopGrid.innerHTML = '<div class="shop-mission">' + nameCardHTML(name, coins) + '</div>';
      return;
    }
    if (tab === 'friend') {
      // The "Play with a new friend" mission card lives only in its own section
      shopGrid.innerHTML = '<div class="shop-mission">' + friendMissionHTML(name) + '</div>';
      return;
    }

    shopGrid.innerHTML = ITEMS[tab].map((it) => {
      const owned = isOwned(name, tab, it), eqd = isEquipped(name, tab, it);
      let btn;
      if (owned && eqd) {
        btn = tab === 'title'
          ? '<button type="button" class="btn btn-secondary" data-act="remove" data-cat="' + tab + '" data-id="' + it.id + '">Remove</button>'
          : '<button type="button" class="btn btn-secondary" disabled>Equipped</button>';
      } else if (owned) {
        btn = '<button type="button" class="btn" data-act="equip" data-cat="' + tab + '" data-id="' + it.id + '">Equip</button>';
      } else {
        const can = coins >= it.price;
        btn = '<button type="button" class="btn ' + (can ? '' : 'btn-secondary') + '" data-act="buy" data-cat="' + tab + '" data-id="' + it.id + '"' + (can ? '' : ' aria-disabled="true"') + '><i class="coin-ico"></i>' + it.price + '</button>';
      }
      return '<div class="shop-item' + (eqd ? ' is-equipped' : '') + (owned ? ' is-owned' : '') + '">' +
        previewHTML(tab, it) +
        '<div class="shop-item-name">' + it.name + '</div>' +
        '<div class="shop-item-note">' + (it.note || '') + '</div>' + btn + '</div>';
    }).join('');
  }

  /* ---------------- Name Change Card ---------------- */
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
  function nameCardHTML(name, coins) {
    const locked = !!window.qcNameLocked, inRoom = mode() !== 'local';
    const can = !locked && !inRoom && coins >= NAME_CARD_PRICE;
    const note = locked ? 'Your name comes from your CrazyGames account, so it cannot be changed here.'
      : inRoom ? 'Leave your room first, then you can use a Name Change Card.'
      : 'This is the only way to change your display name. Your coins, items and stats stay with you.';
    return '<div class="shop-mission-ico">&#127915;</div>' +
      '<div class="shop-mission-main">' +
        '<div class="shop-mission-title">Name Change Card</div>' +
        '<div class="shop-mission-sub">' + note + '</div>' +
        '<div class="shop-mission-sub">Current name: <b>' + esc(name) + '</b></div>' +
        (locked ? '' : '<input type="text" id="shop-newname" class="online-input" maxlength="20" placeholder="New name" autocomplete="off"' + (inRoom ? ' disabled' : '') + '>') +
      '</div>' +
      (locked ? '' : '<button type="button" class="btn' + (can ? '' : ' btn-secondary') + '" data-act="rename" data-cat="name" data-id="card"' + (can ? '' : ' aria-disabled="true"') + '><i class="coin-ico"></i>' + NAME_CARD_PRICE + ' Use card</button>');
  }
  // Returns true when the name was changed. A refused name or a missing coin never costs anything.
  function useNameCard(raw) {
    if (window.qcNameLocked) { say('Your name comes from your CrazyGames account.', true); return false; }
    if (mode() !== 'local') { say('Leave your room first, then use the card.', true); return false; }
    if (S()) { say('Name cards are not available with the online wallet yet.', true); return false; }
    const old = activeName(), a = acct(old);
    const wanted = String(raw || '').replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 20);
    if (!wanted) { say('Type the new name first.', true); return false; }
    if (wanted === old) { say('That is already your name.', true); return false; }
    if (a.coins < NAME_CARD_PRICE) { say('Not enough coins. You need ' + (NAME_CARD_PRICE - a.coins) + ' more.', true); return false; }
    const err = typeof window.qcSetName === 'function' ? window.qcSetName(wanted) : 'Name change is not available.';
    if (err) { say(err, true); return false; }
    a.coins -= NAME_CARD_PRICE; save();
    // Wins, streak and colour themes follow the player to the new name (the old record is left as it was)
    try {
      const P = JSON.parse(localStorage.getItem('quantum_core_profiles') || '{}'), neu = activeName();
      if (P[old] && !P[neu]) { P[neu] = JSON.parse(JSON.stringify(P[old])); localStorage.setItem('quantum_core_profiles', JSON.stringify(P)); }
    } catch (e) {}
    updateChip(false); refreshNodeRows(); ching();
    say('Name changed to ' + activeName() + '.');
    return true;
  }

  function equip(name, cat, id) {
    const a = acct(name);
    if (cat === 'plasma') {
      if (typeof updateProfileStats === 'function') updateProfileStats(name, { selectedTheme: id });
      refreshNodeRows();
    } else {
      a.eq[cat] = id;
      const srv = S();
      if (srv) queue(() => srv.equip(cat, id).then((w) => applyServer(w, name)));
    }
    save();
  }

  function buy(name, cat, id) {
    const it = findItem(cat, id), a = acct(name);
    if (!it || isOwned(name, cat, it)) return;
    if (a.coins < it.price) { say('Not enough coins. You need ' + (it.price - a.coins) + ' more.', true); return; }
    const srv = S();
    if (srv) {
      // Server wallet: the server checks the price and takes the coins
      queue(() => srv.buy(cat, id).then((w) => {
        applyServer(w, name);
        if (cat === 'plasma') equip(name, cat, id);   // plasma colors are equipped on the profile, not the wallet
        renderShop();
        if (typeof applyTitles === 'function') applyTitles();
        ching();
        say(it.name + ' unlocked and equipped.');
      }).catch((e) => { say(e.message, true); syncWallet(); }));
      return;
    }
    a.coins -= it.price;
    a.owned[cat].push(it.id);
    save();
    equip(name, cat, id);
    updateChip(false);
    ching();
    say(it.name + ' unlocked and equipped.');
  }

  shopGrid.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-act]');
    if (!b || b.disabled) return;
    const name = activeName(), cat = b.dataset.cat, id = b.dataset.id, act = b.dataset.act;
    if (act === 'rename') {
      const inp = shopGrid.querySelector('#shop-newname');
      if (useNameCard(inp ? inp.value : '')) renderShop();
      return;
    }
    if (act === 'buy') buy(name, cat, id);
    else if (act === 'equip') { equip(name, cat, id); say('Equipped.'); }
    else if (act === 'remove') { equip(name, cat, ''); say('Title removed.'); }
    renderShop();
    if (typeof applyTitles === 'function') applyTitles();
  });
  shopGrid.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target && e.target.id === 'shop-newname') { if (useNameCard(e.target.value)) renderShop(); }
  });
  shopTabs.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-tab]');
    if (b) { tab = b.dataset.tab; renderShop(); }
  });
  shopProfile.addEventListener('change', () => {
    const n = cleanName(shopProfile.value);
    if (!n) { renderShop(); return; }
    try { localStorage.setItem(ACTIVE_KEY, n); } catch (e) {}
    updateChip(false);
    renderShop();
  });

  function openShop() { shop.style.display = 'flex'; renderShop(); }
  function closeShop() { shop.style.display = 'none'; refreshNodeRows(); }
  chip.addEventListener('click', openShop);
  shop.querySelector('#shop-close').addEventListener('click', closeShop);
  shop.addEventListener('click', (e) => { if (e.target === shop) closeShop(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && shop.style.display !== 'none') closeShop(); });

  // Victory-screen summary
  const summary = document.createElement('div');
  summary.id = 'coin-summary'; summary.className = 'coin-summary'; summary.style.display = 'none';
  const rematch = document.getElementById('victory-rematch-panel');
  if (rematch && rematch.parentNode) rematch.parentNode.insertBefore(summary, rematch);
  let matchEarn = {};
  function renderSummary() {
    if (ranked && typeof gameConfig !== 'undefined' && gameConfig.ranked) {
      const net = ranked.net || 0;
      summary.innerHTML = '<i class="coin-ico"></i> ' + (ranked.pending
        ? 'Online result: waiting for the other players to confirm the winner...'
        : ranked.unconfirmed
          ? 'Online result: not confirmed yet. Your coins update once the other players report.'
          : 'Online result: ' + (net >= 0 ? '+' : '') + net + ' coins');
      summary.style.display = 'flex';
      return;
    }
    const parts = Object.keys(matchEarn).map((n) => (window.escapeHTML ? window.escapeHTML(n) : String(n).replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';')) + ' +' + matchEarn[n]);
    if (!parts.length) { summary.style.display = 'none'; return; }
    summary.innerHTML = '<i class="coin-ico"></i> Coins earned: ' + parts.join(', ');
    summary.style.display = 'flex';
  }

  // Titles shown on the arena cards
  function applyTitles() {
    if (typeof gameConfig === 'undefined' || !gameConfig.players) return;
    gameConfig.players.forEach((p) => {
      if (p.type !== 'human') return;
      if (p.name === activeName() && typeof myPlayerId !== 'undefined' && myPlayerId !== null && p.id !== myPlayerId) return;   // same name, different player: do not show my title on them
      const a = peek(p.name);
      if (!a || !a.eq.title) return;
      const it = findItem('title', a.eq.title);
      const role = document.querySelector('#player-card-' + p.id + ' .node-header');
      if (!role || !it || role.querySelector('.node-title')) return;
      const s = document.createElement('span');
      s.className = 'node-title'; s.textContent = it.name;
      role.appendChild(s);
    });
  }
  const nodesEl = document.getElementById('nodes-container');
  if (nodesEl && window.MutationObserver) new MutationObserver(applyTitles).observe(nodesEl, { childList: true });
  window.applyTitles = applyTitles;

  /* ---------------- Ranked wallet actions ---------------- */
  let ranked = null;            // { me, paid, settled, size } for the current ranked match
  const rankedSeen = {};

  function spend(name, amount) {
    const a = acct(name), t = Math.min(a.coins, amount);
    a.coins -= t; save();
    updateChip(false);
    popup(null, 'coin-chip', '-' + t, 'Entry fee', 'loss');
    return t;
  }
  function credit(name, amount, label) {
    if (!amount) return;
    const a = acct(name);
    a.coins += amount; save();
    if (name === activeName()) updateChip(true);
    popup(null, 'victory-winner-name', '+' + amount, label);
    ching();
  }
  // Server wallet: every player reports who won; the server pays once more than half agree.
  // Reporting again is safe, so we ask every few seconds until the match is settled.
  function serverSettle(r, winnerName) {
    const srv = S();
    let tries = 0;
    r.pending = true; renderSummary();
    const finish = (res) => {
      r.pending = false;
      r.unconfirmed = !(res && res.settled);
      if (res) {
        applyServer(res, r.me);
        r.net = res.coins - r.before;
        if (res.settled && res.result === r.me) { popup(null, 'coin-chip', '+' + (r.net + r.paid), 'Winner payout'); ching(); }
        else if (res.settled && res.result === 'VOID') popup(null, 'coin-chip', '+' + r.paid, 'Match cancelled, fee refunded');
      }
      renderSummary();
    };
    const attempt = () => srv.report(r.matchId, winnerName).then((res) => {
      if (res.settled || ++tries >= 12) finish(res);
      else setTimeout(attempt, 2500);
    }).catch(() => {
      if (++tries >= 12) finish(null); else setTimeout(attempt, 2500);
    });
    queue(attempt);
  }
  function refundRanked() {
    if (!ranked || ranked.settled) return;
    ranked.settled = true;
    if (S()) { serverSettle(ranked, null); return; }   // cancelled: the players vote to refund
    if (ranked.paid > 0) {
      const a = acct(ranked.me);
      a.coins += ranked.paid; save();
      updateChip(true);
      popup(null, 'coin-chip', '+' + ranked.paid, 'Match cancelled, fee refunded');
    }
  }

  /* ---------------- Awarding ---------------- */
  function award(name, amount, label, playerId, anchorId) {
    amount = limited(name, amount);
    if (!amount) return;
    const a = acct(name);
    a.coins += amount; a.earned += amount;
    save();
    // With the server wallet, the server adds the coins too (max 50 per call, 100 per day) and its balance wins
    const srv = S();
    if (srv && name === activeName()) queue(() => srv.earn(amount).then((w) => applyServer(w, name)));
    matchEarn[name] = (matchEarn[name] || 0) + amount;
    if (name === activeName()) updateChip(true);
    popup(playerId, anchorId, '+' + amount, label);
    ching();
  }

  function payGameOver() {
    if (typeof gameConfig === 'undefined') return;
    const alive = gameConfig.players.filter((p) => p.isAlive);
    const winner = alive.length === 1 ? alive[0] : null;
    if (ranked && !ranked.settled) {
      ranked.settled = true;
      if (S()) {
        serverSettle(ranked, winner ? winner.name : null);
      } else {
        const won = !!(winner && winner.name === ranked.me && (typeof myPlayerId === 'undefined' || myPlayerId === null || winner.id === myPlayerId));
        const payout = won ? (RANKED.prize[ranked.size] || 0) : 0;
        if (payout) credit(ranked.me, payout, 'Winner payout');
        ranked.net = payout - ranked.paid;
      }
    }
    // payGameOver only runs once the whole match has finished (game over screen). Aborted or abandoned matches never reach it.
    // Per-round rewards (round wins, "Win N rounds" missions) are paid in tick() as each round is won, not here.
    eligible().forEach((p) => {
      rateFor(p.name);
      countMatch(p.name);
      friendMission(p.name);
      const won = !!(winner && winner.id === p.id);
      const streakNow = won ? ((window.getProfile ? window.getProfile(p.name).currentStreak : 1) || 1) : 0;
      addMission(p.name, 'matchEnd', { won, level: aiLevelNow(), streak: streakNow });
      award(p.name, EARN.finish, 'Match complete', null, 'victory-winner-name');
      if (winner && winner.id === p.id) {
        const streak = (window.getProfile ? window.getProfile(p.name).currentStreak : 1) || 1;
        const bonus = Math.min(EARN.streakCap, EARN.streakStep * Math.max(0, streak - 1));
        award(p.name, EARN.matchWin + bonus, bonus ? 'Victory + ' + streak + '-win streak' : 'Victory', null, 'victory-winner-name');
      }
    });
    renderSummary();
  }

  const seen = { len: 0, round: null, paid: false };
  let lastName = null;
  function tick() {
    if (typeof gameState === 'undefined' || typeof gameConfig === 'undefined' || !gameConfig.players) return;
    const name = activeName();
    if (name !== lastName) { lastName = name; updateChip(false); syncWallet(); }

    const ph = gameState.phase, hist = gameState.history || [], len = hist.length, rd = gameState.currentRound || 1;
    // Ranked online match: take the entry fee once, when the match starts
    if (gameConfig.ranked && gameConfig.matchId && ph !== 'setup' && !rankedSeen[gameConfig.matchId]) {
      rankedSeen[gameConfig.matchId] = true;
      const me = window.Network ? window.Network.getDisplayName() : null;
      if (me && gameConfig.players.some((p) => p.type === 'human' && p.name === me)) {
        const before = (peek(me) || { coins: 0 }).coins;
        ranked = { me, before, matchId: gameConfig.matchId, paid: spend(me, gameConfig.entryFee || RANKED.fee), settled: false, size: gameConfig.players.length };
        const srv = S();
        if (srv) {
          // Server wallet: the server takes the 25 entry fee and records you as a player in this match
          queue(() => srv.joinRanked(ranked.matchId, ranked.size, me).then((w) => applyServer(w, me)).catch((e) => {
            popup(null, 'coin-chip', 'Entry fee failed', e.message, 'loss');
            syncWallet();
          }));
        }
      }
    }
    if (ph === 'setup') ranked = null;

    const reset = seen.round === null || ph === 'setup' || len < seen.len || rd < seen.round;
    if (reset) {
      seen.len = len; seen.round = rd; seen.paid = ph === 'game_over';
      if (ph !== 'game_over') { matchEarn = {}; matchRate = {}; summary.style.display = 'none'; }
      return;
    }
    if (len > seen.len) {
      for (let i = seen.len; i < len; i++) {
        const rec = hist[i] || {};
        const ids = rec.winnerIds || (rec.winnerId ? [rec.winnerId] : []);
        eligible().forEach((p) => {
          if (!ids.includes(p.id)) return;
          award(p.name, EARN.roundWin, 'Round win', p.id);
          const pick = rec.choices ? rec.choices[p.name] : null;
          addMission(p.name, 'roundWin', { pick: typeof pick === 'number' ? pick : 50, target: rec.target, avg: rec.average, exact: !!rec.exactMatchHit, level: aiLevelNow() });
        });
      }
      seen.len = len;
    }
    if (rd > seen.round) {
      // no coins for just surviving a round: only round wins pay
      seen.round = rd;
    }
    if (ph === 'game_over' && !seen.paid) {
      seen.paid = true;
      setTimeout(payGameOver, 700);
    }
  }
  // Mission card on the home screen (only visible while the setup screen is showing)
  const homeMission = document.createElement('div');
  homeMission.id = 'home-mission'; homeMission.className = 'glass-panel mission-card';
  const setupEl = document.getElementById('setup-screen');
  if (setupEl && setupEl.parentNode) setupEl.parentNode.insertBefore(homeMission, setupEl.nextSibling);   // under the main card
  let homeShown = '';
  function updateHomeMission() {
    if (!document.body.classList.contains('setup-active')) return;
    const html = missionHTML(activeName());
    if (html !== homeShown) { homeShown = html; homeMission.innerHTML = html; }
  }
  setInterval(tick, 250);
  setInterval(updateHomeMission, 500);
  updateHomeMission();
  updateChip(false);
  syncWallet();

  /* ---------------- Public API (used by arena3d.js) ---------------- */
  window.Coins = {
    activeName,
    balance: (n) => { const a = peek(n || activeName()); return a ? a.coins : 0; },
    equipped: (n) => equippedFor(n),
    reactorColor: () => {
      const it = findItem('core', equippedFor(activeName()).core) || ITEMS.core[0];
      return it.hex;
    },
    award,
    refundRanked,
    RANKED,
    open: openShop,
    close: closeShop
  };
})();
