(function (global) {
  'use strict';
  const reduceMotion = () => global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const wait = (ms) => new Promise((r) => setTimeout(r, reduceMotion() ? 0 : ms));

  // Spring: v += (k·(target − x) − c·v)·dt ; x += v·dt
  class Spring {
    constructor({ stiffness = 170, damping = 26, mass = 1, value = 0, precision = 0.01, onUpdate } = {}) {
      Object.assign(this, { stiffness, damping, mass, value, target: value, velocity: 0, precision, onUpdate });
      this._raf = 0; this._last = 0;
    }
    set(target) {
      this.target = target;
      if (reduceMotion()) { this.value = target; this.velocity = 0; this.onUpdate && this.onUpdate(this.value, 0); return; }
      if (!this._raf) { this._last = performance.now(); this._raf = requestAnimationFrame((t) => this._tick(t)); }
    }
    jump(value) { this.value = this.target = value; this.velocity = 0; this.onUpdate && this.onUpdate(value, 0); }
    _tick(now) {
      let dt = Math.min(0.064, (now - this._last) / 1000); this._last = now;
      const steps = Math.ceil(dt / 0.008); dt /= steps;
      for (let i = 0; i < steps; i++) {
        const force = this.stiffness * (this.target - this.value) - this.damping * this.velocity;
        this.velocity += (force / this.mass) * dt;
        this.value += this.velocity * dt;
      }
      const done = Math.abs(this.velocity) < this.precision && Math.abs(this.target - this.value) < this.precision;
      if (done) { this.value = this.target; this.velocity = 0; }
      this.onUpdate && this.onUpdate(this.value, this.velocity);
      this._raf = done ? 0 : requestAnimationFrame((t) => this._tick(t));
    }
  }

  function liquidGroup(root, { exclusive = true, onChange } = {}) {
    const items = $$('.mk-liquid', root);
    items.forEach((btn) => {
      if (!btn.hasAttribute('aria-pressed')) btn.setAttribute('aria-pressed', 'false');
      btn.addEventListener('pointerdown', (e) => {
        const r = btn.getBoundingClientRect();
        btn.style.setProperty('--x', `${((e.clientX - r.left) / r.width) * 100}%`);
        btn.style.setProperty('--y', `${((e.clientY - r.top) / r.height) * 100}%`);
      });
      btn.addEventListener('click', () => {
        const on = btn.getAttribute('aria-pressed') !== 'true';
        if (exclusive) items.forEach((b) => b !== btn && b.setAttribute('aria-pressed', 'false'));
        btn.setAttribute('aria-pressed', String(on));
        btn.classList.remove('is-jelly'); void btn.offsetWidth; btn.classList.add('is-jelly');
        onChange && onChange(on ? btn : null);
      });
    });
    return { items };
  }

  function liquidOTP(root, { length = 6, verify = () => true, onVerified, slotWidth = 46, errorText = 'Código incorrecto', okText = 'Verificado' } = {}) {
    root.classList.add('mk-lotp');
    root.innerHTML = `
      <input class="mk-lotp__input" inputmode="numeric" autocomplete="one-time-code" maxlength="${length}" aria-label="Código de verificación">
      <div class="mk-lotp__row">
        ${Array.from({ length }, () => '<div class="mk-lotp__slot"><span class="mk-lotp__digit"></span></div>').join('')}
        <div class="mk-lotp__line"></div><div class="mk-lotp__caret"></div>
      </div>
      <div class="mk-lotp__msg">${errorText}</div>
      <div class="mk-lotp__check"><svg viewBox="0 0 64 64"><circle cx="32" cy="32" r="28"/><path d="M21 33l8 8 15-17"/></svg><span>${okText}</span></div>`;
    const input = $('.mk-lotp__input', root), slots = $$('.mk-lotp__slot', root);
    const line = $('.mk-lotp__line', root), caret = $('.mk-lotp__caret', root);
    slots.forEach((s) => (s.style.width = slotWidth + 'px'));
    let busy = false;
    const lineSpring = new Spring({ stiffness: 260, damping: 24, onUpdate: (v) => (line.style.width = `${Math.max(0, v)}px`) });
    const caretSpring = new Spring({
      stiffness: 320, damping: 22,
      onUpdate: (v, vel) => {
        const stretch = 1 + Math.min(Math.abs(vel) / 500, 1.6);
        caret.style.transform = `translateX(${v}px) scale(${stretch}, ${1 / Math.sqrt(stretch)})`;
      },
    });
    caretSpring.jump(slotWidth / 2);
    function render() {
      const val = input.value;
      slots.forEach((s, i) => { s.classList.toggle('is-filled', i < val.length); if (i < val.length) $('.mk-lotp__digit', s).textContent = val[i]; });
      lineSpring.set(val.length * slotWidth);
      caretSpring.set(Math.min(val.length, length - 1) * slotWidth + slotWidth / 2);
      caret.style.opacity = val.length >= length || document.activeElement !== input ? '0' : '1';
    }
    async function clear() {
      for (let i = slots.length - 1; i >= 0; i--) { slots[i].classList.remove('is-filled'); await wait(45); }
      input.value = ''; render();
    }
    async function submit(code) {
      busy = true; input.readOnly = true;
      const ok = await verify(code);
      if (!ok) {
        root.classList.add('is-error'); await wait(900); await clear(); root.classList.remove('is-error'); busy = false; input.readOnly = false; input.focus(); return;
      }
      root.classList.add('is-collapsing');
      const mid = (slots.length * slotWidth) / 2;
      slots.forEach((s, i) => { s.style.transform = `translateX(${mid - (i * slotWidth + slotWidth / 2)}px) scale(.3)`; s.style.opacity = '0'; s.style.filter = 'blur(4px)'; });
      await wait(560);
      root.classList.add('is-verified'); input.blur(); input.disabled = true;
      onVerified && onVerified(code);
    }
    input.addEventListener('input', () => {
      input.value = input.value.replace(/\D/g, '').slice(0, length); render();
      if (input.value.length === length) submit(input.value);
    });
    input.addEventListener('focus', render); input.addEventListener('blur', render);
    render();
    return {
      reset() { busy = false; input.disabled = false; input.readOnly = false; root.classList.remove('is-error', 'is-collapsing', 'is-verified'); slots.forEach((s) => (s.style.cssText = `width:${slotWidth}px`)); input.value = ''; render(); },
      focus() { input.focus(); },
    };
  }

  function nav(root, { onChange } = {}) {
    const links = $$('.mk-nav__link', root);
    root.setAttribute('role', root.getAttribute('role') || 'tablist');
    const select = (link) => {
      links.forEach((l) => { l.classList.toggle('is-active', l === link); l.setAttribute('aria-selected', String(l === link)); });
      onChange && onChange(link);
    };
    links.forEach((l, i) => {
      l.setAttribute('role', 'tab');
      l.addEventListener('click', () => select(l));
      l.addEventListener('keydown', (e) => {
        const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
        if (d) { const n = links[(i + d + links.length) % links.length]; n.focus(); select(n); }
      });
    });
    return { select };
  }

  function neuOTP(root, { verify = () => true, onVerified } = {}) {
    const inputs = $$('.mk-neu-otp input', root), btn = $('.mk-neu-btn', root);
    const code = () => inputs.map((i) => i.value).join('');
    const paint = () => inputs.forEach((inp, i) => { inp.classList.toggle('is-filled', !!inp.value); inp.classList.toggle('is-last', !!inp.value && i === code().length - 1); });
    inputs.forEach((inp, i) => {
      inp.setAttribute('inputmode', 'numeric'); inp.maxLength = 1;
      inp.addEventListener('input', () => { inp.value = inp.value.replace(/\D/g, '').slice(-1); paint(); if (inp.value && inputs[i + 1]) inputs[i + 1].focus(); });
      inp.addEventListener('keydown', (e) => { if (e.key === 'Backspace' && !inp.value && inputs[i - 1]) { inputs[i - 1].focus(); inputs[i - 1].value = ''; paint(); } });
      inp.addEventListener('paste', (e) => {
        const t = (e.clipboardData.getData('text') || '').replace(/\D/g, '').slice(0, inputs.length); if (!t) return;
        e.preventDefault(); inputs.forEach((x, j) => (x.value = t[j] || '')); paint(); (inputs[t.length] || inputs[inputs.length - 1]).focus();
      });
    });
    btn && btn.addEventListener('click', async () => {
      const c = code(); if (c.length < inputs.length) { root.classList.remove('is-error'); void root.offsetWidth; root.classList.add('is-error'); return; }
      if (await verify(c)) { root.classList.remove('is-error'); root.classList.add('is-verified'); onVerified && onVerified(c); }
      else { root.classList.remove('is-error'); void root.offsetWidth; root.classList.add('is-error'); }
    });
    return { reset() { root.classList.remove('is-verified', 'is-error'); inputs.forEach((i) => (i.value = '')); paint(); inputs[0].focus(); } };
  }

  function auth(root) {
    const go = (mode) => {
      root.classList.add('is-moving'); root.classList.toggle('is-signup', mode === 'signup');
      setTimeout(() => root.classList.remove('is-moving'), reduceMotion() ? 0 : 800);
    };
    $$('[data-mk-auth]', root).forEach((b) => b.addEventListener('click', (e) => { e.preventDefault(); go(b.dataset.mkAuth); }));
    return { go };
  }

  function bento(root, { duration = 520 } = {}) {
    const kids = () => Array.from(root.children);
    const cols = () => getComputedStyle(root).gridTemplateColumns.split(' ').length;
    const snap = () => new Map(kids().map((k) => [k, k.getBoundingClientRect()]));
    let last = snap(), lastCols = cols();
    const ro = new ResizeObserver(() => {
      const now = snap(), c = cols();
      if (c !== lastCols && !reduceMotion()) {
        kids().forEach((k) => {
          const a = last.get(k), b = now.get(k); if (!a || !b) return;
          const dx = a.left - b.left, dy = a.top - b.top, sx = a.width / b.width, sy = a.height / b.height;
          k.animate([{ transformOrigin: '0 0', transform: `translate(${dx}px,${dy}px) scale(${sx},${sy})` }, { transformOrigin: '0 0', transform: 'none' }],
            { duration, easing: 'cubic-bezier(.22,1,.36,1)' });
        });
      }
      last = now; lastCols = c;
    });
    ro.observe(root);
    return { destroy: () => ro.disconnect() };
  }

  function speedDial(root, { radius = 96, from = -90, to = 0 } = {}) {
    const items = $$('.mk-dial__item', root), fab = $('.mk-dial__fab', root);
    items.forEach((it, i) => {
      const a = ((from + ((to - from) * i) / Math.max(1, items.length - 1)) * Math.PI) / 180;
      it.style.setProperty('--tx', `${Math.cos(a) * radius}px`);
      it.style.setProperty('--ty', `${Math.sin(a) * radius}px`);
      it.style.setProperty('--i', i);
    });
    const set = (open) => {
      root.classList.toggle('is-open', open); fab.setAttribute('aria-expanded', String(open));
      items.forEach((it, i) => it.style.setProperty('--i', open ? i : items.length - 1 - i));
    };
    fab.addEventListener('click', () => set(!root.classList.contains('is-open')));
    return { open: () => set(true), close: () => set(false) };
  }

  function slider(root, { min = 0, max = 100, value = 40, trails = 3, onInput } = {}) {
    root.classList.add('mk-slider');
    root.innerHTML = `${Array.from({ length: trails }, () => '<div class="mk-slider__ghost"></div>').join('')}
      <div class="mk-slider__bubble"></div>
      <div class="mk-slider__track"><div class="mk-slider__fill"></div><div class="mk-slider__thumb" role="slider" tabindex="0" aria-valuemin="${min}" aria-valuemax="${max}"></div></div>`;
    const track = $('.mk-slider__track', root), fill = $('.mk-slider__fill', root), thumb = $('.mk-slider__thumb', root), bubble = $('.mk-slider__bubble', root);
    const ghosts = $$('.mk-slider__ghost', root);
    const toVal = (px) => Math.round(min + (clamp(px / track.clientWidth, 0, 1)) * (max - min));
    let bx = 0;
    const bubbleSpring = new Spring({ stiffness: 420, damping: 30, onUpdate: (x) => { bx = x; bubble.style.left = x + 'px'; } });
    const ghostSprings = ghosts.map((g, i) => new Spring({
      stiffness: 200 - i * 50, damping: 18 - i * 3,
      onUpdate: (x) => {
        g.style.left = x + 'px'; g.textContent = toVal(x);
        const dist = Math.abs(x - bx);
        g.style.opacity = root.classList.contains('is-grabbed') ? String(clamp(dist / 40, 0, 1) * (0.45 - i * 0.12)) : '0';
        g.style.transform = `translateX(-50%) scale(${0.9 - i * 0.08})`; g.style.filter = `blur(${i * 0.6}px)`;
      },
    }));
    function setValue(v, animate = true) {
      value = clamp(v, min, max);
      const px = ((value - min) / (max - min)) * track.clientWidth;
      thumb.style.left = px + 'px'; fill.style.width = px + 'px'; bubble.textContent = value;
      thumb.setAttribute('aria-valuenow', value);
      if (animate) { bubbleSpring.set(px); ghostSprings.forEach((s) => s.set(px)); } else { bubbleSpring.jump(px); ghostSprings.forEach((s) => s.jump(px)); }
      onInput && onInput(value);
    }
    const fromEvent = (e) => setValue(toVal(e.clientX - track.getBoundingClientRect().left));
    root.addEventListener('pointerdown', (e) => { root.setPointerCapture(e.pointerId); root.classList.add('is-grabbed'); fromEvent(e); });
    root.addEventListener('pointermove', (e) => root.classList.contains('is-grabbed') && fromEvent(e));
    const release = () => { root.classList.remove('is-grabbed'); ghosts.forEach((g) => (g.style.opacity = '0')); };
    root.addEventListener('pointerup', release); root.addEventListener('pointercancel', release);
    thumb.addEventListener('keydown', (e) => { const d = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key]; if (d) { e.preventDefault(); setValue(value + d); } });
    requestAnimationFrame(() => setValue(value, false));
    return { setValue, get value() { return value; } };
  }

  function largeTitle(root, { from = 34, to = 18, distance = 64 } = {}) {
    const bar = $('.mk-largetitle__bar', root), title = $('.mk-largetitle__title', root);
    const barH = bar.offsetHeight, startTop = parseFloat(getComputedStyle(title).top) || barH;
    const update = () => {
      const p = clamp(root.scrollTop / distance, 0, 1), s = 1 - p * (1 - to / from);
      const finalLeft = (bar.clientWidth - title.offsetWidth * (to / from)) / 2, startLeft = title.offsetLeft;
      const ty = p * ((barH - from * s) / 2 - startTop), tx = p * (finalLeft - startLeft);
      title.style.transform = `translate(${tx}px, ${ty}px) scale(${s})`;
      bar.style.setProperty('--p', p.toFixed(3));
    };
    root.addEventListener('scroll', update, { passive: true }); update();
    return { update };
  }

  function longPress(el, { hold = 400, onLift, onRelease } = {}) {
    el.classList.add('mk-press');
    let timer = 0, sx = 0, sy = 0;
    const cancel = () => {
      clearTimeout(timer);
      const wasLifted = el.classList.contains('is-lifted');
      el.classList.remove('is-sinking', 'is-lifted');
      if (wasLifted && onRelease) onRelease(el);
    };
    el.addEventListener('pointerdown', (e) => {
      sx = e.clientX; sy = e.clientY; el.classList.add('is-sinking');
      timer = setTimeout(() => {
        el.classList.remove('is-sinking'); el.classList.add('is-lifted');
        navigator.vibrate && navigator.vibrate(10);
        onLift && onLift(el);
      }, hold);
    });
    el.addEventListener('pointermove', (e) => { if (Math.hypot(e.clientX - sx, e.clientY - sy) > 8 && !el.classList.contains('is-lifted')) cancel(); });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => el.addEventListener(ev, cancel));
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    return { cancel };
  }

  function dots(root, { count = 4, index = 0, onChange } = {}) {
    root.classList.add('mk-dots');
    root.innerHTML = Array.from({ length: count }, (_, i) => `<button class="mk-dots__dot" aria-label="Página ${i + 1}"></button>`).join('') + '<span class="mk-dots__ind"></span>';
    const ds = $$('.mk-dots__dot', root), ind = $('.mk-dots__ind', root);
    const place = (i) => { const d = ds[i]; ind.style.left = d.offsetLeft + 'px'; ind.style.right = root.clientWidth - d.offsetLeft - d.offsetWidth + 'px'; };
    function go(i) {
      i = clamp(i, 0, count - 1); if (i === index) return;
      ind.classList.toggle('to-right', i > index); ind.classList.toggle('to-left', i < index);
      index = i; place(i); ds.forEach((d, j) => d.setAttribute('aria-current', j === i ? 'true' : 'false'));
      onChange && onChange(i);
    }
    ds.forEach((d, i) => d.addEventListener('click', () => go(i)));
    requestAnimationFrame(() => { ind.style.transition = 'none'; place(index); void ind.offsetWidth; ind.style.transition = ''; });
    return { go, next: () => go((index + 1) % count), prev: () => go((index - 1 + count) % count), get index() { return index; } };
  }

  function pushMenu(root) {
    const toggle = (open = !root.classList.contains('is-open')) => root.classList.toggle('is-open', open);
    $$('[data-mk-push-toggle]', root).forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); toggle(); }));
    $('.mk-push__page', root).addEventListener('click', () => root.classList.contains('is-open') && toggle(false));
    return { open: () => toggle(true), close: () => toggle(false), toggle };
  }

  // Glass tab bar — variant: 'wave' | 'spotlight' | 'bubble' | 'gooey'
  function tabbar(root, { variant = 'wave', onChange } = {}) {
    root.classList.add('mk-tabbar', `mk-tabbar--${variant}`);
    root.setAttribute('role', 'tablist');
    const tabs = $$('.mk-tab', root);
    let active = Math.max(0, tabs.findIndex((t) => t.classList.contains('is-active')));
    const cx = (i) => tabs[i].offsetLeft + tabs[i].offsetWidth / 2;
    const NS = 'http://www.w3.org/2000/svg';
    let spring, extra = {};

    if (variant === 'wave') {
      const svg = document.createElementNS(NS, 'svg'); svg.classList.add('mk-tabbar__fx');
      const path = document.createElementNS(NS, 'path'); svg.appendChild(path); root.prepend(svg);
      const draw = (c, vel = 0) => {
        const W = root.offsetWidth + 4, H = root.offsetHeight + 4, base = H - 2, top = 3, r = H / 2;
        const tw = tabs[0].offsetWidth;
        const w = Math.min(46, tw * 0.62) + Math.min(Math.abs(vel) / 30, tw * 0.3);
        const x = c + 2, wl = Math.min(w, (x - 2) / 1.25), wr = Math.min(w, (W - 2 - x) / 1.25);
        const L = x - wl * 1.25, R = x + wr * 1.25;
        const left = L > r ? `M ${r * 0.35},${base - r * 0.55} Q ${r * 0.6},${base} ${r},${base} L ${L},${base}` : `M ${L},${base}`;
        const right = R < W - r ? `L ${W - r},${base} Q ${W - r * 0.6},${base} ${W - r * 0.35},${base - r * 0.55}` : '';
        path.setAttribute('d', `${left} C ${x - wl * 0.55},${base} ${x - wl * 0.75},${top} ${x},${top} C ${x + wr * 0.75},${top} ${x + wr * 0.55},${base} ${R},${base} ${right}`);
      };
      spring = new Spring({ stiffness: 230, damping: 24, onUpdate: draw });
      const pop = document.createElement('div'); pop.className = 'mk-tabbar__pop';
      pop.innerHTML = '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg><input aria-label="Buscar">';
      root.appendChild(pop); extra.pop = pop;
    }
    if (variant === 'spotlight') {
      const lamp = document.createElement('span'); lamp.className = 'mk-tabbar__lamp'; root.prepend(lamp);
      spring = new Spring({ stiffness: 260, damping: 26, onUpdate: (x, v) => {
        const tilt = clamp(v / 120, -12, 12);
        lamp.style.transform = `translateX(${x}px) skewX(${-tilt}deg)`;
      } });
    }
    if (variant === 'bubble') {
      const wrap = document.createElement('div'); wrap.className = 'mk-tabbar__shape-wrap';
      const shape = document.createElement('div'); shape.className = 'mk-tabbar__shape'; wrap.appendChild(shape); root.prepend(wrap);
      const orb = document.createElement('span'); orb.className = 'mk-tabbar__orb'; root.appendChild(orb);
      const shapeAt = (c) => {
        const W = root.offsetWidth, H = root.offsetHeight, T = 32, R = (H - T) / 2, bw = 62, bh = 26;
        const pill = `M ${R},${T} L ${W - R},${T} A ${R} ${R} 0 0 1 ${W - R},${H} L ${R},${H} A ${R} ${R} 0 0 1 ${R},${T} Z`;
        const bl = Math.min(bw, c), br = Math.min(bw, W - c);
        const bump = `M ${c - bl},${T + 12} L ${c - bl},${T} C ${c - bl * 0.55},${T} ${c - bl * 0.6},${T - bh} ${c},${T - bh} C ${c + br * 0.6},${T - bh} ${c + br * 0.55},${T} ${c + br},${T} L ${c + br},${T + 12} Z`;
        shape.style.clipPath = `path('${pill} ${bump}')`;
      };
      const orbSpring = new Spring({ stiffness: 170, damping: 19, onUpdate: (x, v) => {
        const st = 1 + Math.min(Math.abs(v) / 900, .35);
        orb.style.transform = `translateX(${x}px) scale(${st}, ${1 / st})`;
      } });
      spring = new Spring({ stiffness: 240, damping: 24, onUpdate: (x) => shapeAt(x) });
      const setBoth = spring.set.bind(spring), jumpBoth = spring.jump.bind(spring);
      spring.set = (x) => { setBoth(x); orbSpring.set(x); };
      spring.jump = (x) => { jumpBoth(x); orbSpring.jump(x); };
      extra.orb = orb;
    }
    if (variant === 'gooey') {
      if (!document.getElementById('mk-goo')) {
        const defs = document.createElement('div');
        defs.innerHTML = '<svg width="0" height="0" style="position:absolute" aria-hidden="true"><filter id="mk-goo"><feGaussianBlur in="SourceGraphic" stdDeviation="9" result="b"/><feColorMatrix in="b" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 20 -9"/></filter></svg>';
        document.body.appendChild(defs.firstChild);
      }
      const goo = document.createElement('div'); goo.className = 'mk-tabbar__goo';
      goo.innerHTML = '<div class="mk-tabbar__base"></div><div class="mk-tabbar__blob"></div>';
      const float = document.createElement('span'); float.className = 'mk-tabbar__float';
      root.prepend(goo); root.appendChild(float);
      const blob = $('.mk-tabbar__blob', goo);
      spring = { set: (x) => place(x), jump: (x) => place(x) };
      function place(x) { blob.style.left = x + 10 + 'px'; float.style.left = x + 'px'; }
      extra.float = float;
    }

    let popTimer = 0;
    function select(i, animate = true) {
      const prev = active; active = i;
      tabs.forEach((t, j) => { t.classList.toggle('is-active', j === i); t.setAttribute('aria-selected', String(j === i)); });
      const c = cx(i);
      animate ? spring.set(c) : spring.jump(c);
      const icon = tabs[i].querySelector('svg');
      if (extra.orb && icon) extra.orb.innerHTML = icon.outerHTML;
      if (extra.pop) {
        const ph = tabs[i].dataset.mkPop;
        extra.pop.style.setProperty('--pop-x', c + 'px');
        extra.pop.classList.toggle('is-open', !!ph && !(prev === i && extra.pop.classList.contains('is-open') && animate));
        if (ph) { const inp = $('input', extra.pop); inp.placeholder = ph; if (extra.pop.classList.contains('is-open')) setTimeout(() => inp.focus(), 300); }
      }
      if (variant === 'gooey') {
        const tint = getComputedStyle(tabs[i]).getPropertyValue('--tint').trim();
        root.style.setProperty('--mk-tab-tint', tint || '');
        if (animate) {
          extra.float.innerHTML = icon ? icon.outerHTML : '';
          root.classList.remove('is-popping'); void root.offsetWidth; root.classList.add('is-popping');
          clearTimeout(popTimer); popTimer = setTimeout(() => root.classList.remove('is-popping'), reduceMotion() ? 0 : 750);
        }
      }
      animate && onChange && onChange(i, tabs[i]);
    }
    tabs.forEach((t, i) => {
      t.setAttribute('role', 'tab');
      t.addEventListener('click', () => select(i));
      t.addEventListener('keydown', (e) => { const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0; if (d) { const n = (i + d + tabs.length) % tabs.length; tabs[n].focus(); select(n); } });
    });
    const ro = new ResizeObserver(() => spring.jump(cx(active))); ro.observe(root);
    requestAnimationFrame(() => select(active, false));
    return { select, get index() { return active; }, destroy: () => ro.disconnect() };
  }

  // Glassy dashboard (visionOS): vistas que se disuelven en vidrio esmerilado y paneles que se materializan
  function glassViews(root, { onChange } = {}) {
    const btns = $$('.mk-vrail__btn[data-mk-view]', root), views = $$('.mk-vview', root);
    views.forEach((v) => $$('[data-mk-i]', v).forEach((el, i) => el.style.setProperty('--mk-i', el.dataset.mkI || i)));
    let current = views.find((v) => v.classList.contains('is-active')) || views[0];
    current.classList.add('is-active');
    let t1 = 0, t2 = 0;
    const regrow = (v) => $$('.mk-bars', v).forEach((b) => { b.classList.remove('is-grown'); setTimeout(() => b.classList.add('is-grown'), reduceMotion() ? 0 : 260); });
    function show(id) {
      const next = views.find((v) => v.dataset.mkViewId === id); if (!next || next === current) return;
      btns.forEach((b) => { const on = b.dataset.mkView === id; b.classList.toggle('is-active', on); b.setAttribute('aria-current', on ? 'page' : 'false'); });
      views.forEach((v) => v.classList.remove('is-leaving', 'is-entering'));
      const prev = current; current = next;
      prev.classList.remove('is-active'); prev.classList.add('is-leaving');
      next.classList.add('is-active', 'is-entering'); regrow(next);
      const n = $$('[data-mk-i]', next).length;
      clearTimeout(t1); clearTimeout(t2);
      t1 = setTimeout(() => prev.classList.remove('is-leaving'), reduceMotion() ? 0 : 400);
      t2 = setTimeout(() => next.classList.remove('is-entering'), reduceMotion() ? 0 : 120 + n * 55 + 700);
      onChange && onChange(id);
    }
    btns.forEach((b) => b.addEventListener('click', () => show(b.dataset.mkView)));
    regrow(current);
    return { show };
  }

  function segmented(root, { onChange } = {}) {
    root.classList.add('mk-seg');
    const btns = $$('.mk-seg__btn', root);
    const pill = document.createElement('span'); pill.className = 'mk-seg__pill'; root.prepend(pill);
    const place = (b) => { pill.style.width = b.offsetWidth + 'px'; pill.style.transform = `translateX(${b.offsetLeft}px)`; };
    const select = (b) => { btns.forEach((x) => { x.classList.toggle('is-active', x === b); x.setAttribute('aria-pressed', String(x === b)); }); place(b); onChange && onChange(b.textContent.trim(), b); };
    btns.forEach((b) => b.addEventListener('click', () => select(b)));
    const first = btns.find((b) => b.classList.contains('is-active')) || btns[0];
    requestAnimationFrame(() => { pill.style.transition = 'none'; select(first); void pill.offsetWidth; pill.style.transition = ''; });
    new ResizeObserver(() => place(btns.find((b) => b.classList.contains('is-active')) || first)).observe(root);
    return { select: (i) => select(btns[i]) };
  }

  function bars(root, { data = [], highlight = -1, max } = {}) {
    root.classList.add('mk-bars');
    const top = max || Math.max(...data.map((d) => d.value), 1);
    root.innerHTML = data.map((d, i) => `<div class="mk-bars__col"><div class="mk-bars__bar${i === highlight ? ' is-hi' : ''}" style="--h:${(d.value / top) * 100}%;--mk-bi:${i}" title="${d.label}: ${d.value}"></div><span class="mk-bars__lbl">${d.label}</span></div>`).join('');
    const grow = () => requestAnimationFrame(() => root.classList.add('is-grown'));
    if ('IntersectionObserver' in global) { const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { grow(); io.disconnect(); } }); io.observe(root); } else grow();
    return { regrow() { root.classList.remove('is-grown'); setTimeout(grow, 60); } };
  }

  function sparkline(svg, { data = [] } = {}) {
    const w = 72, h = 30, mn = Math.min(...data), mx = Math.max(...data), sx = w / Math.max(1, data.length - 1);
    const pts = data.map((v, i) => [i * sx, h - 2 - ((v - mn) / (mx - mn || 1)) * (h - 4)]);
    const d = pts.map((p, i) => (i ? `L${p[0].toFixed(1)},${p[1].toFixed(1)}` : `M${p[0]},${p[1].toFixed(1)}`)).join(' ');
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`); svg.classList.add('mk-stat__spark');
    svg.innerHTML = `<path d="${d}"/>`;
    const path = svg.firstChild; svg.style.setProperty('--len', Math.ceil(path.getTotalLength ? path.getTotalLength() : 200));
    return { path };
  }

  const registry = { 'liquid-group': liquidGroup, 'liquid-otp': liquidOTP, nav, 'neu-otp': neuOTP, auth, bento, dial: speedDial, slider, 'large-title': largeTitle, 'long-press': longPress, dots, push: pushMenu, tabbar, 'glass-views': glassViews, seg: segmented, bars, spark: sparkline };
  function autoInit(root = document) {
    return $$('[data-mk]', root).map((el) => {
      if (el._mk) return el._mk;
      const fn = registry[el.dataset.mk]; if (!fn) return null;
      let opts = {}; try { opts = el.dataset.mkOpts ? JSON.parse(el.dataset.mkOpts) : {}; } catch (_) {}
      return (el._mk = fn(el, opts));
    });
  }

  global.MK = { Spring, liquidGroup, liquidOTP, nav, neuOTP, auth, bento, speedDial, slider, largeTitle, longPress, dots, pushMenu, tabbar, glassViews, segmented, bars, sparkline, autoInit, reduceMotion };
})(typeof window !== 'undefined' ? window : globalThis);
