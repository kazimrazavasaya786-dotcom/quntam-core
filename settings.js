// settings.js - settings menu, 3 minute input timer, automatic reveal and next round
// In a friends room the "Begin Inputs" seconds come from the host's setting and apply to every player in that room.
(function () {
  'use strict';
  const INPUT_MS = 180000, MELTDOWN_MS = 5;   // MELTDOWN_MS: seconds before the next round when a player melts down
  const cfg = { music: true, sound: true, next: 20 };
  window.qcCfg = cfg;
  try { Object.assign(cfg, JSON.parse(localStorage.getItem('qc_settings') || '{}')); } catch (e) {}
  window.qcCfg = cfg;   // read by seal.js so joined players see the host's delay
  const $ = (id) => document.getElementById(id);

  // Music and sound effects are muted separately
  const audio = window.quantumAudio;
  if (audio) {
    const proto = Object.getPrototypeOf(audio);
    Object.getOwnPropertyNames(proto).filter((n) => /^(play|start)/.test(n)).forEach((n) => {
      const orig = audio[n].bind(audio);
      const key = /^start/.test(n) ? 'music' : 'sound';
      audio[n] = (...args) => {
        if (!cfg[key]) return undefined;
        if (key === 'sound') {
          // Same on phone and laptop: a sound is played right now or not at all. While the tab is hidden or the browser
          // still blocks audio, sounds are dropped instead of piling up and all playing together when it wakes up.
          if (document.hidden) return undefined;
          if (!audio.ctx) { try { audio.init(); } catch (e) {} }
          const c = audio.ctx;
          if (c && c.state !== 'running') {
            // Phones unlock audio a moment after the first tap: play that sound once it unlocks (if that takes under 0.4 s), drop it if it takes longer
            const t0 = Date.now();
            try {
              const r = c.resume();
              if (r && r.then) r.then(() => { if (Date.now() - t0 < 400 && c.state === 'running' && !document.hidden) orig(...args); }).catch(() => {});
            } catch (e) {}
            return undefined;
          }
        }
        return orig(...args);
      };
    });
  }

  function init() {
    document.body.insertAdjacentHTML('beforeend',
      '<button type="button" id="settings-btn" class="audio-toggle-btn" title="Settings" aria-label="Settings"><svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true" fill="none" stroke="currentColor"><circle cx="12" cy="12" r="9.5" stroke-width="3.5" stroke-dasharray="3.73 3.73"/><circle cx="12" cy="12" r="6" stroke-width="3.5"/></svg></button>' +
      '<div id="round-timer" role="timer" hidden></div>' +
      '<dialog id="settings-dialog"><h3>Settings</h3>' +
      '<label><input type="checkbox" id="set-music"> Music</label>' +
      '<label><input type="checkbox" id="set-sound"> Sound effects</label>' +
      '<label>Meltdowns and Begin timer <select id="set-next">' +
      [10, 20, 30, 40, 50, 60, 120].map((s) => `<option value="${s}">${s < 60 ? s + ' sec' : s / 60 + ' min'}</option>`).join('') +
      '</select></label><form method="dialog"><button class="btn">Done</button></form></dialog>');
    const music = $('set-music'), sound = $('set-sound'), next = $('set-next');
    music.checked = cfg.music; sound.checked = cfg.sound; next.value = cfg.next;
    // Joined players see the room's seconds (set by the host) but can't change them
    const nextNote = document.createElement('small');
    nextNote.style.cssText = 'display:block;opacity:.7;margin:-.2rem 0 .6rem';
    next.closest('label').insertAdjacentElement('afterend', nextNote);
    $('settings-btn').addEventListener('click', () => {
      const guest = isOnlineClient();
      next.disabled = guest;
      next.value = guest && gameState.beginDelay ? gameState.beginDelay : cfg.next;
      nextNote.textContent = guest ? 'Set by the host for this room.' : (isOnlineHost() ? 'Applies to everyone in your room.' : '');
      nextNote.style.display = nextNote.textContent ? '' : 'none';
      $('settings-dialog').showModal();
    });
    $('settings-dialog').addEventListener('change', () => {
      cfg.music = music.checked; cfg.sound = sound.checked;
      if (!next.disabled) cfg.next = Number(next.value);   // joined players can't change the room's seconds
      try { localStorage.setItem('qc_settings', JSON.stringify(cfg)); } catch (e) {}
      if (audio) {
        if (!cfg.music) { audio.stopTensionMusic(); audio.stopMenuAmbient(); }
        else { audio.init(); audio.startMenuAmbient(); }
      }
    });
    window.qcTickNow = tick;
    setInterval(tick, 250);
  }

  let ackSince = 0, key = '', since = 0, guestKey = null, guestSince = 0, scrolledKey = '', ownRound = 0, ownEnd = 0, lastMeltEnd = 0, ruleKey = '', ruleSince = 0;
  // Small screens: stop the 3D tubes being drawn over the bottom bar
  const small = window.matchMedia('(max-width: 600px), (max-width: 900px) and (max-height: 520px)');
  function clipTubes() {
    const stage = $('stage3d'), bar = document.querySelector('.arena-controls-card');
    if (!stage || !bar) return;
    const r = bar.getBoundingClientRect();
    stage.style.clipPath = small.matches && r.height ? `inset(0 0 ${Math.max(0, innerHeight - r.top)}px 0)` : '';
  }

  // Restarts the clock whenever the phase / round / button changes (also called just before the host sends a state)
  // A player who melted down never sees the round buttons (local, friends rooms and online); the game keeps going without them
  const humans = () => gameConfig.players.filter((p) => p.type === 'human');
  const me = () => gameConfig.players.find((p) => p.id === myPlayerId);
  const isDead = () => {
    if (!gameConfig.players.length) return false;
    if (isOnlineGame()) { const m = me(); return !!m && !m.isAlive; }
    return humans().length > 0 && !humans().some((p) => p.isAlive);   // local play: every human has melted down
  };
  const nobodyAlive = () => humans().length > 0 && !humans().some((p) => p.isAlive);   // no human is left to press anything
  const STEP_PHASES = ['arena', 'reveal', 'meltdown_check'];
  window.qcDead = () => STEP_PHASES.includes(gameState.phase) && isDead();
  const RULE_MS = 20;   // rule popup closes by itself after 20 seconds, whatever the Settings say
  const DEAD_MS = 3;   // seconds the game waits when no human is left

  function stepClock() {
    const phase = gameState.phase, btn = $('btn-arena-action');
    const ready = (btn.style.display !== 'none' || (STEP_PHASES.includes(phase) && isDead())) && !isOnlineClient();
    const now = `${phase}:${gameState.currentRound}:${phase === 'input' || ready}`;
    if (now !== key) {
      key = now; since = Date.now();
      // A joined player pressed Meltdowns and Begin: the host's own Begin seconds continue from that clock, they do not start again
      if (phase === 'arena' && typeof window.qcCarryLeft === 'number') since = Date.now() - Math.max(0, (beginDelay() - window.qcCarryLeft) * 1000);
      if (phase === 'arena') window.qcCarryLeft = null;
    }
    if (phase !== 'arena' && phase !== 'meltdown_check') window.qcCarryLeft = null;
    return { phase, btn, ready, passed: Date.now() - since };
  }
  // Seconds left before Begin Inputs starts by itself, sent to the joined players so every screen shows the same number
  // Seconds on the Meltdowns and Begin button: 5 when a player reached -10, otherwise the setting
  // Fixed: Begin Inputs 5 s, Execute Evaluation 1 s after the last input. Only "Meltdowns and Begin" follows the Settings seconds.
  const BEGIN_MS = 5, EXEC_MS = 1;
  // A player reached -10: pressing "Meltdowns and Begin" melts them down and begins inputs, with 5 seconds on the button.
  // Otherwise the same button waits the Settings seconds (20 by default) and pressing it begins inputs.
  const meltdownDelay = () => (nobodyAlive() ? DEAD_MS : meltdownPending() ? MELTDOWN_MS : cfg.next);
  // Round start button: "Begin Inputs" with 5 seconds ONLY right after a real meltdown (a player reached -10).
  // Every other round (round 1 too) is "Meltdowns and Begin" with the Settings seconds. Both come from script.js (beginInputsMode).
  const beginSecs = () => (beginInputsMode() ? BEGIN_MS : cfg.next);
  const arenaLabel = () => roundStartLabel();
  const beginDelay = () => (nobodyAlive() ? Math.min(DEAD_MS, beginSecs()) : beginSecs());
  const execDelay = () => EXEC_MS;
  window.qcBeginLeft = () => {
    const c = stepClock();
    if (!c.ready) return null;
    if (c.phase === 'arena') return Math.max(0, beginDelay() - c.passed / 1000);
    if (c.phase === 'reveal') return Math.max(0, execDelay() - c.passed / 1000);
    if (c.phase === 'meltdown_check') return Math.max(0, meltdownDelay() - c.passed / 1000);
    return null;
  };

  // ---- Friends rooms: every player has their own 3 minutes, counted from the moment THAT player opens their own picker ----
  // The host starting the round does not start anyone else's clock.
  const began = {};      // host device: player id -> { round, at } (when that player opened their own picker)
  let closedRound = 0;   // round in which this device already closed its own picker because its own time ran out
  window.qcMarkBegan = (id, trusted) => {
    stepClock();   // makes sure `since` (the start of the input phase) is up to date
    const b = began[id];
    if (b && b.round === gameState.currentRound) return;   // only a player's first Begin in a round counts
    let at = Date.now();
    // A late message cannot buy extra time: a player's own Begin comes at most one Begin countdown after the inputs opened
    if (!trusted && gameState.phase === 'input') at = Math.min(at, since + (cfg.next + 5) * 1000);
    began[id] = { round: gameState.currentRound, at };
  };
  // A player who never pressed Begin (lost message, closed tab) falls back to the start of the input phase, so a round can never hang
  const startOf = (p, phaseStart) => { const b = began[p.id]; return b && b.round === gameState.currentRound ? b.at : phaseStart; };

  function closeOwnPicker() {
    switchScreen('arena');
    const info = $('arena-instructions');
    if (info) info.textContent = 'Your time is up. Waiting for the other players...';
    $('btn-arena-action').style.display = 'none';
  }

  function inputTimers(timer, passed) {
    const now = Date.now(), phaseStart = now - passed, round = gameState.currentRound, m = me();
    // This player's own clock runs only while their own picker is open
    let mineStart = 0;
    if (m && m.isAlive && m.lastChoice === null) {
      if (isOnlineClient()) mineStart = guestBeganRound === round ? guestBeganAt : 0;
      else { const b = began[m.id]; mineStart = b && b.round === round ? b.at : 0; }
    }
    if (mineStart) {
      const left = Math.max(0, Math.ceil((INPUT_MS - (now - mineStart)) / 1000));
      timer.hidden = false;
      timer.textContent = `Time left ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
      if (!left && closedRound !== round) { closedRound = round; closeOwnPicker(); }   // no number locked in time: out for this round
    } else timer.hidden = true;
    // Host: the round ends when every living human has locked a number or run out of their own time
    if (isOnlineHost()) {
      const alive = humans().filter((p) => p.isAlive);
      const out = (p) => p.lastChoice === null && now - startOf(p, phaseStart) >= INPUT_MS;
      if (alive.some(out) && alive.every((p) => p.lastChoice !== null || out(p))) checkAllInputsReceived(true);
    }
  }

  function tick() {
    clipTubes();
    const { phase, btn, ready, passed } = stepClock();
    $('settings-btn').style.display = phase === 'setup' ? '' : 'none';
    if (window.qcShowRoundButton) window.qcShowRoundButton();   // joined players: bring back a round button that stayed hidden
    // A melted-down player sees no round button and no rule "OK" button
    const dead = isDead();
    if (dead && STEP_PHASES.includes(phase)) btn.style.display = 'none';
    const ack = $('btn-ack-rule-notice');
    if (ack && phase === 'rule_notice' && dead && !isOnlineClient()) ack.style.display = 'none';
    // Rule popup: it closes by itself after a fixed 20 seconds (3 s when no human is left), even if nobody presses the button.
    // The host / local device does the acknowledging; joined players see the same countdown on their button.
    if (phase === 'rule_notice' || guestRuleOpen()) {
      const rk = isOnlineClient() ? 'g' + guestRuleQueue.length :   /* no round number: the host moving on must not restart this player's seconds */ gameState.currentRound + ':' + (gameState.ruleNoticeQueue || []).length;
      if (rk !== ruleKey) { ruleKey = rk; ruleSince = Date.now(); }
      const secs = nobodyAlive() || (!isOnlineClient() && isDead()) ? DEAD_MS : RULE_MS;   // an eliminated host has no OK button, so the room does not wait for it   // fixed, not from Settings (Settings seconds are only for Meltdowns and Begin)
      const left = Math.max(0, Math.ceil(secs - (Date.now() - ruleSince) / 1000));
      if (ack && ack.style.display !== 'none') ack.textContent = ack.textContent.replace(/ \(\d+s\)$/, '') + ` (${left}s)`;
      if (left <= 0) {
        ruleSince = Date.now();
        if (isOnlineClient()) guestAckRule();   // this player's own popup ends by itself
        else if (window.acknowledgeRuleNotice) window.acknowledgeRuleNotice();
      }
    } else ruleKey = '';
    // Laptop screens: the round button can sit below the visible area, so bring it into view once when it appears
    const ownBegin = phase === 'input' && isOnlineClient() && btn.style.display !== 'none';   // a joined player's own Begin button while the host's inputs are already open
    const showing = btn.style.display !== 'none' && (phase === 'arena' || phase === 'reveal' || phase === 'meltdown_check' || ownBegin);
    const seenKey = showing ? (ownBegin ? 'arena' : phase) + ':' + gameState.currentRound : '';
    if (seenKey && seenKey !== scrolledKey) {
      scrolledKey = seenKey;
      // Same as local play from round 1, also in friends rooms: one instant jump so the round button is in view (nothing scrolls later on)
      const jump = () => { try { btn.scrollIntoView({ behavior: 'instant', block: 'nearest' }); } catch (e) {} };
      jump();
      requestAnimationFrame(jump);
    } else if (!seenKey) scrolledKey = '';
    // Joined players see the same countdown as the host (the host sends the seconds left)
    if (isOnlineClient()) {
      if (phase === 'meltdown_check' && window.qcGuestEnd) lastMeltEnd = window.qcGuestEnd;   // remember where this player's countdown stands
      else if (phase === 'rule_notice' || phase === 'setup' || phase === 'game_over') lastMeltEnd = 0;
    }
    const gMe = me();
    const guestPending = isOnlineClient() && (phase === 'arena' || phase === 'input') && !!gMe && gMe.isAlive && gMe.lastChoice === null && guestBeganRound !== gameState.currentRound;
    const guestLabel = guestPending ? arenaLabel() : phase === 'reveal' ? 'Execute Evaluation' : phase === 'meltdown_check' ? 'Meltdowns and Begin' : '';
    const ab = window.qcAutoBegin;
    if (ab && (Date.now() - ab.at > 8000 || phase === 'setup' || phase === 'game_over')) window.qcAutoBegin = null;
    if (isOnlineClient() && guestPending && guestRuleOpen()) {
      // Reading a rule popup: the begin seconds wait until this player has closed it, then start fresh
      ownRound = 0; lastMeltEnd = 0;
      if (btn.textContent !== arenaLabel()) btn.textContent = arenaLabel();
    } else if (isOnlineClient() && guestPending && window.qcAutoBegin && gameState.currentRound > window.qcAutoBegin.round) {
      window.qcAutoBegin = null;   // this player pressed Meltdowns and Begin: their own inputs begin right away
      qcGuestBegin();
    } else if (isOnlineClient() && guestPending && btn.style.display !== 'none') {
      // Every player has their OWN Begin button and their OWN countdown (the host pressing Meltdowns and Begin does not open anyone else's picker).
      // Same seconds as local play: 5 s after a real meltdown ("Begin Inputs"), otherwise the room's seconds ("Meltdowns and Begin").
      const label = arenaLabel(), own = gameState.currentRound;
      if (ownRound !== own) {
        ownRound = own;
        const secs = beginInputsMode() ? BEGIN_MS : (gameState.beginDelay || cfg.next);
        // The host pressed (or the clock ended) "Meltdowns and Begin": this player's seconds CONTINUE from that same countdown, they do not start again.
        // Round 1 and the round after a rule popup have no such countdown behind them, so they start fresh.
        // The host's own clock for this round (sent with its state) is the one to follow, e.g. when the host pressed Got it while this player was still reading.
        const hostEnd = window.qcGuestEnd && window.qcGuestEndRound === own ? window.qcGuestEnd : 0;
        ownEnd = gameState.rulePopupBegin ? Date.now() + secs * 1000   /* after a rule popup: full seconds from this player's own Got It */
          : lastMeltEnd ? lastMeltEnd : (hostEnd || Date.now() + secs * 1000);
        lastMeltEnd = 0;
      }
      const left = Math.max(0, Math.ceil((ownEnd - Date.now()) / 1000));
      btn.textContent = `${label} (${left}s)`;
      if (left <= 0) qcGuestBegin();   // this player's own seconds ended: their own picker opens by itself
    } else if (isOnlineClient() && guestLabel && btn.style.display !== 'none' && btn.textContent.startsWith(guestLabel)) {
      if (guestKey !== phase + ':' + gameState.currentRound) {
        guestKey = phase + ':' + gameState.currentRound;
        if (!window.qcGuestEnd) window.qcGuestEnd = Date.now() + ((phase === 'arena' || phase === 'input') ? (beginInputsMode() ? BEGIN_MS : (gameState.beginDelay || 20)) : phase === 'reveal' ? EXEC_MS : (meltdownPending() ? MELTDOWN_MS : (gameState.beginDelay || 20))) * 1000;
      }
      const guestLeft = Math.max(0, Math.ceil((window.qcGuestEnd - Date.now()) / 1000));
      btn.textContent = `${guestLabel} (${guestLeft}s)`;
      if (guestPending && guestLeft <= 0) qcGuestBegin();   // the host's seconds ended: this player's own picker opens by itself
    } else if (!guestLabel) {
      guestKey = null;
      window.qcGuestEnd = null;
    }
    const timer = $('round-timer');
    timer.hidden = phase !== 'input';
    // Forget the per-player clocks once the inputs are over, so a rematch / next round starts clean
    if (phase !== 'arena' && phase !== 'input') { for (const k in began) delete began[k]; guestBeganRound = 0; ownRound = 0; }
    if (phase !== 'input') closedRound = 0;

    if (phase === 'input' && isOnlineGame()) {
      inputTimers(timer, passed);   // friends room: every player has their own 3 minutes
    } else if (phase === 'input') {
      const left = Math.max(0, Math.ceil((INPUT_MS - passed) / 1000));
      timer.textContent = `Time left ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
      // Local play: this device closes the round; missing picks stay empty
      if (!left) checkAllInputsReceived(true);
    } else if (ready && phase === 'reveal') {
      const left = Math.ceil(execDelay() - passed / 1000);
      if (left <= 0) btn.click();
      else btn.textContent = `Execute Evaluation (${left}s)`;
    } else if (ready && phase === 'meltdown_check') {
      const left = Math.ceil(meltdownDelay() - passed / 1000);
      if (left <= 0) btn.click();
      else btn.textContent = `Meltdowns and Begin (${left}s)`;
    } else if (ready && phase === 'arena' && btn.textContent.includes('Begin')) {
      const left = Math.ceil(beginDelay() - passed / 1000);
      if (left <= 0) btn.click();
      else btn.textContent = `${arenaLabel()} (${left}s)`;
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
