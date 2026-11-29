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
  window.onBack = () => { if (tabs.index !== 0) { goTo('player'); return true; } return false; };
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
      renderMeta(st); renderVolume(st);
      if (typeof st.playing === 'boolean' && Date.now() > ignorePlayUntil) setPlaying(st.playing);
      const hasTl = st.duration > 0;
      $('progress').classList.toggle('is-off', !hasTl);
      if (hasTl) { prog.pos = st.position; prog.dur = st.duration; prog.at = performance.now(); }
      else { $('progFill').style.width = '0'; $('tPos').textContent = '0:00'; $('tDur').textContent = '0:00'; }
    } catch (_) { fails++; setOnline(false, fails < 3); }
    pollT = setTimeout(poll, online ? 1000 : 2500);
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
