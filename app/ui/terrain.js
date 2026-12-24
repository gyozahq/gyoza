// The brand terrain behind the new-thread screen: dithered contour terraces with one yuzu terrace.
// It follows the cursor, breathes slowly, and the yuzu terrace pulses as you type and ripples when you send.
(() => {
  const BY = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
  const SH = ["#121212", "#161616", "#1b1b1b", "#202020", "#262626", "#2c2c2c", "#323232", "#393939"];
  const G = [17, 26, 40, 58, 76];
  const blob = (cx, cy, r, seed, k) => {
    let s = seed; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
    const hm = [...Array(5)].map((_, i) => [rnd() * 6.28, (0.18 / (i + 1)) * (0.6 + rnd()), i + 2]);
    const p = new Path2D();
    for (let i = 0; i <= 72; i++) {
      const a = (i / 72) * 6.2832, rr = r * (1 + hm.reduce((t, [ph, am, f]) => t + am * Math.sin(f * a + ph + k * 0.35), 0));
      const X = cx + Math.cos(a) * rr * 1.5, Y = cy + Math.sin(a) * rr;
      i ? p.lineTo(X, Y) : p.moveTo(X, Y);
    }
    return p;
  };

  let c, x, raf = 0, mx = 0.7, my = 0.5, tx = 0.7, ty = 0.5, pulse = 0, ripple = -1, t0 = performance.now();
  const S = 2; // draw at half size; each dither dot is one pixel, shown as a 2x2 block

  function frame(now) {
    raf = 0;
    if (!c || !c.isConnected) return;
    const W = Math.ceil(c.clientWidth / S), H = Math.ceil(c.clientHeight / S);
    if (!W || !H) return;
    if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
    const t = (now - t0) / 1000;
    mx += (tx - mx) * 0.08; my += (ty - my) * 0.08;
    pulse *= 0.92;
    if (ripple >= 0) ripple += 0.018;
    if (ripple > 1.4) ripple = -1;

    x.fillStyle = "#111"; x.fillRect(0, 0, W, H);
    // Sized from the width, like the banner, so the yuzu terrace only shows in the far corner.
    const hills = [[0.06, 0.55, 0.5, 29, 0], [0.5, 0.02, 0.44, 11, 0], [1.02, 1.08, 0.42, 47, 1]];
    for (const [fx, fy, fr, seed, yuzu] of hills) {
      const R = W * fr * (yuzu ? 1 + pulse * 0.05 : 1);
      for (let i = 0; i < 8; i++) {
        // Upper terraces lean toward the cursor more, so the hills read as 3D.
        const lean = i * R * 0.012, cx = W * fx + i * R * 0.02 + (mx - 0.5) * lean * 3, cy = H * fy - i * R * 0.013 + (my - 0.5) * lean * 2;
        x.save(); x.shadowColor = "rgba(0,0,0,.7)"; x.shadowBlur = R * 0.07; x.shadowOffsetY = R * 0.022;
        x.fillStyle = yuzu && i === 4 ? "#d9ff3d" : SH[i];
        x.fill(blob(cx, cy, R * (1 - i / 8.6), seed, i + Math.sin(t * 0.25 + i) * 0.35)); x.restore();
      }
    }

    // Light follows the cursor; a send sends a ring of light out from the yuzu hill.
    const d = x.getImageData(0, 0, W, H), p = d.data, lx = mx * W, ly = my * H, rad = H * 0.55;
    const yx = W * 1.02, yy = H * 1.08, rr = ripple * Math.max(W, H);
    for (let y = 0; y < H; y++) for (let X = 0; X < W; X++) {
      const k = (y * W + X) * 4, r = p[k], g = p[k + 1], b = p[k + 2], th = (BY[(y % 4) * 4 + (X % 4)] + 0.5) / 16;
      if (g > 120 && g - b > 60) { const on = (g - 40) / 215 > th; p[k] = on ? 217 : 17; p[k + 1] = on ? 255 : 17; p[k + 2] = on ? 61 : 17; continue; }
      const dx = X - lx, dy = y - ly;
      let l = (r + g + b) / 3 + 16 * Math.exp(-(dx * dx + dy * dy) / (rad * rad));
      if (ripple >= 0) { const e = Math.hypot(X - yx, y - yy) - rr; l += 22 * Math.exp(-(e * e) / 90) * (1.4 - ripple); }
      let i = 0; while (i < G.length - 2 && l > G[i + 1]) i++;
      const v = Math.max(0, Math.min(1, (l - G[i]) / (G[i + 1] - G[i]))) > th ? G[i + 1] : G[i];
      p[k] = p[k + 1] = p[k + 2] = v;
    }
    x.putImageData(d, 0, 0);
    if (!document.hidden) raf = requestAnimationFrame(frame);
  }

  // Runs only while a canvas.terrain is on screen.
  window.terrain = {
    mount(el) { c = el; x = c.getContext("2d", { willReadFrequently: true }); if (!raf) raf = requestAnimationFrame(frame); },
    type() { pulse = Math.min(1, pulse + 0.35); },
    send() { ripple = 0; },
  };
  addEventListener("pointermove", (e) => { if (!c?.isConnected) return; const b = c.getBoundingClientRect(); tx = (e.clientX - b.left) / b.width; ty = (e.clientY - b.top) / b.height; });
  document.addEventListener("visibilitychange", () => { if (!document.hidden && c?.isConnected && !raf) raf = requestAnimationFrame(frame); });
})();
