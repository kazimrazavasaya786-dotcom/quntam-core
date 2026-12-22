// rt-transport.js - Supabase Realtime room transport (an alternative to PeerJS for friends rooms).
//
// Messages travel over a normal WebSocket to Supabase (port 443), so no WebRTC, no relay (TURN) server and no
// PeerJS room server are needed. It is a drop-in for the small part of PeerJS that network.js uses.
//
// ON: rooms use Supabase project "quantum-core-rooms". To go back to PeerJS, empty both values below.
// Everybody in a room must use the same one.
(function () {
  'use strict';

  // One Supabase project per region. Every message of a room goes player -> project -> player, so a room runs on the
  // project closest to its host. The FIRST LETTER of the room code says which project (guests read it, no UI change).
  // With one project below, everything works as before. To add regions: create more Supabase projects (Project Settings >
  // General shows the region), then un-comment / add an entry here with that project's URL and anon key.
  // Keep the same list and order in every build, because the room codes depend on it.
  const RT_REGIONS = [
    { id: 'main', label: 'Main',
      url: 'https://qnwvovgbtnpfxuwddkig.supabase.co',
      key: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InFud3ZvdmdidG5wZnh1d2Rka2lnIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc3NTM3MjUsImV4cCI6MjExMzMyOTcyNX0.JmMFHF5cb71-drfEFeBH73jphZXH8pEPrjtfvshk27I' },   // anon public keys are safe in the browser
    { id: 'second', label: 'Second',
      url: 'https://icriraqhgaadztlypbpo.supabase.co',
      key: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImljcmlyYXFoZ2FhZHp0bHlwYnBvIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc3NDE0MzIsImV4cCI6MjExMzMxNzQzMn0.R6h69ChkyJHcHK34neL_Ue4Kw4Kky8bmw-LK6QASnEU' },
    // { id: 'eu', label: 'Europe', url: 'https://YOUR-EU-REF.supabase.co', key: 'YOUR-EU-ANON-KEY' },
    // { id: 'us', label: 'US / Canada', url: 'https://YOUR-US-REF.supabase.co', key: 'YOUR-US-ANON-KEY' }
  ].filter((r) => r.url && r.key);

  const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ';   // the letters room codes are made of (network.js uses the same)
  const regionById = (id) => RT_REGIONS.find((r) => r.id === id) || RT_REGIONS[0];
  // The alphabet is split evenly between the regions: with 3 regions, A-H = first, J-R = second, S-Z = third
  const regionOfLetter = (ch) => {
    const i = ALPHABET.indexOf(String(ch || '').toUpperCase());
    return i < 0 ? RT_REGIONS[0] : RT_REGIONS[Math.floor(i * RT_REGIONS.length / ALPHABET.length)];
  };
  const lettersFor = (regionId) => ALPHABET.split('').filter((c) => regionOfLetter(c).id === regionId).join('');

  const enabled = !!(RT_REGIONS.length && window.supabase && window.supabase.createClient);
  window.RT = { enabled: enabled, Peer: null, test: null, regions: RT_REGIONS.map((r) => ({ id: r.id, label: r.label })), lettersFor: lettersFor, pickRegion: null, lastProbe: {} };
  if (!enabled) {
    if (RT_REGIONS.length && !window.supabase) console.warn('Supabase library did not load; rooms use PeerJS.');
    return;
  }

  // Outgoing messages are paced by this file (about 14 per second at most), below the eventsPerSecond limit sent to the server,
  // so a burst (round change, 5 players) is queued and never silently dropped by the server.
  const MIN_GAP_MS = 70;
  const MAX_QUEUE = 300;
  const MAX_CONNS = 12;   // a host never keeps more than this many connection records, however many ids ask to join

  const rand = () => Math.random().toString(36).slice(2, 10);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const clients = {};
  function client(regionId) {
    const r = regionById(regionId);
    if (!clients[r.id]) {
      clients[r.id] = window.supabase.createClient(r.url, r.key, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storageKey: 'qc-rt-unused-' + r.id },
        realtime: { heartbeatIntervalMs: 15000, params: { eventsPerSecond: 20 } }
      });
    }
    return clients[r.id];
  }

  // Which region is fastest from here? Open a bare WebSocket to each project's Realtime server and time it (twice, best one
  // counts). Projects that are paused, down or blocked do not answer and are never chosen. Result is remembered for 10 minutes.
  function probe(r, ms) {
    return new Promise((resolve) => {
      const t0 = performance.now();
      let done = false, ws = null;
      const fin = (ok) => { if (done) return; done = true; clearTimeout(tm); try { ws && ws.close(); } catch (_) {} resolve(ok ? performance.now() - t0 : Infinity); };
      const tm = setTimeout(() => fin(false), ms);
      try {
        ws = new WebSocket(r.url.replace(/^http/, 'ws') + '/realtime/v1/websocket?apikey=' + encodeURIComponent(r.key) + '&vsn=1.0.0');
        ws.onopen = () => fin(true); ws.onerror = () => fin(false); ws.onclose = () => fin(false);
      } catch (_) { fin(false); }
    });
  }
  async function probeRegion(r) {
    const first = await probe(r, 3500);
    if (first === Infinity) return Infinity;
    return Math.min(first, await probe(r, 3500));   // the first try includes DNS / TLS set-up, the second is closer to real
  }
  let pickP = null, pickAt = 0;
  function pickRegion() {
    if (RT_REGIONS.length === 1) return Promise.resolve(RT_REGIONS[0].id);
    if (pickP && Date.now() - pickAt < 600000) return pickP;
    pickAt = Date.now();
    pickP = Promise.all(RT_REGIONS.map(probeRegion)).then((times) => {
      let best = -1;
      times.forEach((t, i) => { window.RT.lastProbe[RT_REGIONS[i].id] = t === Infinity ? null : Math.round(t); if (t !== Infinity && (best < 0 || t < times[best])) best = i; });
      if (best < 0) { pickP = null; return null; }   // nothing reachable: forget it, so the next try probes again
      return RT_REGIONS[best].id;
    });
    return pickP;
  }

  class Emitter {
    constructor() { this._h = {}; }
    on(ev, fn) { (this._h[ev] = this._h[ev] || []).push(fn); return this; }
    emit(ev, ...args) {
      (this._h[ev] || []).slice().forEach((fn) => { try { fn(...args); } catch (e) { console.error(e); } });
    }
  }

  // One connection between two players in the room (same shape as a PeerJS data connection)
  class RTConn extends Emitter {
    constructor(peer, remoteId) {
      super();
      this._p = peer;
      this.peer = remoteId;   // the other player's id
      this.open = false;
      this._closed = false;
    }
    send(data) { if (this.open) this._p._send(this.peer, 'd', data); }
    close() {
      if (this._closed) return;
      if (this.open) this._p._send(this.peer, 'bye');
      this._finish();
    }
    _openNow() {
      if (this._closed || this.open) return;
      this.open = true;
      this.emit('open');
    }
    _finish() {
      if (this._closed) return;
      this._closed = true;
      const wasOpen = this.open;
      this.open = false;
      if (this._p._conns.get(this.peer) === this) this._p._conns.delete(this.peer);
      if (wasOpen) this.emit('close');
    }
  }

  // supabase-js closes the WHOLE socket when the last channel is removed. A room that is joining at that moment (for example
  // right after the connection check ends) then lost its connection and failed on the first try. So channels are only
  // unsubscribed here, and the idle socket is closed later, and only if it is still unused.
  function dropChannel(sbc, ch) {
    try { const p = ch.unsubscribe(); if (p && p.catch) p.catch(() => {}); } catch (_) {}
    setTimeout(() => { try { if (!sbc.getChannels().length) sbc.realtime.disconnect(); } catch (_) {} }, 60000);
  }

  const live = new Set();

  // A player in a room. The host uses the id QCORE-<CODE>; a guest gets a random id.
  class RTPeer extends Emitter {
    constructor(a) {
      super();
      const hostId = typeof a === 'string' ? a : null;
      this._isHost = !!hostId;
      this.id = hostId || ('g' + rand());
      this.open = false;
      this.destroyed = false;
      this.disconnected = false;
      this._conns = new Map();
      this._grace = {};
      this._ch = null;
      this._sb = null;
      this._code = null;
      this._q = [];
      this._qTimer = null;
      this._lastSend = 0;
      live.add(this);
      if (this._isHost) {
        this._code = String(hostId).split('-').pop();
        setTimeout(() => this._startHost(), 0);
      } else {
        // A guest needs no server round trip to "open"; the real work happens in connect()
        setTimeout(() => { if (!this.destroyed) { this.open = true; this.emit('open', this.id); } }, 0);
      }
    }

    _fail(type, msg) {
      if (this.destroyed) return;
      const err = new Error(msg || type);
      err.type = type;
      this.emit('error', err);
    }

    async _subscribe(code) {
      try { return await this._subscribeOnce(code); }
      catch (e) {
        if (this.destroyed) throw e;
        const old = this._ch; this._ch = null;
        if (old && this._sb) dropChannel(this._sb, old);
        await sleep(400);
        return this._subscribeOnce(code);
      }
    }
    _subscribeOnce(code) {
      return new Promise((resolve, reject) => {
        this._sb = client(regionOfLetter(String(code).charAt(0)).id);
        const ch = this._sb.channel('qcr-' + code, { config: { broadcast: { self: false, ack: false }, presence: { key: this.id } } });
        this._ch = ch;
        ch.on('broadcast', { event: 'm' }, (msg) => this._onMsg(msg && msg.payload));
        ch.on('presence', { event: 'leave' }, (e) => this._onLeave(e && e.key));
        ch.on('presence', { event: 'join' }, (e) => this._onJoin(e && e.key));
        let settled = false;
        const timer = setTimeout(() => { if (!settled) { settled = true; reject(new Error('timeout')); } }, 12000);
        ch.subscribe((status) => {
          if (settled) return;
          if (status === 'SUBSCRIBED') { settled = true; clearTimeout(timer); resolve(ch); }
          else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') { settled = true; clearTimeout(timer); reject(new Error(status)); }
        });
      });
    }

    async _startHost() {
      if (this.destroyed) return;
      try {
        await this._subscribe(this._code);
        await this._ch.track({ role: 'host' });
      } catch (e) { this._fail('network', 'Could not reach the room server'); return; }
      await sleep(700);   // let the list of players in this room arrive, then make sure no one else holds this code
      if (this.destroyed) return;
      const st = this._ch.presenceState();
      // Another host with the same code shares our presence key, so count every host entry in the room (ours is one)
      const hosts = Object.keys(st).reduce((n, k) => n + (st[k] || []).filter((m) => m.role === 'host').length, 0);
      const taken = hosts > 1;
      if (taken) { this._fail('unavailable-id', 'Room code already in use'); return; }
      this.open = true;
      this.emit('open', this.id);
    }

    // Guest: join the room and ask the host to open a connection
    connect(hostId) {
      const conn = new RTConn(this, hostId);
      this._conns.set(hostId, conn);
      this._clientConnect(conn, hostId);
      return conn;
    }

    async _clientConnect(conn, hostId) {
      this._code = String(hostId).split('-').pop();
      try {
        await this._subscribe(this._code);
        await this._ch.track({ role: 'guest' });
      } catch (e) { this._fail('network', 'Could not reach the room server'); return; }
      // Ask the host right away and keep asking (the first message of a fresh connection can be lost, and our own view of
      // who is in the room can be late). The host's answer opens the connection; only if nobody answers for ~20 s is the room "not found".
      const until = Date.now() + 20000;
      let sent = 0;
      while (!this.destroyed && !conn._closed && !conn.open && Date.now() < until) {
        if (sent === 0 || Date.now() - sent >= 1500) { sent = Date.now(); this._send(hostId, 'conn'); }
        await sleep(250);
      }
      if (this.destroyed || conn._closed || conn.open) return;
      this._fail('peer-unavailable', 'Could not connect to peer ' + hostId);
    }

    _hostHere(hostId) {
      const st = this._ch ? this._ch.presenceState() : {};
      return !!(st[hostId] && st[hostId].some((m) => m.role === 'host'));
    }

    _raw(msg) {
      if (!this._ch) return;
      try {
        const p = this._ch.send({ type: 'broadcast', event: 'm', payload: msg });
        if (p && p.catch) p.catch(() => {});
      } catch (_) {}
    }

    // Queue a message. If the newest queued message is the same kind of snapshot (same key, same receivers) it is replaced:
    // only the latest state matters, so a burst of state updates collapses into one.
    _enqueue(msg, key) {
      const q = this._q, last = q[q.length - 1];
      if (key && last && last.key === key && JSON.stringify(last.msg.t) === JSON.stringify(msg.t)) { last.msg = msg; return; }
      if (q.length >= MAX_QUEUE) q.shift();
      q.push({ msg: msg, key: key });
      this._pump();
    }

    _pump() {
      if (this._qTimer) return;
      const step = () => {
        this._qTimer = null;
        if (this.destroyed || !this._ch) { this._q.length = 0; return; }
        const wait = this._lastSend + MIN_GAP_MS - Date.now();
        if (wait > 0) { this._qTimer = setTimeout(step, wait); return; }
        const it = this._q.shift();
        if (!it) return;
        this._lastSend = Date.now();
        this._raw(it.msg);
        if (this._q.length) this._qTimer = setTimeout(step, MIN_GAP_MS);
      };
      step();
    }

    _send(to, kind, data, key) {
      if (!this._ch || this.destroyed) return;
      const msg = { f: this.id, t: to, k: kind, d: data };
      if (kind === 'bye') this._raw(msg);   // goodbyes go out at once
      else this._enqueue(msg, key);
    }

    // One message for several players (the host sending the same state to every guest). Counts as ONE message on the server.
    broadcast(ids, data, key) {
      if (!ids || !ids.length) return;
      this._send(ids.slice(), 'd', data, key);
    }

    _onMsg(m) {
      if (this.destroyed || !m) return;
      if (Array.isArray(m.t) ? m.t.indexOf(this.id) === -1 : m.t !== this.id) return;
      if (this._isHost && m.k === 'conn') {
        const known = this._conns.get(m.f);
        if (known) { this._send(m.f, 'ack'); return; }
        if (this._conns.size >= MAX_CONNS || typeof m.f !== 'string' || m.f.length > 40) return;
        const c = new RTConn(this, m.f);
        this._conns.set(m.f, c);
        this.emit('connection', c);
        setTimeout(() => { this._send(m.f, 'ack'); c._openNow(); }, 0);   // ack first, so anything sent on open (e.g. "room is full") arrives after it
        return;
      }
      const c = this._conns.get(m.f);
      if (!c) return;
      if (m.k === 'ack' && !this._isHost) c._openNow();
      else if (m.k === 'd') { if (c.open) c.emit('data', m.d); }
      else if (m.k === 'bye') c._finish();
    }

    // A player that vanishes without saying goodbye (closed laptop, lost signal) is dropped after a short grace period
    _onLeave(key) {
      if (this.destroyed || !key || key === this.id || !this._conns.has(key)) return;
      clearTimeout(this._grace[key]);
      this._grace[key] = setTimeout(() => {
        delete this._grace[key];
        if (this.destroyed) return;
        const st = this._ch ? this._ch.presenceState() : {};
        if (st[key] && st[key].length) return;   // they came back
        const c = this._conns.get(key);
        if (c) c._finish();
      }, 6000);
    }
    _onJoin(key) {
      if (key && this._grace[key]) { clearTimeout(this._grace[key]); delete this._grace[key]; }
    }

    reconnect() {}   // supabase-js reconnects the socket by itself

    destroy() {
      if (this.destroyed) return;
      if (this._q.length > 4) this._q.splice(0, this._q.length - 4);   // on the way out only the newest few queued messages matter
      this._q.forEach((it) => this._raw(it.msg));
      this._q.length = 0;
      Array.from(this._conns.values()).forEach((c) => c.close());   // tells the others goodbye
      this.destroyed = true;
      this.open = false;
      clearTimeout(this._qTimer);
      live.delete(this);
      Object.keys(this._grace).forEach((k) => clearTimeout(this._grace[k]));
      const ch = this._ch, sbc = this._sb;
      this._ch = null;
      if (ch) setTimeout(() => { try { ch.untrack(); } catch (_) {} dropChannel(sbc, ch); }, 400);
      this.emit('close');
    }
  }

  // Leaving the page: say goodbye so the others do not wait for a timeout
  window.addEventListener('pagehide', () => { Array.from(live).forEach((p) => { try { p.destroy(); } catch (_) {} }); });

  // Connection check used by the Host / Join screens: finds the fastest region, then joins a throw-away channel there
  async function test(timeoutMs) {
    const t0 = performance.now();
    let rid = null;
    try { rid = await pickRegion(); } catch (_) {}
    if (!rid) return { host: 'Supabase Realtime', ok: false, ms: Math.round(performance.now() - t0), why: 'unreachable' };
    const r = regionById(rid), sbc = client(rid);
    const label = 'Supabase Realtime' + (RT_REGIONS.length > 1 ? ' (' + r.label + ')' : '');
    return new Promise((resolve) => {
      let done = false, ch = null;
      const finish = (ok, why) => {
        if (done) return; done = true;
        if (ch) dropChannel(sbc, ch);
        const probed = window.RT.lastProbe[rid];
        resolve({ host: label, ok: ok, ms: Math.round(RT_REGIONS.length > 1 && probed ? probed : performance.now() - t0), why: why });
      };
      try {
        ch = sbc.channel('qcr-test-' + rand());
        ch.subscribe((st) => {
          if (st === 'SUBSCRIBED') finish(true);
          else if (st === 'CHANNEL_ERROR' || st === 'TIMED_OUT' || st === 'CLOSED') finish(false, 'unreachable');
        });
      } catch (e) { finish(false, 'blocked'); return; }
      setTimeout(() => finish(false, 'timeout'), timeoutMs || 8000);
    });
  }

  window.RT.Peer = RTPeer;
  window.RT.test = test;
  window.RT.pickRegion = pickRegion;
  // Best reachable region that is not in `exclude` (regions a host already tried and could not open a room on)
  window.RT.rank = async (exclude) => {
    const skip = exclude || [];
    if (!skip.length) return pickRegion();
    try { await pickRegion(); } catch (_) {}
    const ids = RT_REGIONS.map((r) => r.id).filter((id) => skip.indexOf(id) < 0 && window.RT.lastProbe[id] != null);
    ids.sort((a, b) => window.RT.lastProbe[a] - window.RT.lastProbe[b]);
    return ids[0] || null;
  };
})();
