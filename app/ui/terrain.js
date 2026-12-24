// The brand terrain behind the new-thread screen: still, dark contour terraces with one yuzu strip.
// Nothing moves on its own. Click a terrace and the yuzu strip moves to it; hover lifts the one under the cursor.
(() => {
  const BY = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
  const SH = ["#0f0f0f", "#131313", "#171717", "#1b1b1b", "#1f1f1f", "#232323", "#272727", "#2b2b2b"];
  const N = 8;
  // Three hills laid out like the banner: [x, y, size, seed], sized from the width.
  const HILLS = [[0.04, 0.5, 0.46, 29], [0.52, 0.02, 0.4, 11], [1.0, 1.06, 0.4, 47]];

  const blob = (cx, cy, r, seed, k) => {
    let s = seed; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
    const hm = [...Array(5)].map((_, i) => [rnd() * 6.28, (0.18 / (i + 1)) * (0.6 + rnd()), i + 2]);
    const p = new Path2D();
    for (let i = 0; i <= 120; i++) {
      const a = (i / 120) * 6.2832, rr = r * (1 + hm.reduce((t, [ph, am, f]) => t + am * Math.sin(f * a + ph + k * 0.35), 0));
      const X = cx + Math.cos(a) * rr * 1.5, Y = cy + Math.sin(a) * rr;
      i ? p.lineTo(X, Y) : p.moveTo(X, Y);
    }
    p.closePath();
    return p;
  };

  let c, x, paths = [], yuzu = [2, 3], hover = null;

  const layout = () => {
    const dpr = devicePixelRatio || 1, W = Math.round(c.clientWidth * dpr), H = Math.round(c.clientHeight * dpr);
    c.width = W; c.height = H;
    paths = HILLS.map(([fx, fy, fr, seed]) => {
      const R = W * fr;
      return [...Array(N)].map((_, i) => blob(W * fx + i * R * 0.02, H * fy - i * R * 0.013, R * (1 - i / 8.6), seed, i));
    });
    draw();
  };

  function draw() {
    const W = c.width, H = c.height;
    x.fillStyle = "#0a0a0a"; x.fillRect(0, 0, W, H);
    paths.forEach((layers, h) => layers.forEach((p, i) => {
      const R = W * HILLS[h][2], lift = hover && hover[0] === h && hover[1] === i ? 1 : 0;
      x.save(); x.shadowColor = "rgba(0,0,0,.75)"; x.shadowBlur = R * 0.06; x.shadowOffsetY = R * 0.02;
      x.fillStyle = SH[Math.min(N - 1, i + lift)]; x.fill(p); x.restore();
      if (h === yuzu[0] && i === yuzu[1]) x.drawImage(strip ||= edge(W, H), 0, 0);
    }));
  }

  // The yuzu strip: solid in the middle, dithered only where it fades out, as on the banner. Made once per move.
  let strip = null;
  function edge(W, H) {
    const [h, i] = yuzu, R = W * HILLS[h][2], o = new OffscreenCanvas(W, H), g = o.getContext("2d");
    g.filter = `blur(${Math.round(R * 0.025)}px)`;
    g.fillStyle = "#fff"; g.fill(paths[h][i]);
    const d = g.getImageData(0, 0, W, H), p = d.data, cell = Math.max(2, Math.round((devicePixelRatio || 1) * 1.5));
    for (let y = 0; y < H; y++) for (let X = 0; X < W; X++) {
      const k = (y * W + X) * 4, a = p[k + 3] / 255;
      const t = (BY[((y / cell | 0) % 4) * 4 + ((X / cell | 0) % 4)] + 0.5) / 16;
      const on = a > 0.96 || (a > 0.04 && a * 1.1 > t);
      p[k] = 217; p[k + 1] = 255; p[k + 2] = 61; p[k + 3] = on ? 255 : 0;
    }
    g.putImageData(d, 0, 0);
    return o;
  }

  // The topmost terrace under a point, as [hill, layer].
  const hit = (e) => {
    const b = c.getBoundingClientRect(), dpr = c.width / b.width, X = (e.clientX - b.left) * dpr, Y = (e.clientY - b.top) * dpr;
    for (let h = paths.length - 1; h >= 0; h--) for (let i = N - 1; i >= 0; i--) if (x.isPointInPath(paths[h][i], X, Y)) return [h, i];
    return null;
  };
  const free = (e) => c?.isConnected && !e.target.closest("form, a, button, select, textarea, input, .menu");

  window.terrain = {
    mount(el) { c = el; x = c.getContext("2d", { willReadFrequently: true }); hover = null; strip = null; layout(); },
  };
  addEventListener("click", (e) => { if (!free(e)) return; const t = hit(e); if (t) { yuzu = t; strip = null; draw(); } });
  addEventListener("pointermove", (e) => {
    if (!c?.isConnected) return;
    const t = free(e) ? hit(e) : null;
    if (String(t) !== String(hover)) { hover = t; draw(); }
    c.parentElement.style.cursor = t ? "pointer" : "";
  });
  addEventListener("resize", () => { if (c?.isConnected) { strip = null; layout(); } });
})();
