// Screens read through one call: kf(args) runs `gyoza <args>` and returns its output.
const kf = (args, input) => window.__TAURI__.core.invoke("gyoza", { args, input });
// Tickets are read and changed by the app itself, in the same file `gyoza tickets` uses.
const tk = (what, args) => window.__TAURI__.core.invoke(`tickets_${what}`, args);
// So are the projects with their chats, and each chat.
const th = (what, args) => window.__TAURI__.core.invoke(`threads_${what}`, args);
// Views that read from the hub or start every connector are slow, so each shows its last copy at
// once and refreshes behind it; the page redraws in place if the fresh copy differs.
const SLOW = new Set(["knowledge", "waiting", "lessons", "curator", "connectors", "models"]);
const fetching = {};
let redrawT;
function redraw(hash) {
  clearTimeout(redrawT);
  redrawT = setTimeout(() => {
    if (location.hash !== hash || main.contains(document.activeElement) && document.activeElement.matches("input, textarea")) return;
    const y = main.scrollTop; route(); setTimeout(() => (main.scrollTop = y), 60);
  }, 250);
}
const json = async (args) => {
  if (args[0] !== "view" || args.length !== 2 || !SLOW.has(args[1])) return JSON.parse(await kf(args));
  const key = `view:${args[1]}`, hash = location.hash;
  let hit = null;
  try { hit = JSON.parse(localStorage.getItem(key) || "null"); } catch {}
  const fresh = () => (fetching[key] ||= kf(args).then((t) => {
    try { localStorage.setItem(key, JSON.stringify({ at: Date.now(), t })); } catch {}
    return t;
  }).finally(() => delete fetching[key]));
  if (!hit) return JSON.parse(await fresh());
  if (Date.now() - hit.at > 20000) fresh().then((t) => t !== hit.t && redraw(hash)).catch(() => {});
  return JSON.parse(hit.t);
};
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
const fresh = (t) => Date.now() / 1000 - t < 30; // a chat file written this recently is still running
const whenHtml = (c, cls) => `<span class="${cls} ${fresh(c.time) ? "y" : ""}" data-chat="${esc(c.id)}">${fresh(c.time) ? "live" : ago(c.time)}</span>`;
const inMin = (m) => (m <= 0 ? "due now" : m < 60 ? `in ${Math.round(m)} min` : `in ${Math.round(m / 60)} h`);
const every = (m) => (m % 60 ? `every ${m} min` : m === 60 ? "every hour" : `every ${m / 60} h`);
const hue = (s) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 17);
const CHEV = `<span class="chev">›</span>`;
const MARK = {
  grok: `<span class="mark">G</span>`,
  claude: `<svg class="mark claude" viewBox="0 0 16 16"><g stroke="currentColor" stroke-width="1.6" stroke-linecap="round">${[0, 45, 90, 135].map((a) => `<line x1="8" y1="2" x2="8" y2="14" transform="rotate(${a} 8 8)"/>`).join("")}</g></svg>`,
  codex: `<svg class="mark codex" viewBox="0 0 16 16"><path d="M8 1.8l5.4 3.1v6.2L8 14.2l-5.4-3.1V4.9z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M6 6.6l1.6 1.4L6 9.4M8.6 9.6h1.8" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg>`,
};

const ended = new Map(); // agent name -> "done" or "blocked", shown for a short while after a run
function agentState(a) {
  if (running.has(a.name)) return "run";
  if (ended.has(a.name)) return ended.get(a.name);
  if (a.error) return "blocked";
  return a.next && Date.now() / 1000 > a.next ? "due" : "";
}
// A time of day, with the date if it is not today.
const clock = (t) => {
  const d = new Date(t * 1000), time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString([], { month: "short", day: "numeric" })}, ${time}`;
};
// An agent's state in plain words: why its last turn failed, its last good turn, and its next one.
const failure = (a) => (a.error && !running.has(a.name) ? `failed: ${a.limit ? `limit until ${clock(a.limit)}` : a.error.split("\n")[0]}` : "");
const goodText = (a) => (a.good ? `last good ${clock(a.good)}` : "no good turn yet");
const nextText = (a) => (running.has(a.name) ? "working now" : a.paused ? "paused" : !a.next ? "not started" : a.next <= Date.now() / 1000 ? "next turn due now" : `next turn ${clock(a.next)}`);

// ---------- Markdown: escape first, then a small safe subset ----------
const BLOCK = /^\s*(```|\||[-*+]\s|\d+\.\s|#{1,6}\s|&gt;|(-{3,}|\*{3,})\s*$)/;
function fileLink(folder, path, line = "") {
  return `<a class="lnk" href="#" data-open-file="${esc(path)}" data-folder="${esc(folder)}" data-line="${esc(line)}">${esc(path)}${line ? ":" + esc(line) : ""}</a>`;
}

function md(src, folder) {
  const out = [], lines = esc(src).split("\n");
  const inline = (s) => s
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
    .replace(/~~([^~]+)~~/g, "<s>$1</s>")
    .replace(/(^|[^*\w])\*([^*\s][^*]*)\*/g, "$1<i>$2</i>")
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, `<span class="lnk" title="$2">$1</span>`);
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*```/.test(l)) {
      const lang = l.replace(/^\s*```/, "").trim(), code = [];
      while (++i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i]);
      out.push(`<div class="code"><div class="code-h"><span>${lang || "text"}</span><button class="copy" type="button">Copy</button></div><pre><code>${code.join("\n")}</code></pre></div>`);
    } else if (/^\s*\|.*\|\s*$/.test(l)) {
      const rows = [];
      for (; i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]); i++) rows.push(lines[i]);
      i--;
      const cells = (r) => r.trim().slice(1, -1).split("|").map((c) => inline(c.trim()));
      const [head, ...rest] = rows.filter((r) => !/^\s*\|[\s:|-]+\|\s*$/.test(r));
      out.push(`<div class="tbl"><table><tr>${cells(head).map((c) => `<th>${c}</th>`).join("")}</tr>${rest.map((r) => `<tr>${cells(r).map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</table></div>`);
    } else if (/^\s*([-*+]|\d+\.)\s+/.test(l)) {
      const ordered = /^\s*\d+\./.test(l), items = [];
      for (; i < lines.length && /^\s*([-*+]|\d+\.)\s+/.test(lines[i]); i++) items.push(lines[i]);
      i--;
      const tag = ordered ? "ol" : "ul";
      out.push(`<${tag}>${items.map((x) => `<li${/^\s{2,}/.test(x) ? ' class="nest"' : ""}>${inline(x.replace(/^\s*([-*+]|\d+\.)\s+/, ""))}</li>`).join("")}</${tag}>`);
    } else if (/^#{1,6}\s/.test(l)) {
      const level = l.match(/^#+/)[0].length;
      out.push(`<h4 class="h${Math.min(level, 3)}">${inline(l.replace(/^#+\s*/, ""))}</h4>`);
    } else if (/^\s*&gt;/.test(l)) {
      const q = [];
      for (; i < lines.length && /^\s*&gt;/.test(lines[i]); i++) q.push(lines[i].replace(/^\s*&gt;\s?/, ""));
      i--;
      out.push(`<blockquote>${inline(q.join("<br>"))}</blockquote>`);
    } else if (/^\s*(-{3,}|\*{3,})\s*$/.test(l)) {
      out.push("<hr>");
    } else if (l.trim()) {
      const para = [l];
      while (i + 1 < lines.length && lines[i + 1].trim() && !BLOCK.test(lines[i + 1])) para.push(lines[++i]);
      out.push(`<p>${inline(para.join("<br>"))}</p>`);
    }
  }
  const html = `<div class="md">${out.join("")}</div>`;
  if (!folder || !src.includes("`")) return html;
  const template = document.createElement("template");
  template.innerHTML = html;
  for (const code of template.content.querySelectorAll(":not(pre) > code")) {
    const match = code.textContent.match(/^([\w.@+/-]+)(?::([1-9]\d*))?$/);
    if (!match) continue;
    const [, path, line] = match;
    if (path.startsWith("/") || path.endsWith("/") || path.split("/").includes("..")) continue;
    if (path.includes("/") || /\.(py|js|jsx|ts|tsx|html?|css|rs|go|java|c|cpp|h|sh|json|ya?ml|toml|md|txt|sql|lock|svg)$/i.test(path))
      code.innerHTML = fileLink(folder, path, line);
  }
  return template.innerHTML;
}

document.addEventListener("click", (e) => {
  const link = e.target.closest?.("[data-open-file]");
  if (!link) return;
  e.preventDefault();
  const { folder, openFile, line } = link.dataset;
  link.removeAttribute("title");
  kf(["open", folder, openFile, ...(line ? [line] : [])]).catch((err) => { link.title = String(err); });
});

// Copy buttons on code blocks, and "show all" on long tool output.
document.addEventListener("click", (e) => {
  const b = e.target.closest?.(".copy, .showall");
  if (!b || b.classList.contains("reply-copy")) return;
  if (b.classList.contains("copy") && b.closest(".code")) {
    navigator.clipboard?.writeText(b.closest(".code").querySelector("code").innerText);
    b.textContent = "Copied"; setTimeout(() => (b.textContent = "Copy"), 1200);
  } else if (b.classList.contains("showall")) { b.previousElementSibling.classList.remove("capped"); b.remove(); }
});

// ---------- Sidebar ----------
async function loadSide() {
  const got = await Promise.allSettled([json(["view", "lessons"]), json(["view", "agents"]), th("projects"), json(["view", "connections"]), json(["team"]), json(["view", "waiting"])]);
  ["lessons", "agents", "projects", "connections", "team", "waiting"].forEach((k, i) => (data[k] = got[i].status === "fulfilled" ? got[i].value : data[k] || []));
  drawSide();
  plans().then(drawMe);
}

// Turns run in the background, so the agents' state is read again each minute.
async function loadAgents() {
  if (document.hidden) return;
  try { data.agents = await json(["view", "agents"]); drawSide(); } catch {}
}

// Marks the threads being written right now, whoever started them. A thread not seen before reloads the projects.
let liveIds = "";
async function markLive() {
  if (document.hidden || !data.projects) return;
  const byId = () => new Map(data.projects.flatMap((p) => p.chats.map((c) => [c.id, c])));
  try {
    const now = await th("live");
    let known = byId();
    if (now.some((c) => !known.has(c.id))) { data.projects = await th("projects"); known = byId(); }
    for (const c of now) if (known.has(c.id)) known.get(c.id).time = c.time;
    const ids = now.map((c) => c.id).sort().join();
    if (ids !== liveIds) { liveIds = ids; drawSide(); }
    document.querySelectorAll("[data-chat]").forEach((el) => {
      const c = known.get(el.dataset.chat);
      if (c) el.outerHTML = whenHtml(c, el.classList[0]);
    });
  } catch {}
}

// What waits on the person: messages agents sent them, and changes that need their yes.
function needsHtml() {
  const you = (data.team || []).find((m) => m.name === "you"), asks = (data.waiting || []).filter((w) => w.kind !== "untested");
  return [you?.unread && `<a class="need" href="#/team"><i></i>${plural(you.unread, "message")} from your agents</a>`,
    ...asks.map((w) => `<a class="need" href="#/curator"><i></i>${w.kind === "test" ? "A test waits for your yes" : "Changes ready to go live"}</a>`)].filter(Boolean).join("");
}

// Projects open in the sidebar, kept across launches.
const opened = new Set(JSON.parse(localStorage.getItem("opened") || "[]"));
const keepOpened = () => localStorage.setItem("opened", JSON.stringify([...opened]));
function currentProject() {
  const h = location.hash;
  if (h.startsWith("#/projects/")) return +h.slice(11);
  if (h.startsWith("#/chat/")) { const id = decodeURIComponent(h.slice(7)); return (data.projects || []).findIndex((p) => p.chats.some((c) => c.id === id)); }
  if (h.startsWith("#/fork/")) { const id = decodeURIComponent(h.slice(7).split("/copy/")[0]); return (data.projects || []).findIndex((p) => p.chats.some((c) => c.id === id)); }
  return -1;
}

// Every thread across projects, newest first, with its project.
const threadList = (projects = data.projects || []) => projects.flatMap((p, i) => p.chats.map((c) => ({ ...c, project: p.name, pi: i }))).sort((x, y) => y.time - x.time);
// A list as it is shown: archived threads left out, pinned ones first, then the newest.
const inOrder = (cs) => cs.filter((c) => !c.archived).sort((x, y) => !!y.pinned - !!x.pinned || y.time - x.time);
// Opens the menu to rename, pin or archive a thread.
const moreBtn = (c) => `<button type="button" class="copybtn sm ghost tmore" data-more="${esc(c.id)}" data-title="${esc(chatTitle(c.title))}" data-pinned="${c.pinned ? 1 : ""}" data-archived="${c.archived ? 1 : ""}" data-cwd="${esc(c.cwd || "")}" title="Rename, pin, archive or fork" aria-label="Rename, pin, archive or fork">⋯</button>`;
let listChanged = () => {}; // redraws the threads the page on screen shows
const CHEVI = `<svg viewBox="0 0 10 10"><path d="M3.5 2.5L6 5 3.5 7.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const shut = new Set(); // projects closed by hand in this window

// The nav picks a place; the lower sidebar shows what is inside it.
const HKEY = () => (location.hash || "#/new").split("/")[1] || "new";
const PLACE = () => ({ levels: "knowledge", you: "knowledge", shared: "threads", chat: "threads", fork: "threads", projects: "new", folder: "new", tickets: "new", team: "agents" }[HKEY()] || HKEY());
const SECTION = () => ({ curator: "knowledge", threads: "new" }[PLACE()] || PLACE());
const GAV = ["#D9FF3D", "#F4F4F0", "#FFB36B", "#9FD8FF", "#FF8FB0", "#B9A6FF"];
const GPATH = "M49.61 28.78C49.22 28.78 49.39 28.71 49.09 28.91C48.78 29.10 48.44 29.06 47.79 29.95C47.14 30.84 45.81 33.42 45.18 34.24C44.55 35.07 44.38 34.83 44.01 34.90C43.64 34.96 43.27 34.81 42.97 34.64C42.66 34.46 42.43 34.20 42.19 33.85C41.95 33.51 41.86 33.03 41.54 32.55C41.21 32.07 40.60 31.32 40.23 30.99C39.87 30.66 39.63 30.66 39.32 30.60C39.02 30.53 38.74 30.51 38.41 30.60C38.09 30.69 37.70 30.90 37.37 31.12C37.04 31.34 36.68 31.64 36.46 31.90C36.24 32.16 36.33 31.66 36.07 32.68C35.81 33.70 35.24 36.96 34.90 38.02C34.55 39.08 34.33 38.89 33.98 39.06C33.64 39.24 33.09 39.11 32.81 39.06C32.53 39.02 32.88 39.24 32.29 38.80C31.71 38.37 30.12 36.85 29.30 36.46C28.47 36.07 27.76 36.39 27.34 36.46C26.93 36.52 27.08 36.50 26.82 36.85C26.56 37.20 25.93 37.63 25.78 38.54C25.63 39.45 25.85 41.54 25.91 42.32C25.98 43.10 26.13 42.77 26.17 43.23C26.22 43.68 26.22 44.66 26.17 45.05C26.13 45.44 26.13 45.40 25.91 45.57C25.69 45.75 25.80 45.99 24.87 46.09C23.94 46.20 21.31 46.12 20.31 46.22C19.31 46.33 19.21 46.59 18.88 46.74C18.55 46.90 18.53 46.90 18.36 47.14C18.19 47.37 17.95 47.70 17.84 48.18C17.73 48.65 17.62 49.48 17.71 50.00C17.80 50.52 17.69 50.39 18.36 51.30C19.03 52.21 20.81 54.10 21.74 55.47C22.68 56.84 23.52 58.64 23.96 59.51C24.39 60.37 24.20 60.42 24.35 60.68C24.50 60.94 24.61 60.72 24.87 61.07C25.13 61.41 25.33 62.09 25.91 62.76C26.50 63.43 27.71 64.54 28.39 65.10C29.06 65.67 29.30 65.76 29.95 66.15C30.60 66.54 31.08 66.99 32.29 67.45C33.51 67.90 35.31 68.53 37.24 68.88C39.17 69.23 41.73 69.38 43.88 69.53C46.03 69.68 47.53 69.84 50.13 69.79C52.73 69.75 57.31 69.44 59.51 69.27C61.70 69.10 61.94 69.05 63.28 68.75C64.63 68.45 66.34 67.95 67.58 67.45C68.82 66.95 69.66 66.49 70.70 65.76C71.74 65.02 73.03 63.85 73.83 63.02C74.63 62.20 74.98 61.74 75.52 60.81C76.06 59.87 76.58 58.38 77.08 57.42C77.58 56.47 77.71 56.14 78.52 55.08C79.32 54.01 81.27 51.89 81.90 51.04C82.53 50.20 82.23 50.39 82.29 50.00C82.36 49.61 82.40 49.15 82.29 48.70C82.18 48.24 81.88 47.61 81.64 47.27C81.40 46.92 81.38 46.90 80.86 46.61C80.34 46.33 79.45 45.90 78.52 45.57C77.58 45.25 76.02 44.97 75.26 44.66C74.50 44.36 74.20 44.21 73.96 43.75C73.72 43.29 73.74 42.71 73.83 41.93C73.91 41.15 74.46 39.78 74.48 39.06C74.50 38.35 74.18 38.00 73.96 37.63C73.74 37.26 73.50 37.04 73.18 36.85C72.85 36.65 72.48 36.52 72.01 36.46C71.53 36.39 71.29 36.31 70.31 36.46C69.34 36.61 67.06 37.26 66.15 37.37C65.23 37.48 65.17 37.33 64.84 37.11C64.52 36.89 64.32 36.89 64.19 36.07C64.06 35.24 64.21 32.96 64.06 32.16C63.91 31.36 63.61 31.49 63.28 31.25C62.96 31.01 62.59 30.79 62.11 30.73C61.63 30.66 61.05 30.64 60.42 30.86C59.79 31.08 59.14 31.49 58.33 32.03C57.53 32.57 56.25 33.75 55.60 34.11C54.95 34.48 54.71 34.27 54.43 34.24C54.14 34.22 54.08 34.16 53.91 33.98C53.73 33.81 53.62 33.90 53.39 33.20C53.15 32.51 52.80 30.53 52.47 29.82C52.15 29.10 51.91 29.08 51.43 28.91C50.95 28.73 50.00 28.78 49.61 28.78ZM49.22 37.63C49.89 37.63 50.74 37.67 51.04 37.76C51.35 37.85 52.63 37.65 51.04 38.15C49.46 38.65 43.42 40.15 41.54 40.76C39.65 41.36 40.45 41.17 39.71 41.80C38.98 42.43 37.59 44.08 37.11 44.53C36.63 44.99 36.85 44.70 36.85 44.53C36.85 44.36 36.85 43.97 37.11 43.49C37.37 43.01 37.72 42.34 38.41 41.67C39.11 40.99 40.26 40.04 41.28 39.45C42.30 38.87 43.58 38.43 44.53 38.15C45.49 37.87 46.22 37.85 47.01 37.76C47.79 37.67 48.55 37.63 49.22 37.63ZM58.72 39.19C59.42 39.11 60.48 39.15 61.07 39.19C61.65 39.24 61.50 39.17 62.24 39.45C62.98 39.74 64.78 40.52 65.49 40.89C66.21 41.25 66.41 41.51 66.54 41.67C66.67 41.82 66.62 41.93 66.28 41.80C65.93 41.67 65.28 41.17 64.45 40.89C63.63 40.60 62.22 40.26 61.33 40.10C60.44 39.95 60.03 39.89 59.11 39.97C58.20 40.06 56.23 40.67 55.86 40.63C55.49 40.58 56.42 39.95 56.90 39.71C57.38 39.47 58.03 39.28 58.72 39.19ZM33.72 42.71C34.18 42.40 34.07 42.62 34.11 42.71C34.16 42.80 34.35 42.71 33.98 43.23C33.62 43.75 32.64 44.62 31.90 45.83C31.16 47.05 30.21 48.81 29.56 50.52C28.91 52.24 28.32 55.19 27.99 56.12C27.67 57.05 27.73 56.38 27.60 56.12C27.47 55.86 27.26 55.36 27.21 54.56C27.17 53.75 27.13 52.34 27.34 51.30C27.56 50.26 28.06 49.20 28.52 48.31C28.97 47.42 29.60 46.55 30.08 45.96C30.56 45.38 31.16 45.03 31.38 44.79C31.60 44.55 30.99 44.88 31.38 44.53C31.77 44.18 33.27 43.01 33.72 42.71Z";
const GBUN = `<svg class="bun" viewBox="10 14 80 60" aria-hidden="true"><path d="${GPATH}" fill="var(--yuzu)"/></svg>`;
const BUN = `<div class="loading" role="status" aria-label="Loading">${GBUN}</div>`;
const GSTATE = { run: "working", due: "waiting", done: "done", blocked: "blocked" };
// Each agent is a gyoza that shows what it is doing: breathing when idle, steaming while working, hopping when it needs you.
const gav = (a, i = 0) => `<span class="gav ${GSTATE[agentState(a)] || "idle"}" style="--g:${GAV[[...a.name].reduce((t, ch) => t + ch.charCodeAt(0), i) % GAV.length]}"><svg viewBox="10 14 80 60"><g class="lean">`
  + `<g class="steam"><path d="M42 28q-3-4 0-8t0-8"/><path d="M50 26q-3-4 0-8t0-8"/><path d="M58 28q-3-4 0-8t0-8"/></g><g class="body"><path class="skin" d="${GPATH}"/>`
  + `<g class="eyes"><ellipse class="eye" cx="43" cy="53" rx="3.3" ry="4.1"/><ellipse class="eye" cx="57" cy="53" rx="3.3" ry="4.1"/><path class="happy" d="M40 54q3-4 6 0"/><path class="happy" d="M54 54q3-4 6 0"/></g></g></g></svg></span>`;
const knN = (l) => l.files.filter((f) => KINDS.some(([, , t]) => t(f.path))).length;
const memN = (l) => l.memory.facts.length + l.memory.episodes.length + l.memory.notes.length + (l.memory.profile?.preferences?.length || 0);

function projectsHtml() {
  const cur = currentProject();
  return (data.projects || []).map((p, i) => {
    const isOpen = !shut.has(p.path) && (opened.has(p.path) || i === cur), cs = inOrder(p.chats);
    return `<div class="proj ${isOpen ? "open" : ""}" data-path="${esc(p.path)}"><div class="prow"><button class="tw" aria-label="Show threads">${CHEVI}</button>
      <a class="pn" href="#/projects/${i}">${esc(p.name)}</a><span class="meta">${cs.length || ""}</span></div>
      ${isOpen ? `<div class="pts">${cs.slice(0, 5).map((c) => `<a class="pt" href="#/chat/${encodeURIComponent(c.id)}"><span class="lbl">${esc(chatTitle(c.title))}</span>${whenHtml(c, "meta")}${moreBtn(c)}</a>`).join("")
        || `<span class="pt none">No threads yet</span>`}${cs.length > 5 ? `<a class="pt more" href="#/threads/p/${i}">All ${cs.length}</a>` : ""}</div>` : ""}</div>`;
  }).join("") || `<div class="side-empty">No projects yet</div>`;
}
// An agent in the sidebar, with its state under its name.
const agentRow = (a, i) => `<a class="sn ag" href="#/agents/${encodeURIComponent(a.name)}">${gav(a, i)}<span class="lbl">${esc(a.name)}`
  + `${failure(a) ? `<small class="err" title="${esc(failure(a))}">${esc(failure(a))}</small>` : ""}<small>${esc(goodText(a))}</small><small>${esc(nextText(a))}</small></span></a>`;
// The persistent agents, each with its own gyoza, under the projects.
function crewHtml() {
  const as = data.agents || [];
  return `<div class="head"><a href="#/agents">Agents</a><a class="plus" href="#/agents/new" title="New agent">+</a></div>`
    + (as.map(agentRow).join("")
      || `<a class="sn" href="#/agents/new"><span class="lbl">Make an agent that keeps working</span></a>`);
}
function knowledgeSide() {
  if (!data.knowledge) loadKnowledge().then(() => SECTION() === "knowledge" && drawSide()).catch(() => {});
  const waiting = (data.waiting || []).reduce((n, w) => n + w.files.length, 0);
  const L = [...(data.knowledge || [])].sort((a, b) => LEVEL_ORDER(a.scope) - LEVEL_ORDER(b.scope));
  const row = (l) => `<a class="sn d${LEVEL_ORDER(l.scope)} ${location.hash.startsWith("#/knowledge") || location.hash.startsWith("#/levels") ? (l.scope === lvl ? "on" : "") : ""}" href="#/knowledge/${encodeURIComponent(l.scope)}"><span class="lbl">${esc(levelName(l))}</span><span class="meta">${knN(l) + memN(l) || ""}</span></a>`;
  const group = (name, ls) => (ls.length ? `<div class="head"><span>${name}</span></div>${ls.map(row).join("")}` : "");
  return (L.length ? group("Workspace", L.filter((l) => LEVEL_ORDER(l.scope) < 2)) + group("Projects", L.filter((l) => LEVEL_ORDER(l.scope) === 2)) + group("You", L.filter((l) => LEVEL_ORDER(l.scope) > 2))
      : `<div class="side-empty bun-s">${GBUN}</div>`);
}
function agentsSide() {
  return (data.agents || []).map(agentRow).join("")
    + `<a class="sn" href="#/team"><span class="lbl">Agent messages</span></a>` || `<div class="side-empty">No agents yet</div>`;
}
function connectorsSide() {
  plans().then((ps) => { if (SECTION() !== "connectors") return;
    $("ctx").innerHTML = ps.filter((p) => p.tool !== "grok").map((p) => `<a class="sn" href="#/connectors"><i class="st ${p.signed_in ? "on" : ""}"></i><span class="lbl">${esc(p.name)}</span><span class="meta">${p.signed_in ? esc(cap(p.plan || "on")) : "off"}</span></a>`).join("")
      + `<a class="sn" href="#/connectors"><i class="st"></i><span class="lbl">Grok Bot</span><span class="meta">link</span></a>`; });
  return "";
}
function drawSide() {
  const sec = SECTION(), set = (t, act, html) => { $("side-title").textContent = t; $("side-act").innerHTML = act; $("ctx").innerHTML = html; };
  const waiting = (data.waiting || []).reduce((n, w) => n + w.files.length, 0);
  $("n-learn").textContent = waiting || ""; $("n-learn").className = waiting ? "y" : "";
  $("n-threads").textContent = inOrder(threadList()).length || "";
  const working = (data.agents || []).filter((a) => agentState(a) === "run").length;
  $("n-agents").textContent = working ? "working" : (data.agents || []).length || ""; $("n-agents").className = working ? "y" : "";
  if (sec === "settings") return mark();
  if (sec === "knowledge") set("", "", knowledgeSide());
  else if (sec === "agents") set("Agents", `<a class="plus" href="#/agents/new" title="New agent">+</a>`, agentsSide());
  else if (sec === "connectors") set("Connectors", "", connectorsSide());
  else {
    set("", "", `${needsHtml()}${crewHtml()}<div class="head"><span>Projects</span><a class="plus" href="#/projects/new" title="Add a project">+</a></div>${projectsHtml()}`);
    $("ctx").querySelectorAll(".tw").forEach((b) => (b.onclick = () => {
      const proj = b.closest(".proj"), path = proj.dataset.path;
      if (proj.classList.contains("open")) { shut.add(path); opened.delete(path); } else { shut.delete(path); opened.add(path); }
      keepOpened(); drawSide();
    }));
  }
  mark();
}

function mark() {
  const h = location.hash || "#/new", sec = SECTION();
  document.querySelectorAll("#nav .it").forEach((a) => a.classList.toggle("on", a.dataset.s === PLACE()));
  // The yuzu strip slides to the place you picked.
  const nav = $("nav"), on = nav.querySelector(".it.on");
  let strip = nav.querySelector(".strip");
  if (!strip) { strip = document.createElement("i"); strip.className = "strip"; nav.prepend(strip); }
  strip.style.opacity = on ? 1 : 0;
  if (on) strip.style.transform = `translateY(${on.offsetTop}px)`;
  document.querySelectorAll("#ctx .pt, #ctx .pn, #ctx .ag").forEach((a) => a.classList.toggle("on", a.getAttribute("href") === h));
}

// The person, bottom left: name and the plans they brought.
async function drawMe() {
  const ps = (await plans()).filter((p) => p.signed_in);
  $("me-plans").textContent = ps.map((p) => `${p.name.replace(/ Code$/, "")}${p.plan ? " " + cap(p.plan) : ""}`).join(" · ") || "No plan connected";
  $("me-plans").title = $("me-plans").textContent;
}

// A page header: the title, actions on the right.
const ptop = (cmd, title, sub = "", acts = "") => `<header class="top"><div class="grow"><h1>${title}</h1></div>${acts ? `<div class="tacts">${acts}</div>` : ""}</header>`;

function chatProjectHref(h) {
  const id = decodeURIComponent(h.slice(7));
  const i = (data.projects || []).findIndex((p) => p.chats.some((c) => c.id === id));
  return i < 0 ? "" : `#/projects/${i}`;
}

// The knowledge pages share one header: a tab per view.
const KTABS = [["knowledge", "Levels"], ["curator", "What it learned"]];
const ktabs = (on, ...rest) => ($("crumb").innerHTML = `<span class="ktabs">${KTABS.map(([k, n]) => `<a href="#/${k}" class="${k === on ? "on" : ""}">${n}</a>`).join("")}</span>${rest.map((r) => `<span class="sep">/</span><b>${r}</b>`).join("")}`);
const crumb = (...parts) => ($("crumb").innerHTML = parts.map((p, i) => (i === parts.length - 1 ? `<b>${p}</b>` : p)).join(`<span class="sep">/</span>`));
const page = (html, wide) => (main.innerHTML = `<div class="page ${wide ? "wide" : ""}">${html}</div>`);
const clearEmpty = () => document.querySelector("main > .empty")?.remove();


// ---------- Knowledge factory: levels, the curator, raw data ----------
// Levels, top to bottom. Every agent reads its own level and every level above it.
const LEVEL_ORDER = (s) => (s === "org" ? 0 : s.startsWith("team:") ? 1 : s.startsWith("project:") ? 2 : s.startsWith("person:") ? 3 : 4);
const levelName = (l) => (l.scope === "org" ? "Workspace" : l.scope.startsWith("team:") ? `Team ${l.scope.slice(5)}` : l.scope.startsWith("project:") ? l.scope.slice(8)
  : l.scope.startsWith("person:") ? "You" : l.label);
const KINDS = [
  ["goals", "Goals", (p) => p === "goals.md"],
  ["workflows", "Workflows", (p) => /^skills\/[^/]+\/SKILL\.md$/.test(p) && !p.startsWith("skills/standard-work/")],
  ["standard", "Standard work", (p) => p === "skills/standard-work/SKILL.md"],
  ["domain", "Domain", (p) => /^domain\/.+\.md$/.test(p)],
];
const chatKey = (id) => sessionOf(id).slice(0, 12);
const allChats = () => (data.projects || []).flatMap((p) => p.chats.map((c) => ({ ...c, project: p.name, path: p.path })));
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
function levelChats(l) {
  const cs = allChats();
  if (l.scope.endsWith("-claude-code")) return cs.filter((c) => c.tool === "claude");
  if (l.scope.endsWith("-codex")) return cs.filter((c) => c.tool === "codex");
  if (l.scope.startsWith("project:")) return cs.filter((c) => slug(c.path.split("/").pop()) === l.scope.slice(8));
  return cs;
}
function reads(l, L) {
  const up = L.filter((x) => LEVEL_ORDER(x.scope) < LEVEL_ORDER(l.scope) && (LEVEL_ORDER(x.scope) !== 2 || LEVEL_ORDER(l.scope) === 2 && x === l));
  return [...up.filter((x) => !x.scope.startsWith("project:")), l];
}
let lvl = "", tab = "knowledge", open = "";
function loadKnowledge() {
  return json(["view", "knowledge"]).then((k) => (data.knowledge = k));
}
async function levels(arg) {
  crumb("Knowledge");
  if (arg) lvl = decodeURIComponent(arg);
  const here = () => /^#\/(levels|knowledge)/.test(location.hash);
  if (data.knowledge) drawLevels(); else page(BUN);
  const [k, w] = await Promise.allSettled([loadKnowledge(), json(["view", "waiting"])]);
  if (w.status === "fulfilled") data.waiting = w.value;
  if (!data.knowledge) return here() && page(`<p class="sub">Could not load levels: ${esc(k.reason)}</p>`);
  if (here()) drawLevels();
}
function drawLevels() {
  const L = [...data.knowledge].sort((a, b) => LEVEL_ORDER(a.scope) - LEVEL_ORDER(b.scope));
  if (!L.length) return empty("No levels yet", "Set up the knowledge factory, then chat as usual.");
  const cur = L.find((l) => l.scope === lvl) || L.find((l) => l.scope.startsWith("person:")) || L[0];
  lvl = cur.scope;
  crumb("Knowledge", esc(levelName(cur)));
  const mem = (l) => l.memory.facts.length + l.memory.episodes.length + l.memory.notes.length + (l.memory.profile?.preferences?.length || 0);
  const kn = (l) => l.files.filter((f) => KINDS.some(([, , t]) => t(f.path)));
  const files = kn(cur);
  const chats = levelChats(cur);
  const wait = (data.waiting || []).find((w) => w.scope === cur.scope);
  let body = "";
  if (tab === "knowledge") {
    const f = files.find((x) => x.path === open);
    body = f ? `<div class="viewer"><div class="vhead"><button class="copybtn sm" id="back">All knowledge</button><span class="fpath">${esc(f.path)}</span>
          ${f.status === "untested" ? `<span class="new">untested</span><button class="copybtn sm" id="drop">Drop</button>` : `<span class="tag">tested</span>`}
          <button class="copybtn sm" id="copy">Copy</button></div>${f.content.trim() ? md(f.content.replace(/^---\n([\s\S]*?)\n---\n/, "")) : `<p class="none">Empty file.</p>`}</div>`
      : KINDS.map(([key, name, test]) => {
        const xs = files.filter((x) => test(x.path));
        return `<div class="kgroup"><div class="section">${name}<span class="c">${xs.length}</span></div>${xs.length ? xs.map((x) => `<button class="krow" data-path="${esc(x.path)}">
            <span class="t">${esc(title(x.path))}</span><span class="about">${esc(_firstLine(x.content))}</span>${x.status === "untested" ? `<span class="new">untested</span>` : ""}</button>`).join("")
          : `<p class="none">${{ goals: "No goals at this level.", workflows: "No workflows yet. A workflow is a set of steps done again and again.", standard: "No standard work yet. A rule every agent here follows.", domain: "No domain knowledge yet. What an agent needs to know about the field." }[key]}</p>`}</div>`;
      }).join("");
  } else if (tab === "memory") {
    const m = cur.memory, li = (xs, f) => xs.length ? xs.map((x) => `<div class="mrow">${f(x)}</div>`).join("") : `<p class="none">Nothing yet.</p>`;
    body = `<div class="kgroup"><div class="section">Profile<span class="c">${m.profile?.preferences?.length || 0}</span></div>${li(m.profile?.preferences || [], (p) => esc(p))}</div>
      <div class="kgroup"><div class="section">Facts<span class="c">${m.facts.length}</span></div>${li(m.facts, (x) => esc(x.content))}</div>
      <div class="kgroup"><div class="section">Past sessions<span class="c">${m.episodes.length}</span></div>${li(m.episodes, (x) => `${esc(x.situation)}<span class="about">Tried: ${esc(x.tried)} · Outcome: ${esc(x.outcome)}</span>`)}</div>
      <div class="kgroup"><div class="section">Notes<span class="c">${m.notes.length}</span></div>${li(m.notes, (x) => `${esc(x.text)}<span class="about">${esc(x.by || "")}${x.at ? ` · ${esc(x.at)}` : ""}${(x.evidence || []).map((e) => chatLink(e)).join("")}</span>`)}</div>
      <p class="hint">Notes are new today. Tonight they are folded into facts and past sessions, merged and pruned.</p>`;
  } else {
    body = `<p class="hint">Raw data: what you and your agents said and did. The curator reads it; nothing here is given to agents directly.</p>
      ${chats.slice(0, 40).map((c) => `<a class="chat-row" href="#/chat/${encodeURIComponent(c.id)}">${MARK[c.tool] || ""}<span class="t">${esc(chatTitle(c.title))}<span class="about">${esc(c.project)}</span></span><span class="when">${ago(c.time)}</span></a>`).join("") || `<p class="none">No chats at this level.</p>`}`;
  }
  page(ptop("knowledge", esc(levelName(cur))) + `<div class="lvpage"><section class="lvmain">
      <p class="reads">Agents here read ${reads(cur, L).map((x) => `<b>${esc(levelName(x))}</b>`).join(" › ")}</p>
      ${wait ? `<a class="waitline" href="#/curator">${wait.kind === "test" ? `A test waits for your OK (${wait.files.length} files)` : wait.kind === "untested" ? `${wait.files.length} changes are untested until tonight` : `${wait.files.length} tested changes are ready to go live`} →</a>` : ""}
      <div class="ktop"><div class="ptabs">${[["knowledge", `Knowledge ${files.length}`], ["memory", `Memory ${mem(cur)}`], ["data", `Chats ${chats.length}`]].map(([k, n]) => `<label class="ptab"><input type="radio" name="tab" value="${k}" ${tab === k ? "checked" : ""}>${n}</label>`).join("")}</div>
        <button class="copybtn sm" id="export">Export all levels</button></div>
      <p class="tabhint">${{ knowledge: "Knowledge is how to work: rules, workflows and skills your agents follow. The curator writes it from your chats, and nothing is shared until you say yes.",
        memory: "Memory is what they know about you: facts, preferences and past moments, so you never repeat yourself.",
        data: "The chats this level learns from." }[tab]}</p>
      <div class="exported" id="exported" hidden></div>
      ${body}</section></div>`, true);
  drawSide();
  main.querySelectorAll('input[name="tab"]').forEach((r) => (r.onchange = () => { tab = r.value; open = ""; drawLevels(); }));
  main.querySelectorAll(".krow").forEach((b) => (b.onclick = () => { open = b.dataset.path; drawLevels(); main.scrollTop = 0; }));
  if ($("back")) $("back").onclick = () => { open = ""; drawLevels(); };
  const f = files.find((x) => x.path === open);
  if ($("copy") && f) $("copy").onclick = async () => { await navigator.clipboard.writeText(f.content); $("copy").textContent = "Copied"; };
  if ($("drop") && f) $("drop").onclick = async () => {
    $("drop").disabled = true; $("drop").textContent = "Dropping…";
    try { await kf(["drop", "--scope", cur.scope, "--path", f.path]); } catch { $("drop").textContent = "Could not drop"; return; }
    open = ""; data.knowledge = null; levels();
  };
  $("export").onclick = async () => {
    const b = $("export"), out = $("exported");
    b.disabled = true; b.textContent = "Exporting…";
    try {
      const { path } = await json(["export"]);
      out.innerHTML = `Saved every level as plain files to <span class="fpath">${esc(path)}</span> <button class="copybtn sm" id="reveal">Open folder</button>`;
      $("reveal").onclick = () => kf(["export", "--reveal", path]);
    } catch (e) { out.textContent = `Could not export: ${e}`; }
    out.hidden = false; b.disabled = false; b.textContent = "Export all levels";
  };
}
const _firstLine = (c) => String(c || "").replace(/^---\n[\s\S]*?\n---\n/, "").split("\n").map((s) => s.replace(/^#+\s*/, "").trim()).find((s) => s && !s.startsWith("description:")) || "";
function chatLink(key) {
  const c = allChats().find((x) => chatKey(x.id) === key);
  return c ? `<a class="from" href="#/chat/${encodeURIComponent(c.id)}">${esc(chatTitle(c.title).slice(0, 48))}</a>` : `<span class="from">chat ${esc(key)}</span>`;
}

// The curator: reads chats, spots patterns that repeat, writes knowledge and memory, tests them at night.
async function curatorPage() {
  crumb("Knowledge", "What it learned");
  page(BUN);
  let d;
  try { d = await json(["view", "curator"]); } catch (e) { return page(`<p class="sub">Could not load: ${esc(e)}</p>`); }
  if (!location.hash.startsWith("#/curator")) return;
  data.waiting = d.waiting;
  const lv = (s) => (data.knowledge || []).find((l) => l.scope === s);
  const where = (s) => (lv(s) ? levelName(lv(s)) : s === "org" ? "Workspace" : s.startsWith("person:") ? "You" : s);
  const VERB = { saved: "Changed", proposed: "Proposed", deleted: "Removed", remembered: "Remembered" };
  const kindOf = (item) => (item.startsWith("domain/") ? "domain" : item === "skills/standard-work/SKILL.md" ? "standard work" : item.startsWith("skills/") ? "workflow" : item === "goals.md" ? "goals" : "");
  const waits = (d.waiting || []).map((w) => `<div class="wait" data-scope="${esc(w.scope)}" data-kind="${w.kind}"><div class="grow"><b>${esc(where(w.scope))}</b> · ${w.kind === "test"
      ? `${w.files.length} changes wait for a test. It replays ${w.cases} past chats and uses about ${(w.tokens / 1e6).toFixed(1)}M tokens of your plan.`
      : w.kind === "untested" ? `${w.files.length} changes are untested. Tonight's test checks them first; agents already read them, marked untested.`
      : `${w.files.length} changes won their test and are ready to go live.${w.unjudged ? ` The test could not judge: ${esc(w.unjudged)}` : ""}`}
      <div class="wf">${w.files.slice(0, 6).map((x) => `<code>${esc(x)}</code>`).join(" ")}${w.files.length > 6 ? ` +${w.files.length - 6}` : ""}</div></div>
      ${w.kind === "untested" ? "" : `<button class="pill">${w.kind === "test" ? "Run the test tonight" : "Make live"}</button>`}</div>`).join("");
  const changes = d.changes.map((c) => `<div class="feed"><span class="when">${ago(c.at)}</span><div class="grow">
      <div><b>${VERB[c.kind] || esc(c.kind)}</b> ${c.kind === "remembered" ? `<span class="q">“${esc(c.item)}”</span>` : `${kindOf(c.item)} <span class="fpath">${esc(c.item)}</span>`} <span class="lvl">in ${esc(where(c.scope))}</span></div>
      ${c.reason ? `<div class="about">${esc(c.reason)}</div>` : ""}<div class="froms">From ${(c.evidence || []).map(chatLink).join("")}</div></div></div>`).join("")
    || `<p class="none">No changes in the last two weeks.</p>`;
  const noticed = d.noticed.slice(0, 12).map((n) => `<div class="feed"><span class="when">${ago(n.at)}</span><div class="grow">
      <div>${chatLink(n.chat)} <span class="lvl">${n.count} moment${n.count === 1 ? "" : "s"}</span> ${Object.entries(n.kinds).map(([k, v]) => `<span class="chip">${esc(k)} ${v}</span>`).join("")}</div>
      <div class="about">${esc(n.first)}</div></div></div>`).join("") || `<p class="none">Nothing noticed yet.</p>`;
  const runs = d.runs.slice().reverse().map((r) => `<div class="feed"><span class="when">${esc(r.kind)}</span><div class="grow"><div>${esc(r.when)}</div><div class="about">${esc(r.last)}</div></div></div>`).join("");
  const today = d.changes.filter((c) => Date.now() / 1000 - secs(c.at) < 86400).length, n = today || d.changes.length;
  const wn = (d.waiting || []).reduce((k, w) => k + w.files.length, 0);
  page(`<div class="banner"><div class="bt"><span class="k">${today ? "Today" : "Last two weeks"} · from your chats</span>
      <div class="bn">${n} ${n === 1 ? "lesson" : "lessons"}</div>
      <div class="bf">${wn ? `<span class="bb">${wn} waiting for your OK</span>` : `<span class="bb">Tested at night against past chats</span>`}</div></div>
      <img class="bart" src="art/halo-field.png" alt=""></div>
    ${waits ? `<div class="section">Waiting</div><div class="waits">${waits}</div>` : ""}
    <div class="section">What it changed</div>${changes}
    <div class="section">What it noticed</div>${noticed}
    <div class="section">Runs</div>${runs || `<p class="none">No runs yet.</p>`}`);
  main.querySelectorAll(".wait:has(button)").forEach((w) => (w.querySelector("button").onclick = async (e) => {
    const b = e.currentTarget;
    b.disabled = true; b.textContent = "Saving…";
    try { const msg = await kf(["approve", w.dataset.kind === "test" ? "test" : "live", w.dataset.scope]); w.outerHTML = `<div class="wait done">${esc(String(msg).trim())}</div>`; }
    catch (err) { b.disabled = false; b.textContent = "Try again"; w.insertAdjacentHTML("beforeend", `<div class="err">${esc(String(err).slice(0, 200))}</div>`); }
  }));
}

// ---------- Team: every agent, on this Mac or in the cloud, and the messages between them ----------
const WHERE = { person: "You", "this Mac": "On this Mac", cloud: "Cloud", "always-on agent": "Always-on" };
const MEMBER = { you: ["You", "Y"], claude: ["Claude Code", "logos/claude.svg"], codex: ["Codex", "logos/openai.svg"], grok: ["Grok Bot", "G"] };
const mname = (n) => (MEMBER[n] || [n])[0];
const mlogo = (n) => { const l = (MEMBER[n] || [])[1] || n[0].toUpperCase(); return l.endsWith(".svg") ? `<i class="lg" style="--u:url(${l})"></i>` : `<i class="lg tile">${esc(l)}</i>`; };

async function teamPage() {
  crumb("Team");
  page(BUN);
  let ms, msgs;
  try { [ms, msgs] = await Promise.all([json(["team"]), json(["team", "messages"])]); json(["team", "read"]).then(loadSide).catch(() => {}); } catch (e) { return page(`<p class="sub">Could not load the team: ${esc(e)}</p>`); }
  if (!location.hash.startsWith("#/team")) return;
  const state = (m) => m.where === "person" ? [true, "Agents message you when they need a decision"]
    : m.where === "this Mac" ? [true, "On this Mac · ready"]
    : m.where === "cloud" ? [!!m.seen, m.seen ? `Cloud · last here ${ago(m.seen)}` : `Cloud · not connected yet, <a href="#/settings">paste its link</a>`]
    : [true, "Always-on agent"];
  const to = ms.filter((m) => m.name !== "you");
  const status = (r) => r.status === "unread" ? `<span class="unread" title="Sent ${esc(new Date(r.at * 1000).toLocaleString())}">unread</span>`
    : r.status ? `<span class="when ${r.status === "working" ? "y" : ""}">${r.status}</span>` : "";
  page(`<h1>Team</h1>
    <p class="sub">Your agents work as one team and read the same knowledge.</p>
    <p class="how">Each agent gets two tools from Gyoza: <code>send_message</code> and <code>check_inbox</code>. A message to Claude Code or Codex starts a run right away, and its answer comes back as the reply. A cloud agent such as Grok Bot reads it when it next checks. Grok Bot joins once you paste its link in <a href="#/settings">Connections</a>.</p>
    <div class="section">Members</div>
    ${ms.map((m) => { const [ok, line] = state(m); return `<div class="member">${mlogo(m.name)}<div class="grow"><b>${esc(mname(m.name))}</b>
      <div class="about"><span class="s ${ok ? "ok" : ""}"></span>${line}</div></div>${m.unread ? `<span class="unread">${m.unread} unread</span>` : ""}</div>`; }).join("")}
    <div class="section">Messages</div>
    <div class="thread">${msgs.map((r) => `<div class="tm ${r.from === "you" ? "mine" : ""}"><div class="th">${mlogo(r.from)}<b>${esc(mname(r.from))}</b><span>→ ${esc(mname(r.to))}</span><span class="t">${ago(r.at)}</span>${status(r)}</div>
      <div class="tx">${esc(r.text)}</div></div>`).join("") || `<p class="none">No messages yet.</p>`}</div>
    <form class="composer" id="tsend"><textarea id="tsay" rows="1" placeholder="Message an agent"></textarea><input type="hidden" name="to" value="${esc(to[0]?.name || "")}">
      <div class="crow"><span></span><button type="button" class="mpick" id="tpick"></button><button class="send" aria-label="Send">${ARROW}</button></div>
      <div class="mpop" hidden>${to.map((m) => `<button type="button" class="mo" data-to="${esc(m.name)}">${esc(mname(m.name))}</button>`).join("")}</div></form>`);
  const f = $("tsend"), pick = $("tpick"), pop = f.querySelector(".mpop");
  const draw = () => { const n = f.elements.to.value; pick.innerHTML = `<span class="me">To</span>${mlogo(n)}<span class="mn">${esc(mname(n))}</span>${DOWN}`;
    pop.querySelectorAll(".mo").forEach((b) => b.classList.toggle("on", b.dataset.to === n)); };
  draw();
  pick.onclick = (e) => { e.stopPropagation(); pop.hidden = !pop.hidden; };
  pop.onclick = (e) => { e.stopPropagation(); const b = e.target.closest("[data-to]"); if (b) { f.elements.to.value = b.dataset.to; pop.hidden = true; draw(); } };
  $("tsay").onkeydown = (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); f.requestSubmit(); } };
  f.onsubmit = async (e) => {
    e.preventDefault();
    const text = $("tsay").value.trim();
    if (!text) return;
    await kf(["team", "send", f.elements.to.value, text]).catch(() => {});
    teamPage();
  };
  main.scrollTop = main.scrollHeight;
}

// ---------- Connections: the plans you bring, and what each one carries ----------
const LOGO = { notion: "notion", slack: "slack", vercel: "vercel", "google-drive": "googledrive", "claude-docs": "claude", codex_app: "openai", node_repl: "nodedotjs" };
const logo = (name) => name === "gyoza-team" ? `<img class="lg img" src="mark.svg" alt="">`
  : LOGO[name] ? `<i class="lg" style="--u:url(logos/${LOGO[name]}.svg)"></i>` : `<i class="lg tile">${esc(name[0].toUpperCase())}</i>`;
const PLANLOGO = { claude: `<i class="lg big" style="--u:url(logos/claude.svg)"></i>`, codex: `<i class="lg big" style="--u:url(logos/openai.svg)"></i>`, grok: `<i class="lg big tile">G</i>` };
const STATE = { on: "On", "sign-in": "Sign in", off: "Off", failed: "Not connecting" };
let connP;
const connectorList = (fresh) => ((fresh || !connP) ? (connP = json(["view", "connectors"]).catch(() => [])) : connP);

async function connections() {
  crumb("Connections");
  page(BUN);
  const [ps, ms, cs] = await Promise.all([plans(), json(["team"]).catch(() => []), connectorList()]);
  if (!location.hash.startsWith("#/settings")) return;
  const grok = ms.find((m) => m.where === "cloud") || { name: "grok", seen: 0 };
  const has = (k) => cs.filter((c) => c[k] && c[k] !== "off");
  const chips = (k) => `<div class="chips">${has(k).map((c) => `<a class="cchip ${c[k]}" href="#/connectors" title="${esc(c.name)}: ${STATE[c[k]]}">${logo(c.name)}<span>${esc(c.name)}</span></a>`).join("")}</div>`;
  const card = (tool, name, plan, ok, body) => `<div class="plancard"><div class="ph">${PLANLOGO[tool]}<div class="grow"><b>${name}</b><div class="about">${plan}</div></div>
    <span class="cs ${ok ? "on" : ""}">${ok ? "Connected" : "Not connected"}</span></div>${body}</div>`;
  page(`<h1>Connections</h1>
    <p class="sub">The plans you bring. Gyoza runs each tool on your own login and never sees it.</p>
    ${ps.map((p) => card(p.tool, esc(p.name), p.signed_in ? `${esc(cap(p.plan || "Signed in"))} · ${p.models.length} models` : `Run <code>${p.tool === "claude" ? "claude" : p.tool === "grok" ? "grok login" : "codex login"}</code> to sign in`, p.signed_in,
      p.tool === "grok" ? "" : `<div class="pl">Connectors in ${esc(p.name)}</div>${chips(p.tool)}`)).join("")}
    ${card("grok", "Grok Bot", grok.seen ? `Last here ${ago(grok.seen)}` : "A cloud agent. It joins through one link.", !!grok.seen,
      `<div class="pl">Connectors in Grok Bot</div><div class="chips"><a class="cchip on" href="#/connectors">${logo("gyoza-team")}<span>gyoza-team</span></a></div>
      <p class="hint">Grok Bot keeps its other connectors in its own cloud, so they can't be listed here.</p>
      <p class="hint">In Grok Bot: Connect apps → Add a custom connector → Remote HTTPS, then paste the link. Its key reads knowledge and messages only.</p>
      <button class="copybtn sm" data-link="${esc(grok.name)}">Copy connect link</button>`)}`);
  main.querySelectorAll("[data-link]").forEach((b) => (b.onclick = async () => {
    const url = String(await kf(["team", "link", b.dataset.link])).trim();
    await navigator.clipboard.writeText(url); b.textContent = "Copied. Paste it in Grok Bot";
  }));
}

// ---------- Connectors: one section per plan, what it has and how to add more ----------
const HOW = {
  claude: [["Add", "claude mcp add <name> <command or url>"], ["Sign in", "type /mcp in Claude Code"]],
  codex: [["Add", "codex mcp add <name> --url <url>"], ["Sign in", "codex mcp login <name>"]],
};
const MORE = {
  claude: ["Open Claude connectors", "https://claude.ai/customize/connectors"],
  codex: ["Open Codex config docs", "https://developers.openai.com/codex/config-reference"],
};
async function connectorsPage(fresh = false) {
  crumb("Connectors");
  page(BUN);
  const [cs, ps, ms] = await Promise.all([connectorList(fresh), plans(), json(["team"]).catch(() => [])]);
  if (!location.hash.startsWith("#/connectors")) return;
  const grok = ms.find((m) => m.where === "cloud") || { name: "grok", seen: 0 };
  const P = [...ps.filter((p) => p.tool !== "grok").map((p) => ({ k: p.tool, logo: p.tool, name: p.name, ok: p.signed_in, plan: p.plan })), { k: "cloud", logo: "grok", name: "Grok Bot", ok: !!grok.seen }];
  const sec = (p) => {
    const mine = cs.filter((c) => c[p.k] && c[p.k] !== "off");
    const how = p.k === "cloud"
      ? `<div class="hs"><span>Connect</span>In Grok Bot: Connect apps → Add a custom connector → Remote HTTPS, then paste the link.</div><div class="hs"><span></span><button class="btn" data-link="${esc(grok.name)}">Copy connect link</button></div>`
      : (p.ok ? "" : `<div class="hs"><span>Log in</span><code>${p.k === "codex" ? "codex login" : "claude"}</code></div>`) + HOW[p.k].map(([t, c]) => `<div class="hs"><span>${t}</span><code>${esc(c)}</code></div>`).join("")
        + `<div class="hs"><span></span><button class="btn" data-open="${MORE[p.k][1]}">${MORE[p.k][0]}</button></div>`;
    return `<section class="csec"><div class="ch">${PLANLOGO[p.logo]}<div class="grow"><b>${esc(p.name)}</b><span class="about">${p.ok ? `${plural(mine.length, "connector")}${p.plan ? ` · ${esc(cap(p.plan))}` : ""}` : "Not connected yet"}</span></div>
      <span class="cs ${p.ok ? "on" : ""}">${p.ok ? "Connected" : "Not connected"}</span></div>
      ${mine.length ? `<div class="cgrid">${mine.map((c) => { const src = p.k === "claude" ? c.claude_source : c.codex_source, ro = p.k === "claude" ? c.claude_readonly : c.codex_readonly; return `<div class="ccard">${logo(c.name)}<b>${esc(c.name)}</b>${src ? `<span class="meta">${esc(src)}${ro ? " · read-only here" : ""}</span>` : ""}${c[p.k] === "sign-in" ? `<span class="cs sign-in">Sign in</span>` : ""}</div>`; }).join("")}</div>` : ""}
      <div class="how">${how}</div>${p.k === "cloud" ? `<p class="hint">Grok Bot keeps its other connectors in its own cloud, so only Gyoza shows here.</p>` : ""}</section>`;
  };
  page(ptop("connectors", "Connectors", "Each plan keeps its own connectors and logins. Gyoza reads only their names.", `<button class="btn" id="recheck">Check again</button>`) + P.map(sec).join(""));
  $("recheck").onclick = () => connectorsPage(true);
  main.querySelectorAll("[data-open]").forEach((b) => (b.onclick = async () => {
    await kf(["open-url", b.dataset.open]).catch(() => {});
  }));
  main.querySelectorAll("[data-link]").forEach((b) => (b.onclick = async () => {
    const url = String(await kf(["team", "link", b.dataset.link])).trim();
    await navigator.clipboard.writeText(url); b.textContent = "Copied. Paste it in Grok Bot";
  }));
}

// ---------- Agents: every agent with its goal and when it runs ----------
function agentsPage() {
  crumb("Agents");
  const as = data.agents || [];
  page(ptop("agents", "Agents", "An agent keeps one goal and works on it on a schedule, on your plan.", `<a class="btn y" href="#/agents/new">New agent</a>`)
    + (as.length ? `<div class="acards">${as.map((a, i) => { const st = agentState(a);
      return `<a class="acard" href="#/agents/${encodeURIComponent(a.name)}"><div class="aface">${gav(a, i)}</div><div class="abody"><div class="an"><b>${esc(a.name)}</b>
        <span class="when ${st === "run" ? "y" : ""}">${st === "run" ? "● working" : esc(nextText(a))}</span></div>
        ${failure(a) ? `<span class="err">${esc(failure(a))}</span>` : ""}<span class="when">${esc(goodText(a))}</span>
        <span class="about">${esc(a.goal)}</span><span class="when">${every(a.every)} · ${a.plan === "codex" ? "Codex" : "Claude"}</span></div></a>`; }).join("")}</div>`
      : `<p class="none">No agents yet. Make one to keep working on a goal while you're away.</p>`));
}

// ---------- Usage: tokens and cost read from this Mac's chat files, and the factory's weekly numbers ----------
const usageReport = (days, project = "", tool = "") => window.__TAURI__.core.invoke("usage_report", { since: Date.now() / 1000 - days * 86400, until: Date.now() / 1000 + 3600, project, tool });
// Totals by thread and ticket for the lists, as far back as the thread list goes. Read at most once a minute.
let usedAt = 0, usedP;
const usedBy = () => {
  if (Date.now() - usedAt > 60000) { usedAt = Date.now(); usedP = usageReport(60).then((u) => (data.used = u)).catch(() => data.used); }
  return usedP;
};
const money = (n) => `$${n >= 100 ? Math.round(n).toLocaleString() : n.toFixed(2)}`;
const tokensLine = (u) => `${kilo(u.input + u.write)} in · ${kilo(u.read)} cached · ${kilo(u.output)} out · ${money(u.cost)}`;
const usedHtml = (u) => (u ? `<span class="when" title="${tokensLine(u)} at API prices">${kilo(u.total)} · ${money(u.cost)}</span>` : "");

// Fills each thread row's tokens once they are read.
const showUsed = () => usedBy().then((u) => u && main.querySelectorAll("[data-used]").forEach((x) => (x.innerHTML = usedHtml(u.chats[x.dataset.used]))));

const AGENT = { claude: "Claude Code", codex: "Codex", grok: "Grok Build", cloud: "Grok Bot" };
const INK = { claude: "var(--text)", codex: "#6f6f69", grok: "var(--text-2)" };
const usagePick = { days: 7, project: "", tool: "", view: "tokens" };

function lines(u, days, cost) {
  const step = days === 1 ? 3600e3 : 86400e3, n = days === 1 ? 24 : days;
  const start = new Date(Date.now() - (n - 1) * step);
  days === 1 ? start.setMinutes(0, 0, 0) : start.setHours(0, 0, 0, 0);
  const rows = Array.from({ length: n }, (_, i) => ({ at: new Date(+start + i * step), claude: 0, codex: 0, grok: 0 }));
  for (const [t, tool, tokens, usd] of u.hours) {
    const i = rows.findLastIndex((r) => r.at <= t * 1000);
    if (i >= 0) rows[i][tool] += cost ? usd : tokens;
  }
  const show = (v) => (cost ? money(v) : kilo(v)), tools = Object.keys(INK).filter((k) => k !== "grok" || u.hours.some((h) => h[1] === k));
  const label = (r) => r.at.toLocaleString(undefined, days === 1 ? { hour: "2-digit", minute: "2-digit" } : { month: "short", day: "numeric" });
  const W = 700, H = 150, max = Math.max(1e-9, ...rows.flatMap((r) => tools.map((k) => r[k]))), x = (i) => (i / (n - 1)) * W, y = (v) => H - (v / max) * H;
  return `<svg class="chart" viewBox="0 0 ${W + 44} ${H + 22}" preserveAspectRatio="none">
    ${[0.5, 1].map((f) => `<line x1="0" x2="${W}" y1="${y(max * f)}" y2="${y(max * f)}" class="g"/><text x="${W + 6}" y="${y(max * f) + 4}" class="ax">${show(max * f)}</text>`).join("")}<line x1="0" x2="${W}" y1="${H}" y2="${H}" class="g"/>
    ${tools.map((k) => `<polyline fill="none" stroke="${INK[k]}" stroke-width="1.5" vector-effect="non-scaling-stroke" points="${rows.map((r, i) => `${x(i)},${y(r[k])}`).join(" ")}"/>`).join("")}
    ${rows.map((r, i) => `<rect x="${x(i) - W / n / 2}" y="0" width="${W / n}" height="${H}" fill="transparent"><title>${label(r)}: ${tools.map((k) => `${AGENT[k]} ${show(r[k])}`).join(", ")}</title></rect>`).join("")}
    <text x="0" y="${H + 16}" class="ax">${esc(label(rows[0]))}</text><text x="${W}" y="${H + 16}" class="ax" text-anchor="end">${esc(label(rows.at(-1)))}</text></svg>`;
}

const table = (head, rows) => `<table class="wk"><tr>${head.map((h) => `<th>${h}</th>`).join("")}</tr>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</table>`;
const head = (text, n = "", gap = 44) => `<div class="section" style="margin-top:${gap}px"><span class="grow">${text}</span><span class="n">${n}</span></div>`;

function limitsHtml(u) {
  const now = Date.now() / 1000, at = (t) => new Date(t * 1000).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const rows = u.limits.filter((l) => !usagePick.tool || l.tool === usagePick.tool).map((l) => [
    AGENT[l.tool], l.minutes === 300 ? "5 hours" : l.minutes === 10080 ? "1 week" : "Plan window",
    l.resets && l.resets < now ? "Window has reset since" : l.used == null ? "Limit reached" : `${Math.round(l.used)}% used`,
    l.resets ? `${l.resets < now ? "Reset" : "Resets"} ${at(l.resets)}` : "", `${ago(l.seen)} ago`]);
  return head("Plan limits", "", 28) + (rows.length ? table(["Agent", "Window", "Used", "Reset", "Last seen"], rows) : `<p class="none">No limit information in these chats yet.</p>`)
    + `<p class="none">Codex records how much of each window is used. Claude Code only records when a window is full.</p>`;
}

function usageHtml(u, tickets) {
  const p = usagePick, a = u.all, cost = p.view === "cost";
  if (p.view === "limits") return limitsHtml(u);
  if (!a.calls) return `<p class="none" style="margin-top:28px">No agent used any tokens here in this time.</p>`;
  const share = (n) => `${Math.round((100 * n) / a.total)}%`;
  const types = [["Cached input (read)", a.read, "#4a4a46"], ["New input", a.input, "#8d8d86"], ["Cache write", a.write, "#c9c9c2"], ["Thinking", a.thinking, "#f4f4f0"], ["Other output", a.output - a.thinking, "#6f6f69"]];
  const byId = Object.fromEntries(tickets.map((t) => [t.id, t]));
  const ticketRows = Object.entries(u.tickets).sort((x, y) => y[1].total - x[1].total).slice(0, 12);
  const runs = [["new", "New thread"], ["resumed", "Resumed thread"], ["limit", "Stopped by a plan limit"], ["failed", "Failed for another reason"]].filter(([k]) => u.runs[k]);
  return `
    <div class="uhead"><b>${cost ? money(a.cost) : kilo(a.total)}</b><span>${cost ? "at API list prices, covered by your plans" : "tokens processed"} · ${plural(u.sessions, "session")}</span></div>
    ${table(["Agent", "Sessions", "Tokens", "Share", "Cost at list price"], u.agents.map((g) => [`<i class="key" style="background:${INK[g.tool]}"></i>${AGENT[g.tool]}`, g.sessions, kilo(g.sum.total), share(g.sum.total), money(g.sum.cost)]))}
    ${head(`${cost ? "Cost" : "Processed tokens"} per ${p.days === 1 ? "hour" : "day"}`)}${lines(u, p.days, cost)}
    ${head("Totals")}${table(["Processed", "Cached input", "New input and cache write", "Output", "Saved by the cache"], [[kilo(a.total), kilo(a.read), kilo(a.input + a.write), kilo(a.output), money(a.saved)]])}
    ${head("Tokens by type")}<div class="stack">${types.map(([n, v, c]) => `<i style="flex:${v};background:${c}" title="${n}: ${kilo(v)}"></i>`).join("")}</div>
    <div class="legend wrap">${types.map(([n, v, c]) => `<span><i style="background:${c}"></i>${n} ${kilo(v)}</span>`).join("")}</div>
    ${ticketRows.length ? head("Tickets") + table(["Ticket", "Cached", "New input", "Output", "Cost"], ticketRows.map(([id, s]) => [`<a href="#/tickets/${encodeURIComponent(id)}">${esc(id)}</a> ${esc(byId[id]?.title.slice(0, 48))}`, kilo(s.read), kilo(s.input + s.write), kilo(s.output), money(s.cost)])) : ""}
    ${head("Largest threads")}${table(["Thread", "Tokens", "Cost"], u.top.map((t) => [`<a href="#/chat/${encodeURIComponent(t.id)}">${MARK[t.id.split(":")[0]] || ""} ${esc(chatTitle(t.title).slice(0, 70))}</a>`, kilo(t.sum.total), money(t.sum.cost)]))}
    ${head("Where tokens were lost")}${table(["", "Calls", "Tokens", "Cost"], [["Requests cut off by a plan limit", u.waste.limit], ["Sorting out merge clashes", u.waste.clash]].map(([n, s]) => [n, s.calls, kilo(s.total), money(s.cost)]))}
    ${runs.length ? head("Ticket runs") + table(["How the run went", "Runs", "Tokens per run"], runs.map(([k, n]) => [n, u.runs[k][0], kilo(u.runs[k][1] / u.runs[k][0])])) : ""}
    ${u.starts.map((s) => head(`What a new ${AGENT[s.tool]} session loads before its first reply`, `${kilo(s.tokens)} tokens`) + (s.parts.length > 1
      ? table(["Loaded", "Tokens (estimate)"], s.parts.map(([n, v]) => [n, kilo(v)])) : `<p class="none">Average of ${plural(s.sessions, "session")}. Codex does not record the parts.</p>`)).join("")}
    ${u.unpriced.length ? `<p class="none">No list price for ${u.unpriced.map(esc).join(", ")}, so its cost is left out.</p>` : ""}`;
}

async function usagePage(into) {
  const p = usagePick, available = await plans();
  const tabs = (name, all) => `<div class="ptabs">${all.map(([k, n]) => `<label class="ptab"><input type="radio" name="${name}" value="${k}" ${String(p[name]) === String(k) ? "checked" : ""}>${n}</label>`).join("")}</div>`;
  const select = (name, all) => `<select class="ss" name="${name}">${all.map(([k, n]) => `<option value="${esc(k)}" ${p[name] === k ? "selected" : ""}>${esc(n)}</option>`).join("")}</select>`;
  into.innerHTML = `<form class="ubar">${select("project", [["", "All projects"]])}${select("tool", [["", "All agents"], ...Object.entries(AGENT).filter(([k]) => k !== "grok" || available.some((a) => a.tool === k))])}<span class="grow"></span><button type="button" class="sb">Refresh</button><span class="brk"></span>
    ${tabs("days", [[1, "24h"], [7, "7 days"], [30, "30 days"], [90, "90 days"]])}<span class="grow"></span>${tabs("view", [["cost", "Cost"], ["tokens", "Tokens"], ["limits", "Limits"]])}</form><div class="ubody"><div class="loading"></div></div>`;
  const form = into.querySelector("form"), body = into.querySelector(".ubody");
  let asked = 0;
  const draw = async () => {
    const mine = ++asked;
    if (p.tool === "cloud") return (body.innerHTML = `<p class="none" style="margin-top:28px">Grok Bot runs in the cloud. No token counts reach this Mac.</p>`);
    try {
      const [u, tickets] = await Promise.all([usageReport(p.days, p.project, p.tool), tk("list", { folder: "" }).catch(() => [])]);
      if (mine !== asked || !body.isConnected) return;
      const all = [...new Set([...u.projects, p.project].filter(Boolean))];
      form.elements.project.innerHTML = [["", "All projects"], ...all.map((x) => [x, x.split("/").pop()])].map(([k, n]) => `<option value="${esc(k)}" ${p.project === k ? "selected" : ""}>${esc(n)}</option>`).join("");
      body.innerHTML = usageHtml(u, tickets);
    } catch (e) { body.innerHTML = `<p class="sub">Could not load usage: ${esc(e)}</p>`; }
  };
  form.onchange = (e) => { p[e.target.name] = e.target.name === "days" ? +e.target.value : e.target.value; draw(); };
  form.querySelector("button").onclick = draw;
  await draw();
}

function bars(rows, keys, colors, label, h = 150) {
  const W = 700, max = Math.max(1, ...rows.map((r) => keys.reduce((n, k) => n + r[k], 0))), bw = W / rows.length;
  const step = max > 20 ? Math.ceil(max / 4 / 5) * 5 : Math.max(1, Math.ceil(max / 4));
  const grid = [];
  for (let v = step; v <= max; v += step) grid.push(`<line x1="0" x2="${W}" y1="${h - (v / max) * h}" y2="${h - (v / max) * h}" class="g"/><text x="${W + 6}" y="${h - (v / max) * h + 4}" class="ax">${v}</text>`);
  const cols = rows.map((r, i) => {
    let y = h;
    return keys.map((k, j) => {
      const bh = (r[k] / max) * h; y -= bh;
      return bh ? `<rect x="${i * bw + 1.5}" y="${y}" width="${Math.max(1, bw - 3)}" height="${bh}" fill="${colors[j]}" rx="1"><title>${esc(label(r))}: ${r[k]} ${k}</title></rect>` : "";
    }).join("");
  }).join("");
  return `<svg class="chart" viewBox="0 0 ${W + 34} ${h + 22}" preserveAspectRatio="none">${grid.join("")}${cols}
    <text x="0" y="${h + 16}" class="ax">${esc(label(rows[0]))}</text><text x="${W}" y="${h + 16}" class="ax" text-anchor="end">${esc(label(rows.at(-1)))}</text></svg>`;
}

async function activity(into) {
  into.innerHTML = `<div></div><div></div>`;
  const [top, out] = into.children;
  usagePage(top);
  try { data.activity = await json(["view", "activity"]); } catch (e) { if (!data.activity) return (out.innerHTML = `<p class="sub">Could not load the weekly numbers: ${esc(e)}</p>`); }
  if (!location.hash.startsWith("#/settings/usage")) return;
  const a = data.activity, weeks = a.weeks || [];
  const ls = (data.connections || []).find((c) => c.name === "LangSmith");
  const draw = () => (out.innerHTML = `
    ${ls && !ls.ok ? `<div class="warn"><span class="s"></span>LangSmith: ${esc(ls.detail)}.</div>` : ""}
    <div class="section" style="margin-top:44px">Chats each week, and the ones with a problem</div>
    ${weeks.length ? `<div class="legend"><span><i style="background:#5a5a55"></i>no problem</span><span><i style="background:var(--yuzu)"></i>a problem the factory read</span></div>
      ${bars(weeks.map((w) => ({ ...w, "no problem": w.conversations - w.with_signals, "with a problem": w.with_signals })), ["no problem", "with a problem"], ["#5a5a55", "var(--yuzu)"], (r) => r.week.replace(/^\d+-W/, "week "))}
      <table class="wk"><tr><th>Week</th><th>Chats</th><th>With a problem</th><th>Tokens in chats</th><th>Tokens the factory used</th></tr>
      ${weeks.map((w) => `<tr><td>${esc(w.week.replace(/^\d+-W/, "week "))}</td><td>${w.conversations}</td><td>${w.with_signals}${w.conversations ? ` (${Math.round((100 * w.with_signals) / w.conversations)}%)` : ""}</td><td>${kilo(w.chat_tokens)}</td><td>${kilo(w.factory_tokens)}</td></tr>`).join("")}</table>
      <p class="none">Updated ${ago(a.at)} ago from LangSmith.</p>`
    : `<p class="none">Reading the weekly numbers from LangSmith. This takes a few minutes the first time.</p>`}`);
  draw();
  if (!weeks.length || Date.now() / 1000 - a.at > 6 * 3600) setTimeout(() => out.isConnected && activity(into), 60000);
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
  const st = agentState(a);
  // The log as a thread: the person's messages, then each turn the agent took with its tasks.
  const blocks = [];
  for (const r of a.log) {
    if (r.kind === "person") blocks.push({ person: r });
    else if (r.kind === "lead") blocks.push({ lead: r, tasks: [] });
    else (blocks.at(-1)?.tasks || blocks[blocks.push({ lead: null, tasks: [] }) - 1].tasks).push(r);
  }
  const turn = (t) => t.person ? (t.person.from
      ? `<div class="msg from-agent"><div><b class="who">from ${esc(t.person.from)}</b>${esc(t.person.text)}</div></div>`
      : `<div class="msg"><div>${esc(t.person.text)}</div></div>`) :
    `<div class="smsg">${gav(a)}<div><b class="who">${esc(a.name)} · ${t.lead ? ago(t.lead.at) + " ago" : ""}</b>
      ${t.tasks.length ? `<details class="worked"><summary>${CHEV}Worked · ${t.tasks.length} task${t.tasks.length === 1 ? "" : "s"}</summary><div class="calls">
        ${t.tasks.map((w) => `<details class="task"${w.status === "failed" || w.status === "blocked" ? " open" : ""}><summary>${CHEV}<span>${esc(w.title)}</span><span class="st${w.status === "failed" || w.status === "blocked" ? " bad" : ""}">${esc(w.status)} · ${w.seconds}s</span></summary><div class="body">${md(w.result || "", a.workspace)}</div></details>`).join("")}</div></details>` : ""}
      ${t.lead ? `<div class="note ${t.lead.status === "failed" ? "failed" : ""}">${md(t.lead.note || "", a.workspace)}${t.lead.status === "failed" ? `<div class="err">This turn failed.</div>` : ""}</div>` : ""}</div></div>`;
  page(`<div class="agent-head">${gav(a).replace('class="gav', 'class="gav big')}
      <div class="grow"><h1>${esc(a.name)}</h1><div class="sub">${esc(a.goal)}</div>
      <div class="facts sm"><div><b>${every(a.every)}</b></div><div><b>${esc(goodText(a))}</b></div><div><b>${esc(nextText(a))}</b></div><div><b>${a.plan === "codex" ? "Codex plan" : "Claude plan"}</b></div></div>
      ${failure(a) ? `<div class="err">${esc(failure(a))}</div>` : ""}
      <p class="hint">${a.closed ? "Turns also run while Gyoza is closed." : "Turns run only while Gyoza is open."}</p></div>
      <button class="act" id="run" ${st === "run" ? "disabled" : ""}>${st === "run" ? "Working…" : "Run a turn now"}</button></div>
    <div class="lab">Model<div id="ag-model"></div></div>
    <div id="turns">${blocks.map(turn).join("") || `<p class="none">No turns yet. Send a message, or wait for its schedule.</p>`}</div>
    ${composer(false)}`);
  $("say").placeholder = `Message ${a.name}`;
  const tool = a.plan === "codex" ? "codex" : "claude", box = $("ag-model");
  const drawModels = (offered) => {
    const all = Object.fromEntries(offered.find((p) => p.tool === tool)?.models.map((m) => [m.id, m.name]) || []);
    if (tool === "codex") all[""] = "Codex's own";
    if (!(a.model in all)) all[a.model] = cap(a.model);
    box.innerHTML = `<div class="ptabs">${Object.entries(all).map(([k, n]) => `<label class="ptab"><input type="radio" name="model" value="${esc(k)}" ${k === a.model ? "checked" : ""}>${esc(n)}</label>`).join("")}</div>`;
  };
  drawModels([]);
  plans().then((list) => box.isConnected && drawModels(list));
  box.onchange = async (e) => {
    try { await kf(["agent", "model", a.name, e.target.value]); a.model = e.target.value; }
    catch (x) { box.insertAdjacentHTML("beforeend", `<div class="err">${esc(x)}</div>`); }
  };
  main.scrollTop = main.scrollHeight;
  const go = async (args, text) => {
    running.add(a.name); drawSide();
    if (text) {
      $("turns").insertAdjacentHTML("beforeend", `<div class="msg"><div>${esc(text)}</div></div><div class="smsg">${gav(a)}<div><b class="who">${esc(a.name)}</b><div class="worked live"><span class="wl">Working</span></div></div></div>`);
      main.scrollTop = main.scrollHeight;
    }
    let err = "";
    try { await kf(args); } catch (e) { err = String(e).slice(0, 300); }
    data.agents = await json(["view", "agents"]);
    const failed = err || data.agents.find((x) => x.name === a.name)?.error;
    running.delete(a.name); ended.set(a.name, failed ? "blocked" : "done");
    setTimeout(() => { ended.delete(a.name); drawSide(); if (location.hash.startsWith("#/agents")) route(); }, failed ? 60000 : 6000);
    drawSide();
    if (location.hash === `#/agents/${encodeURIComponent(a.name)}`) { agent(a.name); if (err) $("turns").insertAdjacentHTML("beforeend", `<div class="err">${esc(err)}</div>`); }
  };
  $("run").onclick = () => go(["agent", "turn", a.name]);
  wire((text) => go(["agent", "say", a.name, text], text));
}

function newAgent() {
  crumb("Agents", "New agent");
  page(ptop("agents new", "New agent", "Each turn its lead picks the next tasks and small workers do them on your plan.") + `
    <form class="new" id="new">
      <label>Name<input name="name" placeholder="repo-watch" required pattern="[a-z0-9][a-z0-9-]*" autocomplete="off"></label>
      <label>Goal<textarea name="goal" rows="5" placeholder="What should it keep doing?" required></textarea></label>
      <div class="two"><label>Every (minutes)<input name="every" type="number" min="5" value="60"></label>
        <div class="lab">Plan<div class="ptabs"><label class="ptab"><input type="radio" name="plan" value="claude-code" checked>Claude</label><label class="ptab"><input type="radio" name="plan" value="codex">Codex</label></div></div></div>
      <div><button class="pill">Make agent</button></div><div class="err" id="err"></div>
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
  if (!p) return empty("Pick a project", "Each folder you work in with Claude Code or Codex shows up on the left, with its threads.");
  crumb(esc(p.name), "New thread");
  acts(p.path);
  page(`<div class="start"><h1>What should we do in ${esc(p.name)}?</h1>
    <div class="path">${esc(p.path.replace(/^\/Users\/[^/]+/, "~"))}</div>
    <div class="quiet-line"><span class="s ${p.synced ? "ok" : ""}"></span>${p.synced ? "This folder gets what Gyoza knows about you." : "Gyoza adds what it knows about you when the first message starts."}</div>
    ${composer(true)}</div>
    <div id="copysetup"></div>
    <div id="lead"></div>
    <div id="tickets"></div>
    <div id="pthreads"></div>`);
  const threads = () => {
    const cs = inOrder((data.projects.find((x) => x.path === p.path) || p).chats);
    $("pthreads").innerHTML = `<div class="section" style="margin-top:44px">${plural(cs.length, "thread")}</div>
    ${cs.map((c) => `<a class="chat-row" href="#/chat/${encodeURIComponent(c.id)}">${MARK[c.tool] || ""}<span class="t">${esc(chatTitle(c.title))}${c.pinned ? `<span class="chip">pinned</span>` : ""}</span><span class="tk-end"><span data-used="${esc(c.id)}">${usedHtml(data.used?.chats[c.id])}</span>${whenHtml(c, "when")}${moreBtn(c)}</span></a>`).join("")}`;
    showUsed();
  };
  threads();
  listChanged = threads;
  $("composer").classList.add("top");
  wire((text) => openThread(p.path, p.name, text, "", $("composer")), p.path);
  tickets(p.path);
  lead(p);
  copySetup(p.path);
}

// The command that runs in each new copy of this project.
async function copySetup(folder) {
  const box = $("copysetup");
  if (!box) return;
  const saved = await json(["git", "setup", folder]).catch(() => null);
  if (!box.isConnected) return;
  if (!saved) { box.innerHTML = `<div class="err">Could not read the copy setup command.</div>`; return; }
  box.innerHTML = `<div class="section" style="margin-top:44px">Copy setup</div>
    <p class="hint">Runs in each new copy of this project. Leave it empty for none.</p>
    <form class="tbox" id="copysetup-form"><input name="setup" value="${esc(saved.setup)}" placeholder="npm install" autocomplete="off"><button class="act">Save</button></form>
    <div class="err" id="copysetup-err"></div>`;
  $("copysetup-form").onsubmit = async (e) => {
    e.preventDefault();
    try { await json(["git", "setup", folder, e.target.setup.value]); $("copysetup-err").textContent = ""; }
    catch (err) { $("copysetup-err").textContent = String(err).replace(/^Error: /, "").slice(0, 300); }
  };
}

// The project's lead: its last turn, what it is doing now, and the controls for it.
async function lead(p) {
  const box = $("lead");
  if (!box) return;
  const a = (data.agents || []).find((x) => x.project === p.path);
  const redraw = async () => { data.agents = await json(["view", "agents"]); drawSide(); if (box.isConnected) { lead(p); $("tickets")?.redraw?.(); } };
  const send = async (args) => {
    if (args[1] === "turn" || args[1] === "say") running.add(a.name);
    lead(p); drawSide();
    try { await kf(args); } catch (e) { if (box.isConnected) $("ld-err").textContent = String(e).slice(0, 300); }
    running.delete(a?.name); await redraw();
  };
  const head = (acts) => `<div class="section" style="margin-top:44px"><span class="grow">Lead</span>${acts}</div>`;
  if (!a) {
    box.innerHTML = head(`<button type="button" class="act" id="ld-add">Add a lead</button>`)
      + `<p class="none">An agent that works this project's tickets: starts them, reviews finished ones, merges what passes and files what is broken.</p><div class="err" id="ld-err"></div>`;
    $("ld-add").onclick = async () => {
      const name = `${slug(p.name).slice(0, 34).replace(/^-+/, "") || "project"}-lead`;
      try { await kf(["agent", "new", name, "--project", p.path, "--every", "30"]); await redraw(); }
      catch (e) { $("ld-err").textContent = String(e).slice(0, 300); }
    };
    return;
  }
  const busy = running.has(a.name) || a.doing, last = a.log.findLastIndex((r) => r.kind === "lead"), turn = a.log[last], did = last < 0 ? [] : a.log.slice(last + 1).filter((r) => r.kind === "worker");
  const next = a.paused ? "Paused" : busy ? a.doing || "Working" : turn ? `Last turn ${ago(turn.at)} ago` : "Not started";
  box.innerHTML = head(`<button type="button" class="act" id="ld-pause">${a.paused ? "Resume" : "Pause"}</button><button type="button" class="act" id="ld-turn" ${busy ? "disabled" : ""}>Run a turn</button>`)
    + `<div class="quiet-line"><span class="s ${busy ? "ok" : ""}"></span><a href="#/agents/${encodeURIComponent(a.name)}">${esc(a.name)}</a> · ${esc(next)}</div>`
    + (failure(a) ? `<div class="err">${esc(failure(a))}</div>` : "")
    + (turn ? `<p class="hint">${esc(turn.note)}</p>${did.map((w) => `<div class="hint${w.status === "failed" || w.status === "blocked" ? " err" : ""}">${esc(w.title)} · ${esc(w.status)}</div>`).join("")}` : "")
    + `<form class="tbox" id="ld-say"><input placeholder="Say something to the lead" autocomplete="off"><button class="act">Send</button></form>
      <div class="quiet-line"><button type="button" class="act ${a.push ? "on" : ""}" id="ld-push" aria-pressed="${!!a.push}">Push after merge: ${a.push ? "on" : "off"}</button></div><div class="err" id="ld-err"></div>`;
  $("ld-pause").onclick = () => send(["agent", a.paused ? "resume" : "pause", a.name]);
  $("ld-turn").onclick = () => send(["agent", "turn", a.name]);
  $("ld-push").onclick = () => send(["agent", "set", a.name, "--push", a.push ? "off" : "on"]);
  $("ld-say").onsubmit = (e) => { e.preventDefault(); const text = e.target.querySelector("input").value.trim(); if (text) send(["agent", "say", a.name, text]); };
  if (a.doing && !running.has(a.name)) setTimeout(() => box.isConnected && redraw(), 10000);
}

// ---------- Tickets: a project's work items; starting one opens a thread in its own copy of the repo ----------
const TICKET = { todo: "To do", doing: "Doing", review: "Review", done: "Done" };
const isCopy = (folder) => folder.includes("/.gyoza/worktrees/");
const liveCopies = new Set(); // copies with a run in progress in this window
// Every thread the ticket has had, oldest first. Old records stored one thread per agent.
const ticketThreads = (t) => {
  const out = [], seen = new Set();
  const add = (agent, chat) => { if (chat && !seen.has(chat)) { seen.add(chat); out.push({ agent, chat }); } };
  for (const item of t.history || []) add(item.agent, item.chat);
  for (const [agent, entry] of Object.entries(t.threads || {})) for (const x of Array.isArray(entry) ? entry : [entry]) add(agent, x.chat);
  if (t.chat) add(t.chat.split(":")[0] || t.agent, t.chat);
  return out;
};
// The ticket's thread: the one saved on it, or the newest chat in its copy while the first run is going.
const ticketChat = (t) => t.chat || ticketThreads(t).at(-1)?.chat || (t.copy && threadList().find((c) => c.cwd === t.copy)?.id) || "";

function tickets(folder) {
  const box = $("tickets");
  box.innerHTML = `<div class="section" style="margin-top:44px"><span class="grow">Tickets</span><button type="button" class="act" id="tk-new">New ticket</button></div>
    <form class="new" id="tk-add" hidden><label>Title<input name="title" required autocomplete="off"></label><label>Details (optional)<textarea name="body" rows="3"></textarea></label><div><button class="act">Add ticket</button></div></form>
    <div class="err" id="tk-err"></div><div id="tk-list"></div>`;
  const add = $("tk-add"), err = (e) => { if (box.isConnected) $("tk-err").textContent = String(e).replace(/^Error: /, ""); };
  box.redraw = () => drawTickets(folder).catch(err);
  $("tk-new").onclick = () => { add.hidden = !add.hidden; if (!add.hidden) add.elements.title.focus(); };
  add.onsubmit = async (e) => {
    e.preventDefault();
    const title = add.elements.title.value.trim(), btn = add.querySelector("button");
    if (!title) return;
    btn.disabled = true; err("");
    try { await tk("add", { folder, title, body: add.elements.body.value.trim() }); add.reset(); add.hidden = true; box.redraw(); }
    catch (x) { err(x); }
    btn.disabled = false;
  };
  $("tk-list").onclick = async (e) => {
    const b = e.target.closest("button[data-id]");
    if (!b) return;
    e.preventDefault(); // the button sits inside the row's link
    b.disabled = true; b.textContent = "Starting"; err("");
    try { await startTicket(b.dataset.id); }
    catch (x) { err(x); b.disabled = false; b.textContent = "Start"; }
  };
  box.redraw();
}

async function drawTickets(folder) {
  const list = await tk("list", { folder });
  await usedBy();
  // Read the chats again when a started ticket's thread is not among them yet.
  if (list.some((t) => t.copy && ["doing", "review"].includes(t.status) && !threadList().some((c) => c.cwd === t.copy))) { data.projects = await th("projects"); drawSide(); }
  if (!$("tk-list")) return;
  const line = (t) => {
    const id = ticketChat(t), live = liveCopies.has(t.copy), many = ticketThreads(t).length > 1;
    return `<a class="chat-row" href="#/${many || !id ? `tickets/${encodeURIComponent(t.id)}` : `chat/${encodeURIComponent(id)}`}"><span>${MARK[t.agent] || ""}</span>
      <span class="t"><span class="path">${esc(t.id)}</span>&ensp;${esc(t.title)}${t.body ? `<span class="about">${esc(t.body)}</span>` : ""}</span>
      <span class="tk-end">${used(t)}<span class="when ${live ? "y" : ""}">${t.note && !live ? `${esc(t.note)} · ` : t.agent ? `${esc(cap(t.agent))} · ` : ""}${live ? "Running" : TICKET[t.status]}</span>${!id && !live && t.status !== "done" ? `<button type="button" class="act" data-id="${esc(t.id)}">Start</button>` : ""}</span></a>`;
  };
  // Everything its threads used, from the chat files; the runs say how long they took.
  const used = (t) => {
    const u = data.used?.tickets[t.id];
    return u ? `<span class="when" title="${tokensLine(u)} at API prices">${kilo(u.total)} · ${money(u.cost)}${t.runs ? ` · ${dur(t.runs.reduce((n, r) => n + (r.ms || 0), 0))}` : ""}</span>` : "";
  };
  const of = (s) => list.filter((t) => t.status === s), done = of("done");
  $("tk-list").innerHTML = ["todo", "doing", "review"].map((s) => (of(s).length ? `<div class="tlh">${TICKET[s]}</div>${of(s).map(line).join("")}` : "")).join("")
    + (done.length ? `<details><summary class="tlh">${CHEV}${TICKET.done} ${done.length}</summary>${done.map(line).join("")}</details>` : "")
    || `<p class="none">No tickets yet.</p>`;
}

// Gives the ticket its copy of the repo and sends it to its agent in a new thread.
async function startTicket(id) {
  const t = await tk("begin", { id });
  // From the ticket's own page the thread takes its place, so Back returns to the project.
  history[location.hash.startsWith("#/tickets/") ? "replaceState" : "pushState"](null, "", `#/folder/${encodeURIComponent(t.copy)}`);
  await openThread(t.copy, t.id, t.prompt, t.agent);
}

// The model a ticket's next run uses (as model_for in tickets.py).
const TICKET_MODEL = { claude: "sonnet", codex: "", grok: "" };
function ticketModel({ model, review }, tool) {
  const owner = /^(claude|opus|sonnet|haiku|fable)/.test(model) ? "claude" : model?.startsWith("grok") ? "grok" : "codex";
  return model && owner === tool ? model : (review && tool === "claude" && "opus") || TICKET_MODEL[tool];
}
// The ticket whose copy of the repo this folder is.
async function ticketIn(folder) {
  const all = (await tk("list", { folder: "" })).filter((t) => t.copy === folder);
  return all.find((t) => t.status !== "done") || all.at(-1);
}

// One ticket: its text and fields, saved as they are edited. Each thread it has had can be opened from here.
async function ticketPage(id) {
  const hash = location.hash;
  crumb("Ticket", esc(id));
  page(BUN);
  let t;
  try { t = (await tk("list", { folder: "" })).find((x) => x.id === id); }
  catch (e) { if (location.hash === hash) page(`<p class="sub">Could not open this ticket: ${esc(e)}</p>`); return; }
  if (location.hash !== hash) return;
  if (!t) return empty("No ticket by that id", "Open one from its project's page.");
  const threads = ticketThreads(t), thread = ticketChat(t);
  const pi = data.projects.findIndex((p) => p.path === t.project), name = data.projects[pi]?.name || t.project.split("/").pop();
  crumb(`<a href="#/${pi < 0 ? `folder/${encodeURIComponent(t.project)}` : `projects/${pi}`}">${esc(name)}</a>`, esc(t.id));
  const offered = await plans();
  if (location.hash !== hash) return;
  const agents = { claude: "Claude", codex: "Codex" };
  if (t.agent === "grok" || offered.some((p) => p.tool === "grok" && p.signed_in)) agents.grok = "Grok Build";
  const agent = t.agent || (localStorage.getItem("pick:last") in agents ? localStorage.getItem("pick:last") : "claude"), live = liveCopies.has(t.copy);
  const picks = (field, all, on) => `<div class="ptabs">${Object.entries(all).map(([k, n]) => `<label class="ptab"><input type="radio" name="${field}" value="${k}" ${k === on ? "checked" : ""}>${n}</label>`).join("")}</div>`;
  const links = threads.length ? `<div class="lab">Threads</div>${[...threads].reverse().map((x, n) => `<a class="chat-row" href="#/chat/${encodeURIComponent(x.chat)}"><span>${MARK[x.agent] || ""}</span><span class="t">${esc(cap(x.agent || "claude"))}<span class="about">${n ? "Earlier thread" : "Current thread"}</span></span></a>`).join("")}` : "";
  page(`<form class="new" id="tk"><div class="path">${esc(t.id)} · added ${new Date(t.created * 1000).toLocaleDateString()}${t.branch ? ` · ${esc(t.branch)}` : ""}</div>
    <label>Title<input name="title" value="${esc(t.title)}" required autocomplete="off"></label>
    <label>Details<textarea name="body" rows="6">${esc(t.body)}</textarea></label>
    <div class="lab">Status${picks("status", TICKET, t.status)}</div>
    <div class="tk-who"><div class="lab">Agent${picks("agent", agents, agent)}</div>
    <div class="lab">Model<div id="tk-model"></div></div></div>
    ${links}
    <div class="tk-end">${thread ? `<a class="pill" href="#/chat/${encodeURIComponent(thread)}">Open thread</a>` : `<button type="button" class="pill" id="tk-start" ${live ? "disabled" : ""}>${live ? "Running" : "Start"}</button>`}<span class="hint" id="tk-saved"></span></div>
    <div class="err" id="tk-err"></div></form>`);
  const f = $("tk"), start = $("tk-start"), saved = $("tk-saved"), errBox = $("tk-err"), { title, body, status } = f.elements;
  const err = (e) => (errBox.textContent = String(e).replace(/^Error: /, ""));
  const fit = () => { body.style.height = "auto"; body.style.height = `${body.scrollHeight + 2}px`; };
  const showStart = () => { if (start) start.hidden = status.value === "done"; };
  // The chosen agent's models; `picked` stays null until the person chooses one.
  let picked = null;
  const drawModels = () => {
    const who = f.elements.agent.value, on = ticketModel({ ...t, model: picked ?? t.model }, who);
    const all = Object.fromEntries(offered.find((p) => p.tool === who)?.models.map((m) => [m.id, m.name]) || []);
    if (who === "codex") all[""] = "Codex's own";
    if (!(on in all)) all[on] = cap(on);
    $("tk-model").innerHTML = picks("model", all, on);
  };
  drawModels();
  // Saves run one after another, each with only the fields that changed. The agent is kept once picked or started.
  let last = Promise.resolve();
  const save = (starting) => (last = last.then(async () => {
    const now = { title: title.value.trim(), body: body.value.trim(), status: status.value }, who = f.elements.agent.value;
    if (!now.title) { err("A ticket needs a title."); return false; }
    if (starting || t.agent || who !== agent || picked !== null) now.agent = who;
    if (picked !== null) now.model = picked;
    const changed = Object.keys(now).filter((k) => now[k] !== t[k]);
    err("");
    if (!changed.length) return true;
    try { t = await tk("set", { id: t.id, fields: Object.fromEntries(changed.map((k) => [k, now[k]])) }); saved.textContent = "Saved"; return true; }
    catch (x) { err(x); return false; }
  }));
  f.oninput = () => { saved.textContent = ""; fit(); };
  f.onchange = (e) => {
    if (e.target.name === "model") picked = e.target.value;
    if (e.target.name === "agent") { picked = null; drawModels(); }
    showStart(); save();
  };
  f.onsubmit = (e) => e.preventDefault(); // Enter in the title only saves
  if (start) start.onclick = async () => {
    start.disabled = true; start.textContent = "Starting";
    try { if (await save(true) && location.hash === hash) return await startTicket(t.id); }
    catch (x) { err(x); }
    start.disabled = false; start.textContent = "Start";
  };
  fit(); showStart();
}

// Sends one message. In a ticket's copy the ticket follows the run: doing, then how the run ended.
async function runTurn(tool, folder, text, resume, box, f, fork) {
  const access = f.thread.pick.access;
  const turn = stream(tool, folder, text, resume, box, f, fork);
  if (!isCopy(folder)) return turn;
  const problem = (x) => box.insertAdjacentHTML("beforeend", `<div class="err">The ticket was not updated: ${esc(x)}</div>`);
  liveCopies.add(folder);
  try {
    const t = await tk("list", { folder: "" }).then((l) => l.find((x) => x.copy === folder && x.status !== "done")).catch(problem);
    if (t) await tk("set", { id: t.id, fields: { status: "doing", agent: tool, note: "" } }).catch(problem);
    const e = await turn;
    if (t) await json(["tickets", "end", t.id, `access=${access}`, `ok=${e.ok === false ? "" : 1}`, `agent=${tool}`, `chat=${e.chat || ""}`, `limit=${e.limit || ""}`]).catch(problem);
    return e;
  } finally { liveCopies.delete(folder); $("tickets")?.redraw?.(); }
}

// Opens a new thread and sends its first message with the given agent, or the one picked last.
// `from` is the message box the text was sent from: its browser choice and files go along.
async function openThread(folder, name, text, tool = "", from = null) {
  const browser = from?.elements.browser.value || "", files = from?.sending || [];
  startChat(folder, name);
  const f = $("composer"), say = $("say");
  f.elements.browser.value = browser; // before ready, so the model button is drawn with it
  await f.ready; // the new box has no model, access or trims until then
  if (tool) f.pickTool(tool);
  say.value = text;
  f.addFiles(files);
  f.requestSubmit();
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

// ---------- Reading a chat: each tool call is one line (what it did + what to), opened for its output ----------
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
const dur = (ms) => { const s = Math.round(ms / 1000); return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.round((s % 3600) / 60)}m`; };
const rel = (p, cwd) => { p = String(p || ""); return cwd && p.startsWith(cwd + "/") ? p.slice(cwd.length + 1) : p.replace(/^\/Users\/[^/]+/, "~"); };

// Changed lines between two texts: the lines both share at the start and end are left out.
function lineDiff(a = "", b = "") {
  const x = String(a).split("\n"), y = String(b).split("\n");
  let i = 0, j = 0;
  while (i < x.length && i < y.length && x[i] === y[i]) i++;
  while (j < x.length - i && j < y.length - i && x[x.length - 1 - j] === y[y.length - 1 - j]) j++;
  return [...x.slice(i, x.length - j).map((l) => "-" + l), ...y.slice(i, y.length - j).map((l) => "+" + l)];
}

// What one tool call did, in plain words: {verb, target, diff (lines starting + or -), code}.
function act(s, cwd) {
  let a = s.input;
  if (typeof a === "string") { try { a = JSON.parse(a); } catch { a = { command: a }; } }
  a = a && typeof a === "object" ? a : {};
  const n = String(s.name || "").split("__").pop().toLowerCase().replace(/[\s-]/g, "_");
  const path = rel(a.file_path ?? a.path ?? a.notebook_path ?? "", cwd);
  if (["read", "read_file", "view_image", "view"].includes(n)) return { verb: "Read", target: path + (a.offset ? `:${a.offset}` : "") };
  if (["edit", "multiedit", "str_replace_editor", "notebookedit"].includes(n))
    return { verb: "Edited", target: path, diff: s.patch || (a.edits || [a]).flatMap((e) => lineDiff(e.old_string, e.new_string ?? e.new_source)) };
  if (["write", "create", "write_file"].includes(n)) return { verb: "Wrote", target: path, diff: String(a.content ?? "").split("\n").map((l) => "+" + l) };
  if (["patch", "apply_patch", "file_change"].includes(n)) {
    const text = String(a.patch ?? a.input ?? ""), files = a.files || (a.changes || []).map?.((c) => c.path) || [];
    const named = files.length ? files : [...text.matchAll(/\*\*\* (?:Update|Add|Delete) File: (.+)/g)].map((m) => m[1]);
    return { verb: "Edited", target: named.map((f) => rel(f, cwd)).join(", "), diff: s.patch || text.split("\n").filter((l) => /^[-+@](?![-+]{2})/.test(l)) };
  }
  if (["bash", "shell", "exec_command", "local_shell", "command_execution"].includes(n)) {
    const c = String(a.command ?? a.cmd ?? "");
    return { verb: "Ran", target: c.split("\n")[0], code: c.includes("\n") ? c : "" };
  }
  if (["grep", "glob", "search", "find"].includes(n)) return { verb: "Searched", target: `${a.pattern ?? a.query ?? ""}${a.path ? `  in ${rel(a.path, cwd)}` : ""}` };
  if (["websearch", "web_search", "web__run"].includes(n)) return { verb: "Searched the web", target: a.query ?? shortArgs(a) };
  if (["webfetch", "fetch", "navigate"].includes(n)) return { verb: n === "navigate" ? "Opened" : "Fetched", target: a.url ?? shortArgs(a) };
  if (["task", "agent", "spawn_agent"].includes(n)) return { verb: "Asked an agent", target: a.description ?? a.prompt ?? shortArgs(a) };
  if (["todowrite", "update_plan"].includes(n)) {
    const items = a.todos || a.plan || [];
    return { verb: "Updated the plan", target: plural(items.length, "step"), code: items.map((t) => `${/complete/.test(t.status) ? "✓" : "·"} ${t.content ?? t.step ?? ""}`).join("\n") };
  }
  const verb = n.replace(/_/g, " ");
  return { verb: verb[0]?.toUpperCase() + verb.slice(1), target: shortArgs(a) };
}

// Images in a chat: small ones that load when they come into view and open full size on a click.
const isPic = (p) => /\.(png|jpe?g|gif|webp|svg)$/i.test(p);
const pics = new Map(); // path -> the loaded picture, kept while one chat is open so a redraw does not flicker
const thumbs = (paths) => (paths?.length ? `<div class="pics">${paths.map((p) => `<button type="button" class="pic" data-pic="${esc(p)}" title="${esc(p)}">${pics.has(p) ? `<img src="${pics.get(p)}" alt="${esc(p.split("/").pop())}">` : ""}</button>`).join("")}</div>` : "");
const inView = new IntersectionObserver((es) => es.forEach(async ({ isIntersecting, target: b }) => {
  if (!isIntersecting) return;
  inView.unobserve(b);
  const path = b.dataset.pic, name = path.split("/").pop();
  try {
    if (!pics.has(path)) pics.set(path, (await json(["view", "image", path])).src);
    b.innerHTML = `<img src="${pics.get(path)}" alt="${esc(name)}">`;
  } catch { b.disabled = true; b.textContent = `Could not show ${name}`; }
}), { root: main, rootMargin: "300px" });
new MutationObserver(() => main.querySelectorAll(".pic:empty:not([data-seen])").forEach((b) => { b.dataset.seen = "1"; inView.observe(b); }))
  .observe(main, { childList: true, subtree: true });
document.addEventListener("click", (e) => {
  const img = e.target.closest?.(".pic")?.querySelector("img");
  if (!img) return;
  const d = document.createElement("dialog");
  d.className = "viewer";
  d.append(img.cloneNode());
  d.onclick = (x) => (x.target === d ? d.close() : d.classList.toggle("actual")); // the picture switches between fitted and real size
  d.onclose = () => d.remove();
  document.body.append(d);
  d.showModal();
});

// Long text shows its first lines with a button for the rest.
const capped = (text, cls = "", html = esc(text)) => {
  const n = String(text).split("\n").length;
  return `<pre class="${cls} ${n > 14 ? "capped" : ""}">${html}</pre>${n > 14 ? `<button class="showall" type="button">Show all ${n} lines</button>` : ""}`;
};
const diffHtml = (lines) => capped(lines.join("\n"), "dl",
  lines.map((l) => `<span class="${{ "+": "add", "-": "del", "@": "hunk" }[l[0]] || ""}">${esc(l)}</span>`).join(""));

const helper = (s) => s.t === "tool" && ["task", "agent", "spawn_agent"].includes(String(s.name || "").split("__").pop().toLowerCase());
const findCall = (steps, id) => {
  if (!id) return null;
  for (const s of steps) {
    if (s.t === "tool" && s.id === id) return s;
    const nested = s.steps && findCall(s.steps, id);
    if (nested) return nested;
  }
  return null;
};

function row(s, cwd) {
  // Lines a hook in the person's own setup asked the agent to print.
  if (s.t === "setup") return `<details class="tool think"><summary><span class="v">Setup</span><span class="tg">${esc(s.text.split("\n")[0])}</span></summary><div class="tb">${md(s.text)}</div></details>`;
  if (s.t === "think") return `<details class="tool think"><summary><span class="v">Thought</span><span class="tg">${esc(s.text.split("\n")[0])}</span></summary><div class="tb">${md(s.text)}</div></details>`;
  if (helper(s)) {
    const a = act(s, cwd), live = s.out == null;
    const last = [...(s.steps || [])].reverse().find((x) => x.t === "text");
    const body = (s.steps?.length ? stepsHtml(s.steps, cwd) : "") + (s.out && s.out !== last?.text ? capped(s.out, "o") : "");
    return `<details class="task"${live ? " open" : ""}><summary>${CHEV}<span>${esc(a.target || a.verb)}</span><span class="st">${live ? "running" : s.error ? "failed" : "done"}</span></summary><div class="body">${body}</div></details>` + thumbs(s.images);
  }
  const a = act(s, cwd), diff = (a.diff || []).filter((l) => !l.startsWith("@@"));
  const add = diff.filter((l) => l[0] === "+").length, del = diff.filter((l) => l[0] === "-").length;
  const body = (a.code ? capped(a.code, "cmd") : "") + (a.diff?.length ? diffHtml(a.diff) : "") + (s.out && !a.diff?.length ? capped(s.out, "o") : "");
  const head = `<span class="v">${esc(a.verb)}</span><span class="tg">${esc(a.target)}</span>${add || del ? `<span class="ds"><i>+${add}</i> <u>−${del}</u></span>` : ""}${s.error ? `<span class="fail">failed</span>` : ""}`;
  return (body ? `<details class="tool ${s.error ? "bad" : ""}"><summary>${head}</summary><div class="tb">${body}</div></details>` : `<div class="tool ${s.error ? "bad" : ""}"><div class="sm">${head}</div></div>`) + thumbs(s.images);
}

// Steps in order: text as paragraphs, runs of tool calls as one list.
function stepsHtml(steps, cwd) {
  let html = "", run = "";
  for (const s of steps) {
    if (s.t === "text") { if (run) html += `<div class="tools">${run}</div>`; run = ""; html += `<div class="note-r">${md(s.text, cwd)}</div>`; }
    else if (helper(s)) { if (run) html += `<div class="tools">${run}</div>`; run = ""; html += row(s, cwd); }
    else run += row(s, cwd);
  }
  return html + (run ? `<div class="tools">${run}</div>` : "");
}

const toolCount = (steps) => steps.reduce((n, s) => n + (s.t === "tool" ? 1 + toolCount(s.steps || []) : 0), 0);
const workLabel = (steps, ms, live) => {
  const n = toolCount(steps), shots = steps.reduce((k, s) => k + (s.images?.length || 0), 0);
  return `${live ? "Working" : ms ? `Worked for ${dur(ms)}` : "Worked"}${n ? ` · ${plural(n, "step")}` : ""}${shots ? ` · ${plural(shots, "image")}` : ""}`;
};

// Find, copy and save in the open thread. Search uses the loaded turns, not only what is drawn.
let threadFind = null;
const replyMarkdown = (t) => {
  const steps = t.steps || [], last = steps.findLastIndex((x) => x.t === "text");
  return last >= 0 ? steps[last].text : "";
};
function turnBits(t) {
  const steps = t.steps || [], last = steps.findLastIndex((x) => x.t === "text");
  const bits = [{ where: "request", text: t.request || "", step: -1 }];
  steps.forEach((s, i) => {
    if (s.t === "text" && i === last) bits.push({ where: "reply", text: s.text || "", step: i });
    else if (s.t === "text" || s.t === "think" || s.t === "setup") bits.push({ where: "work", text: s.text || "", step: i });
    else if (s.t === "tool") {
      const input = typeof s.input === "string" ? s.input : JSON.stringify(s.input || {});
      bits.push({ where: "tool", text: [s.name, input, s.out, (s.patch || []).join("\n")].filter(Boolean).join("\n"), step: i });
    }
  });
  return bits;
}
function threadMatches(turns, query) {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const found = [];
  turns.forEach((t, n) => {
    for (const bit of turnBits(t)) {
      const hay = String(bit.text).toLowerCase();
      for (let i = 0, at; (at = hay.indexOf(q, i)) >= 0; i = at + q.length)
        found.push({ turn: n, where: bit.where, step: bit.step, at });
    }
  });
  return found;
}
async function copyReply(text, btn) {
  try {
    await navigator.clipboard.writeText(text);
    btn.textContent = "Copied";
    setTimeout(() => { if (btn.isConnected) btn.textContent = "Copy"; }, 1200);
  } catch { btn.textContent = "Could not copy"; }
}
function downloadMarkdown(name, text) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "text/markdown" }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function clearHits(root) {
  root.querySelectorAll("mark.hit").forEach((m) => m.replaceWith(...m.childNodes));
  root.normalize();
}
function markHits(root, q) {
  if (!q) return [];
  const hits = [], low = q.toLowerCase();
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => n.parentElement?.closest("mark.hit, button, .foot, .reply-act") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  });
  const nodes = [];
  while (walk.nextNode()) nodes.push(walk.currentNode);
  for (const node of nodes) {
    const text = node.nodeValue, hay = text.toLowerCase();
    let start = 0, last = 0, frag = null, i;
    while ((i = hay.indexOf(low, start)) >= 0) {
      frag ||= document.createDocumentFragment();
      if (i > last) frag.append(text.slice(last, i));
      const mark = document.createElement("mark");
      mark.className = "hit"; mark.textContent = text.slice(i, i + q.length);
      frag.append(mark); hits.push(mark);
      last = start = i + q.length;
    }
    if (frag) { if (last < text.length) frag.append(text.slice(last)); node.replaceWith(frag); }
  }
  return hits;
}

async function chat(id) {
  const pi = (data.projects || []).findIndex((p) => p.chats.some((c) => c.id === id));
  const p = data.projects?.[pi], meta = p?.chats.find((c) => c.id === id);
  crumb(p ? `<a href="#/projects/${pi}">${esc(p.name)}</a>` : "Chat", esc(chatTitle(meta?.title).slice(0, 80)));
  let folder = meta?.cwd || p?.path; // a thread in its own copy continues in that copy
  folder ? acts(folder) : noActs();
  page(BUN);
  pics.clear();
  let c;
  try { c = await th("read", { id, since: 0 }); } catch (e) { return page(`<p class="sub">Could not open this chat: ${esc(e)}</p>`); }
  if (location.hash !== `#/chat/${encodeURIComponent(id)}`) return;
  if (!c.turns.length && fresh(c.time)) return setTimeout(() => location.hash === `#/chat/${encodeURIComponent(id)}` && chat(id), 2000); // just started
  if (!c.turns.length) return empty("This chat is empty", "Nothing was said in it yet.");
  const tool = c.tool || "claude";
  if (!meta) {
    folder = c.turns[0].cwd;
    if (folder) acts(folder);
    crumb("Chat", esc(chatTitle(c.turns[0].request).slice(0, 80)));
  }
  // Problems the factory noted, placed on the turn whose message holds the person's quote.
  const norm = (x) => String(x || "").replace(/\s+/g, " ").trim().toLowerCase();
  const at = {}, loose = [];
  for (const m of c.moments || []) {
    const q = norm(m.quote).slice(0, 60);
    const i = q ? c.turns.findIndex((t) => norm(t.request).includes(q)) : -1;
    i < 0 ? loose.push(m) : (at[i] = at[i] || []).push(m);
  }
  const KIND = { saved: "Lesson saved", proposed: "Lesson proposed", remembered: "Remembered", deleted: "Lesson removed" };
  const taught = c.taught || [];
  const nm = (c.moments || []).length, line = [taught.length && `learned ${taught.length} thing${taught.length === 1 ? "" : "s"}`, nm && `noticed ${nm} moment${nm === 1 ? "" : "s"} to improve`].filter(Boolean).join(" and ");
  const summary = taught.length || nm ? `<details class="learnt"><summary>${CHEV}Gyoza ${line} here</summary>
      ${taught.map((t) => `<div class="lt"><span class="k">${KIND[t.kind] || esc(t.kind)}</span><span>${esc(t.kind === "remembered" ? t.item : title(t.item))}${t.reason ? `<span class="about">${esc(t.reason)}</span>` : ""}</span></div>`).join("")}
      ${(c.moments || []).length ? `<div class="lt"><span class="k">Noticed</span><span>${c.moments.length} moment${c.moments.length === 1 ? "" : "s"} where the agent fell short${loose.length ? `, ${c.moments.length - loose.length} marked below` : ", marked below"}</span></div>` : ""}
    </details>` : "";
  page(`<div id="turns"></div><div class="more" id="more"></div>${folder ? composer(false, tool) : ""}`);
  if (summary) {
    $("acts").insertAdjacentHTML("afterbegin", `<button class="copybtn sm ghost" id="learned">Learned</button>`);
    $("learned").onclick = () => { main.classList.toggle("show-learned"); if (!$("lt-box")) $("turns").insertAdjacentHTML("beforebegin", `<div id="lt-box">${summary}</div>`); $("lt-box").querySelector("details").open = main.classList.contains("show-learned"); };
  }
  // The header's own copy of the name, pin and archive state.
  const mine = { id, title: c.title || meta?.title || c.turns[0].request, pinned: c.pinned, archived: c.archived };
  const header = () => {
    $("thread-head")?.remove();
    $("acts").insertAdjacentHTML("afterbegin", `<span id="thread-head">${["pinned", "archived"].map((k) => (mine[k] ? `<span class="chip">${k}</span>` : "")).join("")}${moreBtn(mine)}</span>`);
  };
  header();
  $("acts").insertAdjacentHTML("afterbegin", `<button type="button" class="copybtn sm ghost" id="save-thread">Save</button><span class="tmsg" id="save-note" hidden></span>`);
  $("acts").insertAdjacentHTML("afterbegin", `<button type="button" class="copybtn sm ghost" id="fork-thread">Fork</button>${folder && !isCopy(folder) ? `<button type="button" class="copybtn sm ghost" id="fork-copy">New copy</button>` : ""}<span class="tmsg" id="fork-note" hidden></span>`);
  const startFork = async (own) => {
    const note = $("fork-note");
    note.hidden = true;
    try {
      if (own) {
        const copy = await json(["git", "copy", folder, "fork"]);
        location.hash = `#/fork/${encodeURIComponent(id)}/copy/${encodeURIComponent(copy.path)}`;
      } else location.hash = `#/fork/${encodeURIComponent(id)}`;
    } catch (e) { note.hidden = false; note.textContent = String(e).replace(/^Error: /, "") || "Could not fork"; }
  };
  $("fork-thread").onclick = () => startFork(false);
  $("fork-copy") && ($("fork-copy").onclick = () => startFork(true));
  $("save-thread").onclick = async () => {
    const b = $("save-thread"), note = $("save-note");
    note.hidden = true;
    try {
      const { markdown, name } = JSON.parse(await kf(["view", "markdown", id]));
      downloadMarkdown(name, markdown);
      b.textContent = "Saved"; setTimeout(() => { if (b.isConnected) b.textContent = "Save"; }, 1200);
    } catch (e) { note.hidden = false; note.textContent = "Could not save"; }
  };
  listChanged = (change) => {
    const i = data.projects.findIndex((x) => x.chats.some((t) => t.id === id)), found = data.projects[i]?.chats.find((t) => t.id === id);
    Object.assign(mine, change);
    if ("title" in change) mine.title = change.title || found?.title || c.turns[0].request;
    crumb(i < 0 ? "Chat" : `<a href="#/projects/${i}">${esc(data.projects[i].name)}</a>`, esc(chatTitle(mine.title).slice(0, 80)));
    header();
  };
  const box = $("turns"), sentinel = $("more"), who = tool === "grok" ? "Grok Build" : tool === "codex" ? "Codex" : "Claude";
  let n = 0, live = fresh(c.time), settled = 0; // settled: writes up to this time are from a run this page already showed
  const liveAt = (i) => live && i === c.turns.length - 1;
  // A turn's work and its closing text. While it runs, a text followed by more work counts as work.
  const split = (t, on) => {
    const steps = t.steps || [], last = on && steps.at(-1)?.t !== "text" ? -1 : steps.findLastIndex((x) => x.t === "text");
    return [steps.filter((_, k) => k !== last), steps[last]];
  };
  const one = (t, i) => {
    const cp = localStorage.getItem(`checkpoint:${id}:${t.time}:${folder}`);
    const on = liveAt(i), [work, said] = split(t, on);
    const foot = [t.ms && dur(t.ms), t.tokens && t.tokens.input != null && `${kilo(t.tokens.input + t.tokens.cache_write)} in · ${kilo(t.tokens.cache_read)} cached · ${kilo(t.tokens.output)} out`, t.usd && `${money(t.usd)} at API prices`].filter(Boolean).join(" · ");
    return `<div class="msg"><div>${esc(t.request)}${thumbs(t.images)}</div>
      ${cp ? `<button type="button" class="rewind" data-folder="${esc(folder)}" data-id="${esc(cp)}">Rewind to here</button>` : ""}
      ${folder && tool !== "grok" && t.request && (!i || t.through) ? '<button type="button" class="copy edit-message">Edit and resend</button>' : ""}</div>
      ${(at[i] || []).map((m) => `<div class="noticed"><span class="k">${esc(m.kind)}</span>${esc(m.wanted)}</div>`).join("")}
      ${on || said || work.length ? `<div class="reply">
      ${on || work.length ? `<details class="worked ${on ? "live" : ""}" ${on ? "open" : ""}><summary>${CHEV}<span class="wl">${workLabel(work, t.ms, on)}</span></summary><div class="calls">${on ? stepsHtml(work, t.cwd || p?.path) : ""}</div></details>` : ""}
      ${said ? md(said.text, t.cwd || p?.path) + thumbs(said.images) + `<div class="reply-act"><button type="button" class="copy reply-copy">Copy</button></div>` : ""}
      <div class="foot">${on ? "" : foot + TEACH}</div></div>` : ""}`;
  };
  const more = () => {
    const end = Math.min(c.turns.length, n + 12), html = [];
    for (; n < end; n++) html.push(`<section data-i="${n}">${one(c.turns[n], n)}</section>`);
    box.insertAdjacentHTML("beforeend", html.join(""));
    if (n >= c.turns.length) io.disconnect();
  };
  // Tool calls render only when their fold is opened, so long chats stay fast.
  const fill = (d) => {
    const list = d.querySelector(".calls"), i = +d.closest("section").dataset.i, t = c.turns[i];
    if (!list.innerHTML && t) list.innerHTML = stepsHtml(split(t, liveAt(i))[0], t.cwd || p?.path);
  };
  box.addEventListener("toggle", (e) => e.target.classList?.contains("worked") && e.target.open && fill(e.target), true);
  box.addEventListener("click", (e) => {
    const edit = e.target.closest?.(".edit-message");
    if (edit && !$("composer")?.thread?.run) {
      const index = +edit.closest("section").dataset.i;
      editMessage(edit, id, folder, c.turns[index], index);
      return;
    }
    const b = e.target.closest?.(".reply-copy");
    if (!b) return;
    const i = +b.closest("section")?.dataset.i;
    copyReply(replyMarkdown(c.turns[i] || { steps: [] }), b);
  });
  const io = new IntersectionObserver((es) => es.some((x) => x.isIntersecting) && more(), { root: main, rootMargin: "800px" });
  more(); io.observe(sentinel);
  const loadAll = () => { while (n < c.turns.length) more(); };
  const reveal = (m) => {
    loadAll();
    const sec = box.querySelector(`section[data-i="${m.turn}"]`);
    if (!sec) return null;
    if (m.where === "work" || m.where === "tool") {
      const fold = sec.querySelector(".worked");
      if (fold) { fold.open = true; fill(fold); }
      if (m.where === "tool")
        sec.querySelectorAll(".calls .tool").forEach((el) => { if (el.matches("details") && el.textContent.toLowerCase().includes(threadFind.q)) el.open = true; });
    }
    return sec;
  };
  const paintFind = () => {
    const bar = $("findbar");
    if (!threadFind || !bar) return;
    clearHits(box);
    const q = threadFind.q;
    threadFind.matches = threadMatches(c.turns, q);
    if (threadFind.at >= threadFind.matches.length) threadFind.at = 0;
    bar.querySelector(".find-n").textContent = q ? (threadFind.matches.length ? `${threadFind.at + 1} of ${threadFind.matches.length}` : "No matches") : "";
    if (!threadFind.matches.length) return;
    const m = threadFind.matches[threadFind.at];
    const sec = reveal(m);
    const hits = markHits(box, q);
    const before = threadFind.matches.slice(0, threadFind.at).filter((x) => x.turn === m.turn).length;
    const inTurn = [...(sec?.querySelectorAll("mark.hit") || [])];
    const on = inTurn[before] || inTurn[0] || hits[0];
    hits.forEach((h) => h.classList.remove("on"));
    if (on) { on.classList.add("on"); on.scrollIntoView({ block: "center" }); }
  };
  const closeFind = () => {
    $("findbar")?.remove();
    clearHits(box);
    if (threadFind) { threadFind.q = ""; threadFind.matches = []; threadFind.at = 0; }
  };
  const openFind = () => {
    if ($("findbar")) return $("findbar").querySelector("input").focus();
    $("acts").insertAdjacentHTML("beforeend", `<span class="findbar" id="findbar"><input placeholder="Find in thread" autocomplete="off" spellcheck="false" aria-label="Find in thread"><span class="find-n"></span><button type="button" class="copybtn sm ghost" data-find="-1" aria-label="Previous match">↑</button><button type="button" class="copybtn sm ghost" data-find="1" aria-label="Next match">↓</button><button type="button" class="copybtn sm ghost" data-find="0" aria-label="Close find">Esc</button></span>`);
    const bar = $("findbar"), inp = bar.querySelector("input");
    threadFind = { q: "", matches: [], at: 0, paint: paintFind, close: closeFind, open: openFind };
    inp.oninput = () => { threadFind.q = inp.value; threadFind.at = 0; paintFind(); };
    inp.onkeydown = (e) => {
      if (e.key === "Enter") { e.preventDefault(); threadFind.at = (threadFind.at + (e.shiftKey ? -1 : 1) + threadFind.matches.length) % (threadFind.matches.length || 1); paintFind(); }
      if (e.key === "Escape") { e.preventDefault(); closeFind(); }
    };
    bar.onclick = (e) => {
      const d = e.target.closest("[data-find]")?.dataset.find;
      if (d === "0") return closeFind();
      if (!threadFind.matches.length) return;
      threadFind.at = (threadFind.at + +d + threadFind.matches.length) % threadFind.matches.length;
      paintFind();
    };
    inp.focus();
  };
  threadFind = { q: "", matches: [], at: 0, paint: paintFind, close: closeFind, open: openFind };
  // The whole thread so far, helper agents included.
  usedBy().then((u) => { const s = u?.chats[id]; if (s && box.isConnected) box.insertAdjacentHTML("beforebegin", `<div class="foot">This thread: ${tokensLine(s)} at API prices</div>`); });
  // Shows a newer copy of the chat: redraws the turn that was last and adds the ones after it.
  const update = (next) => {
    const was = c, wasLive = live, i = was.turns.length - 1, all = n > i;
    c = next; live = fresh(c.time) && c.time > settled;
    if (c.time <= settled) { if (all) n = c.turns.length; return; }
    if (c === was && live === wasLive) return;
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const y = main.scrollTop, atEnd = main.scrollHeight - y - main.clientHeight < 240;
    const sec = box.querySelector(`section[data-i="${i}"]`);
    if (sec && (wasLive || liveAt(i) || !same(was.turns[i], c.turns[i]))) {
      const calls = (t) => t.steps.filter((s) => s.t !== "text");
      const rows = [...sec.querySelectorAll(".calls .tool")], before = calls(was.turns[i]), after = calls(c.turns[i]);
      const old = sec.querySelector(".worked");
      sec.innerHTML = one(c.turns[i], i);
      const fold = sec.querySelector(".worked");
      // A run that starts opens the fold; after that it stays as the person left it. When the run ends it
      // closes, unless they are reading further up.
      if (fold && old && (wasLive || !liveAt(i))) fold.open = old.open && (liveAt(i) || !wasLive || !atEnd);
      if (fold?.open) fill(fold);
      // Unchanged rows are put back as they were, so an opened one stays open.
      if (rows.length === before.length)
        sec.querySelectorAll(".calls .tool").forEach((el, k) => rows[k] && same(before[k], after[k]) && el.replaceWith(rows[k]));
    }
    if (all) while (n < c.turns.length) more();
    main.scrollTop = atEnd ? main.scrollHeight : y;
    if (threadFind?.q) threadFind.paint();
  };
  // Follows the chat file while this page is open: often while it grows, now and then while it is quiet.
  const waiting = { folder, panels: new Map() };
  const busy = () => box === $("composer")?.thread?.run?.box;
  const watch = async () => {
    if (!box.isConnected) return;
    if (!document.hidden && !busy()) {
      if (folder && isCopy(folder)) {
        const prompts = await json(["tickets", "prompts", folder]).catch(() => []);
        if (!box.isConnected) return;
        for (const [token, panel] of waiting.panels) {
          if (!prompts.some(p => p.token === token)) { panel.remove(); waiting.panels.delete(token); }
        }
        for (const prompt of prompts) if (!waiting.panels.has(prompt.token)) showRequest(waiting, prompt, box);
      }
      const next = await th("read", { id, since: c.time }).catch(() => null);
      if (next?.time && box.isConnected && !busy()) update(next.same ? c : next);
    }
    setTimeout(watch, live || waiting.panels.size ? 2000 : 10000);
  };
  setTimeout(watch, 2000);
  if (folder) setBrowser($("composer"), localStorage.getItem(`browser:${sessionOf(id)}`) || "", sessionOf(id));
  if (folder) wire(async (text, _, f) => {
    while (n < c.turns.length) more(); // the new message goes after every earlier one
    await runTurn(tool, folder, text, sessionOf(id), box, f);
    // The message just streamed is in the file too, so take it as shown.
    settled = Date.now() / 1000 + 5; live = false;
    c = await th("read", { id, since: 0 }).catch(() => c);
    if (c.turns.length > n) { box.lastElementChild.dataset.i = c.turns.length - 1; n = c.turns.length; }
    loadSide();
  }, folder);
}

function editMessage(edit, id, folder, turn, index) {
  const section = edit.closest("section");
  const cp = section.querySelector(".rewind")?.dataset.id;
  const form = document.createElement("form");
  form.className = "prompt";
  form.innerHTML = `<textarea aria-label="Edited message"></textarea>
    ${cp ? '<label><input type="checkbox"> Restore files and remove files created since this message</label>' : ""}
    <button class="act">Send in new thread</button><button type="button" class="act">Cancel</button>`;
  edit.hidden = true;
  edit.after(form);
  form.querySelector("textarea").value = turn.request;
  form.querySelector("button[type=button]").onclick = () => { form.remove(); edit.hidden = false; };
  form.onsubmit = async event => {
    event.preventDefault();
    const text = form.querySelector("textarea").value.trim();
    if (!text || $("composer")?.thread?.run) return;
    form.querySelector("button").disabled = true;
    try {
      if (form.querySelector("input")?.checked) await json(["git", "rewind", folder, cp]);
      history.pushState(null, "", `#/fork/${encodeURIComponent(id)}`);
      await forkChat(id, "", { text, index, through: turn.through });
    } catch (err) { form.append(String(err)); form.querySelector("button").disabled = false; }
  };
}

// A fork shows the original conversation; the next message starts a new session and leaves the original alone.
async function forkChat(id, copy, edited) {
  const pi = (data.projects || []).findIndex((p) => p.chats.some((c) => c.id === id));
  const p = data.projects?.[pi], meta = p?.chats.find((c) => c.id === id);
  crumb(p ? `<a href="#/projects/${pi}">${esc(p.name)}</a>` : "Chat", "Fork");
  let folder = copy || meta?.cwd || p?.path;
  folder ? acts(folder) : noActs();
  page(BUN);
  let c;
  try { c = await th("read", { id, since: 0 }); } catch (e) { return page(`<p class="sub">Could not open this chat: ${esc(e)}</p>`); }
  if (!location.hash.startsWith(`#/fork/${encodeURIComponent(id)}`)) return;
  if (!c.turns.length) return empty("This chat is empty", "Nothing was said in it yet.");
  const tool = c.tool || "claude";
  if (!folder) folder = c.turns[0].cwd;
  if (folder) acts(folder);
  if (edited) c.turns = c.turns.slice(0, edited.index);
  page(`<p class="sub">This fork keeps the conversation shown below. The original thread stays as it is.</p>
    <div id="turns">${c.turns.map((t) => `<section><div class="msg"><div>${esc(t.request)}</div></div>
      <div class="reply">${(t.steps || []).filter((s) => s.t === "text").map((s) => md(s.text, t.cwd || folder)).join("")}</div></section>`).join("")}</div>
    ${folder ? composer(false, tool) : ""}`);
  if (copy) $("turns").insertAdjacentHTML("afterbegin", `<div class="sysnote">${BRANCH} Working in its own copy</div>`);
  let forked = "";
  const box = $("turns");
  wire(async (text, _, f) => {
    const resume = forked || (edited && !edited.index ? "" : sessionOf(id));
    f.through = !forked && edited?.through;
    const e = await runTurn(tool, folder, text, resume, box, f, !!resume && !forked);
    if (e?.chat) {
      forked = sessionOf(e.chat);
      threadStates.set(forked, f.thread);
      if (box.isConnected) history.replaceState(null, "", `#/chat/${encodeURIComponent(e.chat)}`);
      loadSide();
    } else if (!e?.ok) {
      box.insertAdjacentHTML("beforeend", `<div class="err">${esc(e?.limit || "Could not fork this thread")}</div>`);
    }
  }, folder);
  if (edited) {
    $("say").value = edited.text;
    $("composer").requestSubmit();
  }
}

// ---------- Home: start a thread in any project ----------
function home() {
  crumb("");
  main.parentElement.classList.add("home");
  const ps = data.projects || [];
  const last = Math.max(0, ps.findIndex((p) => p.path === localStorage.getItem("lastProject")));
  page(`<div class="hm">${composer(true)}</div>`);
  const f = $("composer");
  // The project is picked inside the box, beside the model, from the same kind of menu.
  f.querySelector(".crow > span").outerHTML = `<button type="button" class="ppick" id="ppick" title="Project">${FOLDER}<span id="pname"></span>${DOWN}</button><input type="hidden" id="proj" value="${last}">
    <div class="mpop ppop" id="ppop" hidden><div class="mg">Projects</div>${ps.map((p, i) => `<button type="button" class="mo" data-i="${i}">${esc(p.name)}<span class="pc">${inOrder(p.chats).length || ""}</span></button>`).join("")}
    <button type="button" class="mo add" data-i="new">Add a folder or GitHub repo</button></div>`;
  const name = () => {
    $("pname").textContent = ps[+$("proj").value]?.name || "Pick a project";
    $("ppop").querySelectorAll(".mo").forEach((b) => b.classList.toggle("on", b.dataset.i === $("proj").value));
  };
  $("ppick").onclick = (e) => { e.stopPropagation(); document.querySelectorAll(".mpop").forEach((x) => x !== $("ppop") && (x.hidden = true)); $("ppop").hidden = !$("ppop").hidden; };
  $("ppop").onclick = (e) => {
    e.stopPropagation();
    const b = e.target.closest(".mo");
    if (!b) return;
    if (b.dataset.i === "new") { location.hash = "#/projects/new"; return; }
    $("proj").value = b.dataset.i; $("ppop").hidden = true; name();
  };
  name();
  wire(async (text, tool) => {
    const p = ps[+$("proj").value];
    if (!p) return;
    localStorage.setItem("lastProject", p.path);
    main.parentElement.classList.remove("home");
    await openThread(p.path, p.name, text, tool, $("composer"));
  }, () => ps[+$("proj").value]?.path || "");
}
const CLIP = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10.5 4.5l-4.8 4.8a1.4 1.4 0 002 2l5-5a2.8 2.8 0 00-4-4l-5 5a4.2 4.2 0 006 6l4.3-4.3" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
// Files dropped anywhere on the window go to the chat box on screen.
window.__TAURI__?.event?.listen("tauri://drag-drop", (e) => $("composer")?.addFiles?.(e.payload?.paths));
// Under every reply: teach Gyoza something, or say the answer was wrong. Both feed the knowledge factory.
const TEACH = `<span class="teach"><button type="button" data-k="remember">Remember</button><button type="button" data-k="wrong">That was wrong</button></span>`;
document.addEventListener("click", (e) => {
  const b = e.target.closest(".teach button");
  if (!b) return;
  const reply = b.closest(".reply"), k = b.dataset.k;
  reply.querySelector(".tbox")?.remove();
  reply.insertAdjacentHTML("beforeend", `<form class="tbox"><input placeholder="${k === "remember" ? "What should your agents remember? e.g. use pnpm in this repo" : "What was wrong, and what did you want instead?"}" autocomplete="off"><button class="act">${k === "remember" ? "Remember" : "Send"}</button><span class="tmsg"></span></form>`);
  const f = reply.querySelector(".tbox"), inp = f.querySelector("input");
  inp.focus();
  inp.onkeydown = (x) => { if (x.key === "Escape") f.remove(); };
  f.onsubmit = async (x) => {
    x.preventDefault();
    const text = inp.value.trim();
    if (!text) return;
    f.querySelector("button").disabled = true;
    const where = (document.querySelector(".crumb")?.textContent || "").split("/")[0].trim();
    try { const r = await json(["teach", k, text, ...(k === "wrong" ? [where] : [])]); f.innerHTML = `<span class="tmsg ok">${esc(r.text)}</span>`; }
    catch (err) { f.querySelector(".tmsg").textContent = String(err).replace(/^Error: /, ""); f.querySelector("button").disabled = false; }
  };
});
// Puts the folder's files back to how they were before that message was sent.
document.addEventListener("click", async (e) => {
  const b = e.target.closest(".rewind");
  if (!b) return;
  if (b.dataset.armed !== "1") { b.dataset.armed = "1"; b.textContent = "Undo every file change since this message? Click again"; return; }
  b.disabled = true;
  try { const r = await json(["git", "rewind", b.dataset.folder, b.dataset.id]); b.textContent = `Rewound: ${plural(r.restored, "file")} restored, ${r.removed} removed`; if (!$("changes")?.hidden) showChanges(b.dataset.folder); }
  catch (err) { b.textContent = String(err).replace(/^Error: /, ""); b.disabled = false; delete b.dataset.armed; }
});
const BRANCH = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 3v10M5 6.5c0 2 6 1 6 4.5M11 3v4" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/><circle cx="5" cy="3" r="1.4" fill="currentColor"/><circle cx="11" cy="3" r="1.4" fill="currentColor"/><circle cx="5" cy="13" r="1.4" fill="currentColor"/></svg>`;
const FOLDER = `<svg viewBox="0 0 16 16"><path d="M2.5 4.5a1 1 0 011-1h3l1.5 1.5h4.5a1 1 0 011 1v6a1 1 0 01-1 1h-9a1 1 0 01-1-1z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>`;

// ---------- Talking to Claude Code or Codex ----------
// A chat file's session id: Claude names the file after it, Codex ends the file name with it.
const sessionOf = (id) => { const stem = id.split("/").pop().replace(/\.jsonl$/, ""); return id.startsWith("codex:") ? stem.slice(-36) : stem; };
// An unstarted chat gets its own state. Its first session event makes it findable on return.
const threadStates = new Map();
const kilo = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : `${Math.round(n || 0)}`);
const footer = (e) => [e.plan, e.model, e.ms && dur(e.ms), e.tokens?.in != null && `${kilo(e.tokens.in - (e.tokens.cached || 0))} in`, e.tokens?.cached != null && `${kilo(e.tokens.cached)} cached`, e.tokens?.out != null && `${kilo(e.tokens.out)} out`,
  e.start && `${kilo(e.start)} before any work`, e.without?.length && `without ${e.without.join(" and ")}`,
  e.value_usd ? `$${e.value_usd.toFixed(2)} at API prices, covered by your plan` : ""].filter(Boolean).join(" · ");

// Models each signed-in plan offers, read once from the tools themselves. The last pick is kept.
let modelsP;
const plans = () => (modelsP ||= json(["view", "models"]).catch(() => []));
window.reloadPlans = () => { modelsP = null; localStorage.removeItem("view:models"); };
let loadsP; // what a new Claude thread loads that it can start without
const loads = () => (loadsP ||= json(["view", "loads"]).catch(() => null));
const skips = () => (localStorage.getItem("pick:without") || "").split(",").filter(Boolean);
let limits = {}; // tool -> { resets, text } for the plans at their usage limit
const readLimits = async () => { try { limits = await json(["view", "limits"]); } catch {} };
const ACCESS = [["ask", "Ask first", "Review actions that need permission"], ["plan", "Plan", "Reads and proposes; changes nothing"], ["edit", "Edit files", "Changes files in this folder"], ["full", "Full access", "Can run anything, inside or outside the folder"]];
const EFFORTS = { claude: ["low", "medium", "high", "xhigh", "max"], codex: ["low", "medium", "high"], grok: [] };
const cap = (x) => (x === "xhigh" ? "Extra high" : x[0].toUpperCase() + x.slice(1));
const DOWN = `<svg class="dn" viewBox="0 0 10 10"><path d="M2.5 4l2.5 2.5L7.5 4" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const ARROW = `<svg viewBox="0 0 16 16"><path d="M8 13V3.5M3.8 7.6L8 3.4l4.2 4.2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const STOPI = `<svg viewBox="0 0 16 16"><rect x="4.5" y="4.5" width="7" height="7" rx="1.5" fill="currentColor"/></svg>`;

// In a ticket's copy the model comes from the ticket, and a pick is saved on it.
async function fillModels(f, folder = "") {
  const btn = f.querySelector(".mpick"), pop = f.querySelector(".mpop:not(.ppop):not(.pick)");
  if (!btn) return;
  const list = (await plans()).filter((p) => p.signed_in || p.models.some((m) => m.id.includes("/")));
  const rules = (await loads())?.rules;
  const ticket = isCopy(folder) ? await ticketIn(folder).catch(() => null) : null;
  const kept = (t) => JSON.parse(localStorage.getItem(`pick:${t}`) || "{}");
  const draw = () => {
    const tool = f.elements.tool.value, p = list.find((x) => x.tool === tool), model = f.elements.model.value, effort = f.elements.effort.value;
    const m = p?.models.find((x) => x.id === model);
    const acc = f.elements.access.value;
    const fresh = tool === "claude" && !f.dataset.tool, off = fresh ? skips() : []; // a started thread keeps its own
    btn.innerHTML = `${MARK[tool]}<span class="mn">${esc(m ? m.name : model || p?.name || "Model")}</span>${effort ? `<span class="me">${esc(cap(effort))}</span>` : ""}${acc !== "edit" ? `<span class="me ${acc}">${acc === "plan" ? "Plan" : acc === "ask" ? "Ask first" : "Full"}</span>` : ""}${tool === "claude" && f.elements.browser.value ? `<span class="me ${f.elements.browser.value === "on" ? "on" : ""}" title="This thread's Chrome setting">Browser ${f.elements.browser.value}</span>` : ""}${off.length ? `<span class="me" title="Starts without ${off.join(" and ")}">Trimmed</span>` : ""}${DOWN}`;
    btn.title = p ? `${p.name} on your ${p.plan || "plan"}` : "";
    const groups = list.filter((x) => !f.dataset.tool || x.tool === f.dataset.tool);
    const access = f.elements.access.value;
    pop.innerHTML = `<div class="mg">Access</div><div class="effs">${ACCESS.filter(([k]) => tool !== "grok" || k !== "ask").map(([k, n, t]) => `<button type="button" class="ef ${k === access ? "on" : ""}" data-access="${k}" title="${t}">${n}</button>`).join("")}</div>
      <div class="mg">Thinking</div><div class="effs">${["", ...EFFORTS[tool]].map((x) => `<button type="button" class="ef ${x === effort ? "on" : ""}" data-effort="${x}">${x ? cap(x) : "Default"}</button>`).join("")}</div>`
      + (tool === "claude" ? `<div class="mg">Browser</div><div class="effs">${[["", "As in Claude"], ["on", "On"], ["off", "Off"]].map(([k, n]) => `<button type="button" class="ef ${k === f.elements.browser.value ? "on" : ""}" data-browser="${k}" title="As in Claude follows your Claude setting. On sees and controls Chrome with your sign-ins and uses the thread’s permission checks. Off turns Chrome off for this thread.">${n}</button>`).join("")}</div>` : "")
      + (fresh ? `<div class="mg">Thread loads</div><div class="effs">${[["rules", `Personal rules${rules ? ` · ${rules.files} files, ${rules.kb} KB` : ""}`, "Your own rule files in ~/.claude/rules"],
        ["connectors", "All connectors", "Off keeps only Gyoza's two; the project's connectors are dropped too"]].map(([k, n, t]) => `<button type="button" class="ef ${off.includes(k) ? "" : "on"}" data-load="${k}" aria-pressed="${!off.includes(k)}" title="${t}">${n}</button>`).join("")}</div>` : "")
      + groups.map((g) => `<div class="mg">${MARK[g.tool]}${esc(g.name)}<span>${esc(limits[g.tool]?.text.replace(/^\w+: /, "") || cap(g.plan || " "))}</span></div>
      ${g.models.map((x) => `<button type="button" class="mo ${g.tool === tool && x.id === model ? "on" : ""}" data-tool="${g.tool}" data-model="${esc(x.id)}">${esc(x.name)}</button>`).join("")}`).join("")
;
  };
  const set = (tool, model, effort, remember = true) => {
    const ms = list.find((x) => x.tool === tool)?.models || [];
    if (!ticket && !ms.some((x) => x.id === model)) model = ms[0]?.id || "";
    Object.assign(f.elements.tool, { value: tool }); f.elements.model.value = model; f.elements.effort.value = EFFORTS[tool].includes(effort) ? effort : "";
    // A ticket's model is not the person's usual pick, so that one is left as it was.
    if (tool === "grok" && f.elements.access.value === "ask") f.elements.access.value = "edit";
    f.thread.pick = { model, effort: f.elements.effort.value, access: f.elements.access.value };
    if (remember) {
      localStorage.setItem(`pick:${tool}`, JSON.stringify({ model: ticket ? kept(tool).model : model, effort: f.elements.effort.value }));
      if (!f.dataset.tool) localStorage.setItem("pick:last", tool);
    }
    draw();
  };
  const pick = f.thread.pick;
  f.setAccess = (access) => {
    f.thread.pick.access = f.elements.access.value = access;
    localStorage.setItem("pick:access", access);
    draw();
  };
  f.elements.access.value = pick?.access || localStorage.getItem("pick:access") || "edit";
  const start = f.dataset.tool || localStorage.getItem("pick:last") || "claude", k = kept(start);
  const first = f.dataset.tool || (list.some((x) => x.tool === start) ? start : list[0]?.tool || "claude");
  set(first, ticket ? ticketModel(ticket, first) : pick?.model ?? k.model ?? "", pick?.effort ?? k.effort ?? "", false);
  f.lock = (tool) => { f.dataset.tool = tool; draw(); };
  f.redrawPick = draw;
  f.pickTool = (tool) => { const k = kept(tool); set(tool, ticket ? ticketModel(ticket, tool) : k.model || "", k.effort || ""); };
  btn.onclick = (e) => { e.stopPropagation(); pop.hidden = !pop.hidden; if (!pop.hidden) readLimits().then(draw); };
  pop.onclick = (e) => {
    e.stopPropagation();
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.load) { const k = b.dataset.load, off = skips(); localStorage.setItem("pick:without", (off.includes(k) ? off.filter((x) => x !== k) : [...off, k]).join(",")); draw(); return; }
    if ("browser" in b.dataset) { setBrowser(f, b.dataset.browser); draw(); return; }
    if (b.dataset.access) { f.setAccess(b.dataset.access); return; }
    if (b.dataset.tool) {
      set(b.dataset.tool, b.dataset.model, f.elements.effort.value);
      pop.hidden = true;
      if (ticket) {
        ticket.model = b.dataset.model;
        tk("set", { id: ticket.id, fields: { model: ticket.model } }).catch((x) => (btn.title = `The ticket was not updated: ${x}`));
      }
    }
    else set(f.elements.tool.value, f.elements.model.value, b.dataset.effort);
  };
}
document.addEventListener("click", (e) => document.querySelectorAll(".mpop").forEach((x) => {
  if (x.classList.contains("pick") && (x.contains(e.target) || e.target.id === "say")) return;
  x.hidden = true;
}));

// ---------- A thread's name, pin, archive and fork. The chat file is never touched ----------
function threadMenu(b) {
  $("tmenu")?.remove();
  const { more: id, title: name, pinned, archived, cwd } = b.dataset;
  const m = document.createElement("div");
  m.id = "tmenu"; m.className = "mpop";
  m.innerHTML = `<button type="button" class="mo" data-do="rename">Rename</button><button type="button" class="mo" data-do="pinned">${pinned ? "Unpin" : "Pin to top"}</button>`
    + `<button type="button" class="mo" data-do="archived">${archived ? "Bring back" : "Archive"}</button>`
    + `<button type="button" class="mo" data-do="fork">Fork</button>`
    + (cwd && !isCopy(cwd) ? `<button type="button" class="mo" data-do="fork-copy">Fork in a new copy</button>` : "")
    + `<span class="tmsg"></span>`;
  document.body.append(m);
  const r = b.getBoundingClientRect();
  Object.assign(m.style, { position: "fixed", right: "auto", bottom: "auto", width: "240px",
    left: `${Math.max(8, Math.min(r.right - 240, innerWidth - 248))}px`, top: `${Math.min(r.bottom + 4, innerHeight - m.offsetHeight - 8)}px` });
  const save = async (key, value) => {
    try {
      await kf(["thread", id, `${key}=${value === true ? "on" : value || ""}`]);
      data.projects = await th("projects");
      m.remove(); drawSide(); await listChanged({ [key]: value });
    } catch (e) { m.querySelector(".tmsg").textContent = String(e).replace(/^Error: /, ""); }
  };
  m.onclick = (e) => {
    e.stopPropagation();
    const what = e.target.closest("[data-do]")?.dataset.do;
    if (what === "pinned") save(what, !pinned);
    if (what === "archived") save(what, !archived);
    if (what === "fork") { m.remove(); location.hash = `#/fork/${encodeURIComponent(id)}`; return; }
    if (what === "fork-copy") {
      json(["git", "copy", cwd, "fork"]).then((copy) => {
        m.remove(); location.hash = `#/fork/${encodeURIComponent(id)}/copy/${encodeURIComponent(copy.path)}`;
      }).catch((e) => { m.querySelector(".tmsg").textContent = String(e).replace(/^Error: /, "") || "Could not make a copy"; });
      return;
    }
    if (what !== "rename") return;
    m.innerHTML = `<form class="tbox"><input autocomplete="off" aria-label="Thread name" placeholder="Empty for the first message"><button class="act">Save</button></form><span class="tmsg"></span>`;
    const f = m.querySelector("form"), input = f.querySelector("input");
    input.value = name; input.select();
    f.onsubmit = (x) => { x.preventDefault(); const next = input.value.trim(); if (next === name) m.remove(); else save("title", next); };
  };
}
document.addEventListener("click", (e) => {
  const b = e.target.closest?.("[data-more]");
  if (!b) return $("tmenu")?.remove();
  e.preventDefault(); // the button sits inside the row's link
  threadMenu(b);
});
document.addEventListener("keydown", (e) => e.key === "Escape" && $("tmenu")?.remove());
// Browser use follows Claude unless set on or off; the choice is kept by the thread's session id.
function setBrowser(f, on, session = f.dataset.session) {
  if (on === "1") on = "on";
  if (!["on", "off"].includes(on)) on = "";
  f.elements.browser.value = on;
  f.dataset.session = session || "";
  if (session) on ? localStorage.setItem(`browser:${session}`, on) : localStorage.removeItem(`browser:${session}`);
}
// The `@query` or `/query` under the caret, if the trigger starts a word.
function triggerAt(text, caret, mark, atStart) {
  const left = text.slice(0, caret);
  if (atStart) return left.startsWith(mark) && !/\s/.test(left) ? { start: 0, query: left.slice(mark.length) } : null;
  const m = left.match(new RegExp(`(?:^|[\\s])\\${mark}([^\\s]*)$`));
  return m ? { start: caret - m[1].length - 1, query: m[1] } : null;
}
function matchPath(path, query) {
  if (!query) return 0;
  const p = path.toLowerCase(), q = query.toLowerCase(), base = p.slice(p.lastIndexOf("/") + 1);
  if (base === q) return 0;
  if (base.startsWith(q)) return 1;
  if (base.includes(q)) return 2;
  if (p.includes(q)) return 3;
  let i = 0;
  for (const c of base) if (i < q.length && c === q[i]) i++;
  return i === q.length ? 4 : null;
}
function rankItems(items, query, limit = 40) {
  const ranked = items.map((it) => ({ it, s: matchPath(it.path, query) })).filter((x) => x.s !== null);
  const close = ranked.some((x) => x.s < 4) ? ranked.filter((x) => x.s < 4) : ranked;
  return close.sort((a, b) => a.s - b.s || a.it.path.length - b.it.path.length || a.it.path.localeCompare(b.it.path))
    .slice(0, limit).map((x) => x.it);
}
// Draws a filtered popup list. The caller handles keys and picking.
function drawAutocomplete(pop, items, index, empty, problem) {
  pop.hidden = false;
  pop.innerHTML = problem ? `<div class="mg">${esc(problem)}</div>`
    : !items.length ? `<div class="mg">${esc(empty)}</div>`
      : items.map((it, n) => `<button type="button" class="mo${n === index ? " on" : ""}" data-i="${n}">${esc(it.path)}${it.dir ? "/" : ""}</button>`).join("");
  const on = pop.querySelector(".mo.on");
  if (on) {
    const br = pop.getBoundingClientRect(), ir = on.getBoundingClientRect();
    if (ir.top < br.top) pop.scrollTop -= br.top - ir.top;
    else if (ir.bottom > br.bottom) pop.scrollTop += ir.bottom - br.bottom;
  }
}

function composer(pick, tool = "") {
  return `<form class="composer" id="composer" data-tool="${tool}"><textarea id="say" rows="1" placeholder="${pick ? "Ask anything" : "Reply"}"></textarea>
    <input type="hidden" name="tool" value="${tool || "claude"}"><input type="hidden" name="model"><input type="hidden" name="effort"><input type="hidden" name="access" value="edit"><input type="hidden" name="browser">
    <div class="atts" hidden></div>
    <div class="crow"><span></span><button type="button" class="attach" aria-label="Attach files" title="Attach files (or drop them here)">${CLIP}</button><button type="button" class="mpick" aria-label="Model"></button>
    <button class="send" id="send" aria-label="Send">${ARROW}</button></div><div class="mpop" hidden></div><div class="mpop pick" hidden></div></form>`;
}

// When a thread finishes while the person is in another app or on another page, Gyoza says so.
async function doneNotice(title, body) {
  const n = window.__TAURI__?.core;
  if (!n) return;
  try {
    let ok = await n.invoke("plugin:notification|is_permission_granted");
    if (!ok) ok = (await n.invoke("plugin:notification|request_permission")) === "granted";
    if (ok) await n.invoke("plugin:notification|notify", { options: { title, body } });
  } catch {}
}
function showRequest(run, e, box) {
  const panel = document.createElement("fieldset");
  panel.className = "sysnote prompt";
  const key = e.token || e.id;
  run.panels.set(key, panel);
  const reply = async (message) => {
    panel.disabled = true;
    try {
      if (e.token) await kf(["tickets", "reply", run.folder], JSON.stringify({ id: e.id, token: e.token, ...message }));
      else await window.__TAURI__.core.invoke("reply", { id: run.id, message: { id: e.id, ...message } });
      run.panels.delete(key);
      panel.remove();
    } catch (err) { panel.disabled = false; panel.append(String(err)); }
  };
  const button = (label, click) => {
    const b = document.createElement("button");
    b.type = "button"; b.className = "act"; b.textContent = label; b.onclick = click;
    panel.append(b);
  };
  if (e.t === "approval") {
    panel.innerHTML = `<b>${esc(e.name)}</b><pre>${esc(e.text)}</pre>`;
    button("Allow once", () => reply({ decision: "once" }));
    button("Allow for this thread", () => reply({ decision: "thread" }));
    button("Deny", () => reply({ decision: "deny" }));
  }
  if (e.t === "question") {
    const fields = e.questions.map((q) => {
      const input = document.createElement("input");
      input.type = q.secret ? "password" : "text";
      input.placeholder = "Type an answer";
      panel.insertAdjacentHTML("beforeend", `<p>${esc(q.text)}</p>`);
      for (const o of q.options) button([o.label, o.description].filter(Boolean).join(" · "), () => {
        const values = input.value.split(", ").filter(Boolean);
        input.value = !q.multi ? o.label : (values.includes(o.label) ? values.filter(x => x !== o.label) : [...values, o.label]).join(", ");
      });
      panel.append(input);
      return [q.id, input];
    });
    button("Send answer", () => {
      const empty = fields.find(([, input]) => !input.value.trim());
      if (empty) return empty[1].focus();
      reply({ answers: Object.fromEntries(fields.map(([id, input]) => [id, input.value])) });
    });
  }
  if (e.token) button("Stop", () => reply({ stop: true }));
  if ($("composer")?.thread?.run === run) $("composer").before(panel);
  else box.append(panel);
}

function stream(tool, folder, text, resume, box, f, fork) {
  const { thread } = f, { run, pick } = thread;
  run.box = box;
  const who = tool === "grok" ? "Grok Build" : tool === "codex" ? "Codex" : "Claude", planned = pick.access === "plan";
  const sending = f.sending, files = sending.filter((p) => !isPic(p));
  box.insertAdjacentHTML("beforeend", `<section><div class="msg"><div>${esc(text)}${thumbs(sending.filter(isPic))}${files.length ? `<div class="atts sent">${files.map((p) => `<span class="att">${esc(p.split("/").pop())}</span>`).join("")}</div>` : ""}</div></div>
    <div class="reply">
    <details class="worked live" open><summary>${CHEV}<span class="wl">Working</span></summary><div class="calls"></div></details>
    <div class="out"></div><div class="foot"></div></div></section>`);
  const s = box.lastElementChild, fold = s.querySelector(".worked"), calls = s.querySelector(".calls"), out = s.querySelector(".out"), wl = s.querySelector(".wl");
  const follow = () => { if (box.isConnected && main.scrollHeight - main.scrollTop - main.clientHeight < 240) main.scrollTop = main.scrollHeight; };
  const steps = [], t0 = Date.now();
  let said = "", partial = "";
  // A text followed by more work moves into the fold.
  const park = () => { if (said) calls.insertAdjacentHTML("beforeend", `<div class="note-r">${md(said, folder)}</div>`); said = ""; out.innerHTML = ""; };
  const draw = () => { calls.innerHTML = stepsHtml(steps, folder); wl.textContent = workLabel(steps, 0, true); };
  const into = (e, step) => {
    const parent = e.parent_tool_use_id && findCall(steps, e.parent_tool_use_id);
    (parent ? (parent.steps ||= []) : steps).push(step);
  };
  follow();
  return (async () => {
    let result;
    const ch = new window.__TAURI__.core.Channel();
    ch.onmessage = (line) => {
      let e;
      try { e = JSON.parse(line); } catch { return; }
      e.images?.forEach((p) => pics.delete(p)); // the file was just written, so an older picture of it is out of date
      if (e.t === "question" || e.t === "approval") showRequest(run, e, s);
      else if (e.t === "resolved") { run.panels.get(e.id)?.remove(); run.panels.delete(e.id); }
      else if (e.t === "knowledge") {
        const k = e.text.match(/skills: (.*)$/), count = k && k[1] !== "none" ? k[1].split(", ").length : 0;
        const ok = e.text.startsWith("Updated");
        fold.insertAdjacentHTML("beforebegin", `<div class="kn" title="${esc(e.text)}"><span class="s ${ok ? "ok" : ""}"></span>${ok ? `Started with what Gyoza knows${count ? `: ${count} skill${count === 1 ? "" : "s"} and your standing notes` : ""}` : esc(e.text)}</div>`);
      } else if (e.t === "session") {
        if (e.id && (!resume || fork)) {
          threadStates.set(e.id, thread);
          setBrowser(f, f.elements.browser.value, e.id);
          th("projects").then((projects) => {
            const chat = projects.flatMap((p) => p.chats).find((c) => sessionOf(c.id) === e.id);
            if (chat && box.isConnected) history.replaceState(null, "", `#/chat/${encodeURIComponent(chat.id)}`);
          }).catch(() => {});
        }
      } else if (e.t === "setup") {
        const step = { t: "setup", text: e.text };
        into(e, step);
        draw();
      } else if (e.t === "tool") {
        if (!e.parent_tool_use_id) park();
        into(e, { t: "tool", id: e.id, name: e.name, input: e.input, images: e.images, steps: [] });
        draw();
      } else if (e.t === "output") {
        const step = findCall(steps, e.id) || [...steps].reverse().find((s) => s.t === "tool");
        if (step) {
          Object.assign(step, { out: e.text, error: e.error, images: [...(step.images || []), ...(e.images || [])] });
          draw();
        }
      } else if (e.t === "steered") {
        fold.insertAdjacentHTML("beforebegin", `<div class="msg">${esc(e.text)}</div>`);
      } else if (e.t === "delta") {
        if (!partial) park();
        partial += e.text;
        out.textContent = partial;
      } else if (e.t === "text") {
        if (e.parent_tool_use_id) {
          into(e, { t: "text", text: e.text, images: e.images });
          draw();
        } else {
          park();
          partial = "";
          said = e.text;
          out.innerHTML = md(said, folder) + thumbs(e.images);
        }
      } else if (e.t === "error" || e.t === "limit") {
        out.insertAdjacentHTML("beforeend", `<div class="err">${esc(e.text)}</div>`);
      } else if (e.t === "done") {
        run.panels.forEach(panel => panel.remove());
        run.panels.clear();
        const ms = e.ms || Date.now() - t0;
        fold.classList.remove("live");
        if (calls.innerHTML) { wl.textContent = workLabel(steps, ms); fold.open = false; } else fold.hidden = true;
        s.querySelector(".foot").innerHTML = esc(footer({ ...e, ms, model: e.model || pick.model || "" })) + TEACH;
        if (said) {
          out.insertAdjacentHTML("afterend", `<div class="reply-act"><button type="button" class="copy reply-copy">Copy</button></div>`);
          s.querySelector(".reply-copy").onclick = (x) => copyReply(said, x.currentTarget);
        }
        if (box.isConnected && !$("changes").hidden) showChanges(folder);
        // A plan made in Plan mode can be carried out with one click: the thread switches to Edit files.
        if (planned && e.ok !== false) {
          s.querySelector(".foot").insertAdjacentHTML("beforebegin", `<button type="button" class="act runplan">Run this plan</button>`);
          s.querySelector(".runplan").onclick = (x) => {
            if (thread.run) return;
            f.setAccess("edit");
            x.target.remove();
            $("say").value = "Go ahead and carry out the plan.";
            f.requestSubmit();
          };
        }
        // Long runs only, and only when the person isn't looking at this thread.
        if (ms > 15000 && (!document.hasFocus() || !box.isConnected))
          doneNotice(`${who} ${e.ok === false ? "stopped" : "finished"}`, `${folder.split("/").filter(Boolean).pop()}: ${text.slice(0, 90)}`);
        result = e;
      }
      follow();
    };
    const { model, effort, access } = pick;
    const without = resume ? "" : skips().join(",");
    // Snapshot the folder first, so this turn can be undone with "Rewind to here".
    const cp = await json(["git", "checkpoint", folder]).catch(() => ({}));

    try {
      if (cp.id) s.querySelector(".msg").insertAdjacentHTML("beforeend", `<button type="button" class="rewind" data-folder="${esc(folder)}" data-id="${cp.id}">Rewind to here</button>`);
      if (!run.stopping) await window.__TAURI__.core.invoke("chat", { args: ["--live", ...(f.through ? ["--through", f.through] : []), ...(resume ? ["--resume", resume] : []), ...(fork ? ["--fork"] : []), ...(model ? ["--model", model] : []), ...(effort ? ["--effort", effort] : []), ...(access !== "edit" ? ["--access", access] : []), ...(without ? ["--without", without] : []), ...(tool === "claude" && f.elements.browser.value ? ["--browser", f.elements.browser.value] : []), ...sending.flatMap((p) => ["--attach", p]), "--", tool, folder, text], id: run.id, onEvent: ch });
    } catch (err) { out.insertAdjacentHTML("beforeend", `<div class="err">${esc(err)}</div>`); }
    if (!result) ch.onmessage(JSON.stringify({ t: "done", ok: false }));
    if (result?.chat) {
      const saved = await th("read", { id: result.chat, since: 0 }).catch(() => null);
      const index = saved?.turns.findIndex(t => Date.parse(t.time) >= t0 && t.request.startsWith(text)) ?? -1;
      if (index >= 0) {
        if (cp.id) {
          try { localStorage.setItem(`checkpoint:${result.chat}:${saved.turns[index].time}:${folder}`, cp.id); }
          catch { s.querySelector(".foot").append(" The checkpoint could not be saved for reopening."); }
        }
        if (tool !== "grok" && (!index || saved.turns[index].through)) {
          const edit = document.createElement("button");
          edit.type = "button"; edit.className = "copy"; edit.textContent = "Edit and resend";
          edit.onclick = () => {
            if (!thread.run) editMessage(edit, result.chat, folder, saved.turns[index], index);
          };
          s.querySelector(".msg").append(edit);
        }
      }
    }
    return result;
  })();
}

// Wires the message box: Enter sends, Shift+Enter adds a line. `go(text, tool)` does the sending.
function wire(go, folder = "") {
  const f = $("composer"), t = $("say"), b = $("send");
  const session = f.dataset.session;
  const thread = f.thread = threadStates.get(session) || { draft: "", queue: [], attached: [], run: null };
  if (session) threadStates.set(session, thread);
  thread.run?.panels.forEach(panel => f.before(panel));
  const here = () => (typeof folder === "function" ? folder() : folder);
  f.ready = fillModels(f, here());
  const grow = () => { t.style.height = "auto"; t.style.height = Math.min(t.scrollHeight, 220) + "px"; };
  t.value = thread.draft; grow();
  // `@` lists files in the project; the same popup can later serve a `/` command menu.
  const pop = f.querySelector(".mpop.pick");
  let items = [], hits = [], pick = 0, dismissed = false, listed = "", listing = null;
  const mention = () => triggerAt(t.value, t.selectionStart ?? t.value.length, "@");
  const closePick = () => { pop.hidden = true; };
  const placePick = () => {
    const r = f.getBoundingClientRect();
    const below = !(r.top > 280 && innerHeight - r.bottom < 280);
    pop.classList.toggle("below", below);
    pop.style.maxHeight = `${Math.max(96, Math.min(240, (below ? innerHeight - r.bottom : r.top) - 16))}px`;
  };
  const showPick = async () => {
    const hit = mention(), path = here();
    if (!hit || dismissed) return closePick();
    placePick();
    if (!path) {
      if (typeof folder !== "function" && !folder) return closePick();
      drawAutocomplete(pop, [], 0, "", "Pick a project to point at a file.");
      return;
    }
    if (listed !== path) {
      listed = path; items = [];
      listing = json(["view", "files", path]).then((d) => { if (listed === path) items = d.items || []; }).catch(() => { listed = ""; throw 0; });
    }
    hits = [];
    drawAutocomplete(pop, [], 0, "", "Looking through the folder…");
    try { await listing; } catch { drawAutocomplete(pop, [], 0, "", "Could not list files in this folder."); return; }
    if (!mention() || dismissed) return closePick();
    hits = rankItems(items, mention().query); pick = Math.min(pick, Math.max(0, hits.length - 1));
    drawAutocomplete(pop, hits, pick, "No files match.");
  };
  const takePick = (it) => {
    const hit = mention();
    if (!hit || !it) return;
    const token = `@${it.path}${it.dir ? "/" : ""}`, caret = t.selectionStart ?? t.value.length;
    t.value = `${t.value.slice(0, hit.start)}${token}${it.dir ? "" : " "}${t.value.slice(caret)}`;
    const at = hit.start + token.length + (it.dir ? 0 : 1);
    t.setSelectionRange(at, at); thread.draft = t.value; grow();
    if (!it.dir) f.addFiles?.([`${here().replace(/\/$/, "")}/${it.path}`]);
    pick = 0; dismissed = false; showPick();
  };
  pop.onmousedown = (e) => e.preventDefault();
  pop.onclick = (e) => { const b = e.target.closest(".mo"); if (b) takePick(hits[+b.dataset.i]); };
  t.oninput = () => { thread.draft = t.value; grow(); pick = 0; dismissed = false; showPick(); };
  // Messages written while the agent works wait in a queue and go out in order when it finishes.
  const { queue } = thread;
  f.insertAdjacentHTML("afterbegin", `<div class="queue" hidden></div>`);
  const qbox = f.querySelector(".queue");
  const steer = document.createElement("button");
  steer.type = "button"; steer.className = "act"; steer.textContent = "Steer now";
  b.before(steer);
  steer.onclick = async () => {
    const text = t.value.trim();
    if (!text || !thread.run || f.attached.length) return;
    try {
      await window.__TAURI__.core.invoke("reply", { id: thread.run.id, message: { steer: text } });
      if (t.value.trim() === text) { thread.draft = t.value = ""; grow(); }
    } catch (err) { qbox.hidden = false; qbox.textContent = String(err); }
  };
  const drawQueue = f.drawRun = () => {
    steer.hidden = !thread.run || f.elements.tool.value === "grok";
    steer.title = "Change course now. Enter queues a message for later.";
    b.classList.toggle("stop", !!thread.run);
    b.innerHTML = thread.run ? STOPI : ARROW;
    b.title = b.ariaLabel = thread.run ? "Stop" : "Send";
    b.disabled = !!thread.run?.stopping;
    qbox.hidden = !queue.length;
    qbox.innerHTML = queue.map((q, i) => `<div class="qi"><span class="ql">Next</span><span class="qt">${esc(q.text)}</span><button type="button" data-i="${i}" aria-label="Remove">×</button></div>`).join("");
  };
  drawQueue();
  qbox.onclick = (e) => { const x = e.target.closest("button"); if (x) { queue.splice(+x.dataset.i, 1); drawQueue(); } };
  t.onkeydown = (e) => {
    if (!pop.hidden) {
      if (e.key === "Escape") { e.preventDefault(); dismissed = true; closePick(); return; }
      if (e.key === "ArrowDown") { e.preventDefault(); pick = hits.length ? (pick + 1) % hits.length : 0; drawAutocomplete(pop, hits, pick, "No files match."); return; }
      if (e.key === "ArrowUp") { e.preventDefault(); pick = hits.length ? (pick - 1 + hits.length) % hits.length : 0; drawAutocomplete(pop, hits, pick, "No files match."); return; }
      if ((e.key === "Enter" || e.key === "Tab") && hits[pick]) { e.preventDefault(); takePick(hits[pick]); return; }
    }
    if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
    e.preventDefault();
    send();
  };
  t.onclick = t.onkeyup = () => showPick();
  if (here()) { listed = here(); listing = json(["view", "files", listed]).then((d) => { items = d.items || []; }).catch(() => { listed = ""; }); }
  // Files to send with the next message: picked with the clip, dropped on the window, or pasted.
  f.attached = thread.attached;
  const abox = f.querySelector(".atts");
  const drawAtts = () => {
    abox.hidden = !f.attached.length;
    abox.innerHTML = f.attached.map((p, i) => `<span class="att">${esc(p.split("/").pop())}<button type="button" data-i="${i}" aria-label="Remove">×</button></span>`).join("");
  };
  drawAtts();
  f.addFiles = (paths) => { for (const p of paths || []) if (!f.attached.includes(p)) f.attached.push(p); drawAtts(); t.focus(); };
  abox.onclick = (e) => { const x = e.target.closest("button"); if (x) { f.attached.splice(+x.dataset.i, 1); drawAtts(); } };
  // A pasted image is saved as a PNG and attached; pasted text is left to the browser.
  const attachImage = async (file) => {
    try {
      const bmp = await createImageBitmap(file), c = document.createElement("canvas");
      c.width = bmp.width; c.height = bmp.height;
      c.getContext("2d").drawImage(bmp, 0, 0);
      f.addFiles([JSON.parse(await kf(["attach-image"], c.toDataURL("image/png").split(",")[1])).path]);
      return true;
    } catch {
      abox.hidden = false;
      abox.insertAdjacentHTML("beforeend", `<span class="att">Could not add the image</span>`);
      return false;
    }
  };
  t.onpaste = (e) => {
    const images = [...e.clipboardData.files].filter((x) => x.type.startsWith("image/"));
    if (!images.length || e.clipboardData.getData("text/plain")) return;
    e.preventDefault();
    const saving = (f.saving = Promise.all([f.saving, ...images.map(attachImage)]).then((ok) => !ok.includes(false))
      .finally(() => { if (f.saving === saving) f.saving = null; }));
  };
  const clip = f.querySelector(".attach");
  if (clip) clip.onclick = async () => {
    try { const got = await window.__TAURI__.core.invoke("plugin:dialog|open", { options: { multiple: true } }); f.addFiles(Array.isArray(got) ? got : got ? [got] : []); } catch {}
  };
  const redraw = () => { const shown = $("composer"); if (shown?.thread === thread) shown.drawRun(); };
  const send = async () => {
    if (f.saving && !(await f.saving)) return;
    const text = t.value.trim();
    if (!text) return;
    const message = { text, files: f.attached.splice(0) };
    thread.draft = t.value = ""; grow(); drawAtts();
    if (thread.run) { queue.push(message); redraw(); return; }
    let next = message;
    while (next) {
      const run = thread.run = { id: crypto.randomUUID(), panels: new Map() };
      redraw();
      try {
        await f.ready;
        f.sending = next.files;
        if (!run.stopping && (folder || f.isConnected)) await go(next.text, f.elements.tool.value, f);
      } finally { thread.run = null; redraw(); }
      next = folder || f.isConnected ? queue.shift() : null;
    }
    if (f.isConnected) t.focus();
  };
  f.onsubmit = (e) => {
    e.preventDefault();
    const run = thread.run;
    if (!run || e.submitter !== b) return send();
    if (run.stopping) return;
    run.stopping = true; redraw();
    // A click can arrive before the backend has registered the process.
    const stop = async () => {
      if (thread.run !== run) return;
      try { await window.__TAURI__.core.invoke("stop", { id: run.id }); setTimeout(stop, 500); }
      catch { run.stopping = false; redraw(); }
    };
    stop();
  };
  t.focus();
}

// A new chat in a folder: streams in place, then becomes a normal chat that can be continued.
function startChat(folder, name) {
  crumb(esc(name), "New thread");
  acts(folder);
  page(`<h1>${esc(name)}</h1><div class="path" style="margin-top:6px">${esc(folder.replace(/^\/Users\/[^/]+/, "~"))}</div>
    <div id="turns" class="fresh"></div>${composer(true)}`);
  let tool = "", resume = "", own = !isCopy(folder) && localStorage.getItem("ownCopy") === "1", from = "";
  // A thread can work in its own copy of the repo, so agents in other threads don't clash with it.
  const sw = $("composer").querySelector(".crow > span");
  if (!isCopy(folder)) {
    sw.outerHTML = `<button type="button" class="owncopy ${own ? "on" : ""}" id="owncopy" title="Work in a separate copy of the repo on its own branch">${BRANCH}<span>Own copy</span></button>`
      + `<select class="ownfrom" id="ownfrom" hidden aria-label="Start the copy from"></select>`;
    const pick = $("ownfrom");
    const showFrom = async () => {
      pick.hidden = !own;
      if (!own || pick.options.length) return;
      const listed = await json(["git", "branches", folder]).catch(() => ({ branches: [], current: "" }));
      from = listed.current;  // empty with no branch checked out: the copy starts from the current commit
      pick.innerHTML = (from ? "" : `<option value="">Current commit</option>`)
        + listed.branches.map((b) => `<option value="${esc(b)}"${b === from ? " selected" : ""}>${esc(b)}</option>`).join("");
    };
    $("owncopy").onclick = () => { own = !own; localStorage.setItem("ownCopy", own ? "1" : "0"); $("owncopy").classList.toggle("on", own); showFrom(); };
    pick.onchange = () => { from = pick.value; };
    showFrom();
  }
  const box = $("turns");
  wire(async (text, picked, f) => {
    tool = tool || picked || "claude";
    if (box.isConnected) $("tickets")?.remove();
    resume ||= f.dataset.session;
    if (!resume && own) {
      try {
        const c = await json(["git", "copy", folder, text.slice(0, 40), ...(from ? ["--from", from] : [])]);
        folder = c.path; if (box.isConnected) acts(folder);
        box.insertAdjacentHTML("beforeend", `<div class="sysnote">${BRANCH} Working in its own copy on <b>${esc(c.branch)}</b>, from ${esc(c.base)}</div>`);
        if (c.setup) box.insertAdjacentHTML("beforeend", `<div class="sysnote">${esc(c.setup)}</div>`);
      } catch (err) {
        box.insertAdjacentHTML("beforeend", `<div class="sysnote err">${esc(String(err).replace(/^Error: /, ""))}</div>`);
        const say = f.querySelector("textarea");
        if (say) { say.value = text; say.dispatchEvent(new Event("input")); }
        return;
      }
    }
    if (!resume) { f.lock?.(tool); f.querySelector("textarea").placeholder = "Reply"; f.querySelector(".owncopy")?.setAttribute("disabled", ""); f.querySelector(".ownfrom")?.setAttribute("disabled", ""); }
    const e = await runTurn(tool, folder, text, resume, box, f);
    if (e.chat) {
      resume = sessionOf(e.chat);
      threadStates.set(resume, f.thread);
      if (box.isConnected) history.replaceState(null, "", `#/chat/${encodeURIComponent(e.chat)}`);
      loadSide();
    }
  }, folder);
}

function newProject() {
  crumb("Projects", "New project");
  page(ptop("projects add", "New project", "A folder on this Mac, or a GitHub repo to copy here.") + `
    <form class="new" id="new"><label>Folder or GitHub link<input name="where" placeholder="~/Projects/app  or  https://github.com/you/repo" required autocomplete="off"></label>
      <div><button class="pill">Open</button></div><div class="err" id="err"></div></form>`);
  $("new").onsubmit = async (ev) => {
    ev.preventDefault();
    const btn = ev.target.querySelector("button");
    btn.disabled = true; btn.textContent = "Opening";
    let p;
    try {
      p = await json(["project", "add", new FormData(ev.target).get("where").trim()]);
      data.projects = await th("projects");
    }
    catch (e) { $("err").textContent = String(e).slice(0, 300); btn.disabled = false; btn.textContent = "Open"; return; }
    const i = data.projects.findIndex((project) => project.path === p.path);
    location.hash = i >= 0 ? `#/projects/${i}` : `#/folder/${encodeURIComponent(p.path)}`;
  };
}

// ---------- Changes: what the folder's branch adds, beside the thread ----------
function noActs() { $("acts").innerHTML = ""; $("changes").hidden = true; main.parentElement.classList.remove("split"); }
// The side pane shows either the folder's changes or its run pane.
function acts(folder) {
  $("acts").innerHTML = `<button class="act" id="act-run">Run</button><button class="act" id="act-changes">Changes</button>`;
  const c = $("changes");
  const mark = () => {
    $("act-changes").classList.toggle("on", !c.hidden && c.dataset.mode !== "run");
    $("act-run").classList.toggle("on", !c.hidden && c.dataset.mode === "run");
  };
  const open = (mode) => {
    const same = !c.hidden && (c.dataset.mode || "changes") === mode;
    c.hidden = same; c.dataset.mode = mode;
    main.parentElement.classList.toggle("split", !c.hidden);
    mark();
    if (!c.hidden) (mode === "run" ? showRun : showChanges)(folder);
  };
  $("act-changes").onclick = () => open("changes");
  $("act-run").onclick = () => open("run");
  mark();
  if (!c.hidden) (c.dataset.mode === "run" ? showRun : showChanges)(folder);
}

// ---------- Run: the project's own commands, with output the agent can be handed ----------
const runs = {};  // folder -> { id, cmd, lines, code, ms }, kept while you move between pages
async function showRun(folder) {
  const c = $("changes");
  if (c.hidden || c.dataset.mode !== "run") return;
  const r = runs[folder], recent = JSON.parse(localStorage.getItem(`runs:${folder}`) || "[]");
  const list = c.dataset.scriptsFor === folder ? JSON.parse(c.dataset.scripts || "[]") : null;
  c.innerHTML = `<div class="ch-head">Run<span>${esc(folder.split("/").filter(Boolean).pop())}</span></div>
    <form class="run-cmd" id="run-form"><input name="cmd" placeholder="Any command, e.g. npm test" autocomplete="off" value="${esc(r && r.code == null ? r.cmd : "")}"><button class="act">${r && r.code == null ? "Stop" : "Run"}</button></form>
    <div class="run-list">${list ? [...recent.map((x) => ({ name: x, cmd: x })), ...list.filter((x) => !recent.includes(x.cmd))].slice(0, 14)
      .map((x) => `<button type="button" class="chip" data-cmd="${esc(x.cmd)}" title="${esc(x.cmd)}">${esc(x.name)}</button>`).join("") : BUN}</div>
    ${r ? `<div class="run-state">${esc(r.cmd)} · ${r.code == null ? "running" : r.code === 0 ? `done in ${dur(r.ms)}` : r.code < 0 ? `stopped after ${dur(r.ms)}` : `exit ${r.code} after ${dur(r.ms)}`}
      ${r.code != null && r.lines.length && $("say") ? `<button type="button" class="act" id="run-send">Send output to the agent</button>` : ""}</div>
      <pre class="run-out" id="run-out">${esc(r.lines.slice(-800).join("\n"))}</pre>` : `<div class="side-empty">Pick a command or type one. Output shows here.</div>`}`;
  const out = $("run-out");
  if (out) out.scrollTop = out.scrollHeight;
  if (!list) json(["scripts", folder]).catch(() => []).then((x) => { c.dataset.scriptsFor = folder; c.dataset.scripts = JSON.stringify(x); showRun(folder); });
  const start = (cmd) => {
    cmd = cmd.trim();
    if (!cmd || (runs[folder] && runs[folder].code == null)) return;
    localStorage.setItem(`runs:${folder}`, JSON.stringify([cmd, ...recent.filter((x) => x !== cmd)].slice(0, 6)));
    const run = (runs[folder] = { id: crypto.randomUUID(), cmd, lines: [], code: null, ms: 0 });
    const ch = new window.__TAURI__.core.Channel();
    let queued = false;
    ch.onmessage = (line) => {
      let e;
      try { e = JSON.parse(line); } catch { return; }
      if (e.t === "out") run.lines.push(e.text);
      if (e.t === "done") Object.assign(run, { code: e.code, ms: e.ms });
      const o = $("run-out");
      if (e.t === "out" && o && runs[folder] === run) { o.textContent += (o.textContent ? "\n" : "") + e.text; if (o.scrollHeight - o.scrollTop - o.clientHeight < 200) o.scrollTop = o.scrollHeight; }
      else if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; showRun(folder); }); }
    };
    window.__TAURI__.core.invoke("exec", { args: [folder, cmd], id: run.id, onEvent: ch })
      .catch((err) => { run.lines.push(String(err)); run.code ??= -1; showRun(folder); });
    showRun(folder);
  };
  $("run-form").onsubmit = (e) => {
    e.preventDefault();
    const now = runs[folder];
    if (now && now.code == null) return window.__TAURI__.core.invoke("stop", { id: now.id });
    start(e.target.elements.cmd.value);
  };
  c.querySelectorAll(".run-list .chip").forEach((b) => (b.onclick = () => start(b.dataset.cmd)));
  if ($("run-send")) $("run-send").onclick = () => {
    const say = $("say");
    say.value = `I ran \`${r.cmd}\` and it ${r.code === 0 ? "finished" : `exited with code ${r.code}`}. Output (last lines):\n\`\`\`\n${r.lines.slice(-120).join("\n").slice(-12000)}\n\`\`\`\n${r.code === 0 ? "" : "Please fix it."}`;
    say.dispatchEvent(new Event("input"));
    say.focus();
  };
}

async function showChanges(folder) {
  const c = $("changes");
  if (c.dataset.mode === "run") return showRun(folder);
  c.innerHTML = BUN;
  c.dataset.folder = folder;
  const moved = () => c.dataset.folder !== folder || c.dataset.mode === "run"; // the pane shows something else by now
  let d;
  try { d = await json(["view", "changes", folder]); } catch (e) { if (!moved()) c.innerHTML = `<p class="none">Could not read changes: ${esc(e)}</p>`; return; }
  if (moved()) return;
  d.commits ||= []; d.conflicts ||= []; // an older engine does not send them
  if (!d.git) { c.innerHTML = `<div class="ch-head">Changes</div><p class="none">This folder is not a git repo, so there is nothing to compare.</p>`; return; }
  if (!d.files.length && !d.commits.length) { c.innerHTML = `<div class="ch-head">Changes<span>${esc(d.branch)}</span></div><p class="none">${d.base ? `No changes on this branch since it left ${esc(d.base)}.` : "No changes since the last commit."}</p>${finishBar(folder, d)}<div class="ch-err" id="ch-err"></div>`; wireFinish(folder, d); return; }
  const pending = new Set(d.files.filter((x) => !x.committed).map((x) => x.path));
  const files = d.diff.split(/^(?=diff --git )/m).filter(Boolean).map((chunk) => {
    const name = (chunk.match(/^rename to (.+)$/m) || chunk.match(/^\+\+\+ b\/([^\t\n]+)/m) || chunk.match(/^diff --git a\/(.+?) b\//) || [, "file"])[1].replace(/^dev\/null$/, "");
    const add = (chunk.match(/^\+(?!\+\+)/gm) || []).length, del = (chunk.match(/^-(?!--)/gm) || []).length;
    let ln = 0;  // the line number in the new file, from each hunk header
    const body = chunk.split("\n").filter((l) => !/^(diff --git|index |--- |\+\+\+ |new file mode|deleted file mode)/.test(l))
      .map((l) => {
        if (l.startsWith("@@")) { ln = +(l.match(/\+(\d+)/) || [, 1])[1] - 1; return `<div class="h">${esc(l)}</div>`; }
        const at = l.startsWith("-") ? ln : ++ln;
        return `<div class="${l.startsWith("+") ? "a" : l.startsWith("-") ? "d" : ""}" data-file="${esc(name)}" data-line="${at}">${esc(l) || " "}</div>`;
      }).join("");
    const label = /^deleted file mode /m.test(chunk) ? esc(name) : fileLink(folder, name);
    return `<details class="cf" open><summary>${CHEV}<span class="f">${label}</span><span class="n"><b>+${add}</b> <i>−${del}</i></span>${pending.has(name) ? `<button class="undo" data-path="${esc(name)}" title="Put this file back as it is in the last commit">Undo</button>` : ""}</summary><div class="diff">${body}</div></details>`;
  });
  const commits = d.commits.length ? `<details class="cf" open><summary>${CHEV}<span class="f">${plural(d.commits.length, "commit")} since ${esc(d.base)}</span></summary><div class="diff">${d.commits.map((x) => `<div>${esc(x.id)} ${esc(x.title)}</div>`).join("")}</div></details>` : "";
  c.innerHTML = `<div class="ch-head">Changes<span>${esc(d.branch)} · ${d.files.length} file${d.files.length === 1 ? "" : "s"}</span><button class="act" id="ch-send" hidden></button><button class="act" id="ch-re">Refresh</button></div>
    ${d.conflicts.length ? conflictBox(`Conflicts with ${d.into || "the other branch"}. Resolve them here, then commit.`, d.conflicts, $("say") ? `<button class="act" id="ch-ask">Ask the agent to resolve</button>` : "") : ""}
    ${pending.size ? `<form class="ch-do" id="ch-do"><input name="msg" placeholder="Commit message" autocomplete="off"><button class="act" name="go" value="commit">Commit</button></form>` : finishBar(folder, d)}
    <div class="ch-err" id="ch-err"></div>${commits}${files.join("")}${d.cut ? `<p class="none">Diff cut short; open the folder to see the rest.</p>` : ""}`;
  wireChanges(folder, d);
}
// After a commit the pane offers the next step: a pull request, or merging a thread's copy back.
function finishBar(folder, d) {
  const bits = [d.remote ? `<button class="act" id="ch-pr">Open pull request</button>` : "",
    d.copy ? `<button class="act" id="ch-merge">Merge into the project</button>` : ""].join("");
  return bits ? `<div class="ch-do">${bits}</div>` : "";
}
// The files a merge stopped on, with the next step.
const conflictBox = (text, files, action) => `<div id="ch-conf"><p class="none">${esc(text)}</p><div class="diff">${files.map((f) => `<div class="d">${esc(f)}</div>`).join("")}</div>${action ? `<div class="ch-do">${action}</div>` : ""}</div>`;
// Notes on diff lines: click a line, write what to change, then send every note to the agent at once.
const notes = [];
function drawNotes() {
  const b = $("ch-send");
  if (!b) return;
  b.hidden = !notes.length || !$("say");
  b.textContent = `Send ${plural(notes.length, "note")} to the agent`;
}
function wireNotes() {
  const c = $("changes");
  c.querySelectorAll(".diff > div[data-line]").forEach((row) => (row.onclick = () => {
    if (row.nextElementSibling?.classList.contains("lnote")) return row.nextElementSibling.querySelector("input")?.focus();
    row.insertAdjacentHTML("afterend", `<form class="lnote"><input placeholder="What should change here?" autocomplete="off"></form>`);
    const f = row.nextElementSibling, inp = f.querySelector("input");
    inp.focus();
    inp.onkeydown = (e) => { if (e.key === "Escape") f.remove(); };
    f.onsubmit = (e) => {
      e.preventDefault();
      const text = inp.value.trim();
      if (!text) return f.remove();
      notes.push({ file: row.dataset.file, line: row.dataset.line, code: row.textContent.slice(1).trim(), text });
      f.outerHTML = `<div class="lnote done">${esc(text)}</div>`;
      drawNotes();
    };
  }));
  $("ch-send").onclick = () => {
    const say = $("say");
    if (!say || !notes.length) return;
    say.value = "Please address these notes on your changes:\n" + notes.map((n) => `- ${n.file}:${n.line} (\`${n.code.slice(0, 80)}\`): ${n.text}`).join("\n");
    notes.length = 0; drawNotes();
    say.form.requestSubmit();
  };
  drawNotes();
}
function wireChanges(folder, d) {
  const c = $("changes"), err = (e) => ($("ch-err").textContent = String(e).replace(/^Error: /, ""));
  wireNotes();
  if ($("ch-ask")) $("ch-ask").onclick = () => {
    const say = $("say");
    say.value = `Bringing ${d.into ||"the other branch"} into this branch left conflicts. Please resolve them, keeping what both sides meant, and leave no conflict markers:\n` + d.conflicts.map((f) => `- ${f}`).join("\n");
    say.form.requestSubmit();
  };
  $("ch-re").onclick = () => showChanges(folder);
  c.querySelectorAll(".undo").forEach((b) => (b.onclick = async (e) => {
    e.preventDefault(); e.stopPropagation(); b.disabled = true;
    try { await json(["git", "undo", folder, b.dataset.path]); showChanges(folder); } catch (x) { err(x); b.disabled = false; }
  }));
  wireFinish(folder, d);
  if ($("ch-do")) $("ch-do").onsubmit = async (e) => {
    e.preventDefault();
    const msg = e.target.msg.value.trim() || "Changes from Gyoza";
    try { await json(["git", "commit", folder, msg]); showChanges(folder); }
    catch (x) { err(x); }
  };
}
function wireFinish(folder, d) {
  const err = (e) => ($("ch-err").textContent = String(e).replace(/^Error: /, ""));
  if ($("ch-pr")) $("ch-pr").onclick = async () => {
    $("ch-pr").disabled = true; $("ch-pr").textContent = "Opening…";
    try { const r = await json(["git", "pr", folder]); $("ch-pr").outerHTML = `<a class="act" href="${esc(r.url)}" target="_blank">${esc(r.url.replace(/^https:\/\/github.com\//, ""))}</a>`; }
    catch (x) { err(x); $("ch-pr").disabled = false; $("ch-pr").textContent = "Open pull request"; }
  };
  if ($("ch-merge")) $("ch-merge").onclick = async () => {
    $("ch-merge").disabled = true;
    try {
      const r = await json(["git", "merge", folder]);
      if (r.conflicts.length) return showConflicts(folder, r);
      $("ch-conf")?.remove();
      $("ch-merge").outerHTML = `<span class="none">Merged into ${esc(r.into)}. The copy is removed.${r.note ? ` ${esc(r.note)}` : ""}</span>`;
      loadSide();
    } catch (x) { err(x); $("ch-merge").disabled = false; }
  };
}
// A merge that conflicts changes nothing in the project; the way on is to bring its branch into the copy.
function showConflicts(folder, r) {
  $("ch-err").textContent = "";
  $("ch-conf")?.remove();
  $("ch-err").insertAdjacentHTML("beforebegin", conflictBox(`Not merged: these files also changed in ${r.into}. The project is untouched.`, r.conflicts,
    `<button class="act" id="ch-latest">Bring in the latest from ${esc(r.into)}</button>`));
  $("ch-latest").onclick = async () => {
    $("ch-latest").disabled = true;
    try {
      const u = await json(["git", "update", folder]);
      if (u.conflicts.length) return showChanges(folder);
      $("ch-conf").innerHTML = `<p class="none">Brought in the latest from ${esc(u.from)}. You can merge now.</p>`;
      $("ch-merge").disabled = false;
    } catch (x) { $("ch-err").textContent = String(x).replace(/^Error: /, ""); $("ch-latest").disabled = false; }
  };
}

// ---------- Empty state ----------

function empty(big, small) {
  main.innerHTML = "";
  clearEmpty();
  const e = document.createElement("div");
  e.className = "empty";
  e.innerHTML = `<div class="msg-e"><div class="big">${esc(big)}</div><div class="small">${esc(small)}</div></div>`;
  document.querySelector("main").appendChild(e);
}

// ---------- Threads: every thread, searchable; the ones shared with the workspace ----------
async function threadsPage(tab = "") {
  crumb("Threads");
  const pf = tab.startsWith("p/") ? +tab.slice(2) : -1;
  if (pf >= 0) tab = "";
  let shared = null;
  if (tab === "shared") shared = await json(["view", "shared"]).then((x) => x.chats || []).catch(() => null);
  const project = data.projects?.[pf], archive = tab === "archived";
  let all = archive; // whether all dates are listed; the archive always is
  const loadAll = () => th("projects", { older: true });
  const rows = (projects) => {
    const cs = threadList(pf < 0 ? projects : projects.filter((p) => p.path === project?.path));
    return archive ? cs.filter((c) => c.archived) : inOrder(cs);
  };
  const hash = location.hash;
  if (archive) page(BUN);
  let list = tab === "shared" ? (shared || []).map((c) => ({ ...c, project: c.by || "", time: c.at })) : rows(archive ? await loadAll() : data.projects || []);
  if (location.hash !== hash) return;
  page(ptop("threads", pf >= 0 ? esc(data.projects[pf]?.name || "Threads") : "Threads", `${plural(list.length, "thread")}. Only you see them until you share one.`) + `<div class="tabs"><a href="#/threads" class="${tab ? "" : "on"}">My threads</a><a href="#/threads/shared" class="${tab === "shared" ? "on" : ""}">Shared with the workspace</a><a href="#/threads/archived" class="${archive ? "on" : ""}">Archived</a></div>
    <input class="search" id="q" placeholder="Search threads" autocomplete="off">
    ${tab ? "" : '<p class="sub" id="thread-range">Last 60 days · <button class="sm ghost" id="older">Show older</button></p>'}
    <div id="tl"></div>`);
  const day = (t) => { const d = Math.floor((new Date().setHours(24, 0, 0, 0) - (t < 1e12 ? t * 1000 : t)) / 864e5);
    return d < 1 ? "Today" : d < 2 ? "Yesterday" : d < 7 ? "This week" : d < 30 ? "This month" : "Earlier"; };
  const draw = (q = "") => { let last = "";
    $("tl").innerHTML = list.filter((c) => !q || `${chatTitle(c.title)} ${c.project}`.toLowerCase().includes(q)).map((c) => {
      const g = c.pinned && !archive && tab !== "shared" ? "Pinned" : day(c.time), head = g !== last ? `<div class="tlh">${g}</div>` : ""; last = g;
      return `${head}<a class="tlr" href="#/chat/${encodeURIComponent(c.id)}"><span class="mk">${MARK[c.tool] || ""}</span><span class="tt">${esc(chatTitle(c.title))}</span>
      <span data-used="${esc(c.id)}">${usedHtml(data.used?.chats[c.id])}</span>${pf >= 0 ? "" : `<span class="pj">${esc(c.project)}</span>`}${tab === "shared" ? `<span class="wh">${ago(c.time)}</span>` : whenHtml(c, "wh") + moreBtn(c)}</a>`; }).join("")
      || `<p class="sub">${tab === "shared" ? (shared === null ? "Sharing isn't set up on this Mac yet." : "Nothing is shared with the workspace yet. Open a thread and share it from the top bar.") : archive && !list.length ? "Nothing is archived." : "No threads match."}</p>`; };
  draw();
  showUsed();
  $("q").oninput = (e) => draw(e.target.value.trim().toLowerCase());
  const older = $("older");
  if (older) older.onclick = async () => {
    older.disabled = true;
    older.textContent = "Loading…";
    try {
      const projects = await loadAll();
      if (!older.isConnected) return;
      list = rows(projects);
      all = true;
      $("thread-range").textContent = "All dates";
      draw($("q").value.trim().toLowerCase());
    } catch (e) {
      if (!older.isConnected) return;
      older.textContent = "Retry loading older threads";
      older.disabled = false;
    }
  };
  if (!tab) $("q").focus();
  if (tab !== "shared") listChanged = async () => {
    const projects = all ? await loadAll() : data.projects;
    if (!$("tl")) return;
    list = rows(projects);
    draw($("q").value.trim().toLowerCase());
    showUsed();
  };
}
const LOCK = `<svg viewBox="0 0 16 16"><rect x="3.5" y="7" width="9" height="6.5" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M5.5 7V5a2.5 2.5 0 015 0v2" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>`;

// ---------- Router: #/new, #/levels/<scope>, #/curator, #/data, #/agents/<name>, #/agents/new, #/projects/<i>, #/projects/new, #/folder/<path>, #/tickets/<id>, #/chat/<id> ----------
function route() {
  clearEmpty();
  listChanged = () => {};
  threadFind?.close();
  threadFind = null;
  $("tmenu")?.remove();
  main.parentElement.classList.remove("home");
  if (!/^#\/(projects\/\d|chat|folder|fork)/.test(location.hash)) noActs();
  const [, kind, arg] = (location.hash || "#/new").match(/^#\/([^/]*)\/?(.*)$/) || [];
  drawSide();
  main.scrollTop = 0;
  if (kind === "agents" && arg === "new") return newAgent();
  if (kind === "agents") return arg ? agent(decodeURIComponent(arg)) : agentsPage();
  if (kind === "projects" && arg === "new") return newProject();
  if (kind === "folder") {
    const f = decodeURIComponent(arg);
    startChat(f, f.split("/").filter(Boolean).pop() || f);
    if (!isCopy(f)) { $("composer").insertAdjacentHTML("afterend", `<div id="tickets"></div>`); tickets(f); }
    return;
  }
  if (kind === "projects") return arg === "" ? (crumb("Projects"), empty("Pick a project", "Each folder you work in with Claude Code or Codex shows up on the left, with its chats.")) : project(+arg);
  if (kind === "tickets") return ticketPage(decodeURIComponent(arg));
  if (kind === "chat") return chat(decodeURIComponent(arg));
  if (kind === "fork") {
    const cut = arg.indexOf("/copy/");
    return forkChat(decodeURIComponent(cut < 0 ? arg : arg.slice(0, cut)), cut < 0 ? "" : decodeURIComponent(arg.slice(cut + 6)));
  }
  if (kind === "activity" || kind === "data") return (location.hash = "#/settings/usage");
  if (kind === "levels" || kind === "knowledge" || kind === "you") return levels(kind === "you" ? "" : arg);
  if (kind === "curator") return curatorPage();
  if (kind === "team") return teamPage();
  if (kind === "settings") return window.settingsPage(arg || "general");
  if (kind === "connectors") return connectorsPage();
  if (kind === "threads") return threadsPage(arg);
  if (kind === "shared") return threadsPage("shared");
  return home();
}
// ---------- Updates: the engine (`gyoza update`) and the app itself, from one control ----------
const appUpdate = (install) => window.__TAURI__.core.invoke("app_update", { install });
let newer = null; // version of a newer app release, once one is found

async function checkApp() {
  try { newer = await appUpdate(false); } catch { newer = null; } // no release or offline: stay quiet
  drawUpdate();
}

function drawUpdate(msg = "") {
  const box = $("update");
  box.innerHTML = msg
    ? `<span class="msg">${esc(msg)}</span>`
    : newer
      ? `<span class="msg new">Update available · ${esc(newer)}</span><button class="pill" id="upd">Update</button>`
      : `<span class="msg"></span><button id="upd">Check for updates</button>`;
  const b = $("upd");
  if (b) b.onclick = runUpdate;
}

async function runUpdate() {
  drawUpdate("Updating Gyoza…");
  let note = "Up to date";
  try { await kf(["update"]); } catch (e) { note = `Engine update failed: ${e}`; }
  try {
    if (await appUpdate(false)) { drawUpdate("Installing the new app…"); await appUpdate(true); } // restarts the app
  } catch (e) { if (newer) note = `App update failed: ${e}`; }
  newer = null;
  drawUpdate(note);
  setTimeout(() => drawUpdate(), 6000);
  loadSide();
}

// The person's menu, bottom left: settings, usage, updates.
$("me").onclick = (e) => { e.stopPropagation(); $("menu").hidden = !$("menu").hidden; };
$("menu").onclick = (e) => { e.stopPropagation(); if (e.target.closest("a")) $("menu").hidden = true; };
document.addEventListener("click", () => ($("menu").hidden = true));
document.addEventListener("keydown", (e) => {
  if (e.metaKey && e.key === ",") { e.preventDefault(); location.hash = "#/settings"; }
  if (e.metaKey && e.key === "n") { e.preventDefault(); location.hash = "#/new"; }
  if (e.metaKey && e.key === "k") { e.preventDefault(); switcher(); }
  if (e.metaKey && e.key === "[") { e.preventDefault(); history.back(); }
  if (e.metaKey && e.key === "]") { e.preventDefault(); history.forward(); }
  if ((e.metaKey || e.ctrlKey) && e.key === "f" && threadFind) { e.preventDefault(); threadFind.open(); }
  if (e.key === "Escape" && threadFind && $("findbar")) { e.preventDefault(); threadFind.close(); }
});

// Cmd+K: jump to any page, project or thread by name, or find a chat by what was said in it.
const PAGES = [["New thread", "#/new", "⌘N"], ["Threads", "#/threads"], ["What it learned", "#/curator"], ["Knowledge & memory", "#/knowledge"],
  ["Agents", "#/agents"], ["Connectors", "#/connectors"], ["Agent messages", "#/team"], ["Settings", "#/settings", "⌘,"], ["Usage", "#/settings/usage"]];
function switcher() {
  if ($("sw")) return $("sw").querySelector("input").focus();
  document.body.insertAdjacentHTML("beforeend", `<div class="sw-bg" id="sw"><div class="sw"><input placeholder="Go to a thread, project or page. Type to search all chat history" autocomplete="off" spellcheck="false"><div class="sw-list"></div></div></div>`);
  const bg = $("sw"), inp = bg.querySelector("input"), list = bg.querySelector(".sw-list");
  const projects = data.projects || [];
  const threads = projects.flatMap((p) => (p.chats || []).map((c) => ({ ...c, project: p.name }))).filter((c) => !c.archived).sort((a, b) => b.time - a.time);
  let rows = [], at = 0, found = [], timer = 0, asked = "";
  const close = () => { clearTimeout(timer); bg.remove(); };
  const draw = () => {
    const q = inp.value.trim().toLowerCase(), has = (t) => !q || t.toLowerCase().includes(q);
    rows = [
      ...PAGES.filter(([n]) => has(n)).map(([n, h, k]) => ({ kind: "Page", label: n, href: h, key: k || "" })),
      ...projects.filter((p) => has(p.name)).slice(0, 6).map((p) => ({ kind: "Project", label: p.name, href: `#/folder/${encodeURIComponent(p.path)}`, key: "" })),
      ...threads.filter((c) => has(chatTitle(c.title)) || has(c.project)).slice(0, q ? 12 : 8).map((c) => ({ kind: c.project, label: chatTitle(c.title), href: `#/chat/${encodeURIComponent(c.id)}`, key: ago(c.time) })),
      ...found.filter((c) => !threads.slice(0, 12).some((t) => t.id === c.id && has(chatTitle(t.title)))).map((c) => ({ kind: "Said in chat", label: chatTitle(c.title), href: `#/chat/${encodeURIComponent(c.id)}`, key: ago(c.time), note: c.snippet })),
    ];
    at = Math.min(at, Math.max(rows.length - 1, 0));
    list.innerHTML = rows.map((r, i) => `<a class="sw-row ${i === at ? "on" : ""}" href="${r.href}" data-i="${i}"><span class="k">${esc(r.kind)}</span><span class="t">${esc(r.label)}${r.note ? `<span class="about">${esc(r.note)}</span>` : ""}</span><span class="when">${esc(r.key)}</span></a>`).join("")
      + (q.length >= 3 && asked !== q ? `<div class="sw-wait">Searching inside chats…</div>` : !rows.length ? `<div class="sw-wait">Nothing found.</div>` : "");
    list.querySelector(".on")?.scrollIntoView({ block: "nearest" });
  };
  inp.oninput = () => {
    at = 0; found = []; draw();
    clearTimeout(timer);
    const q = inp.value.trim();
    if (q.length >= 3) timer = setTimeout(() => json(["search", q]).catch(() => []).then((x) => { if (inp.value.trim() === q) { found = x; asked = q.toLowerCase(); draw(); } }), 250);
  };
  inp.onkeydown = (e) => {
    if (e.key === "Escape") return close();
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); at = (at + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % Math.max(rows.length, 1); draw(); }
    if (e.key === "Enter" && rows[at]) { e.preventDefault(); location.hash = rows[at].href; close(); }
  };
  list.onclick = () => close();
  bg.onclick = (e) => { if (e.target === bg) close(); };
  draw();
  inp.focus();
}
const drawWho = (name, wsName, people) => {
  $("me-av").textContent = (name || "?")[0].toUpperCase(); $("me-name").textContent = name;
  $("menu-who").innerHTML = `<b>${esc(name)}</b><span>${esc(wsName)}</span>`;
};
json(["view", "workspace"]).then((w) => drawWho(w.me?.name || "You", w.name || "Your workspace", (w.members || []).length)).catch(() => drawWho("You", "This Mac", 0));

// Full screen has no window buttons, so the sidebar drops the space kept for them.
const fs = () => document.body.classList.toggle("fs", innerHeight >= screen.height - 2);
addEventListener("resize", fs); fs();
window.addEventListener("hashchange", route);
loadSide().then(route);
setInterval(() => { if (!document.hidden) loadSide(); }, 5 * 60000);
setInterval(markLive, 10000);
setInterval(loadAgents, 60000);
checkApp();
setInterval(checkApp, 6 * 3600000);

// ---------- Gyoza agents react: big ones watch the pointer, squish when poked, and doze when left alone ----------
let stillSince = Date.now();
addEventListener("mousemove", (e) => {
  stillSince = Date.now();
  document.querySelectorAll(".gav.sleep").forEach((g) => g.classList.remove("sleep"));
  for (const g of document.querySelectorAll(".aface .gav, .gav.big")) {
    if (g.matches(".blocked")) continue;
    const r = g.getBoundingClientRect(), dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2), m = Math.hypot(dx, dy) || 1, k = Math.min(1, m / 260);
    if (!g.matches(".working")) g.querySelector(".eyes").style.transform = `translate(${(dx / m) * k * 3.2}px,${(dy / m) * k * 2.6}px)`;
    g.querySelector(".lean").style.transform = `rotate(${Math.max(-1, Math.min(1, dx / 400)) * (m < 320 ? 7 : 2)}deg)`;
  }
});
setInterval(() => { if (Date.now() - stillSince > 8000) document.querySelectorAll(".gav.idle, .gav.done").forEach((g) => g.classList.add("sleep")); }, 1000);
document.addEventListener("click", (e) => {
  const g = e.target.closest(".gav.big");
  if (!g) return;
  g.classList.remove("poke"); void g.offsetWidth; g.classList.add("poke");
  const h = document.createElement("span"); h.className = "gfx"; h.textContent = Math.random() < .5 ? "♥" : "✦"; g.append(h);
  setTimeout(() => { g.classList.remove("poke"); h.remove(); }, 900);
});
