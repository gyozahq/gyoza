// The window background: paper-cut contour terraces, stacked graphite blobs with soft
// shadows. Drawn once per window size; the slow drift is a CSS transform, so idle cost is near zero.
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
  function draw() {
    const css = getComputedStyle(document.documentElement);
    const shades = SHADES.map((v) => css.getPropertyValue(v).trim());
    const pad = 40, w = innerWidth + pad * 2, h = innerHeight + pad * 2, dpr = Math.min(2, devicePixelRatio);
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    canvas.style.width = `${w}px`; canvas.style.height = `${h}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = css.getPropertyValue('--bg').trim();
    ctx.fillRect(0, 0, w, h);
    const m = Math.max(w, h);
    for (const [cx, cy, R, seed] of [[w * .1, h * .12, m * .34, 29], [w * .96, h * .3, m * .36, 47], [w * .52, h * 1.08, m * .34, 11], [w * .2, h * .86, m * .2, 5]]) {
      for (let i = 0; i < 8; i++) {
        const p = blob(cx + i * R * .02, cy - i * R * .013, R * (1 - i / 8.6), seed, i);
        ctx.save();
        ctx.shadowColor = 'rgba(0,0,0,.7)'; ctx.shadowBlur = R * .07; ctx.shadowOffsetY = R * .022;
        ctx.fillStyle = shades[i];
        ctx.fill(p);
        ctx.restore();
      }
    }
    canvas.classList.add('ready');
  }
  let t = 0;
  addEventListener('resize', () => { clearTimeout(t); t = setTimeout(draw, 160); });
  draw();
})();
