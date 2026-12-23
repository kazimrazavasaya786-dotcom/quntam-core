// script.js - Core Game Engine for Read Mind and Win: Number Duel

// In-game dialog: replaces alert / confirm / prompt, which browsers can block inside an embedded game window.
// showDialog({ message, code, confirmText, cancelText, onConfirm, onCancel })
//   - no cancelText: a single OK button (like alert)
//   - cancelText: two buttons (like confirm)
//   - code: shows a selected, read-only text field so the player can copy it (like prompt)
function showDialog(opts) {
  const old = document.getElementById('qc-dialog');
  if (old) old.remove();
  const o = opts || {};
  const overlay = document.createElement('div');
  overlay.id = 'qc-dialog';
  overlay.className = 'qc-dialog-overlay';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  const box = document.createElement('div');
  box.className = 'qc-dialog';
  const text = document.createElement('p');
  text.textContent = o.message || '';
  box.appendChild(text);
  let field = null;
  if (o.code) {
    field = document.createElement('input');
    field.type = 'text'; field.readOnly = true; field.value = o.code;
    field.className = 'qc-dialog-code';
    box.appendChild(field);
  }
  const row = document.createElement('div');
  row.className = 'qc-dialog-buttons';
  const close = (cb) => {
    document.removeEventListener('keydown', onKey, true);
    overlay.remove();
    if (typeof cb === 'function') cb();
  };
  if (o.cancelText) {
    const no = document.createElement('button');
    no.className = 'btn btn-secondary'; no.textContent = o.cancelText;
    no.addEventListener('click', () => close(o.onCancel));
    row.appendChild(no);
  }
  const yes = document.createElement('button');
  yes.className = 'btn'; yes.textContent = o.confirmText || 'OK';
  yes.addEventListener('click', () => close(o.onConfirm));
  row.appendChild(yes);
  box.appendChild(row);
  overlay.appendChild(box);
  document.body.appendChild(overlay);
  function onKey(e) {
    if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); close(o.onConfirm); }
    else if (e.key === 'Escape' && o.cancelText) { e.preventDefault(); e.stopPropagation(); close(o.onCancel); }
  }
  document.addEventListener('keydown', onKey, true);
  if (field) { field.focus(); field.select(); } else { yes.focus(); }
}

// Global State
let gameConfig = {
  aiLevel: 'medium', // easy | medium | hard (chosen in local setup; online rooms always use hard)
  nodeCount: 5,
  players: [],
  rules: {
    multiplier: false, // changing multiplier (added by the rule schedule)
    rule1: false, // Disqualification on duplicate values
    rule2: false, // Precision Target Spike (exact target match penalty for others)
    rule3: false  // 100 beats 0 in 1v1 shutdown
  },
  rulesUserSelection: {
    rule1: false,
    rule2: false,
    rule3: false
  },
  rulesAtStart: {
    rule1: false,
    rule2: false,
    rule3: false
  },
  /** Mid-game rules invented/activated by the Adaptive Protocol Engine */
  dynamicRules: {}
};

const RULE_DEFINITIONS = {
  1: {
    name: 'Disqualification Protocol',
    shortTag: 'Disqual. Override',
    desc: 'If multiple players select the exact same value, they are immediately disqualified and receive a stability penalty.',
    trigger: 'Added whenever every player picks 5 or lower, at round 8 otherwise, or when a player is eliminated in a 4 or 5 player match that has not collapsed.',
    source: 'classic'
  },
  2: {
    name: 'Precision Target Spike',
    shortTag: 'Precision Spike',
    desc: 'If a player hits the target value precisely, all other players suffer double stability depletion (-2 points).',
    trigger: 'Added only in 4 and 5 player matches where the numbers collapsed, once players are eliminated. Never added in the final duel.',
    source: 'classic'
  },
  3: {
    name: 'Quantum Zero-One Override',
    shortTag: 'Zero-One Override',
    desc: 'In 1v1 shutdown mode, if one player chooses 0 and the other chooses 100, the player choosing 100 overrides all calculations and wins.',
    trigger: 'Active when exactly 2 players remain.',
    source: 'classic'
  },
  multiplier: {
    name: 'Shifting Multiplier',
    shortTag: 'Shifting Mult',
    desc: 'The target multiplier becomes ×1.2, so the target is 20% higher than the average. A popup announces the change.',
    trigger: 'Switches on (×1.2) whenever every player picks 5 or lower.',
    source: 'classic'
  }
};

/**
 * Pool of inventable protocols the Adaptive Protocol Engine can create mid-game
 * when players settle into a predictable meta (e.g. everyone guessing 1–15).
 */
const ADAPTIVE_RULE_POOL = {
  floor_ban: {
    id: 'floor_ban',
    name: 'Sub-Floor Quarantine',
    shortTag: 'Floor Ban',
    desc: 'Values at or below 10 are invalid and immediately disqualified. Breaks the ultra-low guessing meta.',
    trigger: 'Adaptive Engine — active while this protocol remains online.',
    tags: ['low_meta', 'cluster'],
    params: { maxBanned: 10 }
  },
  range_lift: {
    id: 'range_lift',
    name: 'Range Lift Directive',
    shortTag: 'Range Lift',
    desc: 'Valid inputs must be 25 or higher. Anything below is disqualified.',
    trigger: 'Adaptive Engine — forces the field out of the bottom band.',
    tags: ['low_meta'],
    params: { minAllowed: 25 }
  },
  low_majority_tax: {
    id: 'low_majority_tax',
    name: 'Low-Band Cascade Tax',
    shortTag: 'Low Tax',
    desc: 'If a majority of living players pick 20 or below, every one of those players takes an extra −1 stability this round.',
    trigger: 'Adaptive Engine — punishes coordinated low-band collapse.',
    tags: ['low_meta'],
    params: { threshold: 20 }
  },
  anchor_ban: {
    id: 'anchor_ban',
    name: 'Anchor Nullification',
    shortTag: 'Anchor Ban',
    desc: 'Repeating last round’s winning value is disqualified. Anchoring on a “safe” number no longer works.',
    trigger: 'Adaptive Engine — active while this protocol remains online.',
    tags: ['repeat', 'dominance'],
    params: {}
  },
  parity_lock: {
    id: 'parity_lock',
    name: 'Parity Lock',
    shortTag: 'Parity Lock',
    desc: 'Only even values are valid. Odd values are disqualified.',
    trigger: 'Adaptive Engine — scrambles decimal habit and low-integer spam.',
    tags: ['cluster', 'low_meta'],
    params: { requireEven: true }
  },
  ceiling_cap: {
    id: 'ceiling_cap',
    name: 'Ceiling Cap',
    shortTag: 'Ceiling Cap',
    desc: 'Values above 80 are disqualified. Over-correcting into the high band is punished.',
    trigger: 'Adaptive Engine — active while this protocol remains online.',
    tags: ['overcorrect'],
    params: { maxAllowed: 80 }
  }
};

let gameState = {
  currentRound: 1,
  phase: 'setup', // 'setup', 'arena', 'input', 'reveal', 'meltdown_check', 'rule_notice', 'game_over'
  activeHumanIndex: -1, // DEPRECATED in multiplayer
  history: [],
  winnerId: null,
  ruleNoticeQueue: [],
  directorLastInjectRound: 0,
  lastDirectorReason: '',
  multiplier: 0.8, // x0.8 normally; x1.2 while the Shifting Multiplier is on
  multMode: 'normal', // 'normal' (x0.8) or 'high' (x1.2). Flips whenever every player picks <=5 (high) or >=95 (normal)
  multAnnounceRound: 0, // round in which the popup must show even though the rule is off (return to x0.8)
  collapse: false, // true once every player has picked 5 or lower in a round (any round)
  ruleReasons: {},
  rulePopupBegin: false, // true for the round that starts right after a rule popup: its button reads "Meltdowns and Begin" and uses the Settings seconds (default 20)
  meltdownBegin: false // true for the round that starts right after a REAL meltdown (a player reached -10): only then the button reads "Begin Inputs" with 5 seconds
};

let peerToPlayerMap = {}; // mapping of peerId -> playerId
let myPlayerId = 1; // Default to Host (Player 1)
let lastSyncedPhase = null; // avoid reopening turn overlay on every host tick
let finalRoundStingerPlayed = false;
let currentTensionValue = 0.1;
let audioUnlocked = false;
let lastHeartbeatAt = 0;

// DOM Elements
const screens = {
  setup: document.getElementById('setup-screen'),
  turn: document.getElementById('turn-screen'),
  arena: document.getElementById('arena-screen'),
  victory: document.getElementById('victory-screen')
};

const btnNodes3 = document.getElementById('btn-nodes-3');
const btnNodes4 = document.getElementById('btn-nodes-4');
const btnNodes5 = document.getElementById('btn-nodes-5');
const nodeConfigList = document.getElementById('node-config-list');
const btnStartGame = document.getElementById('btn-start-game');

const ruleCards = {
  1: document.getElementById('rule-card-1'),
  2: document.getElementById('rule-card-2'),
  3: document.getElementById('rule-card-3')
};

const ruleChecks = {
  1: document.getElementById('rule-check-1'),
  2: document.getElementById('rule-check-2'),
  3: document.getElementById('rule-check-3')
};

const turnPlayerName = document.getElementById('turn-player-name');
const turnPrompt = document.getElementById('turn-prompt');
const btnAccessConfirm = document.getElementById('btn-access-confirm');
const turnInputControls = document.getElementById('turn-input-controls');
const nodeInputSlider = document.getElementById('node-input-slider');
const sliderValDisplay = document.getElementById('slider-val-display');
const btnLockInput = document.getElementById('btn-lock-input');

const lcdAverage = document.getElementById('lcd-average');
const lcdTarget = document.getElementById('lcd-target');
const scaleTicks = document.getElementById('scale-ticks');
const scalePlots = document.getElementById('scale-plots');
const nodesContainer = document.getElementById('nodes-container');
const btnArenaAction = document.getElementById('btn-arena-action');
const btnAbortGame = document.getElementById('btn-abort-game');
const arenaInstructions = document.getElementById('arena-instructions');
const roundNumberLcd = document.getElementById('round-number-lcd');
const activeRulesTags = document.getElementById('active-rules-tags');
const historyLogs = document.getElementById('history-logs');

const audioToggleBtn = document.getElementById('audio-toggle-btn');
let audioMuted = false;

const btnProtocols = document.getElementById('btn-protocols');
const btnCloseProtocols = document.getElementById('btn-close-protocols');
const protocolsModal = document.getElementById('protocols-modal');
const btnEliminationRules = document.getElementById('btn-elimination-rules');
const btnCloseEliminationRules = document.getElementById('btn-close-elimination-rules');
const eliminationRulesModal = document.getElementById('elimination-rules-modal');
const eliminationRulesSummary = document.getElementById('elimination-rules-summary');
const ruleNoticeModal = document.getElementById('rule-notice-modal');
const ruleNoticeTitle = document.getElementById('rule-notice-title');
const ruleNoticeDesc = document.getElementById('rule-notice-desc');
const ruleNoticeContext = document.getElementById('rule-notice-context');
const btnAckRuleNotice = document.getElementById('btn-ack-rule-notice');

const defaultNames = ['Player 1', 'AI 1', 'AI 2', 'AI 3', 'AI 4'];
let playerName = ''; // set on the welcome screen
// Final duel (2 players left): the only numbers that can be picked
const DUEL_VALUES = [0, 1, 100];
function isDuelInput() { return gameConfig && gameConfig.players && gameConfig.players.filter(p => p.isAlive).length === 2; }
function snapDuel(v) {
  v = Number(v);
  if (DUEL_VALUES.indexOf(v) !== -1) return v;
  return v <= 0.5 ? 0 : (v <= 50.5 ? 1 : 100);
}
let explainerMatch = false;      // true only during the player's very first match
let clientMatchCounted = false;  // online clients count their match once
let explainedLen = 0;            // rounds already explained (online clients)
function getPlayerName() { return playerName || 'Player 1'; }

// Makes any text safe to put inside innerHTML or inside a quoted HTML attribute (player names come from other players)
function escapeHTML(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
}

// True for a seat that has the same name as this player but is a different player (it must never touch this player's profile or coins)
function isSameNameOtherSeat(p) {
  return !!p && p.name === getPlayerName() && typeof myPlayerId !== 'undefined' && myPlayerId !== null && p.id !== myPlayerId;
}
const aiPersonalities = ['rationalist', 'analyst', 'maverick', 'defender'];

function isOnlineHost() {
  return window.Network && window.Network.getMode() === 'host';
}

function isOnlineClient() {
  return window.Network && window.Network.getMode() === 'client';
}

function isOnlineGame() {
  return isOnlineHost() || isOnlineClient();
}

/** Local, host, and joining players all get sound. */
function canPlayAudio() {
  if (audioMuted) return false;
  return !!(window.quantumAudio);
}

function syncAudioToggleVisibility() {
  if (!audioToggleBtn) return;
  audioToggleBtn.style.display = 'flex';
}

/** Browsers block audio until a user gesture — call on taps/clicks. */
function unlockAudio() {
  if (!window.quantumAudio) return;
  window.quantumAudio.init();
  if (window.quantumAudio.ctx && (window.quantumAudio.ctx.state === 'suspended' || window.quantumAudio.ctx.state === 'interrupted')) {
    window.quantumAudio.ctx.resume();
  }
  audioUnlocked = true;
  syncMenuAmbient(document.body.classList.contains('setup-active') ? 'setup' : '');
  if (
    gameState.phase !== 'setup' &&
    gameState.phase !== 'game_over' &&
    !audioMuted
  ) {
    startGameMusic();
  }
}

function renderLobbyList(containerId, lobby) {
  const el = document.getElementById(containerId);
  if (!el) return;
  if (!lobby || lobby.length === 0) {
    el.innerHTML = '';
    el.style.display = 'none';
    return;
  }
  el.style.display = 'block';
  el.innerHTML = lobby.map((p, i) => `
    <div style="display:flex;justify-content:space-between;align-items:center;padding:0.4rem 0.55rem;margin-bottom:0.35rem;background:rgba(255,255,255,0.03);border:1px solid rgba(0,229,255,0.12);border-radius:6px;font-size:0.85rem;">
      <span>${escapeHTML(p.name || ('Player ' + (i + 1)))}</span>
      <span style="color:var(--accent-cyan);font-size:0.7rem;text-transform:uppercase;letter-spacing:0.5px;">${p.isHost ? 'Host' : 'Joined'}</span>
    </div>
  `).join('');
}

function openTurnInputFor(playerName) {
  turnPlayerName.textContent = playerName;
  nodeInputSlider.value = 50;
  sliderValDisplay.textContent = 50;

  if (isOnlineGame()) {
    // Online: no "pass the device" gate — each person has their own screen
    btnAccessConfirm.style.display = 'none';
    turnPrompt.style.display = 'none';
    turnPrompt.textContent = 'Pick your secret number (0–100). Other players cannot see this.';
    turnInputControls.style.display = 'block';
  } else {
    btnAccessConfirm.style.display = 'block';
    turnPrompt.style.display = 'block';
    turnPrompt.textContent = 'Please pass control to this administrator. Ensure all other administrators cannot view the input console.';
    turnInputControls.style.display = 'none';
  }

  // Final duel: show only the 0 / 1 / 100 buttons instead of the slider
  const duel = isDuelInput();
  const duelBox = document.getElementById('duel-choices');
  const sliderBox = document.querySelector('.slider-container');
  if (duelBox) {
    duelBox.style.display = duel ? 'flex' : 'none';
    duelBox.querySelectorAll('.duel-choice-btn').forEach(b => b.classList.remove('selected'));
  }
  if (sliderBox) sliderBox.style.display = duel ? 'none' : '';
  btnLockInput.disabled = duel;   // in the duel, Lock Value unlocks once a number is chosen
  switchScreen('turn');
}

// ---- Joined players: every player presses their own Begin. Only the host starts the match and sets the seconds ----
let holdArenaBroadcast = false;   // while a step chains (meltdown check -> next round -> inputs), joined players get ONE state at the end, not a flash of each part
let guestRuleQueue = [];          // joined players: this player's OWN copy of the rule popups still to read (the host closing its own popup does not close theirs)
function guestRuleOpen() { return isOnlineClient() && guestRuleQueue.length > 0; }
function guestAckRule() {
  if (!guestRuleQueue.length) return;
  guestRuleQueue.shift();
  if (guestRuleQueue.length) showRuleNotice(guestRuleQueue[0], { announce: true });
  else { hideRuleNoticeModal(); if (window.qcRuleRead) window.qcRuleRead(); }
}
let guestBeganRound = 0;   // round in which this device already opened its own number picker
let guestBeganAt = 0;      // when this device opened its own picker: this player's own 3 minutes count from here

// A meltdown is pending when a living player has reached -10 this round (that player goes offline when the button is pressed).
// The button is always "Meltdowns and Begin": 5 seconds when a meltdown is pending, otherwise the Settings seconds.
function meltdownPending() { return gameConfig.players.some(p => p.isAlive && p.stability <= -10); }

// Round start button. "Begin Inputs" (5 seconds) is ONLY for the round right after a real meltdown.
// Every other round (round 1, normal rounds, after a rule popup) reads "Meltdowns and Begin" and uses the Settings seconds.
function beginInputsMode() { return !!gameState.meltdownBegin && !gameState.rulePopupBegin; }
function roundStartLabel() { return beginInputsMode() ? 'Begin Inputs' : 'Meltdowns and Begin'; }

function qcGuestBegin() {
  if (!isOnlineClient()) return;
  const me = gameConfig.players.find(p => p.id === myPlayerId);
  if (!me || !me.isAlive || me.lastChoice !== null) return;
  if (gameState.phase !== 'arena' && gameState.phase !== 'input') return;
  if (guestBeganRound === gameState.currentRound) return;
  guestBeganRound = gameState.currentRound;
  guestBeganAt = Date.now();
  // Tell the host this player started their own inputs, so the host counts this player's own 3 minutes
  if (window.qcSendAction) { try { window.qcSendAction({ action: 'began', round: gameState.currentRound }); } catch (_) {} }
  playSelectSound();
  btnArenaAction.style.display = 'none';
  openTurnInputFor(me.name);
  lastSyncedPhase = 'input-open';
}
function guestPickerOpen() {
  const me = gameConfig.players.find(p => p.id === myPlayerId);
  return guestBeganRound === gameState.currentRound && !!me && me.isAlive && me.lastChoice === null;
}

function syncClientFromHost(payload) {
  if (rematchTimerId && payload.gameState && payload.gameState.phase !== 'game_over') {
    clearInterval(rematchTimerId);
    rematchTimerId = null;
  }
  gameConfig = payload.gameConfig;
  gameState = payload.gameState;
  peerToPlayerMap = payload.peerToPlayerMap || {};

  const myPeerId = window.Network.getPeerId();
  myPlayerId = peerToPlayerMap[myPeerId] || null;

  if (gameState.phase === 'setup' || gameState.phase === 'game_over') guestRuleQueue = [];
  if (gameState.phase !== 'rule_notice' && !guestRuleOpen()) {
    hideRuleNoticeModal();   // a joined player's popup stays until THEY close it (or its 20 seconds end)
  }
  if (gameState.phase === 'setup' || gameState.phase === 'game_over') {
    hideMultiplierPopup();   // otherwise each player closes their own popup: the host's Got It never closes it for them
  }

  syncAudioToggleVisibility();

  document.body.classList.remove('nodes-3', 'nodes-4', 'nodes-5');
  if (gameConfig.nodeCount >= 3 && gameConfig.nodeCount <= 5) {
    document.body.classList.add(`nodes-${gameConfig.nodeCount}`);
  }

  // Start / keep tension music on joining devices when a match is running
  if (
    gameState.phase !== 'setup' &&
    gameState.phase !== 'game_over' &&
    !audioMuted &&
    audioUnlocked
  ) {
    startGameMusic();
    updateTensionIntensity();
  }

  renderActiveRulesTags();
  renderArenaNodeCards();
  resetScalePlot();
  roundNumberLcd.textContent = `Round ${gameState.currentRound}`;
  renderLogs();
  btnArenaAction.style.display = 'none';
  btnAbortGame.style.display = 'none';

  // Show status text for clients so they always know what's happening
  const clientStatus = document.getElementById('arena-instructions');

  if (gameState.history.length > 0) {
    const lastRound = gameState.history[gameState.history.length - 1];
    lcdAverage.textContent = lastRound.average.toFixed(2);
    lcdTarget.textContent = lastRound.target.toFixed(2);
  } else {
    lcdAverage.textContent = '--.--';
    lcdTarget.textContent = '--.--';
  }

  const phase = gameState.phase;

  updateMultiplierUI();

  // First-game round explainer for online clients
  if (phase === 'setup' || phase === 'game_over') clientMatchCounted = false;
  if (gameState.history.length === 0) {
    explainedLen = 0;
    if (!clientMatchCounted && phase !== 'setup' && phase !== 'game_over') {
      markExplainerMatch();
      clientMatchCounted = true;
    }
  }
  if (phase !== 'meltdown_check') {
    hideRoundExplainer();
  } else if (gameState.history.length > explainedLen) {
    explainedLen = gameState.history.length;
    showRoundExplainer(gameState.history[explainedLen - 1]);
  }

  if (phase === 'input') {
    const me = myPlayerId ? gameConfig.players.find(p => p.id === myPlayerId) : null;
    if (me && me.isAlive && me.lastChoice === null) {
      // The host starting the round does not open anyone else's picker: each player opens their own (Begin button or when the seconds end)
      if (guestBeganRound === gameState.currentRound) {
        lastSyncedPhase = 'input-open';
      } else {
        lastSyncedPhase = 'input-begin';
        if (clientStatus) clientStatus.textContent = `Round ${gameState.currentRound}. Press ${roundStartLabel()} to pick your number.`;
        switchScreen('arena');
      }
    } else {
      lastSyncedPhase = 'input-wait';
      if (clientStatus) {
        clientStatus.textContent = me && me.lastChoice !== null
          ? 'Value locked. Waiting for other players...'
          : 'Waiting for players to lock inputs... (Spectating)';
      }
      gameConfig.players.forEach(p => {
        if (!p.isAlive) return;
        const badge = document.getElementById(`node-val-${p.id}`);
        if (!badge) return;
        if (p.lastChoice !== null && p.type === 'human') {
          badge.textContent = 'LOCKED';
          badge.className = 'node-value-badge locked';
        } else {
          badge.textContent = 'WAITING';
          badge.className = 'node-value-badge';
        }
      });
      switchScreen('arena');
    }
    return;
  }

  if (phase === 'reveal') {
    lastSyncedPhase = phase;
    if (clientStatus) clientStatus.textContent = 'All values locked. Evaluating automatically...';
    gameConfig.players.forEach(p => {
      if (!p.isAlive) return;
      const badge = document.getElementById(`node-val-${p.id}`);
      if (badge) {
        badge.textContent = 'LOCKED';
        badge.className = 'node-value-badge locked';
      }
    });
    switchScreen('arena');
    return;
  }

  if (phase === 'rule_notice') {
    const isNewNotice = lastSyncedPhase !== 'rule_notice';
    lastSyncedPhase = phase;
    if (isNewNotice && gameState.ruleNoticeQueue && gameState.ruleNoticeQueue.length > 0) {
      // This player reads their own copy: the host (or anyone else) pressing Got it does not close it for them
      guestRuleQueue = gameState.ruleNoticeQueue.slice();
      showRuleNotice(guestRuleQueue[0], { announce: true });
    }
    renderActiveRulesTags();
    if (clientStatus) {
      clientStatus.textContent = 'New elimination protocol activated. Press Got it when you have read it.';
    }
    switchScreen('arena');
    return;
  }

  if (phase === 'meltdown_check') {
    const isNewReveal = lastSyncedPhase !== 'meltdown_check';
    if (isNewReveal) {
      playClankSound();
    }
    lastSyncedPhase = phase;
    if (gameState.history.length > 0) {
      const lastRound = gameState.history[gameState.history.length - 1];
      // Same sizzle the host plays when someone loses stability
      if (isNewReveal && (lastRound.lowTaxHit || Object.values(lastRound.stabilityUpdates || {}).some(v => v < 0))) {
        setTimeout(playSizzleSound, 600);
      }
      const winIds = lastRound.winnerIds || (lastRound.winnerId ? [lastRound.winnerId] : []);
      if (isNewReveal) {
        // Fresh transition into reveal — play the scramble animation
        revealPlayerChoicesStaggered(winIds, lastRound.target);
      } else {
        // Re-sync (e.g. late state resend) — just show final values instantly
        gameConfig.players.forEach(p => {
          if (!p.isAlive) return;
          const badge = document.getElementById(`node-val-${p.id}`);
          if (!badge) return;
          const pChoice = lastRound.choices[p.name];
          const isDq = lastRound.disqualifiedIds.includes(p.id);
          const isWinner = winIds.includes(p.id);

          if (isDq) {
            badge.textContent = `DQ (${pChoice})`;
            badge.className = 'node-value-badge disqualified';
          } else if (isWinner) {
            badge.textContent = String(pChoice);
            badge.className = 'node-value-badge winner green-glow';
          } else if (pChoice !== null && pChoice !== undefined) {
            badge.textContent = String(pChoice);
            badge.className = 'node-value-badge revealed';
          }
        });
      }
      plotScaleResults(
        gameConfig.players
          .filter(p => p.isAlive && !lastRound.disqualifiedIds.includes(p.id) && lastRound.choices[p.name] !== null && lastRound.choices[p.name] !== undefined)
          .map(p => ({ id: p.id, choice: lastRound.choices[p.name] })),
        lastRound.target,
        lastRound.disqualifiedIds
      );
      const winNames = gameConfig.players
        .filter(p => winIds.includes(p.id))
        .map(p => p.name)
        .join(', ');
      if (clientStatus) {
        clientStatus.textContent = winNames
          ? `Target ${lastRound.target.toFixed(2)}. ${winNames} win${winNames.includes(',') ? '' : 's'} this round. Press Meltdowns and Begin to continue.`
          : `Target ${lastRound.target.toFixed(2)}. Press Meltdowns and Begin to continue.`;
      }
      updateTensionIntensity();
    } else if (clientStatus) {
      clientStatus.textContent = 'Press Meltdowns and Begin to continue.';
    }
    switchScreen('arena');
    return;
  }

  if (phase === 'game_over') {
    if (lastSyncedPhase === 'game_over') return;   // every host update repeats this state: show the ending once
    lastSyncedPhase = phase;
    const survivors = gameConfig.players.filter(p => p.isAlive);
    declareGameOver(survivors);
    return;
  }

  lastSyncedPhase = phase;
  if (phase === 'arena') {
    if (multiplierPopupDue()) showMultiplierPopup();
    if (clientStatus) {
      clientStatus.textContent = `Round ${gameState.currentRound}. Press ${roundStartLabel()} when you are ready.`;
    }
    gameConfig.players.forEach(p => {
      const badge = document.getElementById(`node-val-${p.id}`);
      if (!badge) return;
      const lockedEarly = p.isAlive && p.type === 'human' && p.lastChoice !== null;   // a player who pressed their own Begin before the host
      badge.textContent = !p.isAlive ? 'OFFLINE' : (lockedEarly ? 'LOCKED' : 'WAITING');
      badge.className = !p.isAlive ? 'node-value-badge disqualified' : (lockedEarly ? 'node-value-badge locked' : 'node-value-badge');
    });
    if (guestPickerOpen()) return;   // this player's own picker is open: do not pull them back to the arena
    switchScreen('arena');
  } else if (screens[phase]) {
    switchScreen(phase);
  }
}

// Initialize App
function initApp() {
  switchScreen('setup'); // hide arena + victory panels until a match starts
  setupNameGate();
  setupExplainer();
  setupEventListeners();
  renderNodeConfigList();
  renderScaleTicks();
  syncRuleCardsUI();
  renderArchivesList();
  
  // Set up Network Events
  if (window.Network) {
    window.Network.events.onRoomCreated = (code) => {
      document.getElementById('host-room-code').textContent = code;
    };

    window.Network.events.onClientConnected = (peerId, count) => {
      document.getElementById('connected-players-count').textContent = count;
    };

    window.Network.events.onLobbyUpdate = (lobby) => {
      const remotes = (lobby || []).filter(p => !p.isHost).length;
      const countEl = document.getElementById('connected-players-count');
      if (countEl) countEl.textContent = remotes;
      renderLobbyList('host-lobby-list', lobby);
      renderLobbyList('join-lobby-list', lobby);
    };

    window.Network.events.onJoinedRoom = (code, lobby) => {
      const msg = document.getElementById('join-status-msg');
      msg.style.color = 'var(--accent-cyan)';
      msg.textContent = `Connected to room ${code}. Waiting for host to start...`;
      document.getElementById('btn-join-room').disabled = true;
      renderLobbyList('join-lobby-list', lobby);
      syncAudioToggleVisibility();
    };

    window.Network.events.onError = (message) => {
      const codeBox = document.getElementById('host-room-code');
      if (codeBox && codeBox.textContent === '...') codeBox.textContent = '----';
      const msg = document.getElementById('join-status-msg');
      if (msg) {
        msg.style.color = 'var(--accent-orange)';
        msg.textContent = message || 'Connection error';
      }
      showDialog({ message: message || 'Network error' });
    };

    window.Network.events.onConnectionLost = (message) => {
      if (isOnlineClient() && gameState.phase !== 'setup' && gameState.phase !== 'game_over') {
        showDialog({ message: message || 'Disconnected from host' });
        gameState.phase = 'setup';
        gameState.rulePopupBegin = false; gameState.meltdownBegin = false;
        guestRuleQueue = []; hideRuleNoticeModal(); hideMultiplierPopup();
        switchScreen('setup');
        const msg = document.getElementById('join-status-msg');
        if (msg) {
          msg.style.color = 'var(--accent-orange)';
          msg.textContent = message || 'Disconnected';
        }
        document.getElementById('btn-join-room').disabled = false;
      } else if (isOnlineHost()) {
        // Soft notice only — remaining players can continue
        console.warn(message);
      } else {
        const msg = document.getElementById('join-status-msg');
        if (msg) {
          msg.style.color = 'var(--accent-orange)';
          msg.textContent = message || 'Disconnected';
        }
        document.getElementById('btn-join-room').disabled = false;
      }
    };
    
    window.Network.events.onClientInput = (peerId, data) => {
      if (!isOnlineHost()) return;
      const pId = peerToPlayerMap[peerId];
      if (data.choice && typeof data.choice === 'object') return;   // not a number pick (old versions sent multiplier votes): ignore
      if (pId) {
        const player = gameConfig.players.find(p => p.id === pId);
        if (player && player.isAlive && player.lastChoice === null) {
          player.lastChoice = isDuelInput() ? snapDuel(data.choice) : data.choice;
          // Refresh waiting UI for host
          const badge = document.getElementById(`node-val-${player.id}`);
          if (badge) {
            badge.textContent = 'LOCKED';
            badge.className = 'node-value-badge locked';
          }
          window.Network.broadcastState({ gameConfig, gameState, peerToPlayerMap });
          checkAllInputsReceived();
        }
      }
    };
    
    window.Network.events.onStateUpdate = (payload) => {
      if (!isOnlineClient()) return;
      syncClientFromHost(payload);
    };
  }
  
  // Unlock audio on any tap/click (required for joining players on mobile)
  document.addEventListener('click', unlockAudio);
  document.addEventListener('touchstart', unlockAudio, { passive: true });

  syncAudioToggleVisibility();
}

// Setup Event Listeners
// Shows whether this device can reach the room server and the relay servers (helps when rooms will not connect)
function showNetStatus(targetId) {
  const el = document.getElementById(targetId);
  if (!el || !window.Network || !window.Network.diagnose) return;
  el.style.display = 'block';
  el.textContent = 'Checking room status...';
  window.Network.diagnose().then((d) => {
    const slow = d.server.ok && !d.server.fallback && d.server.ms > 2500;
    el.textContent = 'Room status: ' + (!d.server.ok ? 'Not reachable' : slow ? 'Ready (slow connection)' : 'Ready');
    el.style.color = d.server.ok ? 'var(--accent-cyan)' : 'var(--accent-orange)';
  }).catch(() => { el.textContent = ''; });
}

function bindClick(el, handler) {
  if (el) el.addEventListener('click', handler);
}

function setActiveNodeCountBtn(activeBtn) {
  [btnNodes3, btnNodes4, btnNodes5].filter(Boolean).forEach(btn => {
    btn.classList.add('btn', 'btn-nodes');
    if (btn === activeBtn) {
      btn.classList.remove('btn-secondary');
      btn.setAttribute('aria-pressed', 'true');
    } else {
      btn.classList.add('btn-secondary');
      btn.setAttribute('aria-pressed', 'false');
    }
  });
}

function setupEventListeners() {
  // Multiplayer UI Controls
  const btnModeLocal = document.getElementById('btn-mode-local');
  const btnModeHost = document.getElementById('btn-mode-host');
  const btnModeJoin = document.getElementById('btn-mode-join');
  const onlineJoinSection = document.getElementById('online-join-section');
  const onlineHostSection = document.getElementById('online-host-section');
  const standardSetupSections = document.getElementById('standard-setup-sections');

  bindClick(btnModeLocal, () => {
    playSelectSound();
    btnModeLocal.className = 'btn';
    btnModeHost.className = 'btn btn-secondary';
    btnModeJoin.className = 'btn btn-secondary';
    
    if (onlineJoinSection) onlineJoinSection.style.display = 'none';
    if (onlineHostSection) onlineHostSection.style.display = 'none';
    if (standardSetupSections) standardSetupSections.style.display = 'block';
    const aiRowL = document.getElementById('ai-level-row'); if (aiRowL) aiRowL.style.display = '';
    if (btnStartGame) {
      btnStartGame.style.display = 'block';
      btnStartGame.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg> Initialize Sequence';
    }
    if (window.Network) window.Network.goLocal();
    syncAudioToggleVisibility();
  });

  bindClick(btnModeHost, () => {
    playSelectSound();
    btnModeHost.className = 'btn';
    btnModeLocal.className = 'btn btn-secondary';
    btnModeJoin.className = 'btn btn-secondary';
    
    if (onlineJoinSection) onlineJoinSection.style.display = 'none';
    if (onlineHostSection) onlineHostSection.style.display = 'block';
    if (standardSetupSections) standardSetupSections.style.display = 'block';
    const aiRowH = document.getElementById('ai-level-row'); if (aiRowH) aiRowH.style.display = 'none';
    if (btnStartGame) {
      btnStartGame.style.display = 'block';
      btnStartGame.innerHTML = 'Start Online Game';
    }

    const hostNameInput = document.getElementById('host-player-name');
    const hostName = (hostNameInput && hostNameInput.value.trim()) || 'Host';
    const codeBox = document.getElementById('host-room-code');
    if (codeBox) codeBox.textContent = '...';   // shown until the room server answers
    showNetStatus('net-status-host');
    if (window.Network) {
      window.Network.startHosting(hostName);
    }
    syncAudioToggleVisibility();
  });

  bindClick(btnModeJoin, () => {
    playSelectSound();
    btnModeJoin.className = 'btn';
    btnModeLocal.className = 'btn btn-secondary';
    btnModeHost.className = 'btn btn-secondary';
    
    if (onlineJoinSection) onlineJoinSection.style.display = 'block';
    if (onlineHostSection) onlineHostSection.style.display = 'none';
    if (standardSetupSections) standardSetupSections.style.display = 'none';
    if (btnStartGame) btnStartGame.style.display = 'none';
    const joinBtn = document.getElementById('btn-join-room');
    if (joinBtn) joinBtn.disabled = false;
    const joinMsg = document.getElementById('join-status-msg');
    if (joinMsg) joinMsg.textContent = '';
    renderLobbyList('join-lobby-list', []);
    if (window.Network) window.Network.goLocal();
    stopGameMusic();
    showNetStatus('net-status-join');
    syncAudioToggleVisibility();
  });

  bindClick(document.getElementById('btn-join-room'), () => {
    playSelectSound();
    unlockAudio();
    const codeInput = document.getElementById('join-room-code');
    const nameInput = document.getElementById('join-player-name');
    const code = codeInput ? codeInput.value.trim() : '';
    const name = (nameInput && nameInput.value.trim()) || 'Remote Player';
    if (QCNames.isBlocked(name)) {
      const bad = document.getElementById('join-status-msg');
      if (bad) { bad.style.color = 'var(--accent-orange)'; bad.textContent = 'Please choose a different name.'; }
      return;
    }
    if (code.length >= 4) {
      const msg = document.getElementById('join-status-msg');
      if (msg) {
        msg.style.color = 'var(--accent-orange)';
        msg.textContent = 'Connecting to ' + code.toUpperCase() + '...';
      }
      if (window.Network) window.Network.joinRoom(code, name);
    } else {
      const msg = document.getElementById('join-status-msg');
      if (msg) msg.textContent = 'Enter the 4-letter room code';
    }
  });

  const copyBtn = document.getElementById('btn-copy-room-code');
  if (copyBtn) {
    copyBtn.addEventListener('click', async () => {
      playSelectSound();
      const codeEl = document.getElementById('host-room-code');
      const code = codeEl ? codeEl.textContent : '';
      if (!code || code === '----') return;
      try {
        await navigator.clipboard.writeText(code);
        copyBtn.textContent = 'Copied!';
        setTimeout(() => { copyBtn.textContent = 'Copy Code'; }, 1200);
      } catch (_) {
        showDialog({ message: 'Copy this room code:', code });
      }
    });
  }

  const hostNameInput = document.getElementById('host-player-name');
  if (hostNameInput) {
    hostNameInput.addEventListener('change', () => {
      if (isOnlineHost() && window.Network) {
        window.Network.setDisplayName(QCNames.clean(hostNameInput.value, 'Host'));
      }
    });
  }

  // Node Count Buttons (3-node button is optional — old HTML without it still works)
  // AI difficulty (Easy / Medium / Hard) for local play
  const aiLevelBtns = { easy: 'btn-ai-easy', medium: 'btn-ai-medium', hard: 'btn-ai-hard' };
  const setAiLevelUI = (lvl) => {
    Object.keys(aiLevelBtns).forEach(k => {
      const b = document.getElementById(aiLevelBtns[k]);
      if (!b) return;
      const on = k === lvl;
      b.className = on ? 'btn btn-nodes' : 'btn btn-secondary btn-nodes';
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  };
  try { const saved = localStorage.getItem('quantum_core_ai_level'); if (AI_LEVELS[saved]) gameConfig.aiLevel = saved; } catch (e) {}
  setAiLevelUI(gameConfig.aiLevel);
  Object.keys(aiLevelBtns).forEach(k => {
    bindClick(document.getElementById(aiLevelBtns[k]), () => {
      playSelectSound();
      gameConfig.aiLevel = k;
      try { localStorage.setItem('quantum_core_ai_level', k); } catch (e) {}
      setAiLevelUI(k);
    });
  });

  bindClick(btnNodes3, () => {
    playSelectSound();
    gameConfig.nodeCount = 3;
    setActiveNodeCountBtn(btnNodes3);
    renderNodeConfigList();
  });

  bindClick(btnNodes4, () => {
    playSelectSound();
    gameConfig.nodeCount = 4;
    setActiveNodeCountBtn(btnNodes4);
    renderNodeConfigList();
  });

  bindClick(btnNodes5, () => {
    playSelectSound();
    gameConfig.nodeCount = 5;
    setActiveNodeCountBtn(btnNodes5);
    renderNodeConfigList();
  });

  // Highlight default node count on load
  const defaultNodeBtn = gameConfig.nodeCount === 3 ? btnNodes3
    : gameConfig.nodeCount === 4 ? btnNodes4 : btnNodes5;
  if (defaultNodeBtn) setActiveNodeCountBtn(defaultNodeBtn);

  // Rule tick rows in setup
  Object.keys(ruleChecks).forEach(ruleNum => {
    const check = ruleChecks[ruleNum];
    if (!check) return;

    check.addEventListener('change', () => {
      playSelectSound();
      gameConfig.rulesUserSelection[`rule${ruleNum}`] = check.checked;
      syncRuleCardsUI();
    });
  });

  bindClick(btnAckRuleNotice, acknowledgeRuleNotice);
  bindClick(document.getElementById('btn-ack-multiplier'), () => { playSelectSound(); hideMultiplierPopup(); });

  // Start Game Button
  bindClick(btnStartGame, beginInputs);

  // Turn Screen Actions
  bindClick(btnAccessConfirm, () => {
    playSelectSound();
    btnAccessConfirm.style.display = 'none';
    turnPrompt.style.display = 'none';
    turnInputControls.style.display = 'block';
  });

  if (nodeInputSlider) {
    nodeInputSlider.addEventListener('input', (e) => {
      sliderValDisplay.textContent = e.target.value;
    });
  }

  const btnSliderMinus = document.getElementById('btn-slider-minus');
  const btnSliderPlus = document.getElementById('btn-slider-plus');
  if (btnSliderMinus && btnSliderPlus) {
    bindClick(btnSliderMinus, () => {
      let val = parseInt(nodeInputSlider.value, 10);
      if (val > 0) {
        val--;
        nodeInputSlider.value = val;
        sliderValDisplay.textContent = val;
        playTickSound();
      }
    });
    bindClick(btnSliderPlus, () => {
      let val = parseInt(nodeInputSlider.value, 10);
      if (val < 100) {
        val++;
        nodeInputSlider.value = val;
        sliderValDisplay.textContent = val;
        playTickSound();
      }
    });
  }

  document.querySelectorAll('.duel-choice-btn').forEach(b => {
    bindClick(b, () => {
      document.querySelectorAll('.duel-choice-btn').forEach(x => x.classList.remove('selected'));
      b.classList.add('selected');
      nodeInputSlider.value = b.dataset.value;
      sliderValDisplay.textContent = b.dataset.value;
      btnLockInput.disabled = false;
      playTickSound();
    });
  });

  bindClick(btnLockInput, handleLockInput);

  // Arena Screen Actions
  bindClick(btnArenaAction, handleArenaAction);
  bindClick(btnAbortGame, abortGame);

  const btnToggleLogs = document.getElementById('btn-toggle-logs');
  if (btnToggleLogs) {
    btnToggleLogs.addEventListener('click', () => {
      const card = btnToggleLogs.closest('.logs-card');
      if (!card) return;
      const open = card.classList.toggle('logs-open');
      btnToggleLogs.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
  }

  // Victory Screen Actions
  bindClick(document.getElementById('btn-restart-game'), () => {
    playSelectSound();
    if (rematchTimerId) {
      clearInterval(rematchTimerId);
      rematchTimerId = null;
    }
    gameState.phase = 'setup';
    gameState.rulePopupBegin = false; gameState.meltdownBegin = false;
    gameState.ruleNoticeQueue = [];
    hideRuleNoticeModal();
    hideMultiplierPopup();
    multiplierPopupShownKey = null;
    syncRuleCardsUI();
    document.body.classList.remove('nodes-3', 'nodes-4', 'nodes-5');
    switchScreen('setup');
    if (isOnlineHost()) {
      window.Network.broadcastAbort();
    }
  });

  bindClick(document.getElementById('btn-rematch-now'), () => {
    if (!isOnlineClient()) {
      triggerRematch();
    }
  });

  bindClick(document.getElementById('btn-rematch-cancel'), () => {
    if (rematchTimerId) {
      clearInterval(rematchTimerId);
      rematchTimerId = null;
    }
    playSelectSound();
    document.getElementById('victory-rematch-panel').style.display = 'none';
    gameState.phase = 'setup';
    gameState.rulePopupBegin = false; gameState.meltdownBegin = false;
    gameState.ruleNoticeQueue = [];
    hideRuleNoticeModal();
    hideMultiplierPopup();
    multiplierPopupShownKey = null;
    syncRuleCardsUI();
    document.body.classList.remove('nodes-3', 'nodes-4', 'nodes-5');
    switchScreen('setup');
    if (isOnlineHost()) {
      window.Network.broadcastAbort();
    }
  });

  // Audio Toggle Button
  bindClick(audioToggleBtn, () => {
    audioMuted = !audioMuted;
    if (audioMuted) {
      audioToggleBtn.classList.add('muted');
      audioToggleBtn.innerHTML = `
        <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="audio-icon-off"><line x1="1" y1="1" x2="23" y2="23"></line><path d="M9 9v6a3 3 0 0 0 5.12 2.12M18.36 5.64A9 9 0 0 1 20.1 15"></path><path d="M11 5L6 9H2v6h4l5 4V5z"></path></svg>
      `;
      if (window.quantumAudio) { window.quantumAudio.stopTensionMusic(); window.quantumAudio.stopMenuAmbient(); }
    } else {
      audioToggleBtn.classList.remove('muted');
      audioToggleBtn.innerHTML = `
        <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="audio-icon-on"><path d="M11 5L6 9H2v6h4l5 4V5z"></path><path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path><path d="M19.07 4.93a10 10 0 0 1 0 14.14"></path></svg>
      `;
      if (canPlayAudio()) {
        window.quantumAudio.init();
        window.quantumAudio.playSelect();
        syncMenuAmbient(document.body.classList.contains('setup-active') ? 'setup' : '');
        if (gameState.phase !== 'setup' && gameState.phase !== 'game_over') {
          startGameMusic();
        }
      }
    }
  });

  // Protocols Modal Events
  bindClick(btnProtocols, () => {
    playSelectSound();
    if (protocolsModal) protocolsModal.style.display = 'flex';
  });

  bindClick(btnCloseProtocols, () => {
    playSelectSound();
    if (protocolsModal) protocolsModal.style.display = 'none';
  });

  bindClick(btnEliminationRules, () => {
    playSelectSound();
    syncRuleCardsUI();
    if (eliminationRulesModal) eliminationRulesModal.style.display = 'flex';
  });

  bindClick(btnCloseEliminationRules, () => {
    playSelectSound();
    if (eliminationRulesModal) eliminationRulesModal.style.display = 'none';
  });
}

// Sound Helpers — only host / local devices output sound
function playSelectSound() {
  if (canPlayAudio()) window.quantumAudio.playSelect();
}

function playWarningSound() {
  if (canPlayAudio()) window.quantumAudio.playWarning();
}

function playClankSound() {
  if (canPlayAudio()) window.quantumAudio.playClank();
}

function playSizzleSound() {
  if (canPlayAudio()) window.quantumAudio.playSizzle();
}

function playTickSound() {
  if (canPlayAudio()) window.quantumAudio.playTick();
}

function playMeltdownSound() {
  if (canPlayAudio()) window.quantumAudio.playMeltdown();
}

function playHeartbeatSound() {
  if (canPlayAudio()) window.quantumAudio.playHeartbeat();
}

// Short jingle when the match ends: victory if you won, defeat if you didn't.
// Online: "you" is your display name. Local / pass-the-device: any human winner counts as a win.
function playEndJingle(winner) {
  if (!canPlayAudio()) return;
  let won = false;
  if (winner) {
    if (isOnlineGame()) {
      try { won = winner.name === window.Network.getDisplayName(); } catch (_) { won = false; }
    } else {
      won = winner.type === 'human';
    }
  }
  try { won ? window.quantumAudio.playVictoryJingle() : window.quantumAudio.playDefeatJingle(); } catch (_) {}
}

function playFinalRoundStinger() {
  if (canPlayAudio()) window.quantumAudio.playFinalRoundStinger();
}

function vibrate(pattern) {
  if (navigator.vibrate) {
    try { navigator.vibrate(pattern); } catch (_) {}
  }
}

// Calculate and update tension music intensity based on game state
function updateTensionIntensity() {
  if (!canPlayAudio()) return;
  
  const alivePlayers = gameConfig.players.filter(p => p.isAlive);
  if (alivePlayers.length === 0) return;

  // Worst (lowest) stability among alive players drives intensity
  const worstStability = Math.min(...alivePlayers.map(p => p.stability));
  // Map stability range [0, -10] to intensity [0.1, 1.0]
  const intensity = 0.1 + (Math.abs(worstStability) / 10) * 0.9;

  // Also factor in how few players remain (fewer = more tense)
  const eliminationBonus = (gameConfig.nodeCount - alivePlayers.length) * 0.08;

  const finalIntensity = Math.min(1.0, intensity + eliminationBonus);
  window.quantumAudio.setTensionIntensity(finalIntensity);
  currentTensionValue = finalIntensity;

  // Drive the screen vignette pulse off the same value (see style.css)
  document.documentElement.style.setProperty('--tension', finalIntensity.toFixed(3));

  // Low-stability heartbeat sound removed on purpose (sounds that build up with the game are off).

  // Haptic (no sound) the moment the match narrows to its final 2 nodes
  if (alivePlayers.length === 2 && !finalRoundStingerPlayed) {
    finalRoundStingerPlayed = true;
    vibrate([80, 40, 80]);
  }
}

function startGameMusic() {
  if (!canPlayAudio()) return;
  window.quantumAudio.init();
  if (window.quantumAudio.ctx && (window.quantumAudio.ctx.state === 'suspended' || window.quantumAudio.ctx.state === 'interrupted')) {
    window.quantumAudio.ctx.resume();
  }
  // Background tension music removed on purpose. Sound effects (clicks, heartbeat, stinger, meltdown...) stay.
  updateTensionIntensity();
}

function stopGameMusic() {
  if (window.quantumAudio) {
    try { window.quantumAudio.stopTensionMusic(); } catch (_) {}
  }
}

// Screen Routing (does not mutate gameState.phase — UI screens ≠ game phases)
function switchScreen(screenKey) {
  Object.keys(screens).forEach(key => {
    screens[key].style.display = 'none';
    screens[key].classList.remove('active');
  });
  screens[screenKey].style.display = 'flex';
  screens[screenKey].classList.add('active');

  document.body.classList.toggle('arena-active', screenKey === 'arena');
  document.body.classList.toggle('setup-active', screenKey === 'setup');
  document.body.classList.toggle('victory-active', screenKey === 'victory');
  syncMenuAmbient(screenKey);
}

// Homepage/menu music is removed: it never starts, on any screen.
function syncMenuAmbient(screenKey) {
  try {
    const q = window.quantumAudio;
    if (q) q.stopMenuAmbient();
  } catch (_) {}
}

// Render scale ticks
function renderScaleTicks() {
  scaleTicks.innerHTML = '';
  for (let i = 0; i <= 100; i += 5) {
    const tick = document.createElement('div');
    tick.className = 'scale-tick-mark';
    tick.setAttribute('data-val', i);
    scaleTicks.appendChild(tick);
  }
}

const TUBE_CHARACTERS = [
  { id: 'survivor', name: 'Quantum Survivor', file: 'assets/char-survivor.png' },
  { id: 'silver', name: 'Silver', file: 'assets/char-silver.png' },
  { id: 'crimson', name: 'Crimson', file: 'assets/char-crimson.png' },
  { id: 'hood', name: 'Hood', file: 'assets/char-hood.png' }
];

function characterById(id) {
  return TUBE_CHARACTERS.find(c => c.id === id) || TUBE_CHARACTERS[0];
}

function characterMarkup(characterId, isDead) {
  const c = characterById(characterId);
  return `<img class="tube-portrait${isDead ? ' dead' : ''}" src="${c.file}" alt="${c.name}">`;
}

let pendingCharacterByIndex = {};
let characterPickQueue = [];

function beginInputs() {
  playSelectSound();
  pendingCharacterByIndex = {};
  characterPickQueue = [];
  for (let i = 0; i < gameConfig.nodeCount; i++) {
    const typeEl = document.getElementById(`node-type-${i}`);
    if (typeEl && typeEl.value === 'human') characterPickQueue.push(i);
  }
  if (characterPickQueue.length === 0) {
    startGame();
    return;
  }
  showNextCharacterPick();
}

function showNextCharacterPick() {
  const screen = document.getElementById('character-select-screen');
  const nameEl = document.getElementById('character-select-name');
  const optionsEl = document.getElementById('character-select-options');
  if (!screen || !optionsEl) {
    startGame();
    return;
  }
  const nodeIndex = characterPickQueue[0];
  const nameInput = document.getElementById(`node-name-${nodeIndex}`);
  if (nameEl) nameEl.textContent = (nameInput && nameInput.value.trim()) || `Player ${nodeIndex + 1}`;
  optionsEl.innerHTML = TUBE_CHARACTERS.map(c => `
    <button type="button" class="character-choice" data-character="${c.id}">
      <img src="${c.file}" alt="${c.name}">
      <span>${c.name}</span>
    </button>
  `).join('');
  optionsEl.querySelectorAll('.character-choice').forEach(btn => {
    btn.addEventListener('click', () => {
      playSelectSound();
      pendingCharacterByIndex[nodeIndex] = btn.dataset.character;
      characterPickQueue.shift();
      if (characterPickQueue.length > 0) showNextCharacterPick();
      else {
        screen.style.display = 'none';
        startGame();
      }
    });
  });
  screen.style.display = 'flex';
}

// Render Setup Player inputs dynamically
function renderNodeConfigList() {
  if (!nodeConfigList) return;
  nodeConfigList.innerHTML = '';
  for (let i = 0; i < gameConfig.nodeCount; i++) {
    const row = document.createElement('div');
    row.className = 'node-config-row';
    const personality = aiPersonalities[(i + 3) % aiPersonalities.length];
    row.innerHTML = `
      <span class="node-label">Player ${i + 1}</span>
      <div>
        <input type="text" id="node-name-${i}" value="${escapeHTML(i === 0 ? getPlayerName() : 'AI ' + i)}" placeholder="Name" maxlength="20"${i === 0 ? ' readonly title="Your name can be changed with a Name Change Card in the Shop"' : ''}>
        <select id="node-ai-personality-${i}" hidden>
          ${aiPersonalities.map(p => `<option value="${p}" ${p === personality ? 'selected' : ''}>${p}</option>`).join('')}
        </select>
        <span class="node-profile-stats" id="node-stats-${i}" style="display: none;"></span>
      </div>
      <div>
        <select id="node-type-${i}">
          <option value="human" ${i === 0 ? 'selected' : ''}>Human</option>
          <option value="ai" ${i !== 0 ? 'selected' : ''}>AI</option>
        </select>
      </div>
      <div>
        <select id="node-theme-${i}" class="node-theme-select">
          <option value="green">Green Core</option>
        </select>
      </div>
    `;
    nodeConfigList.appendChild(row);

    const typeSelect = row.querySelector(`#node-type-${i}`);
    typeSelect.addEventListener('change', () => {
      togglePersonalityDropdown(i);
      refreshSeatNames();
    });

    const nameInput = row.querySelector(`#node-name-${i}`);
    nameInput.addEventListener('input', () => {
      updateNodeRowProfileDetails(i);
    });

    const themeSelect = row.querySelector(`#node-theme-${i}`);
    themeSelect.addEventListener('change', () => {
      const pName = nameInput.value.trim();
      if (pName) {
        updateProfileStats(pName, { selectedTheme: themeSelect.value });
      }
    });
  }
  refreshSeatNames();
}

// AI seats are always "AI 1", "AI 2"...; human seats show a real name.
function refreshSeatNames() {
  let ai = 0;
  for (let i = 0; i < gameConfig.nodeCount; i++) {
    const typeEl = document.getElementById(`node-type-${i}`);
    const nameEl = document.getElementById(`node-name-${i}`);
    if (!typeEl || !nameEl) continue;
    if (typeEl.value === 'ai') {
      ai++;
      nameEl.value = `AI ${ai}`;
      nameEl.readOnly = true;
      nameEl.classList.add('seat-locked');
    } else {
      const cur = nameEl.value.trim();
      if (nameEl.readOnly || !cur || /^AI \d+$/.test(cur)) {
        nameEl.value = i === 0 ? getPlayerName() : `Player ${i + 1}`;
      }
      nameEl.readOnly = (i === 0);   // seat 1 is you: your name only changes with a Name Change Card in the Shop
      nameEl.classList.remove('seat-locked');
    }
    updateNodeRowProfileDetails(i);
  }
}

// Global scope bindings for dynamic selects
window.togglePersonalityDropdown = function(index) {
  const typeSelect = document.getElementById(`node-type-${index}`);
  const personalitySelect = document.getElementById(`node-ai-personality-${index}`);
  if (typeSelect.value === 'human') {
    personalitySelect.disabled = true;
    personalitySelect.style.opacity = '0.3';
  } else {
    personalitySelect.disabled = false;
    personalitySelect.style.opacity = '1';
  }
};

// Start Game and Initialize Player state
function startGame() {
  playSelectSound();
  markExplainerMatch();
  gameConfig.players = [];
  
  for (let i = 0; i < gameConfig.nodeCount; i++) {
    const nameVal = QCNames.clean(document.getElementById(`node-name-${i}`).value, `Player ${i + 1}`);
    const typeVal = document.getElementById(`node-type-${i}`).value;
    const personalityVal = document.getElementById(`node-ai-personality-${i}`).value;
    const themeVal = typeVal === 'human' ? document.getElementById(`node-theme-${i}`).value : 'green';
    const characterVal = pendingCharacterByIndex[i] || TUBE_CHARACTERS[i % TUBE_CHARACTERS.length].id;
    
    if (typeVal === 'human') {
      updateProfileStats(nameVal, { gamesPlayed: (getProfile(nameVal).gamesPlayed || 0) + 1 });
    }
    
    gameConfig.players.push({
      id: i + 1,
      name: nameVal,
      type: typeVal,
      personality: typeVal === 'ai' ? personalityVal : 'none',
      theme: themeVal,
      stability: 0,
      isAlive: true,
      lastChoice: null,
      isDisqualified: false,
      isWinner: false
    });
  }

  // Reset State
  gameState.currentRound = 1;
  gameState.history = [];
  gameState.activeHumanIndex = -1;
  gameState.collapse = false;
  gameState.ruleReasons = {};
  gameState.multiplier = 0.8;
  gameState.multMode = 'normal';
  gameState.multAnnounceRound = 0;
  multiplierPopupShownKey = null;
  gameState.ruleNoticeQueue = [];
  gameState.duelRulesShown = false;
  finalRoundStingerPlayed = false;

  // Reset active rules from setup selections (clears auto-added rules from prior game)
  gameConfig.rules = {
    multiplier: false,
    rule1: gameConfig.rulesUserSelection.rule1,
    rule2: gameConfig.rulesUserSelection.rule2,
    rule3: gameConfig.rulesUserSelection.rule3
  };
  gameConfig.rulesAtStart = {
    rule1: gameConfig.rules.rule1,
    rule2: gameConfig.rules.rule2,
    rule3: gameConfig.rules.rule3
  };
  gameConfig.dynamicRules = {};
  gameState.directorLastInjectRound = 0;
  gameState.lastDirectorReason = '';
  
  // Render Arena UI baseline
  renderActiveRulesTags();
  renderArenaNodeCards();
  resetScalePlot();
  renderLogs();
  
  roundNumberLcd.textContent = `Round ${gameState.currentRound}`;

  lcdAverage.textContent = '--.--';
  lcdTarget.textContent = '--.--';

  gameState.phase = 'arena'; // wait for Begin Inputs
  lastSyncedPhase = null;
  switchScreen('arena');
  btnAbortGame.style.display = 'block';
  btnArenaAction.style.display = 'none';

  document.body.classList.remove('nodes-3', 'nodes-4', 'nodes-5');
  document.body.classList.add(`nodes-${gameConfig.nodeCount}`);
  
  if (isOnlineHost()) {
    // Auto-seat: Host + connected friends as humans; leftover seats become AI
    const lobby = window.Network.getLobby();
    const hostName = QCNames.clean(document.getElementById('host-player-name').value, '')
      || window.Network.getDisplayName()
      || 'Host';
    const remotes = lobby.filter(p => !p.isHost);
    peerToPlayerMap = {};
    myPlayerId = gameConfig.players[0].id;

    gameConfig.players[0].type = 'human';
    gameConfig.players[0].personality = 'none';
    gameConfig.players[0].name = hostName;
    gameConfig.players[0].uid = QCId.get();
    gameConfig.players[0].theme = getProfileTheme(hostName);
    updateProfileStats(hostName, { gamesPlayed: (getProfile(hostName).gamesPlayed || 0) + 1 });

    let remoteIndex = 0;
    for (let i = 1; i < gameConfig.players.length; i++) {
      if (remoteIndex < remotes.length) {
        const remote = remotes[remoteIndex++];
        gameConfig.players[i].type = 'human';
        gameConfig.players[i].personality = 'none';
        gameConfig.players[i].name = remote.name || (`Remote ${remoteIndex}`);
        gameConfig.players[i].uid = QCId.clean(remote.uid);
        gameConfig.players[i].theme = remote.theme || 'green';
        peerToPlayerMap[remote.peerId] = gameConfig.players[i].id;
      } else {
        // Fill with AI — keep configured personality when possible
        const personalitySelect = document.getElementById(`node-ai-personality-${i}`);
        const nameInput = document.getElementById(`node-name-${i}`);
        gameConfig.players[i].type = 'ai';
        gameConfig.players[i].uid = '';
        gameConfig.players[i].personality = (personalitySelect && personalitySelect.value) || aiPersonalities[(i - 1) % aiPersonalities.length];
        gameConfig.players[i].name = (nameInput && QCNames.clean(nameInput.value, '')) || defaultNames[i] || (`AI Core ${i + 1}`);
        gameConfig.players[i].theme = 'green';
      }
    }

    // Name leftover AI seats AI 1, AI 2...
    let aiCount = 0;
    gameConfig.players.forEach(p => { if (p.type === 'ai') p.name = `AI ${++aiCount}`; });

    // Extra friends beyond seat count spectate (no mapping)
    renderArenaNodeCards();
    window.Network.broadcastState({ gameConfig, gameState, peerToPlayerMap });
  } else if (!isOnlineClient()) {
    myPlayerId = gameConfig.players[0].id;
  }

  // Start tension music (host / local only)
  startGameMusic();

  gameState.rulePopupBegin = false; gameState.meltdownBegin = false;
  showRoundReady();
}

// Round multiplier. Normal rounds use x0.8. While the Shifting Multiplier is on (every player picked 5 or lower),
// each round uses x1.2. Every player picking 95 or higher resets it to x0.8.
const MULTIPLIER_NORMAL = 0.8;
const MULTIPLIER_HIGH = 1.2;             // fixed: the Shifting Multiplier is always x1.2 while it is on (players no longer vote)
const MULTIPLIER_HIGH_CHOICES = [MULTIPLIER_HIGH];
function getMultiplier() {
  return typeof gameState.multiplier === 'number' ? gameState.multiplier : 0.8;
}
function rollMultiplier() {
  const others = MULTIPLIER_HIGH_CHOICES.filter(v => v !== gameState.multiplier);
  const options = others.length ? others : MULTIPLIER_HIGH_CHOICES;   // with a single value, keep using it
  gameState.multiplier = options[Math.floor(Math.random() * options.length)];
}
// Plain-language description of how the target relates to the average (works for x<1, x=1 and x>1)
function describeMultiplier(m) {
  const pct = Math.round(Math.abs(1 - m) * 100);
  if (pct === 0) return 'the same as the average';
  return m < 1 ? `${pct}% lower than the average` : `${pct}% higher than the average`;
}
function updateMultiplierUI() {
  const m = getMultiplier();
  const label = document.getElementById('lcd-target-label');
  if (label) label.textContent = `Target ×${m.toFixed(1)}`;
  const turn = document.getElementById('turn-mult');
  if (turn) turn.textContent = `This round: target = average × ${m.toFixed(1)} (${describeMultiplier(m)})`;
}

// Popup that announces the multiplier when it changes (shown once to the host and every online player)
let multiplierPopupShownKey = null;
function multiplierPopupDue() {
  // The popup shows once, in the round where the multiplier changes (to x1.2, or back to x0.8), not before every round
  return gameState.multAnnounceRound === gameState.currentRound;
}
function showMultiplierPopup() {
  const modal = document.getElementById('multiplier-popup');
  if (!modal) return;
  const m = getMultiplier();
  const key = `${gameState.currentRound}:${m}`;
  if (multiplierPopupShownKey === key) return; // already shown for this round
  multiplierPopupShownKey = key;
  const round = document.getElementById('multiplier-popup-round');
  const value = document.getElementById('multiplier-popup-value');
  const desc = document.getElementById('multiplier-popup-desc');
  if (round) round.textContent = `ROUND ${gameState.currentRound}`;
  if (value) {
    value.textContent = `×${m.toFixed(1)}`;
    value.classList.remove('mult-low', 'mult-high', 'mult-even');
    value.classList.add(m < 1 ? 'mult-low' : (m > 1 ? 'mult-high' : 'mult-even'));
  }
  if (desc) {
    desc.textContent = `Target = average × ${m.toFixed(1)}, so the target is ${describeMultiplier(m)}.` +
      (getAliveCount() <= 2 ? ' Only two players are left, so the multiplier stays at ×0.8 until the end.'
        : (gameState.multMode === 'normal' ? ' The multiplier is back to normal.' : ''));
  }
  modal.style.display = 'flex';
  playWarningSound();
  vibrate([40, 30, 60]);
}
function hideMultiplierPopup() {
  const modal = document.getElementById('multiplier-popup');
  if (modal) modal.style.display = 'none';
}

function aliveHumanPlayers() { return gameConfig.players.filter(p => p.isAlive && p.type === 'human'); }

// Every round (including round 1) waits for the Begin Inputs button
function showRoundReady() {
  if (!isOnlineClient()) {
    if (gameConfig.rules.multiplier) {
      gameState.multiplier = MULTIPLIER_HIGH;                     // fixed x1.2 for as long as the rule is on
    } else gameState.multiplier = 0.8;
  }
  updateMultiplierUI();
  const m = getMultiplier();
  const beginLabel = roundStartLabel();
  arenaInstructions.textContent = gameConfig.rules.multiplier
    ? `Round ${gameState.currentRound}. This round's multiplier is ×${m.toFixed(1)}, so the target is ${describeMultiplier(m)}. When everyone is ready, press ${beginLabel}.`
    : `Round ${gameState.currentRound}. When everyone is ready, press ${beginLabel}.`;
  btnArenaAction.textContent = beginLabel;
  btnArenaAction.style.display = isOnlineClient() ? 'none' : 'block';
  if (multiplierPopupDue()) showMultiplierPopup();
  else hideMultiplierPopup();
  if (isOnlineHost() && !holdArenaBroadcast) {
    window.Network.broadcastState({ gameConfig, gameState, peerToPlayerMap });
  }
}

// Abort Game
function abortGame() {
  playSelectSound();
  if (isOnlineClient()) return; // Host controls abort
  showDialog({
    message: 'Are you sure you want to abort the current simulation sequence?',
    confirmText: 'Abort',
    cancelText: 'Keep playing',
    onConfirm: doAbortGame
  });
}
function doAbortGame() {
  {
    stopGameMusic();
    if (isOnlineHost() && window.Network.broadcastAbort) {
      window.Network.broadcastAbort();
    }
    gameState.phase = 'setup';
    gameState.rulePopupBegin = false; gameState.meltdownBegin = false;
    gameState.ruleNoticeQueue = [];
    hideRuleNoticeModal();
    hideMultiplierPopup();
    multiplierPopupShownKey = null;
    syncRuleCardsUI();
    document.body.classList.remove('nodes-3', 'nodes-4', 'nodes-5');
    switchScreen('setup');
  }
}

// Render active rules tags in sidebar
function syncRuleCardsUI() {
  Object.keys(ruleCards).forEach(ruleNum => {
    const card = ruleCards[ruleNum];
    const check = ruleChecks[ruleNum];
    const enabled = !!gameConfig.rulesUserSelection[`rule${ruleNum}`];
    if (check) check.checked = enabled;
    if (card) {
      card.classList.toggle('enabled', enabled);
    }
  });
  updateEliminationRulesSummary();
}

function updateEliminationRulesSummary() {
  if (!eliminationRulesSummary) return;
  const selected = [1, 2, 3].filter(n => gameConfig.rulesUserSelection[`rule${n}`]);
  if (selected.length === 0) {
    eliminationRulesSummary.textContent = 'No rules selected — all added on elimination';
    return;
  }
  const names = selected.map(n => RULE_DEFINITIONS[n].shortTag).join(', ');
  eliminationRulesSummary.textContent = `${selected.length} rule${selected.length > 1 ? 's' : ''} active from Round 1: ${names}`;
}

function getNextUnmarkedEliminationRule() {
  for (const ruleNum of [1, 2, 3]) {
    const key = `rule${ruleNum}`;
    if (!gameConfig.rulesAtStart[key] && !gameConfig.rules[key]) {
      return ruleNum;
    }
  }
  return null;
}

function addEliminationRules(eliminationCount) {
  const added = [];
  const alive = getAliveCount();

  // At 2 nodes, only Same-Value (1) and Zero-One Override (3) may be added
  // At 1 or fewer, add nothing
  const allowed = alive <= 1 ? [] : alive === 2 ? [1, 3] : [1, 2, 3];

  for (let i = 0; i < eliminationCount; i++) {
    let ruleNum = null;
    for (const n of allowed) {
      const key = `rule${n}`;
      if (!gameConfig.rulesAtStart[key] && !gameConfig.rules[key]) {
        ruleNum = n;
        break;
      }
    }
    if (!ruleNum) break;
    gameConfig.rules[`rule${ruleNum}`] = true;
    added.push(ruleNum);
  }
  if (added.length > 0) {
    renderActiveRulesTags();
  }
  return added;
}

function getRuleDefinition(ruleId) {
  if (RULE_DEFINITIONS[ruleId]) return { ...RULE_DEFINITIONS[ruleId], id: ruleId };
  if (gameConfig.dynamicRules && gameConfig.dynamicRules[ruleId]) {
    return gameConfig.dynamicRules[ruleId];
  }
  if (ADAPTIVE_RULE_POOL[ruleId]) return { ...ADAPTIVE_RULE_POOL[ruleId] };
  return null;
}

function isDynamicRuleActive(ruleId) {
  return !!(gameConfig.dynamicRules && gameConfig.dynamicRules[ruleId]);
}

function activateDynamicRule(ruleId, reason) {
  const template = ADAPTIVE_RULE_POOL[ruleId];
  if (!template || isDynamicRuleActive(ruleId)) return null;
  gameConfig.dynamicRules[ruleId] = {
    ...template,
    inventedAtRound: gameState.currentRound,
    reason: reason || ''
  };
  return ruleId;
}

/** Score how "solved"/predictable the current meta feels. */
function analyzeMetaPressure() {
  const history = gameState.history || [];
  if (history.length === 0) {
    return { score: 0, reasons: [], suggested: [] };
  }

  const windowSize = Math.min(3, history.length);
  const recent = history.slice(-windowSize);
  let score = 0;
  const reasons = [];
  const suggested = [];

  const allChoices = [];
  recent.forEach(r => {
    Object.values(r.choices || {}).forEach(c => {
      if (c !== null && c !== undefined) allChoices.push(Number(c));
    });
  });

  if (allChoices.length === 0) {
    return { score: 0, reasons, suggested };
  }

  const lowRatio = allChoices.filter(c => c <= 15).length / allChoices.length;
  const veryLowRatio = allChoices.filter(c => c <= 8).length / allChoices.length;
  const avgTarget = recent.reduce((s, r) => s + (r.target || 0), 0) / recent.length;
  const mean = allChoices.reduce((a, b) => a + b, 0) / allChoices.length;
  const variance = allChoices.reduce((s, c) => s + (c - mean) ** 2, 0) / allChoices.length;
  const std = Math.sqrt(variance);

  // Classic home-play failure mode: everyone piles into 1–15 from early rounds
  if (lowRatio >= 0.5) {
    score += 0.4;
    reasons.push('Majority of players collapsed into the low band (≤15).');
    suggested.push('floor_ban', 'range_lift', 'low_majority_tax', 'parity_lock');
  }
  if (veryLowRatio >= 0.4) {
    score += 0.25;
    reasons.push('Heavy spam of ultra-low values (≤8) — classic solved meta.');
    suggested.push('floor_ban', 'range_lift');
  }
  if (avgTarget < 22) {
    score += 0.28;
    reasons.push(`Target band collapsed (avg target ${avgTarget.toFixed(1)}).`);
    suggested.push('floor_ban', 'range_lift', 'low_majority_tax');
  }
  if (std < 9 && allChoices.length >= 3) {
    score += 0.32;
    reasons.push('Choices are tightly clustered — the field looks solved.');
    suggested.push('parity_lock');
  }

  const winners = recent.map(r => r.winnerId).filter(id => id !== null && id !== undefined);
  if (winners.length >= 2 && winners.every(w => w === winners[0])) {
    score += 0.22;
    reasons.push('Same player is dominating consecutive rounds.');
    suggested.push('anchor_ban');
  }

  // Even round 1 can feel finished if everyone already plays the low meta
  if (history.length === 1 && (lowRatio >= 0.55 || avgTarget < 25)) {
    score += 0.18;
    reasons.push('Round-1 low-number meta detected — injecting pressure early.');
    suggested.push('floor_ban', 'low_majority_tax', 'range_lift');
  }

  // Over-correction into highs after a floor-style shock (future rounds)
  const highRatio = allChoices.filter(c => c >= 75).length / allChoices.length;
  if (highRatio >= 0.45 && isDynamicRuleActive('floor_ban')) {
    score += 0.2;
    reasons.push('Field over-corrected into the high band.');
    suggested.push('ceiling_cap');
  }

  return {
    score: Math.min(1, score),
    reasons,
    suggested: [...new Set(suggested)]
  };
}

function pickInventableRule(analysis) {
  const unused = Object.keys(ADAPTIVE_RULE_POOL).filter(id => !isDynamicRuleActive(id));
  if (unused.length === 0) return null;

  const preferred = (analysis.suggested || []).filter(id => unused.includes(id));
  const pool = preferred.length > 0 ? preferred : unused;
  return pool[Math.floor(Math.random() * pool.length)];
}

/**
 * Adaptive Protocol Engine — watches the board and creates/activates rules
 * so the game never settles into a finished-feeling meta.
 */
function decideAdaptiveInjections(options = {}) {
  // Adaptive rules are switched off. Only the elimination rules and the changing multiplier remain.
  return { injected: [], analysis: { score: 0, reasons: [] } };
}

function queueRuleNotices(ruleIds, analysis) {
  if (!ruleIds || ruleIds.length === 0) return false;
  gameState.ruleNoticeQueue = [...ruleIds];
  gameState.phase = 'rule_notice';
  gameState.lastDirectorReason = (analysis && analysis.reasons && analysis.reasons[0]) || gameState.lastDirectorReason || '';
  btnArenaAction.style.display = 'none';
  showRuleNotice(ruleIds[0], { announce: true });
  if (isOnlineHost()) {
    window.Network.broadcastState({ gameConfig, gameState, peerToPlayerMap });
  }
  return true;
}

function showRuleNotice(ruleId, options = {}) {
  const def = getRuleDefinition(ruleId);
  if (!def || !ruleNoticeModal) return;

  const badge = document.getElementById('rule-notice-badge');
  const isAdaptive = (typeof ruleId === 'string' && ruleId !== 'multiplier') || (def.source === 'adaptive') || !!ADAPTIVE_RULE_POOL[ruleId];

  if (badge) {
    badge.textContent = isAdaptive
      ? 'ADAPTIVE PROTOCOL ENGINE'
      : 'ELIMINATION PROTOCOL ADDED';
  }
  if (ruleNoticeTitle) ruleNoticeTitle.textContent = def.name;
  if (ruleNoticeDesc) ruleNoticeDesc.textContent = def.desc;
  if (ruleNoticeDesc) ruleNoticeDesc.style.whiteSpace = '';
  if (btnAckRuleNotice) btnAckRuleNotice.textContent = 'Acknowledge Protocol';

  const isDuelRules = ruleId === 3 && getAliveCount() === 2;
  if (isDuelRules) {
    // Simple, easy-to-read rules for the final 2 players
    if (badge) badge.textContent = '2 PLAYERS LEFT';
    if (ruleNoticeTitle) ruleNoticeTitle.textContent = 'FINAL DUEL';
    if (ruleNoticeDesc) {
      ruleNoticeDesc.style.whiteSpace = 'pre-line';
      ruleNoticeDesc.textContent =
        'Both players secretly pick a number from 0 to 100.\n\n' +
        '1. The LOWER number wins the round.\n' +
        '2. Special case: 0 vs 100 → the player who picked 100 wins!\n' +
        '3. Same number → both players lose the round.';
    }
    if (ruleNoticeContext) {
      ruleNoticeContext.textContent = 'Think of it like Rock-Paper-Scissors: 100 beats 0, 0 beats 1, 1 beats 100.';
    }
    if (btnAckRuleNotice) btnAckRuleNotice.textContent = 'Got it';
  } else if (ruleNoticeContext) {
    ruleNoticeContext.textContent = '';
  }

  if (ruleNoticeContext) ruleNoticeContext.style.display = ruleNoticeContext.textContent ? '' : 'none';
  ruleNoticeModal.style.display = 'flex';
  if (btnAckRuleNotice) {
    btnAckRuleNotice.style.display = 'block';
  }

  if (options.announce) {
    playWarningSound();
    vibrate([60, 40, 80]);
  }
}

function hideRuleNoticeModal() {
  if (ruleNoticeModal) ruleNoticeModal.style.display = 'none';
}

function acknowledgeRuleNotice() {
  if (isOnlineClient()) return;
  playSelectSound();

  if (!gameState.ruleNoticeQueue || gameState.ruleNoticeQueue.length === 0) {
    hideRuleNoticeModal();
    return;
  }

  gameState.ruleNoticeQueue.shift();

  if (gameState.ruleNoticeQueue.length > 0) {
    showRuleNotice(gameState.ruleNoticeQueue[0], { announce: true });
  } else {
    hideRuleNoticeModal();
    gameState.rulePopupBegin = true;   // after a rule popup the next round shows "Meltdowns and Begin" (Settings seconds, 20 by default)
    finishMeltdownAndAdvanceRound();
  }

  if (isOnlineHost()) {
    window.Network.broadcastState({ gameConfig, gameState, peerToPlayerMap });
  }
  queueMicrotask(() => { if (window.qcTickNow) window.qcTickNow(); });   // seconds on the new round's button right away
}

function getAliveCount() {
  return gameConfig.players.filter(p => p.isAlive).length;
}

/**
 * Final duel (exactly 2 alive):
 * - Strip Precision Spike + every Adaptive inventable
 * - Keep Same-Value DQ if already on; otherwise turn it on
 * - Keep Zero-One Override if already on; otherwise turn it on
 * Returns rule ids that were newly activated (for notice queue).
 */
function ensureDuelProtocols() {
  const newlyAdded = [];

  // Other rules must be gone in the duel
  gameConfig.rules.rule2 = false;
  gameConfig.rules.rule1 = true;   // same number in the duel: both players lose the round
  gameConfig.dynamicRules = {};
  gameConfig.rules.multiplier = false;   // no shifting multiplier in the duel: always x0.8
  gameState.multMode = 'normal';
  gameState.multiplier = MULTIPLIER_NORMAL;

  if (!gameConfig.rules.rule3) {
    gameConfig.rules.rule3 = true;
    newlyAdded.push(3);
  }

  renderActiveRulesTags();
  return newlyAdded;
}

/**
 * Final stretch rules:
 * - 2 nodes left → only Same-Value DQ (rule1) + Zero-One Override (rule3)
 * - 1 (or 0) left → no rules shown or applied
 * Returns newly activated classic rule ids when entering duel.
 */
function syncRulesForAliveCount() {
  const alive = getAliveCount();

  if (alive <= 1) {
    gameConfig.rules.rule1 = false;
    gameConfig.rules.rule2 = false;
    gameConfig.rules.rule3 = false;
    gameConfig.dynamicRules = {};
    renderActiveRulesTags();
    return [];
  }

  if (alive === 2) {
    return ensureDuelProtocols();
  }

  renderActiveRulesTags();
  return [];
}

function renderActiveRulesTags() {
  if (!activeRulesTags) return;
  activeRulesTags.innerHTML = '';

  const alive = getAliveCount();

  // Solo winner (or empty field) — hide all protocol tags
  if (alive <= 1) {
    return;
  }

  // 1v1 — only Same-Value DQ + Zero-One Override (both should be on)
  if (alive === 2) {
    if (gameConfig.rules.rule1) {
      activeRulesTags.innerHTML += `<span class="rule-tag">${RULE_DEFINITIONS[1].shortTag}</span>`;
    }
    if (gameConfig.rules.rule3) {
      activeRulesTags.innerHTML += `<span class="rule-tag">${RULE_DEFINITIONS[3].shortTag}</span>`;
    }
    if (gameConfig.rules.multiplier) {
      activeRulesTags.innerHTML += `<span class="rule-tag">${RULE_DEFINITIONS.multiplier.shortTag}</span>`;
    }
    return;
  }

  if (gameConfig.rules.rule1) {
    activeRulesTags.innerHTML += `<span class="rule-tag">${RULE_DEFINITIONS[1].shortTag}</span>`;
  }
  if (gameConfig.rules.rule2) {
    activeRulesTags.innerHTML += `<span class="rule-tag">${RULE_DEFINITIONS[2].shortTag}</span>`;
  }
  if (gameConfig.rules.rule3) {
    activeRulesTags.innerHTML += `<span class="rule-tag">${RULE_DEFINITIONS[3].shortTag}</span>`;
  }
  if (gameConfig.rules.multiplier) {
    activeRulesTags.innerHTML += `<span class="rule-tag">${RULE_DEFINITIONS.multiplier.shortTag}</span>`;
  }
  Object.keys(gameConfig.dynamicRules || {}).forEach(id => {
    const def = gameConfig.dynamicRules[id];
    if (def && def.shortTag) {
      activeRulesTags.innerHTML += `<span class="rule-tag rule-tag-adaptive">${def.shortTag}</span>`;
    }
  });
  if (activeRulesTags.innerHTML === '') {
    activeRulesTags.innerHTML = `<span class="rule-tag" style="background: rgba(255,255,255,0.03); color: var(--text-secondary); border-color: rgba(255,255,255,0.05)">No Active Overrides</span>`;
  }
}

/** Apply inventable DQ filters after classic Rule 1. Mutates players + lists. */
function applyAdaptiveDisqualifiers(activePlayers, validChoices, disqualifiedIds) {
  const dyn = gameConfig.dynamicRules || {};
  if (Object.keys(dyn).length === 0) {
    return { validChoices, disqualifiedIds };
  }

  const prevWinnerChoice = (() => {
    if (!gameState.history.length) return null;
    const prev = gameState.history[gameState.history.length - 1];
    if (!prev || prev.winnerId == null) return null;
    const winnerPlayer = gameConfig.players.find(p => p.id === prev.winnerId);
    if (!winnerPlayer) return null;
    const name = winnerPlayer.name;
    return prev.choices[name];
  })();

  const stillValid = [];
  const dq = new Set(disqualifiedIds);

  validChoices.forEach(item => {
    const p = gameConfig.players.find(pl => pl.id === item.id);
    if (!p) return;
    let banned = false;
    let choice = item.choice;

    if (dyn.floor_ban && choice <= (dyn.floor_ban.params.maxBanned || 10)) banned = true;
    if (dyn.range_lift && choice < (dyn.range_lift.params.minAllowed || 25)) banned = true;
    if (dyn.ceiling_cap && choice > (dyn.ceiling_cap.params.maxAllowed || 80)) banned = true;
    if (dyn.parity_lock) {
      const needEven = dyn.parity_lock.params.requireEven !== false;
      if (needEven && choice % 2 !== 0) banned = true;
      if (!needEven && choice % 2 === 0) banned = true;
    }
    if (dyn.anchor_ban && prevWinnerChoice !== null && prevWinnerChoice !== undefined && choice === prevWinnerChoice) {
      banned = true;
    }

    if (banned) {
      p.isDisqualified = true;
      dq.add(p.id);
    } else {
      stillValid.push(item);
    }
  });

  return { validChoices: stillValid, disqualifiedIds: [...dq] };
}

function pickWinnerWithAdaptiveRules(validChoices, target, rule3Triggered) {
  if (rule3Triggered) return { winnerIds: [], echoInversion: false };
  if (!validChoices.length) return { winnerIds: [], echoInversion: false };

  const ranked = [...validChoices]
    .map(item => ({ ...item, diff: Math.abs(item.choice - target) }))
    .sort((a, b) => a.diff - b.diff);

  const minDiff = ranked[0].diff;
  const winners = ranked.filter(r => r.diff === minDiff);
  return { winnerIds: winners.map(r => r.id), echoInversion: false };
}

function applyLowMajorityTax(activePlayers, stabilityUpdates) {
  if (!isDynamicRuleActive('low_majority_tax')) return false;
  const threshold = (gameConfig.dynamicRules.low_majority_tax.params.threshold || 20);
  const lowPickers = activePlayers.filter(p => p.lastChoice <= threshold);
  if (lowPickers.length === 0) return false;
  if (lowPickers.length <= activePlayers.length / 2) return false;

  let hit = false;
  lowPickers.forEach(p => {
    p.stability -= 1;
    if (p.stability < -10) p.stability = -10;
    stabilityUpdates[p.name] = (stabilityUpdates[p.name] || 0) - 1;
    hit = true;
  });
  return hit;
}

// Render static layout of player cards inside Arena
function renderArenaNodeCards() {
  nodesContainer.innerHTML = '';
  gameConfig.players.forEach(player => {
    const card = document.createElement('div');
    card.id = `player-card-${player.id}`;
    card.className = `node-card glass-panel ${player.isAlive ? '' : 'eliminated'}`;
    
    card.innerHTML = `
      <div class="node-header">
        <div class="node-name">${escapeHTML(player.name)}</div>
      </div>
      
      <div class="node-value-badge" id="node-val-${player.id}">
        ${player.isAlive ? 'WAITING' : 'OFFLINE'}
      </div>

      <div class="plasma-tube-wrapper">
        <div class="plasma-tube-cap-top"></div>
        <div class="plasma-tube-cylinder">
          <div class="plasma-fluid theme-${player.theme || 'green'}" id="plasma-fluid-${player.id}"></div>
        </div>
        <div class="plasma-tube-cap-bottom"></div>
        
        <!-- Meltdown overlay -->
        <div class="meltdown-overlay" id="meltdown-overlay-${player.id}" style="display: none;">
          <div class="meltdown-text">Meltdown</div>
          <div class="meltdown-subtext">Core offline</div>
        </div>
      </div>

      <div>
        <span style="font-size: 0.75rem; color: var(--text-secondary); text-transform: uppercase;">Stability: </span>
        <span class="stability-score green" id="stability-score-${player.id}">${player.stability}/-10</span>
      </div>
    `;
    
    nodesContainer.appendChild(card);
    
    // Update liquid level initially
    updatePlayerLiquidUI(player.id);
  });
}

// Update liquid levels and animations for a single player core
function updatePlayerLiquidUI(playerId) {
  const player = gameConfig.players.find(p => p.id === playerId);
  const fluid = document.getElementById(`plasma-fluid-${playerId}`);
  const card = document.getElementById(`player-card-${playerId}`);
  const scoreText = document.getElementById(`stability-score-${playerId}`);
  
  if (!player || !fluid) return;

  // Percentage fill calculation: (stability / -10) * 100
  // starts at 0% when stability is 0, reaches 100% when stability is -10
  const percentage = Math.max(0, Math.min(100, (player.stability / -10) * 100));
  fluid.style.height = `${percentage}%`;
  fluid.style.setProperty('--fill', `${percentage}%`);

  // Color profiles
  card.classList.remove('danger', 'melted');
  scoreText.className = 'stability-score';
  
  if (player.stability <= -7) {
    card.classList.add('danger');
    scoreText.classList.add('red');
  } else if (player.stability <= -4) {
    scoreText.classList.add('orange');
  } else {
    scoreText.classList.add('green');
  }

  scoreText.textContent = `${player.stability}/-10`;

  // Bubbles population based on stability level (more danger = more bubbles!)
  const bubbleCount = Math.floor(percentage / 10) + 1;
  
  // Clear old bubbles
  const existingBubbles = fluid.querySelectorAll('.plasma-bubble');
  existingBubbles.forEach(b => b.remove());

  if (player.isAlive) {
    for (let i = 0; i < bubbleCount; i++) {
      const bubble = document.createElement('div');
      bubble.className = 'plasma-bubble';
      
      const size = Math.random() * 6 + 3;
      bubble.style.width = `${size}px`;
      bubble.style.height = `${size}px`;
      bubble.style.left = `${Math.random() * 80 + 10}%`;
      bubble.style.animationDelay = `${Math.random() * 1.5}s`;
      const bubbleSpeedFactor = Math.max(0.35, 1 - currentTensionValue * 0.6);
      bubble.style.animationDuration = `${(1.2 + Math.random() * 1) * bubbleSpeedFactor}s`;
      
      fluid.appendChild(bubble);
    }
  } else {
    // Show meltdown overlay
    const overlay = document.getElementById(`meltdown-overlay-${playerId}`);
    if (overlay) overlay.style.display = 'flex';
    card.classList.add('melted');
  }
}

// Reset Scale plotting
function resetScalePlot() {
  scalePlots.innerHTML = '';
}

// Handle control button clicks in the Sidebar
function handleArenaAction(source) {
  if (isOnlineClient() && (source !== 'self' || (gameState.phase !== 'reveal' && gameState.phase !== 'meltdown_check'))) return;   // joined players run their own result steps (see seal.js)
  if (gameOverTimer) return;   // match is ending: ignore the auto countdown, otherwise it re-presses forever and freezes the page
  if (source !== 'guest') playSelectSound();   // another player's press stays silent here
  
  if (gameState.phase === 'arena' && (btnArenaAction.textContent === "Begin Inputs" || btnArenaAction.textContent.includes('Begin'))) {
    hideMultiplierPopup();
    gameState.phase = 'input';
    gatherNextInput();
  } else if (gameState.phase === 'reveal') {
    evaluateRound();
  } else if (gameState.phase === 'meltdown_check') {
    // A joined player pressed it (source 'guest'): the step runs here, but the HOST's own picker does not open by itself.
    // The host keeps its own Begin button, and its seconds continue from the clock that was just pressed.
    const remote = source === 'guest' && isOnlineHost();
    if (remote && window.qcBeginLeft) window.qcCarryLeft = window.qcBeginLeft();
    if (remote) window.qcQuiet = performance.now() + 600;   // the host did not press anything: no 3D jolt on its screen for this round change
    holdArenaBroadcast = true;
    try { prepareNextRoundOrFinish(); } finally { holdArenaBroadcast = false; }
    // "Meltdowns and Begin": when the next round is ready (no rule notice, game not over, no multiplier popup to read), start its inputs right away
    if (gameState.phase === 'arena' && !multiplierPopupDue() && !remote && !beginInputsMode()) {   // after a real meltdown everyone gets the 5 s "Begin Inputs" button
      hideMultiplierPopup();
      gameState.phase = 'input';
      gatherNextInput();   // sends the state
    } else {
      if (gameState.phase === 'arena' && !multiplierPopupDue()) hideMultiplierPopup();
      if (isOnlineHost()) window.Network.broadcastState({ gameConfig, gameState, peerToPlayerMap });
    }
    // Show the seconds on the button right now (up to 0.25 s without them used to look like a refresh on the host's screen)
    queueMicrotask(() => { if (window.qcTickNow) window.qcTickNow(); });
  }
}

// Cycle through human inputs and AI choices
function gatherNextInput() {
  if (isOnlineHost()) {
    // Multiplayer Simultaneous Turn
    // The round button (Meltdowns and Begin) is gone while inputs are open. Only Execute Evaluation (1 s) comes back once everyone has locked.
    btnArenaAction.style.display = 'none';
    const hostPlayer = gameConfig.players.find(p => p.id === myPlayerId);
    
    if (hostPlayer && hostPlayer.isAlive && hostPlayer.lastChoice === null) {
      if (window.qcMarkBegan) window.qcMarkBegan(hostPlayer.id, true);   // the host's own 3 minutes start now
      openTurnInputFor(hostPlayer.name);
    } else {
      arenaInstructions.textContent = "Waiting for network players to lock inputs...";
      btnArenaAction.style.display = 'none';
      switchScreen('arena');
    }
    
    window.Network.broadcastState({ gameConfig, gameState, peerToPlayerMap });
    checkAllInputsReceived();
    
  } else if (isOnlineClient()) {
    return;
  } else {
    // Local Hotseat Sequential Turn
    const nextHumanIndex = gameConfig.players.findIndex((p, idx) => 
      p.isAlive && p.type === 'human' && p.lastChoice === null && idx > gameState.activeHumanIndex
    );

    if (nextHumanIndex !== -1) {
      gameState.activeHumanIndex = nextHumanIndex;
      const player = gameConfig.players[nextHumanIndex];
      openTurnInputFor(player.name);
    } else {
      checkAllInputsReceived();
    }
  }
}

function checkAllInputsReceived(timedOut) {
  if (isOnlineClient()) return; // Only host evaluates
  
  const allHumansInputted = gameConfig.players.every(p => 
    !p.isAlive || p.type !== 'human' || p.lastChoice !== null
  );
  
  if (allHumansInputted || timedOut) {
    computeAIChoices();
    gameState.phase = 'reveal';
    switchScreen('arena');
    arenaInstructions.textContent = "All Player values locked. Ready to execute dynamic calculation scale.";
    btnArenaAction.textContent = "Execute Evaluation";
    btnArenaAction.style.display = 'block';
    // Jump (instantly, no visible scrolling) to the Execute Evaluation button right as the last input
    // is locked, so it is already in view when the player gets back to the arena. No layout change.
    const jumpToExecute = () => {
      try { btnArenaAction.scrollIntoView({ behavior: 'instant', block: 'nearest' }); } catch (_) {}
    };
    jumpToExecute();
    requestAnimationFrame(jumpToExecute); // re-apply once layout has settled, still before the next paint
    
    // Update player cards status to "LOCKED"
    gameConfig.players.forEach(p => {
      if (p.isAlive) {
        const badge = document.getElementById(`node-val-${p.id}`);
        if (badge) {
          badge.textContent = 'LOCKED';
          badge.className = 'node-value-badge locked';
        }
      }
    });
    
    if (isOnlineHost()) {
       window.Network.broadcastState({ gameConfig, gameState, peerToPlayerMap });
    }
  }
}

// Handle locking human input
function handleLockInput() {
  const choice = parseInt(nodeInputSlider.value, 10);
  if (isDuelInput() && DUEL_VALUES.indexOf(choice) === -1) return;   // final duel: only 0, 1 or 100
  playSelectSound();
  unlockAudio();
  
  if (isOnlineClient()) {
    window.Network.sendInputToHost(choice);
    
    const me = gameConfig.players.find(p => p.id === myPlayerId);
    if (me) me.lastChoice = choice;
    
    lastSyncedPhase = 'input-wait';
    switchScreen('arena');
    arenaInstructions.textContent = "Input locked. Waiting for other players...";
    // Same as local play: the page is already at the bottom (one instant jump, nothing scrolls later on)
    const jumpDown = () => { try { (btnArenaAction.closest('.arena-controls-card') || btnArenaAction).scrollIntoView({ behavior: 'instant', block: 'nearest' }); } catch (_) {} };
    jumpDown();
    requestAnimationFrame(jumpDown);
    const badge = document.getElementById(`node-val-${myPlayerId}`);
    if (badge) {
      badge.textContent = 'LOCKED';
      badge.className = 'node-value-badge locked';
    }
    
  } else if (isOnlineHost()) {
    const me = gameConfig.players.find(p => p.id === myPlayerId);
    if (me) me.lastChoice = choice;
    
    switchScreen('arena');
    arenaInstructions.textContent = "Input locked. Waiting for network players...";
    const badge = document.getElementById(`node-val-${myPlayerId}`);
    if (badge) {
      badge.textContent = 'LOCKED';
      badge.className = 'node-value-badge locked';
    }
    window.Network.broadcastState({ gameConfig, gameState, peerToPlayerMap });
    checkAllInputsReceived();
  } else {
    // Local hotseat
    const player = gameConfig.players[gameState.activeHumanIndex];
    player.lastChoice = choice;
    
    switchScreen('arena');
    gatherNextInput();
  }
}

// AI Decision-Making (game theory + opponent modelling), three skill levels
const AI_LEVELS = {
  //          noise = random wobble, depth = how far ahead it reasons, memory = rounds it remembers,
  //          uniq = avoids duplicate numbers, duel = plays the 0 vs 100 trap, safe = plays safer near meltdown
  //          adaptive = how much it learns each opponent's habit of landing a fixed distance from the last target (0 to 1)
  //          sims = how many imagined rounds it plays to pick the number most likely to win (0 = off)
  //          sigmaFloor = the least uncertainty it assumes about an opponent's next number (smaller = sharper aim)
  easy:   { noise: 14, depth: 0.0, memory: 1, uniq: 0.3, duel: 0.0,  safe: 0.0, blunder: 0.18 },
  medium: { noise: 1.5, depth: 1.1, memory: 6, uniq: 1.0, duel: 0.85, safe: 1.0, blunder: 0.0, adaptive: 0.5, sims: 60,  sigmaFloor: 5 },
  hard:   { noise: 0,   depth: 1.3, memory: 8, uniq: 1.0, duel: 0.95, safe: 1.0, blunder: 0.0, adaptive: 1.0, sims: 220, sigmaFloor: 2.5 }
};
function getAiLevel() {
  if (isOnlineGame()) return 'hard'; // online rooms and matchmaking always use the strongest AI
  return AI_LEVELS[gameConfig.aiLevel] ? gameConfig.aiLevel : 'medium';
}
function aiRand(spread) { return (Math.random() * 2 - 1) * spread; }

function computeAIChoices() {
  const level = AI_LEVELS[getAiLevel()];
  const alive = gameConfig.players.filter(p => p.isAlive);
  const n = alive.length;
  const hist = gameState.history;
  const rounds = hist.length;
  const m = getMultiplier();
  const aiPlayers = alive.filter(p => p.type !== 'human');
  const taken = new Set();

  // Per-opponent prediction: recency weighted average of recent picks, rescaled by the
  // multiplier trend, plus the drift they showed towards the previous target.
  function predictOpponent(op) {
    const look = Math.min(level.memory, rounds);
    if (look === 0) return null;
    let wSum = 0, vSum = 0, drift = 0, driftN = 0;
    for (let k = 0; k < look; k++) {
      const h = hist[rounds - 1 - k];
      const v = h.choices[op.name];
      if (v === null || v === undefined) continue;
      const w = Math.pow(0.6, k);
      wSum += w; vSum += w * v;
      const prev = hist[rounds - 2 - k];
      if (prev && prev.choices[op.name] !== null && prev.choices[op.name] !== undefined) {
        drift += (v - prev.choices[op.name]) * w; driftN += w;
      }
    }
    if (wSum === 0) return null;
    let pred = vSum / wSum;
    const last = hist[rounds - 1];
    // Players chase the last target: pull the guess towards it (rescaled to this multiplier)
    const rescaled = last.target * (m / (last.multiplier || 0.8));
    pred = pred * (1 - 0.35 * level.depth) + rescaled * (0.35 * level.depth);
    // Keep extrapolating a clear trend
    if (driftN > 0 && level.depth > 0) pred += (drift / driftN) * 0.5 * level.depth;

    // Hard only: anchor model. Many players aim a fixed distance above or below the target they just saw.
    // Measure that habit for this opponent and predict their next pick from the newest target.
    if (level.adaptive > 0 && rounds >= 2 && last.target > 0.5) {
      let rs = 0, rw = 0;
      for (let k = 0; k < look; k++) {
        const h = hist[rounds - 1 - k], before = hist[rounds - 2 - k];
        if (!before || !(before.target > 0.5)) continue;
        const v = h.choices[op.name];
        if (v === null || v === undefined) continue;
        const w = Math.pow(0.75, k);
        rs += w * Math.max(0, Math.min(3, v / before.target)); rw += w;
      }
      if (rw > 0) {
        const anchor = (rs / rw) * rescaled;
        const a = 0.5 * level.adaptive;
        pred = pred * (1 - a) + Math.max(0, Math.min(100, anchor)) * a;
      }
    }
    return Math.max(0, Math.min(100, pred));
  }

  // How often an opponent opened with 0 or 1 in recent rounds (for the 0 vs 100 trap)
  function lowFreq(op) {
    const look = Math.min(6, rounds);
    let low = 0, tot = 0;
    for (let k = 0; k < look; k++) {
      const v = hist[rounds - 1 - k].choices[op.name];
      if (v === null || v === undefined) continue;
      tot++; if (v <= 1) low++;
    }
    return tot === 0 ? 0 : low / tot;
  }
  function highFreq(op) {
    const look = Math.min(6, rounds);
    let hi = 0, tot = 0;
    for (let k = 0; k < look; k++) {
      const v = hist[rounds - 1 - k].choices[op.name];
      if (v === null || v === undefined) continue;
      tot++; if (v >= 99) hi++;
    }
    return tot === 0 ? 0 : hi / tot;
  }

  const decided = {};   // bots that already chose this round: their numbers are known exactly to the next bot

  // How much an opponent's number tends to jump from round to round (their unpredictability)
  function opponentSpread(op) {
    const look = Math.min(6, rounds);
    const vals = [];
    for (let k = 0; k < look; k++) {
      const v = hist[rounds - 1 - k].choices[op.name];
      if (v !== null && v !== undefined) vals.push(v);
    }
    if (vals.length < 3) return 12;
    let sum = 0;
    for (let i = 1; i < vals.length; i++) sum += Math.pow(vals[i - 1] - vals[i], 2);
    const sd = Math.sqrt(sum / (vals.length - 1)) / 1.2;
    return Math.max(level.sigmaFloor || 3, Math.min(25, sd));
  }
  function gauss() {
    let u = 0, v = 0;
    while (u === 0) u = Math.random();
    while (v === 0) v = Math.random();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  function searchBestChoice(p, others, idealChoice, fallback) {
    const unknown = [];   // opponents whose number is still a guess
    const known = [];     // numbers already fixed this round (other bots)
    others.forEach((o) => {
      if (decided[o.id] !== undefined) { known.push(decided[o.id]); return; }
      const mu = predictOpponent(o);
      unknown.push({ mu: mu === null ? 50 * m : mu, sd: opponentSpread(o) });
    });
    const S = level.sims;
    // The same imagined opponents are used for every candidate number, so the comparison is fair
    const draws = [];
    for (let s = 0; s < S; s++) {
      draws.push(unknown.map((u) => Math.max(0, Math.min(100, Math.round(u.mu + gauss() * u.sd)))));
    }
    const dupRule = !!gameConfig.rules.rule1;
    const duel = n === 2 && gameConfig.rules.rule3;
    const lo = Math.max(0, Math.round(idealChoice) - 10), hi = Math.min(100, Math.round(idealChoice) + 10);
    let best = fallback, bestScore = -1;
    for (let c = lo; c <= hi; c++) {
      let score = 0;
      for (let s = 0; s < S; s++) {
        const all = [c].concat(known, draws[s]);
        let valid = all;
        if (dupRule) {
          const cnt = {};
          all.forEach((v) => { cnt[v] = (cnt[v] || 0) + 1; });
          valid = all.filter((v) => cnt[v] === 1);
          if (cnt[c] > 1) continue;                    // I would be disqualified
        }
        if (!valid.length) continue;
        if (duel && all.length === 2) {
          if (c === 100 && all[1] === 0) { score += 1; continue; }
          if (c === 0 && all[1] === 100) continue;
        }
        let sum = 0;
        valid.forEach((v) => { sum += v; });
        const target = (sum / valid.length) * m;
        const mine = Math.abs(c - target);
        let ties = 0, beaten = false;
        valid.forEach((v) => {
          const d = Math.abs(v - target);
          if (d < mine - 1e-9) beaten = true;
          else if (Math.abs(d - mine) < 1e-9) ties++;
        });
        if (!beaten) score += 1 / ties;
      }
      // Slight pull towards the mathematically ideal number to break near ties
      const adj = score - Math.abs(c - idealChoice) * 0.02;
      if (adj > bestScore) { bestScore = adj; best = c; }
    }
    return best;
  }

  // ---- Final duel (2 players left). Exact rules: same number = both lose the round (-1 each), 100 beats 0,
  // otherwise the number closest to average x multiplier wins. With x0.8 the lower number always wins, so the real
  // fight is a triangle: 0 beats 1..99, 1 beats 100 and 2..99, 100 beats 0. The bot scores every number 0-100
  // against a model of the opponent (their habits + a chance of the corner numbers) and plays the best one.
  function duelChoice(p, opp) {
    const w = new Array(101).fill(0);
    if (decided[opp.id] !== undefined) {
      w[decided[opp.id]] = 1;                                   // opponent bot already chose: its number is known
    } else {
      const mu0 = predictOpponent(opp);
      const mu = mu0 === null ? 20 : mu0, sd = mu0 === null ? 20 : opponentSpread(opp);
      // their own habits: exact numbers they picked lately, newest count most (this includes any 0, 1 or 100 habit)
      const look = Math.min(8, rounds), hw = {}; let hs = 0, top = 0;
      for (let k = 0; k < look; k++) {
        const v = hist[rounds - 1 - k].choices[opp.name];
        if (v === null || v === undefined) continue;
        const wt = Math.pow(0.7, k); hw[v] = (hw[v] || 0) + wt; hs += wt;
      }
      Object.keys(hw).forEach((v) => { if (hw[v] > top) top = hw[v]; });
      const conc = hs > 0 ? top / hs : 0;          // 1 = they always pick the very same number
      let g = 0; const gw = [];
      for (let b = 0; b <= 100; b++) { const z = (b - mu) / sd; gw[b] = Math.exp(-0.5 * z * z); g += gw[b]; }
      for (let b = 0; b <= 100; b++) w[b] += 0.55 * (1 - 0.8 * conc) * gw[b] / g;
      if (hs > 0) Object.keys(hw).forEach((v) => { w[+v] += (0.3 + 0.45 * conc) * hw[v] / hs; });
      // a clever opponent can always go for the corners of the 0 / 1 / 100 triangle
      const corner = 0.15 * Math.max(0.5, level.duel);
      w[0] += corner * 0.4; w[1] += corner * 0.3; w[100] += corner * 0.3;
    }
    let tot = 0; w.forEach((x) => { tot += x; });
    // a tie (same number) hurts both players: it is worse for the one closer to meltdown
    let tie = 0.3;
    if (p.stability <= -9 && opp.stability > p.stability) tie = 0.05;
    else if (opp.stability <= -9 && p.stability > opp.stability) tie = 0.8;
    const pay = (c, b) => {
      if (c === b) return tie;
      if (c === 0 && b === 100) return 0;
      if (c === 100 && b === 0) return 1;
      const t = m * (c + b) / 2, dc = Math.abs(c - t), db = Math.abs(b - t);
      if (Math.abs(dc - db) < 1e-9) return 0.5;
      return dc < db ? 1 : 0;
    };
    const ev = []; let best = -1;
    for (const c of DUEL_VALUES) {
      let e = 0;
      for (let b = 0; b <= 100; b++) if (w[b]) e += w[b] * pay(c, b);
      e /= tot; ev[c] = e; if (e > best) best = e;
    }
    // Pick randomly among the (nearly) best numbers so the bot cannot be read
    // Choose randomly, weighted by how good each number is (Hard is sharper than Medium). When several numbers score
    // about the same (for example a player who mixes 0, 1 and 100), the bot mixes too, so it cannot be read.
    // A small pull towards lower numbers breaks exact ties, because a lower number is the safer one in the duel.
    const T = level.sims >= 200 ? 0.02 : 0.045;
    let bestScore = -Infinity; const score = [];
    for (const c of DUEL_VALUES) { score[c] = ev[c] - 0.004 * c; if (score[c] > bestScore) bestScore = score[c]; }
    let wsum = 0; const cw = [];
    for (const c of DUEL_VALUES) { cw[c] = Math.exp((score[c] - bestScore) / T); wsum += cw[c]; }
    let r = Math.random() * wsum;
    for (const c of DUEL_VALUES) { r -= cw[c]; if (r <= 0) return c; }
    return 0;
  }

  // Bots choose in a random order each round, so no seat gets a permanent edge from seeing the others' numbers first
  aiPlayers.slice().sort(() => Math.random() - 0.5).forEach(p => {
    const others = alive.filter(o => o.id !== p.id);
    let choice;
    let trap = false;

    // Round 1 (no history): think two steps ahead. Naive average ~50, each step multiplies by m.
    if (rounds === 0) {
      const steps = 1 + level.depth;            // easy 1 step, hard 2 steps
      choice = 50 * Math.pow(m, steps) + aiRand(level.noise);
      // Hard only: don't always open on the same number (was a fixed ~30); pick anywhere from 15 to 23,
      // avoiding numbers other bots already took this round
      if (level === AI_LEVELS.hard) {
        const pool = [];
        for (let v = 15; v <= 23; v++) if (!taken.has(v)) pool.push(v);
        choice = pool.length ? pool[Math.floor(Math.random() * pool.length)] : 15 + Math.floor(Math.random() * 9);
      }
    } else {
      let sumOthers = 0;
      others.forEach(o => {
        const pr = predictOpponent(o);
        sumOthers += (pr === null ? 50 * m : pr);
      });
      // Choose c so that c equals the target: c = m * (sumOthers + c) / n
      choice = (m * sumOthers) / (n - m);
      // Others will also move lower next round, so a deeper thinker undercuts slightly
      choice *= (1 - 0.04 * level.depth);
      choice += aiRand(level.noise);
    }

    // Easy AI sometimes just blunders
    if (Math.random() < level.blunder) choice = Math.random() * 100;

    // Final duel with the Zero-One Override: 100 beats 0
    if (n === 2 && gameConfig.rules.rule3 && level.duel > 0 && level.sims) {
      choice = duelChoice(p, others[0]); trap = true;       // Medium / Hard: full duel reasoning (0-100 rule, same number, target)
    } else if (n === 2 && gameConfig.rules.rule3 && level.duel > 0) {
      const opp = others[0];
      const pLow = lowFreq(opp), pHigh = highFreq(opp);
      if (pHigh > 0.4) {
        choice = Math.max(choice, 2 + Math.random() * 3);   // never sit on 0 if they like 100
      } else if (rounds >= 2 && pLow >= 0.5 && Math.random() < level.duel) {
        choice = 100; trap = true;                          // they keep opening low: spring the trap
      } else if (rounds < 2 && Math.random() < level.duel * 0.12) {
        choice = 100; trap = true;
      }
    }

    // Close to meltdown: stop experimenting, stay near the mathematically safest pick
    if (!trap && p.stability <= -7 && level.safe > 0) {
      choice = choice * (1 - 0.3 * level.safe) + (m * (rounds ? (hist[rounds - 1].average || 20) : 40)) * 0.3 * level.safe;
    }

    const idealChoice = Math.max(0, Math.min(100, choice));
    choice = Math.round(idealChoice);

    // Medium / Hard: play the round many times in its head against the opponents' likely numbers and pick
    // the whole number that wins most often. This also handles duplicate disqualification and the 0 vs 100 rule.
    if (level.sims && !trap && rounds > 0) {
      choice = searchBestChoice(p, others, idealChoice, choice);
    }

    // Avoid duplicates with other AIs and with typical human "round number" habits
    if (!trap && !level.sims && level.uniq > 0 && Math.random() < level.uniq) {
      const habit = new Set([0, 1, 10, 20, 25, 30, 33, 40, 50, 60, 69, 70, 75, 80, 90, 99, 100]);
      let tries = 0;
      while ((taken.has(choice) || (habit.has(choice) && choice > 1 && choice < 99 && Math.random() < 0.7)) && tries < 8) {
        choice = Math.round(Math.max(0, Math.min(100, choice + (Math.random() < 0.5 ? -1 : 1) * (1 + Math.floor(Math.random() * 3)))));
        tries++;
      }
    }
    taken.add(choice);
    p.lastChoice = Math.max(0, Math.min(100, choice));
    if (n === 2) p.lastChoice = snapDuel(p.lastChoice);   // final duel: bots also only pick 0, 1 or 100
    decided[p.id] = p.lastChoice;
  });
}

// Main evaluation logic
function evaluateRound() {
  if (gameState.phase !== 'reveal') return;
  const activePlayers = gameConfig.players.filter(p => p.isAlive);
  const numActive = activePlayers.length;

  let choicesSummary = {};
  let disqualifiedIds = [];
  let validChoices = [];

  // 1. Check for Duplicate choices (Disqualification protocol Rule 1)
  // Triggers only when 4 or fewer active nodes remain in the arena
  // No input before the timer ran out: disqualified for this round
  const entered = activePlayers.filter(p => p.lastChoice !== null);
  activePlayers.filter(p => p.lastChoice === null).forEach(p => {
    p.isDisqualified = true;
    disqualifiedIds.push(p.id);
  });
  const rule1Active = gameConfig.rules.rule1;

  if (rule1Active) {
    const choiceCounts = {};
    entered.forEach(p => {
      const val = p.lastChoice;
      choiceCounts[val] = (choiceCounts[val] || 0) + 1;
    });

    entered.forEach(p => {
      const val = p.lastChoice;
      if (choiceCounts[val] > 1) {
        disqualifiedIds.push(p.id);
        p.isDisqualified = true;
      } else {
        p.isDisqualified = false;
        validChoices.push({ id: p.id, choice: val });
      }
    });
  } else {
    entered.forEach(p => {
      p.isDisqualified = false;
      validChoices.push({ id: p.id, choice: p.lastChoice });
    });
  }

  // Adaptive inventables only while 3+ nodes remain (duel = classic pair only)
  if (numActive > 2) {
    ({ validChoices, disqualifiedIds } = applyAdaptiveDisqualifiers(activePlayers, validChoices, disqualifiedIds));
  }

  // 2. Calculations
  let average = 0;
  let target = 0;
  let winnerId = null;
  let exactMatchHit = false;
  let echoInversion = false;
  let lowTaxHit = false;

  // Populate choices summary for log
  gameConfig.players.forEach(p => {
    choicesSummary[p.name] = p.isAlive ? p.lastChoice : null;
  });

  if (validChoices.length > 0) {
    const sum = validChoices.reduce((acc, curr) => acc + curr.choice, 0);
    average = sum / validChoices.length;
    target = average * getMultiplier();
  } else {
    // If everyone is disqualified, average and target are 0
    average = 0;
    target = 0;
  }

  // 3. Determine winner
  // Rule 3 check: 0 vs 100 Counter (triggers only when exactly 2 active nodes remain)
  const rule3Active = gameConfig.rules.rule3 && (numActive === 2);
  let rule3Triggered = false;

  if (rule3Active && validChoices.length === 2) {
    const p1 = validChoices[0];
    const p2 = validChoices[1];
    
    if ((p1.choice === 0 && p2.choice === 100) || (p1.choice === 100 && p2.choice === 0)) {
      winnerId = p1.choice === 100 ? p1.id : p2.id;
      rule3Triggered = true;
    }
  }

  let winnerIds = [];
  // Standard / Echo Inversion winner pick (Echo only with 3+ nodes)
  if (!rule3Triggered) {
    if (numActive > 2) {
      const pick = pickWinnerWithAdaptiveRules(validChoices, target, rule3Triggered);
      winnerIds = pick.winnerIds;
      winnerId = winnerIds[0] || null;
      echoInversion = pick.echoInversion;
    } else if (validChoices.length > 0) {
      const ranked = [...validChoices]
        .map(item => ({ ...item, diff: Math.abs(item.choice - target) }))
        .sort((a, b) => a.diff - b.diff);
      const minDiff = ranked[0].diff;
      const winners = ranked.filter(r => r.diff === minDiff);
      winnerIds = winners.map(r => r.id);
      winnerId = winnerIds[0] || null;
    }
  } else if (winnerId !== null) {
    winnerIds = [winnerId];
  }

  // Precision Spike — not used in final duel (only Same-Value + Override)
  const rule2Active = gameConfig.rules.rule2 && (numActive > 2);
  if (rule2Active && winnerId !== null && !echoInversion) {
    const winnerChoice = gameConfig.players.find(p => p.id === winnerId).lastChoice;
    // float precision match check
    if (Math.abs(winnerChoice - target) < 0.0001) {
      exactMatchHit = true;
    }
  }

  // 4. Update Stability Scores
  let stabilityUpdates = {};
  let someoneSizzled = false;

  gameConfig.players.forEach(p => {
    if (!p.isAlive) {
      stabilityUpdates[p.name] = 0;
      return;
    }

    let penalty = 0;

    if (p.isDisqualified) {
      // Disqualification penalty
      penalty = -1;
    } else if (winnerIds.includes(p.id)) {
      // Winner gets 0 penalty
      penalty = 0;
    } else {
      // Loser penalty
      if (exactMatchHit) {
        // Precision match doubles penalty
        penalty = -2;
      } else {
        penalty = -1;
      }
    }

    p.stability += penalty;
    // Lock minimum score to -10
    if (p.stability < -10) p.stability = -10;

    stabilityUpdates[p.name] = penalty;

    if (penalty < 0) {
      someoneSizzled = true;
    }
  });

  lowTaxHit = numActive > 2 && applyLowMajorityTax(activePlayers, stabilityUpdates);
  if (lowTaxHit) someoneSizzled = true;

  // Near-miss calculations
  gameConfig.players.forEach(p => {
    p.nearMiss = false;
  });
  if (winnerId !== null && target > 0) {
    activePlayers.forEach(p => {
      if (p.id !== winnerId && !p.isDisqualified) {
        const diff = Math.abs(p.lastChoice - target);
        if (diff <= 1.5) {
          p.nearMiss = true;
          p.nearMissDiff = diff;
          if (p.type === 'human' && !isSameNameOtherSeat(p)) {
            updateProfileStats(p.name, { nearMisses: (getProfile(p.name).nearMisses || 0) + 1 });
          }
        }
      }
    });
  }

  // Save Round History
  const roundRecord = {
    round: gameState.currentRound,
    choices: choicesSummary,
    average: average,
    target: target,
    winnerId: winnerId,
    winnerIds: winnerIds,
    disqualifiedIds: disqualifiedIds,
    stabilityUpdates: stabilityUpdates,
    exactMatchHit: exactMatchHit,
    rule3Triggered: rule3Triggered,
    echoInversion: echoInversion,
    multiplier: getMultiplier(),
    lowTaxHit: lowTaxHit
  };
  gameState.history.push(roundRecord);
  if (window.QCLog) window.QCLog.round(roundRecord, gameConfig.players, gameConfig); // anonymous stats for AI tuning (off unless telemetry.js is configured)

  // 5. Sound effects and animations
  playClankSound();
  if (someoneSizzled) {
    setTimeout(playSizzleSound, 600);
  }

  // 6. UI Updates (Visual reveal phase)
  lcdAverage.textContent = average.toFixed(2);
  lcdTarget.textContent = target.toFixed(2);

  // Reveal player choices with a staggered scramble effect for tension
  revealPlayerChoicesStaggered(winnerIds, target);
  gameConfig.players.forEach(p => {
    if (!p.isAlive) return;
    // Stability/liquid updates instantly; the number badge reveal is staggered above
    updatePlayerLiquidUI(p.id);
  });

  // Plot results on Scale UI
  plotScaleResults(validChoices, target, disqualifiedIds);

  // Update threat meter display on Arena HUD
  updateThreatMeterUI();

  // Render logs panel
  renderLogs();

  // Update tension intensity based on game state
  updateTensionIntensity();

  // Set Arena Instructions based on results
  let resultText = `Target is ${target.toFixed(2)}. `;
  if (rule3Triggered) {
    const winnerName = gameConfig.players.find(p => p.id === winnerId).name;
    resultText += `Quantum Override triggered! ${winnerName} (100) overrides (0) and wins! `;
  } else if (echoInversion && winnerId !== null) {
    const winnerName = gameConfig.players.find(p => p.id === winnerId).name;
    resultText += `Echo Inversion: second-closest wins — ${winnerName}. `;
  } else if (winnerIds.length > 0) {
    const winNames = gameConfig.players
      .filter(p => winnerIds.includes(p.id))
      .map(p => p.name)
      .join(', ');
    const uniqueWinnerChoices = winnerIds
      .map(id => gameConfig.players.find(p => p.id === id).lastChoice)
      .filter((v, i, a) => a.indexOf(v) === i)
      .join('/');
    resultText += `${winNames} win${winnerIds.length > 1 ? '' : 's'} with ${uniqueWinnerChoices}. `;
  } else {
    resultText += `No winner this round. `;
  }

  if (exactMatchHit) {
    resultText += `Precision Spike Hit! Other players suffer double stability drain. `;
    screens.arena.classList.add('glitch-effect');
    vibrate([40, 30, 40, 30, 90]);
    setTimeout(() => screens.arena.classList.remove('glitch-effect'), 400);
  }

  if (lowTaxHit) {
    resultText += `Low-Band Cascade Tax applied. `;
  }

  arenaInstructions.textContent = resultText;
  
  // Transition Phase to meltdown checks
  gameState.phase = 'meltdown_check';
  btnArenaAction.textContent = "Meltdowns and Begin"
  showRoundExplainer(roundRecord);
  btnArenaAction.style.display = 'block';
  
  if (isOnlineHost()) {
    window.Network.broadcastState({ gameConfig, gameState, peerToPlayerMap });
  }
}

// Plot numbers on the visual slider scale
function plotScaleResults(validChoices, target, disqualifiedIds) {
  resetScalePlot();

  // Plot Player Nodes
  gameConfig.players.forEach(p => {
    if (!p.isAlive) return;
    
    const plot = document.createElement('div');
    plot.className = `scale-plot-node`;
    if (p.lastChoice === null) return;
    plot.style.left = `${p.lastChoice}%`;
    
    let labelText = `${escapeHTML(p.name)}: ${p.lastChoice}`;
    if (p.isDisqualified) {
      labelText += ' (DQ)';
      plot.style.opacity = '0.4';
    }
    
    plot.innerHTML = `
      <div class="scale-plot-label">${labelText}</div>
      <div class="scale-plot-dot" style="background-color: ${p.isDisqualified ? 'var(--accent-orange)' : 'var(--accent-cyan)'}; box-shadow: 0 0 10px ${p.isDisqualified ? 'var(--accent-orange)' : 'var(--accent-cyan)'}"></div>
    `;
    scalePlots.appendChild(plot);
  });

  // Plot Target
  const targetPlot = document.createElement('div');
  targetPlot.className = 'scale-plot-node target';
  targetPlot.style.left = `${Math.max(0, Math.min(100, target))}%`;
  targetPlot.innerHTML = `
    <div class="scale-plot-label orange-glow">Target: ${target.toFixed(2)}</div>
    <div class="scale-plot-dot"></div>
  `;
  scalePlots.appendChild(targetPlot);
}

// Reveal player choice badges one at a time with a slot-machine scramble.
// Non-winners flip first, in order; the winner flips last for suspense.
function revealPlayerChoicesStaggered(winnerIds, target) {
  const winIds = Array.isArray(winnerIds) ? winnerIds : (winnerIds ? [winnerIds] : []);
  const alive = gameConfig.players.filter(p => p.isAlive);
  const nonWinners = alive.filter(p => !winIds.includes(p.id));
  const winners = alive.filter(p => winIds.includes(p.id));
  const order = [...nonWinners, ...winners];

  order.forEach((p, index) => {
    setTimeout(() => {
      scrambleRevealBadge(p, winIds, target);
      playTickSound();
    }, index * 220);
  });
}

function scrambleRevealBadge(p, winnerIds, target) {
  const badge = document.getElementById(`node-val-${p.id}`);
  if (!badge) return;
  if (p.lastChoice === null || p.lastChoice === undefined) {
    badge.textContent = 'NO INPUT';
    badge.className = 'node-value-badge disqualified';
    return;
  }

  const finalText = p.isDisqualified ? `DQ (${p.lastChoice})` : p.lastChoice.toString();
  const finalClass = p.isDisqualified
    ? 'node-value-badge disqualified'
    : (winnerIds.includes(p.id) ? 'node-value-badge winner green-glow' : 'node-value-badge revealed');

  let ticks = 0;
  const maxTicks = 6;
  const scrambleInterval = setInterval(() => {
    ticks++;
    if (ticks >= maxTicks) {
      clearInterval(scrambleInterval);
      badge.textContent = finalText;
      badge.className = finalClass;

      if (p.nearMiss && target !== undefined) {
        const diffVal = p.lastChoice - target;
        const diffText = (diffVal >= 0 ? '+' : '') + diffVal.toFixed(1);
        badge.innerHTML = `${finalText} <span class="near-miss-badge">Almost! (${diffText})</span>`;
      }
    } else {
      badge.textContent = Math.floor(Math.random() * 101).toString();
      badge.className = 'node-value-badge locked';
    }
  }, 40);
}

// Meltdown verification phase (deactivating players who hit -10)
let gameOverTimer = null;   // set while the match is about to end, so the ending (music, stats) can only happen once
function prepareNextRoundOrFinish() {
  if (gameState.phase !== 'meltdown_check' || gameOverTimer) return;
  hideRoundExplainer();   // the result popup must never stay over the next round's buttons (whoever pressed Meltdowns and Begin)
  gameState.rulePopupBegin = false; gameState.meltdownBegin = false;   // set again only if a rule popup is acknowledged before the next round
  let meltdownsHappened = false;
  let meltdownCount = 0;

  gameConfig.players.forEach(p => {
    if (p.isAlive && p.stability <= -10) {
      p.isAlive = false;
      p.stability = -10;
      meltdownsHappened = true;
      meltdownCount++;

      // Update UI card to show meltdown
      updatePlayerLiquidUI(p.id);
    }
  });

  gameState.meltdownBegin = meltdownsHappened;   // a real meltdown: the next round starts with "Begin Inputs" (5 s)

  if (meltdownsHappened) {
    playMeltdownSound();
    vibrate(meltdownCount > 1 ? [120, 60, 120, 60, 120] : [150]);

    // Shake effect on arena — heavier if multiple nodes melted at once
    const heavy = meltdownCount > 1;
    screens.arena.classList.add('shake-effect');
    if (heavy) screens.arena.classList.add('shake-heavy');
    setTimeout(() => {
      screens.arena.classList.remove('shake-effect', 'shake-heavy');
    }, heavy ? 800 : 500);

    arenaInstructions.textContent = "Critical alert: Core Stability exceeded limits! Triggered coolant overflow purge.";

  }

  // Did every player pick 5 or lower in a round? (any round of the match)
  const roundPlayers = gameConfig.players.filter(p => p.lastChoice !== null);
  const everyoneLow = roundPlayers.length > 0 && roundPlayers.every(p => p.lastChoice <= 5);
  if (!gameState.collapse && everyoneLow) {
    gameState.collapse = true;
  }

  // Shifting Multiplier switching (repeats the whole match):
  // every player picked 5 or lower  -> x1.2
  // every player picked 95 or higher -> back to x0.8
  const everyoneHigh = roundPlayers.length > 0 && roundPlayers.every(p => p.lastChoice >= 95);
  const duelNow = getAliveCount() <= 2;   // the multiplier never shifts in the final duel
  if (everyoneLow && !duelNow && gameState.multMode !== 'high') {
    gameState.multMode = 'high';
    gameState.multAnnounceRound = gameState.currentRound + 1;   // announce x1.2 once, in the next round
  } else if (everyoneHigh && !duelNow && gameState.multMode !== 'normal') {
    gameState.multMode = 'normal';
    gameConfig.rules.multiplier = false;
    gameState.multiplier = MULTIPLIER_NORMAL;
    gameState.multAnnounceRound = gameState.currentRound + 1;
  }

  if (getAliveCount() <= 1) {
    syncRulesForAliveCount(); // winner only: nothing to announce
  } else {
    const added = applyRuleSchedule(gameState.currentRound + 1);
    renderActiveRulesTags();
    if (added.length > 0 && queueRuleNotices(added, { reasons: [] })) return;
  }

  finishMeltdownAndAdvanceRound();
}

// Decides which rules should be active after a round. State based, so it also catches several players dying at once.
// Rules: 1 = Same Number penalty, 2 = Precision Spike (-2), 3 = Zero vs 100, 'multiplier' = multiplier changes every round
function applyRuleSchedule(nextRound) {
  const N = gameConfig.nodeCount;      // players at the start of the match
  const A = getAliveCount();           // players still alive
  const T = !!gameState.collapse;      // everyone picked 5 or lower in some round
  const r = gameConfig.rules;
  gameState.ruleReasons = gameState.ruleReasons || {};
  const added = [];
  const add = (id, key, reason) => {
    if (r[key]) return;
    r[key] = true;
    added.push(id);
    gameState.ruleReasons[id] = reason;
  };
  const collapseWhy = 'Every player picked 5 or lower, so the numbers collapsed.';
  const lateWhy = 'Round 8 has been reached.';
  const deathWhy = 'A player was eliminated.';

  // Collapse: Same Number. No collapse: Same Number from round 8.
  if (T) {
    add(1, 'rule1', collapseWhy);
  } else if (nextRound >= 8) {
    add(1, 'rule1', lateWhy);
  }

  // Shifting Multiplier follows the mode set by the last round's picks (can switch on and off all match).
  // Final duel (2 players left): the multiplier is locked at x0.8 for the rest of the match.
  if (A <= 2) {
    const wasShifting = !!r.multiplier || gameState.multMode === 'high';   // (no popup when it drops back to x0.8 in the duel)
    r.multiplier = false;
    gameState.multMode = 'normal';
    gameState.multiplier = MULTIPLIER_NORMAL;
    // final duel: back to x0.8 silently, no popup
    if (wasShifting && gameState.multAnnounceRound === nextRound) gameState.multAnnounceRound = 0;
  } else if (gameState.multMode === 'high') {
    add('multiplier', 'multiplier', 'Every player picked 5 or lower, so the multiplier is now ×1.2.');
  }

  // Elimination rules
  if (A < N) {
    if (A <= 2) {
      add(3, 'rule3', 'Only two players are left.');
    } else if (N >= 4) {
      if (T) {
        // Precision Spike (-2): 4-player game at 3 left, 5-player game at 4 left
        if (A <= (N === 4 ? 3 : 4)) add(2, 'rule2', deathWhy);
      } else {
        add(1, 'rule1', deathWhy);
      }
    }
  }
  if (A <= 2) r.rule2 = false; // the Precision Spike never runs in the final duel
  if (A === 2) r.rule1 = true; // final duel: same number always makes both players lose the round

  // Show the simple duel rules once, even if rule 3 was already switched on at the start
  if (A === 2 && !gameState.duelRulesShown) {
    gameState.duelRulesShown = true;
    if (!added.includes(3)) added.push(3);
  }
  return added;
}

function finishMeltdownAndAdvanceRound() {
  // Count survivors
  const survivors = gameConfig.players.filter(p => p.isAlive);
  syncRulesForAliveCount();

  if (survivors.length <= 1) {
    // Game is Over!
    btnArenaAction.style.display = 'none';
    if (gameOverTimer) return;   // the auto timer / extra taps must not schedule the ending again
    gameOverTimer = setTimeout(() => {
      gameOverTimer = null;
      declareGameOver(survivors);
    }, 1200);
  } else {
    // Proceed to next round setup
    gameState.currentRound++;

    // Reset player turn choices
    gameConfig.players.forEach(p => {
      p.lastChoice = null;
      p.isDisqualified = false;
      p.isWinner = false;
    });

    gameState.activeHumanIndex = -1;
    gameState.phase = 'arena';

    roundNumberLcd.textContent = `Round ${gameState.currentRound}`;

    // Clear plots and LCDs
    resetScalePlot();
    lcdAverage.textContent = '--.--';
    lcdTarget.textContent = '--.--';

    // Reset player value badges
    gameConfig.players.forEach(p => {
      const badge = document.getElementById(`node-val-${p.id}`);
      badge.textContent = p.isAlive ? 'WAITING' : 'OFFLINE';
      badge.className = p.isAlive ? 'node-value-badge' : 'node-value-badge disqualified';
    });

    switchScreen('arena');
    showRoundReady();
  }
}

// Declares the game over screen
function declareGameOver(survivors) {
  const winner = survivors.length === 1 ? survivors[0] : null;
  const winnerNameElement = document.getElementById('victory-winner-name');
  
  if (winner) {
    winnerNameElement.textContent = winner.name;
    winnerNameElement.className = 'victory-winner-name green-glow';
    document.getElementById('victory-icon-container').innerHTML = `
      <svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="var(--accent-green)" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" class="green-glow" style="margin: 1rem auto;"><circle cx="12" cy="12" r="10"></circle><path d="m9 12 2 2 4-4"></path></svg>
    `;
  } else {
    winnerNameElement.textContent = "NO SURVIVORS";
    winnerNameElement.className = 'victory-winner-name red-glow';
    document.getElementById('victory-icon-container').innerHTML = `
      <svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="var(--accent-red)" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" class="red-glow" style="margin: 1rem auto;"><circle cx="12" cy="12" r="10"></circle><line x1="15" y1="9" x2="9" y2="15"></line><line x1="9" y1="9" x2="15" y2="15"></line></svg>
    `;
  }

  // Stop tension music on game end
  stopGameMusic();
  syncRulesForAliveCount();

  switchScreen('victory');
  playEndJingle(winner);
  
  gameState.phase = 'game_over';
  if (isOnlineHost()) {
    window.Network.broadcastState({ gameConfig, gameState, peerToPlayerMap });
  }

  // Save profile stats and trigger the rematch panel timer
  handleGameOverStats(winner);
}

// Render dynamic round history logs in sidebar
function renderLogs() {
  if (gameState.history.length === 0) {
    historyLogs.innerHTML = `
      <div style="color: var(--text-secondary); font-size: 0.85rem; font-style: italic; text-align: center; margin-top: 2rem;">No logs generated.</div>
    `;
    return;
  }

  historyLogs.innerHTML = '';
  // Show newest logs at top
  const reversedHistory = [...gameState.history].reverse();

  reversedHistory.forEach(record => {
    const logItem = document.createElement('div');
    logItem.className = 'log-item';

    // Build choice table content
    let choicesHtml = '';
    gameConfig.players.forEach(p => {
      const pChoice = record.choices[p.name];
      if (pChoice === null) return; // Player was already dead in this round

      const isDq = record.disqualifiedIds.includes(p.id);
      const isWinner = record.winnerId === p.id;
      const penalty = record.stabilityUpdates[p.name];
      
      let valClass = '';
      let valText = pChoice.toString();
      
      if (isDq) {
        valClass = 'dq';
        valText = `DQ (${pChoice})`;
      } else if (isWinner) {
        valClass = 'win';
      }

      choicesHtml += `
        <div class="log-choice-row">
          <span class="log-choice-name">${escapeHTML(p.name)}</span>
          <span class="log-choice-val ${valClass}">${valText} [${penalty >= 0 ? `+${penalty}` : penalty}]</span>
        </div>
      `;
    });

    logItem.innerHTML = `
      <div class="log-round-hdr">
        <span>Round ${record.round}</span>
        <span style="font-size: 0.75rem;">Target: ${record.target.toFixed(1)}</span>
      </div>
      <div class="log-data-grid">
        <div>Avg: ${record.average.toFixed(1)}</div>
        <div style="text-align: right;">Mult: ${record.multiplier ? record.multiplier.toFixed(1) : '0.8'}</div>
      </div>
      <div>
        ${choicesHtml}
      </div>
    `;

    historyLogs.appendChild(logItem);
  });
}

let rematchTimerId = null;

function getProfile(name) {
  try {
    const raw = localStorage.getItem('quantum_core_profiles');
    if (raw) {
      const profiles = JSON.parse(raw);
      if (profiles[name]) return profiles[name];
    }
  } catch (e) {}
  return {
    gamesPlayed: 0,
    wins: 0,
    losses: 0,
    currentStreak: 0,
    maxStreak: 0,
    nearMisses: 0,
    selectedTheme: 'green'
  };
}

function updateProfileStats(name, stats) {
  if (!name) return;
  try {
    let profiles = {};
    const raw = localStorage.getItem('quantum_core_profiles');
    if (raw) {
      profiles = JSON.parse(raw);
    }
    
    if (!profiles[name]) {
      profiles[name] = {
        gamesPlayed: 0,
        wins: 0,
        losses: 0,
        currentStreak: 0,
        maxStreak: 0,
        nearMisses: 0,
        selectedTheme: 'green'
      };
    }
    
    Object.assign(profiles[name], stats);
    localStorage.setItem('quantum_core_profiles', JSON.stringify(profiles));
  } catch (e) {
    console.error("Failed to update profile", e);
  }
}

function getProfileTheme(name) {
  return getProfile(name).selectedTheme || 'green';
}

function getUnlockedThemes(profile) {
  const wins = profile.wins || 0;
  const maxStreak = profile.maxStreak || 0;
  const list = [{ value: 'green', name: 'Green Core' }];
  
  if (wins >= 1) list.push({ value: 'cyan', name: 'Cyan Plasma' });
  if (wins >= 3) list.push({ value: 'purple', name: 'Purple Void' });
  if (wins >= 5) list.push({ value: 'orange', name: 'Orange Fire' });
  if (wins >= 7) list.push({ value: 'red', name: 'Red Fusion' });
  if (wins >= 10 || maxStreak >= 5) list.push({ value: 'gold', name: 'Gold Overlord' });
  
  return list;
}

function updateNodeRowProfileDetails(index) {
  const nameInput = document.getElementById(`node-name-${index}`);
  const typeSelect = document.getElementById(`node-type-${index}`);
  const statsSpan = document.getElementById(`node-stats-${index}`);
  const themeSelect = document.getElementById(`node-theme-${index}`);
  
  if (!nameInput || !typeSelect || !statsSpan || !themeSelect) return;
  
  const isHuman = typeSelect.value === 'human';
  if (!isHuman) {
    statsSpan.style.display = 'none';
    themeSelect.style.display = 'none';
    return;
  }
  
  themeSelect.style.display = 'block';
  const name = nameInput.value.trim();
  if (!name) {
    statsSpan.style.display = 'none';
    themeSelect.innerHTML = `<option value="green">Green Core</option>`;
    return;
  }
  
  const prof = getProfile(name);
  statsSpan.style.display = 'inline-block';
  statsSpan.textContent = `Wins: ${prof.wins || 0} | Streak: ${prof.currentStreak || 0} | Misses: ${prof.nearMisses || 0}`;
  
  const unlocked = getUnlockedThemes(prof);
  themeSelect.innerHTML = unlocked
    .map(t => `<option value="${t.value}" ${prof.selectedTheme === t.value ? 'selected' : ''}>${t.name}</option>`)
    .join('');
}

function renderArchivesList() {
  const listContainer = document.getElementById('archives-list');
  if (!listContainer) return;
  
  listContainer.innerHTML = '';
  
  let profiles = {};
  try {
    const raw = localStorage.getItem('quantum_core_profiles');
    if (raw) {
      profiles = JSON.parse(raw);
    }
  } catch (e) {}
  
  const profileNames = Object.keys(profiles);
  if (profileNames.length === 0) {
    listContainer.innerHTML = `<div style="text-align: center; color: var(--text-secondary); font-style: italic; font-size: 0.85rem; padding: 1rem 0;">No matches yet. Play one to see your stats here.</div>`;
    return;
  }
  
  profileNames.sort((a, b) => {
    const winDiff = (profiles[b].wins || 0) - (profiles[a].wins || 0);
    if (winDiff !== 0) return winDiff;
    return (profiles[b].maxStreak || 0) - (profiles[a].maxStreak || 0);
  });
  
  profileNames.forEach(name => {
    const p = profiles[name];
    const row = document.createElement('div');
    row.className = 'archive-row';
    row.innerHTML = `
      <div class="archive-row-header">
        <span class="archive-name">${name.replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';')}</span>
        <span class="archive-theme-badge theme-${p.selectedTheme || 'green'}">${(p.selectedTheme || 'green').toUpperCase()} CORE</span>
      </div>
      <div class="archive-stats">
        <span>Wins: <strong>${p.wins || 0}</strong></span>
        <span>Played: <strong>${p.gamesPlayed || 0}</strong></span>
        <span>Streak: <strong>${p.currentStreak || 0} (Max: ${p.maxStreak || 0})</strong></span>
        <span>Near Misses: <strong>${p.nearMisses || 0}</strong></span>
      </div>
    `;
    listContainer.appendChild(row);
  });
}

function updateThreatMeterUI() {
  const container = document.getElementById('threat-meter-container');
  const valueLabel = document.getElementById('threat-meter-value');
  const bar = document.getElementById('threat-meter-bar');
  
  if (!container || !valueLabel || !bar) return;
  
  const analysis = analyzeMetaPressure();
  const percentage = Math.round(analysis.score * 100);
  
  bar.style.width = `${percentage}%`;
  
  let state = 'stable';
  let label = 'STABLE';
  
  if (percentage > 65) {
    state = 'critical';
    label = 'CRITICAL (INJECTION IMMINENT)';
  } else if (percentage >= 42) {
    state = 'collapsing';
    label = 'COLLAPSING';
  } else if (percentage > 20) {
    state = 'elevated';
    label = 'ELEVATED';
  }
  
  valueLabel.className = `threat-meter-value ${state}`;
  valueLabel.textContent = `${percentage}% (${label})`;
  
  bar.className = `threat-meter-bar ${state}`;
  
  if (state === 'critical' || state === 'collapsing') {
    container.style.borderColor = state === 'critical' ? 'var(--accent-red)' : 'var(--accent-orange)';
    container.style.boxShadow = `0 0 10px ${state === 'critical' ? 'rgba(255, 7, 58, 0.2)' : 'rgba(255, 140, 66, 0.2)'}`;
  } else {
    container.style.borderColor = 'rgba(0, 229, 255, 0.15)';
    container.style.boxShadow = 'none';
  }
}

function handleGameOverStats(winner) {
  const isClient = isOnlineClient();
  const myName = window.Network.getDisplayName();
  
  gameConfig.players.forEach(p => {
    if (p.type === 'human') {
      if (isClient && p.name !== myName) return;
      if (isSameNameOtherSeat(p)) return;   // a different player with my name: never count their result on my profile
      
      const currentProfile = getProfile(p.name);
      const statsUpdate = {};
      
      if (winner && p.id === winner.id) {
        statsUpdate.wins = (currentProfile.wins || 0) + 1;
        statsUpdate.currentStreak = (currentProfile.currentStreak || 0) + 1;
        statsUpdate.maxStreak = Math.max(currentProfile.maxStreak || 0, statsUpdate.currentStreak);
      } else {
        statsUpdate.losses = (currentProfile.losses || 0) + 1;
        statsUpdate.currentStreak = 0;
      }
      
      updateProfileStats(p.name, statsUpdate);
    }
  });
  
  renderArchivesList();
  setupVictoryRematchUI(winner);
}

function setupVictoryRematchUI(winner) {
  const panel = document.getElementById('victory-rematch-panel');
  const streakBadge = document.getElementById('victory-streak-badge');
  const timerVal = document.getElementById('rematch-timer-val');
  const btnNow = document.getElementById('btn-rematch-now');
  const btnCancel = document.getElementById('btn-rematch-cancel');
  
  if (!panel) return;
  panel.style.display = 'flex';
  
  if (rematchTimerId) {
    clearInterval(rematchTimerId);
    rematchTimerId = null;
  }
  
  if (winner) {
    const prof = getProfile(winner.name);
    const streak = prof ? prof.currentStreak : 1;
    streakBadge.style.display = 'block';
    streakBadge.textContent = `🔥 ${winner.name}: ${streak} WIN STREAK`;
  } else {
    streakBadge.style.display = 'none';
  }
  
  let timeLeft = 10;
  timerVal.textContent = timeLeft;
  
  const timerTextEl = document.querySelector('.rematch-timer-text');
  if (timerTextEl) {
    if (isOnlineClient()) {
      // Only the host starts or ends a rematch
      btnNow.style.display = 'none';
      btnCancel.style.display = 'none';
      timerTextEl.innerHTML = `Rematch starting in <span id="rematch-timer-val" class="rematch-timer-val">${timeLeft}</span>s (host controls it)`;
    } else {
      btnNow.style.display = 'block';
      btnCancel.style.display = 'block';
      timerTextEl.innerHTML = `Auto-Rematch starting in <span id="rematch-timer-val" class="rematch-timer-val">${timeLeft}</span>s...`;
    }
  }
  
  const tickTimer = () => {
    timeLeft--;
    const tVal = document.getElementById('rematch-timer-val');
    if (tVal) tVal.textContent = timeLeft;
    
    if (timeLeft <= 0) {
      clearInterval(rematchTimerId);
      rematchTimerId = null;
      if (!isOnlineClient()) {
        triggerRematch();
      }
    }
  };
  
  rematchTimerId = setInterval(tickTimer, 1000);
}

function triggerRematch() {
  if (rematchTimerId) {
    clearInterval(rematchTimerId);
    rematchTimerId = null;
  }
  
  playSelectSound();
  
  gameConfig.players.forEach(p => {
    p.stability = 0;
    p.isAlive = true;
    p.lastChoice = null;
    p.isDisqualified = false;
    p.isWinner = false;
  });
  
  gameState.currentRound = 1;
  gameState.history = [];
  gameState.activeHumanIndex = -1;
  gameState.collapse = false;
  gameState.ruleReasons = {};
  gameState.multiplier = 0.8;
  gameState.multMode = 'normal';
  gameState.multAnnounceRound = 0;
  multiplierPopupShownKey = null;
  gameState.ruleNoticeQueue = [];
  finalRoundStingerPlayed = false;
  
  gameConfig.rules = {
    multiplier: false,
    rule1: gameConfig.rulesAtStart.rule1,
    rule2: gameConfig.rulesAtStart.rule2,
    rule3: gameConfig.rulesAtStart.rule3
  };
  gameConfig.dynamicRules = {};
  gameState.directorLastInjectRound = 0;
  gameState.lastDirectorReason = '';
  
  renderActiveRulesTags();
  renderArenaNodeCards();
  resetScalePlot();
  renderLogs();
  updateThreatMeterUI();
  
  roundNumberLcd.textContent = `Round ${gameState.currentRound}`;
  
  lcdAverage.textContent = '--.--';
  lcdTarget.textContent = '--.--';
  
  gameState.phase = 'arena'; // wait for Begin Inputs
  lastSyncedPhase = null;
  switchScreen('arena');
  btnAbortGame.style.display = 'block';
  btnArenaAction.style.display = 'none';
  
  if (isOnlineHost()) {
    window.Network.broadcastState({ gameConfig, gameState, peerToPlayerMap });
  }
  
  startGameMusic();
  markExplainerMatch();

  gameState.rulePopupBegin = false; gameState.meltdownBegin = false;
  showRoundReady();
}

// ---- Round explainer popup: first match only, round 1 only ----
function markExplainerMatch() {
  let n = 0;
  try {
    n = parseInt(localStorage.getItem('quantum_core_matches_started') || '0', 10) || 0;
    localStorage.setItem('quantum_core_matches_started', String(n + 1));
  } catch (e) {}
  explainerMatch = (n === 0);
}

function hideRoundExplainer() {
  const m = document.getElementById('round-explainer-modal');
  if (m) m.style.display = 'none';
}

function joinNames(list) {
  if (list.length <= 1) return list.join('');
  return list.slice(0, -1).join(', ') + ' and ' + list[list.length - 1];
}

// Result card: shown once ever on this device, in round 1 of the first match. Never again after that.
function showRoundExplainer(rec) {
  if (!rec) return;
  const fullGuide = explainerMatch && rec.round === 1;
  if (!fullGuide) return;
  const modal = document.getElementById('round-explainer-modal');
  if (!modal) return;
  setTimeout(() => {
    if (gameState.phase !== 'meltdown_check') return; // moved on already
    document.getElementById('explainer-title').textContent = `ROUND ${rec.round} RESULT`;
    document.getElementById('ex-average').textContent = rec.average.toFixed(2);
    document.getElementById('ex-target').textContent = rec.target.toFixed(2);
    const mult = rec.multiplier || 0.8;
    document.getElementById('ex-mult').textContent = mult.toFixed(1);
    document.getElementById('ex-pct').textContent = Math.round(mult * 100) + '%';
    const cornerNote = document.getElementById('ex-corner-note');
    if (cornerNote) cornerNote.style.display = (rec.round === 1) ? '' : 'none';
    const firstGameNote = document.getElementById('ex-first-game-note');
    if (firstGameNote) firstGameNote.style.display = 'none';

    const line = document.getElementById('ex-winner-line');
    line.textContent = '';
    line.style.display = fullGuide ? '' : 'none';   // who won is only explained in the very first match
    const add = (text, strong) => {
      if (strong) {
        const b = document.createElement('strong');
        b.textContent = text;
        line.appendChild(b);
      } else {
        line.appendChild(document.createTextNode(text));
      }
    };
    const winners = gameConfig.players.filter(p => (rec.winnerIds || []).includes(p.id));
    const names = joinNames(winners.map(p => p.name));
    const picks = winners.map(p => p.lastChoice).filter((v, i, a) => v !== null && a.indexOf(v) === i);

    if (winners.length && rec.rule3Triggered) {
      add('Zero vs 100 rule: ');
      add(names, true);
      add(' picked 100 against 0, so they win the round.');
    } else if (winners.length && rec.echoInversion) {
      add('Echo Inversion rule: the second-closest player wins, which is ');
      add(names, true);
      add('.');
    } else if (winners.length) {
      add(winners.length > 1 ? 'The closest to the target are ' : 'The closest to the target is ');
      add(names, true);
      if (picks.length === 1) add(` (picked ${picks[0]})`);
      add('.');
    } else {
      add('Nobody wins this round, because every player was disqualified.');
    }
    modal.style.display = 'flex';
  }, 2200);
}

function setupExplainer() {
  bindClick(document.getElementById('btn-close-explainer'), () => {
    playSelectSound();
    hideRoundExplainer();
  });
}

// Welcome screen: ask for the player's name, then show the how-to-play popup
function setupNameGate() {
  // Guest login: players start at once with an automatic name, and choose a username when they first open multiplayer.
  // CrazyGames players who are logged in skip it and use their account name.
  const GUEST_KEY = 'quantum_core_guest';
  const gate = document.getElementById('name-gate');
  const input = document.getElementById('player-name-input');
  const error = document.getElementById('name-gate-error');
  const button = document.getElementById('btn-name-continue');
  if (gate) gate.style.display = 'none';

  const readGuest = () => {
    try {
      const g = JSON.parse(localStorage.getItem(GUEST_KEY));
      return g && typeof g.username === 'string' ? g : null;
    } catch (e) { return null; }
  };
  const saveGuest = (username) => {
    const now = new Date().toISOString();
    const old = readGuest();
    try {
      localStorage.setItem(GUEST_KEY, JSON.stringify({ username, createdAt: (old && old.createdAt) || now, lastLoginAt: now }));
    } catch (e) {}
  };

  const cancel = document.getElementById('btn-name-cancel');
  let pending = null;   // the multiplayer button the player pressed before choosing a username

  const closeLogin = (carryOn) => {
    if (gate) gate.style.display = 'none';
    const next = pending;
    pending = null;
    if (carryOn && next) next.click();
  };

  // Only real taps are stopped: invite links press these buttons from code and go straight into the room
  document.addEventListener('click', (e) => {
    const btn = e.target.closest && e.target.closest('#btn-mode-friends, #btn-mode-online');
    if (!btn || !e.isTrusted || !gate || window.qcNameLocked || readGuest()) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    pending = btn;
    error.textContent = '';
    gate.style.display = 'flex';
    input.focus();
  }, true);

  const apply = (n, remember) => {
    playerName = n;
    try {
      if (remember) { localStorage.setItem('quantum_core_player_name', n); saveGuest(n); }
      localStorage.setItem('quantum_core_active_profile', n);
    } catch (e) {}
    ['host-player-name', 'join-player-name'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.value = n;
    });
    if (window.Network) window.Network.setDisplayName(n);
    refreshSeatNames();
    const row0 = document.getElementById('node-name-0');
    const type0 = document.getElementById('node-type-0');
    if (row0 && type0 && type0.value === 'human') { row0.value = n; updateNodeRowProfileDetails(0); }
    const field = document.getElementById('set-name');
    if (field) field.value = n;
  };

  // Used by the Settings screen. Returns '' when the name was accepted, otherwise the message to show.
  window.qcSetName = (raw) => {
    if (window.qcNameLocked) return 'Your name comes from your CrazyGames account.';
    const n = String(raw || '').replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 20);
    if (!n) return 'Please enter a name.';
    if (/^AI\s*\d+$/i.test(n)) return 'That name is reserved for computer players.';
    if (QCNames.isBlocked(n)) return 'Please choose a different name.';
    // A rename changes only the username: move this player's record to it (no copy left under the old name)
    const previous = getPlayerName();
    try {
      const profiles = JSON.parse(localStorage.getItem('quantum_core_profiles') || '{}');
      if (n !== previous && profiles[previous]) {
        profiles[n] = profiles[previous];
        delete profiles[previous];
        localStorage.setItem('quantum_core_profiles', JSON.stringify(profiles));
      }
    } catch (e) {}
    apply(n, true);
    return '';
  };

  setTimeout(() => {   // after the menu has been built
    let saved = '';
    try { saved = localStorage.getItem('quantum_core_player_name') || ''; } catch (e) {}
    if (saved && (QCNames.isBlocked(saved) || /^AI\s*\d+$/i.test(saved))) saved = '';
    const guest = readGuest();
    let n = (guest && QCNames.clean(guest.username, '')) || saved;
    if (!n) n = 'Player ' + (1000 + Math.floor(Math.random() * 9000));   // placeholder until login
    apply(n, false);

    const submit = () => {
      if (window.qcNameLocked) return;
      const wanted = input.value.replace(/\s+/g, ' ').trim();
      if (wanted.length < 3) { error.textContent = 'Use at least 3 characters.'; input.focus(); return; }
      const problem = window.qcSetName(wanted);
      if (problem) { error.textContent = problem; input.focus(); return; }
      closeLogin(true);
    };
    bindClick(cancel, () => closeLogin(false));
    bindClick(button, submit);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
    input.addEventListener('input', () => { error.textContent = ''; });

    if (guest) saveGuest(getPlayerName());

    let seenRules = false;
    try { seenRules = localStorage.getItem('quantum_core_rules_seen') === '1'; } catch (e) {}
    if (!seenRules && protocolsModal) {
      protocolsModal.style.display = 'flex';
      try { localStorage.setItem('quantum_core_rules_seen', '1'); } catch (e) {}
    }

    // CrazyGames: use the account name when the SDK is on the page and the player is logged in
    const cg = window.CrazyGames && window.CrazyGames.SDK;
    if (cg && typeof cg.init === 'function') {
      // Start the SDK first: reading cg.user before that throws. crazygames.js reuses the same start.
      window.qcSdkInit = window.qcSdkInit || Promise.resolve().then(() => cg.init());
      window.qcSdkInit
        .then(() => (cg.environment === 'disabled' ? null : cg.user.getUser()))
        .then((u) => {
          const cgName = u && u.username ? QCNames.clean(u.username, '') : '';
          if (cgName) {
            window.qcNameLocked = true;
            apply(cgName, false);
            if (gate && gate.style.display !== 'none') closeLogin(true);   // answered while the username screen was open
          }
        })
        .catch(() => {});
    }
  }, 0);
}

// Launch application on DOM Load
document.addEventListener('DOMContentLoaded', initApp);

// Keep the Average / Target readout above the input button identical to the one in the top right corner
(function () {
  const pairs = [['lcd-average', 'lcd-mirror-average'], ['lcd-target', 'lcd-mirror-target'], ['lcd-target-label', 'lcd-mirror-label']];
  pairs.forEach(([fromId, toId]) => {
    const from = document.getElementById(fromId), to = document.getElementById(toId);
    if (!from || !to) return;
    const copy = () => { to.textContent = from.textContent; };
    copy();
    new MutationObserver(copy).observe(from, { childList: true, characterData: true, subtree: true });
  });
})();
