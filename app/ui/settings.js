// Settings: one full page with its own section list in the sidebar. Uses app.js helpers.
(() => {
  const I = {
    general: '<circle cx="8" cy="8" r="2.2"/><path d="M8 1.8v2M8 12.2v2M1.8 8h2M12.2 8h2M3.6 3.6l1.4 1.4M11 11l1.4 1.4M3.6 12.4L5 11M11 5l1.4-1.4"/>',
    you: '<circle cx="8" cy="5.6" r="2.6"/><path d="M2.8 14c.6-2.8 2.6-4.2 5.2-4.2s4.6 1.4 5.2 4.2"/>',
    learning: '<path d="M8 1.8l1.6 4.6 4.6 1.6-4.6 1.6L8 14.2l-1.6-4.6L1.8 8l4.6-1.6z"/>',
    levels: '<path d="M8 2l6 3-6 3-6-3zM2 8l6 3 6-3M2 11l6 3 6-3"/>',
    workspace: '<circle cx="6" cy="5.5" r="2.3"/><path d="M1.8 13.5c.5-2.4 2.2-3.7 4.2-3.7s3.7 1.3 4.2 3.7M10.6 3.4a2.3 2.3 0 010 4.3M12 9.9c1.2.5 2 1.7 2.3 3.6"/>',
    copies: '<rect x="5" y="5" width="8" height="9" rx="1"/><path d="M10 3V2H2v9h1"/>',
    usage: '<path d="M2.5 13.5h11M4.5 11V7.5M8 11V3.5M11.5 11V6"/>',
    privacy: '<path d="M8 1.8l5 2v4c0 3.2-2.2 5.4-5 6.4-2.8-1-5-3.2-5-6.4v-4z"/>',
  };
  const NAV = [["general", "General"], ["you", "You"], ["learning", "Learning"], ["levels", "Knowledge levels"], ["workspace", "Workspace"], ["copies", "Copies"], ["usage", "Usage"], ["privacy", "Privacy"]];
  const icon = (k) => `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">${I[k]}</svg>`;
  const DEFAULT_WS = { name: "Your workspace", local_only: true, me: { name: "You" }, members: [{ name: "You", role: "owner", joined: 0, you: true }], invites: [],
    sharing: { chats: "private", skills: "ask", knowledge: "ask" } };
  let ws = null, wsLive = false;

  // Building blocks: a titled group of rows, each row a title, a grey line and a control.
  const group = (title, rows) => `<div class="sg">${title ? `<div class="sgt">${title}</div>` : ""}<div class="sgc">${rows.join("")}</div></div>`;
  const row = (t, d, ctl = "") => `<div class="sr"><div class="srt"><b>${t}</b>${d ? `<span>${d}</span>` : ""}</div><div class="src">${ctl}</div></div>`;
  const soon = (ctl) => `<span class="soon">Coming soon</span>${ctl || ""}`;
  const toggle = (on, attrs = "disabled") => `<label class="stg"><input type="checkbox" ${on ? "checked" : ""} ${attrs}><i></i></label>`;
  const select = (name, value, opts, live) => `<select class="ss" data-set="${name}" ${live ? "" : "disabled"}>${opts.map(([v, n]) => `<option value="${v}" ${v === value ? "selected" : ""}>${n}</option>`).join("")}</select>`;
  const btn = (label, attrs = "") => `<button class="sb" ${attrs}>${label}</button>`;
  const engineNote = () => (wsLive ? "" : `<p class="snote">Engine not connected yet. These are the defaults; changes will work once the workspace engine is in.</p>`);
  const head = (t, sub) => ptop(`settings ${t.toLowerCase().split(" ")[0]}`, t, sub);

  async function loadWs() {
    const w = await json(["view", "workspace"]).catch(() => null);
    wsLive = !!w;
    ws = w || DEFAULT_WS;
    return ws;
  }

  const ASK = [["ask", "Ask me each time"], ["workspace", "Share with the workspace"], ["private", "Keep to me"]];
  const CHATS = [["private", "Only me"], ["workspace", "Everyone in the workspace"]];
  const k = (x) => `<kbd>${x}</kbd>`;
  const S = {
    async general() {
      const credit = await json(["git", "credit", "."]).catch(() => null);
      return head("General") + group("Appearance", [
        row("Theme", "Gyoza is dark only for now.", select("theme", "dark", [["dark", "Dark"], ["light", "Light"]], false)),
        row("Text size", "Size of chat text.", soon()),
      ]) + group("Shortcuts", [
        row("Send", "", k("Enter")), row("New line", "", k("⇧") + k("Enter")), row("Your own shortcuts", "Set your own keys.", soon()),
      ]) + group("Git", [
        row("Credit Gyoza on commits", "Adds Gyoza as co-author on commits it makes. You stay the author.", toggle(credit?.on, credit ? 'id="s-credit"' : "disabled")),
      ]) + group("Updates", [
        row("Gyoza updates", "The engine and the app update together.", btn("Check for updates", 'id="s-upd"')),
      ]);
    },
    async you(fresh) {
      await loadWs();
      const [ps, ms, cs] = await Promise.all([plans(), json(["team"]).catch(() => []), connectorList(fresh)]);
      const grok = ms.find((m) => m.where === "cloud") || { name: "grok", seen: 0 };
      const planRow = (p) => row(`${PLANLOGO[p.tool]}${esc(p.name)}`, p.signed_in ? `${esc(cap(p.plan || "signed in"))} · ${p.models.map((m) => esc(m.name)).join(", ")}`
        : `Run <code>${p.tool === "codex" ? "codex login" : "claude"}</code> in a terminal to sign in.`, `<span class="sst ${p.signed_in ? "on" : ""}">${p.signed_in ? "Connected" : "Not connected"}</span>`);
      const W = [["claude", "Claude Code"], ["codex", "Codex"], ["cloud", "Grok Bot"]], ST = { on: "On", "sign-in": "Sign in", off: "Off", failed: "Not connecting" };
      const custom = await json(["view", "providers"]).catch(() => []);
      const customRows = custom.length ? custom.map((p) => row(esc(p.name),
        `${esc(p.base_url)} · key from <code>${esc(p.env_key)}</code> · ${p.models.map((m) => esc(`Codex on ${p.id}/${m}`)).join(", ")}`,
        btn("Remove", `data-provider="${esc(p.id)}"`))) : [row("No custom providers", "Add an OpenAI-compatible endpoint to run Codex on it.")];
      return head("You") + engineNote() + group("", [
        row("Name", "How teammates see you in the workspace.", `<input class="si" data-set="me" value="${esc(ws.me.name)}" ${wsLive ? "" : "disabled"}>`),
      ]) + group("Plans and models", [...ps.map(planRow),
        row(`${PLANLOGO.grok}Grok Bot`, grok.seen ? `Cloud agent · last here ${ago(grok.seen)}` : "In Grok Bot: Connect apps → Add a custom connector → Remote HTTPS, then paste the link.", btn("Copy connect link", `data-link="${esc(grok.name)}"`)),
      ]) + `<p class="hint">Gyoza runs each tool on your own login and never sees it.</p>`
        + group("Custom providers", customRows)
        + `<form class="sform" id="s-provider" hidden>
            <input class="si" name="name" placeholder="Name" autocomplete="off" required>
            <input class="si wide" name="base_url" placeholder="https://…/v1" autocomplete="off" required>
            <input class="si" name="env_key" placeholder="PARTICLE_API_KEY" autocomplete="off" required>
            <input class="si" name="model" placeholder="particle-1" autocomplete="off" required>
            <button class="sb pri" type="submit">Add</button>
            <button class="sb" type="button" id="s-provider-cancel">Cancel</button>
            <p class="snote err" id="s-provider-err" hidden></p>
          </form>
          <p class="hint">The key is read from that environment variable and never stored by Gyoza. ${btn("Add provider", 'id="s-provider-open"')}</p>`
        + `<div class="shead sgt2"><div class="sgt">Connectors</div>${btn("Check again", 'id="s-recheck"')}</div>`
        + `<div class="sgc">${cs.map((c) => row(`${logo(c.name)}${esc(c.name)}`, "", W.filter(([x]) => c[x]).map(([x, n]) => `<span class="sst ${c[x]}">${n}${c[x] === "on" ? "" : ` · ${ST[c[x]]}`}</span>`).join(""))).join("")}</div>`
        + `<p class="hint">Each tool keeps its own connector logins. To sign in: in Claude Code type <code>/mcp</code>, in Codex run <code>codex mcp login &lt;name&gt;</code>.</p>`;
    },
    async learning() {
      const [ps, c, a] = await Promise.all([plans(), json(["view", "curator"]).catch(() => null), json(["view", "activity"]).catch(() => null)]);
      const wk = a?.weeks.at(-1), run = c?.runs?.[0];
      return head("Learning", "The curator reads your chats, notices corrections and repeats, and writes what it learns as knowledge your agents load next time.")
        + group("What it learns from", [
          row("Chats on this Mac", wk ? `${wk.conversations} this week, ${wk.with_signals} with something to learn` : "The chat files Claude Code and Codex already write.", `<span class="sv">Always on</span>`),
          row("Files and folders", "Reading project files, not only chats.", soon()),
        ]) + group("Agents that feed it", ps.map((p) => row(`${PLANLOGO[p.tool]}${esc(p.name)}`, p.signed_in ? "Its chats are read by the curator." : "Not signed in, so nothing to read.",
          `<span class="sst ${p.signed_in ? "on" : ""}">${p.signed_in ? "On" : "Off"}</span>`)))
        + group("How it saves", [
          row("Last run", run ? esc(run.when) : "Not run yet.", `<a class="sb" href="#/curator">Open curator</a>`),
          row("Review before saving", "Show each change to you before it is saved.", soon(toggle(false))),
        ]);
    },
    async levels() {
      await loadWs();
      const L = await json(["view", "knowledge"]).catch(() => []);
      const count = (f) => L.filter(f).reduce((n, l) => n + l.files.length, 0);
      const ws_ = count((l) => l.scope === "org" || l.scope.startsWith("team:")), pr = count((l) => l.scope.startsWith("project:")), me = count((l) => /^(person|agent):/.test(l.scope));
      return head("Knowledge levels", "Every item lives at one level. Agents load all the levels that apply to them.") + engineNote() + group("", [
        row("Workspace", `${ws_} item${ws_ === 1 ? "" : "s"} · gets items only when someone says yes to sharing.`, `<a class="sb" href="#/knowledge/org">Open</a>`),
        row("Project", `${pr} item${pr === 1 ? "" : "s"} · the curator writes here from chats in that folder.`, `<a class="sb" href="#/knowledge">Open</a>`),
        row("Me", `${me} item${me === 1 ? "" : "s"} · the curator writes here from your own chats.`, `<a class="sb" href="#/knowledge">Open</a>`),
      ]) + group("Defaults", [
        row("Skills", "Where new workflows go when the curator suggests sharing.", select("skills", ws.sharing.skills, ASK, wsLive)),
        row("Knowledge", "Where new domain notes, goals and standard work go.", select("knowledge", ws.sharing.knowledge, ASK, wsLive)),
      ]);
    },
    async workspace() {
      await loadWs();
      const you = (m) => (m.you ? ` <span class="sv">you</span>` : "");
      return head("Workspace", esc(ws.name)) + engineNote()
        + group("Members", ws.members.map((m) => row(`<i class="sav">${esc((m.name || "?")[0].toUpperCase())}</i>${esc(m.name)}${you(m)}`, `${m.role === "owner" ? "Owner" : "Member"}${m.joined ? ` · joined ${ago(m.joined)}` : ""}`,
          m.you || !wsLive ? "" : btn("Remove", `data-remove="${esc(m.name)}"`))))
        + group("Invites", [
          ...ws.invites.map((v) => row(`Invite <code>${esc(v.code)}</code>`, `Made ${ago(v.created)}`, btn("Revoke", `data-revoke="${esc(v.code)}"`))),
          row("Invite someone", "Make a link and send it to a teammate. They join with their own plan.", btn("Copy invite link", `id="s-invite" ${wsLive ? "" : "disabled"}`)),
        ]) + group("Sharing defaults", [
          row("Chats", "Who sees a chat when you start it. You can share any chat later.", select("chats", ws.sharing.chats, CHATS, wsLive)),
          row("Skills", "Workflows the curator suggests sharing.", select("skills", ws.sharing.skills, ASK, wsLive)),
          row("Knowledge", "Domain notes, goals and standard work.", select("knowledge", ws.sharing.knowledge, ASK, wsLive)),
        ]) + (ws.local_only ? `<p class="snote">Local only for now: the workspace lives on this Mac. Syncing with teammates comes next.</p>` : "");
    },
    async copies() {
      const title = head("Copies", "Worktrees created for tickets and threads on this Mac.");
      try {
        const copies = await json(["git", "copies"]);
        return title + group("", copies.length ? copies.map((c) => {
          if (c.error) return row(esc(c.path), esc(c.error));
          const owner = [...c.tickets, ...c.threads].map(esc).join(" · ") || "No linked thread";
          const state = [c.running && "Run in progress", c.files.length && `${c.files.length} uncommitted`,
            c.commits.length && `${c.commits.length} unmerged commits`].filter(Boolean).join(" · ") || "Clean";
          const details = [...c.files, ...c.commits];
          return row(esc(c.branch || "Detached HEAD"), `${owner}<br>${esc(c.path)} · ${(c.size / 1048576).toLocaleString(undefined, { maximumFractionDigits: 2 })} MiB` +
            (details.length ? `<details><summary>${CHEV} ${state}</summary>${details.map(esc).join("<br>")}</details>` : `<br>${state}`),
            btn("Remove", `data-copy="${esc(c.path)}" ${c.running ? "disabled" : ""}`));
        }) : [row("No copies", "")]);
      } catch (e) { return title + row("Could not load copies", esc(e)); }
    },
    async usage() {
      return head("Usage", "Tokens and cost across your agents, and how often a chat runs into something Gyoza can learn from.") + `<div id="usage-box"><div class="loading"></div></div>`;
    },
    async privacy() {
      return head("Privacy", "Nothing leaves this Mac today, unless you connect a cloud agent.") + group("", [
        row("Plan logins", "Gyoza never reads them.", `<span class="sv">Stays here</span>`),
        row("Chats", "Stay in the files Claude Code and Codex already write.", `<span class="sv">Stays here</span>`),
        row("Knowledge and workspace", "Kept on this Mac. Nothing is synced yet.", `<span class="sv">Stays here</span>`),
        row("Cloud agents", "An agent you connect by link can read your knowledge and messages.", `<a class="sb" href="#/settings/you">Manage</a>`),
      ]);
    },
  };

  // In settings the sidebar lists the sections.
  function drawNav(on) {
    $("side-title").textContent = "Settings"; $("side-act").innerHTML = "";
    $("ctx").innerHTML = `<input class="ssearch" id="ssearch" placeholder="Search settings">${NAV.map(([key, n]) => `<a class="sn ${key === on ? "on" : ""}" href="#/settings/${key}">${icon(key)}<span class="lbl">${n}</span></a>`).join("")}`;
    $("ssearch").oninput = (e) => { const q = e.target.value.toLowerCase(); $("ctx").querySelectorAll(".sn").forEach((a) => (a.hidden = !a.textContent.toLowerCase().includes(q))); };
  }

  // Controls that the engine already supports.
  function wire(sec) {
    const set = async (args) => { await kf(args).catch((e) => alertLine(String(e))); await render(sec); };
    main.querySelectorAll("select[data-set]").forEach((s) => (s.onchange = () => set(["workspace", "sharing", s.dataset.set, s.value])));
    const me = main.querySelector('input[data-set="me"]');
    if (me) me.onchange = () => set(["workspace", "me", me.value.trim()]);
    main.querySelectorAll("[data-remove]").forEach((b) => (b.onclick = () => set(["workspace", "remove", b.dataset.remove])));
    main.querySelectorAll("[data-copy]").forEach((b) => {
      b.onclick = async () => {
        b.disabled = true;
        try {
          const result = await json(["git", "remove", b.dataset.copy, ...(b.dataset.seen ? ["--confirm", b.dataset.seen] : [])]);
          await render(sec);
          if (result.warning) alertLine(result.warning);
        } catch (e) {
          if (!b.isConnected) return;
          if (String(e).startsWith("Removing this copy would discard:")) {
            const text = b.closest(".sr").querySelector(".srt");
            const asked = b.dataset.seen;  // asked before and the work changed since, so Cancel is already there
            text.querySelector(".err")?.remove();
            const message = document.createElement("p");
            message.className = "snote err";
            const [, warning, code] = String(e).match(/^(.*) \[confirm (\w+)\]$/);
            message.textContent = warning;
            text.append(message);
            b.dataset.seen = code;
            b.textContent = "Discard and remove";
            const cancel = document.createElement("button");
            cancel.className = "sb";
            cancel.textContent = "Cancel";
            cancel.onclick = () => render(sec);
            if (!asked) b.after(cancel);
          } else {
            await render(sec);
            alertLine(String(e));
          }
          b.disabled = false;
        }
      };
    });
    main.querySelectorAll("[data-revoke]").forEach((b) => (b.onclick = () => set(["workspace", "revoke", b.dataset.revoke])));
    const inv = $("s-invite");
    if (inv) inv.onclick = async () => { const r = await json(["workspace", "invite"]).catch(() => null); if (r?.link) { await navigator.clipboard.writeText(r.link); inv.textContent = "Copied"; } await loadWs(); };
    main.querySelectorAll("[data-link]").forEach((b) => (b.onclick = async () => {
      const url = String(await kf(["team", "link", b.dataset.link])).trim();
      await navigator.clipboard.writeText(url); b.textContent = "Copied. Paste it in Grok Bot";
    }));
    if ($("s-credit")) $("s-credit").onchange = (e) => set(["git", "credit", ".", e.target.checked ? "on" : "off"]);
    if ($("s-upd")) $("s-upd").onclick = () => runUpdate();
    if ($("s-recheck")) $("s-recheck").onclick = () => render("you", true);
    const form = $("s-provider"), open = $("s-provider-open"), cancel = $("s-provider-cancel"), perr = $("s-provider-err");
    const closeForm = () => { if (form) { form.hidden = true; form.reset(); if (perr) { perr.hidden = true; perr.textContent = ""; } } };
    if (open && form) open.onclick = () => { form.hidden = false; form.elements.name.focus(); };
    if (cancel) cancel.onclick = closeForm;
    if (form) {
      form.onkeydown = (e) => { if (e.key === "Escape") { e.preventDefault(); closeForm(); } };
      form.onsubmit = async (e) => {
        e.preventDefault();
        const { name, base_url, env_key, model } = form.elements;
        try {
          await kf(["provider", "add", name.value.trim(), base_url.value.trim(), env_key.value.trim(), model.value.trim()]);
          window.reloadPlans?.();
          await render(sec);
        } catch (err) {
          if (perr) { perr.hidden = false; perr.textContent = String(err).replace(/^Error: /, ""); }
        }
      };
    }
    main.querySelectorAll("[data-provider]").forEach((b) => (b.onclick = async () => {
      try {
        await kf(["provider", "remove", b.dataset.provider]);
        window.reloadPlans?.();
        await render(sec);
      } catch (err) {
        const note = document.createElement("p");
        note.className = "snote err";
        note.textContent = String(err).replace(/^Error: /, "");
        b.closest(".sr")?.querySelector(".srt")?.append(note);
      }
    }));
    if ($("usage-box")) activity($("usage-box"));
  }
  const alertLine = (t) => main.querySelector(".page")?.insertAdjacentHTML("afterbegin", `<p class="snote err">${esc(t)}</p>`);

  async function render(sec, fresh) {
    const html = await S[sec](fresh);
    const cur = location.hash.replace(/^#\/settings\/?/, "").split("/")[0] || "general";
    if (!location.hash.startsWith("#/settings") || (S[cur] ? cur : "general") !== sec) return;
    page(`<div class="spage">${html}</div>`);
    drawNav(sec);
    wire(sec);
  }

  window.settingsPage = async (section) => {
    const sec = S[section] ? section : "general";
    crumb("Settings");
    drawNav(sec);
    page(`<div class="loading">Loading…</div>`);
    if (!ws) await loadWs();
    await render(sec);
  };
  document.addEventListener("keydown", (e) => {
    const form = $("s-provider");
    if (e.key !== "Escape" || !form || form.hidden) return;
    e.preventDefault();
    form.hidden = true;
    form.reset();
    const err = $("s-provider-err");
    if (err) { err.hidden = true; err.textContent = ""; }
  });
  // app.js routes before this file loads, so open the page here when the app starts on it.
  if (location.hash.startsWith("#/settings")) window.settingsPage(location.hash.split("/")[2] || "general");
})();
