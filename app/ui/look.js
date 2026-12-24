// The brand layer over the app: glass headings, drifting contour lines,
// dithered edges and a short slice-shift between screens. Data code never calls this.
(() => {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const main = document.querySelector('main'), box = document.getElementById('main');
  const BAYER = [0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26, 12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30, 54, 22,
    3, 35, 11, 43, 1, 33, 9, 41, 51, 19, 59, 27, 49, 17, 57, 25, 15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21];

  // 1-bit ordered dither falloff, as a repeating strip: dense at one end, empty at the other.
  function ditherStrip(h, rgb, alpha) {
    const c = document.createElement('canvas'); c.width = 8; c.height = h;
    const ctx = c.getContext('2d'), img = ctx.createImageData(8, h);
    for (let y = 0; y < h; y++) for (let x = 0; x < 8; x++) {
      const cover = 1 - y / (h - 1);
      if ((BAYER[(y % 8) * 8 + x] + .5) / 64 < cover * cover) img.data.set([...rgb, alpha], (y * 8 + x) * 4);
    }
    ctx.putImageData(img, 0, 0);
    return `url(${c.toDataURL()})`;
  }
  const root = document.documentElement.style, css = getComputedStyle(document.documentElement);
  const rgb = (name) => { const h = css.getPropertyValue(name).trim().replace('#', ''); return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)); };
  const accent = rgb('--accent'), line = rgb('--dim'), shade = rgb('--bg').map((v) => Math.round(v * .55));
  root.setProperty('--dither-down', ditherStrip(36, shade, 210));
  root.setProperty('--dither-up', ditherStrip(44, accent, 70));

  // Glass type: each big heading shows the metal surface behind it, lifted and
  // shifted a little, inside its letters. The surface is sampled once per screen.
  const GLASS = '.page h1, .empty .big';
  function glassType() {
    for (const el of document.querySelectorAll(GLASS)) {
      el.classList.add('gt');
      el.dataset.text = el.textContent;
      const r = el.getBoundingClientRect();
      el.style.setProperty('--bx', `${-r.left + 10}px`);
      el.style.setProperty('--by', `${-r.top + 14}px`);
    }
  }
  function snap() {
    if (!window.metalSnap) return;
    window.metalSnap((url) => { root.setProperty('--snap', `url(${url})`); });
  }

  // Contour lines from a smooth noise field (marching squares), drifting slowly.
  const topo = document.createElement('canvas');
  topo.className = 'topo'; topo.setAttribute('aria-hidden', 'true');
  main.prepend(topo);
  const G = 24, grid = [];
  let seed = 4021;
  for (let i = 0; i < G * G; i++) grid.push((seed = (seed * 9301 + 49297) % 233280) / 233280);
  const at = (x, y) => grid[(((y % G) + G) % G) * G + (((x % G) + G) % G)];
  const sm = (t) => t * t * (3 - 2 * t);
  const n1 = (x, y) => { const xi = Math.floor(x), yi = Math.floor(y), u = sm(x - xi), v = sm(y - yi), a = at(xi, yi), b = at(xi + 1, yi), c = at(xi, yi + 1), d = at(xi + 1, yi + 1); return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v; };
  let clock = 0, last = 0, timer = 0;
  function drawTopo() {
    timer = 0;
    if (document.hidden) return;
    const dpr = Math.min(2, devicePixelRatio), w = topo.clientWidth, h = topo.clientHeight;
    if (!w || !h) return;
    if (topo.width !== Math.round(w * dpr)) { topo.width = Math.round(w * dpr); topo.height = Math.round(h * dpr); }
    const now = performance.now();
    if (!reduced.matches) clock += last ? Math.min(.5, (now - last) / 1000) : 0;
    last = now;
    const ctx = topo.getContext('2d'), cell = 9, cols = Math.ceil(w / cell) + 1, rows = Math.ceil(h / cell) + 1;
    const t = clock * .035, val = new Float32Array(cols * rows);
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const x = i * cell / 230, y = j * cell / 230;
      val[j * cols + i] = n1(x + t, y - t * .4) * .72 + n1(x * 2.1 + 7 - t * .6, y * 2.1 + 3) * .28;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.lineWidth = 1;
    for (let k = 1; k < 16; k++) {
      const lv = k / 16;
      ctx.strokeStyle = `rgba(${line},${k % 4 ? .14 : .28})`;
      ctx.beginPath();
      for (let j = 0; j < rows - 1; j++) for (let i = 0; i < cols - 1; i++) {
        const a = val[j * cols + i], b = val[j * cols + i + 1], c = val[(j + 1) * cols + i + 1], d = val[(j + 1) * cols + i];
        const idx = (a > lv) | ((b > lv) << 1) | ((c > lv) << 2) | ((d > lv) << 3);
        if (idx === 0 || idx === 15) continue;
        const x = i * cell, y = j * cell, f = (p, q) => (lv - p) / (q - p);
        const top = [x + cell * f(a, b), y], right = [x + cell, y + cell * f(b, c)], bottom = [x + cell * f(d, c), y + cell], left = [x, y + cell * f(a, d)];
        const segs = { 1: [left, top], 2: [top, right], 3: [left, right], 4: [right, bottom], 5: [left, top, right, bottom], 6: [top, bottom], 7: [left, bottom],
          8: [bottom, left], 9: [bottom, top], 10: [top, right, bottom, left], 11: [bottom, right], 12: [right, left], 13: [right, top], 14: [top, left] }[idx];
        for (let s = 0; s < segs.length; s += 2) { ctx.moveTo(...segs[s]); ctx.lineTo(...segs[s + 1]); }
      }
      ctx.stroke();
    }
    if (!reduced.matches) timer = setTimeout(() => requestAnimationFrame(drawTopo), 1000 / (document.hasFocus() ? 8 : 2));
  }
  const kickTopo = () => { if (!timer) drawTopo(); };
  document.addEventListener('visibilitychange', kickTopo);
  addEventListener('focus', kickTopo);
  addEventListener('resize', () => { clearTimeout(timer); timer = 0; kickTopo(); });

  // Datamosh: for about 220ms the new screen arrives as shifted slices.
  function mosh() {
    if (reduced.matches) return;
    const src = box.querySelector('.page') || main.querySelector('.empty');
    if (!src) return;
    main.querySelectorAll('.mosh-layer').forEach((n) => n.remove());
    const top = src.getBoundingClientRect().top - main.getBoundingClientRect().top;
    for (let i = 0; i < 3; i++) {
      const layer = src.cloneNode(true);
      layer.removeAttribute('id'); layer.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
      layer.classList.add('mosh-layer', `m${i}`);
      layer.setAttribute('aria-hidden', 'true');
      if (!layer.classList.contains('empty')) layer.style.top = `${top}px`;
      main.append(layer);
      layer.addEventListener('animationend', () => layer.remove(), { once: true });
    }
    src.classList.add('mosh-in');
    src.addEventListener('animationend', () => src.classList.remove('mosh-in'), { once: true });
  }

  let seen = location.hash;
  const screen = () => {
    main.classList.toggle('is-empty', !!main.querySelector(':scope > .empty'));
    glassType();
    if (location.hash !== seen) { seen = location.hash; mosh(); }
  };
  new MutationObserver(screen).observe(box, { childList: true });
  new MutationObserver(screen).observe(main, { childList: true });
  addEventListener('resize', glassType);
  addEventListener('load', () => { snap(); glassType(); kickTopo(); });
  setInterval(() => !document.hidden && snap(), 6000);
})();
