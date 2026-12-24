// The person's own chats, read from where Claude Code and Codex keep them on this machine, grouped by
// project folder. The same results as src/gyoza/local.py, which `gyoza view ...` still uses.

use crate::images::{self, Shown};
use crate::tickets::Tickets;
use regex::{Captures, Regex};
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs::{self, File};
use std::io::{BufRead, BufReader};
use std::path::{Component, Path, PathBuf};
use std::sync::LazyLock;
use std::time::{SystemTime, UNIX_EPOCH};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

const DAYS: f64 = 60.0; // how far back the thread list goes
const LIVE: f64 = 30.0; // seconds after its last write that a chat still counts as running
const MESSAGE: usize = 4000; // characters kept of one message
const OUT: usize = 4000; // characters kept of one tool's input text or output
const TEMP: [&str; 4] = ["/tmp", "/private/tmp", "/private/var/folders", "/var/folders"];
const KNOWLEDGE: &str = "<!-- knowledge-factory:start -->";
const INSTRUCTIONS: [&str; 4] = ["CLAUDE.local.md", "AGENTS.override.md", "CLAUDE.md", "AGENTS.md"];

static REMINDER: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?s)<system-reminder>.*?</system-reminder>").unwrap());
/// The same patterns as knowledge_factory/importer.py: change both together.
static SECRETS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r"(lsv2_[A-Za-z0-9_]+|sk-[A-Za-z0-9_-]{16,}|gsk_[A-Za-z0-9]{16,}|AQ\.[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}",
        r"|AKIA[0-9A-Z]{16}|xox[abpr]-[A-Za-z0-9-]+|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+",
        r"|(?i:(password|passwd|secret|api[_-]?key|token)\s*[:=]\s*\S+))"
    ))
    .unwrap()
});
static EMAIL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[\w.+-]+@[\w-]+\.[\w.-]+").unwrap());
static IMAGE_TAG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?m)^</?image(?: name=\[[^>]*)?>$\n?").unwrap());
/// A command inside a script that an older Codex ran.
static CMD: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"tools\.(exec_command|apply_patch|view_image)\(\{?\s*(?:cmd|input|path)?\s*:?\s*("(?:[^"\\]|\\.)*"|`[^`]*`)"#).unwrap()
});
/// A JSON escape: a surrogate pair, half of one, or any other.
static ESCAPE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\\u[dD][89abAB][0-9a-fA-F]{2}\\u[dD][c-fC-F][0-9a-fA-F]{2}|\\u[dD][89a-fA-F][0-9a-fA-F]{2}|\\.").unwrap()
});

#[derive(Clone, Serialize)]
pub struct Thread {
    id: String,
    tool: &'static str,
    cwd: String,
    title: String,
    time: f64,
}

#[derive(Serialize)]
pub struct Project {
    path: String,
    name: String,
    time: f64,
    chats: Vec<Thread>,
    synced: bool,
}

/// One chat: in full, unchanged since it was last read, or not a chat file.
#[derive(Serialize)]
#[serde(untagged)]
pub enum Chat {
    Full { id: String, tool: String, time: f64, turns: Vec<Turn>, moments: Value, taught: Vec<Value> },
    Same { id: String, time: f64, same: bool },
    Missing { id: String, turns: [(); 0] },
}

/// Fresh input, cache write, cache read and output of one API call or of a whole turn.
#[derive(Clone, Default, Serialize)]
struct Counts {
    input: i64,
    cache_write: i64,
    cache_read: i64,
    output: i64,
}

/// One turn's token use: the four counts, the last call's context size, cache hit percent and window.
#[derive(Clone, Serialize)]
struct Usage {
    input: i64,
    cache_write: i64,
    cache_read: i64,
    output: i64,
    context: i64,
    hit: i64,
    window: i64,
    model: String,
    by_model: BTreeMap<String, Counts>,
}

impl Default for Usage {
    fn default() -> Self {
        Self { input: 0, cache_write: 0, cache_read: 0, output: 0, context: 0, hit: 0, window: 0, model: String::new(), by_model: BTreeMap::new() }
    }
}

/// One request with everything the agent did after it.
#[derive(Serialize)]
pub struct Turn {
    time: Option<String>,
    #[serde(skip)]
    end: Option<String>,
    request: String,
    images: Vec<String>,
    cwd: String,
    steps: Vec<Step>,
    tokens: Usage,
    ms: i64,
}

#[derive(Serialize)]
#[serde(tag = "t", rename_all = "lowercase")]
enum Step {
    Text {
        text: String,
        #[serde(skip_serializing_if = "Vec::is_empty")]
        images: Vec<String>,
    },
    Think { text: String },
    Setup { text: String },
    Tool(Tool),
}

#[derive(Default, Serialize)]
struct Tool {
    name: String,
    input: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    out: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    patch: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    images: Vec<String>,
}

pub struct Threads {
    home: PathBuf,
    claude: PathBuf,
    codex: PathBuf,
}

impl Threads {
    pub fn open() -> Result<Self, String> {
        let home = PathBuf::from(std::env::var("HOME").map_err(|_| "HOME is not set.")?);
        let codex = std::env::var("CODEX_HOME").map_or_else(|_| home.join(".codex"), PathBuf::from);
        Ok(Self::at(home, codex))
    }

    fn at(home: PathBuf, codex: PathBuf) -> Self {
        Self { claude: home.join(".claude/projects"), codex: codex.join("sessions"), home }
    }

    /// Project folders with their chats, most recently used first, then added folders without any.
    pub fn projects(&self, older: bool) -> Vec<Project> {
        let mut found: Vec<(String, Vec<Thread>)> = Vec::new();
        let mut at: HashMap<String, usize> = HashMap::new();
        let since = if older { 0.0 } else { now() - DAYS * 86400.0 };
        for c in self.chats(since) {
            let path = self.home_of(&c.cwd);
            let i = *at.entry(path.clone()).or_insert_with(|| {
                found.push((path, vec![]));
                found.len() - 1
            });
            found[i].1.push(c);
        }
        for folder in self.added() {
            if !at.contains_key(&folder) && Path::new(&folder).is_dir() {
                found.push((folder, vec![]));
            }
        }
        found.into_iter().map(|(path, chats)| Project {
            name: file_name(&path),
            time: chats.first().map_or(0.0, |c| c.time),
            synced: synced(Path::new(&path)),
            chats,
            path,
        }).collect()
    }

    /// The chats being written right now, whoever started them.
    pub fn live(&self) -> Vec<Thread> {
        self.chats(now() - LIVE)
    }

    /// One chat in full. A file that has not changed after `since` is not read again.
    pub fn read(&self, id: String, since: f64) -> Result<Chat, String> {
        let (tool, path) = id.split_once(':').unwrap_or((&id, ""));
        let path = Path::new(path);
        let ours = [&self.claude, &self.codex].iter().any(|root| path.starts_with(root))
            && !path.components().any(|c| c == Component::ParentDir);
        // The time is taken before reading, so a write during the read is seen next time.
        let Some(time) = modified(path).filter(|_| ours) else {
            return Ok(Chat::Missing { id, turns: [] });
        };
        if time <= since {
            return Ok(Chat::Same { id, time, same: true });
        }
        let text = fs::read(path).map_err(|e| format!("Could not read this chat: {e}"))?;
        let text = String::from_utf8_lossy(&text);
        let stem = path.file_stem().unwrap_or_default().to_string_lossy();
        let (turns, session) = if tool == "codex" {
            (codex_turns(&text, &self.home), stem.get(stem.len().saturating_sub(36)..).unwrap_or(&stem)) // the file name ends with the session id
        } else {
            (claude_turns(&text, &self.home), &*stem)
        };
        let (moments, taught) = self.noticed(session);
        Ok(Chat::Full { tool: tool.into(), time, turns, moments, taught, id })
    }

    /// Every chat changed at or after `since`, newest first.
    fn chats(&self, since: f64) -> Vec<Thread> {
        let claude = files(&self.claude, 1).into_iter().map(|p| (p, "claude"));
        let codex = files(&self.codex, 3).into_iter().map(|p| (p, "codex"));
        let mut out: Vec<Thread> = claude.chain(codex)
            .filter_map(|(path, tool)| {
                let time = modified(&path).filter(|t| *t >= since)?;
                head(&path, tool, time).filter(|c| self.is_project(Path::new(&c.cwd)))
            })
            .collect();
        out.sort_by(|a, b| b.time.total_cmp(&a.time));
        out
    }

    /// A folder the person works in: it still exists and is not a temporary or agent folder.
    fn is_project(&self, folder: &Path) -> bool {
        let own = [self.home.join(".gyoza"), self.home.join(".knowledge-factory")];
        let skip = own.iter().any(|o| folder.starts_with(o)) || TEMP.iter().any(|t| folder.starts_with(t));
        (!skip || self.is_copy(folder)) && folder.is_dir()
    }

    /// Whether a thread works here in its own copy of a repo.
    fn is_copy(&self, folder: &Path) -> bool {
        let copies = self.home.join(".gyoza/worktrees");
        folder.starts_with(&copies) && folder != copies
    }

    /// The project a chat belongs to: a thread's copy counts as the repo it was copied from.
    fn home_of(&self, cwd: &str) -> String {
        let repo = if self.is_copy(Path::new(cwd)) { main_repo(Path::new(cwd)) } else { None };
        repo.map_or_else(|| cwd.into(), |r| r.to_string_lossy().into_owned())
    }

    /// Folders the person added, and folders with tickets.
    fn added(&self) -> BTreeSet<String> {
        let saved = fs::read_to_string(self.home.join(".gyoza/projects.jsonl")).unwrap_or_default();
        let tickets = Tickets::at(&self.home).list("").unwrap_or_default();
        saved.lines().filter_map(|l| serde_json::from_str(l).ok()).chain(tickets.into_iter().map(|t| t.project)).collect()
    }

    /// What the knowledge factory saw in one chat: the problems it noted, and the lessons and memories
    /// that cite it. The factory names a chat by the first 12 characters of its session id.
    fn noticed(&self, session: &str) -> (Value, Vec<Value>) {
        let (key, factory) = (cut(session, 12), self.home.join(".knowledge-factory"));
        let text = |path: PathBuf| fs::read_to_string(path).unwrap_or_default();
        let moments = record(&text(factory.join("moments").join(format!("{key}.json"))))
            .and_then(|mut d| d.get_mut("moments").map(Value::take))
            .unwrap_or_else(|| json!([]));
        let taught = text(factory.join("learned.jsonl")).lines().filter_map(record)
            .filter(|d| list(&d["evidence"]).iter().any(|e| e == key))
            .collect();
        (moments, taught)
    }
}

/// The .jsonl files exactly `depth` folders below `root`.
fn files(root: &Path, depth: usize) -> Vec<PathBuf> {
    let inside = fs::read_dir(root).into_iter().flatten().flatten().map(|e| e.path());
    if depth == 0 {
        return inside.filter(|p| p.extension().is_some_and(|x| x == "jsonl")).collect();
    }
    inside.flat_map(|p| files(&p, depth - 1)).collect()
}

fn now() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0.0, |d| d.as_secs_f64())
}

/// When a file last changed, computed as Python's st_mtime is.
fn modified(path: &Path) -> Option<f64> {
    let since = fs::metadata(path).ok()?.modified().ok()?.duration_since(UNIX_EPOCH).ok()?;
    Some(since.as_secs() as f64 + 1e-9 * f64::from(since.subsec_nanos()))
}

fn file_name(path: &str) -> String {
    Path::new(path).file_name().unwrap_or_default().to_string_lossy().into_owned()
}

/// Whether this folder's instruction files carry the person's knowledge.
fn synced(folder: &Path) -> bool {
    INSTRUCTIONS.iter().any(|f| fs::read(folder.join(f)).is_ok_and(|t| String::from_utf8_lossy(&t).contains(KNOWLEDGE)))
}

/// The main checkout a folder belongs to, from git's own files, or None outside git.
fn main_repo(folder: &Path) -> Option<PathBuf> {
    let git = folder.ancestors().map(|f| f.join(".git")).find(|g| g.exists())?;
    let mut common = git.clone();
    if git.is_file() {
        let dir = fs::read_to_string(&git).ok()?;
        common = git.parent()?.join(dir.strip_prefix("gitdir:")?.trim());
        if let Ok(shared) = fs::read_to_string(common.join("commondir")) {
            common.push(shared.trim());
        }
    }
    Some(fs::canonicalize(common).ok()?.parent()?.into())
}

/// Folder and first request of a session, from the first lines of its file.
fn head(path: &Path, tool: &'static str, time: f64) -> Option<Thread> {
    let (mut cwd, mut title) = (String::new(), String::new());
    for line in BufReader::new(File::open(path).ok()?).split(b'\n').take(401) {
        if !cwd.is_empty() && !title.is_empty() {
            break;
        }
        let Some(d) = record(&String::from_utf8_lossy(&line.ok()?)) else { continue };
        let said = if tool == "codex" {
            let p = &d["payload"];
            if d["type"] == "session_meta" {
                cwd = text(&p["cwd"]);
                continue;
            }
            if p["type"] == "message" && p["role"] == "user" { codex_request(p) } else { None }
        } else if d["type"] == "user" && !yes(&d["isMeta"]) && !yes(&d["isSidechain"]) {
            if cwd.is_empty() {
                cwd = text(&d["cwd"]);
            }
            claude_request(&d["message"]["content"])
        } else {
            None
        };
        title = said.unwrap_or(title);
    }
    if cwd.is_empty() {
        return None;
    }
    let title = if title.is_empty() { "(no message)" } else { cut(split_lines(&title).next().unwrap_or_default(), 120) };
    Some(Thread { id: format!("{tool}:{}", path.display()), tool, title: title.into(), cwd, time })
}

/// One line of a chat file. Half of a surrogate pair, left where a tool cut an emoji, becomes "\ufffd".
fn record(line: &str) -> Option<Value> {
    serde_json::from_str(line).ok().or_else(|| {
        let whole = ESCAPE.replace_all(line, |m: &Captures| if m[0].len() == 6 { r"\ufffd".into() } else { m[0].to_string() });
        serde_json::from_str(&whole).ok()
    })
}

fn text(v: &Value) -> String {
    v.as_str().unwrap_or_default().into()
}

fn list(v: &Value) -> &[Value] {
    v.as_array().map_or(&[], Vec::as_slice)
}

fn yes(v: &Value) -> bool {
    v.as_bool().unwrap_or(false)
}

fn number(v: &Value) -> i64 {
    v.as_i64().unwrap_or(0)
}

/// The first `n` characters.
fn cut(text: &str, n: usize) -> &str {
    text.char_indices().nth(n).map_or(text, |(i, _)| &text[..i])
}

/// Whitespace and line ends as Python counts them, so both sides cut text in the same places.
fn space(c: char) -> bool {
    c.is_whitespace() || ('\x1c'..='\x1f').contains(&c)
}

fn split_lines(text: &str) -> impl Iterator<Item = &str> {
    text.split_terminator(|c| matches!(c, '\n' | '\r' | '\x0b' | '\x0c' | '\x1c'..='\x1e' | '\u{85}' | '\u{2028}' | '\u{2029}'))
}

/// A message without injected reminders, secrets and email addresses, cut if it is very long.
fn clean(text: &str) -> String {
    let text = REMINDER.replace_all(text, "");
    let text = SECRETS.replace_all(&text, "[removed]");
    let text = EMAIL.replace_all(&text, "[email]");
    let text = text.trim_matches(space);
    let kept = cut(text, MESSAGE);
    if kept.len() == text.len() { kept.into() } else { format!("{kept} [...]") }
}

/// Text made safe and small enough to show; keeps its indentation.
fn trim_text(text: &str, n: usize) -> String {
    let indent = &text[..text.len() - text.trim_start_matches(space).len()];
    cut(&format!("{indent}{}", clean(cut(text, n * 2))), n).into()
}

/// trim_text() for every text inside a tool's input. Long lists and objects are cut too.
fn trim(v: &Value) -> Value {
    match v {
        Value::String(s) => trim_text(s, OUT).into(),
        Value::Array(a) => a.iter().take(200).map(trim).collect(),
        Value::Object(o) => o.iter().take(40).map(|(k, x)| (k.clone(), trim(x))).collect::<Map<_, _>>().into(),
        _ => v.clone(),
    }
}

/// A tool's input, or an empty object when it has none.
fn input(v: &Value) -> Value {
    if v.is_null() { json!({}) } else { trim(v) }
}

fn trim_patch(lines: impl Iterator<Item = String>) -> Option<Vec<String>> {
    Some(lines.take(200).map(|l| trim_text(&l, 400)).collect())
}

/// The text of a message or tool result: as it is, or joined from its text blocks.
fn claude_text(content: &Value) -> String {
    match content {
        Value::String(s) => s.clone(),
        _ => list(content).iter().filter(|b| b["type"] == "text").map(|b| text(&b["text"])).collect::<Vec<_>>().join("\n"),
    }
}

fn codex_text(content: &Value) -> String {
    list(content).iter().filter(|b| b.is_object()).map(|b| text(&b["text"])).collect::<Vec<_>>().join("\n")
}

/// What the person asked, or None for text the tool put there itself.
fn claude_request(content: &Value) -> Option<String> {
    let said = clean(&claude_text(content));
    let own = ["<command-", "<local-command", "Caveat:"].iter().any(|s| said.starts_with(s));
    (!said.is_empty() && !own).then_some(said)
}

/// A Codex message without the marker lines it puts around each image.
fn codex_said(content: &Value) -> String {
    clean(&IMAGE_TAG.replace_all(&codex_text(content), ""))
}

fn codex_request(message: &Value) -> Option<String> {
    let said = codex_said(&message["content"]);
    let own = ["<environment_context>", "<user_instructions>", "# AGENTS.md"].iter().any(|s| said.starts_with(s));
    (!said.is_empty() && !own).then_some(said)
}

fn seconds(stamp: &Option<String>) -> Option<f64> {
    let at = OffsetDateTime::parse(stamp.as_deref()?, &Rfc3339).ok()?;
    Some((at.unix_timestamp_nanos() / 1000) as f64 / 1e6)
}

impl Turn {
    /// `pics` are images inside the message itself, used when it does not list them as attached files.
    fn new(stamp: Option<String>, request: String, cwd: String, pics: Vec<String>) -> Self {
        let (request, listed) = images::attached(&request);
        let images = if listed.is_empty() { pics } else { listed };
        Self { end: stamp.clone(), time: stamp, request, images, cwd, steps: vec![], tokens: Usage::default(), ms: 0 }
    }

    /// The times the turn started and now ends, in seconds.
    fn span(&self, stamp: &Option<String>) -> (f64, f64) {
        (seconds(&self.time).unwrap_or(0.0), seconds(stamp).unwrap_or(0.0))
    }

    /// Moves the turn's end to this record's time and updates how long the turn took.
    fn until(&mut self, stamp: Option<String>) {
        self.end = stamp.or(self.end.take());
        if let (Some(a), Some(b)) = (seconds(&self.time), seconds(&self.end)) {
            self.ms = if b > a { ((b - a) * 1000.0) as i64 } else { 0 };
        }
    }

    fn say(&mut self, text: String) {
        if !text.is_empty() {
            self.steps.push(Step::Text { text, images: vec![] });
        }
    }

    fn tool(&mut self, tool: Tool) {
        self.steps.push(Step::Tool(tool));
    }
}

/// The tool call at this turn and step.
fn call_at(turns: &mut [Turn], (turn, step): (usize, usize)) -> Option<&mut Tool> {
    match turns.get_mut(turn)?.steps.get_mut(step)? {
        Step::Tool(tool) => Some(tool),
        _ => None,
    }
}

/// The lines a session-start hook told the model.
fn hook_lines(content: &Value) -> impl Iterator<Item = String> {
    let said = match content {
        Value::String(s) => s.clone(),
        _ => list(content).iter().map(text).collect::<Vec<_>>().join("\n"),
    };
    // Short lines could be anyone's words.
    let lines: Vec<String> = split_lines(&said).map(|x| clean(x).trim_matches('`').into()).filter(|x: &String| x.chars().count() >= 20).collect();
    lines.into_iter()
}

/// A reply split into the hook lines it opens by repeating, with or without a code fence, and the rest.
fn split_setup(said: &str, hooked: &HashSet<String>) -> (String, String) {
    let lines: Vec<&str> = split_lines(said).collect();
    let key = |x: &str| clean(x).trim_matches('`').to_string();
    let (mut copied, mut found, mut fenced, mut end) = (Vec::new(), Vec::new(), false, 0);
    for (i, line) in lines.iter().enumerate() {
        let bare = line.trim_matches(space);
        if bare.starts_with("```") {
            if !fenced && !lines.get(i + 1).is_some_and(|next| hooked.contains(&key(next))) {
                break;
            }
            fenced = !fenced;
        } else if hooked.contains(&key(line)) {
            found.push(bare.trim_matches('`'));
        } else if !bare.is_empty() {
            break;
        }
        if !fenced && !bare.is_empty() {
            (copied, end) = (found.clone(), i + 1);
        }
    }
    if copied.is_empty() {
        return (String::new(), said.into());
    }
    (copied.join("\n"), lines[end..].join("\n").trim_matches(space).into())
}

/// The images one tool call gave, kept on its step.
fn add_images(call: &mut Tool, span: (f64, f64), cwd: &str, result: &Value, shown: &mut Shown, home: &Path) {
    let said = json!([call.input, call.out.as_deref().unwrap_or_default()]);
    let pics = images::of_step(&said, result, cwd, span, shown, home);
    if !pics.is_empty() {
        call.images = pics;
    }
}

/// The model's context window in tokens, or 0 when it is not known.
fn window_of(model: &str, given: i64) -> i64 {
    if given > 0 {
        return given;
    }
    let m = model.to_ascii_lowercase().replace('_', "-");
    if m.is_empty() || ["opus", "sonnet", "haiku", "fable"].contains(&m.as_str()) {
        return 0;
    }
    if m.contains("gpt-5") || m.ends_with("codex") || m.contains("-codex") {
        return 272_000; // Codex CLI's default window for GPT-5 and Codex models
    }
    if m.contains("gpt-4.1") {
        return 1_047_576;
    }
    if m.contains("gpt-4o") || m.contains("gpt-4-turbo") {
        return 128_000;
    }
    if o_series(&m) {
        return 200_000;
    }
    if m.contains("claude") || ["opus", "sonnet", "haiku", "fable", "mythos"].iter().any(|x| m.contains(x)) {
        // 4.6 and later, and the 5.x line, keep 1M tokens. Earlier Claude models keep 200k.
        return if claude_1m(&m) { 1_000_000 } else { 200_000 };
    }
    0
}

fn o_series(m: &str) -> bool {
    m.split('-').any(|p| matches!(p, "o1" | "o3" | "o4"))
}

fn claude_1m(m: &str) -> bool {
    ["opus", "sonnet", "haiku", "fable", "mythos"].iter().any(|family| {
        m.find(family).is_some_and(|i| {
            let rest = m[i + family.len()..].strip_prefix('-').unwrap_or(&m[i + family.len()..]);
            rest.starts_with('5') || ["4-6", "4-7", "4-8", "4-9"].iter().any(|v| rest.starts_with(v))
        })
    })
}

fn hit_of(read: i64, total: i64) -> i64 {
    if total > 0 { (100 * read + total / 2) / total } else { 0 }
}

fn claude_call(u: &Value) -> Counts {
    Counts { input: number(&u["input_tokens"]), cache_write: number(&u["cache_creation_input_tokens"]),
        cache_read: number(&u["cache_read_input_tokens"]), output: number(&u["output_tokens"]) }
}

fn codex_call(u: &Value) -> Counts {
    let (cached, write, total) = (number(&u["cached_input_tokens"]), number(&u["cache_write_input_tokens"]), number(&u["input_tokens"]));
    Counts { input: (total - cached - write).max(0), cache_write: write, cache_read: cached, output: number(&u["output_tokens"]) }
}

fn any_count(c: &Counts) -> bool {
    c.input != 0 || c.cache_write != 0 || c.cache_read != 0 || c.output != 0
}

fn shift(dst: &mut Counts, src: &Counts, sign: i64) {
    dst.input += sign * src.input;
    dst.cache_write += sign * src.cache_write;
    dst.cache_read += sign * src.cache_read;
    dst.output += sign * src.output;
}

/// Adds one API call to the turn and keeps that call's context size as the turn's context.
fn apply_call(tokens: &mut Usage, call: &Counts, model: &str, context: i64, window: i64) {
    let mut sum = Counts { input: tokens.input, cache_write: tokens.cache_write, cache_read: tokens.cache_read, output: tokens.output };
    shift(&mut sum, call, 1);
    tokens.input = sum.input;
    tokens.cache_write = sum.cache_write;
    tokens.cache_read = sum.cache_read;
    tokens.output = sum.output;
    if !model.is_empty() {
        shift(tokens.by_model.entry(model.into()).or_default(), call, 1);
        tokens.model = model.into();
    }
    tokens.context = context;
    if window > 0 {
        tokens.window = window;
    }
}

/// Takes back a streaming chunk's usage so a later chunk of the same message can replace it.
fn drop_call(tokens: &mut Usage, call: &Counts, model: &str) {
    let mut sum = Counts { input: tokens.input, cache_write: tokens.cache_write, cache_read: tokens.cache_read, output: tokens.output };
    shift(&mut sum, call, -1);
    tokens.input = sum.input;
    tokens.cache_write = sum.cache_write;
    tokens.cache_read = sum.cache_read;
    tokens.output = sum.output;
    if let Some(slot) = tokens.by_model.get_mut(model) {
        shift(slot, call, -1);
        if slot.input == 0 && slot.cache_write == 0 && slot.cache_read == 0 && slot.output == 0 {
            tokens.by_model.remove(model);
        }
    }
}

/// Adds the images each turn's closing text names, then the cache hit and window of its tokens.
fn finish(mut turns: Vec<Turn>, home: &Path) -> Vec<Turn> {
    for t in &mut turns {
        let span = t.span(&t.end);
        let last = t.steps.iter_mut().rev().find_map(|s| match s {
            Step::Text { text, images } => Some((text, images)),
            _ => None,
        });
        if let Some((text, pics)) = last {
            *pics = images::written(&json!(text), &t.cwd, span, home);
        }
        let total = t.tokens.input + t.tokens.cache_write + t.tokens.cache_read;
        t.tokens.hit = hit_of(t.tokens.cache_read, total);
        if t.tokens.window == 0 {
            t.tokens.window = window_of(&t.tokens.model, 0);
        }
    }
    turns
}

/// Each person message with what the agent did after it, in order: its text, thinking and tool calls
/// (input, output, and for edits the changed lines).
fn claude_turns(file: &str, home: &Path) -> Vec<Turn> {
    let mut shown = Shown::new();
    let mut out: Vec<Turn> = Vec::new();
    let mut calls: HashMap<String, (usize, usize)> = HashMap::new();
    let mut hooked: HashSet<String> = HashSet::new(); // hook lines not yet checked against a reply
    let mut seen: HashMap<String, (Counts, String)> = HashMap::new(); // last usage of each assistant message id
    for d in file.lines().filter_map(record) {
        if d["attachment"]["hookEvent"] == "SessionStart" {
            hooked.extend(hook_lines(&d["attachment"]["content"]));
        }
        if yes(&d["isSidechain"]) || yes(&d["isMeta"]) {
            continue;
        }
        let (msg, stamp) = (&d["message"], d["timestamp"].as_str().map(String::from));
        let content = &msg["content"];
        if d["type"] == "user" {
            let blocks = list(content).iter().filter(|b| b["type"] == "image");
            let pics: Vec<String> = blocks.flat_map(|b| images::inline(b, home)).collect();
            let said = claude_request(content);
            if said.is_some() || (!pics.is_empty() && clean(&claude_text(content)).is_empty()) {
                out.push(Turn::new(stamp, said.unwrap_or_default(), text(&d["cwd"]), pics));
                shown = images::known(&out[out.len() - 1].images);
                seen.clear();
                continue;
            }
            for b in list(content).iter().filter(|b| b["type"] == "tool_result") {
                let at = b["tool_use_id"].as_str().and_then(|id| calls.get(id));
                let Some(last) = out.last() else { continue };
                let (span, cwd) = (last.span(&stamp), last.cwd.clone());
                let Some(call) = at.and_then(|at| call_at(&mut out, *at)) else { continue };
                call.out = Some(trim_text(&claude_text(&b["content"]), OUT));
                call.error = Some(yes(&b["is_error"]));
                add_images(call, span, &cwd, &b["content"], &mut shown, home);
                let hunks = list(&d["toolUseResult"]["structuredPatch"]);
                if !hunks.is_empty() {
                    call.patch = trim_patch(hunks.iter().flat_map(|h| {
                        let start = if h["oldStart"].is_null() { String::new() } else { h["oldStart"].to_string() };
                        [format!("@@ {start}")].into_iter().chain(list(&h["lines"]).iter().map(text))
                    }));
                }
            }
        } else if d["type"] == "assistant" {
            let turn = out.len().wrapping_sub(1);
            let Some(t) = out.last_mut() else { continue };
            t.until(stamp);
            for b in list(content) {
                if b["type"] == "text" {
                    let said = clean(&text(&b["text"]));
                    if said.is_empty() {
                        continue;
                    }
                    let (setup, rest) = split_setup(&said, &hooked);
                    hooked.clear();
                    if !setup.is_empty() {
                        t.steps.push(Step::Setup { text: setup });
                    }
                    t.say(rest);
                } else if b["type"] == "thinking" {
                    let text = clean(&text(&b["thinking"]));
                    if !text.is_empty() {
                        t.steps.push(Step::Think { text });
                    }
                } else if b["type"] == "tool_use" {
                    calls.insert(text(&b["id"]), (turn, t.steps.len()));
                    t.tool(Tool { name: b["name"].as_str().unwrap_or("?").into(), input: input(&b["input"]), ..Tool::default() });
                }
            }
            let call = claude_call(&msg["usage"]);
            if any_count(&call) {
                let (model, mid) = (text(&msg["model"]), text(&msg["id"]));
                if !mid.is_empty() {
                    if let Some((prev, was)) = seen.get(&mid).cloned() {
                        drop_call(&mut t.tokens, &prev, &was);
                    }
                }
                apply_call(&mut t.tokens, &call, &model, call.input + call.cache_write + call.cache_read, 0);
                if !mid.is_empty() {
                    seen.insert(mid, (call, model));
                }
            }
        }
    }
    finish(out, home)
}

/// claude_turns() for a Codex session file. Newer files record each finished step on its own;
/// older ones only hold the scripts the agent ran, so commands are read out of those.
fn codex_turns(file: &str, home: &Path) -> Vec<Turn> {
    let mut shown = Shown::new();
    let mut out: Vec<Turn> = Vec::new();
    let mut calls: HashMap<String, (usize, usize)> = HashMap::new();
    let mut cwd = String::new();
    let (mut model, mut window) = (String::new(), 0);
    let mut prev: Option<(i64, i64, i64, i64)> = None; // last total_token_usage, to skip a repeated token_count
    let items = file.contains(r#""item_completed""#);
    for d in file.lines().filter_map(record) {
        let (p, stamp) = (&d["payload"], d["timestamp"].as_str().map(String::from));
        let (group, kind) = (d["type"].as_str().unwrap_or_default(), p["type"].as_str().unwrap_or_default());
        if group == "session_meta" {
            cwd = text(&p["cwd"]);
            if !text(&p["model"]).is_empty() {
                model = text(&p["model"]);
            }
            continue;
        }
        if group == "turn_context" {
            if !text(&p["model"]).is_empty() {
                model = text(&p["model"]);
            }
            continue;
        }
        if group == "response_item" && kind == "message" && p["role"] == "user" {
            let pics = images::inline(&p["content"], home);
            let said = codex_request(p);
            if said.is_some() || (!pics.is_empty() && codex_said(&p["content"]).is_empty()) {
                out.push(Turn::new(stamp.clone(), said.unwrap_or_default(), cwd.clone(), pics));
                shown = images::known(&out[out.len() - 1].images);
            }
        }
        let turn = out.len().wrapping_sub(1);
        let Some(t) = out.last_mut() else { continue };
        let at = stamp.clone();
        t.until(stamp);
        let span = t.span(&at);
        match (group, kind) {
            ("response_item", "message") if p["role"] == "assistant" => t.say(codex_said(&p["content"])),
            ("event_msg", "task_complete") if p["error"].is_object() => t.say(clean(&text(&p["error"]["message"]))),
            ("event_msg", "token_count") => {
                let info = &p["info"];
                let (u, totals) = (&info["last_token_usage"], &info["total_token_usage"]);
                let key = totals.is_object().then(|| (number(&totals["input_tokens"]), number(&totals["cached_input_tokens"]),
                    number(&totals["cache_write_input_tokens"]), number(&totals["output_tokens"])));
                let call = codex_call(u);
                let given = number(&info["model_context_window"]);
                if given > 0 {
                    window = given;
                }
                if any_count(&call) && (key.is_none() || key != prev) {
                    apply_call(&mut t.tokens, &call, &model, number(&u["input_tokens"]), window);
                    if key.is_some() {
                        prev = key;
                    }
                }
            }
            ("event_msg", "item_completed") => {
                let Some(mut tool) = codex_item(&p["item"]) else { continue };
                add_images(&mut tool, span, &t.cwd, &p["item"]["result"], &mut shown, home);
                if p["item"]["type"] == "ImageView" {
                    // shown even if the file is older than this turn
                    let path = text(&tool.input["path"]);
                    let seen: Shown = images::known(std::slice::from_ref(&path)).difference(&shown).cloned().collect();
                    if !seen.is_empty() {
                        tool.images = vec![path];
                        shown.extend(seen);
                    }
                }
                t.tool(tool);
            }
            ("response_item", "function_call" | "custom_tool_call") if !items => {
                for tool in codex_script(p) {
                    calls.insert(text(&p["call_id"]), (turn, t.steps.len()));
                    t.tool(tool);
                }
            }
            ("response_item", "function_call_output" | "custom_tool_call_output") if !items => {
                let said = p["output"].as_str().map_or_else(|| codex_text(&p["output"]), String::from);
                let cwd = t.cwd.clone();
                if let Some(call) = calls.get(&text(&p["call_id"])).and_then(|at| call_at(&mut out, *at)) {
                    call.out = Some(trim_text(&said, OUT));
                    add_images(call, span, &cwd, &p["output"], &mut shown, home);
                }
            }
            _ => {}
        }
    }
    finish(out, home)
}

/// A finished step in a newer Codex file.
fn codex_item(it: &Value) -> Option<Tool> {
    let tool = |name: &str, input: Value| Tool { name: name.into(), input, ..Tool::default() };
    Some(match it["type"].as_str()? {
        "CommandExecution" => {
            let (cmd, code) = (&it["command"], &it["exit_code"]);
            let cmd = cmd.as_array().and_then(|a| a.last()).unwrap_or(cmd);
            Tool {
                out: Some(trim_text(&text(&it["aggregated_output"]), OUT)),
                error: Some(!(code.is_null() || code == 0 || code == "0")),
                ..tool("shell", json!({ "command": trim(cmd) }))
            }
        }
        "FileChange" => {
            let none = Map::new();
            let changes = it["changes"].as_object().unwrap_or(&none);
            let lines = changes.iter().flat_map(|(file, change)| {
                let diff = text(&change["unified_diff"]).replace("\r\n", "\n");
                let lines: Vec<String> = split_lines(&diff).filter(|l| !l.starts_with("@@ -")).map(String::from).collect();
                [format!("@@ {}", file_name(file))].into_iter().chain(lines)
            });
            Tool { patch: trim_patch(lines), ..tool("patch", json!({ "files": changes.keys().collect::<Vec<_>>() })) }
        }
        "Extension" => tool("web search", json!({ "query": it.get("query").map_or_else(|| "".into(), trim) })),
        "McpToolCall" => Tool {
            error: Some(it["status"] == "failed"),
            ..tool(it["tool"].as_str().unwrap_or("?"), input(&it["arguments"]))
        },
        "ImageView" => tool("view image", json!({ "path": text(&it["path"]).trim_start_matches("file://") })),
        _ => return None,
    })
}

/// The commands in a tool call of an older Codex file, or the call itself when it holds none.
fn codex_script(p: &Value) -> Vec<Tool> {
    let raw = p["arguments"].as_str().filter(|a| !a.is_empty()).or(p["input"].as_str()).unwrap_or_default();
    let found: Vec<Tool> = CMD.captures_iter(raw).map(|m| {
        let arg = serde_json::from_str(&m[2]).unwrap_or_else(|_| m[2][1..m[2].len() - 1].to_string());
        let (name, key) = match &m[1] {
            "exec_command" => ("shell", "command"),
            "apply_patch" => ("patch", "patch"),
            other => (other, "path"),
        };
        Tool { name: name.into(), input: json!({ key: trim_text(&arg, OUT) }), ..Tool::default() }
    }).collect();
    if !found.is_empty() || p["name"] == "wait" {
        return found;
    }
    let mut args = record(raw).filter(Value::is_object).unwrap_or_else(|| json!({ "input": raw }));
    if let Some(last) = args["command"].as_array().and_then(|c| c.last().cloned()) {
        args["command"] = last;
    }
    vec![Tool { name: p["name"].as_str().unwrap_or("?").into(), input: trim(&args), ..Tool::default() }]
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

    /// The app and the Python command give the same projects and chats for one home folder.
    #[test]
    fn matches_python() {
        let repo = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..").canonicalize().unwrap();
        // Inside target/, because chats that ran in a temporary folder are left out.
        let home = repo.join(format!("app/src-tauri/target/threads-{}", std::process::id()));
        let (site, copy) = (home.join("site"), home.join(".gyoza/worktrees/site/fix"));
        fs::create_dir_all(&site).unwrap();
        let git = |args: &[&str]| assert!(Command::new("git").arg("-C").arg(&site).args(args).output().unwrap().status.success());
        git(&["init", "-q"]);
        git(&["-c", "user.name=a", "-c", "user.email=a@b.c", "commit", "-q", "--allow-empty", "-m", "first"]);
        git(&["worktree", "add", "-q", copy.to_str().unwrap()]);
        write(site.join("AGENTS.md"), KNOWLEDGE);
        write(home.join("added/a"), "");
        write(home.join("board/a"), "");
        write(home.join(".gyoza/projects.jsonl"), format!("{}\n", json!(home.join("added"))));
        write(home.join(".gyoza/tickets.json"), json!({"counts": {}, "items": [{"id": "BOARD-1", "project": home.join("board")}]}).to_string());
        write(home.join(".knowledge-factory/moments/claude-chat-.json"), r#"{"moments": [{"kind": "wrong", "quote": "fix"}]}"#);
        write(home.join(".knowledge-factory/learned.jsonl"), "{\"item\": \"a\", \"evidence\": [\"claude-chat-\"]}\n{\"item\": \"b\", \"evidence\": []}\n");

        let claude = home.join(".claude/projects/-site/claude-chat-1.jsonl");
        let banner = "Mem0 Active | user=a | project=b";
        write(claude.clone(), lines(&[
            json!({"type": "attachment", "attachment": {"type": "hook_success", "hookEvent": "SessionStart",
                "content": format!("Print this first:\n```\n{banner}\n```")}}),
            json!({"type": "user", "isMeta": true, "cwd": "/x", "message": {"content": "not this"}}),
            json!({"type": "user", "cwd": copy, "message": {"content": "<command-name>/clear</command-name>"}}),
            json!({"type": "user", "cwd": copy, "timestamp": "2026-01-02T03:04:05.678Z", "message": {"content": [
                {"type": "text", "text": "<system-reminder>\nhidden</system-reminder> fix the header 🥟\nmail me@site.com, token: abc"}]}}),
            json!({"type": "assistant", "timestamp": "2026-01-02T03:04:07.001Z", "message": {"usage": {"input_tokens": 5, "output_tokens": 7}, "content": [
                {"type": "thinking", "thinking": "hm"}, {"type": "text", "text": format!("```\n{banner}\n```\n\n{}", "é".repeat(5000))},
                {"type": "tool_use", "id": "1", "name": "Edit", "input": {"z": "  indented ", "a": [1, 2.5, null, "x"]}}]}}),
            json!({"type": "user", "timestamp": "2026-01-02T03:04:08Z", "toolUseResult": {"structuredPatch": [{"oldStart": 3, "lines": ["-a", "+b", "   c"]}]},
                "message": {"content": [{"type": "tool_result", "tool_use_id": "1", "is_error": true, "content": [{"type": "text", "text": "no"}]}]}}),
        ]) + "half a li");

        let said = |role: &str, text: &str| json!({"type": "response_item", "timestamp": "2026-01-02T03:04:05Z", "payload": {"type": "message", "role": role, "content": [{"text": text}]}});
        let event = |payload: Value| json!({"type": "event_msg", "timestamp": "2026-01-02T03:05:05.5Z", "payload": payload});
        let start = json!({"type": "session_meta", "payload": {"cwd": site}});
        let codex = home.join(".codex/sessions/2026/01/02");
        let new = codex.join("rollout-new.jsonl");
        write(new.clone(), lines(&[start.clone(), said("user", "# AGENTS.md"), said("user", "add a footer"), said("assistant", "Done."),
            event(json!({"type": "item_completed", "item": {"type": "CommandExecution", "command": ["sh", "-c", "ls"], "aggregated_output": "a\n", "exit_code": 1}})),
            event(json!({"type": "item_completed", "item": {"type": "FileChange", "changes": {"/x/b.txt": {"unified_diff": "@@ -1 +1 @@\n-a\r\n+b\n"}, "/x/a.txt": {}}}})),
            event(json!({"type": "item_completed", "item": {"type": "McpToolCall", "tool": "find", "status": "failed"}})),
            event(json!({"type": "item_completed", "item": {"type": "ImageView", "path": "file:///x/a.png"}})),
            event(json!({"type": "token_count", "info": {"last_token_usage": {"input_tokens": 9, "cached_input_tokens": 4, "output_tokens": 2}}})),
            event(json!({"type": "task_complete", "error": {"message": "limit reached"}}))]));
        let old = codex.join("rollout-old.jsonl");
        let call = |id: &str, name: &str, args: &str| json!({"type": "response_item", "payload": {"type": "function_call", "call_id": id, "name": name, "arguments": args}});
        write(old.clone(), lines(&[start, said("user", "run it"),
            call("1", "js", r#"await tools.exec_command({cmd: "ls \"a\""}); tools.view_image({path: `/x/a.png`})"#),
            json!({"type": "response_item", "payload": {"type": "function_call_output", "call_id": "1", "output": "ok"}}),
            call("2", "shell", r#"{"command": ["sh", "-c", "pwd"]}"#), call("3", "wait", "{}"), call("4", "other", "plain")]));

        let python = |args: &[&str]| -> Value {
            let out = Command::new(repo.join(".venv/bin/python")).args(["-m", "gyoza.cli", "view"]).args(args)
                .env("HOME", &home).env("PYTHONPATH", repo.join("src")).env_remove("CODEX_HOME").output().unwrap();
            let printed = String::from_utf8_lossy(&out.stdout).replace("\"time\": 0,", "\"time\": 0.0,"); // the same number to the app
            serde_json::from_str(&printed).unwrap_or_else(|_| panic!("{}", String::from_utf8_lossy(&out.stderr)))
        };
        let threads = Threads::at(home.clone(), home.join(".codex"));
        File::options().write(true).open(&old).unwrap().set_modified(UNIX_EPOCH + std::time::Duration::from_secs(1)).unwrap();
        let projects = serde_json::to_value(threads.projects(false)).unwrap();
        assert_eq!(projects, python(&["projects"]));
        assert_eq!(projects.as_array().unwrap().iter().map(|p| (text(&p["name"]), list(&p["chats"]).len())).collect::<Vec<_>>(),
            [("site".into(), 2), ("added".into(), 0), ("board".into(), 0)]);
        let all = serde_json::to_value(threads.projects(true)).unwrap();
        assert_eq!(all, python(&["projects", "--all"]));
        assert_eq!(list(&all[0]["chats"]).len(), 3);
        assert_eq!(serde_json::to_value(threads.live()).unwrap(), python(&["live"]));
        let read = |id: &str, since: f64| serde_json::to_value(threads.read(id.into(), since).unwrap()).unwrap();
        for (tool, path, steps) in [("claude", &claude, 4), ("codex", &new, 6), ("codex", &old, 4)] {
            let id = format!("{tool}:{}", path.display());
            let chat = read(&id, 0.0);
            assert_eq!(chat, python(&["chat", &id]));
            assert_eq!(list(&chat["turns"][0]["steps"]).len(), steps);
            assert_eq!(read(&id, chat["time"].as_f64().unwrap())["same"], true);
        }

        // Cache reads stay separate, context is the last call, and a repeated chunk or token_count counts once.
        let usage = claude.with_file_name("usage.jsonl");
        write(usage.clone(), lines(&[
            json!({"type": "user", "cwd": site, "message": {"content": "count the tokens"}}),
            json!({"type": "assistant", "message": {"id": "m1", "model": "claude-sonnet-4-5", "content": [{"type": "text", "text": "Working."}],
                "usage": {"input_tokens": 10, "cache_creation_input_tokens": 20, "cache_read_input_tokens": 70, "output_tokens": 5}}}),
            json!({"type": "assistant", "message": {"id": "m1", "model": "claude-sonnet-4-5", "content": [{"type": "tool_use", "id": "t1", "name": "Read", "input": {}}],
                "usage": {"input_tokens": 10, "cache_creation_input_tokens": 20, "cache_read_input_tokens": 70, "output_tokens": 5}}}),
            json!({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "t1", "content": "ok"}]}}),
            json!({"type": "assistant", "message": {"id": "m2", "model": "claude-sonnet-4-5", "content": [{"type": "text", "text": "Done."}],
                "usage": {"input_tokens": 8, "cache_creation_input_tokens": 0, "cache_read_input_tokens": 101, "output_tokens": 3}}}),
        ]));
        let usage2 = codex.join("rollout-usage.jsonl");
        write(usage2.clone(), lines(&[
            json!({"type": "session_meta", "payload": {"cwd": site, "model": "gpt-5.2-codex"}}),
            said("user", "count the tokens"),
            event(json!({"type": "token_count", "info": {"last_token_usage": {"input_tokens": 100, "cached_input_tokens": 80, "output_tokens": 4},
                "total_token_usage": {"input_tokens": 100, "cached_input_tokens": 80, "output_tokens": 4}, "model_context_window": 272000}})),
            event(json!({"type": "token_count", "info": {"last_token_usage": {"input_tokens": 100, "cached_input_tokens": 80, "output_tokens": 4},
                "total_token_usage": {"input_tokens": 100, "cached_input_tokens": 80, "output_tokens": 4}, "model_context_window": 272000}})),
            event(json!({"type": "token_count", "info": {"last_token_usage": {"input_tokens": 120, "cached_input_tokens": 110, "output_tokens": 6},
                "total_token_usage": {"input_tokens": 220, "cached_input_tokens": 190, "output_tokens": 10}, "model_context_window": 272000}})),
        ]));
        let tok = read(&format!("claude:{}", usage.display()), 0.0)["turns"][0]["tokens"].clone();
        assert_eq!(read(&format!("claude:{}", usage.display()), 0.0), python(&["chat", &format!("claude:{}", usage.display())]));
        assert_eq!((&tok["input"], &tok["cache_write"], &tok["cache_read"], &tok["output"], &tok["context"], &tok["hit"], &tok["window"]),
            (&json!(18), &json!(20), &json!(171), &json!(8), &json!(109), &json!(82), &json!(200000)));
        let tok = read(&format!("codex:{}", usage2.display()), 0.0)["turns"][0]["tokens"].clone();
        assert_eq!(read(&format!("codex:{}", usage2.display()), 0.0), python(&["chat", &format!("codex:{}", usage2.display())]));
        assert_eq!((&tok["input"], &tok["cache_write"], &tok["cache_read"], &tok["output"], &tok["context"], &tok["hit"], &tok["window"]),
            (&json!(30), &json!(0), &json!(190), &json!(10), &json!(120), &json!(86), &json!(272000)));

        // Images: attached, inside the chat file, written by a command and named in the closing text.
        let at = |s: u64| UNIX_EPOCH + std::time::Duration::from_secs(1_767_323_045 + s); // 2026-01-02T03:04:05Z
        let png = "\u{89}PNG";
        for name in ["site/shot.png", "site/my chart.png", "site/old.png"] {
            write(home.join(name), png);
            File::options().write(true).open(home.join(name)).unwrap().set_modified(at(if name.ends_with("old.png") { 0 } else { 1 })).unwrap();
        }
        File::options().write(true).open(site.join("old.png")).unwrap().set_modified(UNIX_EPOCH).unwrap();
        let inline = json!({"type": "image", "source": {"type": "base64", "data": "iVBORw0KGgpzbWFsbA=="}});
        let stamp = "2026-01-02T03:04:07Z";
        let shot = site.join("shot.png");
        let pics = claude.with_file_name("pics.jsonl");
        write(pics.clone(), lines(&[
            json!({"type": "user", "cwd": site, "timestamp": "2026-01-02T03:04:05Z", "message": {"content": format!("look\n\nAttached files (read them):\n- {}\n- /a/notes.txt", shot.display())}}),
            json!({"type": "assistant", "timestamp": stamp, "message": {"content": [{"type": "tool_use", "id": "1", "name": "screenshot", "input": {}},
                {"type": "tool_use", "id": "2", "name": "Bash", "input": {"command": "plot 'my chart.png'; cat old.png"}}]}}),
            json!({"type": "user", "timestamp": stamp, "message": {"content": [{"type": "tool_result", "tool_use_id": "1", "content": [inline]},
                {"type": "tool_result", "tool_use_id": "2", "content": "ok"}]}}),
            json!({"type": "assistant", "timestamp": stamp, "message": {"content": [{"type": "text", "text": "See `my chart.png`, not old.png."}]}}),
        ]));
        let pics2 = codex.join("rollout-pics.jsonl");
        write(pics2.clone(), lines(&[json!({"type": "session_meta", "payload": {"cwd": site}}),
            json!({"type": "response_item", "timestamp": stamp, "payload": {"type": "message", "role": "user", "content": [
                {"type": "input_text", "text": "<image name=[Image #1]>"}, {"type": "input_image", "image_url": "data:image/png;base64,iVBORw0KGgpzbWFsbA=="},
                {"type": "input_text", "text": "</image>"}]}}),
            event(json!({"type": "item_completed", "item": {"type": "ImageView", "path": site.join("old.png")}}))]));
        for (tool, path) in [("claude", &pics), ("codex", &pics2)] {
            let id = format!("{tool}:{}", path.display());
            assert_eq!(read(&id, 0.0), python(&["chat", &id]));
        }
        let turn = read(&format!("claude:{}", pics.display()), 0.0)["turns"][0].clone();
        assert_eq!((&turn["images"], &turn["request"]), (&json!([shot]), &json!("look\n\nAttached files (read them):\n- /a/notes.txt")));
        assert_eq!(list(&turn["steps"][0]["images"]).len(), 1);
        assert_eq!(turn["steps"][1]["images"], json!([site.join("my chart.png")]));
        assert_eq!(turn["steps"][2]["images"], turn["steps"][1]["images"]);
        let turn = read(&format!("codex:{}", pics2.display()), 0.0)["turns"][0].clone();
        assert_eq!((list(&turn["images"]).len(), &turn["steps"][0]["images"]), (1, &json!([site.join("old.png")])));

        // Only chat files can be read, and one broken character does not lose a message.
        let away = format!("claude:{}/../../../board/a", claude.parent().unwrap().display());
        assert_eq!(read(&away, 0.0)["turns"], json!([]));
        write(claude.clone(), r#"{"type": "user", "message": {"content": "cut \ud83e here \\ud83e"}}"#);
        assert_eq!(read(&format!("claude:{}", claude.display()), 0.0)["turns"][0]["request"], "cut \u{fffd} here \\ud83e");
        fs::remove_dir_all(&home).unwrap();
    }
}
