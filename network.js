// network.js - PeerJS room hosting / joining for Read Mind and Win: Number Duel

let peer = null;
let myPeerId = null;
let hostConn = null;
let clientConns = []; // { conn, peerId, name }
let netMode = 'local'; // 'local' | 'host' | 'client'
let roomCode = null;
let displayName = 'Player';

function getProfileTheme(name) {
  try {
    const raw = localStorage.getItem('quantum_core_profiles');
    if (raw) {
      const profiles = JSON.parse(raw);
      if (profiles[name] && profiles[name].selectedTheme) {
        return profiles[name].selectedTheme;
      }
    }
  } catch (e) {}
  return 'green';
}

const PREFIX = 'QCORE-';

// Simple player-name filter (basic list, not exhaustive). Blocks common bad words,
// including tricks like f*ck, sh1t or fuuuck. Names are checked when typed and again
// when received from other players, so a changed client can't slip one through.
const QCNames = (function () {
  const LEET = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '8': 'b', '@': 'a', '$': 's', '!': 'i', '|': 'i', '+': 't' };
  const collapse = (s) => s.replace(/(.)\1+/g, '$1');
  // Blocked anywhere inside the name (distinctive words only)
  const INSIDE = ['fuck', 'shit', 'bitch', 'cunt', 'asshole', 'bastard', 'whore', 'slut', 'nigger', 'nigga',
    'faggot', 'retard', 'hitler', 'nazi', 'porn', 'pussy', 'rapist', 'jizz', 'cumshot', 'wanker', 'twat', 'bollock',
    'fck', 'fuk', 'btch']
    .map(collapse);
  // Blocked only as a whole word (short words that appear inside normal names)
  const WHOLE = ['ass', 'dick', 'cock', 'cum', 'sex', 'anal', 'fag', 'tit', 'tits', 'rape', 'piss', 'kys', 'kkk', 'penis', 'vagina']
    .map(collapse);

  // Real words that contain a blocked word by accident
  const ALLOW = ['scunthorpe', 'shiitake'].map(collapse);

  function prep(name) {
    let s = String(name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    return s.replace(/[0-9@$!|+]/g, (c) => LEET[c] || c);
  }

  function isBlocked(name) {
    const s = prep(name);
    let squashed = collapse(s.replace(/[^a-z]/g, ''));
    ALLOW.forEach((w) => { squashed = squashed.split(w).join(''); });
    if (WHOLE.includes(squashed)) return true;   // e.g. "a s s"
    if (INSIDE.some((w) => squashed.includes(w))) return true;
    const tokens = s.split(/[^a-z]+/).filter(Boolean).map(collapse);
    return tokens.some((t) => WHOLE.includes(t));
  }

  // Tidy a name (no control characters, single spaces, max 20). Blocked names become the fallback.
  function clean(name, fallback) {
    const n = String(name || '').replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 20);
    if (!n || isBlocked(n)) return fallback || 'Player';
    return n;
  }

  return { isBlocked, clean };
})();

// A private random id for this browser. It never changes when the player's name changes, and it is shared with the other
// players in a room so the game can recognise the same person again (used for the new-friend coin reward).
const QCId = (function () {
  const KEY = 'quantum_core_uid';
  const OK = /^[A-Za-z0-9_-]{8,40}$/;
  let id = '';
  function make() {
    const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
    let s = '';
    try { const b = new Uint8Array(16); crypto.getRandomValues(b); b.forEach((x) => { s += chars[x % 36]; }); }
    catch (e) { for (let i = 0; i < 16; i++) s += chars[Math.floor(Math.random() * 36)]; }
    return s;
  }
  function get() {
    if (id) return id;
    try { const saved = localStorage.getItem(KEY); if (saved && OK.test(saved)) { id = saved; return id; } } catch (e) {}
    id = make();
    try { localStorage.setItem(KEY, id); } catch (e) {}
    return id;
  }
  function clean(x) { x = String(x || ''); return OK.test(x) ? x : ''; }
  return { get, clean };
})();

// Play Online (random matchmaking) needs 3+ players searching at the same time.
// Switched off while the player count is small. Set to true to bring the button back.
const ONLINE_QUEUE_ENABLED = true;

// Room codes come from a PeerJS "signaling" server. By default the free public one (0.peerjs.com) is used.
// It is shared by many games and can be slow, busy or blocked on some networks. If room codes do not appear,
// run your own PeerJS server (free hosts like Render work) and fill this in, for example:
//   { host: 'your-peer-server.onrender.com', port: 443, path: '/', secure: true }
const PEER_SERVER = { host: '', port: 443, path: '/', secure: true };
const ROOM_TIMEOUT_MS = 70000;   // how long to wait for the room server before telling the player (a sleeping free Render server can take about a minute to wake)

// Rooms use Supabase Realtime (rt-transport.js) first, with PeerJS as the backup. If Supabase is paused, over its free limits,
// down or blocked on the player's network, hosting and joining quietly fall back to PeerJS, so rooms keep working.
const RT_AVAILABLE = !!(window.RT && window.RT.enabled);
const PJ_AVAILABLE = typeof Peer !== 'undefined';
const USE_RT = RT_AVAILABLE;   // kept for the connection check below
const RT_WAIT_MS = 20000;
let rtDownAt = 0;              // when Supabase last failed on this device (a host skips it for 5 minutes after that)
const rtRecentlyDown = () => rtDownAt && Date.now() - rtDownAt < 300000;

// Which transports to try, in order: 'rt' (Supabase) and 'pj' (PeerJS)
function transportOrder() {
  const order = [];
  if (RT_AVAILABLE && !rtRecentlyDown()) order.push('rt');
  if (PJ_AVAILABLE) order.push('pj');
  if (RT_AVAILABLE && rtRecentlyDown()) order.push('rt');
  return order;
}
const transportClass = (kind) => (kind === 'rt' ? window.RT.Peer : Peer);
const transportWait = (kind) => (kind === 'rt' ? RT_WAIT_MS : ROOM_TIMEOUT_MS);

const PEER_OPTIONS = Object.assign({
  debug: 1,
  config: {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:openrelay.metered.ca:80' },
      {
        urls: 'turn:openrelay.metered.ca:80',
        username: 'openrelayproject',
        credential: 'openrelayproject'
      },
      {
        urls: 'turn:openrelay.metered.ca:443',
        username: 'openrelayproject',
        credential: 'openrelayproject'
      },
      {
        urls: 'turn:openrelay.metered.ca:443?transport=tcp',
        username: 'openrelayproject',
        credential: 'openrelayproject'
      }
    ]
  }
}, PEER_SERVER.host ? { host: PEER_SERVER.host, port: PEER_SERVER.port, path: PEER_SERVER.path, secure: PEER_SERVER.secure } : {});

// Friendly text for the errors PeerJS reports
function friendlyPeerError(err) {
  const t = err && err.type;
  if (t === 'peer-unavailable') return 'Room not found. Check the code, and ask the host to stay on the game page (switching apps can close the room).';
  if (t === 'network' || t === 'server-error' || t === 'socket-error' || t === 'socket-closed' ||
      /lost connection|could not connect/i.test((err && err.message) || '')) {
    return 'Could not reach the room server. Check your internet connection and try again.';
  }
  return 'Failed to connect to room';
}

const netEvents = {
  onRoomCreated: null,
  onClientConnected: null,
  onLobbyUpdate: null,
  onJoinedRoom: null,
  onStateUpdate: null,
  onClientInput: null,
  onConnectionLost: null,
  onError: null
};

// firstLetters (optional): the letters allowed as the first character. On Supabase the first letter tells every player
// which regional project the room lives on, so the host picks it from the region closest to the host.
function generateRoomCode(firstLetters) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const first = firstLetters || chars;
  let result = first.charAt(Math.floor(Math.random() * first.length));
  for (let i = 1; i < 4; i++) {
    result += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return result;
}

let hostAttempt = 0;   // changes whenever a room is torn down, so a host start that was still waiting does not carry on
function destroyPeer() {
  hostAttempt++;
  try {
    if (hostConn) {
      hostConn.close();
      hostConn = null;
    }
    clientConns.forEach(({ conn }) => {
      try { conn.close(); } catch (_) {}
    });
    clientConns = [];
    if (peer) {
      peer.destroy();
      peer = null;
    }
  } catch (_) {}
  myPeerId = null;
  roomCode = null;
  if (window.Portal) window.Portal.roomClosed();
}

// True once the host has started a game. New players can only join while the room is still in the lobby.
function isGameRunning() {
  try { return typeof gameState !== 'undefined' && !!gameState && gameState.phase !== 'setup'; } catch (_) { return false; }
}

function getLobbySnapshot() {
  const list = [{ peerId: myPeerId, name: displayName, isHost: true, theme: getProfileTheme(displayName), uid: QCId.get() }];
  clientConns.forEach(({ peerId, name, theme, uid }) => {
    list.push({ peerId, name: name || 'Remote Player', isHost: false, theme: theme || 'green', uid: uid || '' });
  });
  return list;
}

function emitLobbyUpdate() {
  const lobby = getLobbySnapshot();
  if (window.Portal && netMode === 'host') window.Portal.lobbyChanged(lobby.length);
  if (netEvents.onLobbyUpdate) netEvents.onLobbyUpdate(lobby);
  sendToAllClients({ type: 'LOBBY_UPDATE', lobby }, 'lobby');
}

function sendToConn(conn, data) {
  if (conn && conn.open) conn.send(data);
}

// Send the same message to every guest. On Supabase this is ONE message for the whole room (not one per guest), and
// back-to-back snapshots of the same kind collapse into the newest one. PeerJS has no such call, so it sends one by one.
function sendToAllClients(data, key) {
  const open = clientConns.filter(({ conn }) => conn && conn.open);
  if (!open.length) return;
  if (peer && typeof peer.broadcast === 'function') peer.broadcast(open.map(({ conn }) => conn.peer), data, key);
  else open.forEach(({ conn }) => sendToConn(conn, data));
}

function wireClientConnection(conn) {
  conn.on('open', () => {
    // Wait for HELLO with display name before counting as joined
  });

  conn.on('data', (data) => {
    if (!data || typeof data !== 'object') return;

    // A guest sends only a few messages per round. Anything far above that is a broken or hostile client: ignore it.
    const nowMs = Date.now();
    const rate = conn._qcRate || (conn._qcRate = { t: nowMs, n: 0 });
    if (nowMs - rate.t > 2000) { rate.t = nowMs; rate.n = 0; }
    if (++rate.n > 40) return;

    if (data.type === 'HELLO') {
      const existing = clientConns.find(c => c.peerId === conn.peer);
      if (!existing && isGameRunning()) {
        sendToConn(conn, { type: 'ERROR', message: 'This game has already started. You can only join before it starts.' });
        try { conn.close(); } catch (_) {}
        return;
      }
      const name = QCNames.clean(data.name, 'Remote Player');
      const theme = data.theme || 'green';
      const uid = QCId.clean(data.uid);
      if (existing) {
        existing.name = name;
        existing.theme = theme;
        existing.conn = conn;
        existing.uid = uid;
      } else {
        clientConns.push({ conn, peerId: conn.peer, name, theme, uid });
      }

      sendToConn(conn, {
        type: 'WELCOME',
        roomCode,
        lobby: getLobbySnapshot()
      });

      if (netEvents.onClientConnected) {
        netEvents.onClientConnected(conn.peer, clientConns.length);
      }
      emitLobbyUpdate();
      return;
    }

    if (data.type === 'CLIENT_INPUT' && netEvents.onClientInput) {
      netEvents.onClientInput(conn.peer, data);
    }
  });

  conn.on('close', () => {
    clientConns = clientConns.filter(c => c.conn !== conn);
    emitLobbyUpdate();
    if (netEvents.onConnectionLost) netEvents.onConnectionLost('A player disconnected', conn.peer);
  });

  conn.on('error', (err) => {
    console.error('Host client connection error:', err);
  });
}

function startHosting(name, _order, _i, _tried) {
  destroyPeer();
  netMode = 'host';
  displayName = (name && String(name).trim()) || 'Host';
  const order = _order || transportOrder();
  const idx = _i || 0;
  const kind = order[idx];
  if (!kind) {
    if (netEvents.onError) netEvents.onError('Could not reach the room server. Check your internet connection and try again.');
    return;
  }
  const attempt = hostAttempt;
  const tried = _tried || [];   // Supabase regions that already failed for this host
  let region = null;            // the Supabase region this attempt runs on
  const nextTransport = (msg) => {   // this transport did not work: try the next one (Supabase -> PeerJS) before telling the player
    // Another Supabase project may still work (one can be paused, over its limits or blocked): use it before the PeerJS backup
    if (kind === 'rt' && region && window.RT.regions.length > tried.length + 1) {
      console.warn('Room region "' + region + '" failed (' + msg + '); trying another region.');
      startHosting(displayName, order, idx, tried.concat(region));
      return;
    }
    if (idx + 1 < order.length) {
      if (kind === 'rt') rtDownAt = Date.now();
      console.warn('Room transport "' + kind + '" failed (' + msg + '); trying "' + order[idx + 1] + '".');
      startHosting(displayName, order, idx + 1);
    } else if (netEvents.onError) netEvents.onError(msg);
  };
  // With several Supabase regions, find the one closest to this host first; the room code then carries that region
  if (kind === 'rt' && window.RT.regions.length > 1) {
    window.RT.rank(tried).then((r) => {
      if (attempt !== hostAttempt) return;
      if (!r) nextTransport('Could not reach the room server. Check your internet connection and try again.');
      else { region = r; launchHost(window.RT.lettersFor(r)); }
    }, () => { if (attempt === hostAttempt) nextTransport('Could not reach the room server.'); });
  } else launchHost(null);
  return;

  function launchHost(firstLetters) {
  roomCode = generateRoomCode(firstLetters);
  const fullId = PREFIX + roomCode;

  peer = new (transportClass(kind))(fullId, PEER_OPTIONS);
  const thisPeer = peer;
  let opened = false, failed = false;
  const fail = (msg) => {
    if (failed || opened || peer !== thisPeer) return;
    failed = true;
    clearTimeout(waitTimer);
    destroyPeer();
    nextTransport(msg);
  };
  // If the server never answers, say so instead of leaving the code blank
  const waitTimer = setTimeout(() => fail('Could not reach the room server. Check your internet connection and try again.'), transportWait(kind));

  peer.on('open', (id) => {
    opened = true;
    clearTimeout(waitTimer);
    myPeerId = id;
    if (window.Portal) window.Portal.roomOpened(roomCode, true);
    if (netEvents.onRoomCreated) netEvents.onRoomCreated(roomCode);
    emitLobbyUpdate();
  });

  peer.on('connection', (conn) => {
    // No joining once the game has started (a player already in the room may reconnect)
    if (isGameRunning() && !clientConns.some(c => c.peerId === conn.peer)) {
      conn.on('open', () => {
        sendToConn(conn, { type: 'ERROR', message: 'This game has already started. You can only join before it starts.' });
        setTimeout(() => { try { conn.close(); } catch (_) {} }, 300);
      });
      return;
    }
    // Cap remote seats at 4 (5-node game minus host)
    if (clientConns.length >= 4) {
      conn.on('open', () => {
        sendToConn(conn, { type: 'ERROR', message: 'Room is full' });
        conn.close();
      });
      return;
    }
    wireClientConnection(conn);
  });

  peer.on('error', (err) => {
    console.error('PeerJS Host Error:', err);
    if (err.type === 'unavailable-id') {
      startHosting(displayName, order, idx, tried);
      return;
    }
    if (!opened) { fail(friendlyPeerError(err)); return; }
    if (netEvents.onError) netEvents.onError(friendlyPeerError(err));
  });

  peer.on('disconnected', () => {
    // Only try to reconnect a room that was already working; a room that never opened is reported once above
    if (opened && peer && !peer.destroyed) {
      try { peer.reconnect(); } catch (_) {}
    }
  });
  }   // end of launchHost
}

function broadcastState(gameStateData) {
  if (netMode !== 'host') return;
  sendToAllClients({ type: 'STATE_UPDATE', payload: gameStateData }, 'state');
}

function broadcastAbort() {
  if (netMode !== 'host') return;
  sendToAllClients({ type: 'GAME_ABORTED' });
}

function joinRoom(code, name, _order, _i, _retried) {
  destroyPeer();
  netMode = 'client';
  displayName = QCNames.clean(name, 'Remote Player');
  roomCode = String(code || '').trim().toUpperCase();
  if (roomCode.length < 4) {
    if (netEvents.onError) netEvents.onError('Enter a valid 4-letter room code');
    return;
  }

  const hostId = PREFIX + roomCode;
  // The host may be on Supabase or on the PeerJS backup (it picks whichever works for it), so a guest that cannot find
  // the room on one tries the other before giving up. Only connection errors trigger this: "room full" and "game
  // already started" come from a host that WAS reached and are shown as they are.
  const order = _order || transportOrder();
  const idx = _i || 0;
  const kind = order[idx];
  let welcomed = false, superseded = false;
  const tryNext = (err) => {
    if (welcomed || superseded) return false;
    // First try on a page often fails while the connection is still waking up: try the same transport once more before giving up on it
    if (kind === 'rt' && (!_retried) && err && (err.type === 'peer-unavailable' || err.type === 'network')) {
      superseded = true;
      clearTimeout(joinTimer);
      setTimeout(() => joinRoom(roomCode, displayName, order, idx, true), 800);
      return true;
    }
    if (idx + 1 >= order.length) return false;
    superseded = true;
    clearTimeout(joinTimer);
    if (kind === 'rt' && err && err.type === 'network') rtDownAt = Date.now();
    joinRoom(roomCode, displayName, order, idx + 1);
    return true;
  };
  peer = new (transportClass(kind))(PEER_OPTIONS);
  const joinPeer = peer;
  const joinTimer = setTimeout(() => {
    if (peer === joinPeer && !myPeerId) {
      if (tryNext()) return;
      const msg = 'Could not reach the room server. Check your internet connection and try again.';
      if (netEvents.onError) netEvents.onError(msg);
      if (netEvents.onConnectionLost) netEvents.onConnectionLost(msg);
    }
  }, transportWait(kind));

  peer.on('open', (id) => {
    clearTimeout(joinTimer);
    myPeerId = id;
    hostConn = peer.connect(hostId, { reliable: true });

    hostConn.on('open', () => {
      const theme = getProfileTheme(displayName);
      hostConn.send({ type: 'HELLO', name: displayName, peerId: myPeerId, theme, uid: QCId.get() });
    });

    hostConn.on('data', (data) => {
      if (!data || typeof data !== 'object') return;

      if (data.type === 'WELCOME') {
        welcomed = true;
        if (window.Portal) window.Portal.roomOpened(data.roomCode, false);
        if (netEvents.onJoinedRoom) {
          netEvents.onJoinedRoom(data.roomCode, data.lobby);
        }
        if (netEvents.onLobbyUpdate) netEvents.onLobbyUpdate(data.lobby);
        return;
      }

      if (data.type === 'LOBBY_UPDATE') {
        if (netEvents.onLobbyUpdate) netEvents.onLobbyUpdate(data.lobby);
        return;
      }

      if (data.type === 'STATE_UPDATE' && netEvents.onStateUpdate) {
        netEvents.onStateUpdate(data.payload);
        return;
      }

      if (data.type === 'GAME_ABORTED') {
        if (netEvents.onConnectionLost) {
          netEvents.onConnectionLost('Host aborted the game');
        }
        return;
      }

      if (data.type === 'ERROR') {
        if (netEvents.onError) netEvents.onError(data.message || 'Connection rejected');
        try { hostConn.close(); } catch (_) {}
      }
    });

    hostConn.on('close', () => {
      if (superseded) return;
      if (netEvents.onConnectionLost) {
        netEvents.onConnectionLost('Disconnected from host');
      }
    });

    hostConn.on('error', (err) => {
      console.error('Client hostConn error:', err);
      if (superseded) return;
      if (tryNext(err)) return;
      if (netEvents.onError) netEvents.onError('Could not reach host. Check the room code.');
    });
  });

  peer.on('error', (err) => {
    console.error('PeerJS Client Error:', err);
    if (superseded) return;
    if (tryNext(err)) return;
    const msg = friendlyPeerError(err);
    if (netEvents.onError) netEvents.onError(msg);
    if (netEvents.onConnectionLost) netEvents.onConnectionLost(msg);
  });
}

function sendInputToHost(choiceValue) {
  if (netMode === 'client' && hostConn && hostConn.open) {
    hostConn.send({
      type: 'CLIENT_INPUT',
      choice: choiceValue,
      peerId: myPeerId
    });
  }
}

function goLocal() {
  destroyPeer();
  netMode = 'local';
}

// ---- Connection check (shown under Host / Join so players can see what is wrong) ----
const BUILD_ID = 'net-2026-12-20d';

function testRoomServer(timeoutMs) {
  return new Promise((resolve) => {
    const host = PEER_SERVER.host || '0.peerjs.com';
    const port = PEER_SERVER.host ? PEER_SERVER.port : 443;
    const secure = PEER_SERVER.host ? PEER_SERVER.secure : true;
    const path = (PEER_SERVER.host ? PEER_SERVER.path : '/') ;
    const url = (secure ? 'wss://' : 'ws://') + host + ':' + port + path.replace(/\/?$/, '/') +
      'peerjs?key=peerjs&id=qc-test-' + Math.random().toString(36).slice(2, 8) + '&token=' + Math.random().toString(36).slice(2, 8);
    const t0 = performance.now();
    let done = false, ws;
    const finish = (ok, why) => { if (done) return; done = true; try { ws && ws.close(); } catch (_) {} resolve({ host, ok, ms: Math.round(performance.now() - t0), why }); };
    try { ws = new WebSocket(url); } catch (e) { finish(false, 'blocked'); return; }
    ws.onmessage = () => finish(true);        // the server greets us with an OPEN message
    ws.onopen = () => setTimeout(() => finish(true), 800);
    ws.onerror = () => finish(false, 'unreachable');
    ws.onclose = () => finish(false, 'closed');
    setTimeout(() => finish(false, 'timeout'), timeoutMs || 8000);
  });
}

function testRelay(timeoutMs) {
  return new Promise((resolve) => {
    const found = { srflx: false, relay: false };
    let pc, done = false;
    const finish = () => { if (done) return; done = true; try { pc && pc.close(); } catch (_) {} resolve(found); };
    try {
      pc = new RTCPeerConnection({ iceServers: PEER_OPTIONS.config.iceServers });
      pc.createDataChannel('t');
      pc.onicecandidate = (e) => {
        if (!e.candidate) { finish(); return; }
        const m = / typ (\w+)/.exec(e.candidate.candidate);
        if (m && m[1] === 'srflx') found.srflx = true;
        if (m && m[1] === 'relay') found.relay = true;
      };
      pc.createOffer().then((o) => pc.setLocalDescription(o)).catch(finish);
    } catch (e) { finish(); return; }
    setTimeout(finish, timeoutMs || 6000);
  });
}

async function diagnose() {
  if (RT_AVAILABLE) {   // Supabase Realtime is a plain WebSocket: no STUN / relay needed
    const server = await window.RT.test(10000);
    if (server.ok) return { build: BUILD_ID, server, ice: { srflx: true, relay: true, notNeeded: true } };
    if (!PJ_AVAILABLE) return { build: BUILD_ID, server, ice: { srflx: true, relay: true, notNeeded: true } };
    // Supabase cannot be reached from here: rooms will use the PeerJS backup, so check that one instead
    rtDownAt = Date.now();
    const [pj, relay] = await Promise.all([testRoomServer(PEER_SERVER.host ? 75000 : 8000), testRelay(6000)]);
    pj.fallback = true;
    return { build: BUILD_ID, server: pj, ice: relay };
  }
  const [server, ice] = await Promise.all([testRoomServer(PEER_SERVER.host ? 75000 : 8000), testRelay(6000)]);
  return { build: BUILD_ID, server, ice };
}

window.Network = {
  diagnose,
  startHosting,
  joinRoom,
  broadcastState,
  broadcastAbort,
  sendInputToHost,
  goLocal,
  events: netEvents,
  getMode: () => netMode,
  getPeerId: () => myPeerId,
  getRoomCode: () => roomCode,
  getConnectedPeers: () => clientConns.map(c => c.peerId),
  getLobby: () => (netMode === 'host' ? getLobbySnapshot() : []),
  getDisplayName: () => displayName,
  setDisplayName: (name) => {
    displayName = QCNames.clean(name, displayName);
  }
};
