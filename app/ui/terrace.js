// The window background: paper-cut contour terraces (stacked graphite blobs with soft
// shadows, one ring in yuzu), then reduced to 1-bit ordered dither so the contours carry
// the dither. Drawn once per window size; the slow drift is a CSS transform.
(() => {
  const canvas = document.getElementById('terrace');
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const SHADES = ['--t0', '--t1', '--t2', '--t3', '--t4', '--t5', '--t6', '--t7'];
  function blob(cx, cy, r, seed, k) {
    let s = seed;
    const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
    const waves = [...Array(5)].map((_, i) => [rnd() * 6.28, (.18 / (i + 1)) * (.6 + rnd()), i + 2]);
    const p = new Path2D();
    for (let i = 0; i <= 120; i++) {
      const a = i / 120 * 6.2832;
      const rr = r * (1 + waves.reduce((t, [ph, am, f]) => t + am * Math.sin(f * a + ph + k * .35), 0));
      const x = cx + Math.cos(a) * rr * 1.5, y = cy + Math.sin(a) * rr;
      i ? p.lineTo(x, y) : p.moveTo(x, y);
    }
    p.closePath();
    return p;
  }
  const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
  // Four grey levels with Bayer 4x4 between them; yuzu pixels dither against black.
  function ditherize(w, h, cell, yuzu, bg) {
    const img = ctx.getImageData(0, 0, w, h), p = img.data, G = [10, 24, 40, 58];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const k = (y * w + x) * 4, r = p[k], g = p[k + 1], b = p[k + 2];
      const t = (BAYER[((y / cell | 0) % 4) * 4 + ((x / cell | 0) % 4)] + .5) / 16;
      if (g > 120 && g - b > 60) {
        const on = Math.min(1, (g - 40) / 215) > t;
        p.set(on ? yuzu : bg, k);
        continue;
      }
      const l = (r + g + b) / 3;
      let i = 0;
      while (i < G.length - 2 && l > G[i + 1]) i++;
      const f = Math.max(0, Math.min(1, (l - G[i]) / (G[i + 1] - G[i])));
      p[k] = p[k + 1] = p[k + 2] = f > t ? G[i + 1] : G[i];
    }
    ctx.putImageData(img, 0, 0);
  }
  const hex = (v) => { const h = v.trim().replace('#', ''); return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)); };
  function draw() {
    const css = getComputedStyle(document.documentElement);
    const shades = SHADES.map((v) => css.getPropertyValue(v).trim());
    const pad = 40, w = innerWidth + pad * 2, h = innerHeight + pad * 2;
    canvas.width = w; canvas.height = h;
    canvas.style.width = `${w}px`; canvas.style.height = `${h}px`;
    ctx.fillStyle = css.getPropertyValue('--bg').trim();
    ctx.fillRect(0, 0, w, h);
    const m = Math.max(w, h);
    const glow = 47, yuzu = css.getPropertyValue('--yuzu');
    for (const [cx, cy, R, seed] of [[w * .1, h * .12, m * .34, 29], [w * .5, h * 1.1, m * .3, 11], [w * .985, h * .99, m * .24, 47]]) {
      for (let i = 0; i < 8; i++) {
        const p = blob(cx + i * R * .02, cy - i * R * .013, R * (1 - i / 8.6), seed, i);
        ctx.save();
        ctx.shadowColor = 'rgba(0,0,0,.7)'; ctx.shadowBlur = R * .07; ctx.shadowOffsetY = R * .022;
        ctx.fillStyle = seed === glow && i === 6 ? yuzu : shades[i];
        ctx.fill(p);
        ctx.restore();
      }
    }
    ditherize(w, h, 3, [...hex(yuzu), 255], [...hex(css.getPropertyValue('--bg')), 255]);
    canvas.classList.add('ready');
  }
  let t = 0;
  addEventListener('resize', () => { clearTimeout(t); t = setTimeout(draw, 160); });
  draw();
})();
