// seal.js - friend rooms: picks stay hidden until everyone has locked (commit, then reveal)
(function () {
  'use strict';
  const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
  const hash = async (v, salt) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v + ':' + salt)));
  const newSalt = () => hex(crypto.getRandomValues(new Uint8Array(16)));
  const rid = () => gameState.currentRound;

  function init() {
    const net = window.Network;
    const send = net.sendInputToHost.bind(net), broadcast = net.broadcastState.bind(net);
    window.qcSendAction = (a) => send(a);   // button taps (not number picks) go straight to the host device
    const check = window.checkAllInputsReceived, sync = window.syncClientFromHost;
    let mine = null, host = null, seals = {}, hostSeen = null;

    /* ---- guest ---- */
    net.sendInputToHost = async (value) => {
      const m = mine = { round: rid(), value, salt: newSalt(), opened: false };
      send({ commit: await hash(value, m.salt), round: m.round });
    };
    const beginBtn = document.getElementById('btn-arena-action');
    const ackBtn = document.getElementById('btn-ack-rule-notice');
    const queueLen = () => (gameState.ruleNoticeQueue || []).length;
    // Every player can press the round buttons on their own; the host's device runs the step
    const labels = { arena: 'Meltdowns and Begin', reveal: 'Execute Evaluation', meltdown_check: 'Meltdowns and Begin' };
    const labelFor = (ph) => (ph === 'arena' ? roundStartLabel() : labels[ph]);   // "Begin Inputs" only right after a real meltdown
    // Every player moves through the results on their own device. Host updates that are further on are held until this player has pressed.
    const STEP = { arena: 0, input: 1, reveal: 2, meltdown_check: 3, rule_notice: 4, game_over: 5 };
    const pos = (g) => g.currentRound * 10 + STEP[g.phase];
    const reading = () => gameState.phase === 'reveal' || gameState.phase === 'meltdown_check';
    let latest = null, ending = false, endsAt = 0;
    function startClock() {   // this player's own countdown
      const secs = gameState.phase === 'reveal' ? 1 : meltdownPending() ? 5 : (gameState.beginDelay || 20);
      endsAt = window.qcGuestEnd = Date.now() + secs * 1000;
    }
    function catchUp() {
      if (latest && !reading() && pos(latest.gameState) >= pos(gameState)) { const p = latest; latest = null; window.syncClientFromHost(p); }
    }
    // An eliminated player only watches: follow the host exactly, with no own countdown, no held updates and no rule popups
    const isOut = (cfg) => !!cfg && cfg.players.some((p) => p.id === myPlayerId && !p.isAlive);
    function quietPopups() { guestRuleQueue = []; hideRuleNoticeModal(); hideMultiplierPopup(); }
    function ownStep() {
      if (gameState.phase === 'reveal') {
        window.handleArenaAction('self');
        startClock();
      } else if (gameConfig.players.filter((p) => p.isAlive && p.stability > -10).length <= 1) {
        ending = true;   // the match result (stats, coins) comes from the host
        beginBtn.style.display = 'none';
        document.getElementById('arena-instructions').textContent = 'Waiting for the final result...';
        if (latest && latest.gameState.phase === 'game_over') { gameState.phase = 'rule_notice'; catchUp(); }
      } else {
        window.handleArenaAction('self');
        if (gameState.phase === 'rule_notice') {   // show this player's own popup and carry on underneath it
          guestRuleQueue = (gameState.ruleNoticeQueue || []).slice();
          gameState.ruleNoticeQueue = [];
          gameState.meltdownBegin = false; gameState.rulePopupBegin = true;   // same as the host's Got It: full seconds after a rule popup
          finishMeltdownAndAdvanceRound();
          if (guestRuleQueue.length) { showRuleNotice(guestRuleQueue[0], { announce: true }); ackBtn.style.display = 'block'; }
        }
        window.qcGuestEnd = null;
        beginBtn.textContent = roundStartLabel();
        beginBtn.style.display = window.qcDead && window.qcDead() ? 'none' : 'block';
        catchUp();
        // One press is enough (same as the host): open this player's number picker now, unless there is a popup to read or a 5 s "Begin Inputs" after a meltdown
        if (!guestRuleOpen() && !beginInputsMode() && !multiplierPopupDue()) qcGuestBegin();
      }
    }
    // This player pressed Got it (or it timed out): carry on to the next round without waiting for the host
    window.qcRuleRead = () => {
      if (!isOnlineClient() || gameState.phase !== 'rule_notice') return;
      gameState.ruleNoticeQueue = [];
      gameState.meltdownBegin = false; gameState.rulePopupBegin = true;
      finishMeltdownAndAdvanceRound();
      window.qcGuestEnd = null;
      beginBtn.textContent = roundStartLabel();
      beginBtn.style.display = window.qcDead && window.qcDead() ? 'none' : 'block';
      catchUp();
    };
    beginBtn.addEventListener('click', () => {
      if (!isOnlineClient()) return;
      const ph = gameState.phase;
      if (ph === 'arena' || ph === 'input') qcGuestBegin();
      else if (!ending && reading()) ownStep();
    });
    setInterval(() => {
      if (isOnlineClient() && !isOut(gameConfig) && !ending && reading() && endsAt && Date.now() >= endsAt) { endsAt = 0; ownStep(); }
    }, 250);
    ackBtn.addEventListener('click', () => {
      if (isOnlineClient() && guestRuleOpen()) guestAckRule();   // each player closes their own rule popup
    });
    const apply = (payload) => {
      const n = payload.gameState;
      const out = isOut(gameConfig) || isOut(payload.gameConfig);
      if (out && n.phase !== 'setup') ending = false;
      if (!out && n.phase !== 'setup' && gameState.phase !== 'setup' && gameState.phase !== 'game_over') {
        if (ending && n.phase !== 'game_over') { latest = payload; return; }
        if (!ending && reading() && pos(n) > pos(gameState)) { latest = payload; return; }
        if (n.phase !== 'game_over' && pos(n) < pos(gameState)) return;   // this player is already further on
      }
      if (ending && n.phase !== 'game_over' && n.phase !== 'setup') return;
      ending = false; latest = null;
      const before = gameState.phase + rid();
      sync(payload);
      const g = gameState;
      if (reading() && before !== g.phase + rid()) startClock();
      if (g.phase === 'arena' && typeof g.beginLeft === 'number') { window.qcGuestEnd = Date.now() + g.beginLeft * 1000; window.qcGuestEndRound = g.currentRound; }   // same countdown as the host's
      if (labels[g.phase]) {
        beginBtn.textContent = labelFor(g.phase);
        beginBtn.style.display = (window.qcDead && window.qcDead()) ? 'none' : 'block';
      }
      // Own Begin button: shown to every player who has not opened their picker yet (round start and while inputs are open)
      if (g.phase === 'arena' || g.phase === 'input') {
        const gm = gameConfig.players.find((x) => x.id === myPlayerId);
        const mustBegin = !!gm && gm.isAlive && gm.lastChoice === null && guestBeganRound !== g.currentRound && !(window.qcDead && window.qcDead());
        if (mustBegin) { if (!beginBtn.textContent.startsWith(labelFor('arena'))) beginBtn.textContent = labelFor('arena'); beginBtn.style.display = 'block'; }
        else beginBtn.style.display = 'none';
      }
      if (guestRuleOpen()) ackBtn.style.display = 'block';
      if (isOut(gameConfig)) quietPopups();
      if (mine && mine.round !== g.currentRound) mine = null;
      if (g.phase === 'input') {
        if (g.hostSeal && (!hostSeen || hostSeen.round !== g.currentRound)) hostSeen = { round: g.currentRound, seal: g.hostSeal };
        if (g.openSeals && mine && !mine.opened) { mine.opened = true; send({ value: mine.value, salt: mine.salt, round: mine.round }); }
      } else if (g.phase === 'reveal' && hostSeen && hostSeen.round === g.currentRound) {
        const seen = hostSeen; hostSeen = null;
        const p = gameConfig.players.find((x) => x.id === g.hostId);
        hash(p && p.lastChoice, g.hostSalt).then((h) => {
          if (h !== seen.seal) alert('Warning: the host\'s number does not match what was locked.');
        });
      }
      if (window.qcTickNow) window.qcTickNow();   // decide right now (own countdown, auto begin) instead of up to 0.25 s later
    };

    // Eliminated player: show every state in order, and keep each round result on screen for a few seconds,
    // even when the host has already moved on
    const RESULT_MS = 3000;
    let backlog = [], holdUntil = 0, drainTimer = null;
    function drain() {
      drainTimer = null;
      while (backlog.length) {
        const wait = holdUntil - Date.now();
        if (wait > 0) { drainTimer = setTimeout(drain, wait); return; }
        const p = backlog.shift();
        apply(p);
        holdUntil = p.gameState.phase === 'meltdown_check' ? Date.now() + RESULT_MS : 0;
      }
    }
    window.syncClientFromHost = (payload) => {
      if (payload.gameState.phase !== 'setup' && (isOut(gameConfig) || backlog.length)) { backlog.push(payload); if (!drainTimer) drain(); return; }
      backlog = []; holdUntil = 0; clearTimeout(drainTimer); drainTimer = null;
      apply(payload);
    };

    /* ---- host ---- */
    const hostPlayer = () => gameConfig.players.find((p) => p.id === myPlayerId);
    async function sealHost() {
      const p = hostPlayer();
      if (!p || p.lastChoice === null || (host && host.round === rid())) return host && host.ready;
      const h = host = { round: rid(), salt: newSalt() };
      h.ready = hash(p.lastChoice, h.salt).then((seal) => { h.seal = seal; });
      await h.ready;
      if (gameState.phase === 'input') net.broadcastState({ gameConfig, gameState, peerToPlayerMap });
    }
    const early = new Map();   // picks from players who are ahead of the host
    function takeEarly() {
      early.forEach((m, id) => {
        if (m.data.choice.round > rid()) return;
        early.delete(id);
        net.events.onClientInput(m.peerId, m.data);
      });
    }
    /* A player whose connection is gone cannot come back into a running match, so stop waiting for them */
    const gone = new Set();
    function dropGone() {
      if (!gone.size || !isOnlineHost() || !['arena', 'input', 'rule_notice'].includes(gameState.phase)) return false;   // during results: applied when the next round starts
      let dropped = false;
      gone.forEach((peer) => {
        const p = gameConfig.players.find((x) => x.id === peerToPlayerMap[peer]);
        gone.delete(peer);
        if (!p || !p.isAlive) return;
        p.isAlive = false; p.stability = -10; p.lastChoice = null; dropped = true;
        early.delete(p.id);
        updatePlayerLiquidUI(p.id);
        const badge = document.getElementById(`node-val-${p.id}`);
        if (badge) { badge.textContent = 'OFFLINE'; badge.className = 'node-value-badge disqualified'; }
      });
      if (dropped) {
        syncRulesForAliveCount();
        setTimeout(() => {
          const left = gameConfig.players.filter((p) => p.isAlive);
          if (gameState.phase === 'game_over' || gameState.phase === 'setup') return;
          if (left.length <= 1) declareGameOver(left);
          else if (gameState.phase === 'input') window.checkAllInputsReceived();
        }, 0);
      }
      return dropped;
    }
    // An eliminated host has no button to press. As soon as every living player has locked a number, move straight on
    // instead of making them sit through the host's countdown.
    setInterval(() => {
      if (!isOnlineHost()) return;
      const h = hostPlayer(), ph = gameState.phase;
      if (!h || h.isAlive || (ph !== 'meltdown_check' && ph !== 'arena')) return;
      const living = gameConfig.players.filter((p) => p.isAlive && p.type === 'human');
      const nextRound = ph === 'meltdown_check' ? rid() + 1 : rid();
      const ready = (p) => (ph === 'arena' && p.lastChoice !== null) || (early.has(p.id) && early.get(p.id).data.choice.round === nextRound);
      if (living.length && living.every(ready)) window.handleArenaAction('guest');
    }, 250);

    const lost = net.events.onConnectionLost;
    net.events.onConnectionLost = (message, peer) => {
      if (lost) lost(message, peer);
      if (!isOnlineHost() || !peer || gameState.phase === 'setup' || gameState.phase === 'game_over') return;
      gone.add(peer);
      if (dropGone()) net.broadcastState({ gameConfig, gameState, peerToPlayerMap });
    };
    net.broadcastState = (data) => {
      dropGone();
      const g = data.gameState;
      if (g.currentRound === 1 && g.phase === 'setup') early.clear();
      if (early.size && (g.phase === 'arena' || g.phase === 'input')) setTimeout(takeEarly, 0);
      g.beginDelay = window.qcCfg ? window.qcCfg.next : 20;   // seconds before Begin Inputs starts by itself: set by the host, same for the whole room
      g.beginLeft = window.qcBeginLeft ? window.qcBeginLeft() : null;
      if (g.phase !== 'input') return broadcast(data);
      sealHost();
      g.hostId = myPlayerId;
      g.hostSeal = host && host.round === g.currentRound ? host.seal : null;
      g.hostSalt = null;
      // Never send a real number while inputs are open
      const players = data.gameConfig.players.map((p) => (p.lastChoice === null ? p : Object.assign({}, p, { lastChoice: 'sealed' })));
      broadcast(Object.assign({}, data, { gameConfig: Object.assign({}, data.gameConfig, { players }) }));
    };

    function finish(round) {
      if (!gameState.openSeals || rid() !== round || gameState.phase !== 'input') return;
      gameConfig.players.forEach((p) => { if (p.lastChoice === 'sealed') p.lastChoice = null; });
      gameState.openSeals = false;
      gameState.hostSalt = host && host.round === round ? host.salt : null;
      const salt = gameState.hostSalt;
      check(true);
      gameState.hostSalt = salt;
    }
    window.checkAllInputsReceived = async (timedOut) => {
      if (!isOnlineHost() || gameState.phase !== 'input') return check(timedOut);
      const done = gameConfig.players.every((p) => !p.isAlive || p.type !== 'human' || p.lastChoice !== null);
      if (gameState.openSeals || (!done && !timedOut)) return;
      gameState.openSeals = true;
      const round = rid();
      await sealHost();
      if (!gameConfig.players.some((p) => p.lastChoice === 'sealed')) return finish(round);
      net.broadcastState({ gameConfig, gameState, peerToPlayerMap });
      setTimeout(() => finish(round), 8000);   // a guest who never opens counts as no input
    };

    net.events.onClientInput = async (peerId, data) => {
      const c = data.choice, p = gameConfig.players.find((x) => x.id === peerToPlayerMap[peerId]);
      if (c && (c.action === 'ack' || c.action === 'began')) {   // messages from joined players
        if (!isOnlineHost() || !p || c.round !== rid()) return;
        if (c.action === 'began') {   // this player opened their own picker: their own 3 minutes start now
          if (p.isAlive && p.lastChoice === null && window.qcMarkBegan) window.qcMarkBegan(p.id, false);
          return;
        }
        if (c.action === 'ack') {
          if (gameState.phase === 'rule_notice' && queueLen() === c.left) window.acknowledgeRuleNotice();
        }
        return;
      }
      if (isOnlineHost() && p && c && c.commit && c.round > rid()) { early.set(p.id, { peerId, data }); return; }
      if (!isOnlineHost() || !p || !p.isAlive || !c || c.round !== rid() || (gameState.phase !== 'input' && gameState.phase !== 'arena')) return;
      if (c.commit && !gameState.openSeals && p.lastChoice === null) {
        seals[p.id] = { round: c.round, commit: c.commit };
        p.lastChoice = 'sealed';
        const badge = document.getElementById(`node-val-${p.id}`);
        if (badge) { badge.textContent = 'LOCKED'; badge.className = 'node-value-badge locked'; }
        net.broadcastState({ gameConfig, gameState, peerToPlayerMap });
        if (gameState.phase === 'input') window.checkAllInputsReceived();   // in the arena the round is checked once the host starts inputs
      } else if (gameState.openSeals && p.lastChoice === 'sealed') {
        const s = seals[p.id];
        const ok = Number.isInteger(c.value) && c.value >= 0 && c.value <= 100 && s && s.round === c.round &&
          (await hash(c.value, c.salt)) === s.commit;
        if (rid() !== c.round || p.lastChoice !== 'sealed') return;
        p.lastChoice = ok ? (isDuelInput() ? snapDuel(c.value) : c.value) : null;
        if (!gameConfig.players.some((x) => x.lastChoice === 'sealed')) finish(c.round);
      }
    };
  }
  document.addEventListener('DOMContentLoaded', init);
})();
