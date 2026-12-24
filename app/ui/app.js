// Every screen reads through one call: kf(args) runs `gyoza <args>` and returns its output.
const kf = (args) => window.__TAURI__.core.invoke("gyoza", { args });
const json = async (args) => JSON.parse(await kf(args));
const $ = (id) => document.getElementById(id);
const main = $("main");
const data = {}; // last result of each sidebar command
const running = new Set(); // agents with a turn in progress in this window

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const secs = (t) => (typeof t === "string" && isNaN(+t) ? Date.parse(t) / 1000 : +t);
const ago = (t) => {
  if (!t) return "";
  const m = Math.round((Date.now() / 1000 - secs(t)) / 60);
  return m < 1 ? "now" : m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
};
const inMin = (m) => (m <= 0 ? "due now" : m < 60 ? `in ${Math.round(m)} min` : `in ${Math.round(m / 60)} h`);
const every = (m) => (m % 60 ? `every ${m} min` : m === 60 ? "every hour" : `every ${m / 60} h`);
const hue = (s) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 17);
const CHEV = `<span class="chev">›</span>`;
const MARK = {
  claude: `<svg class="mark claude" viewBox="0 0 16 16"><g stroke="currentColor" stroke-width="1.6" stroke-linecap="round">${[0, 45, 90, 135].map((a) => `<line x1="8" y1="2" x2="8" y2="14" transform="rotate(${a} 8 8)"/>`).join("")}</g></svg>`,
  codex: `<svg class="mark codex" viewBox="0 0 16 16"><path d="M8 1.8l5.4 3.1v6.2L8 14.2l-5.4-3.1V4.9z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M6 6.6l1.6 1.4L6 9.4M8.6 9.6h1.8" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg>`,
};
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const dither = (kind) => `<span class="dither ${kind}">${BAYER.map((b) => `<i style="--o:${b < 8 ? 0.75 : 0.2};--d:-${(b / 16) * 1.6}s"></i>`).join("")}</span>`;

function agentState(a) {
  if (running.has(a.name)) return "run";
  return a.last && Date.now() / 1000 > a.last + a.every * 60 ? "due" : "";
}

// ---------- Markdown: escape first, then a small safe subset ----------
function md(src) {
  const out = [], lines = esc(src).split("\n");
  const inline = (s) => s
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<i>$2</i>")
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, `<span class="lnk" title="$2">$1</span>`);
  for (let i = 0; i < lines.length; i++) {
    let l = lines[i];
    if (/^\s*```/.test(l)) {
      const code = [];
      while (++i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i]);
      out.push(`<pre><code>${code.join("\n")}</code></pre>`);
    } else if (/^\s*\|.*\|\s*$/.test(l)) {
      const rows = [];
      for (; i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]); i++) rows.push(lines[i]);
      i--;
      const cells = (r) => r.trim().slice(1, -1).split("|").map((c) => inline(c.trim()));
      const body = rows.filter((r) => !/^\s*\|[\s:|-]+\|\s*$/.test(r));
      const [head, ...rest] = body;
      out.push(`<table><tr>${cells(head).map((c) => `<th>${c}</th>`).join("")}</tr>${rest.map((r) => `<tr>${cells(r).map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</table>`);
    } else if (/^\s*([-*]|\d+\.)\s+/.test(l)) {
      const ordered = /^\s*\d+\./.test(l), items = [];
      for (; i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i]); i++) items.push(lines[i]);
      i--;
      const tag = ordered ? "ol" : "ul";
      out.push(`<${tag}>${items.map((x) => `<li${/^\s{2,}/.test(x) ? ' class="nest"' : ""}>${inline(x.replace(/^\s*([-*]|\d+\.)\s+/, ""))}</li>`).join("")}</${tag}>`);
    } else if (/^#{1,6}\s/.test(l)) {
      out.push(`<h4>${inline(l.replace(/^#+\s*/, ""))}</h4>`);
    } else if (l.trim()) {
      const para = [l];
      while (i + 1 < lines.length && lines[i + 1].trim() && !/^\s*(```|\||[-*]\s|\d+\.\s|#)/.test(lines[i + 1])) para.push(lines[++i]);
      out.push(`<p>${inline(para.join("<br>"))}</p>`);
    }
  }
  return `<div class="md">${out.join("")}</div>`;
}

// ---------- Sidebar ----------
async function loadSide() {
  const got = await Promise.allSettled([json(["view", "lessons"]), json(["view", "agents"]), json(["view", "projects"]), json(["view", "connections"])]);
  ["lessons", "agents", "projects", "connections"].forEach((k, i) => (data[k] = got[i].status === "fulfilled" ? got[i].value : data[k] || []));
  drawSide();
}

function drawSide() {
  const lessons = data.lessons.flatMap((s) => s.lessons);
  $("you-count").textContent = lessons.length || "";
  $("agents").innerHTML = data.agents.map((a) => {
    const st = agentState(a);
    return `<a class="row" href="#/agents/${encodeURIComponent(a.name)}"><span class="glass" style="--h:${hue(a.name)}"></span>
      <span class="lbl">${esc(a.name)}</span>${st ? dither(st) : `<span class="meta">${ago(a.last)}</span>`}</a>`;
  }).join("") || `<div class="side-empty">None yet</div>`;
  $("projects").innerHTML = data.projects.map((p, i) => `<a class="row" href="#/projects/${i}"><span class="tile">${esc(p.name[0].toUpperCase())}</span>
      <span class="lbl">${esc(p.name)}</span><span class="meta">${ago(p.time)}</span></a>`).join("") || `<div class="side-empty">No chats found</div>`;
  const plans = data.connections.filter((c) => c.name === "Claude Code" || c.name === "Codex");
  $("plans").innerHTML = plans.map((c) => `<button class="plan">${MARK[c.name === "Codex" ? "codex" : "claude"]}${c.name === "Codex" ? "Codex" : "Claude"}
      <span class="${c.ok ? "ok" : "no"}">${c.ok ? "✓" : "–"}</span></button>`).join("") +
    `<div class="pop" id="pop" hidden>${data.connections.map((c) => `<div class="c"><span class="s ${c.ok ? "ok" : ""}"></span><b>${esc(c.name)}</b>
      <span>${esc(c.detail)}${c.ok ? "" : ", not set up"}</span></div>`).join("")}</div>`;
  $("plans").querySelectorAll(".plan").forEach((b) => (b.onclick = (e) => { e.stopPropagation(); $("pop").hidden = !$("pop").hidden; }));
  mark();
}
document.addEventListener("click", () => $("pop") && ($("pop").hidden = true));

function mark() {
  const h = location.hash || "#/you";
  document.querySelectorAll("aside a.row, aside a.nav").forEach((a) => a.classList.toggle("on", h === a.getAttribute("href") || (h.startsWith("#/chat/") && a.getAttribute("href") === chatProjectHref(h))));
}
function chatProjectHref(h) {
  const id = decodeURIComponent(h.slice(7));
  const i = (data.projects || []).findIndex((p) => p.chats.some((c) => c.id === id));
  return i < 0 ? "" : `#/projects/${i}`;
}

const crumb = (...parts) => ($("crumb").innerHTML = parts.map((p, i) => (i === parts.length - 1 ? `<b>${p}</b>` : p)).join(`<span class="sep">/</span>`));
const page = (html, wide) => (main.innerHTML = `<div class="page ${wide ? "wide" : ""}">${html}</div>`);
const clearEmpty = () => document.querySelector("main > .empty")?.remove();

// ---------- You ----------
function you() {
  crumb("You");
  const scopes = data.lessons.filter((s) => s.lessons.length);
  const all = scopes.flatMap((s) => s.lessons);
  const fresh = all.filter((l) => l.status === "untested").length;
  const synced = data.projects.filter((p) => p.synced).length;
  const name = (s) => (s.startsWith("person:") ? "About you" : s === "org" ? "Your team" : s.replace(/^agent:/, "For one agent: "));
  page(`<h1>What Gyoza knows about you</h1>
    <p class="sub">Learned from your Claude Code and Codex chats, across every project.</p>
    <div class="counts">
      <div class="count"><div class="n">${all.length}</div><div class="k">lessons</div></div>
      <div class="count"><div class="n ${fresh ? "accent" : ""}">${fresh}</div><div class="k">new today</div></div>
      <div class="count"><div class="n">${all.length - fresh}</div><div class="k">tested and in use</div></div>
      <div class="count"><div class="n">${synced}</div><div class="k">project${synced === 1 ? "" : "s"} getting it</div></div>
    </div>
    ${scopes.map((s) => `<div class="section">${esc(name(s.scope))}</div>${s.lessons.map((l) => `
      <div class="item" data-scope="${esc(s.scope)}" data-path="${esc(l.path)}">
        <div class="line">${CHEV}<span class="t">${l.path.startsWith("domain/") ? esc(l.about || title(l.path)) : `${esc(title(l.path))}<span class="about">${esc(l.about)}</span>`}</span>
          ${l.status === "untested" ? `<span class="new">new today</span><button class="ghost drop">Drop</button>` : ""}</div>
        <div class="body" hidden></div></div>`).join("")}`).join("")
    || `<p class="sub" style="margin-top:30px">Nothing yet. Lessons show up after Gyoza reads chats where something went wrong.</p>`}`);
  main.querySelectorAll(".item").forEach((it) => {
    const l = all.find((x) => x.path === it.dataset.path);
    it.querySelector(".line").onclick = (e) => {
      if (e.target.classList.contains("drop")) return;
      const b = it.querySelector(".body");
      if (!b.innerHTML) b.innerHTML = md(l.content.replace(/^---\n[\s\S]*?\n---\n/, "").replace(/^\s*# .*\n/, ""));
      b.hidden = !b.hidden;
      it.querySelector(".chev").style.transform = b.hidden ? "" : "rotate(90deg)";
    };
    const drop = it.querySelector(".drop");
    if (drop) drop.onclick = async () => {
      drop.disabled = true; drop.textContent = "Dropping…";
      try { await kf(["drop", "--scope", it.dataset.scope, "--path", it.dataset.path]); }
      catch (e) { drop.textContent = "Could not drop"; return; }
      data.lessons = await json(["view", "lessons"]); drawSide(); you();
    };
  });
}

const title = (path) => {
  const n = path.replace(/^skills\//, "").replace(/\/SKILL\.md$/, "").replace(/^domain\//, "").replace(/\.md$/, "").replace(/[-_]/g, " ");
  return n.charAt(0).toUpperCase() + n.slice(1);
};
const chatTitle = (t) => (t || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim() || "Pasted text";

// ---------- Agents ----------
function agent(name) {
  const a = data.agents.find((x) => x.name === name);
  if (!a) return empty("No agent by that name", "Pick one on the left, or make a new one.");
  crumb("Agents", esc(a.name));
  const turns = [];
  for (const r of a.log) r.kind === "lead" ? turns.push({ lead: r, tasks: [] }) : (turns.at(-1) || turns[turns.push({ lead: null, tasks: [] }) - 1]).tasks.push(r);
  const next = a.last ? (a.last + a.every * 60 - Date.now() / 1000) / 60 : 0;
  const st = agentState(a);
  page(`<div class="agent-head"><span class="glass big" style="--h:${hue(a.name)}"></span>
      <div class="grow"><h1>${esc(a.name)}</h1><div class="sub">${a.plan === "codex" ? "Runs on your Codex plan" : "Runs on your Claude plan"}${a.workers ? `, up to ${a.workers} workers a turn` : ""}</div></div>
      <button class="btn" id="run" ${st === "run" ? "disabled" : ""}>${st === "run" ? "Working…" : "Run a turn now"}</button></div>
    <p class="goal">${esc(a.goal)}</p>
    <div class="facts"><div><b>${every(a.every)}</b>how often</div><div><b>${st === "run" ? "running now" : a.last ? inMin(next) : "not started"}</b>next turn</div><div><b>${turns.length}</b>turns so far</div></div>
    <div id="err" class="err"></div>
    ${turns.reverse().map((t) => `<div class="turn"><div class="when">${t.lead ? ago(t.lead.at) + " ago" : ""}</div><div>
      ${t.lead ? `<div class="note ${t.lead.status === "failed" ? "failed" : ""}">${esc(t.lead.note)}${t.lead.status === "failed" ? " (this turn failed)" : ""}</div>` : ""}
      ${t.tasks.map((w) => `<details class="task"><summary>${CHEV}<span>${esc(w.title)}</span><span class="st">${w.status === "done" ? "" : esc(w.status) + " · "}${w.seconds}s</span></summary>
        <div class="body">${md(w.result)}</div></details>`).join("")}</div></div>`).join("")
    || `<p class="sub">No turns yet. Run one now, or wait for its schedule.</p>`}`);
  $("run").onclick = async () => {
    running.add(a.name); drawSide(); agent(a.name);
    try { await kf(["agent", "turn", a.name]); } catch (e) { running.delete(a.name); route(); $("err").textContent = String(e).slice(0, 300); return; }
    running.delete(a.name);
    data.agents = await json(["view", "agents"]); drawSide(); route();
  };
}

function newAgent() {
  crumb("Agents", "New agent");
  page(`<h1>New agent</h1><p class="sub">An agent keeps one goal. Each turn its lead picks the next tasks and small workers do them on your plan.</p>
    <form class="new" id="new">
      <label>Name<input name="name" placeholder="repo-watch" required pattern="[a-z0-9][a-z0-9-]*" autocomplete="off"></label>
      <label>Goal<textarea name="goal" rows="5" placeholder="What should it keep doing?" required></textarea></label>
      <div class="two"><label>Every (minutes)<input name="every" type="number" min="5" value="60"></label>
        <label>Plan<select name="plan"><option value="claude-code">Claude</option><option value="codex">Codex</option></select></label></div>
      <div><button class="btn">Make agent</button></div><div class="err" id="err"></div>
    </form>`);
  $("new").onsubmit = async (ev) => {
    ev.preventDefault();
    const f = new FormData(ev.target);
    try { await kf(["agent", "new", f.get("name"), "--goal", f.get("goal"), "--every", f.get("every"), "--plan", f.get("plan")]); }
    catch (e) { $("err").textContent = String(e).slice(0, 300); return; }
    data.agents = await json(["view", "agents"]); drawSide();
    location.hash = `#/agents/${encodeURIComponent(f.get("name"))}`;
  };
}

// ---------- Projects and chats ----------
function project(i) {
  const p = data.projects[i];
  if (!p) return empty("Pick a project", "Each folder you work in with Claude Code or Codex shows up on the left, with its chats.");
  crumb(esc(p.name));
  page(`<h1>${esc(p.name)}</h1><div class="path" style="margin-top:6px">${esc(p.path.replace(/^\/Users\/[^/]+/, "~"))}</div>
    <div class="quiet-line"><span class="s ${p.synced ? "ok" : ""}"></span>${p.synced ? "This folder gets what Gyoza knows about you." : "This folder does not get your knowledge yet."}</div>
    <div class="section" style="margin-top:30px">${p.chats.length} chat${p.chats.length === 1 ? "" : "s"}</div>
    ${p.chats.map((c) => `<a class="chat-row" href="#/chat/${encodeURIComponent(c.id)}">${MARK[c.tool] || ""}<span class="t">${esc(chatTitle(c.title))}</span><span class="when">${ago(c.time)}</span></a>`).join("")}`);
}

const shortArgs = (raw) => {
  let a = raw;
  try { a = typeof raw === "string" ? JSON.parse(raw) : raw; } catch {
    const m = String(raw).match(/"(?:command|file_path|path|pattern|url|query)":\s*"((?:[^"\\]|\\.)*)/);
    return (m ? m[1].replace(/\\(.)/g, "$1") : String(raw)).replace(/\s+/g, " ").slice(0, 160);
  }
  if (!a || typeof a !== "object") return String(a ?? "").slice(0, 160);
  const v = a.command ?? a.file_path ?? a.path ?? a.pattern ?? a.url ?? a.query ?? a.description ?? Object.values(a).find((x) => typeof x === "string") ?? "";
  return String(v).replace(/\s+/g, " ").slice(0, 160);
};

async function chat(id) {
  const pi = data.projects.findIndex((p) => p.chats.some((c) => c.id === id));
  const p = data.projects[pi], meta = p?.chats.find((c) => c.id === id);
  crumb(p ? `<a href="#/projects/${pi}">${esc(p.name)}</a>` : "Chat", esc(chatTitle(meta?.title).slice(0, 80)));
  page(`<div class="loading">Loading chat…</div>`);
  let c;
  try { c = await json(["view", "chat", id]); } catch (e) { return page(`<p class="sub">Could not open this chat: ${esc(e)}</p>`); }
  if (location.hash !== `#/chat/${encodeURIComponent(id)}`) return;
  if (!c.turns.length) return empty("This chat is empty", "Nothing was said in it yet.");
  page(`<div id="turns"></div><div class="more" id="more"></div>`);
  const box = $("turns"), sentinel = $("more");
  let n = 0;
  const one = (t) => {
    const calls = t.calls || [], replies = t.replies || [], notes = replies.length - 1;
    const label = [calls.length && `${calls.length} tool call${calls.length === 1 ? "" : "s"}`, notes > 0 && `${notes} note${notes === 1 ? "" : "s"}`].filter(Boolean).join(", ");
    return `<div class="msg"><div>${esc(t.request)}</div></div>
      ${label ? `<details class="worked"><summary>${CHEV}Worked · ${label}</summary><div class="calls"></div></details>` : ""}
      ${replies.length ? md(replies.at(-1)) : ""}
      ${t.tokens ? `<div class="foot">${Math.round(t.tokens / 1000)}k tokens</div>` : ""}`;
  };
  const more = () => {
    const end = Math.min(c.turns.length, n + 12), html = [];
    for (; n < end; n++) html.push(`<section data-i="${n}">${one(c.turns[n])}</section>`);
    box.insertAdjacentHTML("beforeend", html.join(""));
    if (n >= c.turns.length) io.disconnect();
  };
  // Tool calls render only when their fold is opened, so long chats stay fast.
  box.addEventListener("toggle", (e) => {
    const d = e.target;
    if (!d.classList?.contains("worked") || !d.open) return;
    const list = d.querySelector(".calls");
    if (list.innerHTML) return;
    const t = c.turns[+d.closest("section").dataset.i];
    list.innerHTML = t.replies.slice(0, -1).map((r) => `<div class="note-r">${md(r)}</div>`).join("") + (t.calls || []).map((k) => `<div class="call"><b>${esc(k.name)}</b>${esc(shortArgs(k.args))}</div>`).join("");
  }, true);
  const io = new IntersectionObserver((es) => es.some((x) => x.isIntersecting) && more(), { root: main, rootMargin: "800px" });
  more(); io.observe(sentinel);
}

// ---------- Empty state with a faint topographic field ----------
function empty(big, small) {
  main.innerHTML = "";
  clearEmpty();
  const e = document.createElement("div");
  e.className = "empty";
  e.innerHTML = `<canvas></canvas><div class="msg-e"><div class="big">${esc(big)}</div><div class="small">${esc(small)}</div></div>`;
  document.querySelector("main").appendChild(e);
  requestAnimationFrame(() => topo(e.querySelector("canvas")));
}

function topo(canvas) {
  const dpr = window.devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return;
  canvas.width = w * dpr; canvas.height = h * dpr;
  const ctx = canvas.getContext("2d"), g = 20, grid = [];
  let s = 4021;
  for (let i = 0; i < g * g; i++) grid.push((s = (s * 9301 + 49297) % 233280) / 233280);
  const at = (x, y) => grid[(((y % g) + g) % g) * g + (((x % g) + g) % g)];
  const sm = (t) => t * t * (3 - 2 * t);
  const n1 = (x, y) => { const xi = Math.floor(x), yi = Math.floor(y), u = sm(x - xi), v = sm(y - yi), a = at(xi, yi), b = at(xi + 1, yi), c = at(xi, yi + 1), d = at(xi + 1, yi + 1); return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v; };
  const f = (x, y) => n1(x, y) * 0.7 + n1(x * 2.3 + 7, y * 2.3 + 3) * 0.3;
  const step = Math.max(1, Math.round(dpr)), scale = 260 * dpr, band = (v) => Math.floor(v * 14);
  ctx.fillStyle = getComputedStyle(canvas).color;
  for (let y = 0; y < canvas.height; y += step) {
    let prev = band(f(0, y / scale));
    for (let x = step; x < canvas.width; x += step) {
      const b = band(f(x / scale, y / scale));
      if (b !== prev || b !== band(f(x / scale, (y + step) / scale))) ctx.fillRect(x, y, step, step);
      prev = b;
    }
  }
}

// ---------- Router: #/you, #/agents/<name>, #/agents/new, #/projects/<i>, #/chat/<id> ----------
function route() {
  clearEmpty();
  const [, kind, arg] = (location.hash || "#/you").match(/^#\/([^/]*)\/?(.*)$/) || [];
  mark();
  main.scrollTop = 0;
  if (kind === "agents" && arg === "new") return newAgent();
  if (kind === "agents") return arg ? agent(decodeURIComponent(arg)) : empty("Pick an agent", "Agents keep working on one goal, on a schedule.");
  if (kind === "projects") return arg === "" ? (crumb("Projects"), empty("Pick a project", "Each folder you work in with Claude Code or Codex shows up on the left, with its chats.")) : project(+arg);
  if (kind === "chat") return chat(decodeURIComponent(arg));
  return you();
}
window.addEventListener("hashchange", route);
loadSide().then(route);
setInterval(loadSide, 5 * 60000);
