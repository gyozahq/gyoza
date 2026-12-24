// Yuzu Press, the app's look: dither, grain, sigil corners and a short slice-shift
// between screens. Data code never calls this; it only reads the DOM it renders.
(() => {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const main = document.querySelector('main'), box = document.getElementById('main');
  const root = document.documentElement.style, css = getComputedStyle(document.documentElement);
  const rgb = (name) => { const h = css.getPropertyValue(name).trim().replace('#', ''); return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)); };
  const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
  const png = (w, h, paint) => {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const ctx = c.getContext('2d'), img = ctx.createImageData(w, h);
    paint(img.data, w, h);
    ctx.putImageData(img, 0, 0);
    return `url(${c.toDataURL()})`;
  };
  // 1-bit ordered dither (Bayer 4x4) with 2px cells: on where the threshold is under the tone.
  const dither = (w, h, tone, col, alpha) => png(w, h, (d) => {
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const cx = x >> 1, cy = y >> 1;
      if ((x & 1) || (y & 1)) continue;
      if ((BAYER[(cy % 4) * 4 + (cx % 4)] + .5) / 16 < tone(x / w, y / h)) d.set([...col, alpha], (y * w + x) * 4);
    }
  });
  const yuzu = rgb('--yuzu'), white = rgb('--text');
  root.setProperty('--dither-yuzu', dither(16, 56, (u, v) => v ** 2 * .9, yuzu, 150));
  root.setProperty('--dither-white', dither(16, 48, (u, v) => v ** 2.2 * .8, white, 70));
  root.setProperty('--dither-top', dither(16, 32, (u, v) => (1 - v) ** 2 * .7, [0, 0, 0], 200));
  root.setProperty('--dither-field', dither(320, 220, (u, v) => {
    const dx = (u - .5) * 1.6, dy = (v - .55) * 2.1;
    return Math.max(0, .75 - Math.sqrt(dx * dx + dy * dy)) * (.75 + .25 * Math.sin(u * 19 + v * 7));
  }, white, 60));
  // Photocopy grain over the whole window.
  let seed = 9;
  root.setProperty('--grain', png(160, 160, (d) => {
    for (let k = 0; k < d.length; k += 4) {
      seed = (seed * 16807) % 2147483647;
      const r = seed / 2147483647;
      if (r < .09) d.set(r < .045 ? [0, 0, 0, 255] : [255, 255, 255, 255], k);
    }
  }));

  // Sigil corners: one flourish (an arm along each edge ending in a thorn, a spike
  // into the corner), drawn once and turned to fit each corner.
  const FLOURISH = '<path d="M1.5 34V10Q1.5 1.5 10 1.5H34" /><path d="M34 1.5l6-1.2-6 3.2M1.5 34l-1.2 6 3.2-6" /><path d="M6 6l7 7M9 4.2l2.8 5.6M4.2 9l5.6 2.8" />';
  const corner = (t) => `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' width='44' height='44' viewBox='0 0 44 44'><g transform='${t}' fill='none' stroke='white' stroke-opacity='.58' stroke-width='1.3' stroke-linecap='round' stroke-linejoin='round'>${FLOURISH}</g></svg>`)}")`;
  root.setProperty('--sigil-tl', corner(''));
  root.setProperty('--sigil-tr', corner('translate(44 0) scale(-1 1)'));
  root.setProperty('--sigil-br', corner('translate(44 44) scale(-1 -1)'));
  root.setProperty('--sigil-bl', corner('translate(0 44) scale(1 -1)'));
  // Divider node: a diamond with a thorn each side, for section rules.
  root.setProperty('--sigil-node', `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' width='64' height='14' viewBox='0 0 64 14'><g fill='none' stroke='white' stroke-opacity='.5' stroke-width='1.1' stroke-linejoin='round' stroke-linecap='round'><path d='M32 1.5l5.5 5.5-5.5 5.5-5.5-5.5z'/><path d='M32 4.6l2.4 2.4-2.4 2.4-2.4-2.4z' fill='white' fill-opacity='.5'/><path d='M26.5 7H17l-5-3M37.5 7H47l5-3M17 7l-4 3.4M47 7l4 3.4'/></g></svg>`)}")`);

  // Datamosh: for about 220ms the new screen arrives as shifted slices. Only on screen change.
  function mosh() {
    if (reduced.matches || document.hidden || !document.hasFocus()) return;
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
    // Hidden or throttled windows may never fire animationend, so clear on a timer too.
    setTimeout(() => { main.querySelectorAll('.mosh-layer').forEach((n) => n.remove()); src.classList.remove('mosh-in'); }, 400);
  }
  let seen = location.hash;
  const screen = () => {
    main.classList.toggle('is-empty', !!main.querySelector(':scope > .empty'));
    if (location.hash !== seen) { seen = location.hash; mosh(); }
  };
  new MutationObserver(screen).observe(box, { childList: true });
  new MutationObserver(screen).observe(main, { childList: true });
})();
