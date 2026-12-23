// crazygames.js - CrazyGames SDK integration (invite links, room sharing, instant multiplayer, loading/gameplay events)
// NOTE: CrazyGames does not host game servers. It only provides invite links / room info / the join UI.
// The actual room connection still runs through network.js (Supabase Realtime, with PeerJS as the backup).
(function () {
  'use strict';

  let sdk = null;
  let currentRoom = null;

  const safe = (fn) => { try { return fn(); } catch (e) { console.warn('CrazyGames SDK:', e); } };
  const gm = () => (sdk && sdk.game) || null;
  const $ = (id) => document.getElementById(id);

  function click(id) { const el = $(id); if (el) el.click(); }

  // ---- Loading / gameplay tracking ----
  function loadingStart() { const g = gm(); if (g && g.loadingStart) safe(() => g.loadingStart()); }
  function loadingStop() { const g = gm(); if (g && g.loadingStop) safe(() => g.loadingStop()); }
  let playing = false;
  function gameplay(on) {
    const g = gm();
    if (!g || playing === on) return;
    playing = on;
    safe(() => (on ? g.gameplayStart() : g.gameplayStop()));
  }

  // ---- Room sharing (called from network.js) ----
  function roomOpened(code, asHost) {
    const g = gm();
    currentRoom = code;
    sentJoinable = null;
    if (!g) return;
    showInviteLinkButton(asHost);
    // Room Data is the current way to share the room; the old invite button is deprecated (kept only as a fallback)
    if (g.updateRoom) safe(() => g.updateRoom({ roomId: code, isJoinable: true, inviteParams: { roomId: code } }));
    else if (asHost && g.showInviteButton) safe(() => g.showInviteButton({ roomId: code }));
  }
  function roomClosed() {
    const g = gm();
    if (!currentRoom) return;
    currentRoom = null;
    sentJoinable = null;
    if (!g) return;
    if (g.leftRoom) safe(() => g.leftRoom());
    else if (g.hideInviteButton) safe(() => g.hideInviteButton());
  }
  // In-game "Copy Invite Link" button for the host lobby
  function showInviteLinkButton(asHost) {
    const g = gm();
    const after = $('btn-copy-room-code');
    if (!asHost || !g || !g.inviteLink || !after) return;
    let btn = $('btn-copy-invite-link');
    if (!btn) {
      btn = document.createElement('button');
      btn.type = 'button';
      btn.id = 'btn-copy-invite-link';
      btn.className = after.className;
      btn.textContent = 'Copy Invite Link';
      after.insertAdjacentElement('afterend', btn);
      btn.addEventListener('click', async () => {
        if (!currentRoom) return;
        let link = null;
        try { link = await gm().inviteLink({ roomId: currentRoom }); } catch (e) { console.warn('CrazyGames SDK:', e); }
        if (!link) return;
        try {
          await navigator.clipboard.writeText(link);
          btn.textContent = 'Copied!';
          setTimeout(() => { btn.textContent = 'Copy Invite Link'; }, 1200);
        } catch (_) {
          if (typeof showDialog === 'function') showDialog({ message: 'Copy this invite link:', code: link });
        }
      });
    }
  }

  // Players arriving to play with friends skip the How to Play popup and leave any running match first
  function prepareForRoom() {
    const popup = $('protocols-modal');
    if (popup) popup.style.display = 'none';
    if (typeof gameState !== 'undefined' && gameState.phase !== 'setup' && typeof doAbortGame === 'function') doAbortGame();
  }

  // CrazyGames "mute audio" setting
  function applySettings(settings) {
    if (window.quantumAudio) window.quantumAudio.setPlatformMute(!!(settings && settings.muteAudio));
  }

  // Host reports whether more players can still join: only in the lobby (before the game starts), and the room holds the host + 4 players
  let lobbyCount = 1;
  let inLobby = true;
  let sentJoinable = null;   // only tell CrazyGames when the value changes (repeated calls get rate limited)
  function refreshJoinable() {
    const g = gm();
    if (!g || !currentRoom || !g.updateRoom) return;
    const host = window.Network && window.Network.getMode() === 'host';
    const joinable = inLobby && (!host || lobbyCount < 5);   // guests: not joinable once the match has started
    if (joinable === sentJoinable) return;
    sentJoinable = joinable;
    safe(() => g.updateRoom({ isJoinable: joinable }));
  }
  function lobbyChanged(count) { lobbyCount = count; refreshJoinable(); }

  // ---- Joining from a CrazyGames invite / join button ----
  function joinRoomFromInvite(rawCode) {
    const code = String(rawCode || '').trim().toUpperCase().slice(0, 4);
    if (code.length < 4) return;
    prepareForRoom();
    click('btn-mode-friends');
    click('btn-mode-join');
    const codeInput = $('join-room-code');
    if (codeInput) codeInput.value = code;
    const nameInput = $('join-player-name');
    if (nameInput && !nameInput.value.trim()) nameInput.value = 'Player';
    click('btn-join-room');
  }

  function startInstantRoom() {
    prepareForRoom();
    click('btn-mode-friends');
    click('btn-mode-host');
  }

  function readInviteCode() {
    const g = gm();
    if (!g || !g.getInviteParam) return null;
    return safe(() => g.getInviteParam('roomId'));
  }

  function isInstant() {
    const g = gm();
    if (!g) return false;
    const v = g.isInstantMultiplayer;
    return !!(typeof v === 'function' ? safe(() => v.call(g)) : v);
  }

  function afterGameReady() {
    // runs after the game's own init (script.js) has attached its button handlers
    const code = readInviteCode();
    if (code) { joinRoomFromInvite(code); return; }
    if (isInstant()) startInstantRoom();
  }

  // Logged-in CrazyGames players show up in rooms under their CrazyGames username (guests keep the normal default)
  async function useCrazyGamesName() {
    const u = sdk && sdk.user;
    if (!u || typeof u.getUser !== 'function') return;
    let user = null;
    try { user = await Promise.resolve(u.getUser()); } catch (_) { return; }
    const name = user && user.username ? String(user.username).trim() : '';
    if (!name) return;
    ['host-player-name', 'join-player-name'].forEach((id) => {
      const el = $(id);
      if (el && (!el.value || el.value === el.defaultValue)) el.value = el.maxLength > 0 ? name.slice(0, el.maxLength) : name;
    });
  }

  async function init() {
    loadingStart();
    if (window.CrazyGames && window.CrazyGames.SDK) {
      try {
        window.qcSdkInit = window.qcSdkInit || window.CrazyGames.SDK.init();
        await window.qcSdkInit;
        sdk = window.CrazyGames.SDK;
        if (sdk.environment === 'disabled') sdk = null; // not running on CrazyGames: every call becomes a no-op
      } catch (e) {
        console.warn('CrazyGames SDK failed to start:', e);
        sdk = null;
      }
    }

    const game = gm();
    if (game) {
      safe(() => applySettings(game.settings));
      if (game.addSettingsChangeListener) safe(() => game.addSettingsChangeListener(applySettings));
    }

    await useCrazyGamesName();

    // Track menu vs gameplay by wrapping the game's screen switcher
    if (typeof window.switchScreen === 'function') {
      const orig = window.switchScreen;
      window.switchScreen = function (key) {
        const r = orig.apply(this, arguments);
        gameplay(key !== 'setup');
        inLobby = (key === 'setup');
        refreshJoinable();
        return r;
      };
    }

    const go = () => {
      loadingStop();
      setTimeout(afterGameReady, 300);
      const g = gm();
      // Player accepts an invite / clicks "Join" in the CrazyGames UI while the game is already open
      if (g && g.addJoinRoomListener) {
        safe(() => g.addJoinRoomListener((params) => {
          const id = params && (params.roomId || params.roomName);
          if (id) joinRoomFromInvite(id);
        }));
      }
    };
    if (document.readyState === 'complete') go();
    else window.addEventListener('load', go);
  }

  window.CG = { roomOpened, roomClosed, lobbyChanged, gameplay };
  init();
})();
