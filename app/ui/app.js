// Every screen reads through one call: kf(args) runs `gyoza <args>` and returns its output.
const kf = (args) => window.__TAURI__.core.invoke("gyoza", { args });
const json = async (args) => JSON.parse(await kf(args));
const cache = {}; // each screen's last data, so clicking a row does not fetch it again
const load = async (key, args, fresh) => (fresh || !cache[key] ? (cache[key] = await json(args)) : cache[key]);
const main = document.getElementById("main");
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const ago = (t) => {
  if (!t) return "never";
  const m = Math.round((Date.now() / 1000 - t) / 60);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};
const loading = (title) => (main.innerHTML = `<h1>${title}</h1><p class="sub">Loading…</p>`);
const fail = (title, e) => (main.innerHTML = `<h1>${title}</h1><p class="sub">Could not load: ${esc(e)}</p>`);

const views = {
  async agents(pick, fresh) {
    if (fresh || !cache.agents) loading("Agents");
    let list;
    try { list = await load("agents", ["view", "agents"], fresh); } catch (e) { return fail("Agents", e); }
    const cur = list.find((a) => a.name === pick) || list[0];
    main.innerHTML = `<h1>Agents</h1>
      <p class="sub">Each agent keeps one goal. On every turn its lead picks the next tasks and small workers do them on your own Claude or Codex plan.</p>
      <div class="split"><div>
        <form class="new" id="new" hidden>
          <input name="name" placeholder="name, like repo-watch" required pattern="[a-z0-9][a-z0-9-]*">
          <textarea name="goal" rows="4" placeholder="What should it keep doing?" required></textarea>
          <select name="plan"><option value="claude-code">Claude plan</option><option value="codex">Codex plan</option></select>
          <input name="every" type="number" min="5" value="60" title="minutes between turns">
          <button class="act">Make agent</button>
        </form>
        <div class="bar"><button class="act quiet" id="add">New agent</button></div>
        <div class="list">${list.map((a) => {
          const last = [...a.log].reverse().find((r) => r.kind === "lead");
          return `<div class="row ${a === cur ? "on" : ""}" data-name="${esc(a.name)}">
            <div class="t">${esc(a.name)}<span class="pill">every ${a.every} min</span></div>
            <div class="d">${esc(last ? last.note : a.goal)}</div></div>`;
        }).join("") || `<div class="empty">No agents yet.</div>`}</div></div>
        <div class="pane">${cur ? timeline(cur) : `<div class="empty">Make an agent to see its work here.</div>`}</div></div>`;
    main.querySelector("#add").onclick = () => (main.querySelector("#new").hidden = false);
    main.querySelector("#new").onsubmit = async (ev) => {
      ev.preventDefault();
      const f = new FormData(ev.target);
      await kf(["agent", "new", f.get("name"), "--goal", f.get("goal"), "--plan", f.get("plan"), "--every", f.get("every")]);
      views.agents(f.get("name"), true);
    };
    main.querySelectorAll(".row").forEach((r) => (r.onclick = () => views.agents(r.dataset.name)));
    const run = main.querySelector("#run");
    if (run) run.onclick = async () => {
      run.disabled = true; run.textContent = "Working…";
      try { await kf(["agent", "turn", cur.name]); } catch (e) { alertLine(e); }
      views.agents(cur.name, true);
    };
  },

  async traces(pick, fresh) {
    if (fresh || !cache.traces) loading("Traces");
    let convs;
    try { convs = await load("traces", ["view", "conversations"], fresh); } catch (e) { return fail("Traces", e); }
    const cur = convs.find((c) => c.thread === pick) || convs.find((c) => c.moments.length) || convs[0];
    main.innerHTML = `<h1>Traces</h1>
      <p class="sub">Your agents' recent conversations. Highlighted lines are where something went wrong, and the note under each says what the person wanted.</p>
      <div class="split"><div class="list">${convs.map((c) => `
        <div class="row ${c === cur ? "on" : ""}" data-t="${esc(c.thread)}">
          <div class="t">${esc(c.agent || "agent")} · ${esc(c.thread.slice(0, 8))}
            ${c.moments.length ? `<span class="pill untested">${c.moments.length} problem${c.moments.length > 1 ? "s" : ""}</span>` : ""}</div>
          <div class="d">${esc((c.lines.find((l) => !l.startsWith(" ")) || "").replace(/^[^:]+:\s*/, ""))}</div></div>`).join("")
        || `<div class="empty">No conversations in this window.</div>`}</div>
      <div class="pane">${cur ? transcript(cur) : ""}</div></div>`;
    main.querySelectorAll(".row").forEach((r) => (r.onclick = () => views.traces(r.dataset.t)));
  },

  async lessons(fresh) {
    loading("Lessons");
    let scopes;
    try { scopes = await load("lessons", ["view", "lessons"], fresh); } catch (e) { return fail("Lessons", e); }
    const untested = scopes.flatMap((s) => s.lessons).filter((l) => l.status === "untested").length;
    main.innerHTML = `<h1>Lessons</h1>
      <p class="sub">What your agents have learned from your chats. Untested lessons are in use already. Drop one if it is wrong, and tonight's run tests the rest.</p>
      <div class="bar"><span class="pill untested">${untested} untested</span></div>
      ${scopes.filter((s) => s.lessons.length).map((s) => `<div class="scope">${esc(s.scope)}</div>
        ${s.lessons.map((l) => `<div class="lesson" data-scope="${esc(s.scope)}" data-path="${esc(l.path)}">
          <div class="t"><span class="pill ${l.status}">${l.status}</span>${esc(name(l.path))}
            ${l.status === "untested" ? `<button class="act quiet drop" style="margin-left:auto">Drop</button>` : ""}</div>
          <div class="d">${esc(l.about)}</div><pre hidden>${esc(l.content)}</pre></div>`).join("")}`).join("")
      || `<div class="empty">No lessons yet. They appear after the factory reads chats with problems in them.</div>`}`;
    main.querySelectorAll(".lesson .t").forEach((t) => (t.onclick = (ev) => {
      if (ev.target.classList.contains("drop")) return;
      const pre = t.parentElement.querySelector("pre"); pre.hidden = !pre.hidden;
    }));
    main.querySelectorAll(".drop").forEach((b) => (b.onclick = async () => {
      const l = b.closest(".lesson"); b.disabled = true; b.textContent = "Dropping…";
      await kf(["drop", "--scope", l.dataset.scope, "--path", l.dataset.path]);
      views.lessons(true);
    }));
  },

  async connect() {
    loading("Connect");
    let items, watch;
    try { [items, watch] = await Promise.all([json(["view", "connections"]), json(["view", "watch"])]); } catch (e) { return fail("Connect", e); }
    main.innerHTML = `<h1>Connect</h1>
      <p class="sub">What this Mac has hooked up. Gyoza runs on your own plans and keys. Nothing is sent anywhere else.</p>
      ${items.map((i) => `<div class="conn"><span class="s ${i.ok ? "ok" : ""}"></span><b>${esc(i.name)}</b><span>${esc(i.detail)}${i.ok ? "" : " · not set up"}</span></div>`).join("")}
      <p class="sub" style="margin-top:22px">Daytime run last looked ${ago(watch.checked)}, across ${watch.seen} conversations with problems.</p>`;
  },
};

function name(path) {
  return path.replace(/^skills\//, "").replace(/\/SKILL\.md$/, "").replace(/^domain\//, "topic: ").replace(/\.md$/, "");
}

function timeline(a) {
  const steps = [...a.log].reverse().map((r) => r.kind === "lead"
    ? `<div class="step lead"><span class="pill lead">lead</span> <span class="when">${ago(r.at)}</span>
        <div>${esc(r.note)}${r.status === "failed" ? ` <span class="pill failed">failed</span>` : ""}</div></div>`
    : `<div class="step worker"><span class="pill ${r.status}">${r.status}</span> <b>${esc(r.title)}</b> <span class="when">${r.seconds}s</span>
        <pre>${esc(r.result)}</pre></div>`).join("");
  return `<div class="bar"><b style="font-size:16px">${esc(a.name)}</b><span class="pill">${a.plan === "codex" ? "Codex plan" : "Claude plan"}</span>
      <button class="act" id="run" style="margin-left:auto">Run a turn now</button></div>
    <p class="sub" style="margin-bottom:16px">${esc(a.goal)}</p>${steps || `<div class="empty">No turns yet.</div>`}`;
}

function transcript(c) {
  let turn = -1;
  const byTurn = Object.groupBy(c.moments, (m) => m.turn);
  return `<div class="bar"><b>${esc(c.agent)}</b><span class="when">${c.size} lines${c.size > c.lines.length ? `, first ${c.lines.length} shown` : ""}</span></div>` +
    groups(c.lines).map((g) => {
      if (Array.isArray(g)) {
        return `<details class="line tool"><summary>used ${g.length} tool${g.length > 1 ? "s" : ""}</summary>${g.map(esc).join("\n")}</details>`;
      }
      const person = g.startsWith(c.person + ":");
      if (person) turn += 1;
      const ms = person ? byTurn[turn] || [] : [];
      return `<div class="line ${person ? "person" : ""} ${ms.length ? "hit" : ""}">${esc(g)}</div>` +
        ms.map((m) => `<div class="moment"><b>${esc(m.kind)}</b>: ${esc(m.wanted)}</div>`).join("");
    }).join("");
}

// Runs of tool calls fold into one line, so the conversation itself stays readable.
function groups(lines) {
  const out = [];
  for (const l of lines) {
    if (l.startsWith(" ")) Array.isArray(out.at(-1)) ? out.at(-1).push(l.trim()) : out.push([l.trim()]);
    else out.push(l);
  }
  return out;
}

function alertLine(e) { document.getElementById("pulse").textContent = String(e).slice(0, 120); }

document.querySelectorAll("nav button").forEach((b) => (b.onclick = () => {
  document.querySelectorAll("nav button").forEach((x) => x.classList.toggle("on", x === b));
  b.dataset.view === "lessons" ? views.lessons(true) : views[b.dataset.view](undefined, true);
}));

async function pulse() {
  try {
    const w = await json(["view", "watch"]);
    document.getElementById("pulse").textContent = `learning · checked ${ago(w.checked)}`;
  } catch { /* the pulse line is a hint only */ }
}
views.agents(); pulse(); setInterval(pulse, 5 * 60000);
