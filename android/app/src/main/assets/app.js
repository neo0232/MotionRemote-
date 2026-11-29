(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const PORT = 8765;
  const app = $('app');

  // ---------------- configuración ----------------
  let cfg = {};
  try { cfg = JSON.parse(localStorage.getItem('mr.cfg') || '{}'); } catch (_) { cfg = {}; }
  const saveCfg = () => { try { localStorage.setItem('mr.cfg', JSON.stringify(cfg)); } catch (_) {} };
  const hasCfg = () => !!(cfg.host && cfg.pin);

  const haptic = (ms = 10) => { try { navigator.vibrate && navigator.vibrate(ms); } catch (_) {} };

  let toastT = 0;
  function toast(msg, err = false) {
    const t = $('toast');
    t.textContent = msg; t.classList.toggle('err', err); t.classList.add('on');
    clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 2400);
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

  // ---------------- vistas + tab bar ----------------
  const views = MK.glassViews(app);
  const tabBtns = Array.from(document.querySelectorAll('#tabs .mk-tab'));
  const tabs = MK.tabbar($('tabs'), { variant: 'wave', onChange: (i, t) => { haptic(8); views.show(t.dataset.view); } });
  const goTo = (view) => { const i = tabBtns.findIndex((b) => b.dataset.view === view); if (i >= 0 && tabs.index !== i) tabs.select(i); };
  window.onBack = () => { if (document.getElementById('kbar').classList.contains('is-open')) { closeKbar(); return true; } if (tabs.index !== 0) { goTo('player'); return true; } return false; };
  $('pcPill').addEventListener('click', () => goTo('connect'));

  // ---------------- conexión / estado ----------------
  let online = false;
  function setOnline(on, waiting = false) {
    online = on;
    $('dot').className = 'dot' + (on ? ' on' : waiting ? ' wait' : '');
    $('pcName').textContent = hasCfg() ? (cfg.name || cfg.host) + (on ? '' : waiting ? ' · conectando…' : ' · sin respuesta') : 'Sin conectar';
    $('badge').hidden = on;
  }

  async function send(a, extra = {}) {
    if (!hasCfg()) { toast('Conecta primero tu PC', true); goTo('connect'); return null; }
    haptic();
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
    $('volHint').hidden = exact;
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
    fingers.set(e.pointerId, { x, y, sx: x, sy: y, t: performance.now(), dot });
    if (!gesture) gesture = { kind: 'move', t0: performance.now(), maxPointers: 1, travel: 0 };
    gesture.maxPointers = Math.max(gesture.maxPointers, fingers.size);
    clearTimeout(lpTimer);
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
    if (g.kind === 'drag') { enqueue('/m', { b: 'lup' }); pad.classList.remove('is-dragging'); haptic(8); }
    else if (quick && g.maxPointers >= 2) { enqueue('/m', { b: 'rclick' }); ripple(f.x, f.y, true); haptic(14); badge('Clic derecho'); }
    else if (quick) { enqueue('/m', { b: 'lclick' }); ripple(f.x, f.y); haptic(8); setTimeout(poll, 350); }
  }
  ['pointerup', 'pointercancel'].forEach((ev) => pad.addEventListener(ev, endFinger));
  pad.addEventListener('contextmenu', (e) => e.preventDefault());

  document.querySelectorAll('[data-mouse]').forEach((b) => {
    const btn = b.dataset.mouse; let down = false;
    const up = () => { if (!down) return; down = false; b.classList.remove('is-down'); enqueue('/m', { b: btn + 'up' }); setTimeout(poll, 350); };
    b.addEventListener('pointerdown', (e) => { e.preventDefault(); b.setPointerCapture(e.pointerId); down = true; b.classList.add('is-down'); haptic(8); enqueue('/m', { b: btn + 'down' }); });
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((ev) => b.addEventListener(ev, up));
    b.addEventListener('contextmenu', (e) => e.preventDefault());
  });
  $('dblClick').addEventListener('click', () => { haptic(); enqueue('/m', { b: 'dblclick' }); setTimeout(poll, 350); });
  $('searchKey').addEventListener('click', () => { haptic(); enqueue('/type', { t: '/' }); setTimeout(poll, 400); });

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
    else t.textContent = 'Escribiendo en el PC (ventana activa)';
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

  // ---------------- sondeo ----------------
  let pollT = 0, fails = 0;
  async function poll() {
    clearTimeout(pollT);
    if (!hasCfg()) return;
    if (document.hidden) { pollT = setTimeout(poll, 2000); return; }
    try {
      const r = await api('/state', {}, 2200);
      if (r.status === 401) { setOnline(false); toast('PIN incorrecto — vuelve a conectar', true); goTo('connect'); return; }
      fails = 0; setOnline(true);
      const st = r.body;
      if (st.busy) { pollT = setTimeout(poll, 800); return; }
      renderMeta(st); renderVolume(st); onFocusState(st);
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

  // ---------------- buscar PCs ----------------
  const found = $('found');
  let target = null, scanning = false;
  const pcIcon = '<svg viewBox="0 0 24 24"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/></svg>';

  function addFound(host, name) {
    if (found.querySelector(`[data-host="${host}"]`)) return;
    found.querySelector('.empty')?.remove();
    const li = document.createElement('li'); li.dataset.host = host;
    li.innerHTML = `${pcIcon}<div><b></b><small>${host}</small></div>`;
    li.querySelector('b').textContent = name;
    li.addEventListener('click', () => choose(host, name, li));
    found.appendChild(li);
  }

  function choose(host, name, li) {
    haptic();
    target = { host, name };
    found.querySelectorAll('li').forEach((x) => x.classList.toggle('is-sel', x === li));
    $('pinHost').textContent = name; $('pinCard').hidden = false;
    otp.reset(); setTimeout(() => otp.focus(), 250);
    $('pinCard').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  const probe = async (host) => {
    try { const r = await req(host, '/ping', {}, 900); return r.body && r.body.app === 'mediaremote' ? r.body : null; } catch (_) { return null; }
  };

  $('scanBtn').addEventListener('click', async () => {
    if (scanning) return;
    let ip = '';
    try { ip = (window.Android && Android.getLocalIp()) || ''; } catch (_) {}
    if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip)) ip = ($('ipInput').value.match(/^\d+\.\d+\.\d+\.\d+/) || [cfg.host || ''])[0].split(':')[0];
    if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip)) { toast('No sé tu red: conéctate al Wi-Fi o escribe la IP', true); return; }
    scanning = true; haptic();
    const btn = $('scanBtn'), bar = $('scanBar'), fill = bar.firstElementChild;
    btn.classList.add('is-busy'); btn.querySelector('span').textContent = 'Buscando…';
    bar.classList.add('on'); fill.style.width = '0';
    found.innerHTML = '';
    const base = ip.split('.').slice(0, 3).join('.');
    const hosts = Array.from({ length: 254 }, (_, i) => `${base}.${i + 1}`).filter((h) => h !== ip);
    let done = 0, idx = 0, hits = 0;
    async function worker() {
      while (idx < hosts.length) {
        const h = hosts[idx++];
        const res = await probe(`${h}:${PORT}`);
        if (res) { hits++; addFound(`${h}:${PORT}`, res.name || h); haptic(6); }
        fill.style.width = `${(++done / hosts.length) * 100}%`;
      }
    }
    await Promise.all(Array.from({ length: 40 }, worker));
    scanning = false;
    btn.classList.remove('is-busy'); btn.querySelector('span').textContent = 'Buscar de nuevo';
    setTimeout(() => bar.classList.remove('on'), 400);
    if (!hits) found.innerHTML = '<li class="empty">No encontré ningún PC. ¿Está abierto MediaRemote y en el mismo Wi-Fi?</li>';
    else if (hits === 1) found.firstElementChild.click();
  });

  $('ipBtn').addEventListener('click', async () => {
    let v = $('ipInput').value.trim();
    if (!v) return;
    if (!/:\d+$/.test(v)) v += ':' + PORT;
    $('ipBtn').textContent = '…';
    const res = await probe(v);
    $('ipBtn').textContent = 'Usar';
    if (!res) { toast('No responde ' + v, true); return; }
    found.querySelector('.empty')?.remove();
    addFound(v, res.name || v);
    choose(v, res.name || v, found.querySelector(`[data-host="${v}"]`));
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
      cfg = { host: target.host, name: target.name, pin: code }; saveCfg();
      setOnline(true); toast('Conectado a ' + target.name);
      setTimeout(() => { goTo('player'); poll(); }, 1100);
      setTimeout(() => { $('pinCard').hidden = true; }, 2200);
    },
  });

  // ---------------- arranque ----------------
  if (cfg.host) $('ipInput').value = cfg.host.replace(':' + PORT, '');
  setOnline(false, hasCfg());
  if (hasCfg()) poll();
  else setTimeout(() => goTo('connect'), 500);
})();
