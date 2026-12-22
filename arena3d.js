// arena3d.js - 3D layer for Read Mind and Win: Number Duel (Three.js r128)
// Reads game globals (gameConfig, gameState, currentTensionValue) and never writes to them.
// If Three.js or WebGL is unavailable, it exits silently and the 2D game is untouched.
(function () {
  'use strict';
  if (!window.THREE) return;
  const T = THREE;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const mobile = innerWidth < 760;
  const bgCanvas = document.getElementById('bg3d');
  const stCanvas = document.getElementById('stage3d');
  if (!bgCanvas || !stCanvas) return;

  let bg, st;
  try {
    bg = new T.WebGLRenderer({ canvas: bgCanvas, antialias: !mobile, alpha: true });
    st = new T.WebGLRenderer({ canvas: stCanvas, antialias: !mobile, alpha: true });
  } catch (e) { console.warn('3D disabled:', e); return; }
  const dpr = mobile ? 1 : Math.min(devicePixelRatio || 1, 2);   // phones: render at 1x (much lighter on the GPU)
  bg.setPixelRatio(dpr); st.setPixelRatio(dpr);
  document.body.classList.add('fx3d');

  const THEME = { green: 0x39ff14, cyan: 0x00e5ff, purple: 0x9333ea, orange: 0xff4c29, red: 0xff073a, gold: 0xffd700 };
  const cCalm = new T.Color(0x00e5ff), cHot = new T.Color(0xff073a), cWin = new T.Color(0x39ff14);
  const cur = new T.Color(0x00e5ff), tmp = new T.Color(), white = new T.Color(0xffffff);
  const DEF_EQ = { halo: 'spin', burst: 'sparks' };
  const eq = (n) => (window.Coins && window.Coins.equipped(n)) || DEF_EQ; // equipped cosmetics from coins.js

  const glowTex = (() => {
    const c = document.createElement('canvas'); c.width = c.height = 128;
    const g = c.getContext('2d'), r = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(0.25, 'rgba(255,255,255,.35)'); r.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = r; g.fillRect(0, 0, 128, 128);
    return new T.CanvasTexture(c);
  })();

  /* ---------------- Background: the reactor core ---------------- */
  const bgScene = new T.Scene();
  const bgCam = new T.PerspectiveCamera(60, 1, 0.1, 400);
  const core = new T.Group(); bgScene.add(core);

  const lineMat = (o) => new T.LineBasicMaterial({ color: 0x00e5ff, transparent: true, opacity: o });
  const shell = new T.LineSegments(new T.WireframeGeometry(new T.IcosahedronGeometry(5, 1)), lineMat(0.55));
  const shell2 = new T.LineSegments(new T.WireframeGeometry(new T.IcosahedronGeometry(7.2, 0)), lineMat(0.25));
  const nucleus = new T.Mesh(new T.SphereGeometry(2.1, 32, 32), new T.MeshBasicMaterial({ color: 0xffffff }));
  const glow = new T.Sprite(new T.SpriteMaterial({ map: glowTex, color: 0x00e5ff, blending: T.AdditiveBlending, transparent: true, depthWrite: false }));
  glow.scale.set(28, 28, 1);
  core.add(shell, shell2, nucleus, glow);

  const rings = [0, 1, 2].map((i) => {
    const m = new T.Mesh(new T.TorusGeometry(9 + i * 2.2, 0.05, 8, 160), new T.MeshBasicMaterial({ color: 0x00e5ff, transparent: true, opacity: 0.6 }));
    m.rotation.set(0.4 + i, i * 0.7, 0); core.add(m); return m;
  });

  const shock = new T.Mesh(new T.RingGeometry(0.96, 1, 96), new T.MeshBasicMaterial({ color: 0x00e5ff, transparent: true, opacity: 0, side: T.DoubleSide, blending: T.AdditiveBlending, depthWrite: false }));
  shock.rotation.x = Math.PI / 2.4; core.add(shock);
  let shockT = 1, kick = 0;

  let burstAt = 0;
  const N = mobile ? 700 : 1800, sPos = new Float32Array(N * 3), sCol = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) {
    const r = 14 + Math.random() * 90, a = Math.random() * 6.283, b = Math.acos(2 * Math.random() - 1);
    sPos.set([r * Math.sin(b) * Math.cos(a), r * Math.sin(b) * Math.sin(a), r * Math.cos(b)], i * 3);
    const c = new T.Color().setHSL(0.5 + Math.random() * 0.18, 1, 0.6); sCol.set([c.r, c.g, c.b], i * 3);
  }
  const sGeo = new T.BufferGeometry();
  sGeo.setAttribute('position', new T.BufferAttribute(sPos, 3));
  sGeo.setAttribute('color', new T.BufferAttribute(sCol, 3));
  const stars = new T.Points(sGeo, new T.PointsMaterial({ size: 0.35, vertexColors: true, transparent: true, opacity: 0.9, blending: T.AdditiveBlending, depthWrite: false }));
  bgScene.add(stars);

  const GRID_STEP = 200 / 75;
  const grid = new T.GridHelper(200, 75, 0x00e5ff, 0x0b3a52);
  grid.position.y = -16; grid.material.transparent = true; grid.material.opacity = 0.35;
  bgScene.add(grid);

  /* ---------------- Stage: 3D plasma tubes (pixel-space, aligned to DOM) ---------------- */
  const stScene = new T.Scene();
  const stCam = new T.PerspectiveCamera(30, 1, 1, 6000);
  stScene.add(new T.AmbientLight(0xffffff, 0.55));
  const key = new T.DirectionalLight(0xffffff, 0.9); key.position.set(-300, 500, 600); stScene.add(key);
  const rim = new T.PointLight(0x00e5ff, 1.2, 1800); rim.position.set(400, -200, 300); stScene.add(rim);

  const cylOpen = new T.CylinderGeometry(1, 1, 1, 40, 1, true);
  const cylSolid = new T.CylinderGeometry(1, 1, 1, 40, 1, false);
  const fluidGeo = new T.CylinderGeometry(1, 1, 1, 40, 1, false); fluidGeo.translate(0, 0.5, 0);
  const discGeo = new T.CircleGeometry(1, 40); discGeo.rotateX(-Math.PI / 2);
  const torusGeo = new T.TorusGeometry(1, 0.035, 8, 64); torusGeo.rotateX(Math.PI / 2);
  const orbGeo = new T.SphereGeometry(1, 24, 24);
  const NB = 14;

  const tubes = new Map();
  function makeTube() {
    const g = new T.Group();
    const glass = new T.Mesh(cylOpen, new T.MeshPhongMaterial({ color: 0x9fe8ff, transparent: true, opacity: 0.16, shininess: 140, specular: 0xffffff, side: T.DoubleSide, depthWrite: false }));
    glass.renderOrder = 3;
    const fluid = new T.Mesh(fluidGeo, new T.MeshPhongMaterial({ color: 0x39ff14, emissive: 0x39ff14, emissiveIntensity: 0.55, transparent: true, opacity: 0.88, shininess: 90 }));
    const disc = new T.Mesh(discGeo, new T.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9 }));
    const capMat = new T.MeshPhongMaterial({ color: 0x232a3b, shininess: 90, specular: 0x88aaff });
    const capT = new T.Mesh(cylSolid, capMat), capB = new T.Mesh(cylSolid, capMat);
    const halo = new T.Mesh(torusGeo, new T.MeshBasicMaterial({ color: 0x39ff14, transparent: true, opacity: 0, blending: T.AdditiveBlending, depthWrite: false }));
    const halo2 = new T.Mesh(torusGeo, new T.MeshBasicMaterial({ color: 0x7dffb0, transparent: true, opacity: 0, blending: T.AdditiveBlending, depthWrite: false }));
    const orb = new T.Mesh(orbGeo, new T.MeshBasicMaterial({ color: 0x39ff14 }));
    const orbGlow = new T.Sprite(new T.SpriteMaterial({ map: glowTex, color: 0x39ff14, blending: T.AdditiveBlending, transparent: true, depthWrite: false }));
    const bub = new Float32Array(NB * 3);
    const seeds = Array.from({ length: NB }, () => ({ p: Math.random(), s: 0.15 + Math.random() * 0.35, a: Math.random() * 6.28 }));
    const bGeo = new T.BufferGeometry(); bGeo.setAttribute('position', new T.BufferAttribute(bub, 3));
    const bubbles = new T.Points(bGeo, new T.PointsMaterial({ color: 0xffffff, size: 4, sizeAttenuation: false, transparent: true, opacity: 0.7, blending: T.AdditiveBlending, depthWrite: false }));
    bubbles.frustumCulled = false;
    g.add(fluid, disc, bubbles, orb, orbGlow, halo, halo2, capT, capB, glass);
    stScene.add(g);
    return { g, glass, fluid, disc, capT, capB, halo, halo2, orb, orbGlow, bubbles, bub, seeds, frac: 0, dead: false, won: false, wrap: null, color: new T.Color(0x39ff14), rx: 0, ry: 0 };
  }

  /* ---------------- Particle bursts (meltdowns, round wins) ---------------- */
  const starTex = (() => {
    const c = document.createElement('canvas'); c.width = c.height = 64;
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.beginPath();
    for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + i * Math.PI / 5, r = i % 2 ? 12 : 30; g.lineTo(32 + Math.cos(a) * r, 32 + Math.sin(a) * r); }
    g.closePath(); g.fill();
    return new T.CanvasTexture(c);
  })();
  const paperTex = (() => {
    const c = document.createElement('canvas'); c.width = c.height = 16;
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(2, 5, 12, 6);
    return new T.CanvasTexture(c);
  })();

  function makePool(max, size, map, grav, fade) {
    const P = { max, grav, fade, i: 0, pos: new Float32Array(max * 3), col: new Float32Array(max * 3), vel: new Float32Array(max * 3), life: new Float32Array(max) };
    for (let k = 0; k < max; k++) P.pos[k * 3 + 1] = -99999;
    const geo = new T.BufferGeometry();
    geo.setAttribute('position', new T.BufferAttribute(P.pos, 3));
    geo.setAttribute('color', new T.BufferAttribute(P.col, 3));
    P.geo = geo;
    P.pts = new T.Points(geo, new T.PointsMaterial({ size, map, sizeAttenuation: false, vertexColors: true, transparent: true, blending: T.AdditiveBlending, depthWrite: false }));
    P.pts.frustumCulled = false; stScene.add(P.pts);
    return P;
  }
  const dots = makePool(600, 8, glowTex, 220, 1.6);    // sparks, flame embers
  const bolts = makePool(260, 6, glowTex, 0, 5);       // lightning (short-lived)
  const starPool = makePool(200, 16, starTex, 120, 1.1);
  const confetti = makePool(320, 9, paperTex, 520, 0.7);

  function put(P, x, y, c, vx, vy, vz, life) {
    const i = P.i++ % P.max, j = i * 3;
    P.pos[j] = x; P.pos[j + 1] = y; P.pos[j + 2] = 0;
    P.vel[j] = vx; P.vel[j + 1] = vy; P.vel[j + 2] = vz;
    P.col[j] = c.r; P.col[j + 1] = c.g; P.col[j + 2] = c.b;
    P.life[i] = life;
  }
  const pc = new T.Color();
  function spawnBurst(x, y, hex, n, style) {
    burstAt = performance.now();
    const c = new T.Color(hex);
    if (style === 'confetti') {
      for (let k = 0; k < n; k++) {
        const a = Math.random() * 6.283, s = 100 + Math.random() * 420;
        pc.setHSL(Math.random(), 1, 0.6);
        put(confetti, x, y, pc, Math.cos(a) * s, Math.sin(a) * s + 260, (Math.random() - 0.5) * 200, 1 + Math.random() * 1.2);
      }
    } else if (style === 'stars') {
      for (let k = 0; k < Math.ceil(n / 3); k++) {
        const a = Math.random() * 6.283, s = 90 + Math.random() * 320;
        pc.copy(c).lerp(white, 0.5);
        put(starPool, x, y, pc, Math.cos(a) * s, Math.sin(a) * s + 60, 0, 0.8 + Math.random() * 0.8);
      }
    } else if (style === 'lightning') {
      for (let b = 0; b < 8; b++) {
        const a = Math.random() * 6.283, len = 70 + Math.random() * 130, dx = Math.cos(a), dy = Math.sin(a);
        for (let k = 0; k <= 14; k++) {
          const f = k / 14, jit = (Math.random() - 0.5) * 18;
          pc.copy(c).lerp(white, 0.7);
          put(bolts, x + dx * len * f - dy * jit, y + dy * len * f + dx * jit, pc, dx * 25, dy * 25, 0, 0.25 + Math.random() * 0.2);
        }
      }
    } else {
      for (let k = 0; k < n; k++) {
        const a = Math.random() * 6.283, s = 80 + Math.random() * 380;
        put(dots, x, y, c, Math.cos(a) * s, Math.sin(a) * s + 80, (Math.random() - 0.5) * 200, 0.6 + Math.random() * 0.9);
      }
    }
  }
  function ember(x, y, hex) {
    pc.setHex(hex);
    put(dots, x, y, pc, (Math.random() - 0.5) * 60, 60 + Math.random() * 90, 0, 0.5 + Math.random() * 0.4);
  }
  function stepPool(P, dt) {
    const drag = Math.pow(0.05, dt), f = 1 - dt * P.fade;
    for (let i = 0; i < P.max; i++) {
      if (P.life[i] <= 0) continue;
      P.life[i] -= dt;
      const j = i * 3;
      P.vel[j] *= drag; P.vel[j + 1] = P.vel[j + 1] * drag - P.grav * dt; P.vel[j + 2] *= drag;
      P.pos[j] += P.vel[j] * dt; P.pos[j + 1] += P.vel[j + 1] * dt; P.pos[j + 2] += P.vel[j + 2] * dt;
      P.col[j] *= f; P.col[j + 1] *= f; P.col[j + 2] *= f;
      if (P.life[i] <= 0) P.pos[j + 1] = -99999;
    }
    P.geo.attributes.position.needsUpdate = true; P.geo.attributes.color.needsUpdate = true;
  }

  /* ---------------- Per-frame sync of tubes with the DOM ---------------- */
  let W = 0, H = 0, smx = 0, smy = 0;
  function resize() {
    W = innerWidth; H = innerHeight;
    bg.setSize(W, H, false); st.setSize(W, H, false);
    bgCam.aspect = W / H; bgCam.updateProjectionMatrix();
    stCam.aspect = W / H; stCam.position.z = (H / 2) / Math.tan(T.MathUtils.degToRad(15)); stCam.updateProjectionMatrix();
  }

  function syncTubes(t, dt, tension) {
    const players = (typeof gameConfig !== 'undefined' && gameConfig.players) || [];
    const arena = document.body.classList.contains('arena-active');
    const seen = new Set();
    if (arena) players.forEach((p) => {
      const wrap = document.querySelector('#player-card-' + p.id + ' .plasma-tube-wrapper');
      if (!wrap) return;
      const rc = wrap.getBoundingClientRect();
      if (rc.width < 5) return;
      seen.add(p.id);
      let tb = tubes.get(p.id); if (!tb) { tb = makeTube(); tubes.set(p.id, tb); }
      const target = p.isAlive ? Math.max(0, Math.min(1, -p.stability / 10)) : 1;
      if (tb.wrap !== wrap) { tb.wrap = wrap; tb.frac = target; tb.dead = !p.isAlive; tb.won = false; }
      const r = rc.width / 2, h = rc.height;
      const x = rc.left + r - W / 2, y = H / 2 - (rc.top + h / 2);

      // pose: follows the pointer, idles with a slow sway
      tb.ry += ((smx * 0.7 + Math.sin(t * 0.6 + p.id) * 0.25) - tb.ry) * Math.min(1, dt * 4);
      tb.rx += ((-smy * 0.18) - tb.rx) * Math.min(1, dt * 4);
      tb.g.rotation.set(tb.rx, tb.ry, 0);
      const danger = p.isAlive && p.stability <= -7;
      tb.g.position.set(x + (danger && !reduce ? Math.sin(t * 70) * 1.4 : 0), y, 0);

      // color: theme -> danger -> meltdown
      tmp.setHex(THEME[p.theme] || THEME.green);
      if (!p.isAlive) tmp.setHex(0xff073a);
      else if (p.stability <= -7) tmp.lerp(cHot, Math.min(1, (-p.stability - 6) / 4));
      tb.color.lerp(tmp, Math.min(1, dt * 6));

      tb.frac += (target - tb.frac) * Math.min(1, dt * 3);
      const fh = Math.max(tb.frac * h, 1.5) * 0.98;
      const fr = r * 0.92;
      tb.glass.scale.set(r, h, r);
      tb.capT.scale.set(r * 1.12, 12, r * 1.12); tb.capT.position.y = h / 2 + 3;
      tb.capB.scale.set(r * 1.12, 12, r * 1.12); tb.capB.position.y = -h / 2 - 3;
      tb.fluid.scale.set(fr, fh, fr); tb.fluid.position.y = -h / 2;
      tb.fluid.material.color.copy(tb.color); tb.fluid.material.emissive.copy(tb.color);
      tb.fluid.material.emissiveIntensity = 0.5 + (p.isAlive ? 0 : 0.35 * (0.5 + 0.5 * Math.sin(t * 18)));
      tb.disc.visible = fh > 3; tb.disc.scale.set(fr, 1, fr); tb.disc.position.y = -h / 2 + fh;
      tb.disc.material.color.copy(tb.color).lerp(white, 0.6);

      // floating core ember so empty tubes still look alive
      const orbY = Math.min(h / 2 - r * 0.6, -h / 2 + Math.max(fh, r * 0.7) + Math.sin(t * 2 + p.id) * r * 0.18);
      tb.orb.scale.setScalar(r * 0.34); tb.orb.position.y = orbY; tb.orb.material.color.copy(tb.color).lerp(white, 0.35);
      tb.orbGlow.scale.setScalar(r * 4); tb.orbGlow.position.y = orbY; tb.orbGlow.material.color.copy(tb.color);
      tb.orb.visible = tb.orbGlow.visible = p.isAlive;

      // bubbles
      const pos = tb.bub;
      tb.bubbles.visible = fh > 6;
      for (let i = 0; i < NB; i++) {
        const s = tb.seeds[i], u = (s.p + t * s.s * (1 + tension * 2)) % 1;
        pos[i * 3] = Math.cos(s.a + t * 1.5) * r * 0.55 * (0.4 + u * 0.6);
        pos[i * 3 + 1] = -h / 2 + u * fh;
        pos[i * 3 + 2] = Math.sin(s.a + t * 1.5) * r * 0.55 * (0.4 + u * 0.6);
      }
      tb.bubbles.geometry.attributes.position.needsUpdate = true;

      // round winner halo
      const badge = document.getElementById('node-val-' + p.id);
      const won = !!(badge && badge.classList.contains('winner'));
      const cos = eq(p.name), hs = cos.halo, bs = cos.burst;
      if (won && !tb.won) spawnBurst(x, y + h / 2, 0x39ff14, 70, bs);
      tb.won = won;
      const topY = -h / 2 + fh;
      tb.halo.material.color.setHex(hs === 'flame' ? 0xff7a1a : 0x39ff14);
      tb.halo.material.opacity += ((won ? 0.9 : 0) - tb.halo.material.opacity) * Math.min(1, dt * 6);
      tb.halo.scale.setScalar(r * (1.5 + 0.12 * Math.sin(t * (hs === 'flame' ? 11 : 6))));
      tb.halo.position.y = topY; tb.halo.rotation.y += dt * 2;
      tb.halo2.material.color.setHex(hs === 'flame' ? 0xffd23f : 0x7dffb0);
      tb.halo2.material.opacity += ((won && (hs === 'double' || hs === 'flame') ? 0.7 : 0) - tb.halo2.material.opacity) * Math.min(1, dt * 6);
      tb.halo2.scale.setScalar(r * (hs === 'flame' ? 1.25 : 1.95 + 0.1 * Math.sin(t * 5)));
      tb.halo2.position.y = topY; tb.halo2.rotation.y -= dt * 3; tb.halo2.rotation.x = 0.45 + Math.sin(t * 3) * 0.1;
      if (won && hs === 'flame' && !reduce) {
        const a = t * 7 + p.id; ember(x + Math.cos(a) * r * 1.5, y + topY, 0xff7a1a);
      }

      // meltdown moment
      if (!p.isAlive && !tb.dead) { tb.dead = true; spawnBurst(x, y, 0xff073a, 220, bs); spawnBurst(x, y, 0xffb703, 80, bs); kick = 1; shockT = 0; }
      if (p.isAlive) tb.dead = false;
    });
    tubes.forEach((tb, id) => { if (!seen.has(id)) { stScene.remove(tb.g); tubes.delete(id); } });
  }

  /* ---------------- Main loop ---------------- */
  addEventListener('pointermove', (e) => { smx = e.clientX / innerWidth * 2 - 1; smy = e.clientY / innerHeight * 2 - 1; }, { passive: true });
  document.addEventListener('click', (e) => { if (e.target.closest && e.target.closest('.btn')) { kick = Math.max(kick, 0.5); shockT = 0; } });
  addEventListener('resize', resize); resize();

  const root = document.documentElement.style;
  // Phones: while the page is scrolling, redraw the tubes at once so they stay on their cards,
  // and pause the heavy background so scrolling stays smooth.
  let scrollUntil = 0, lastT = 0, frameN = 0, stIdle = false;
  addEventListener('scroll', () => {
    scrollUntil = performance.now() + 160;
    if (!mobile) return;
    if (tubes.size === 0) return;
    syncTubes(lastT, 0, tensionS);
    st.render(stScene, stCam);
  }, { passive: true });

  let last = performance.now(), t0 = last, intro = 0, arenaMix = 0, tensionS = 0.1, lastPhase = null, mx = 0, my = 0;

  function frame(now) {
    requestAnimationFrame(frame);
    if (document.hidden) { last = now; return; }
    // Keep the 3D layers matched to the real screen size (phones change size while loading, rotating or when browser bars move)
    if (innerWidth !== W || innerHeight !== H) resize();
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    const t = (now - t0) / 1000; lastT = t; frameN++;
    const cls = document.body.classList;
    const inArena = cls.contains('arena-active'), inWin = cls.contains('victory-active');

    mx += (smx - mx) * Math.min(1, dt * 3); my += (smy - my) * Math.min(1, dt * 3);
    arenaMix += ((inArena ? 1 : 0) - arenaMix) * Math.min(1, dt * 2.5);
    intro = Math.min(1, intro + dt / (reduce ? 0.01 : 2.6));
    const ie = 1 - Math.pow(1 - intro, 3);
    const tension = typeof currentTensionValue === 'number' ? currentTensionValue : 0.1;
    tensionS += (tension - tensionS) * Math.min(1, dt * 2);

    const phase = typeof gameState !== 'undefined' ? gameState.phase : null;
    if (phase !== lastPhase) { if (lastPhase !== null && !(window.qcQuiet && performance.now() < window.qcQuiet)) { kick = Math.max(kick, 0.8); shockT = 0; } lastPhase = phase; }
    kick = Math.max(0, kick - dt * 1.6);

    // colour of the whole reactor follows tension; victory turns it green
    const rcol = window.Coins ? window.Coins.reactorColor() : 0x00e5ff;
    if (rcol === 'rainbow') cCalm.setHSL((t * 0.06) % 1, 1, 0.55); else cCalm.setHex(rcol);
    tmp.copy(cCalm).lerp(cHot, Math.min(1, tensionS * 1.15));
    cur.lerp(inWin ? cWin : tmp, Math.min(1, dt * 3));
    shell.material.color.copy(cur); shell2.material.color.copy(cur);
    glow.material.color.copy(cur); shock.material.color.copy(cur);
    rings.forEach((m) => m.material.color.copy(cur));
    rim.color.copy(cur);
    nucleus.material.color.copy(cur).lerp(white, 0.6);
    const dim = 1 - 0.5 * arenaMix;
    shell.material.opacity = 0.55 * dim; shell2.material.opacity = 0.25 * dim;
    glow.material.opacity = (0.55 + tensionS * 0.45) * (1 - 0.3 * arenaMix);

    const speed = (0.15 + tensionS * 1.2 + kick * 2) * (reduce ? 0.2 : 1);
    shell.rotation.y += dt * speed; shell.rotation.x += dt * speed * 0.6;
    shell2.rotation.y -= dt * speed * 0.8; shell2.rotation.z += dt * speed * 0.4;
    rings.forEach((m, i) => { m.rotation.z += dt * speed * (0.6 + i * 0.4) * (i % 2 ? -1 : 1); m.rotation.x += dt * speed * 0.15; });
    const pulse = 1 + kick * 0.25 + Math.sin(t * (2 + tensionS * 8)) * 0.03 * (1 + tensionS * 2);
    core.scale.setScalar(pulse * ie * (1 - 0.2 * arenaMix));
    core.position.set(24 * arenaMix, 6 + 2 * arenaMix, -25 * arenaMix);

    if (shockT < 1) { shockT += dt * 0.9; shock.scale.setScalar(1 + shockT * 26); shock.material.opacity = (1 - shockT) * 0.8; }
    else shock.material.opacity = 0;

    stars.rotation.y += dt * (0.01 + tensionS * 0.05);
    grid.position.z = (t * (1.5 + tensionS * 5)) % GRID_STEP;

    // camera: cinematic fly-in on load, then pointer parallax and tension shake
    const jitter = !reduce && tensionS > 0.6 ? (tensionS - 0.6) * 0.5 : 0;
    bgCam.position.set(mx * 3 + (Math.random() - 0.5) * jitter, -my * 2 + (Math.random() - 0.5) * jitter, 30 + (1 - ie) * 60);
    bgCam.lookAt(0, 0, 0);
    // phones: background at half rate, and not at all while scrolling
    if (!mobile || (frameN % 2 === 0 && now > scrollUntil)) bg.render(bgScene, bgCam);

    // tilt vars for the CSS 3D title and setup card
    if (cls.contains('setup-active')) { root.setProperty('--rx', (-my * 3).toFixed(2) + 'deg'); root.setProperty('--ry', (mx * 5).toFixed(2) + 'deg'); }

    syncTubes(t, dt, tensionS);
    // Outside the arena (setup / results) there are no tubes: only draw the tube layer while there are tubes or a recent burst
    if (tubes.size === 0 && now - burstAt > 4000) {
      if (!stIdle) { st.clear(); stIdle = true; }
    } else {
      stIdle = false;
      stepPool(dots, dt); stepPool(bolts, dt); stepPool(starPool, dt); stepPool(confetti, dt);
      st.render(stScene, stCam);
    }
  }
  requestAnimationFrame(frame);

  window.Arena3D = { burst: spawnBurst };
})();
