// network.js - PeerJS room hosting / joining for Read Mind and Win: Number Duel

let peer = null;
let myPeerId = null;
let hostConn = null;
let clientConns = []; // { conn, peerId, name }
let netMode = 'local'; // 'local' | 'host' | 'client'
let roomCode = null;
let displayName = 'Node';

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

// Play Online (random matchmaking) needs 3+ players searching at the same time.
// Switched off while the player count is small. Set to true to bring the button back.
const ONLINE_QUEUE_ENABLED = false;

// Room codes come from a PeerJS "signaling" server. By default the free public one (0.peerjs.com) is used.
// It is shared by many games and can be slow, busy or blocked on some networks. If room codes do not appear,
// run your own PeerJS server (free hosts like Render work) and fill this in, for example:
//   { host: 'your-peer-server.onrender.com', port: 443, path: '/', secure: true }
const PEER_SERVER = { host: '', port: 443, path: '/', secure: true };
const ROOM_TIMEOUT_MS = 25000;   // how long to wait for the room server before telling the player (a sleeping free server can take ~30s to wake)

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
  if (t === 'peer-unavailable') return 'Room not found. Check the code and that the host is still online.';
  if (t === 'network' || t === 'server-error' || t === 'socket-error' || t === 'socket-closed' ||
      /lost connection|could not connect/i.test((err && err.message) || '')) {
    return 'Could not reach the room server. Check your internet connection and try again.';
  }
  return (err && err.message) || 'Failed to connect to room';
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

function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  let result = '';
  for (let i = 0; i < 4; i++) {
    result += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return result;
}

function destroyPeer() {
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
}

function getLobbySnapshot() {
  const list = [{ peerId: myPeerId, name: displayName, isHost: true, theme: getProfileTheme(displayName) }];
  clientConns.forEach(({ peerId, name, theme }) => {
    list.push({ peerId, name: name || 'Remote Node', isHost: false, theme: theme || 'green' });
  });
  return list;
}

function emitLobbyUpdate() {
  const lobby = getLobbySnapshot();
  if (netEvents.onLobbyUpdate) netEvents.onLobbyUpdate(lobby);
  clientConns.forEach(({ conn }) => {
    if (conn.open) {
      conn.send({ type: 'LOBBY_UPDATE', lobby });
    }
  });
}

function sendToConn(conn, data) {
  if (conn && conn.open) conn.send(data);
}

function wireClientConnection(conn) {
  conn.on('open', () => {
    // Wait for HELLO with display name before counting as joined
  });

  conn.on('data', (data) => {
    if (!data || typeof data !== 'object') return;

    if (data.type === 'HELLO') {
      const existing = clientConns.find(c => c.peerId === conn.peer);
      const name = QCNames.clean(data.name, 'Remote Node');
      const theme = data.theme || 'green';
      if (existing) {
        existing.name = name;
        existing.theme = theme;
        existing.conn = conn;
      } else {
        clientConns.push({ conn, peerId: conn.peer, name, theme });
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
    if (netEvents.onConnectionLost) netEvents.onConnectionLost('A player disconnected');
  });

  conn.on('error', (err) => {
    console.error('Host client connection error:', err);
  });
}

function startHosting(name) {
  destroyPeer();
  netMode = 'host';
  displayName = (name && String(name).trim()) || 'Host';
  roomCode = generateRoomCode();
  const fullId = PREFIX + roomCode;

  peer = new Peer(fullId, PEER_OPTIONS);
  const thisPeer = peer;
  let opened = false, failed = false;
  const fail = (msg) => {
    if (failed || opened || peer !== thisPeer) return;
    failed = true;
    clearTimeout(waitTimer);
    destroyPeer();
    if (netEvents.onError) netEvents.onError(msg);
  };
  // If the server never answers, say so instead of leaving the code blank
  const waitTimer = setTimeout(() => fail('Could not reach the room server. Check your internet connection and try again.'), ROOM_TIMEOUT_MS);

  peer.on('open', (id) => {
    opened = true;
    clearTimeout(waitTimer);
    myPeerId = id;
    if (netEvents.onRoomCreated) netEvents.onRoomCreated(roomCode);
    emitLobbyUpdate();
  });

  peer.on('connection', (conn) => {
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
      startHosting(displayName);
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
}

function broadcastState(gameStateData) {
  if (netMode !== 'host') return;
  clientConns.forEach(({ conn }) => {
    sendToConn(conn, { type: 'STATE_UPDATE', payload: gameStateData });
  });
}

function broadcastAbort() {
  if (netMode !== 'host') return;
  clientConns.forEach(({ conn }) => {
    sendToConn(conn, { type: 'GAME_ABORTED' });
  });
}

function joinRoom(code, name) {
  destroyPeer();
  netMode = 'client';
  displayName = QCNames.clean(name, 'Remote Node');
  roomCode = String(code || '').trim().toUpperCase();
  if (roomCode.length < 4) {
    if (netEvents.onError) netEvents.onError('Enter a valid 4-letter room code');
    return;
  }

  const hostId = PREFIX + roomCode;
  peer = new Peer(PEER_OPTIONS);

  peer.on('open', (id) => {
    myPeerId = id;
    hostConn = peer.connect(hostId, { reliable: true });

    hostConn.on('open', () => {
      const theme = getProfileTheme(displayName);
      hostConn.send({ type: 'HELLO', name: displayName, peerId: myPeerId, theme });
    });

    hostConn.on('data', (data) => {
      if (!data || typeof data !== 'object') return;

      if (data.type === 'WELCOME') {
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
      if (netEvents.onConnectionLost) {
        netEvents.onConnectionLost('Disconnected from host');
      }
    });

    hostConn.on('error', (err) => {
      console.error('Client hostConn error:', err);
      if (netEvents.onError) netEvents.onError('Could not reach host. Check the room code.');
    });
  });

  peer.on('error', (err) => {
    console.error('PeerJS Client Error:', err);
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
const BUILD_ID = 'net-2026-12-13b';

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
  const [server, ice] = await Promise.all([testRoomServer(8000), testRelay(6000)]);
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
