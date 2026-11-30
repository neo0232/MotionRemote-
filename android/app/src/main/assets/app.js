(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const PORT = 8765;
  const app = $('app');

  // ---------------- configuración ----------------
  let cfg = {};
  try { cfg = JSON.parse(localStorage.getItem('mr.cfg') || '{}'); } catch (_) { cfg = {}; }
  const saveCfg = () => { try { localStorage.setItem('mr.cfg', JSON.stringify(cfg)); } catch (_) {} };
  const isRoku = () => cfg.type === 'roku';
  const hasCfg = () => !!(cfg.host && (cfg.type === 'roku' || cfg.pin));
  if (cfg.host && !cfg.type) cfg.type = 'pc';
  let devices = [];
  try { devices = JSON.parse(localStorage.getItem('mr.devices') || '[]'); } catch (_) { devices = []; }
  if (cfg.host && !devices.some((d) => d.host === cfg.host)) devices.push({ ...cfg });
  function rememberDevice(d) {
    devices = devices.filter((x) => x.host !== d.host); devices.unshift({ ...d });
    try { localStorage.setItem('mr.devices', JSON.stringify(devices.slice(0, 8))); } catch (_) {}
  }

  const haptic = (ms = 10) => { try { navigator.vibrate && navigator.vibrate(ms); } catch (_) {} };

  let toastT = 0;
  function toast(msg, err = false, ms = 2400) {
    const t = $('toast');
    t.textContent = msg; t.classList.toggle('err', err); t.classList.add('on');
    clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), ms);
  }

  async function req(host, path, params = {}, timeout = 2500) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeout);
    const qs = new URLSearchParams(params).toString();
    try {
      const r = await fetch(`http://${host}${path}${qs ? '?' + qs : ''}`, { signal: ctl.signal, cache: 'no-store' });
      const body = await r.json().catch(() => ({}));
      return { status: r.status, body };
    } finally { clearTimeout(timer); }
  }
  const api = (path, params = {}, timeout) => req(cfg.host, path, { ...params, k: cfg.pin }, timeout);

  // ---------------- puente nativo (HTTP sin CORS + SSDP) ----------------
  const hasNative = () => !!(window.Android && Android.request);
  const nativeCbs = {}; let nativeSeq = 0;
  window.__nativeCb = (id, status, body) => { const cb = nativeCbs[id]; if (cb) { delete nativeCbs[id]; cb({ status, body }); } };
  function nativeReq(method, url, timeout = 2500) {
    if (!hasNative()) {   // navegador de escritorio (pruebas): fetch normal
      const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), timeout);
      return fetch(url, { method, signal: ctl.signal, cache: 'no-store' })
        .then(async (r) => ({ status: r.status, body: await r.text() }))
        .catch(() => ({ status: 0, body: '' })).finally(() => clearTimeout(t));
    }
    return new Promise((res) => {
      const id = 'n' + (++nativeSeq); nativeCbs[id] = res;
      Android.request(id, method, url, '', timeout);
      setTimeout(() => { if (nativeCbs[id]) { delete nativeCbs[id]; res({ status: 0, body: '' }); } }, timeout + 1500);
    });
  }
  function nativeSsdp(st, timeout = 2600) {
    if (!(window.Android && Android.ssdp)) return Promise.resolve([]);
    return new Promise((res) => {
      const id = 's' + (++nativeSeq);
      nativeCbs[id] = (r) => { try { res(JSON.parse(r.body)); } catch (_) { res([]); } };
      Android.ssdp(id, st, timeout);
      setTimeout(() => { if (nativeCbs[id]) { delete nativeCbs[id]; res([]); } }, timeout + 2000);
    });
  }
  // ---------------- red actual: Wi-Fi / datos móviles / Tailscale ----------------
  function netNow() { try { return window.Android && Android.netInfo ? JSON.parse(Android.netInfo()) : {}; } catch (_) { return {}; } }
  let dataSaverOn = true;
  try { dataSaverOn = localStorage.getItem('mr.datasaver') !== '0'; } catch (_) {}
  const onMobileData = () => { const n = netNow(); return !!(n.cellular && !n.wifi) || (!!n.metered && !n.wifi); };
  const saving = () => dataSaverOn && onMobileData();
  const isTailscale = (h) => /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h || '') || /\.ts\.net/.test(h || '');
  const xml = (text) => new DOMParser().parseFromString(text || '<x/>', 'text/xml');
  const xtext = (doc, tag) => { const n = doc.getElementsByTagName(tag)[0]; return n ? n.textContent.trim() : ''; };

  // ---------------- Roku (ECP, puerto 8060) ----------------
  const ROKU_PORT = 8060;
  const ROKU_KEYS = {
    playpause: 'Play', next: 'Fwd', prev: 'Rev', seekback: 'InstantReplay', seekfwd: 'Right',
    volup: 'VolumeUp', voldown: 'VolumeDown', mute: 'VolumeMute', stop: 'Back',
    up: 'Up', down: 'Down', left: 'Left', right: 'Right', space: 'Select', esc: 'Back',
    select: 'Select', back: 'Back', home: 'Home', info: 'Info', search: 'Search',
    power: 'Power', poweroff: 'PowerOff', poweron: 'PowerOn', chup: 'ChannelUp', chdown: 'ChannelDown',
    backspace: 'Backspace', enter: 'Enter', lclick: 'Select', rclick: 'Back',
  };
  const ROKU_HELP = 'Activa en la TV: Configuración › Sistema › Configuración avanzada del sistema › Control por aplicaciones móviles › Habilitado';
  let rokuWarnAt = 0;
  async function ecp(path, method = 'POST', timeout = 2500) {
    const r = await nativeReq(method, `http://${cfg.host}${path}`, timeout);
    if (r.status === 401 || r.status === 403) {
      if (Date.now() - rokuWarnAt > 6000) { rokuWarnAt = Date.now(); toast(ROKU_HELP, true, 6500); }
    } else if (r.status === 0) setOnline(false);
    else if (!online) setOnline(true);
    return r;
  }
  const rokuKey = (k) => ecp('/keypress/' + k);
  const rokuLit = (ch) => ecp('/keypress/Lit_' + encodeURIComponent(ch));

  // ---------------- vistas + tab bar ----------------
  const views = MK.glassViews(app);
  const tabBtns = Array.from(document.querySelectorAll('#tabs .mk-tab'));
  const tabs = MK.tabbar($('tabs'), { variant: 'wave', onChange: (i, t) => { haptic(8); views.show(t.dataset.view); if (typeof screenOn !== 'undefined' && screenOn) { if (t.dataset.view === 'pad') setTimeout(startScreen, 50); else stopScreen(); } } });
  const goTo = (view) => { const i = tabBtns.findIndex((b) => b.dataset.view === view); if (i >= 0 && tabs.index !== i) tabs.select(i); };
  window.onBack = () => { const pv = document.querySelector('.view--pad'); if (pv.classList.contains('is-big')) { setBig(false); return true; } if (document.getElementById('kbar').classList.contains('is-open')) { closeKbar(); return true; } if (tabs.index !== 0) { goTo('player'); return true; } return false; };
  $('pcPill').addEventListener('click', () => goTo('connect'));

  // ---------------- conexión / estado ----------------
  let online = false;
  function setOnline(on, waiting = false) {
    online = on;
    $('dot').className = 'dot' + (on ? ' on' : waiting ? ' wait' : '');
    $('pcName').textContent = hasCfg() ? (cfg.name || cfg.host) + (on ? '' : waiting ? ' · conectando…' : ' · sin respuesta') : 'Sin conectar';
    $('pcPill').classList.toggle('is-tv', isRoku());
    $('badge').hidden = on;
  }

  async function send(a, extra = {}) {
    if (!hasCfg()) { toast('Conecta primero tu PC o TV', true); goTo('connect'); return null; }
    haptic();
    if (isRoku()) {
      if (a.startsWith('launch:')) { const r = await ecp('/launch/' + a.slice(7)); setTimeout(poll, 1200); return r; }
      if (a.startsWith('input:')) return ecp('/keypress/' + a.slice(6));
      const k = ROKU_KEYS[a];
      if (!k) { toast('No disponible en Roku', true); return null; }
      const r = await rokuKey(k); setTimeout(poll, 400); return r;
    }
    try {
      const r = await api('/cmd', { a, ...extra });
      if (r.status === 401) { toast('El PIN cambió, vuelve a conectar', true); goTo('connect'); }
      else if (r.status >= 400 && r.body.error) toast(r.body.error, true);
      else if (!online) setOnline(true);
      setTimeout(poll, 250);
      return r;
    } catch (_) { setOnline(false); toast('No llego al PC — ¿está abierto MediaRemote?', true); return null; }
  }

  // ---------------- reproductor ----------------
  const play = $('play');
  let ignorePlayUntil = 0, lastKey = '', prog = { pos: 0, dur: 0, playing: false, at: 0 };

  const liquidOrigin = (btn, e) => {
    const r = btn.getBoundingClientRect();
    btn.style.setProperty('--x', `${((e.clientX - r.left) / r.width) * 100}%`);
    btn.style.setProperty('--y', `${((e.clientY - r.top) / r.height) * 100}%`);
  };
  const jelly = (btn) => { btn.classList.remove('is-jelly'); void btn.offsetWidth; btn.classList.add('is-jelly'); };
  function setPlaying(p) {
    play.setAttribute('aria-pressed', String(p));
    app.classList.toggle('is-playing', p);
    prog.playing = p; prog.at = performance.now();
  }

  play.addEventListener('pointerdown', (e) => liquidOrigin(play, e));
  play.addEventListener('click', () => {
    setPlaying(play.getAttribute('aria-pressed') !== 'true');
    jelly(play); ignorePlayUntil = Date.now() + 1800;
    send('playpause');
  });

  document.querySelectorAll('[data-cmd]').forEach((b) => b.addEventListener('click', () => {
    const a = b.dataset.cmd;
    if (a === 'prev' || a === 'seekback') { b.classList.remove('nudge-l'); void b.offsetWidth; b.classList.add('nudge-l'); }
    if (a === 'next' || a === 'seekfwd') { b.classList.remove('nudge-r'); void b.offsetWidth; b.classList.add('nudge-r'); }
    if (a === 'mute') $('vol').classList.toggle('is-muted');
    send(a);
  }));

  const hashHue = (s) => { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h % 360; };
  const fmt = (s) => {
    s = Math.max(0, Math.floor(s || 0));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = String(s % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`;
  };

  function renderMeta(st) {
    const title = st.title || 'Nada sonando';
    const artist = [st.artist, st.album && st.album !== st.title ? st.album : ''].filter(Boolean).join(' · ') ||
      (st.title ? '' : (st.exactVolume === undefined ? 'Reproduce algo en tu PC' : 'Instala winsdk en el PC para ver el título'));
    const key = title + '|' + artist;
    if (key !== lastKey) {
      lastKey = key;
      $('title').textContent = title; $('artist').textContent = artist;
      const meta = document.querySelector('.meta'); meta.classList.remove('swap'); void meta.offsetWidth; meta.classList.add('swap');
      document.documentElement.style.setProperty('--hue', st.title ? hashHue(key) : 165);
    }
    $('appTag').textContent = st.app ? st.app.replace(/([a-z])([A-Z])/g, '$1 $2') : 'PC';
  }

  function tickProgress() {
    const { pos, dur, playing, at } = prog;
    const cur = Math.min(dur, pos + (playing ? (performance.now() - at) / 1000 : 0));
    if (dur > 0) {
      $('progFill').style.width = `${(cur / dur) * 100}%`;
      $('tPos').textContent = fmt(cur); $('tDur').textContent = fmt(dur);
    }
    requestAnimationFrame(tickProgress);
  }
  requestAnimationFrame(tickProgress);

  // ---------------- volumen ----------------
  const volCard = $('volVal').closest('.vol'); volCard.id = 'vol';
  let syncing = true, userVolAt = 0, sendT = 0, pendingVol = null;
  const slider = MK.slider($('volSlider'), {
    min: 0, max: 100, value: 50, trails: 2,
    onInput: (v) => {
      $('volVal').textContent = v + '%';
      if (syncing) return;
      userVolAt = Date.now(); pendingVol = v;
      if (!sendT) sendT = setTimeout(() => { sendT = 0; if (pendingVol !== null) { api('/cmd', { a: 'volset', v: pendingVol }).catch(() => {}); pendingVol = null; } }, 90);
    },
  });
  $('volSlider').addEventListener('pointerup', () => haptic(6));
  requestAnimationFrame(() => requestAnimationFrame(() => { syncing = false; }));

  function renderVolume(st) {
    const exact = st.volume !== null && st.volume !== undefined;
    volCard.classList.toggle('no-exact', !exact);
    $('volHint').hidden = exact || isRoku();
    if (st.muted !== null && st.muted !== undefined) volCard.classList.toggle('is-muted', !!st.muted);
    if (!exact) { $('volVal').textContent = st.muted ? 'Silencio' : '—'; return; }
    const grabbed = $('volSlider').classList.contains('is-grabbed');
    if (!grabbed && Date.now() - userVolAt > 900 && slider.value !== st.volume) {
      syncing = true; slider.setValue(st.volume); syncing = false;
    }
    if (!grabbed) $('volVal').textContent = st.muted ? 'Silencio' : st.volume + '%';
  }

  document.querySelectorAll('[data-hold]').forEach((b) => {
    let t1 = 0, t2 = 0;
    const step = () => {
      send(b.dataset.hold);
      if (!volCard.classList.contains('no-exact')) {
        userVolAt = Date.now(); syncing = true;
        slider.setValue(slider.value + (b.dataset.hold === 'volup' ? 2 : -2)); syncing = false;
      }
    };
    const stop = () => { clearTimeout(t1); clearInterval(t2); b.classList.remove('is-held'); };
    b.addEventListener('pointerdown', (e) => { e.preventDefault(); b.classList.add('is-held'); step(); t1 = setTimeout(() => { t2 = setInterval(step, 130); }, 420); });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => b.addEventListener(ev, stop));
    b.addEventListener('contextmenu', (e) => e.preventDefault());
  });

  // ---------------- atajos ----------------
  document.querySelectorAll('[data-key]').forEach((b) => {
    b.setAttribute('aria-pressed', 'false');
    b.addEventListener('pointerdown', (e) => liquidOrigin(b, e));
    b.addEventListener('click', () => {
      b.setAttribute('aria-pressed', 'true'); jelly(b);
      setTimeout(() => b.setAttribute('aria-pressed', 'false'), 420);
      send(b.dataset.key);
    });
  });


  // ---------------- cola de entrada (ratón / teclado) ----------------
  // Un solo envío en vuelo; los movimientos se acumulan en el último trabajo para no saturar la red.
  const jobs = []; let pumping = false, carryX = 0, carryY = 0, carrySX = 0, carrySY = 0;
  function enqueue(path, params) { jobs.push({ path, params }); pump(); }
  function enqueueAbs(ax, ay) {
    const last = jobs[jobs.length - 1];
    if (last && last.abs) { last.params.ax = ax; last.params.ay = ay; } else jobs.push({ path: '/m', abs: true, params: { ax, ay } });
    pump();
  }
  function enqueueMove(dx = 0, dy = 0, sx = 0, sy = 0) {
    const last = jobs[jobs.length - 1];
    if (last && last.path === '/m' && last.move) { last.dx += dx; last.dy += dy; last.sx += sx; last.sy += sy; }
    else jobs.push({ path: '/m', move: true, dx, dy, sx, sy });
    pump();
  }
  async function pump() {
    if (pumping || !hasCfg()) return;
    pumping = true;
    while (jobs.length) {
      const j = jobs.shift();
      if (isRoku()) { await rokuJob(j); continue; }
      let params = j.params;
      if (j.move) {
        const fx = j.dx + carryX, fy = j.dy + carryY, fsx = j.sx + carrySX, fsy = j.sy + carrySY;
        const ix = Math.trunc(fx), iy = Math.trunc(fy), isx = Math.trunc(fsx), isy = Math.trunc(fsy);
        carryX = fx - ix; carryY = fy - iy; carrySX = fsx - isx; carrySY = fsy - isy;
        if (!ix && !iy && !isx && !isy) continue;
        params = {}; if (ix) params.dx = ix; if (iy) params.dy = iy; if (isx) params.sx = isx; if (isy) params.sy = isy;
      }
      try {
        const r = await api(j.path, params, 1500);
        if (r.status === 401) { jobs.length = 0; toast('PIN incorrecto — vuelve a conectar', true); goTo('connect'); }
        else if (!online) setOnline(true);
      } catch (_) { setOnline(false); jobs.length = 0; }
    }
    pumping = false;
  }

  async function rokuJob(j) {
    if (j.path === 'key') return rokuKey(j.params.k);
    if (j.path === '/m' && j.params && j.params.b) { const k = ROKU_KEYS[j.params.b]; if (k) return rokuKey(k); return; }
    if (j.path === '/type') {
      const p = j.params || {};
      for (let i = 0; i < (+p.back || 0); i++) await rokuKey('Backspace');
      for (const ch of Array.from(p.t || '')) await rokuLit(ch);
      if (p.enter) await rokuKey('Enter');
    }
  }

  // ---------------- trackpad ----------------
  const pad = $('pad');
  const SENS = [0.9, 1.5, 2.4];
  let sens = SENS[1];
  try { sens = SENS[+(localStorage.getItem('mr.sens') ?? 1)] || sens; } catch (_) {}
  MK.segmented($('sensSeg'), { onChange: (label, b) => {
    const i = Array.from(b.parentNode.querySelectorAll('.mk-seg__btn')).indexOf(b);
    sens = SENS[i]; try { localStorage.setItem('mr.sens', i); } catch (_) {}
  } });
  try { const i = +(localStorage.getItem('mr.sens') ?? 1); document.querySelectorAll('#sensSeg .mk-seg__btn').forEach((b, j) => b.classList.toggle('is-active', j === i)); } catch (_) {}

  const fingers = new Map();
  let gesture = null; // { kind: 'move'|'scroll'|'drag', t0, maxPointers, travel }
  let lpTimer = 0, badgeT = 0;
  function badge(text) { const b = $('padBadge'); b.textContent = text; b.classList.add('on'); clearTimeout(badgeT); badgeT = setTimeout(() => b.classList.remove('on'), 900); }
  function ripple(x, y, right = false) {
    const r = document.createElement('span'); r.className = 'ripple' + (right ? ' r' : '');
    r.style.left = x + 'px'; r.style.top = y + 'px'; pad.appendChild(r); setTimeout(() => r.remove(), 600);
  }
  const local = (e) => { const b = pad.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };

  pad.addEventListener('pointerdown', (e) => {
    pad.setPointerCapture(e.pointerId);
    pad.classList.add('is-touched');
    const [x, y] = local(e);
    const dot = document.createElement('span'); dot.className = 'finger'; pad.appendChild(dot);
    dot.style.left = x + 'px'; dot.style.top = y + 'px'; requestAnimationFrame(() => dot.classList.add('on'));
    fingers.set(e.pointerId, { x, y, sx: x, sy: y, ox: x, oy: y, t: performance.now(), dot });
    if (!gesture) gesture = { kind: 'move', t0: performance.now(), maxPointers: 1, travel: 0 };
    gesture.maxPointers = Math.max(gesture.maxPointers, fingers.size);
    clearTimeout(lpTimer);
    if (isRoku()) { if (fingers.size > 1) gesture.kind = 'scroll'; return; }
    if (screenMode()) {
      if (fingers.size > 1) { gesture.kind = 'scroll'; return; }
      lpTimer = setTimeout(() => { if (gesture && gesture.travel < 10 && fingers.size === 1) { gesture.kind = 'lp'; haptic(16); const [ax, ay] = toScreen(x, y); enqueue('/m', { ax, ay, b: 'rclick' }); ripple(x, y, true); badge('Clic derecho'); } }, 500);
      return;
    }
    if (fingers.size === 1) {
      pad.classList.add('is-sinking');
      lpTimer = setTimeout(() => {           // "Sink, then lift": mantener = arrastrar
        if (gesture && gesture.travel < 10 && fingers.size === 1) {
          gesture.kind = 'drag'; pad.classList.remove('is-sinking'); pad.classList.add('is-dragging');
          haptic(18); badge('Arrastrando'); enqueue('/m', { b: 'ldown' });
        }
      }, 450);
    } else {
      pad.classList.remove('is-sinking');
      if (gesture.kind !== 'drag') gesture.kind = 'scroll';
    }
  });

  pad.addEventListener('pointermove', (e) => {
    const f = fingers.get(e.pointerId); if (!f || !gesture) return;
    const [x, y] = local(e);
    const dx = x - f.x, dy = y - f.y, now = performance.now(), dt = Math.max(1, now - f.t);
    f.x = x; f.y = y; f.t = now; f.dot.style.left = x + 'px'; f.dot.style.top = y + 'px';
    gesture.travel += Math.hypot(dx, dy);
    if (gesture.travel > 10) { clearTimeout(lpTimer); pad.classList.remove('is-sinking'); }
    if (isRoku()) {                      // deslizar = flechas del control remoto
      if (fingers.size > 1) return;
      const ox = x - f.ox, oy = y - f.oy, TH = 38 / Math.max(.7, sens / 1.5);
      if (Math.abs(ox) > TH || Math.abs(oy) > TH) {
        const dir = Math.abs(ox) > Math.abs(oy) ? (ox > 0 ? 'Right' : 'Left') : (oy > 0 ? 'Down' : 'Up');
        f.ox = x; f.oy = y; gesture.kind = 'swipe';
        enqueue('key', { k: dir }); haptic(5);
        badge({ Right: '→', Left: '←', Up: '↑', Down: '↓' }[dir]);
      }
      return;
    }
    if (screenMode() && gesture.kind !== 'scroll') {   // vista previa: el dedo apunta directo
      if (gesture.travel > 6 && gesture.kind !== 'lp') { const [ax, ay] = toScreen(x, y); enqueueAbs(ax, ay); }
      return;
    }
    if (gesture.kind === 'scroll') {
      if (fingers.size >= 2) enqueueMove(0, 0, -dx * 3 / fingers.size, dy * 4 / fingers.size);
      return;
    }
    const speed = Math.hypot(dx, dy) / dt;              // px/ms
    const accel = 1 + Math.min(speed * 0.9, 2.2);       // aceleración tipo trackpad
    enqueueMove(dx * sens * accel, dy * sens * accel);
  });

  function endFinger(e) {
    const f = fingers.get(e.pointerId); if (!f) return;
    f.dot.classList.remove('on'); setTimeout(() => f.dot.remove(), 300);
    fingers.delete(e.pointerId);
    if (fingers.size) return;
    clearTimeout(lpTimer); pad.classList.remove('is-sinking', 'is-touched');
    const g = gesture; gesture = null;
    if (!g) return;
    const quick = performance.now() - g.t0 < 260 && g.travel < 12;
    if (screenMode()) {
      if (quick && g.maxPointers >= 2) { enqueue('/m', { b: 'rclick' }); ripple(f.x, f.y, true); haptic(14); badge('Clic derecho'); }
      else if (g.kind !== 'lp' && g.kind !== 'scroll' && g.travel < 12) { const [ax, ay] = toScreen(f.x, f.y); enqueue('/m', { ax, ay, b: 'lclick' }); ripple(f.x, f.y); haptic(8); setTimeout(poll, 350); }
      return;
    }
    if (isRoku()) {
      if (quick && g.maxPointers >= 2) { enqueue('key', { k: 'Back' }); ripple(f.x, f.y, true); haptic(14); badge('Atrás'); }
      else if (g.kind !== 'swipe' && g.travel < 14) { enqueue('key', { k: 'Select' }); ripple(f.x, f.y); haptic(10); badge('OK'); }
      setTimeout(poll, 500);
      return;
    }
    if (g.kind === 'drag') { enqueue('/m', { b: 'lup' }); pad.classList.remove('is-dragging'); haptic(8); }
    else if (quick && g.maxPointers >= 2) { enqueue('/m', { b: 'rclick' }); ripple(f.x, f.y, true); haptic(14); badge('Clic derecho'); }
    else if (quick) { enqueue('/m', { b: 'lclick' }); ripple(f.x, f.y); haptic(8); setTimeout(poll, 350); }
  }
  ['pointerup', 'pointercancel'].forEach((ev) => pad.addEventListener(ev, endFinger));
  pad.addEventListener('contextmenu', (e) => e.preventDefault());

  document.querySelectorAll('[data-mouse]').forEach((b) => {
    const btn = b.dataset.mouse; let down = false;
    const up = () => { if (!down || isRoku()) return; down = false; b.classList.remove('is-down'); enqueue('/m', { b: btn + 'up' }); setTimeout(poll, 350); };
    b.addEventListener('pointerdown', (e) => {
      if (isRoku()) { e.preventDefault(); haptic(8); b.classList.add('is-down'); setTimeout(() => b.classList.remove('is-down'), 180); enqueue('key', { k: btn === 'l' ? 'Back' : 'Home' }); setTimeout(poll, 600); return; }
      e.preventDefault(); b.setPointerCapture(e.pointerId); down = true; b.classList.add('is-down'); haptic(8); enqueue('/m', { b: btn + 'down' }); });
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((ev) => b.addEventListener(ev, up));
    b.addEventListener('contextmenu', (e) => e.preventDefault());
  });
  $('dblClick').addEventListener('click', () => { haptic(); if (isRoku()) enqueue('key', { k: 'Info' }); else { enqueue('/m', { b: 'dblclick' }); setTimeout(poll, 350); } });
  $('searchKey').addEventListener('click', () => {
    haptic();
    if (isRoku()) { enqueue('key', { k: 'Search' }); setTimeout(() => openKbar(false), 500); }
    else { enqueue('/type', { t: '/' }); setTimeout(poll, 400); }
  });


  // ---------------- vista previa de pantalla (PC) ----------------
  const padView = document.querySelector('.view--pad');
  const screenImg = $('screenImg'), screenMsg = $('screenMsg');
  const RES = [960, 1280, 1920, 0];            // 540p · 720p · 1080p · nativa
  const QUAL = [72, 76, 82, 85];               // con red de sobra priorizamos nitidez
  const FPS = [30, 60];
  const canvas = $('screenCanvas'), ctx2d = canvas.getContext('2d', { alpha: false, desynchronized: true });
  let fpsIdx = 1, streamCtl = null, streamStats = { n: 0, bytes: 0, drop: 0, t: performance.now() };
  try { fpsIdx = +(localStorage.getItem('mr.fps') ?? 1) ? 1 : 0; } catch (_) {}
  document.querySelectorAll('#fpsSeg .mk-seg__btn').forEach((b, j) => b.classList.toggle('is-active', j === fpsIdx));
  let resIdx = 1, screenOn = false, frameLoop = false, frameUrl = '', fpsN = 0, fpsT = performance.now(), screenAspect = 16 / 9;
  try { resIdx = Math.min(3, Math.max(0, +(localStorage.getItem('mr.res2') ?? 1))); } catch (_) {}
  document.querySelectorAll('#resSeg .mk-seg__btn').forEach((b, j) => b.classList.toggle('is-active', j === resIdx));
  const modeSeg = MK.segmented($('modeSeg'), { onChange: (label) => setScreen(label === 'Pantalla') });
  MK.segmented($('resSeg'), { onChange: (label, b) => {
    resIdx = Array.from(b.parentNode.querySelectorAll('.mk-seg__btn')).indexOf(b);
    try { localStorage.setItem('mr.res2', resIdx); } catch (_) {}
    haptic(6); restartScreen();
  } });
  MK.segmented($('fpsSeg'), { onChange: (label, b) => {
    fpsIdx = Array.from(b.parentNode.querySelectorAll('.mk-seg__btn')).indexOf(b);
    try { localStorage.setItem('mr.fps', fpsIdx); } catch (_) {}
    haptic(6); restartScreen();
  } });
  // ---- pantalla completa en el celular: inmersiva, en horizontal, con barra flotante que se esconde
  let bigAuto = false, fsHideT = 0;
  const fsBar = $('fsBar');
  const RES_LABEL = ['540p', '720p', '1080p', 'Nativa'];
  function fsLabels() { $('fsRes').textContent = RES_LABEL[resIdx]; $('fsFps').textContent = FPS[fpsIdx] + ' fps'; }
  function fsWake() { fsBar.classList.remove('is-hidden'); clearTimeout(fsHideT); fsHideT = setTimeout(() => fsBar.classList.add('is-hidden'), 3000); }
  const setBig = (on, auto = false) => {
    if (padView.classList.contains('is-big') === on) return;
    bigAuto = on && auto;
    padView.classList.toggle('is-big', on);
    try {
      if (window.Android && Android.immersiveLandscape) Android.immersiveLandscape(on, !auto);
      else if (window.Android && Android.immersive) Android.immersive(on);
    } catch (_) {}
    if (on) { fsLabels(); fsWake(); }
  };
  const fsBtn = (id, fn) => {
    const b = $(id);
    b.addEventListener('pointerdown', (e) => e.stopPropagation());
    b.addEventListener('pointerup', (e) => e.stopPropagation());
    b.addEventListener('click', (e) => { e.stopPropagation(); haptic(8); fn(); fsWake(); });
  };
  $('bigBtn').addEventListener('click', () => { haptic(8); setBig(true); });
  fsBtn('bigClose', () => setBig(false));
  fsBtn('fsKb', () => (kbar.classList.contains('is-open') ? closeKbar() : openKbar(false)));
  fsBtn('fsRclick', () => enqueue('/m', { b: 'rclick' }));
  fsBtn('fsRes', () => { $('resSeg').querySelectorAll('.mk-seg__btn')[(resIdx + 1) % 4].click(); setTimeout(fsLabels, 30); });
  fsBtn('fsFps', () => { $('fpsSeg').querySelectorAll('.mk-seg__btn')[fpsIdx ? 0 : 1].click(); setTimeout(fsLabels, 30); });
  pad.addEventListener('pointerdown', () => { if (padView.classList.contains('is-big')) fsWake(); }, true);
  // Girar el celular con la vista previa abierta = pantalla completa automática
  const landscapeMq = window.matchMedia('(orientation: landscape)');
  const onRotate = () => {
    if (!screenMode() || tabs.index !== 1) return;
    if (landscapeMq.matches) setBig(true, true);
    else if (bigAuto) setBig(false);
  };
  if (landscapeMq.addEventListener) landscapeMq.addEventListener('change', onRotate); else landscapeMq.addListener(onRotate);
  const screenMode = () => screenOn && !isRoku();
  const clamp01 = (v) => Math.max(0, Math.min(1, v));
  function toScreen(x, y) {
    const W = pad.clientWidth, H = pad.clientHeight;
    let w = W, h = W / screenAspect; if (h > H) { h = H; w = H * screenAspect; }
    return [+clamp01((x - (W - w) / 2) / w).toFixed(4), +clamp01((y - (H - h) / 2) / h).toFixed(4)];
  }
  function smsg(t) { screenMsg.textContent = t; screenMsg.classList.toggle('on', !!t); }
  function setScreen(on) {
    screenOn = on; padView.classList.toggle('is-screen', on);
    if (!on) { stopScreen(); setBig(false); pad.style.aspectRatio = ''; smsg(''); return; }
    if (isRoku()) { smsg('Las TV Roku no permiten ver su pantalla desde otras apps. La vista previa funciona con tu PC.'); return; }
    if (screenImg.classList.contains('has-frame') || canvas.classList.contains('has-frame')) pad.style.aspectRatio = `${screenAspect}`;
    startScreen();
  }

  // ---- stream continuo: [4 bytes longitud][JPEG]… decodificado fuera del hilo y pintado en canvas
  const canStream = () => !!(window.ReadableStream && window.createImageBitmap && window.AbortController);
  const screenWanted = () => screenOn && !isRoku() && hasCfg() && tabs.index === 1 && !document.hidden;
  function startScreen() { if (canStream()) startStream(); else startFrames(); }
  function stopScreen() {
    if (streamCtl) { streamCtl.abort(); streamCtl = null; }
    try { window.Android && Android.streaming && Android.streaming(false); } catch (_) {}
  }
  function restartScreen() { if (!screenOn) return; stopScreen(); setTimeout(startScreen, 60); }

  async function startStream() {
    if (streamCtl || !screenWanted()) return;
    const ctl = new AbortController(); streamCtl = ctl;
    const save = saving();
    const w = save ? Math.min(RES[resIdx] || 960, 960) : RES[resIdx], q = save ? 60 : QUAL[resIdx], fps = save ? 30 : FPS[fpsIdx];
    if (save && !startStream.warned) { startStream.warned = true; toast('Datos móviles: vista previa en 540p/30 fps para ahorrar (cámbialo en Dispositivos)', false, 4500); }
    let mbTotal = 0;
    if (!canvas.classList.contains('has-frame')) smsg('Conectando con la pantalla…');
    try { window.Android && Android.streaming && Android.streaming(true); } catch (_) {}
    // Decodificación en paralelo (2 a la vez, en hilos del navegador); se pinta solo si es más nuevo que el último.
    const MAXQ = Math.min(3, Math.max(2, (navigator.hardwareConcurrency || 4) >> 1));
    let pending = null, inflight = 0, seqIn = 0, lastDrawn = 0;
    const kick = () => {
      while (inflight < MAXQ && pending) {
        const f = pending, seq = ++seqIn; pending = null; inflight++;
        createImageBitmap(new Blob([f], { type: 'image/jpeg' })).then((bmp) => {
          if (seq > lastDrawn && !ctl.signal.aborted) {
            lastDrawn = seq;
            if (canvas.width !== bmp.width || canvas.height !== bmp.height) { canvas.width = bmp.width; canvas.height = bmp.height; }
            ctx2d.drawImage(bmp, 0, 0);
            if (!canvas.classList.contains('has-frame')) { canvas.classList.add('has-frame'); screenImg.classList.remove('has-frame'); smsg(''); }
            streamStats.n++;
          } else streamStats.drop++;
          bmp.close();
        }).catch(() => {}).finally(() => { inflight--; kick(); });
      }
    };
    try {
      const r = await fetch(`http://${cfg.host}/stream?w=${w}&q=${q}&fps=${fps}&k=${encodeURIComponent(cfg.pin)}&t=${Date.now()}`, { cache: 'no-store', signal: ctl.signal });
      if (r.status === 501 || r.status === 404) { streamCtl = null; startFrames(); return; }   // servidor antiguo: modo imagen a imagen
      if (r.status === 401) { smsg('PIN incorrecto — vuelve a conectar.'); return; }
      if (!r.ok || !r.body) throw new Error('http ' + r.status);
      const sc = r.headers.get('X-Screen');
      if (sc) { const [sw, sh] = sc.split('x').map(Number); if (sw && sh) { screenAspect = sw / sh; pad.style.aspectRatio = `${sw} / ${sh}`; } }
      if (!online) setOnline(true);
      const reader = r.body.getReader();
      let buf = new Uint8Array(1 << 20), len = 0;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (len + value.length > buf.length) { const nb = new Uint8Array(Math.max(buf.length * 2, len + value.length)); nb.set(buf.subarray(0, len)); buf = nb; }
        buf.set(value, len); len += value.length; streamStats.bytes += value.length;
        let off = 0;
        while (len - off >= 4) {
          const n = ((buf[off] << 24) | (buf[off + 1] << 16) | (buf[off + 2] << 8) | buf[off + 3]) >>> 0;
          if (len - off - 4 < n) break;
          if (pending) streamStats.drop++;               // llega uno nuevo antes de decodificar: descartamos el viejo
          pending = buf.slice(off + 4, off + 4 + n); off += 4 + n;
        }
        if (off) { buf.copyWithin(0, off, len); len -= off; }
        kick();
        const now = performance.now();
        if (now - streamStats.t >= 1000) {
          const dt = (now - streamStats.t) / 1000;
          mbTotal += streamStats.bytes / 1e6;
          $('fps').textContent = `${Math.round(streamStats.n / dt)} fps · ${(streamStats.bytes * 8 / dt / 1e6).toFixed(save ? 1 : 0)} Mbps · ${canvas.width}×${canvas.height}` + (save ? ` · ahorro · ${mbTotal.toFixed(0)} MB` : '');
          streamStats = { n: 0, bytes: 0, drop: 0, t: now };
        }
      }
    } catch (e) {
      if (ctl.signal.aborted) return;
    } finally {
      if (streamCtl === ctl) streamCtl = null;
    }
    if (screenWanted() && !ctl.signal.aborted) { smsg(canvas.classList.contains('has-frame') ? '' : 'Sin imagen del PC… reintentando'); setTimeout(startStream, 800); }
  }
  async function startFrames() {
    if (frameLoop) return; frameLoop = true;
    if (!screenImg.classList.contains('has-frame')) smsg('Conectando con la pantalla…');
    while (screenWanted()) {
      const w = RES[resIdx] || 3840, q = QUAL[resIdx] - 10;
      try {
        const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 5000);
        const r = await fetch(`http://${cfg.host}/frame?w=${w}&q=${q}&k=${encodeURIComponent(cfg.pin)}&t=${Date.now()}`, { cache: 'no-store', signal: ctl.signal });
        clearTimeout(t);
        if (r.status === 501) { smsg('Para ver la pantalla instala Pillow en el PC (ya viene en el .exe).'); break; }
        if (r.status === 401) { smsg('PIN incorrecto — vuelve a conectar.'); break; }
        if (!r.ok) throw new Error('http ' + r.status);
        const sc = r.headers.get('X-Screen');
        if (sc) { const [sw, sh] = sc.split('x').map(Number); if (sw && sh) { screenAspect = sw / sh; pad.style.aspectRatio = `${sw} / ${sh}`; } }
        const blob = await r.blob();
        const url = URL.createObjectURL(blob);
        await new Promise((res) => { screenImg.onload = res; screenImg.onerror = res; screenImg.src = url; });
        if (frameUrl) URL.revokeObjectURL(frameUrl);
        frameUrl = url; screenImg.classList.add('has-frame'); smsg('');
        if (!online) setOnline(true);
        fpsN++; const now = performance.now();
        if (now - fpsT > 1000) { $('fps').textContent = `${Math.round((fpsN * 1000) / (now - fpsT))} fps · ${Math.round(blob.size / 1024)} KB`; fpsN = 0; fpsT = now; }
      } catch (_) {
        smsg('Sin imagen del PC… reintentando'); await new Promise((r) => setTimeout(r, 1200));
      }
    }
    frameLoop = false;
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) stopScreen(); else if (screenOn) startScreen(); });

  // ---------------- teclado en vivo ----------------
  const kbar = $('kbar'), kbIn = $('kbInput');
  let kbPrev = '', kbAuto = false, kbTypedAt = 0, lastFocusId = '';
  const chars = (s) => Array.from(s);
  function openKbar(auto, label) {
    kbAuto = auto;
    kbar.classList.toggle('is-auto', auto);
    $('kbLabelText').innerHTML = '';
    const t = $('kbLabelText');
    if (label) { t.append(auto ? 'Detecté ' : 'Escribiendo en '); const b = document.createElement('b'); b.textContent = label; t.append(b); }
    else t.textContent = isRoku() ? 'Escribiendo en la TV (buscador abierto)' : 'Escribiendo en el PC (ventana activa)';
    if (!kbar.classList.contains('is-open')) { kbIn.value = ''; kbPrev = ''; }
    kbar.classList.add('is-open'); kbar.setAttribute('aria-hidden', 'false'); app.classList.add('kb-open');
    kbIn.focus({ preventScroll: true });
    try { window.Android && Android.showKeyboard && Android.showKeyboard(); } catch (_) {}
    haptic(12);
  }
  function closeKbar() {
    kbar.classList.remove('is-open', 'is-auto'); kbar.setAttribute('aria-hidden', 'true'); app.classList.remove('kb-open');
    kbIn.blur(); kbIn.value = ''; kbPrev = ''; kbAuto = false;
    try { window.Android && Android.hideKeyboard && Android.hideKeyboard(); } catch (_) {}
  }
  kbIn.addEventListener('input', () => {
    const a = chars(kbPrev), b = chars(kbIn.value);
    let p = 0; while (p < a.length && p < b.length && a[p] === b[p]) p++;
    const back = a.length - p, add = b.slice(p).join('');
    kbPrev = kbIn.value; kbTypedAt = Date.now();
    if (back || add) enqueue('/type', back ? { t: add, back } : { t: add });
  });
  function sendEnter() {
    enqueue('/type', { t: '', enter: 1 });
    kbar.classList.remove('sent'); void kbar.offsetWidth; kbar.classList.add('sent');
    haptic(14); kbIn.value = ''; kbPrev = '';
    setTimeout(poll, 600);
  }
  kbIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); sendEnter(); } });
  $('kbEnter').addEventListener('pointerdown', (e) => e.preventDefault()); // conserva el teclado abierto
  $('kbEnter').addEventListener('click', sendEnter);
  $('kbBack').addEventListener('pointerdown', (e) => e.preventDefault());
  $('kbBack').addEventListener('click', () => {
    haptic(6);
    if (kbIn.value) { kbIn.value = chars(kbIn.value).slice(0, -1).join(''); kbPrev = kbIn.value; }
    enqueue('/type', { t: '', back: 1 });
  });
  $('kbClose').addEventListener('click', closeKbar);
  $('kbOpen').addEventListener('click', () => openKbar(false));

  function onFocusState(st) {
    if (st.textFocus === undefined) return;
    if (st.textFocus) {
      if (st.focusId !== lastFocusId) {
        lastFocusId = st.focusId;
        const where = [st.textName || (st.isSearch ? 'búsqueda' : 'campo de texto'), st.app].filter(Boolean).join(' · ');
        if (autoKb) openKbar(true, where);
      }
    } else {
      lastFocusId = '';
      if (kbAuto && !kbIn.value && Date.now() - kbTypedAt > 2500) closeKbar();
    }
  }
  let autoKb = true;
  try { autoKb = localStorage.getItem('mr.autokb') !== '0'; } catch (_) {}
  const autoBtn = $('autoKb');
  autoBtn.setAttribute('aria-pressed', String(autoKb));
  autoBtn.addEventListener('click', () => {
    autoKb = !autoKb; autoBtn.setAttribute('aria-pressed', String(autoKb)); haptic(8);
    try { localStorage.setItem('mr.autokb', autoKb ? '1' : '0'); } catch (_) {}
  });


  // ---------------- mandos: DualShock 4 · DualSense · Xbox ----------------
  const ACTIONS = [
    ['none', '— Nada'], ['playpause', 'Play / Pausa'], ['next', 'Siguiente / Adelantar'], ['prev', 'Anterior / Retroceder'],
    ['seekfwd', 'Saltar +10 s'], ['seekback', 'Volver −10 s'], ['volup', 'Subir volumen'], ['voldown', 'Bajar volumen'], ['mute', 'Silenciar'],
    ['up', '↑ Arriba'], ['down', '↓ Abajo'], ['left', '← Izquierda'], ['right', '→ Derecha'], ['select', 'OK / Enter'], ['back', 'Atrás / Esc'],
    ['home', 'Inicio'], ['lclick', 'Clic izquierdo'], ['rclick', 'Clic derecho'], ['dblclick', 'Doble clic'], ['space', 'Espacio'],
    ['fullscreen', 'Pantalla completa (F)'], ['keyboard', 'Abrir / cerrar teclado'], ['search', 'Buscar'], ['info', 'Opciones ✱ (Roku)'],
    ['power', 'Encender / Apagar (Roku)'], ['preview', 'Vista previa on/off'], ['nexttab', 'Pestaña siguiente'], ['prevtab', 'Pestaña anterior'],
  ];
  const STICK_ACTIONS = [['mouse', 'Mover ratón'], ['scroll', 'Desplazar'], ['dpad', 'Flechas / navegar'], ['volume', 'Volumen ↑↓'], ['none', '— Nada']];
  const REPEAT = new Set(['volup', 'voldown', 'up', 'down', 'left', 'right', 'seekfwd', 'seekback']);
  const BUTTONS = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'UP', 'DOWN', 'LEFT', 'RIGHT', 'BACK', 'START', 'HOME', 'LS', 'RS'];
  const DIRS = { UP: '↑', DOWN: '↓', LEFT: '←', RIGHT: '→' };
  const GLYPHS = {
    sony: { A: '✕', B: '○', X: '□', Y: '△', LB: 'L1', RB: 'R1', LT: 'L2', RT: 'R2', BACK: 'Share', START: 'Options', HOME: 'PS', LS: 'L3', RS: 'R3' },
    xbox: { A: 'A', B: 'B', X: 'X', Y: 'Y', LB: 'LB', RB: 'RB', LT: 'LT', RT: 'RT', BACK: 'View', START: 'Menu', HOME: 'Xbox', LS: 'LS', RS: 'RS' },
  };
  let glyphSet = 'xbox';
  const glyph = (b) => DIRS[b] || GLYPHS[glyphSet][b] || b;

  const DEFAULT_PROFILES = [
    { id: 'media', name: 'Multimedia', stickL: 'mouse', stickR: 'scroll', speed: 55, dead: 15, map: {
      A: 'playpause', B: 'back', X: 'keyboard', Y: 'preview', LB: 'prev', RB: 'next', LT: 'voldown', RT: 'volup',
      UP: 'up', DOWN: 'down', LEFT: 'left', RIGHT: 'right', BACK: 'mute', START: 'select', HOME: 'home', LS: 'lclick', RS: 'rclick' } },
    { id: 'mouse', name: 'Ratón y teclado', stickL: 'mouse', stickR: 'scroll', speed: 65, dead: 12, map: {
      A: 'lclick', B: 'rclick', X: 'keyboard', Y: 'dblclick', LB: 'seekback', RB: 'seekfwd', LT: 'voldown', RT: 'volup',
      UP: 'up', DOWN: 'down', LEFT: 'left', RIGHT: 'right', BACK: 'back', START: 'playpause', HOME: 'nexttab', LS: 'space', RS: 'fullscreen' } },
    { id: 'roku', name: 'Roku TV', stickL: 'dpad', stickR: 'volume', speed: 50, dead: 20, map: {
      A: 'select', B: 'back', X: 'search', Y: 'info', LB: 'prev', RB: 'next', LT: 'voldown', RT: 'volup',
      UP: 'up', DOWN: 'down', LEFT: 'left', RIGHT: 'right', BACK: 'home', START: 'playpause', HOME: 'power', LS: 'mute', RS: 'keyboard' } },
  ];
  let profStore;
  try { profStore = JSON.parse(localStorage.getItem('mr.profiles') || 'null'); } catch (_) { profStore = null; }
  if (!profStore || !Array.isArray(profStore.list) || !profStore.list.length) profStore = { list: JSON.parse(JSON.stringify(DEFAULT_PROFILES)), pc: 'media', roku: 'roku' };
  let editId = profStore.list[0].id;
  const saveProfiles = () => { try { localStorage.setItem('mr.profiles', JSON.stringify(profStore)); } catch (_) {} };
  const profById = (id) => profStore.list.find((p) => p.id === id);
  const activeProfile = () => profById(isRoku() ? profStore.roku : profStore.pc) || profStore.list[0];
  const editing = () => profById(editId) || profStore.list[0];

  function runAction(a) {
    switch (a) {
      case 'none': case undefined: return;
      case 'lclick': case 'rclick': case 'dblclick':
        if (isRoku()) send(a === 'lclick' ? 'select' : a === 'rclick' ? 'back' : 'info'); else enqueue('/m', { b: a });
        return;
      case 'select': send(isRoku() ? 'select' : 'enter'); return;
      case 'back': send(isRoku() ? 'back' : 'esc'); return;
      case 'home': if (isRoku()) send('home'); else goTo('player'); return;
      case 'fullscreen': if (!isRoku()) send('f'); return;
      case 'keyboard': if (kbar.classList.contains('is-open')) closeKbar(); else openKbar(false); return;
      case 'search': if (isRoku()) { send('search'); setTimeout(() => openKbar(false), 500); } else { enqueue('/type', { t: '/' }); setTimeout(poll, 400); } return;
      case 'info': if (isRoku()) send('info'); return;
      case 'power': if (isRoku()) send('power'); return;
      case 'preview': goTo('pad'); modeSeg.select(screenOn ? 0 : 1); return;
      case 'nexttab': tabs.select((tabs.index + 1) % tabBtns.length); return;
      case 'prevtab': tabs.select((tabs.index - 1 + tabBtns.length) % tabBtns.length); return;
      default: send(a);
    }
  }

  // estado del mando
  const held = new Map();                 // botón -> {timer}
  const axesNow = [0, 0, 0, 0, 0, 0, 0, 0];
  let padDev = -1, stickLoop = 0, lastStickT = 0, dpadStick = { dir: '', next: 0 }, volStick = { dir: '', next: 0 };
  const gpEl = $('gp');

  function lightButton(b, on) {
    gpEl.querySelectorAll(`[data-b="${b}"]`).forEach((n) => n.classList.toggle('on', on));
    const row = document.querySelector(`.maprow[data-b="${b}"]`);
    if (row) row.querySelector('.glyph').classList.toggle('on', on);
    if (on && row && tabs.index === 3) {
      row.classList.remove('flash'); void row.offsetWidth; row.classList.add('flash');
      row.scrollIntoView({ block: 'center', behavior: 'smooth' });
      setTimeout(() => row.classList.remove('flash'), 900);
    }
  }

  function buttonEvent(b, down) {
    if (!BUTTONS.includes(b)) return;
    const was = held.has(b);
    if (down === was) return;               // evita duplicados (tecla + eje)
    lightButton(b, down);
    if (down) {
      const a = activeProfile().map[b];
      const h = { timer: 0 }; held.set(b, h);
      runAction(a);
      if (REPEAT.has(a)) h.timer = setTimeout(function rep() { if (!held.has(b)) return; runAction(a); h.timer = setTimeout(rep, 110); }, 420);
    } else {
      const h = held.get(b); if (h) clearTimeout(h.timer);
      held.delete(b);
    }
  }

  function axesEvent(a) {
    for (let i = 0; i < 8; i++) axesNow[i] = +a[i] || 0;
    // cruceta como "hat" y gatillos analógicos -> botones
    const hx = axesNow[6], hy = axesNow[7];
    buttonEvent('LEFT', hx < -0.5); buttonEvent('RIGHT', hx > 0.5); buttonEvent('UP', hy < -0.5); buttonEvent('DOWN', hy > 0.5);
    if (axesNow[4] > 0.55) buttonEvent('LT', true); else if (axesNow[4] < 0.3 && held.has('LT')) buttonEvent('LT', false);
    if (axesNow[5] > 0.55) buttonEvent('RT', true); else if (axesNow[5] < 0.3 && held.has('RT')) buttonEvent('RT', false);
    drawSticks();
    if (!stickLoop) { lastStickT = performance.now(); stickLoop = requestAnimationFrame(stickTick); }
  }

  function drawSticks() {
    $('gpL').style.transform = `translate(${axesNow[0] * 7}px, ${axesNow[1] * 7}px)`;
    $('gpR').style.transform = `translate(${axesNow[2] * 7}px, ${axesNow[3] * 7}px)`;
  }

  function stickVec(x, y, dead) {
    const m = Math.hypot(x, y); if (m <= dead) return null;
    const k = Math.min(1, (m - dead) / (1 - dead));
    return { x: x / m, y: y / m, k };
  }

  function dirStick(v, st, actFor) {
    if (!v || v.k < 0.45) { st.dir = ''; return; }
    const dir = Math.abs(v.x) > Math.abs(v.y) ? (v.x > 0 ? 'right' : 'left') : (v.y > 0 ? 'down' : 'up');
    const now = performance.now();
    if (dir !== st.dir) { st.dir = dir; st.next = now + 380; runAction(actFor(dir)); return; }
    if (now >= st.next) { st.next = now + (260 - v.k * 150); runAction(actFor(dir)); }
  }

  function stickTick(now) {
    const dt = Math.min(0.05, (now - lastStickT) / 1000); lastStickT = now;
    const p = activeProfile(), dead = (p.dead ?? 15) / 100, speed = 250 + (p.speed ?? 50) * 22;   // px/s a fondo
    let active = false;
    [[p.stickL, axesNow[0], axesNow[1]], [p.stickR, axesNow[2], axesNow[3]]].forEach(([mode, x, y], i) => {
      const v = stickVec(x, y, dead); if (v) active = true;
      const st = i ? volStick : dpadStick;
      if (mode === 'mouse' && !isRoku()) { if (v) { const c = Math.pow(v.k, 1.7) * speed * dt; enqueueMove(v.x * c, v.y * c); } }
      else if (mode === 'scroll' && !isRoku()) { if (v) { const c = Math.pow(v.k, 1.4) * 1100 * dt; enqueueMove(0, 0, v.x * c * 0.7, -v.y * c); } }
      else if (mode === 'volume') dirStick(v && Math.abs(v.y) > Math.abs(v.x) ? v : null, st, (d) => (d === 'up' ? 'volup' : 'voldown'));
      else if (mode !== 'none') dirStick(v, st, (d) => d);   // dpad, o ratón/desplazar en Roku
    });
    stickLoop = active ? requestAnimationFrame(stickTick) : 0;
  }

  window.__pad = (ev) => {
    if (!ev) return;
    if (ev.dev !== undefined && ev.dev !== padDev) { padDev = ev.dev; refreshPads(); }
    if (ev.t === 'btn') buttonEvent(ev.b, !!ev.down);
    else if (ev.t === 'axes') axesEvent(ev.a || []);
  };

  function padKind(d) {
    const n = (d.name || '').toLowerCase();
    if (d.vendor === 0x054c || /dualsense|wireless controller|dualshock|playstation|ps4|ps5/.test(n)) {
      const prod = d.product;
      const label = prod === 0x0ce6 || /dualsense/.test(n) ? 'DualSense' : prod === 0x0df2 ? 'DualSense Edge' : 'DualShock 4';
      return { set: 'sony', label };
    }
    if (d.vendor === 0x045e || /xbox|microsoft/.test(n)) return { set: 'xbox', label: 'Xbox' };
    return { set: 'xbox', label: 'Genérico' };
  }

  function refreshPads() {
    let list = [];
    try { list = window.Android && Android.gamepads ? JSON.parse(Android.gamepads()) : []; } catch (_) { list = []; }
    if (!list.length && navigator.getGamepads) {
      list = Array.from(navigator.getGamepads()).filter(Boolean).map((g) => ({ id: g.index, name: g.id, vendor: 0, product: 0 }));
    }
    const d = list.find((x) => x.id === padDev) || list[0];
    gpEl.classList.toggle('is-off', !d);
    if (!d) { $('padName').textContent = 'Ningún mando conectado'; $('padType').textContent = ''; $('padHint2').hidden = false; return; }
    const k = padKind(d);
    if (glyphSet !== k.set) { glyphSet = k.set; renderMap(); }
    $('padName').textContent = d.name || 'Mando'; $('padType').textContent = k.label + (list.length > 1 ? ` · ${list.length} mandos` : '');
    $('padHint2').hidden = true;
    gpEl.querySelectorAll('[data-g]').forEach((t) => { t.textContent = glyph(t.dataset.g); });
  }
  window.__padDevices = () => { const before = $('padName').textContent; refreshPads(); const now = $('padName').textContent; if (before !== now && now !== 'Ningún mando conectado') toast('Mando conectado: ' + now); };

  // Respaldo con la Gamepad API del navegador (si no hay puente nativo)
  if (!(window.Android && Android.gamepads) && navigator.getGamepads) {
    const STD = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'BACK', 'START', 'LS', 'RS', 'UP', 'DOWN', 'LEFT', 'RIGHT', 'HOME'];
    let raf = 0;
    const loop = () => {
      const g = Array.from(navigator.getGamepads()).find(Boolean);
      if (!g) { raf = 0; return; }
      if (padDev !== g.index) { padDev = g.index; refreshPads(); }
      g.buttons.forEach((b, i) => { if (STD[i] && STD[i] !== 'LT' && STD[i] !== 'RT') buttonEvent(STD[i], b.pressed); });
      const ax = g.axes;
      axesEvent([ax[0] || 0, ax[1] || 0, ax[2] || 0, ax[3] || 0, g.buttons[6] ? g.buttons[6].value : 0, g.buttons[7] ? g.buttons[7].value : 0, 0, 0]);
      raf = requestAnimationFrame(loop);
    };
    window.addEventListener('gamepadconnected', () => { refreshPads(); if (!raf) raf = requestAnimationFrame(loop); });
    window.addEventListener('gamepaddisconnected', () => refreshPads());
  }

  // ---- UI de perfiles
  const optionsHtml = (list, sel) => list.map(([v, l]) => `<option value="${v}"${v === sel ? ' selected' : ''}>${l}</option>`).join('');
  function renderProfiles() {
    const chips = $('profChips'); chips.innerHTML = '';
    profStore.list.forEach((p) => {
      const b = document.createElement('button'); b.className = 'profchip' + (p.id === editId ? ' is-active' : ''); b.textContent = p.name;
      b.addEventListener('click', () => { editId = p.id; haptic(6); renderProfiles(); renderMap(); });
      chips.appendChild(b);
    });
    const opts = profStore.list.map((p) => [p.id, p.name]);
    $('profPc').innerHTML = optionsHtml(opts, profStore.pc);
    $('profRoku').innerHTML = optionsHtml(opts, profStore.roku);
    $('profDel').disabled = profStore.list.length < 2;
  }
  let stickSync = true;
  function renderMap() {
    const p = editing();
    $('mapFor').textContent = '· ' + p.name;
    const list = $('mapList'); list.innerHTML = '';
    BUTTONS.forEach((b) => {
      const row = document.createElement('div'); row.className = 'maprow'; row.dataset.b = b;
      row.innerHTML = `<span class="glyph">${glyph(b)}</span><select>${optionsHtml(ACTIONS, p.map[b] || 'none')}</select>`;
      row.querySelector('select').addEventListener('change', (e) => { p.map[b] = e.target.value; saveProfiles(); haptic(6); });
      list.appendChild(row);
    });
    $('stickL').innerHTML = optionsHtml(STICK_ACTIONS, p.stickL || 'mouse');
    $('stickR').innerHTML = optionsHtml(STICK_ACTIONS, p.stickR || 'scroll');
    stickSync = true; speedSlider.setValue(p.speed ?? 50, false); deadSlider.setValue(p.dead ?? 15, false); stickSync = false;
  }
  const speedSlider = MK.slider($('stickSpeed'), { min: 5, max: 100, value: editing().speed ?? 55, trails: 1, onInput: (v) => { if (!stickSync) { editing().speed = v; saveProfiles(); } } });
  const deadSlider = MK.slider($('stickDead'), { min: 0, max: 45, value: editing().dead ?? 15, trails: 1, onInput: (v) => { if (!stickSync) { editing().dead = v; saveProfiles(); } } });
  $('stickL').addEventListener('change', (e) => { editing().stickL = e.target.value; saveProfiles(); });
  $('stickR').addEventListener('change', (e) => { editing().stickR = e.target.value; saveProfiles(); });
  $('profPc').addEventListener('change', (e) => { profStore.pc = e.target.value; saveProfiles(); toast('Perfil para PC: ' + profById(e.target.value).name); });
  $('profRoku').addEventListener('change', (e) => { profStore.roku = e.target.value; saveProfiles(); toast('Perfil para TV: ' + profById(e.target.value).name); });
  const newId = () => 'p' + Date.now().toString(36);
  $('profNew').addEventListener('click', () => {
    const name = (prompt('Nombre del nuevo perfil', 'Mi perfil') || '').trim(); if (!name) return;
    const p = { id: newId(), name, stickL: 'mouse', stickR: 'scroll', speed: 55, dead: 15, map: Object.fromEntries(BUTTONS.map((b) => [b, 'none'])) };
    profStore.list.push(p); editId = p.id; saveProfiles(); renderProfiles(); renderMap();
  });
  $('profDup').addEventListener('click', () => {
    const src = editing(); const p = JSON.parse(JSON.stringify(src)); p.id = newId(); p.name = src.name + ' (copia)';
    profStore.list.push(p); editId = p.id; saveProfiles(); renderProfiles(); renderMap(); toast('Perfil duplicado');
  });
  $('profRen').addEventListener('click', () => {
    const p = editing(); const name = (prompt('Nuevo nombre', p.name) || '').trim(); if (!name) return;
    p.name = name; saveProfiles(); renderProfiles(); renderMap();
  });
  $('profDel').addEventListener('click', () => {
    if (profStore.list.length < 2) return;
    const p = editing(); if (!confirm(`¿Borrar el perfil “${p.name}”?`)) return;
    profStore.list = profStore.list.filter((x) => x.id !== p.id);
    if (profStore.pc === p.id) profStore.pc = profStore.list[0].id;
    if (profStore.roku === p.id) profStore.roku = profStore.list[0].id;
    editId = profStore.list[0].id; saveProfiles(); renderProfiles(); renderMap();
  });
  renderProfiles(); renderMap(); refreshPads();


  // ---------------- salida de audio: PC · Celular · Ambos (audio sin pérdida 48 kHz) ----------------
  const hasNativeAudio = () => !!(window.Android && Android.audioStart);
  let audioOut = 'pc';
  try { audioOut = localStorage.getItem('mr.aout') || 'pc'; } catch (_) {}
  const OUT_LABEL = { pc: '🔊 PC', phone: '🔊 Celular', both: '🔊 Ambos' };
  // Selección inicial: solo se mantiene si el audio ya está sonando en el celular (no arranca solo)
  {
    let running = false;
    try { running = hasNativeAudio() && JSON.parse(Android.audioStatus()).status !== 'stopped'; } catch (_) {}
    if (!running) audioOut = 'pc';
    document.querySelectorAll('#aoutSeg .mk-seg__btn').forEach((b) => b.classList.toggle('is-active', b.dataset.out === audioOut));
  }
  const aoutSeg = MK.segmented($('aoutSeg'), { onChange: (label, b) => setAudioOut(b.dataset.out, true) });
  // Respaldo para navegador (sin la app nativa): Web Audio con colchón de ~80 ms
  let web = null;
  async function webAudioStart() {
    if (web) return;
    const ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive', sampleRate: 48000 });
    const ctl = new AbortController();
    web = { ctx, ctl, t: 0, level: 0, status: 'connecting' };
    try { await ctx.resume(); } catch (_) {}
    try {
      const r = await fetch(`http://${cfg.host}/audio?k=${encodeURIComponent(cfg.pin)}`, { signal: ctl.signal, cache: 'no-store' });
      if (!r.ok || !r.body) throw new Error('http');
      web.status = 'playing';
      const reader = r.body.getReader();
      let buf = new Uint8Array(1 << 16), len = 0;
      for (;;) {
        const { value, done } = await reader.read(); if (done) break;
        if (len + value.length > buf.length) { const nb = new Uint8Array(Math.max(buf.length * 2, len + value.length)); nb.set(buf.subarray(0, len)); buf = nb; }
        buf.set(value, len); len += value.length;
        let off = 0;
        while (len - off >= 4) {
          const n = ((buf[off] << 24) | (buf[off + 1] << 16) | (buf[off + 2] << 8) | buf[off + 3]) >>> 0;
          if (len - off - 4 < n) break;
          const pcm = new Float32Array(buf.slice(off + 4, off + 4 + n).buffer); off += 4 + n;
          const frames = pcm.length / 2, ab = ctx.createBuffer(2, frames, 48000);
          const L = ab.getChannelData(0), R = ab.getChannelData(1); let pk = 0;
          for (let i = 0; i < frames; i++) { L[i] = pcm[2 * i]; R[i] = pcm[2 * i + 1]; if (i % 16 === 0) pk = Math.max(pk, Math.abs(L[i])); }
          web.level = pk;
          const now = ctx.currentTime;
          if (web.t < now + 0.02) web.t = now + 0.08;          // vacío: rearmamos el colchón
          if (web.t > now + 0.3) continue;                     // demasiado retraso: saltamos
          const src = ctx.createBufferSource(); src.buffer = ab; src.connect(ctx.destination); src.start(web.t); web.t += frames / 48000;
        }
        if (off) { buf.copyWithin(0, off, len); len -= off; }
      }
    } catch (_) { if (web) web.status = 'error:red'; }
  }
  function webAudioStop() { if (!web) return; try { web.ctl.abort(); web.ctx.close(); } catch (_) {} web = null; }

  const audioStartLocal = () => {
    if (!hasNativeAudio()) return webAudioStart();
    if (Android.audioStartFmt) Android.audioStartFmt(cfg.host, cfg.pin, saving() ? 's16' : 'f32'); else Android.audioStart(cfg.host, cfg.pin);
  };
  const audioStopLocal = () => { if (hasNativeAudio()) Android.audioStop(); else webAudioStop(); };
  function audioLocalStatus() {
    if (hasNativeAudio()) { try { return JSON.parse(Android.audioStatus()); } catch (_) { return { status: 'stopped' }; } }
    return web ? { status: web.status, latency: Math.round(((web.t - web.ctx.currentTime) + web.ctx.baseLatency) * 1000), level: web.level } : { status: 'stopped' };
  }

  async function setAudioOut(mode, fromUser = false) {
    if (!hasCfg() || isRoku()) return;
    audioOut = mode; try { localStorage.setItem('mr.aout', mode); } catch (_) {}
    $('fsAudio').textContent = OUT_LABEL[mode];
    if (fromUser) haptic(10);
    if (mode === 'pc') { audioStopLocal(); await api('/cmd', { a: 'audioout', v: 'pc' }).catch(() => {}); }
    else {
      audioStartLocal();
      setTimeout(() => api('/cmd', { a: 'audioout', v: mode }).catch(() => {}), mode === 'phone' ? 700 : 0);
      if (fromUser) toast(mode === 'phone' ? 'El audio pasa al celular' : 'El audio suena en el PC y en el celular');
    }
    renderAudio();
  }

  let lastServerAudio = null;
  function renderAudio(serverAudio) {
    if (serverAudio) lastServerAudio = serverAudio;
    const sa = lastServerAudio || {}, la = audioLocalStatus();
    const el = $('aoutStatus'); el.className = '';
    const meter = $('ameter').parentNode;
    if (audioOut === 'pc') { el.textContent = 'El audio suena en el PC'; meter.classList.remove('on'); return; }
    meter.classList.toggle('on', la.status === 'playing');
    $('ameter').style.width = Math.min(100, Math.round((la.level || 0) * 140)) + '%';
    if (sa.error) { el.textContent = sa.error; el.classList.add('warn'); return; }
    if (la.status === 'playing') {
      el.textContent = (saving() ? `48 kHz 16-bit · ahorro de datos · ${la.latency || '~'} ms` : `Hi-Fi 48 kHz · sin pérdida · ${la.latency || '~'} ms`) + (sa.muteBlocks && audioOut === 'phone' ? ' · también en el PC' : '');
      el.classList.add(sa.muteBlocks && audioOut === 'phone' ? 'warn' : 'ok');
    } else if (String(la.status).startsWith('error')) { el.textContent = la.status.includes('PIN') ? 'PIN incorrecto' : 'Reconectando audio…'; el.classList.add('warn'); }
    else el.textContent = 'Conectando audio…';
    if (sa.muteBlocks && audioOut === 'phone' && !renderAudio.warned) {
      renderAudio.warned = true;
      toast('Tu tarjeta de sonido no deja silenciar el PC sin cortar el envío: el audio sonará en ambos. Baja el volumen de los altavoces.', true, 7000);
    }
  }
  setInterval(() => { if (audioOut !== 'pc') renderAudio(); }, 500);
  $('fsAudio').textContent = OUT_LABEL[audioOut];
  $('fsAudio').addEventListener('pointerdown', (e) => e.stopPropagation());
  $('fsAudio').addEventListener('click', (e) => {
    e.stopPropagation();
    const order = ['pc', 'phone', 'both'], next = order[(order.indexOf(audioOut) + 1) % 3];
    aoutSeg.select(order.indexOf(next));
  });

  // ---------------- sondeo ----------------
  let pollT = 0, fails = 0;
  async function poll() {
    clearTimeout(pollT);
    if (!hasCfg()) return;
    if (document.hidden) { pollT = setTimeout(poll, 2000); return; }
    if (isRoku()) { await rokuPoll(); pollT = setTimeout(poll, online ? 1200 : 3000); return; }
    try {
      const r = await api('/state', {}, 2200);
      if (r.status === 401) { setOnline(false); toast('PIN incorrecto — vuelve a conectar', true); goTo('connect'); return; }
      fails = 0; setOnline(true);
      const st = r.body;
      if (st.busy) { pollT = setTimeout(poll, 800); return; }
      renderMeta(st); renderVolume(st); onFocusState(st); if (st.audio) renderAudio(st.audio);
      if (typeof st.playing === 'boolean' && Date.now() > ignorePlayUntil) setPlaying(st.playing);
      const hasTl = st.duration > 0;
      $('progress').classList.toggle('is-off', !hasTl);
      if (hasTl) { prog.pos = st.position; prog.dur = st.duration; prog.at = performance.now(); }
      else { $('progFill').style.width = '0'; $('tPos').textContent = '0:00'; $('tDur').textContent = '0:00'; }
    } catch (_) { fails++; setOnline(false, fails < 3); }
    const fast = tabs.index === 1 || kbar.classList.contains('is-open');
    pollT = setTimeout(poll, online ? (fast ? 600 : 1000) : 2500);
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });

  let lastIconApp = '', appsLoadedFor = '';
  const ROKU_STATE = { play: 'Reproduciendo', pause: 'En pausa', buffer: 'Cargando…', startup: 'Abriendo…', stop: 'Detenido', close: '', none: '' };
  async function rokuPoll() {
    const [mp, aa] = await Promise.all([nativeReq('GET', `http://${cfg.host}/query/media-player`, 2200),
                                        nativeReq('GET', `http://${cfg.host}/query/active-app`, 2200)]);
    if (!aa.status && !mp.status) { fails++; setOnline(false, fails < 3); return; }
    fails = 0; setOnline(true);
    const a = xml(aa.body), m = xml(mp.body);
    const appEl = a.getElementsByTagName('app')[0];
    const appId = appEl ? (appEl.getAttribute('id') || '') : '';
    const appName = appEl ? appEl.textContent.trim() : '';
    const pl = m.getElementsByTagName('player')[0];
    const state = pl ? pl.getAttribute('state') || '' : '';
    const ms = (t) => parseInt(xtext(m, t), 10) / 1000 || 0;
    const home = !appId || /^roku$/i.test(appName);
    const st = {
      title: home ? 'Inicio de Roku' : appName,
      artist: home ? 'Elige una app o usa el Control' : (ROKU_STATE[state] ?? '') || 'Abierta en la TV',
      app: 'Roku TV', playing: state === 'play', volume: null, muted: null, roku: true,
    };
    renderMeta(st); renderVolume(st);
    if (Date.now() > ignorePlayUntil) setPlaying(st.playing);
    const dur = ms('duration'), pos = ms('position');
    $('progress').classList.toggle('is-off', !(dur > 0));
    if (dur > 0) { prog.pos = pos; prog.dur = dur; prog.at = performance.now(); }
    else { $('progFill').style.width = '0'; $('tPos').textContent = '0:00'; $('tDur').textContent = '0:00'; }
    if (appId !== lastIconApp) {
      lastIconApp = appId;
      const img = $('artIcon');
      if (appId && !home) { img.onload = () => $('art').classList.add('has-icon'); img.onerror = () => $('art').classList.remove('has-icon'); img.src = `http://${cfg.host}/query/icon/${appId}`; }
      else $('art').classList.remove('has-icon');
    }
    if (appsLoadedFor !== cfg.host) loadRokuApps();
  }

  async function loadRokuApps() {
    appsLoadedFor = cfg.host;
    const r = await nativeReq('GET', `http://${cfg.host}/query/apps`, 3000);
    const grid = $('rokuApps'); grid.innerHTML = '';
    const apps = Array.from(xml(r.body).getElementsByTagName('app')).filter((x) => x.getAttribute('type') !== 'tvin' && x.getAttribute('type') !== 'menu');
    if (!apps.length) { grid.innerHTML = '<p class="hint">No pude leer las apps de la TV.</p>'; appsLoadedFor = ''; return; }
    apps.slice(0, 24).forEach((x) => {
      const id = x.getAttribute('id'), name = x.textContent.trim();
      const b = document.createElement('button'); b.className = 'appbtn mk-vglass';
      b.innerHTML = `<img alt="" loading="lazy"><span></span>`;
      b.querySelector('img').src = `http://${cfg.host}/query/icon/${id}`;
      b.querySelector('img').onerror = function () { this.remove(); };
      b.querySelector('span').textContent = name;
      b.addEventListener('click', () => { jelly(b); send('launch:' + id); toast('Abriendo ' + name); });
      grid.appendChild(b);
    });
  }

  // ---------------- buscar PCs y TVs ----------------
  const found = $('found');
  let target = null, scanning = false;
  const pcIcon = '<svg viewBox="0 0 24 24"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/></svg>';
  const tvIcon = '<svg viewBox="0 0 24 24"><rect x="2" y="5" width="20" height="13" rx="2"/><path d="m8 2 4 3 4-3M7 21h10"/></svg>';

  function addFound(d, saved = false) {
    if (found.querySelector(`[data-host="${d.host}"]`)) return found.querySelector(`[data-host="${d.host}"]`);
    found.querySelector('.empty')?.remove();
    const li = document.createElement('li'); li.dataset.host = d.host;
    li.innerHTML = `${d.type === 'roku' ? tvIcon : pcIcon}<div><b></b><small></small></div><span class="kind"></span>`;
    li.querySelector('b').textContent = d.name || d.host;
    li.querySelector('small').textContent = d.host + (saved ? ' · guardado' : '');
    li.querySelector('.kind').textContent = d.type === 'roku' ? 'Roku TV' : 'PC';
    li.addEventListener('click', () => choose(d, li));
    if (cfg.host === d.host) li.classList.add('is-sel');
    found.appendChild(li);
    return li;
  }

  function connectTo(d, msg) {
    cfg = { type: d.type, host: d.host, name: d.name, ...(d.pin ? { pin: d.pin } : {}) };
    saveCfg(); rememberDevice(cfg); applyMode();
    lastKey = ''; lastIconApp = ''; appsLoadedFor = '';
    setOnline(true); toast(msg || 'Conectado a ' + d.name);
    setTimeout(() => { goTo('player'); poll(); }, 900);
  }

  async function choose(d, li) {
    haptic();
    found.querySelectorAll('li').forEach((x) => x.classList.toggle('is-sel', x === li));
    $('pinCard').hidden = true;
    if (d.type === 'roku') {
      const r = await nativeReq('GET', `http://${d.host}/query/device-info`, 2500);
      if (!r.status) { toast('La TV no responde. ¿Está encendida y en el mismo Wi-Fi?', true); return; }
      connectTo(d, 'Conectado a ' + d.name + ' · si no responde, activa “Control por apps móviles”');
      return;
    }
    const saved = devices.find((x) => x.host === d.host && x.pin);
    if (saved) {
      try { const r = await req(d.host, '/ping', { k: saved.pin }, 2000); if (r.body && r.body.auth) { connectTo({ ...d, pin: saved.pin }); return; } } catch (_) {}
    }
    target = d;
    $('pinHost').textContent = d.name; $('pinCard').hidden = false;
    otp.reset(); setTimeout(() => otp.focus(), 250);
    $('pinCard').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  const probe = async (host) => {
    try { const r = await req(host, '/ping', {}, isTailscale(host) || !/^\d/.test(host) ? 3500 : 900); return r.body && r.body.app === 'mediaremote' ? r.body : null; } catch (_) { return null; }
  };
  async function rokuInfo(host) {
    const r = await nativeReq('GET', `http://${host}/query/device-info`, 1500);
    if (r.status !== 200 || !/device-info/.test(r.body)) return null;
    const d = xml(r.body);
    const name = xtext(d, 'user-device-name') || xtext(d, 'friendly-device-name') || xtext(d, 'friendly-model-name') || 'Roku TV';
    return { type: 'roku', host, name, model: xtext(d, 'model-name'), isTv: xtext(d, 'is-tv') === 'true' };
  }

  // ---- escáner del Wi-Fi: todos los dispositivos, y los compatibles arriba
  const PORTS = [8765, 8060, 80, 443, 8080, 22, 445, 139, 3389, 548, 62078, 8008, 8009, 9100, 631, 554, 5555, 7000, 1883, 5000];
  const PORT_TAG = { 80: 'web', 443: 'https', 8080: 'web', 22: 'SSH', 445: 'archivos', 139: 'NetBIOS', 3389: 'escritorio remoto', 548: 'AFP', 62078: 'iOS',
    8008: 'Cast', 8009: 'Cast', 9100: 'impresión', 631: 'impresión', 554: 'vídeo RTSP', 5555: 'ADB', 7000: 'AirPlay', 1883: 'MQTT', 5000: 'UPnP', 8765: 'MediaRemote', 8060: 'Roku' };
  const KIND_ICON = {
    router: '<svg viewBox="0 0 24 24"><rect x="2" y="13" width="20" height="7" rx="2"/><path d="M6 17h.01M10 17h.01M8 13l-2-6M16 13l2-6"/></svg>',
    tv: tvIcon, pc: pcIcon,
    cast: '<svg viewBox="0 0 24 24"><path d="M2 16a6 6 0 0 1 6 6M2 12a10 10 0 0 1 10 10M2 20h.01"/><path d="M6 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-6"/></svg>',
    phone: '<svg viewBox="0 0 24 24"><rect x="6" y="2" width="12" height="20" rx="3"/><path d="M11 18h2"/></svg>',
    apple: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="12" rx="2"/><path d="m9 21 3-4 3 4z"/></svg>',
    printer: '<svg viewBox="0 0 24 24"><path d="M6 9V3h12v6"/><rect x="3" y="9" width="18" height="8" rx="2"/><path d="M7 14h10v7H7z"/></svg>',
    camera: '<svg viewBox="0 0 24 24"><path d="M3 7h12l5-3v12l-5-3H3z"/><circle cx="9" cy="10" r="2"/></svg>',
    iot: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M5 5a10 10 0 0 0 0 14M19 5a10 10 0 0 1 0 14M8 8a5 5 0 0 0 0 8M16 8a5 5 0 0 1 0 8"/></svg>',
    unknown: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.7M12 17h.01"/></svg>',
  };
  function classify(d, gateway) {
    const o = new Set(d.open || []);
    const t = [d.server, d.fname, d.manu, d.model, d.host].filter(Boolean).join(' ').toLowerCase();
    if (d.me) return ['phone', 'Este celular'];
    if (d.ip === gateway) return ['router', 'Router / módem'];
    if (o.has(8060) || /roku/.test(t)) return ['tv', 'TV Roku'];
    if (o.has(8008) || o.has(8009) || /chromecast|google ?tv|nest/.test(t)) return ['cast', 'Chromecast / Google TV'];
    if (o.has(62078) || /iphone|ipad/.test(t)) return ['phone', 'iPhone / iPad'];
    if (o.has(7000) || /airplay|apple ?tv|macbook|imac/.test(t)) return ['apple', 'Apple TV / Mac'];
    if (o.has(9100) || o.has(631) || /printer|impresora|epson|canon|brother|laserjet|deskjet/.test(t)) return ['printer', 'Impresora'];
    if (o.has(554) || /camera|cámara|ipcam|hikvision|dahua|ezviz|tapo/.test(t)) return ['camera', 'Cámara'];
    if (/samsung|lg|webos|tizen|bravia|hisense|tcl|vizio|smart ?tv|televis/.test(t)) return ['tv', 'Smart TV'];
    if (o.has(5555) || /android/.test(t)) return ['tv', 'Android / Android TV'];
    if (o.has(445) || o.has(139) || o.has(3389) || /desktop-|laptop-|windows/.test(t)) return ['pc', 'PC Windows'];
    if (o.has(548)) return ['pc', 'Mac'];
    if (o.has(22)) return ['pc', 'PC / servidor'];
    if (/xbox|playstation|ps4|ps5|nintendo|switch/.test(t)) return ['tv', 'Consola'];
    if (/galaxy|redmi|xiaomi|pixel|huawei|motorola|oppo|vivo|phone/.test(t)) return ['phone', 'Celular'];
    if (o.has(1883) || /esp|tuya|shelly|sonoff|alexa|echo|smart ?plug/.test(t)) return ['iot', 'Domótica'];
    if (o.has(80) || o.has(443) || o.has(8080) || o.has(5000)) return ['iot', 'Dispositivo con página web'];
    return ['unknown', 'Dispositivo'];
  }
  const others = $('others');
  function addOther(d, gateway) {
    const [kind, label] = classify(d, gateway);
    let li = others.querySelector(`[data-ip="${d.ip}"]`);
    if (!li) {
      li = document.createElement('li'); li.dataset.ip = d.ip;
      const items = Array.from(others.children);
      const key = (ip) => +ip.split('.').pop();
      const before = items.find((x) => key(x.dataset.ip) > key(d.ip));
      others.insertBefore(li, before || null);
    }
    li.className = d.me ? 'is-me' : '';
    const name = d.me ? `Este celular${d.model ? ' · ' + d.model : ''}` : (d.fname || (d.host ? d.host.split('.')[0] : '') || label);
    li.innerHTML = `${KIND_ICON[kind] || KIND_ICON.unknown}<div><b></b><small></small><div class="tags"></div></div><span class="kind"></span>`;
    li.querySelector('b').textContent = name;
    li.querySelector('small').textContent = d.ip + (d.manu || d.model ? ' · ' + [d.manu, d.model].filter(Boolean).join(' ') : '');
    li.querySelector('.kind').textContent = label;
    const tags = li.querySelector('.tags');
    [...new Set((d.open || []).map((p) => PORT_TAG[p]).filter(Boolean))].slice(0, 5).forEach((t) => { const i = document.createElement('i'); i.textContent = t; tags.appendChild(i); });
    $('grpOther').hidden = false; $('otherCount').textContent = `· ${others.children.length}`;
  }
  function nativeCall(fn, ...args) {
    return new Promise((res) => {
      const id = 'c' + (++nativeSeq); nativeCbs[id] = (r) => res(r.body);
      Android[fn](id, ...args);
      setTimeout(() => { if (nativeCbs[id]) { delete nativeCbs[id]; res(''); } }, 6000);
    });
  }
  async function upnpInfo(loc) {
    const r = await nativeReq('GET', loc, 2000); if (r.status !== 200) return {};
    const d = xml(r.body);
    return { fname: xtext(d, 'friendlyName'), manu: xtext(d, 'manufacturer'), model: xtext(d, 'modelName') };
  }

  $('scanBtn').addEventListener('click', async () => {
    if (scanning) return;
    { const n = netNow(); if (n.cellular && !n.wifi) { toast('Con datos móviles no se puede escanear: escribe la IP de Tailscale de tu PC (100.x.y.z)', true, 5000); $('ipInput').focus(); return; } }
    let net = {};
    try { net = window.Android && Android.netInfo ? JSON.parse(Android.netInfo()) : {}; } catch (_) { net = {}; }
    let ip = net.ip || '';
    try { if (!ip) ip = (window.Android && Android.getLocalIp()) || ''; } catch (_) {}
    if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip)) ip = ($('ipInput').value.match(/^\d+\.\d+\.\d+\.\d+/) || [cfg.host || ''])[0].split(':')[0];
    if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip)) { toast('No sé tu red: conéctate al Wi-Fi o escribe la IP', true); return; }
    scanning = true; haptic();
    const btn = $('scanBtn'), bar = $('scanBar'), fill = bar.firstElementChild;
    btn.classList.add('is-busy'); btn.querySelector('span').textContent = 'Escaneando…';
    bar.classList.add('on'); fill.style.width = '0';
    found.innerHTML = ''; others.innerHTML = ''; $('grpOther').hidden = true; $('grpCompat').hidden = true;
    const gateway = net.gateway || ip.split('.').slice(0, 3).join('.') + '.1';
    $('netInfo').innerHTML = `<span>Tu celular <b>${ip}</b></span><span>Router <b>${gateway}</b></span>`;
    let hits = 0;
    const native = hasNative() && !!Android.probeHost;
    const seen = {};                        // ip -> datos acumulados
    const compatAdd = (d) => { if (!found.querySelector(`[data-host="${d.host}"]`)) { hits++; addFound(d); $('grpCompat').hidden = false; haptic(6); } };

    if (native) addOther({ ip, me: true, model: net.model, open: [] }, gateway);

    // 1) SSDP: TVs, Chromecast, routers, impresoras… anuncian su nombre
    const ssdpTask = native ? Promise.all([nativeSsdp('roku:ecp'), nativeSsdp('ssdp:all', 3000)]).then(async ([rk, all]) => {
      for (const r of [...rk, ...all]) {
        const rip = r.ip || (String(r.loc).match(/\/\/([\d.]+)/) || [])[1]; if (!rip) continue;
        const d = (seen[rip] = seen[rip] || { ip: rip, open: [] });
        d.server = d.server || r.server;
        if (/roku:ecp/i.test(r.st) || /roku/i.test(r.server)) {
          const m = String(r.loc).match(/\/\/([\d.]+):(\d+)/);
          if (m) { const info = await rokuInfo(`${m[1]}:${m[2]}`); if (info) { compatAdd(info); d.fname = info.name; d.open.push(8060); } }
        } else if (r.loc && !d.fname) Object.assign(d, await upnpInfo(r.loc));
        if (rip !== ip) addOther(d, gateway);
      }
    }) : Promise.resolve();

    // 2) Recorre la subred: puertos típicos de cada tipo de equipo
    const base = ip.split('.').slice(0, 3).join('.');
    const hosts = Array.from({ length: 254 }, (_, i) => `${base}.${i + 1}`).filter((h) => h !== ip);
    let done = 0, idx = 0;
    async function worker() {
      while (idx < hosts.length) {
        const h = hosts[idx++];
        if (native) {
          let res = {}; try { res = JSON.parse(await nativeCall('probeHost', h, PORTS.join(','), 450)); } catch (_) { res = {}; }
          if (res.alive || (res.open && res.open.length) || seen[h]) {
            const d = (seen[h] = seen[h] || { ip: h, open: [] });
            d.open = [...new Set([...(d.open || []), ...(res.open || [])])];
            if (d.open.includes(PORT)) { const pc = await probe(`${h}:${PORT}`); if (pc) { compatAdd({ type: 'pc', host: `${h}:${PORT}`, name: pc.name || h }); d.fname = d.fname || pc.name; } }
            if (d.open.includes(ROKU_PORT) && !found.querySelector(`[data-host="${h}:${ROKU_PORT}"]`)) { const tv = await rokuInfo(`${h}:${ROKU_PORT}`); if (tv) { compatAdd(tv); d.fname = d.fname || tv.name; } }
            addOther(d, gateway);
            nativeCall('resolveName', h).then((n) => { if (n) { d.host = n; addOther(d, gateway); } });
          }
        } else {                             // navegador: solo PCs con MediaRemote
          const pc = await probe(`${h}:${PORT}`);
          if (pc) compatAdd({ type: 'pc', host: `${h}:${PORT}`, name: pc.name || h });
        }
        fill.style.width = `${(++done / hosts.length) * 100}%`;
      }
    }
    await Promise.all([ssdpTask, ...Array.from({ length: native ? 32 : 40 }, worker)]);
    scanning = false;
    btn.classList.remove('is-busy'); btn.querySelector('span').textContent = 'Escanear de nuevo';
    setTimeout(() => bar.classList.remove('on'), 400);
    const total = others.children.length;
    if (native) $('netInfo').insertAdjacentHTML('beforeend', `<span><b>${total}</b> dispositivos</span><span><b>${hits}</b> compatibles</span>`);
    if (!hits) { found.innerHTML = '<li class="empty">Ningún PC con MediaRemote ni TV Roku. Revisa que estén encendidos y en el mismo Wi-Fi.</li>'; $('grpCompat').hidden = false; }
    else if (hits === 1 && !hasCfg()) found.firstElementChild.click();
  });

  $('ipBtn').addEventListener('click', async () => {
    let v = $('ipInput').value.trim();
    if (!v) return;
    const ipOnly = v.replace(/:\d+$/, '');
    $('ipBtn').textContent = '…';
    let d = null;
    const port = (v.match(/:(\d+)$/) || [])[1];
    if (!port || +port === PORT) { const pc = await probe(`${ipOnly}:${PORT}`); if (pc) d = { type: 'pc', host: `${ipOnly}:${PORT}`, name: pc.name || ipOnly }; }
    if (!d && (!port || +port === ROKU_PORT)) d = await rokuInfo(`${ipOnly}:${ROKU_PORT}`);
    $('ipBtn').textContent = 'Usar';
    if (!d) { toast('No responde ' + ipOnly + ' (ni PC ni Roku)', true); return; }
    choose(d, addFound(d));
  });
  $('ipInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('ipBtn').click(); });

  const otp = MK.liquidOTP($('otp'), {
    length: 4, slotWidth: 50, errorText: 'PIN incorrecto', okText: 'Conectado',
    verify: async (code) => {
      if (!target) return false;
      try { const r = await req(target.host, '/ping', { k: code }, 2500); return !!(r.body && r.body.auth); } catch (_) { return false; }
    },
    onVerified: (code) => {
      haptic(20);
      connectTo({ ...target, type: 'pc', pin: code });
      setTimeout(() => { $('pinCard').hidden = true; }, 2200);
    },
  });

  // ---------------- modo de la interfaz: PC o Roku TV ----------------
  const TXT = {
    pc:   { pad: 'Trackpad', padTitle: 'Trackpad', padSub: '1 dedo mueve · toca = clic · 2 dedos desplazan', hint: 'Toca con 2 dedos para clic derecho<br>Mantén pulsado para arrastrar',
            l: 'Izquierdo', r: 'Derecho', search: 'Buscar <kbd>/</kbd>', third: 'Doble clic', keysSub: 'Se envían a la ventana activa del PC', mid: 'Espacio',
            prev: 'Anterior', next: 'Siguiente', sb: 'Retroceder 10 segundos', sf: 'Adelantar 10 segundos' },
    roku: { pad: 'Control', padTitle: 'Control', padSub: 'Desliza para moverte · toca = OK · 2 dedos = Atrás', hint: 'Desliza ↑ ↓ ← → como en el control remoto<br>Toca con 2 dedos para volver',
            l: 'Atrás', r: 'Inicio', search: 'Buscar', third: 'Opciones ✱', keysSub: 'Control de tu TV Roku', mid: 'OK',
            prev: 'Retroceder', next: 'Adelantar', sb: 'Repetir últimos segundos', sf: 'Saltar adelante' },
  };
  function applyMode() {
    const m = isRoku() ? 'roku' : 'pc', t = TXT[m];
    app.classList.toggle('mode-roku', m === 'roku');
    tabBtns.find((b) => b.dataset.view === 'pad').querySelector('span:last-child').textContent = t.pad;
    document.querySelector('.view--pad .vhead h2').textContent = t.padTitle;
    document.querySelector('.view--pad .vhead p').textContent = t.padSub;
    $('padHint').innerHTML = t.hint;
    document.querySelector('[data-mouse="l"] span').textContent = t.l;
    document.querySelector('[data-mouse="r"] span').textContent = t.r;
    $('searchKey').querySelector('span').innerHTML = t.search;
    $('dblClick').querySelector('span').textContent = t.third;
    document.querySelector('[data-mk-view-id="keys"] .vhead p').textContent = t.keysSub;
    document.querySelector('[data-key="space"] span').textContent = t.mid;
    document.querySelector('[data-cmd="prev"]').setAttribute('aria-label', t.prev);
    document.querySelector('[data-cmd="next"]').setAttribute('aria-label', t.next);
    document.querySelector('[data-cmd="seekback"]').setAttribute('aria-label', t.sb);
    document.querySelector('[data-cmd="seekfwd"]').setAttribute('aria-label', t.sf);
    if (m === 'pc') $('art').classList.remove('has-icon');
  }
  document.querySelectorAll('[data-roku]').forEach((b) => b.addEventListener('click', () => { jelly(b); send(b.dataset.roku); }));

  // ---------------- fuera de casa / ahorro de datos ----------------
  const openUrl = (u) => { if (window.Android && Android.openUrl) Android.openUrl(u); else window.open(u, '_blank'); };
  $('tsPhone').addEventListener('click', () => openUrl('https://play.google.com/store/apps/details?id=com.tailscale.ipn'));
  $('tsPc').addEventListener('click', () => { openUrl('https://tailscale.com/download/windows'); toast('Ábrelo en el PC: tailscale.com/download'); });
  const dsBtn = $('dataSaver');
  dsBtn.setAttribute('aria-pressed', String(dataSaverOn));
  dsBtn.addEventListener('click', () => {
    dataSaverOn = !dataSaverOn; dsBtn.setAttribute('aria-pressed', String(dataSaverOn)); haptic(8);
    try { localStorage.setItem('mr.datasaver', dataSaverOn ? '1' : '0'); } catch (_) {}
    restartScreen(); if (audioOut !== 'pc') setAudioOut(audioOut);
  });
  let lastNetKind = '';
  function renderNet() {
    const n = netNow(), el = $('netNow');
    if (!('wifi' in n)) { el.textContent = 'Red actual: —'; return; }
    const kind = n.wifi ? 'wifi' : n.cellular ? 'cell' : 'other';
    el.textContent = 'Red actual: ' + (n.wifi ? 'Wi-Fi' : n.cellular ? 'Datos móviles' : 'otra') + (n.vpn ? ' · Tailscale/VPN activo' : '') +
      (hasCfg() && isTailscale(cfg.host) ? ' · conectado por Tailscale' : '');
    el.classList.toggle('cell', kind === 'cell');
    if (lastNetKind && kind !== lastNetKind) {        // cambió la red: reajustamos calidad
      if (kind === 'cell' && hasCfg() && !isTailscale(cfg.host) && !isRoku()) toast('Pasaste a datos móviles: para seguir conectado usa la IP de Tailscale de tu PC', true, 5000);
      restartScreen(); if (audioOut !== 'pc') setAudioOut(audioOut);
    }
    lastNetKind = kind;
  }
  renderNet(); setInterval(renderNet, 3000);

  // ---------------- arranque ----------------
  if (cfg.host) $('ipInput').value = cfg.host.replace(/:\d+$/, '');
  devices.forEach((d) => addFound(d, true));
  if (devices.length) $('grpCompat').hidden = false;
  applyMode();
  setOnline(false, hasCfg());
  if (hasCfg()) poll();
  else setTimeout(() => goTo('connect'), 500);
})();
