// The one themed spot: a band of dithered contour terraces with a single yuzu terrace, drawn once per canvas.
(() => {
  const BY = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
  const blob = (cx, cy, r, seed, k) => {
    let s = seed; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
    const hm = [...Array(5)].map((_, i) => [rnd() * 6.28, (0.18 / (i + 1)) * (0.6 + rnd()), i + 2]);
    const p = new Path2D();
    for (let i = 0; i <= 96; i++) {
      const a = (i / 96) * 6.2832, rr = r * (1 + hm.reduce((t, [ph, am, f]) => t + am * Math.sin(f * a + ph + k * 0.35), 0));
      const X = cx + Math.cos(a) * rr * 1.5, Y = cy + Math.sin(a) * rr;
      i ? p.lineTo(X, Y) : p.moveTo(X, Y);
    }
    return p;
  };
  function draw(c) {
    const W = (c.width = c.clientWidth), H = (c.height = c.clientHeight);
    if (!W || !H) return;
    const x = c.getContext("2d"), sh = ["#121212", "#161616", "#1b1b1b", "#202020", "#262626", "#2c2c2c", "#323232", "#393939"];
    x.fillStyle = "#111"; x.fillRect(0, 0, W, H);
    for (const [cx, cy, R, seed, glow] of [[W * 0.08, H * 0.6, H * 1.1, 29, 0], [W * 0.45, H * 0.1, H * 0.95, 11, 0], [W * 0.86, H * 0.85, H * 1.15, 47, 1]])
      for (let i = 0; i < 8; i++) {
        x.save(); x.shadowColor = "rgba(0,0,0,.7)"; x.shadowBlur = R * 0.07; x.shadowOffsetY = R * 0.022;
        x.fillStyle = glow && i === 4 ? "#d9ff3d" : sh[i]; x.fill(blob(cx + i * R * 0.02, cy - i * R * 0.013, R * (1 - i / 8.6), seed, i)); x.restore();
      }
    const d = x.getImageData(0, 0, W, H), p = d.data, G = [17, 26, 40, 58], cell = 2;
    for (let y = 0; y < H; y++) for (let X = 0; X < W; X++) {
      const k = (y * W + X) * 4, r = p[k], g = p[k + 1], b = p[k + 2], t = (BY[((y / cell | 0) % 4) * 4 + ((X / cell | 0) % 4)] + 0.5) / 16;
      if (g > 120 && g - b > 60) { const on = (g - 40) / 215 > t; p[k] = on ? 217 : 17; p[k + 1] = on ? 255 : 17; p[k + 2] = on ? 61 : 17; continue; }
      const l = (r + g + b) / 3; let i = 0; while (i < G.length - 2 && l > G[i + 1]) i++;
      const v = Math.max(0, Math.min(1, (l - G[i]) / (G[i + 1] - G[i]))) > t ? G[i + 1] : G[i];
      p[k] = p[k + 1] = p[k + 2] = v;
    }
    x.putImageData(d, 0, 0);
  }
  const paint = () => document.querySelectorAll("canvas.band:not([data-done])").forEach((c) => { draw(c); c.dataset.done = 1; });
  new MutationObserver(paint).observe(document.body, { childList: true, subtree: true });
  addEventListener("resize", () => document.querySelectorAll("canvas.band").forEach(draw));
  paint();
})();
