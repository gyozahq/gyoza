// The window background: one slow metal surface, seen through the glass panels.
// It renders at a capped frame rate and stops while the window is hidden.
(() => {
  const canvas = document.getElementById('merc');
  const gl = canvas.getContext('webgl', {alpha:false, antialias:false, powerPreference:'low-power'});
  const fallback = () => { canvas.classList.remove('ready'); canvas.classList.add('nogl'); };
  if (!gl) return fallback();
  const vertex = 'attribute vec2 a; void main(){gl_Position=vec4(a,0.,1.);}';
  const fragment = `
precision highp float;
uniform vec2 resolution;
uniform float time;
uniform vec3 mouse;
uniform sampler2D fieldMap;
uniform vec4 lens[2];
uniform vec2 radius;

uniform float focus;
uniform float cellSize;
uniform vec4 scan;
uniform vec3 accent;
uniform vec3 deep;
float g(float x){return exp(-x*x);}
vec2 rotate2(vec2 p,float r){
  float s=sin(r),c=cos(r);
  return vec2(c*p.x-s*p.y,s*p.x+c*p.y);
}
// A folded surface with broad, slow-moving crests and smaller cross currents.
// Evaluate the slope analytically instead of sampling a grid three times.
vec2 slope(vec2 p,float t){
  p=rotate2(p,.52);
  vec2 a=vec2(2.7,3.45), b=vec2(-4.35,1.7), c=vec2(5.4,-3.25);
  float u=dot(a,p)+t;
  float v=dot(b,p)-.61*t+.73*sin(u);
  float w=dot(c,p)+.37*t+1.17*cos(v)+.41*sin(u);
  vec2 dv=b+.73*a*cos(u);
  vec2 dw=c-1.17*sin(v)*dv+.41*cos(u)*a;
  float k=1.2*sin(v)+1.8*cos(u)+.78*sin(w)+1.42*p.y;
  vec2 dk=1.2*cos(v)*dv-1.8*sin(u)*a+.78*cos(w)*dw+vec2(0.,1.42);
  return rotate2(.135*(dk*(.86+.52*sin(k+t*.61))+.75*sin(u)*a-.42*cos(v)*dv),-.52);
}
vec3 chrome(vec3 ray,float t){
  float y=ray.y+.23*ray.x+.12*ray.z;
  float x=ray.x-.2*ray.z;
  float light=.55+.45*cos(3.1*x+.92*ray.z+t*.45);
  vec3 tint=mix(vec3(.47,.46,.44),accent*.62,.32+.32*sin(3.6*x-1.6*y+.8*t));
  vec3 col=vec3(.026,.025,.024);
  col+=tint*(.36*g((y+.53)*3.8)+.24*g((y-.74)*3.5));
  col+=deep*.3*g((x-.6)*4.)*g((y-.34)*2.4);
  col+=vec3(.40,.39,.37)*g((y-.47)*6.)*(.2+.8*light);
  col+=vec3(.60,.59,.56)*smoothstep(.44,.47,y)*(1.-smoothstep(.48,.645,y))*light;
  col+=vec3(.56,.55,.52)*g((y-.43)*47.)*light;
  col+=vec3(.62,.60,.56)*g((x+.69)*22.)*g((y+.19)*2.9);
  col+=deep*.55*g((y+.71)*19.)*(.7-.51*x);
  col+=accent*.75*g((y+.724)*90.)*(.7-.51*x);
  return col;
}
// Ordered thresholds stay fixed in screen space as the metal flows beneath.
// At rest, quantize only parts of the chrome. A stroke exposes the full grid.
float bayer2(vec2 cell) {
  vec2 bits=mod(cell,2.);
  return 2.*mod(bits.x+bits.y,2.)+bits.y;
}
float bayer8(vec2 cell) {
  return (16.*bayer2(cell)+4.*bayer2(floor(cell*.5))+bayer2(floor(cell*.25))+.5)/64.;
}
// The grid stays still. A reflection changes density as it rolls through
// the light, then splits into a dark trough and two silver crests.
vec3 printMetal(vec3 metal,vec3 ray,vec2 cell,float trail,float pulse,float t){
  float luma=dot(metal,vec3(.24,.62,.14));
  float tone=smoothstep(.034,.65,luma);
  float fold=3.8*ray.x+ray.z*2.9+t*.53;
  float gate=.5+.5*sin(fold);
  float idle=mix(.02,.68,smoothstep(.15,.95,gate))*
             smoothstep(.06,.21,luma)*(1.-smoothstep(.33,.70,luma));
  float glint=g((ray.y+.36*ray.x-.58*sin(t*2.1+ray.z)) * 16.);
  float activeInk=max(trail,pulse);
  float amount=mix(idle,1.,activeInk);
  float threshold=bayer8(cell);
  float coverage=clamp(tone*.72+.036+activeInk*(.19+.17*glint),0.,.92);
  float dotMask=smoothstep(threshold-.026,threshold+.026,coverage);
  vec3 graphite=vec3(.025,.023,.026)+metal*.32;
  vec3 platinum=mix(vec3(.61,.58,.55),vec3(1.,.99,.96),
                    smoothstep(.04,.8,tone+.85*activeInk+.55*glint));
  return mix(metal,mix(graphite,platinum,dotMask),amount);
}
void main(){
  vec2 cell=floor(gl_FragCoord.xy/cellSize);
  vec2 fc=gl_FragCoord.xy;
  for(int i=0;i<2;i++){
    vec4 b=lens[i];
    vec2 q=fc-b.xy;
    vec2 v=abs(q)-b.zw+radius[i];
    float d=length(max(v,0.))+min(max(v.x,v.y),0.)-radius[i];
    if(b.z>0. && d<0.){
      vec2 n=sign(q)*normalize(max(v,vec2(.001)));
      float rim=smoothstep(-min(30.,radius[i]),0.,d);
      fc-=n*rim*rim*22.;
    }
  }
  float t=time*.14+1.62;
  vec2 p=(fc-.5*resolution)/resolution.y;
  vec2 raw=p;
  vec2 delta=p-mouse.xy;
  float reach=length(delta);
  p-=delta*mouse.z*.54*exp(-dot(delta,delta)*12.);
  vec2 wake=texture2D(fieldMap,fc/resolution).rg-vec2(128./255.);
  // Bend the travelling fracture along the wave field.
  vec2 radial=raw-scan.xy;
  float distanceToDrop=length(radial);
  float wave=distanceToDrop-scan.z+.045*sin(12.*radial.y+scan.z*4.)*
             sin(8.*radial.x-scan.z*3.)+dot(wake,vec2(.12,.08));
  float pulse=scan.w*(.78*g(wave*12.)+.22*g(wave*54.)+.42*g((wave+.13)*27.));
  p+=.064*pulse*radial/max(.001,distanceToDrop);
  p+=wake*.105;
  p*=1.13;
  p.x+=.28*sin(2.45*p.y+t*.56)+focus*.08;
  p.y+=.12*cos(2.9*p.x-t*.81);
  vec2 grad=slope(p,t);
  grad+=delta*4.4*mouse.z*g(reach*4.4)+wake*1.14;
  vec3 n=normalize(vec3(grad,1.));
  vec3 ray=reflect(normalize(vec3(raw*.32,-1.)),n);
  vec3 col=chrome(ray,t);
  // A brushed silver highlight follows the wet curvature of the surface.
  col+=vec3(.105,.10,.095)*g((ray.z-.55)*7.)*smoothstep(-.4,.8,ray.x);
  col*=.74;
  col+=accent*.3*pow(1.-n.z,2.);
  col+=accent*.1*g(reach*5.)*mouse.z;
  col+=accent*.22*length(wake);
  col+=accent*.3*g((ray.y+.3*ray.x+.21)*36.)*g((ray.x-.27)*2.)*mouse.z*g(reach*3.4);
  // Refract the stroke with the moving metal. Older ink opens out into
  // two filaments and dissolves as the height field settles.
  vec2 bend=.035*ray.xy+.063*wake;
  float ink=texture2D(fieldMap,(fc+bend*resolution.y)/resolution).b;
  ink=max(0.,(ink-128./255.)*2.);
  float age=sqrt(ink);
  float trail=smoothstep(.0,.7,age)*(.32+.65*g((age-.52)*8.)+.56*g((age-.86)*11.));
  trail=clamp(trail+.52*length(wake),0.,1.);
  col=printMetal(col,ray,cell,trail,pulse,t);
  float grain=fract(52.982*fract(dot(fc,vec2(.06711,.00584))));
  gl_FragColor=vec4(col+(grain-.5)/175.,1.);
}
`;
  const program = gl.createProgram();
  for (const [kind, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
    const shader = gl.createShader(kind);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return fallback();
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return fallback();
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1,3,-1,-1,3]), gl.STATIC_DRAW);
  const a = gl.getAttribLocation(program, 'a');
  gl.enableVertexAttribArray(a);
  gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
  const u = (name) => gl.getUniformLocation(program, name);
  const time = u('time'), resolution = u('resolution'), mouse = u('mouse'), lens = u('lens[0]'), radius = u('radius');
  const focus = u('focus'), cellSize = u('cellSize'), scan = u('scan');
  // The surface takes its colours from the app's palette.
  const css = getComputedStyle(document.documentElement);
  const rgb = (name) => { const h = css.getPropertyValue(name).trim().replace('#', ''); return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255); };
  gl.uniform3f(u('accent'), ...rgb('--accent'));
  gl.uniform3f(u('deep'), ...rgb('--accent-deep'));
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const still = new URLSearchParams(location.search).get('t');
  let t = Number(still) || 0, scale = 1, last = 0, frame = 0, dirty = true;

  // Pointer strokes leave a small ripple field. It is uploaded as a texture
  // of slopes and ink, and cleared once it has settled.
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
  let columns, rows, height, velocity, ink, encoded, elapsed = 0, idle = 0;
  function resetField() {
    rows = Math.max(64, Math.min(120, Math.round(innerHeight / 7)));
    columns = Math.max(48, Math.min(240, Math.round(rows * innerWidth / innerHeight)));
    height = new Float32Array(rows * columns);
    velocity = new Float32Array(height.length);
    ink = new Float32Array(height.length);
    encoded = new Uint8Array(height.length * 4).fill(128);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, columns, rows, 0, gl.RGBA, gl.UNSIGNED_BYTE, encoded);
  }
  function disturb(x, y, strength, r) {
    if (reduced.matches || !columns) return;
    const cx = x / innerWidth * columns, cy = (1 - y / innerHeight) * rows;
    const sigma = Math.max(1.6, rows * r), size = sigma * 2.6;
    const x0 = Math.max(1, Math.floor(cx - size)), x1 = Math.min(columns - 2, Math.ceil(cx + size));
    const y0 = Math.max(1, Math.floor(cy - size)), y1 = Math.min(rows - 2, Math.ceil(cy + size));
    const deposit = Math.min(1, strength * 20);
    for (let j = y0; j <= y1; j++) for (let i = x0; i <= x1; i++) {
      const d = ((i - cx) ** 2 + (j - cy) ** 2) / (sigma * sigma), k = j * columns + i;
      ink[k] = Math.max(ink[k], deposit * Math.max(0, 1 - d / 6.76) ** 2);
      velocity[k] = Math.max(-1.2, Math.min(1.2, velocity[k] + strength * (1 - d) * Math.exp(-d)));
    }
    idle = 2.7;
    wake();
  }
  function field(dt) {
    if (idle <= 0) return;
    elapsed += dt;
    const end = height.length - columns - 1;
    while (elapsed >= 1 / 120) {
      elapsed -= 1 / 120;
      for (let i = columns + 1; i < end; i++) {
        const lap = height[i - 1] + height[i + 1] + height[i - columns] + height[i + columns] - 4 * height[i];
        velocity[i] = (velocity[i] + .36 * lap) * .961;
      }
      for (let i = columns + 1; i < end; i++) height[i] += velocity[i];
    }
    idle -= dt;
    if (idle <= 0) { height.fill(0); velocity.fill(0); ink.fill(0); encoded.fill(128); }
    else {
      const decay = Math.exp(-dt * 2.9);
      for (let i = columns + 1; i < end; i++) {
        ink[i] *= decay;
        encoded[4 * i + 2] = 128 + Math.round(127 * ink[i]);
        encoded[4 * i] = 128 + Math.round(121 * Math.tanh(.95 * (height[i - 1] - height[i + 1])));
        encoded[4 * i + 1] = 128 + Math.round(121 * Math.tanh(.95 * (height[i - columns] - height[i + columns])));
      }
    }
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, columns, rows, gl.RGBA, gl.UNSIGNED_BYTE, encoded);
  }

  const point = [0, 0, 0], target = [0, 0, 0];
  let prev = null;
  const pos = (e) => [(e.clientX - innerWidth / 2) / innerHeight, (innerHeight / 2 - e.clientY) / innerHeight];
  addEventListener('pointermove', (e) => {
    if (prev) {
      const dx = e.clientX - prev.x, dy = e.clientY - prev.y, length = Math.hypot(dx, dy);
      if (length > 2 && e.timeStamp - prev.time < 120) {
        const n = Math.min(8, Math.ceil(length / 14)), k = Math.min(1, length / 28) * .07;
        for (let i = 1; i <= n; i++) disturb(prev.x + i * dx / n, prev.y + i * dy / n, k / n, .032);
      }
    }
    prev = { x: e.clientX, y: e.clientY, time: e.timeStamp };
    target.splice(0, 3, ...pos(e), .6);
    wake();
  });
  addEventListener('pointerdown', (e) => {
    const control = e.target.closest('a,button,summary,.line');
    if (control) disturb(e.clientX, e.clientY, .2, .05);
  });
  document.addEventListener('pointerleave', () => { target[2] = 0; prev = null; });
  addEventListener('blur', () => { target[2] = 0; prev = null; });

  let budget = 1100000, slow = 0;
  function resize() {
    resetField();
    scale = Math.min(1.25, devicePixelRatio, Math.sqrt(budget / (innerWidth * innerHeight)));
    canvas.width = Math.round(innerWidth * scale);
    canvas.height = Math.round(innerHeight * scale);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform2f(resolution, canvas.width, canvas.height);
    dirty = true;
    wake();
  }
  // Each glass panel bends the surface at its rim.
  function glass() {
    const bounds = new Float32Array(8), radii = new Float32Array(2);
    [...document.querySelectorAll('[data-glass]')].slice(0, 2).forEach((el, i) => {
      const b = el.getBoundingClientRect();
      bounds.set([(b.x + b.width / 2) * scale, (innerHeight - b.y - b.height / 2) * scale, b.width * scale / 2, b.height * scale / 2], 4 * i);
      radii[i] = Math.min(parseFloat(getComputedStyle(el).borderTopLeftRadius), b.height / 2) * scale;
    });
    gl.uniform4fv(lens, bounds);
    gl.uniform1fv(radius, radii);
    dirty = false;
  }
  // 30 frames a second while focused, 10 while in the background, none while hidden.
  function paint(now) {
    frame = 0;
    if (document.hidden) { last = 0; return; }
    const budgetMs = document.hasFocus() ? 1000 / 30 : 1000 / 10;
    const animate = !reduced.matches && still === null;
    if (animate && last && now - last < budgetMs - 2) { frame = setTimeout(() => (frame = requestAnimationFrame(paint)), budgetMs - (now - last)); return; }
    const dt = last ? Math.min(.12, (now - last) / 1000) : 0;
    last = now;
    if (animate) {
      slow = dt > .06 ? slow + 1 : Math.max(0, slow - 1);
      if (slow > 20 && budget > 500000) { budget *= .75; slow = 0; resize(); }
      t += dt;
      field(dt);
      point.forEach((v, i) => (point[i] += (target[i] - v) * (1 - Math.exp(-dt * 8))));
    }
    if (dirty) glass();
    gl.uniform1f(time, t);
    gl.uniform1f(focus, 0);
    gl.uniform1f(cellSize, Math.max(2, Math.round(scale * 3)));
    gl.uniform4f(scan, 0, 0, 0, 0);
    gl.uniform3fv(mouse, point);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    canvas.classList.add('ready');
    if (snaps.length) {
      // A small, soft copy of the surface for the glass headings.
      const small = document.createElement('canvas');
      small.width = Math.round(innerWidth / 3); small.height = Math.round(innerHeight / 3);
      const sctx = small.getContext('2d');
      sctx.filter = 'brightness(2.1) saturate(1.35) blur(1.5px)';
      sctx.drawImage(canvas, 0, 0, small.width, small.height);
      const url = small.toDataURL('image/jpeg', .85);
      snaps.splice(0).forEach((cb) => cb(url));
    }
    if (animate) frame = setTimeout(() => (frame = requestAnimationFrame(paint)), budgetMs);
  }
  const snaps = [];
  window.metalSnap = (cb) => { snaps.push(cb); if (!frame) frame = requestAnimationFrame(paint); };
  function wake() { if (!frame && !canvas.classList.contains('nogl')) frame = requestAnimationFrame(paint); }
  canvas.addEventListener('webglcontextlost', () => { fallback(); cancelAnimationFrame(frame); });
  addEventListener('resize', resize);
  document.addEventListener('visibilitychange', wake);
  addEventListener('focus', wake);
  reduced.addEventListener('change', wake);
  const observer = new ResizeObserver(() => { dirty = true; wake(); });
  document.querySelectorAll('[data-glass]').forEach((el) => observer.observe(el));
  resize();
})();
