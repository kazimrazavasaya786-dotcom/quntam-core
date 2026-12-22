// online.js - "Play with Friends" menu and "Play Online" matchmaking for Quantum Core.
// There is no game server. The first player to claim the well-known PeerJS id QCORE-QUEUE acts as
// the queue host; everyone else connects to it. When enough players are found, the queue host
// creates a normal game room (network.js) and sends the room code to the others, who join it.
// Entry fees and prizes are handled in coins.js (it watches gameConfig.ranked).
(function () {
  'use strict';

  const FEE = 25;
  const PRIZE = { 3: 50, 4: 75, 5: 100 };   // winner's payout; net +25 / +50 / +75, losers -25
  const MIN_P = 3, MAX_P = 5;
  const SEARCH_MS = 60000;      // give up after 1 minute without enough players
  const COUNTDOWN = 10;         // seconds to wait for more players once 3 or 4 are in
  const ROOM_WAIT_MS = 15000;   // how long the host waits for everyone to reach the room
  const JOIN_WAIT_MS = 25000;   // how long a player waits for the match to start
  const QUEUE_ID = 'QCORE-QUEUE';

  const $ = (id) => document.getElementById(id);
  const peerOpts = () => (typeof PEER_OPTIONS !== 'undefined' ? PEER_OPTIONS : {});
  const myName = () => (typeof getPlayerName === 'function' ? getPlayerName() : 'Player');
  const myTheme = () => (typeof getProfileTheme === 'function' ? getProfileTheme(myName()) : 'green');
  const balance = () => (window.Coins ? window.Coins.balance(myName()) : 0);

  const mm = {
    state: 'idle',        // idle | searching | forming | joining | done
    peer: null, isQH: false, conns: [], roster: [], hostConn: null,
    startAt: 0, countdown: null, expected: 0, roomReady: false, name: '', gen: 0,
    tickId: 0, retryId: 0, cdId: 0, roomId: 0, joinId: 0
  };

  /* ---------------- UI helpers ---------------- */
  function show(id, on, display) { const e = $(id); if (e) e.style.display = on ? (display || 'block') : 'none'; }
  function setStatus(t) { const e = $('queue-status'); if (e) e.textContent = t; }

  function showIdle(msg, isError) {
    show('queue-live', false);
    show('btn-find-match', true, 'inline-flex');
    show('queue-info', true);
    const bal = balance();
    const r = $('queue-result');
    if (msg) { r.textContent = msg; r.className = 'queue-result' + (isError ? ' bad' : ''); }
    else if (bal < FEE) {
      r.textContent = 'You need at least ' + FEE + ' coins to play online. You have ' + bal + '. Earn coins in local or friends matches first.';
      r.className = 'queue-result bad';
    } else { r.textContent = ''; r.className = 'queue-result'; }
    const b = $('queue-balance'); if (b) b.textContent = bal;
  }

  function renderQueue(names, count, countdown) {
    const list = $('queue-names');
    if (list) {
      list.innerHTML = '';
      names.forEach((n) => {
        const chip = document.createElement('span');
        chip.className = 'queue-chip';
        chip.textContent = n;
        list.appendChild(chip);
      });
    }
    const c = $('queue-count'); if (c) c.textContent = count;
    if (mm.state === 'searching') {
      if (countdown != null) setStatus('Match found. Starting in ' + countdown + 's, more players can still join.');
      else setStatus('Searching for players. You need at least ' + MIN_P + ' to start.');
    }
  }

  /* ---------------- Searching ---------------- */
  function startSearch() {
    const name = myName();
    if (balance() < FEE) { showIdle(null); return; }
    mm.name = name; mm.state = 'searching'; mm.startAt = Date.now();
    mm.conns = []; mm.roster = []; mm.countdown = null; mm.roomReady = false;
    show('btn-find-match', false);
    show('queue-info', false);
    show('queue-live', true);
    $('queue-result').textContent = '';
    renderQueue([name], 1, null);
    clearInterval(mm.tickId);
    mm.tickId = setInterval(onTick, 500);
    onTick();
    attempt();
  }

  function onTick() {
    if (mm.state !== 'searching') return;
    const left = Math.max(0, SEARCH_MS - (Date.now() - mm.startAt));
    const t = $('queue-timer'); if (t) t.textContent = Math.ceil(left / 1000) + 's left to find a match';
    const f = $('queue-bar-fill'); if (f) f.style.width = ((1 - left / SEARCH_MS) * 100) + '%';
    if (left <= 0 && mm.countdown == null) {
      leaveQueue();
      showIdle('Not enough players found. Nobody was charged. Try again in a moment.', true);
    }
  }

  function cleanupPeer() {
    if (mm.hostConn) { try { mm.hostConn.close(); } catch (e) {} mm.hostConn = null; }
    if (mm.peer) { try { mm.peer.destroy(); } catch (e) {} mm.peer = null; }
    mm.isQH = false;
  }

  function leaveQueue() {
    mm.gen++;
    clearInterval(mm.tickId); clearTimeout(mm.retryId); clearInterval(mm.cdId);
    clearTimeout(mm.roomId); clearTimeout(mm.joinId);
    cleanupPeer();
    mm.conns = []; mm.roster = []; mm.countdown = null; mm.roomReady = false;
    if ((mm.state === 'forming' || mm.state === 'joining') && window.Network && window.Network.getMode() !== 'local') {
      window.Network.goLocal();
    }
    mm.state = 'idle';
  }

  function retry(delay) {
    if (mm.state !== 'searching') return;
    clearTimeout(mm.retryId);
    mm.retryId = setTimeout(attempt, delay);
  }

  // Try to become the queue host; if the id is taken, join the existing queue instead.
  function attempt() {
    if (mm.state !== 'searching') return;
    cleanupPeer();
    const gen = ++mm.gen;
    mm.countdown = null; clearInterval(mm.cdId);
    let p;
    try { p = new Peer(QUEUE_ID, peerOpts()); } catch (e) { retry(2000); return; }
    mm.peer = p;
    p.on('open', () => {
      if (gen !== mm.gen || mm.state !== 'searching' || mm.peer !== p) return;
      mm.isQH = true; mm.conns = [];
      p.on('connection', qhOnConn);
      qhChanged();
    });
    p.on('error', (err) => {
      if (gen !== mm.gen || mm.peer !== p) return;
      if (err.type === 'unavailable-id') becomeClient();
      else if (mm.state === 'searching') retry(2000);
    });
  }

  /* ---------------- Queue member (client) ---------------- */
  function becomeClient() {
    if (mm.state !== 'searching') return;
    cleanupPeer();
    const gen = ++mm.gen;
    const p = new Peer(peerOpts());
    mm.peer = p;
    p.on('open', () => {
      if (gen !== mm.gen || mm.state !== 'searching' || mm.peer !== p) return;
      const c = p.connect(QUEUE_ID, { reliable: true });
      mm.hostConn = c;
      c.on('open', () => c.send({ type: 'JOIN_Q', name: mm.name, theme: myTheme() }));
      c.on('data', (d) => { if (gen === mm.gen) clientOnData(d); });
      c.on('close', () => { if (gen === mm.gen && mm.state === 'searching') retry(500 + Math.random() * 1000); });
      c.on('error', () => {});
    });
    p.on('error', (err) => {
      if (gen !== mm.gen || mm.peer !== p || mm.state !== 'searching') return;
      retry(err.type === 'peer-unavailable' ? 700 + Math.random() * 900 : 2000);
    });
  }

  function clientOnData(d) {
    if (!d || typeof d !== 'object') return;
    if (d.type === 'Q_UPDATE') {
      mm.countdown = d.countdown;
      renderQueue(d.names || [], d.count || 1, d.countdown);
    } else if (d.type === 'Q_CLOSED') {
      retry(1500);
    } else if (d.type === 'MATCH_FOUND') {
      onMatchFound(d.roomCode);
    }
  }

  function onMatchFound(code) {
    if (mm.state !== 'searching') return;
    mm.state = 'joining';
    clearInterval(mm.tickId); clearTimeout(mm.retryId);
    setStatus('Match found. Joining the room...');
    cleanupPeer();
    window.Network.joinRoom(code, mm.name);
    mm.joinId = setTimeout(() => {
      if (mm.state === 'joining') failJoin('The match did not start. Nobody was charged.');
    }, JOIN_WAIT_MS);
  }

  function failJoin(msg) {
    leaveQueue();
    if (window.Network && window.Network.getMode() !== 'local') window.Network.goLocal();
    showIdle(msg, true);
  }

  /* ---------------- Queue host ---------------- */
  function qhOnConn(conn) {
    conn.on('data', (d) => {
      if (!d || d.type !== 'JOIN_Q') return;
      if (mm.state !== 'searching' || mm.conns.length >= MAX_P - 1) {
        try { conn.send({ type: 'Q_CLOSED' }); } catch (e) {}
        setTimeout(() => { try { conn.close(); } catch (e) {} }, 300);
        return;
      }
      const name = (String(d.name || '').trim() || 'Player').slice(0, 20);
      mm.conns.push({ conn, name, theme: d.theme || 'green' });
      qhChanged();
    });
    conn.on('close', () => {
      const before = mm.conns.length;
      mm.conns = mm.conns.filter((c) => c.conn !== conn);
      if (mm.state === 'searching' && mm.conns.length !== before) qhChanged();
    });
    conn.on('error', () => {});
  }

  function qhNames() { return [mm.name].concat(mm.conns.map((c) => c.name)); }

  function qhBroadcast() {
    const names = qhNames();
    const msg = { type: 'Q_UPDATE', names, count: names.length, countdown: mm.countdown };
    mm.conns.forEach((c) => { if (c.conn.open) { try { c.conn.send(msg); } catch (e) {} } });
    renderQueue(names, names.length, mm.countdown);
  }

  function qhChanged() {
    if (mm.state !== 'searching') return;
    mm.conns = mm.conns.filter((c) => c.conn.open !== false);
    const n = 1 + mm.conns.length;
    if (n >= MAX_P) { qhBroadcast(); qhForm(); return; }
    if (n >= MIN_P) {
      if (mm.countdown == null) {
        mm.countdown = COUNTDOWN;
        clearInterval(mm.cdId);
        mm.cdId = setInterval(() => {
          mm.countdown -= 1;
          if (mm.countdown <= 0) { clearInterval(mm.cdId); qhForm(); return; }
          qhBroadcast();
        }, 1000);
      }
    } else {
      clearInterval(mm.cdId); mm.countdown = null;
    }
    qhBroadcast();
  }

  function qhForm() {
    if (mm.state !== 'searching') return;
    clearInterval(mm.cdId); mm.countdown = null;
    mm.roster = mm.conns.filter((c) => c.conn.open !== false);
    if (mm.roster.length + 1 < MIN_P) { qhChanged(); return; } // someone left: keep searching
    mm.state = 'forming';
    mm.expected = mm.roster.length + 1;
    mm.roomReady = false;
    clearInterval(mm.tickId);
    setStatus('Match found. Creating the room...');
    mm.roomId = setTimeout(roomTimeout, ROOM_WAIT_MS + 8000);
    window.Network.startHosting(mm.name); // onRoomCreated (below) continues the flow
  }

  function onRoomCreated(code) {
    if (mm.state !== 'forming' || mm.roomReady) return;
    mm.roomReady = true;
    mm.roster.forEach((c) => {
      try { c.conn.send({ type: 'MATCH_FOUND', roomCode: code, size: mm.expected }); } catch (e) {}
    });
    setStatus('Match found. Waiting for everyone to connect...');
    // free the queue id so the next group can form
    setTimeout(() => { if (mm.peer) { try { mm.peer.destroy(); } catch (e) {} mm.peer = null; } mm.isQH = false; }, 1500);
    clearTimeout(mm.roomId);
    mm.roomId = setTimeout(roomTimeout, ROOM_WAIT_MS);
  }

  function roomTimeout() {
    if (mm.state !== 'forming') return;
    const lobby = window.Network.getLobby();
    if (lobby.length >= MIN_P) startMatch();
    else { leaveQueue(); showIdle('Not enough players connected. Nobody was charged.', true); }
  }

  function startMatch() {
    if (mm.state !== 'forming') return;
    clearTimeout(mm.roomId);
    const lobby = window.Network.getLobby();
    const n = Math.max(MIN_P, Math.min(MAX_P, lobby.length));
    mm.state = 'done';
    show('online-queue-section', false);
    const hostName = $('host-player-name'); if (hostName) hostName.value = mm.name;
    gameConfig.nodeCount = n;
    renderNodeConfigList();
    gameConfig.ranked = true;
    gameConfig.entryFee = FEE;
    gameConfig.matchId = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    startGame();
  }

  /* ---------------- Mode buttons ---------------- */
  const MODE_BTNS = ['btn-mode-local', 'btn-mode-friends', 'btn-mode-online'];
  function setActive(id) {
    MODE_BTNS.forEach((b) => { const e = $(b); if (e) e.className = 'btn' + (b === id ? '' : ' btn-secondary'); });
  }
  function hideSetupPanels() {
    show('online-join-section', false);
    show('online-host-section', false);
    show('standard-setup-sections', false);
    show('btn-start-game', false);
  }

  function init() {
    // Chain onto the game's own network events (script.js assigns them during init)
    const ev = window.Network && window.Network.events;
    if (ev) {
      const o = {};
      ['onRoomCreated', 'onLobbyUpdate', 'onJoinedRoom', 'onError', 'onConnectionLost'].forEach((k) => { o[k] = ev[k]; });
      ev.onRoomCreated = (code) => { onRoomCreated(code); if (o.onRoomCreated) o.onRoomCreated(code); };
      ev.onLobbyUpdate = (lobby) => {
        if (mm.state === 'forming' && mm.roomReady) {
          setStatus('Match found. ' + lobby.length + ' of ' + mm.expected + ' players connected...');
          if (lobby.length >= mm.expected) startMatch();
        }
        if (o.onLobbyUpdate) o.onLobbyUpdate(lobby);
      };
      ev.onJoinedRoom = (code, lobby) => {
        if (mm.state === 'joining') setStatus('Joined. Waiting for the match to start...');
        if (o.onJoinedRoom) o.onJoinedRoom(code, lobby);
      };
      ev.onError = (m) => {
        if (mm.state === 'joining') { failJoin('Could not join the match. Nobody was charged.'); return; }
        if (mm.state === 'forming') { leaveQueue(); showIdle('Could not create the match room. Nobody was charged.', true); return; }
        if (o.onError) o.onError(m);
      };
      ev.onConnectionLost = (m) => {
        if (mm.state === 'joining') { failJoin('Lost connection before the match started. Nobody was charged.'); return; }
        if (window.Coins && typeof gameConfig !== 'undefined' && gameConfig.ranked &&
            window.Network.getMode() === 'client' && gameState.phase !== 'setup' && gameState.phase !== 'game_over') {
          window.Coins.refundRanked(); // the host left, so the match is void
        }
        if (o.onConnectionLost) o.onConnectionLost(m);
      };
    }

    // Ranked matches cannot restart for free
    if (typeof window.triggerRematch === 'function') {
      const orig = window.triggerRematch;
      window.triggerRematch = function () {
        if (typeof gameConfig !== 'undefined' && gameConfig.ranked) return;
        return orig.apply(this, arguments);
      };
    }

    const local = $('btn-mode-local'), friends = $('btn-mode-friends'), online = $('btn-mode-online');
    const host = $('btn-mode-host'), join = $('btn-mode-join');

    if (local) local.addEventListener('click', () => {
      leaveQueue(); show('online-queue-section', false); show('friends-options', false); setActive('btn-mode-local');
    });
    if (friends) friends.addEventListener('click', () => {
      if (typeof playSelectSound === 'function') playSelectSound();
      leaveQueue(); show('online-queue-section', false);
      if (window.Network) window.Network.goLocal();
      hideSetupPanels();
      show('friends-options', true, 'flex');
      if (host) host.className = 'btn btn-secondary';
      if (join) join.className = 'btn btn-secondary';
      setActive('btn-mode-friends');
    });
    [host, join].forEach((b) => {
      if (b) b.addEventListener('click', () => { leaveQueue(); show('online-queue-section', false); setActive('btn-mode-friends'); });
    });
    if (online && !ONLINE_QUEUE_ENABLED) {
      // Matchmaking is off: the button only shows a short notice. No search, no coins, mode stays as it is.
      online.textContent = 'Play Online (Coming Soon)';
      const hint = document.querySelector('.mode-hint');
      const normal = 'Friends: share a room code and play together.';
      if (hint) { hint.textContent = normal; hint.setAttribute('aria-live', 'polite'); }
      online.addEventListener('click', () => {
        if (typeof playSelectSound === 'function') playSelectSound();
        if (hint) hint.textContent = 'Online matchmaking is coming soon. For now, try Play with Friends or Local Play.';
      });
      [local, friends, host, join].forEach((b) => {
        if (b) b.addEventListener('click', () => { if (hint) hint.textContent = normal; });
      });
    }
    if (online && ONLINE_QUEUE_ENABLED) online.addEventListener('click', () => {
      if (typeof playSelectSound === 'function') playSelectSound();
      leaveQueue();
      if (window.Network) window.Network.goLocal();
      hideSetupPanels();
      show('friends-options', false);
      show('online-queue-section', true);
      setActive('btn-mode-online');
      showIdle(null);
    });

    const find = $('btn-find-match');
    if (find) find.addEventListener('click', () => { if (typeof playSelectSound === 'function') playSelectSound(); startSearch(); });
    const cancel = $('btn-cancel-queue');
    if (cancel) cancel.addEventListener('click', () => {
      if (typeof playSelectSound === 'function') playSelectSound();
      leaveQueue(); showIdle('Search cancelled. Nobody was charged.', false);
    });

    setInterval(poll, 500);
  }

  // Keeps the ranked-match styling in sync and resets the menu when a ranked match ends
  function poll() {
    if (typeof gameState === 'undefined' || typeof gameConfig === 'undefined') return;
    const ph = gameState.phase;
    if (mm.state === 'joining' && ph !== 'setup') {
      mm.state = 'done'; clearTimeout(mm.joinId); show('online-queue-section', false);
    }
    document.body.classList.toggle('ranked-match', !!gameConfig.ranked && ph !== 'setup');
    if (ph === 'setup' && gameConfig.ranked) {
      gameConfig.ranked = false; gameConfig.matchId = null;
      mm.state = 'idle';
      const local = $('btn-mode-local'); if (local) local.click();
    }
  }

  // Run after script.js has finished its own DOMContentLoaded setup
  document.addEventListener('DOMContentLoaded', init);

  window.Matchmaking = { FEE, PRIZE };
})();
