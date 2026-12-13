// telemetry.js - anonymous round statistics, used only to tune the AI (see telemetry-schema.sql).
// Sends NO names, IDs, IP-based data or profile info: only the numbers picked in each round.
// Off until you fill in the two values below. Players see a short notice and can say "No thanks".
(function () {
  'use strict';
  const ENDPOINT = '';      // e.g. 'https://abcdefgh.supabase.co/rest/v1/round_logs'
  const ANON_KEY = '';      // the Supabase "anon public" key (insert-only, see telemetry-schema.sql)
  const REQUIRE_OK = true;  // true: log only after the player taps OK on the notice. false: log until they tap "No thanks".
  const FLUSH_EVERY = 5;    // send after this many rounds (and when the tab is closed or hidden)
  const KEY = 'qc_telemetry';

  const enabled = !!(ENDPOINT && ANON_KEY);
  window.QCLog = { enabled, round: function () {} };
  if (!enabled) return;

  let consent = null;       // 'on' | 'off' | null (not asked yet)
  try { consent = localStorage.getItem(KEY); } catch (_) {}
  const allowed = () => (REQUIRE_OK ? consent === 'on' : consent !== 'off');

  let queue = [], matchId = null;
  const newId = () => (self.crypto && crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36));

  function flush() {
    if (!queue.length || !allowed()) { if (!allowed()) queue = []; return; }
    const body = JSON.stringify(queue); queue = [];
    try {
      fetch(ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: ANON_KEY, Authorization: 'Bearer ' + ANON_KEY, Prefer: 'return=minimal' },
        body, keepalive: true
      }).catch(() => {});
    } catch (_) {}
  }
  addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); });

  // Called by script.js after every finished round
  window.QCLog.round = function (rec, players, config) {
    try {
      if (!allowed()) return;
      if (typeof window.Network !== 'undefined' && window.Network.getMode && window.Network.getMode() === 'client') return; // only the host/local game records, so rounds are not counted twice
      if (rec.round === 1 || !matchId) matchId = newId();
      const dq = new Set(rec.disqualifiedIds || []);
      const human = [], bot = [];
      let winnerType = 'none';
      players.forEach((p) => {
        const v = rec.choices ? rec.choices[p.name] : null;
        if (v === null || v === undefined || typeof v !== 'number') return;
        (p.type === 'human' ? human : bot).push(Math.max(0, Math.min(100, Math.round(v))));
        if (rec.winnerId === p.id || (rec.winnerIds || []).indexOf(p.id) !== -1) winnerType = p.type === 'human' ? 'human' : 'ai';
      });
      if (!human.length) return;      // nothing to learn from a round with no human pick
      queue.push({
        match_id: matchId,
        round: Math.min(99, rec.round | 0),
        mult: Math.round((rec.multiplier || 0.8) * 100) / 100,
        n_players: players.length,
        n_picks: human.length + bot.length,
        n_dq: dq.size,
        human_picks: human,
        bot_picks: bot,
        avg: Math.round(rec.average * 100) / 100,
        target: Math.round(rec.target * 100) / 100,
        winner: winnerType,
        ai_level: config.aiLevel || 'medium',
        rules: Object.keys(config.rules || {}).filter((k) => config.rules[k]),
        mode: (window.Network && window.Network.getMode && window.Network.getMode() === 'host') ? 'host' : 'local'
      });
      if (queue.length >= FLUSH_EVERY) flush();
    } catch (_) {}
  };

  // One-time notice
  if (consent === null) {
    const show = () => {
      const bar = document.createElement('div');
      bar.setAttribute('role', 'dialog');
      bar.style.cssText = 'position:fixed;left:8px;right:8px;bottom:8px;z-index:9999;max-width:520px;margin:0 auto;padding:12px 14px;border-radius:10px;background:rgba(10,13,22,.96);border:1px solid rgba(0,229,255,.35);color:#cfe8ff;font:13px/1.4 Outfit,sans-serif;display:flex;gap:10px;align-items:center;flex-wrap:wrap;';
      bar.innerHTML = '<span style="flex:1 1 220px">To make the AI smarter, the game can record <b>anonymous</b> round numbers (the numbers picked, never names or personal data). OK?</span>';
      const mk = (txt, val, strong) => {
        const b = document.createElement('button'); b.type = 'button'; b.textContent = txt;
        b.style.cssText = 'padding:7px 14px;border-radius:8px;border:1px solid rgba(0,229,255,.5);cursor:pointer;font:600 12px Orbitron,sans-serif;' + (strong ? 'background:#00e5ff;color:#05060b;' : 'background:transparent;color:#cfe8ff;');
        b.onclick = () => { consent = val; try { localStorage.setItem(KEY, val); } catch (_) {} bar.remove(); };
        return b;
      };
      bar.appendChild(mk('OK', 'on', true)); bar.appendChild(mk('No thanks', 'off', false));
      document.body.appendChild(bar);
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', show); else show();
  }
})();
