// Tokens and cost, read from the chat files Claude Code and Codex keep on this machine, from what
// persistent agents record about their turns, and from the runs recorded on tickets. A file is parsed once and again only after it changes.

use crate::threads::{self, Threads};
use crate::tickets::{Ticket, Tickets};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};

/// List prices in US dollars per million tokens: model, input, 5 minute cache write, 1 hour cache write,
/// cache read, output. Claude: https://platform.claude.com/docs/en/about-claude/pricing
/// OpenAI (30 minute write in both write columns): https://developers.openai.com/api/docs/pricing
/// Read 2026-12-25.
const PRICES: &[(&str, [f64; 5])] = &[
    ("claude-fable-5-2", [8.0, 10.0, 16.0, 0.20, 40.0]),
    ("claude-fable-5-1", [10.0, 12.5, 20.0, 0.25, 50.0]),
    ("claude-fable-5", [10.0, 12.5, 20.0, 1.0, 50.0]),
    ("claude-opus-5-6", [4.0, 5.0, 8.0, 0.20, 20.0]),
    ("claude-opus-5-5", [4.0, 5.0, 8.0, 0.20, 20.0]),
    ("claude-opus-5", [5.0, 6.25, 10.0, 0.50, 25.0]),
    ("claude-opus-4-8", [5.0, 6.25, 10.0, 0.50, 25.0]),
    ("claude-sonnet-5-6", [2.0, 2.5, 4.0, 0.10, 10.0]),
    ("claude-sonnet-5-5", [2.0, 2.5, 4.0, 0.10, 10.0]),
    ("claude-sonnet-5", [2.0, 2.5, 4.0, 0.20, 10.0]),
    ("claude-haiku-5-5", [0.10, 0.125, 0.20, 0.01, 0.50]),
    ("claude-haiku-4-5", [1.0, 1.25, 2.0, 0.10, 5.0]),
    ("gpt-6.3-astra", [8.0, 10.0, 10.0, 0.40, 40.0]),
    ("gpt-6.2-astra", [8.0, 10.0, 10.0, 0.40, 40.0]),
    ("gpt-6.2-sol", [2.0, 2.5, 2.5, 0.10, 10.0]),
    ("gpt-6.1-sol", [2.0, 2.5, 2.5, 0.10, 10.0]),
    ("gpt-6.1-terra", [1.0, 1.25, 1.25, 0.05, 5.0]),
    ("gpt-6-astra", [10.0, 12.5, 12.5, 1.0, 50.0]),
    ("gpt-6-sol", [2.0, 2.5, 2.5, 0.20, 10.0]),
    ("gpt-6-luna", [0.10, 0.125, 0.125, 0.01, 0.50]),
    ("gpt-5.6-sol", [5.0, 6.25, 6.25, 0.50, 30.0]),
    ("gpt-5.6-terra", [2.0, 2.5, 2.5, 0.20, 12.0]),
    ("gpt-5.6-luna", [0.20, 0.25, 0.25, 0.02, 1.20]),
    ("gpt-5.5", [5.0, 5.0, 5.0, 0.50, 30.0]),
    ("gpt-5.3-codex", [1.75, 1.75, 1.75, 0.175, 14.0]),
];

/// The message Gyoza sends an agent to sort out a merge clash (the screens).
const CLASH: &str = "into this branch left conflicts";
const KNOWLEDGE: (&str, &str) = ("<!-- knowledge-factory:start -->", "<!-- knowledge-factory:end -->");

/// Token counts. `input` is what was neither read from nor written to the cache.
#[derive(Clone, Copy, Default, Debug)]
pub struct Tokens {
    pub input: i64,
    pub read: i64,
    pub write5m: i64,
    pub write1h: i64,
    pub output: i64,
    pub thinking: i64,
}

impl Tokens {
    pub fn claude(u: &Value) -> Self {
        let n = threads::number;
        let (all, hour) = (n(&u["cache_creation_input_tokens"]), n(&u["cache_creation"]["ephemeral_1h_input_tokens"]));
        Self {
            input: n(&u["input_tokens"]),
            read: n(&u["cache_read_input_tokens"]),
            write5m: all - hour,
            write1h: hour,
            output: n(&u["output_tokens"]),
            thinking: n(&u["output_tokens_details"]["thinking_tokens"]),
        }
    }

    /// Codex counts cached and written tokens inside its input, and reasoning inside its output.
    pub fn codex(u: &Value) -> Self {
        let n = threads::number;
        let (read, write) = (n(&u["cached_input_tokens"]), n(&u["cache_write_input_tokens"]));
        Self {
            input: n(&u["input_tokens"]) - read - write,
            read,
            write5m: write,
            write1h: 0,
            output: n(&u["output_tokens"]),
            thinking: n(&u["reasoning_output_tokens"]),
        }
    }

    pub fn prompt(&self) -> i64 {
        self.input + self.read + self.write5m + self.write1h
    }
}

/// What one model call costs at list price, and what its cache reads saved. None for a model without a price.
pub fn price(model: &str, t: &Tokens) -> Option<(f64, f64)> {
    rated(model, t, t.prompt())
}

/// As `price`, with the length of the longest single prompt given apart from the counts.
fn rated(model: &str, t: &Tokens, prompt: i64) -> Option<(f64, f64)> {
    let name = model.split('[').next().unwrap_or(model);
    let name = match name.rsplit_once('-') {
        Some((base, date)) if date.len() == 8 && date.bytes().all(|b| b.is_ascii_digit()) => base,
        _ => name,
    };
    let mut p = PRICES.iter().find(|(m, _)| *m == name)?.1;
    // Long prompts cost more for these: every rate for Haiku, input and output separately for OpenAI.
    if name == "claude-haiku-5-5" && prompt > 100_000 {
        p = p.map(|x| x * 5.0);
    } else if name.starts_with("gpt-") && name != "gpt-5.3-codex" && prompt > 272_000 {
        p = [p[0] * 2.0, p[1] * 2.0, p[2] * 2.0, p[3] * 2.0, p[4] * 1.5];
    }
    let m = |tokens: i64, rate: f64| tokens as f64 * rate / 1e6;
    let cost = m(t.input, p[0]) + m(t.write5m, p[1]) + m(t.write1h, p[2]) + m(t.read, p[3]) + m(t.output, p[4]);
    Some((cost, m(t.read, p[0] - p[3])))
}

/// One model call.
#[derive(Clone)]
struct Call {
    key: u64,
    at: f64,
    model: String,
    t: Tokens,
    limit: bool,
    clash: bool,
    /// The counts add up several model calls, so their sum says nothing about any one prompt's length.
    summed: bool,
}

impl Call {
    fn price(&self) -> Option<(f64, f64)> {
        rated(&self.model, &self.t, if self.summed { 0 } else { self.t.prompt() })
    }
}

/// What a new Claude session had loaded before its first reply. Sizes are characters.
#[derive(Clone, Default)]
struct Start {
    at: f64,
    tokens: i64,
    parts: BTreeMap<&'static str, usize>,
}

#[derive(Default)]
struct FileUse {
    cwd: String,
    calls: Vec<Call>,
    start: Option<Start>,
    /// Codex: the plan windows as last reported. Claude: the last limit it ran into.
    plan: Option<(f64, Value)>,
}

type Cache = HashMap<PathBuf, (f64, u64, Arc<FileUse>)>;
static CACHE: LazyLock<Mutex<Cache>> = LazyLock::new(Mutex::default);

fn hashed(parts: impl Hash) -> u64 {
    let mut h = DefaultHasher::new();
    parts.hash(&mut h);
    h.finish()
}

fn at(d: &Value) -> f64 {
    threads::seconds(&d["timestamp"].as_str().map(String::from)).unwrap_or(0.0)
}

fn loaded(parts: &mut BTreeMap<&'static str, usize>, a: &Value) {
    let size = |v: &Value| match v {
        Value::String(s) => s.len(),
        Value::Array(x) => x.iter().filter_map(Value::as_str).map(str::len).sum(),
        _ => 0,
    };
    let mut add = |name, n| *parts.entry(name).or_default() += n;
    match a["type"].as_str().unwrap_or_default() {
        "instructions" => {
            for f in threads::list(&a["files"]) {
                let (path, text) = (f["path"].as_str().unwrap_or_default(), f["content"].as_str().unwrap_or_default());
                let block = text.split_once(KNOWLEDGE.0).map_or(0, |(_, rest)| rest.split(KNOWLEDGE.1).next().unwrap_or_default().len());
                add("Knowledge block", block);
                add(if path.contains("/.claude/rules/") { "Your rules" } else { "CLAUDE.md, AGENTS.md and memory" }, text.len() - block);
            }
        }
        "skill_listing" => add("Skills list", size(&a["content"])),
        "mcp_instructions_delta" => add("Connector instructions", size(&a["addedBlocks"])),
        "deferred_tools_delta" => add("Tool names", size(&a["addedLines"])),
        "agent_listing_delta" => add("Helper agent list", size(&a["addedLines"])),
        "hook_additional_context" => add("Hook messages", size(&a["content"])),
        _ => {}
    }
}

fn claude_file(text: &str, sub: bool) -> FileUse {
    let mut out = FileUse::default();
    let mut seen: HashMap<u64, usize> = HashMap::new();
    let (mut turn, mut clash) = (0, false); // where the current request's calls begin
    let mut parts = BTreeMap::new();
    for line in text.lines() {
        let user = line.contains(r#""type":"user""#) && !line.contains(r#""type":"tool_result""#);
        let early = out.calls.is_empty() && line.contains(r#""type":"attachment""#);
        if !(user || early || line.contains(r#""type":"assistant""#) || (out.cwd.is_empty() && line.contains(r#""cwd""#))) {
            continue;
        }
        let Some(d) = threads::record(line) else { continue };
        if out.cwd.is_empty() {
            out.cwd = threads::text(&d["cwd"]);
        }
        match d["type"].as_str().unwrap_or_default() {
            "attachment" if out.calls.is_empty() => loaded(&mut parts, &d["attachment"]),
            "user" if !threads::yes(&d["isMeta"]) => {
                if let Some(said) = threads::claude_request(&d["message"]["content"]) {
                    (turn, clash) = (out.calls.len(), said.starts_with("Bringing ") && said.contains(CLASH));
                }
            }
            "assistant" => {
                let msg = &d["message"];
                if d["error"] == "rate_limit" {
                    out.calls[turn..].iter_mut().for_each(|c| c.limit = true);
                    out.plan = Some((at(&d), d["quotaLimits"].clone()));
                }
                let t = Tokens::claude(&msg["usage"]);
                if msg["model"] == "<synthetic>" || (t.prompt() == 0 && t.output == 0) {
                    continue;
                }
                // Each block of a reply is its own line with the same counts, the last with the full output.
                let key = msg["id"].as_str().map_or_else(|| hashed(line), |id| hashed((id, d["requestId"].as_str())));
                if let Some(&i) = seen.get(&key) {
                    if t.output > out.calls[i].t.output {
                        out.calls[i].t = t;
                    }
                    continue;
                }
                if out.start.is_none() && !sub && !threads::yes(&d["isSidechain"]) {
                    out.start = Some(Start { at: at(&d), tokens: t.prompt(), parts: std::mem::take(&mut parts) });
                }
                seen.insert(key, out.calls.len());
                out.calls.push(Call { key, at: at(&d), model: threads::text(&msg["model"]), t, limit: false, clash, summed: false });
            }
            _ => {}
        }
    }
    out
}

fn codex_file(text: &str, session: &str) -> FileUse {
    let mut out = FileUse::default();
    let (mut model, mut turn, mut clash, mut last) = (String::new(), 0, false, Value::Null);
    for line in text.lines() {
        if !["session_meta", "turn_context", "token_count", "task_complete", r#""role":"user""#].iter().any(|k| line.contains(k)) {
            continue;
        }
        let Some(d) = threads::record(line) else { continue };
        let (p, group) = (&d["payload"], d["type"].as_str().unwrap_or_default());
        match (group, p["type"].as_str().unwrap_or_default()) {
            ("session_meta", _) => out.cwd = threads::text(&p["cwd"]),
            ("turn_context", _) => model = threads::text(&p["model"]),
            ("response_item", "message") if p["role"] == "user" => {
                if let Some(said) = threads::codex_request(p) {
                    (turn, clash) = (out.calls.len(), said.starts_with("Bringing ") && said.contains(CLASH));
                }
            }
            ("event_msg", "task_complete") => {
                if threads::LIMIT.is_match(p["error"]["message"].as_str().unwrap_or_default()) {
                    out.calls[turn..].iter_mut().for_each(|c| c.limit = true);
                }
            }
            ("event_msg", "token_count") => {
                if !p["rate_limits"]["primary"].is_null() {
                    out.plan = Some((at(&d), p["rate_limits"].clone()));
                }
                let (usage, total) = (&p["info"]["last_token_usage"], &p["info"]["total_token_usage"]);
                if usage.is_null() || (!total.is_null() && *total == last) {
                    continue; // the same count reported again
                }
                last = total.clone();
                let key = hashed((session, line));
                let t = Tokens::codex(usage);
                out.start.get_or_insert_with(|| Start { at: at(&d), tokens: t.prompt(), parts: BTreeMap::new() });
                out.calls.push(Call { key, at: at(&d), model: model.clone(), t, limit: false, clash, summed: false });
            }
            _ => {}
        }
    }
    out
}

/// Every .jsonl file below `root`.
fn all_files(root: &Path, out: &mut Vec<PathBuf>) {
    for e in fs::read_dir(root).into_iter().flatten().flatten() {
        let p = e.path();
        if e.file_type().is_ok_and(|t| t.is_dir()) {
            all_files(&p, out);
        } else if p.extension().is_some_and(|x| x == "jsonl") {
            out.push(p);
        }
    }
}

/// The chat a file belongs to: a helper agent's file counts for the chat that started it.
fn chat_of(path: &Path) -> (PathBuf, bool) {
    match path.ancestors().find(|a| a.ends_with("subagents")).and_then(Path::parent) {
        Some(chat) => (chat.with_extension("jsonl"), true),
        None => (path.into(), false),
    }
}

fn parsed(path: &Path, tool: &str) -> Option<Arc<FileUse>> {
    let (time, len) = (threads::modified(path)?, fs::metadata(path).ok()?.len());
    if let Some((t, n, found)) = CACHE.lock().unwrap().get(path) {
        if *t == time && *n == len {
            return Some(found.clone());
        }
    }
    let text = fs::read(path).ok()?;
    let text = String::from_utf8_lossy(&text);
    let found = Arc::new(if tool == "codex" {
        codex_file(&text, &path.to_string_lossy())
    } else {
        claude_file(&text, chat_of(path).1)
    });
    CACHE.lock().unwrap().insert(path.into(), (time, len, found.clone()));
    Some(found)
}

/// What persistent agents recorded: each one's name, its project or workspace, and its turns by tool.
fn agent_calls(home: &Path) -> Vec<(String, String, &'static str, Call)> {
    let mut out = Vec::new();
    let mut dirs: Vec<PathBuf> = fs::read_dir(home.join(".gyoza/agents")).into_iter().flatten().flatten().map(|e| e.path()).collect();
    dirs.sort();
    for dir in dirs {
        let Ok(text) = fs::read_to_string(dir.join("usage.jsonl")) else { continue };
        let name = dir.file_name().unwrap_or_default().to_string_lossy().into_owned();
        let cfg = fs::read_to_string(dir.join("agent.json")).ok().and_then(|s| serde_json::from_str::<Value>(&s).ok());
        let folder = cfg.map(|c| threads::text(&c["project"])).filter(|p| !p.is_empty())
            .unwrap_or_else(|| dir.join("workspace").to_string_lossy().into_owned());
        for d in text.lines().filter_map(|l| serde_json::from_str::<Value>(l).ok()) {
            let (kind, t) = if d["tool"] == "codex" { ("codex", Tokens::codex(&d["usage"])) } else { ("claude", Tokens::claude(&d["usage"])) };
            let at = d["at"].as_f64().unwrap_or(0.0);
            let call = Call { key: 0, at, model: threads::text(&d["model"]), t, limit: false, clash: false, summed: true };
            out.push((name.clone(), folder.clone(), kind, call));
        }
    }
    out
}

/// Totals over some model calls.
#[derive(Clone, Copy, Default, Serialize)]
pub struct Sum {
    total: i64,
    input: i64,
    read: i64,
    write: i64,
    output: i64,
    thinking: i64,
    cost: f64,
    saved: f64,
    calls: i64,
}

impl Sum {
    fn add(&mut self, c: &Call) {
        let (t, (cost, saved)) = (&c.t, c.price().unwrap_or_default());
        self.total += t.prompt() + t.output;
        self.input += t.input;
        self.read += t.read;
        self.write += t.write5m + t.write1h;
        self.output += t.output;
        self.thinking += t.thinking;
        self.cost += cost;
        self.saved += saved;
        self.calls += 1;
    }
}

/// The plan windows: Codex reports how much of each is used, Claude Code only says when one is full.
fn limits(codex: Option<(f64, Value)>, claude: Option<(f64, Value)>) -> Vec<Value> {
    let mut out = Vec::new();
    if let Some((seen, r)) = codex {
        for w in [&r["primary"], &r["secondary"]].into_iter().filter(|w| !w.is_null()) {
            out.push(json!({"tool": "codex", "minutes": w["window_minutes"], "used": w["used_percent"], "resets": w["resets_at"], "seen": seen}));
        }
    }
    if let Some((seen, q)) = claude {
        let minutes = match q["rateLimitType"].as_str().unwrap_or_default() {
            "five_hour" => 300,
            t if t.starts_with("seven_day") => 10080,
            _ => 0,
        };
        out.push(json!({"tool": "claude", "minutes": minutes, "used": null, "resets": q["resetsAt"], "seen": seen}));
    }
    out
}

/// What the ticket runs used, split by how each run went.
fn runs(tickets: &[Ticket], since: f64, until: f64, tool: &str) -> BTreeMap<&'static str, (i64, i64)> {
    let mut out: BTreeMap<&str, (i64, i64)> = BTreeMap::new();
    for r in tickets.iter().flat_map(|t| threads::list(t.other("runs"))) {
        let when = r["at"].as_f64().unwrap_or(0.0);
        if when < since || when >= until || !(tool.is_empty() || r["agent"] == tool) {
            continue;
        }
        let used = threads::number(&r["in"]) + threads::number(&r["out"]);
        let mut count = |name| {
            let n = out.entry(name).or_default();
            (n.0, n.1) = (n.0 + 1, n.1 + used);
        };
        count(if threads::yes(&r["resumed"]) { "resumed" } else { "new" });
        if threads::yes(&r["limit"]) {
            count("limit");
        } else if threads::yes(&r["failed"]) {
            count("failed");
        }
    }
    out
}

/// Usage between two times, for one project and one agent or, when empty, all of them.
pub fn report(threads: &Threads, since: f64, until: f64, project: &str, tool: &str) -> Result<Value, String> {
    let tickets = Tickets::at(threads.home()).list("")?;
    let mut files = Vec::new();
    for (kind, root) in [("claude", threads.claude_root()), ("codex", threads.codex_root()), ("grok", &threads.grok)] {
        let mut found = Vec::new();
        all_files(root, &mut found);
        files.extend(found.into_iter().filter(|p| threads::modified(p).is_some_and(|t| t >= since)).map(|p| (kind, p)));
    }
    files.sort();
    let each = files.len().div_ceil(8).max(1);
    let read: Vec<(&str, PathBuf, Arc<FileUse>)> = std::thread::scope(|s| {
        let parts: Vec<_> = files.chunks(each).map(|part| {
            s.spawn(move || part.iter().filter_map(|(k, p)| Some((*k, p.clone(), parsed(p, k)?))).collect::<Vec<_>>())
        }).collect();
        parts.into_iter().flat_map(|h| h.join().unwrap_or_default()).collect()
    });

    let mut homes: HashMap<String, String> = HashMap::new();
    let mut projects: BTreeSet<String> = BTreeSet::new();
    let mut seen: HashMap<u64, usize> = HashMap::new();
    let recorded = agent_calls(threads.home());
    let mut calls: Vec<(&str, String, &str, Call)> = Vec::new(); // agent, chat, folder, call
    let (mut codex_plan, mut claude_plan) = (None::<(f64, Value)>, None::<(f64, Value)>);
    let mut starts: BTreeMap<&str, (i64, i64, BTreeMap<&'static str, usize>)> = BTreeMap::new();
    let copied = threads.copied();
    for (kind, path, f) in &read {
        // In a copy of a Claude chat, only what Codex ran itself is new; a model is named from its first turn on.
        let copy = *kind == "codex" && threads::is_copied(path, &copied);
        let newest = if *kind == "codex" { &mut codex_plan } else { &mut claude_plan };
        if f.plan.as_ref().is_some_and(|p| newest.as_ref().is_none_or(|n| p.0 > n.0)) {
            newest.clone_from(&f.plan);
        }
        let home = homes.entry(f.cwd.clone()).or_insert_with(|| {
            tickets.iter().find(|t| t.copy == f.cwd).map_or_else(|| threads.home_of(&f.cwd), |t| t.project.clone())
        });
        if threads.is_project(Path::new(home)) {
            projects.insert(home.clone());
        }
        if !(project.is_empty() || home == project) || !(tool.is_empty() || *kind == tool) {
            continue;
        }
        // Grok reports a whole turn, so its first call cannot be measured separately.
        if let Some(s) = f.start.as_ref().filter(|s| *kind != "grok" && !copy && s.at >= since && s.at < until) {
            let all = starts.entry(kind).or_default();
            (all.0, all.1) = (all.0 + 1, all.1 + s.tokens);
            s.parts.iter().for_each(|(k, n)| *all.2.entry(k).or_default() += n);
        }
        let chat = format!("{kind}:{}", chat_of(path).0.display());
        for c in f.calls.iter().filter(|c| c.at >= since && c.at < until && !(copy && c.model.is_empty())) {
            // A resumed or forked session repeats earlier calls in its new file.
            if let Some(&i) = seen.get(&c.key) {
                if c.t.output > calls[i].3.t.output {
                    calls[i].3.t = c.t;
                }
                continue;
            }
            seen.insert(c.key, calls.len());
            calls.push((kind, chat.clone(), &f.cwd, c.clone()));
        }
    }

    // Agent turns belong to no chat: they are listed with an empty chat id and the agent's name as folder.
    for (name, home, kind, c) in &recorded {
        if threads.is_project(Path::new(home)) {
            projects.insert(home.clone());
        }
        if (project.is_empty() || home == project) && (tool.is_empty() || *kind == tool) && c.at >= since && c.at < until {
            calls.push((*kind, String::new(), name.as_str(), c.clone()));
        }
    }

    let (mut all, mut limit, mut clash) = (Sum::default(), Sum::default(), Sum::default());
    let mut by_agent: BTreeMap<&str, Sum> = BTreeMap::new();
    let mut agents: BTreeMap<&str, Sum> = BTreeMap::new();
    let mut hours: BTreeMap<(i64, &str), (i64, f64)> = BTreeMap::new();
    let mut chats: HashMap<String, (&str, Sum)> = HashMap::new();
    let mut folders: HashMap<&str, Sum> = HashMap::new();
    let mut unpriced: BTreeSet<String> = BTreeSet::new();
    for (kind, chat, cwd, c) in &calls {
        all.add(c);
        agents.entry(kind).or_default().add(c);
        let hour = hours.entry(((c.at / 3600.0) as i64 * 3600, kind)).or_default();
        (hour.0, hour.1) = (hour.0 + c.t.prompt() + c.t.output, hour.1 + c.price().map_or(0.0, |p| p.0));
        if chat.is_empty() {
            by_agent.entry(cwd).or_default().add(c);
        } else {
            chats.entry(chat.clone()).or_insert((kind, Sum::default())).1.add(c);
            folders.entry(cwd).or_default().add(c);
        }
        if c.limit {
            limit.add(c);
        }
        if c.clash {
            clash.add(c);
        }
        if c.price().is_none() {
            unpriced.insert(c.model.clone());
        }
    }
    let agents: Vec<Value> = agents.into_iter().map(|(name, sum)| {
        let n = chats.values().filter(|(k, _)| *k == name).count();
        json!({"tool": name, "sessions": n, "sum": sum})
    }).collect();
    let by_ticket: BTreeMap<&str, &Sum> = tickets.iter().filter_map(|t| Some((t.id.as_str(), folders.get(t.copy.as_str())?))).collect();
    let mut top: Vec<(&String, &Sum)> = chats.iter().map(|(id, (_, s))| (id, s)).collect();
    top.sort_by(|a, b| b.1.total.cmp(&a.1.total));
    let top: Vec<Value> = top.iter().take(10).map(|(id, sum)| {
        let (kind, path) = id.split_once(':').unwrap_or_default();
        let title = threads::title(Path::new(path), if kind == "codex" { "codex" } else { "claude" });
        json!({"id": id, "title": title, "sum": sum})
    }).collect();
    let starts: Vec<Value> = starts.into_iter().map(|(kind, (n, tokens, parts))| {
        // About 2.5 characters to a token, as measured by switching parts off; what is left is the tool's own
        // prompt, its tools and the request.
        let mut parts: Vec<(&str, i64)> = parts.into_iter().map(|(k, chars)| (k, chars as i64 * 2 / 5 / n)).filter(|p| p.1 > 0).collect();
        parts.sort_by_key(|p| -p.1);
        let rest = tokens / n - parts.iter().map(|p| p.1).sum::<i64>();
        parts.push(("System prompt, built-in tools and the request", rest.max(0)));
        json!({"tool": kind, "sessions": n, "tokens": tokens / n, "parts": parts})
    }).collect();
    let chat_sums: HashMap<&String, &Sum> = chats.iter().map(|(id, (_, s))| (id, s)).collect();
    Ok(json!({
        "all": all,
        "sessions": chats.len(),
        "agents": agents,
        "hours": hours.into_iter().map(|((t, tool), (n, cost))| json!([t, tool, n, cost])).collect::<Vec<_>>(),
        "projects": projects,
        "byAgent": by_agent,
        "tickets": by_ticket,
        "chats": chat_sums,
        "top": top,
        "runs": runs(&tickets, since, until, tool),
        "waste": {"limit": limit, "clash": clash},
        "starts": starts,
        "limits": limits(codex_plan, claude_plan),
        "unpriced": unpriced,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn write(path: PathBuf, text: impl AsRef<str>) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text.as_ref()).unwrap();
    }

    fn lines(records: &[Value]) -> String {
        records.iter().map(|r| format!("{r}\n")).collect()
    }

    /// The app and `gyoza view usage` give the same report for one home folder.
    #[test]
    fn matches_python() {
        let repo = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..").canonicalize().unwrap();
        let home = repo.join(format!("app/src-tauri/target/usage-{}", std::process::id()));
        let _ = fs::remove_dir_all(&home);
        let (site, other) = (home.join("site"), home.join("other"));
        fs::create_dir_all(&site).unwrap();
        fs::create_dir_all(&other).unwrap();
        let at = "2026-01-02T03:04:05.250Z";
        let later = "2026-01-02T03:05:05.500Z";

        let instruction = json!({"type": "attachment", "attachment": {"type": "instructions", "files": [
            {"path": site.join("CLAUDE.md"), "content": "Intro.\n<!-- knowledge-factory:start -->\nKnow it.\n<!-- knowledge-factory:end -->\nTail."},
            {"path": site.join(".claude/rules/style.md"), "content": "Be brief."}]}});
        let claude = home.join(".claude/projects/-site/chat-1.jsonl");
        write(claude.clone(), lines(&[
            instruction,
            json!({"type": "attachment", "attachment": {"type": "skill_listing", "content": ["skill one", "two"]}}),
            json!({"type": "attachment", "attachment": {"type": "mcp_instructions_delta", "addedBlocks": ["Connector text"]}}),
            json!({"type": "attachment", "attachment": {"type": "deferred_tools_delta", "addedLines": ["tool_a", "tool_b"]}}),
            json!({"type": "attachment", "attachment": {"type": "agent_listing_delta", "addedLines": ["helper"]}}),
            json!({"type": "attachment", "attachment": {"type": "hook_additional_context", "content": "Hook says hi"}}),
            json!({"type": "user", "cwd": site, "timestamp": at, "message": {"content": "fix the header"}}),
            json!({"type": "assistant", "timestamp": at, "requestId": "r1", "message": {"id": "m1", "model": "claude-sonnet-5-6[1m]",
                "usage": {"input_tokens": 1000, "cache_creation_input_tokens": 500, "cache_creation": {"ephemeral_1h_input_tokens": 200},
                          "cache_read_input_tokens": 300, "output_tokens": 100, "output_tokens_details": {"thinking_tokens": 40}}, "content": []}}),
            json!({"type": "assistant", "timestamp": at, "requestId": "r1", "message": {"id": "m1", "model": "claude-sonnet-5-6[1m]",
                "usage": {"input_tokens": 1000, "cache_creation_input_tokens": 500, "cache_creation": {"ephemeral_1h_input_tokens": 200},
                          "cache_read_input_tokens": 300, "output_tokens": 150, "output_tokens_details": {"thinking_tokens": 40}}, "content": []}}),
            json!({"type": "user", "timestamp": later, "message": {"content": "Bringing the footer into this branch left conflicts"}}),
            json!({"type": "assistant", "timestamp": later, "requestId": "r2", "message": {"id": "m2", "model": "claude-haiku-5-5",
                "usage": {"input_tokens": 100001, "cache_read_input_tokens": 200, "output_tokens": 50}, "content": []}}),
            json!({"type": "assistant", "timestamp": later, "error": "rate_limit", "quotaLimits": {"rateLimitType": "seven_day", "resetsAt": 1767400000},
                "message": {"id": "m3", "model": "<synthetic>", "usage": {}, "content": []}}),
        ]));
        let sub = home.join(".claude/projects/-site/chat-1/subagents/agent-a.jsonl");
        write(sub, lines(&[
            json!({"type": "user", "cwd": site, "timestamp": at, "message": {"content": "helper work"}}),
            json!({"type": "assistant", "timestamp": at, "requestId": "r3", "message": {"id": "m4", "model": "claude-haiku-4-5",
                "usage": {"input_tokens": 10, "output_tokens": 20}, "content": []}}),
        ]));
        let other_chat = home.join(".claude/projects/-other/chat-2.jsonl");
        write(other_chat.clone(), lines(&[
            json!({"type": "user", "cwd": other, "timestamp": at, "message": {"content": "other work"}}),
            json!({"type": "assistant", "timestamp": at, "requestId": "r4", "message": {"id": "m5", "model": "claude-opus-5-20260101",
                "usage": {"input_tokens": 4000, "output_tokens": 800}, "content": []}}),
            json!({"type": "user", "timestamp": "2025-12-31T00:00:00Z", "message": {"content": "old work"}}),
            json!({"type": "assistant", "timestamp": "2025-12-31T00:00:00Z", "requestId": "r5", "message": {"id": "m6", "model": "claude-opus-5",
                "usage": {"input_tokens": 99999, "output_tokens": 999}, "content": []}}),
        ]));

        let said = |text: &str| json!({"type": "response_item", "timestamp": at, "payload": {"type": "message", "role": "user", "content": [{"text": text}]}});
        let event = |payload: Value| json!({"type": "event_msg", "timestamp": at, "payload": payload});
        let token = |input: i64, cached: i64, output: i64, total: Value, rate: Value| event(json!({"type": "token_count",
            "rate_limits": rate, "info": {"last_token_usage": {"input_tokens": input, "cached_input_tokens": cached, "output_tokens": output},
            "total_token_usage": total}}));
        let codex = home.join(".codex/sessions/2026/01/02/rollout-1.jsonl");
        write(codex, lines(&[
            json!({"type": "session_meta", "timestamp": at, "payload": {"cwd": site}}),
            json!({"type": "turn_context", "timestamp": at, "payload": {"model": "gpt-5.6-sol"}}),
            said("add a footer"),
            token(5000, 1000, 300, json!({"input_tokens": 5000}), json!({"primary": {"window_minutes": 300, "used_percent": 42.5, "resets_at": 1767400000}, "secondary": null})),
            token(4000, 1000, 200, json!({"input_tokens": 5000}), json!({"primary": {"window_minutes": 300, "used_percent": 43, "resets_at": 1767400000}, "secondary": null})),
            said("Bringing the footer into this branch left conflicts"),
            token(300000, 10000, 1000, json!({"input_tokens": 305000}), json!({"primary": {"window_minutes": 300, "used_percent": 55, "resets_at": 1767410000}, "secondary": {"window_minutes": 10080, "used_percent": 10, "resets_at": 1767500000}})),
            event(json!({"type": "task_complete", "error": {"message": "You've hit your usage limit."}})),
        ]));

        let source = home.join("source.txt");
        write(source.clone(), "");
        let thread_id = "12345678-1234-1234-1234-123456789012";
        write(home.join(".codex/external_agent_session_imports.json"), json!([{"imported_thread_id": thread_id, "source_path": source}]).to_string());
        let copied = home.join(format!(".codex/sessions/2026/01/02/rollout-2026-01-02T03-04-05-{thread_id}.jsonl"));
        write(copied, lines(&[
            json!({"type": "session_meta", "timestamp": at, "payload": {"cwd": site}}),
            said("imported thread"),
            token(1234, 0, 10, json!({"input_tokens": 1234}), Value::Null),
            json!({"type": "turn_context", "timestamp": at, "payload": {"model": "gpt-5.3-codex"}}),
            token(1000, 100, 50, json!({"input_tokens": 2234}), Value::Null),
        ]));

        let grok = home.join(".gyoza/grok/grok-1.jsonl");
        write(grok, lines(&[
            json!({"type": "user", "cwd": site, "timestamp": "2026-01-02T05:00:00Z", "message": {"role": "user", "content": "run grok"}}),
            json!({"type": "assistant", "cwd": site, "timestamp": "2026-01-02T05:00:05Z", "message": {"role": "assistant", "content": [],
                "model": "grok-example", "usage": {"input_tokens": 1200, "cache_read_input_tokens": 300, "output_tokens": 80}}}),
        ]));

        write(home.join(".gyoza/agents/scout/agent.json"), json!({"project": site}).to_string());
        write(home.join(".gyoza/agents/scout/usage.jsonl"), lines(&[
            json!({"tool": "claude", "at": 1767323100.5, "model": "claude-sonnet-5-6", "usage": {"input_tokens": 200,
                "cache_read_input_tokens": 50, "cache_creation_input_tokens": 10, "cache_creation": {"ephemeral_1h_input_tokens": 4},
                "output_tokens": 30, "output_tokens_details": {"thinking_tokens": 12}}}),
            json!({"tool": "codex", "at": 1767323200.0, "model": "gpt-5.6-terra", "usage": {"input_tokens": 100,
                "cached_input_tokens": 20, "cache_write_input_tokens": 5, "output_tokens": 15, "reasoning_output_tokens": 3}}),
        ]));
        write(home.join(".gyoza/agents/helper/usage.jsonl"), lines(&[
            json!({"tool": "codex", "at": 1767323300.0, "model": "gpt-5.6-luna", "usage": {"input_tokens": 40, "output_tokens": 8}}),
        ]));
        write(home.join(".gyoza/tickets.json"), json!({"counts": {}, "items": [
            {"id": "SITE-1", "title": "Fix header", "project": site, "status": "doing", "copy": site, "runs": [
                {"at": 1767323400.0, "agent": "claude", "in": 100, "out": 20, "resumed": false, "limit": false, "failed": false},
                {"at": 1767323500.0, "agent": "claude", "in": 50, "out": 10, "resumed": true, "limit": true, "failed": false},
                {"at": 1767323600.0, "agent": "codex", "in": 30, "out": 5, "resumed": false, "limit": false, "failed": true},
                {"at": 1767000000.0, "agent": "claude", "in": 999, "out": 999, "resumed": false, "limit": false, "failed": false},
                {"at": 1767323700.0, "agent": "grok", "in": 7, "out": 3, "resumed": false, "limit": false, "failed": false}]},
            {"id": "OTHER-1", "title": "Other", "project": other, "status": "todo", "copy": other},
        ]}).to_string());

        let threads = Threads::at(home.clone(), home.join(".codex"));
        let python = |args: &[&str]| -> Value {
            let out = Command::new(repo.join(".venv/bin/python"))
                .args(["-m", "gyoza.cli", "view", "usage"]).args(args)
                .env("HOME", &home).env("PYTHONPATH", repo.join("src")).env_remove("CODEX_HOME")
                .output().unwrap();
            serde_json::from_str(&String::from_utf8_lossy(&out.stdout))
                .unwrap_or_else(|e| panic!("{e}: {}", String::from_utf8_lossy(&out.stderr)))
        };
        let (since, until) = (1767200000.0, 1767500000.0);
        let (s, u) = (since.to_string(), until.to_string());
        let rust = |project: &str, tool: &str| serde_json::to_value(report(&threads, since, until, project, tool).unwrap()).unwrap();
        assert_eq!(rust("", ""), python(&[&s, &u, "", ""]));
        assert_eq!(rust(site.to_str().unwrap(), "claude"), python(&[&s, &u, site.to_str().unwrap(), "claude"]));
        assert_eq!(rust("", "codex"), python(&[&s, &u, "", "codex"]));
    }
}
