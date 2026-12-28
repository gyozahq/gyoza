// The person's own chats, read from where Claude Code and Codex keep them on this machine, grouped by
// project folder. The same results as src/gyoza/local.py, which `gyoza view ...` still uses.

use crate::images::{self, Shown};
use crate::tickets::{Ticket, Tickets};
use crate::usage::{self, Tokens};
use regex::{Captures, Regex};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

const DAYS: f64 = 60.0; // how far back the thread list goes
const LIVE: f64 = 30.0; // seconds after its last write that a chat still counts as running
const STUCK: f64 = 3600.0; // the same, while a tool call has no result yet; after this it counts as stopped
// user records nothing replies to: an interrupt, and what a local command printed
const QUIET: [&str; 4] = ["[Request interrupted", "<local-command-", "<bash-", "<turn_aborted>"];
const ASKS: [&str; 3] = ["AskUserQuestion", "ask_user_question", "ExitPlanMode"]; // tools that wait for the person
const MESSAGE: usize = 4000; // characters kept of one message
const OUT: usize = 4000; // characters kept of one tool's input text or output
const TEMP: [&str; 4] = ["/tmp", "/private/tmp", "/private/var/folders", "/var/folders"];
const KNOWLEDGE: &str = "<!-- knowledge-factory:start -->";
const INSTRUCTIONS: [&str; 4] = ["CLAUDE.local.md", "AGENTS.override.md", "CLAUDE.md", "AGENTS.md"];

/// As LIMIT in chat.py: a message saying the plan's usage limit is reached.
pub(crate) static LIMIT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)hit your [^.]*\blimit|usage limit reached|out of (usage )?credits").unwrap());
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
/// A slash command as Claude stores it: the name, then optional arguments.
static COMMAND: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?s)<command-name>\s*(/?[^<]*?)\s*</command-name>(?:\s*<command-message>.*?</command-message>)?(?:\s*<command-args>(.*?)</command-args>)?").unwrap()
});
/// A command inside a script that an older Codex ran.
static CMD: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"tools\.(exec_command|apply_patch|view_image)\(\{?\s*(?:cmd|input|path)?\s*:?\s*("(?:[^"\\]|\\.)*"|`[^`]*`)"#).unwrap()
});
static MCP_TOOL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^mcp__(.+?)__(.+)$").unwrap());

fn mcp_connector(name: &str) -> Option<String> {
    MCP_TOOL.captures(name).map(|c| c[1].to_string())
}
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
    state: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    watching: Option<String>,
    #[serde(skip_serializing_if = "is_false")]
    pinned: bool,
    #[serde(skip_serializing_if = "is_false")]
    archived: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    project: Option<String>,
    /// The thread this one was handed over from, and the one it was handed to.
    #[serde(skip_serializing_if = "Option::is_none", rename = "handedFrom")]
    handed_from: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "handedTo")]
    handed_to: Option<String>,
    #[serde(skip_serializing_if = "is_false")]
    script: bool,
}

/// What the person set on a thread, kept by `gyoza thread` in ~/.gyoza/threads.json.
#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Mark {
    #[serde(skip_serializing_if = "Option::is_none")]
    watching: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    title: Option<String>,
    #[serde(skip_serializing_if = "is_false")]
    pinned: bool,
    #[serde(skip_serializing_if = "is_false")]
    archived: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    project: Option<String>,
    /// The thread this one was handed over from, and the one it was handed to.
    #[serde(skip_serializing_if = "Option::is_none", rename = "handedFrom", alias = "handed_from")]
    handed_from: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "handedTo", alias = "handed_to")]
    handed_to: Option<String>,
}

fn is_false(b: &bool) -> bool {
    !b
}

impl Thread {
    fn marked(mut self, marks: &HashMap<String, Mark>) -> Self {
        if let Some(m) = marks.get(&self.id) {
            if let Some(title) = &m.title {
                self.title.clone_from(title);
            }
            self.watching.clone_from(&m.watching);
            self.project.clone_from(&m.project);
            self.handed_from.clone_from(&m.handed_from);
            self.handed_to.clone_from(&m.handed_to);
            (self.pinned, self.archived) = (m.pinned, m.archived);
        }
        self
    }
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
    Full {
        id: String,
        tool: String,
        time: f64,
        turns: Vec<Turn>,
        moments: Value,
        taught: Vec<Value>,
        #[serde(flatten)]
        mark: Mark,
    },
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
#[derive(Clone, Default, Serialize)]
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

/// One request with everything the agent did after it.
#[derive(Serialize)]
pub struct Turn {
    #[serde(skip_serializing_if = "String::is_empty")]
    through: String,
    time: Option<String>,
    #[serde(skip)]
    end: Option<String>,
    request: String,
    images: Vec<String>,
    cwd: String,
    steps: Vec<Step>,
    tokens: Usage,
    #[serde(skip_serializing_if = "is_zero")]
    usd: f64,
    ms: i64,
}

fn is_zero(n: &f64) -> bool {
    *n == 0.0
}

#[derive(Clone, Serialize)]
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

#[derive(Clone, Default, Serialize)]
struct Tool {
    name: String,
    input: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    out: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    patch: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    images: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    steps: Vec<Step>,
    #[serde(skip_serializing_if = "Option::is_none")]
    connector: Option<String>,
    #[serde(skip)]
    agent: Option<String>,
    #[serde(skip)]
    child: Option<String>,
}

pub struct Threads {
    home: PathBuf,
    claude: PathBuf,
    codex: PathBuf,
    pub(crate) grok: PathBuf,
}

impl Threads {
    pub fn open() -> Result<Self, String> {
        let home = PathBuf::from(std::env::var("HOME").map_err(|_| "HOME is not set.")?);
        let codex = std::env::var("CODEX_HOME").map_or_else(|_| home.join(".codex"), PathBuf::from);
        Ok(Self::at(home, codex))
    }

    pub(crate) fn at(home: PathBuf, codex: PathBuf) -> Self {
        Self { claude: home.join(".claude/projects"), codex: codex.join("sessions"), grok: home.join(".gyoza/grok"), home }
    }

    pub(crate) fn home(&self) -> &Path {
        &self.home
    }

    pub(crate) fn claude_root(&self) -> &Path {
        &self.claude
    }

    pub(crate) fn codex_root(&self) -> &Path {
        &self.codex
    }

    /// Project folders with their chats, most recently used first, then added folders without any. A chat the
    /// person moved is listed where they put it. A folder where only scripts ran an agent is left out.
    pub fn projects(&self, older: bool) -> Vec<Project> {
        let mut found: Vec<(String, Vec<Thread>)> = Vec::new();
        let mut at: HashMap<String, usize> = HashMap::new();
        let since = if older { 0.0 } else { now() - DAYS * 86400.0 };
        let mut chats = self.chats(since);
        if !older {
            // a pinned thread stays listed however old it is
            let marks = self.marks();
            let seen: HashSet<String> = chats.iter().map(|c| c.id.clone()).collect();
            for (id, _) in marks.iter().filter(|(id, m)| m.pinned && !m.archived && !seen.contains(*id)) {
                let (tool, path) = id.split_once(':').unwrap_or((id, ""));
                let Some(path) = self.file(path) else { continue };
                let Some(time) = modified(&path) else { continue };
                let found = head(&path, match tool { "codex" => "codex", "grok" => "grok", _ => "claude" }, time);
                chats.extend(found.filter(|c| self.is_project(Path::new(&c.cwd))).map(|c| c.marked(&marks)));
            }
            chats.sort_by(|a, b| b.time.total_cmp(&a.time));
        }
        settle(&mut chats, &Tickets::at(&self.home).list("").unwrap_or_default());
        self.once(&mut chats);
        for c in chats {
            let moved = c.project.clone().filter(|p| Path::new(p).is_dir());
            let path = moved.unwrap_or_else(|| self.home_of(&c.cwd));
            let i = *at.entry(path.clone()).or_insert_with(|| {
                found.push((path, vec![]));
                found.len() - 1
            });
            found[i].1.push(c);
        }
        let (added, loose) = (self.added(), self.home.join(".gyoza/chats"));
        found.retain(|(path, chats)| added.contains(path) || Path::new(path) == loose
            || chats.iter().any(|c| !c.script || c.pinned || c.project.is_some()));
        for folder in added {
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
        self.chats(now() - STUCK).into_iter().filter(|c| c.state == "live").collect()
    }

    /// One chat in full. A file that has not changed after `since` is not read again.
    pub fn read(&self, id: String, since: f64) -> Result<Chat, String> {
        let (tool, path) = id.split_once(':').unwrap_or((&id, ""));
        let path = Path::new(path);
        // The time is taken before reading, so a write during the read is seen next time.
        let Some(time) = self.file(&path.to_string_lossy()).and_then(|p| modified(&p)) else {
            return Ok(Chat::Missing { id, turns: [] });
        };
        if time <= since {
            return Ok(Chat::Same { id, time, same: true });
        }
        let text = fs::read(path).map_err(|e| format!("Could not read this chat: {e}"))?;
        let text = String::from_utf8_lossy(&text);
        let stem = path.file_stem().unwrap_or_default().to_string_lossy();
        let (turns, session) = if tool == "codex" {
            (codex_turns(path, &text, &self.home, &self.codex), stem.get(stem.len().saturating_sub(36)..).unwrap_or(&stem)) // the file name ends with the session id
        } else {
            (claude_turns(path, &text, &self.home), &*stem)
        };
        let (moments, taught) = self.noticed(session);
        let mark = self.marks().remove(&id).unwrap_or_default();
        Ok(Chat::Full { tool: tool.into(), time, turns, moments, taught, mark, id })
    }

    /// The path a thread id names, only if it is inside one of the tools' chat folders.
    fn file(&self, path: &str) -> Option<PathBuf> {
        let path = PathBuf::from(path);
        let ours = [&self.claude, &self.codex, &self.grok].iter().any(|root| path.starts_with(root));
        (ours && !path.components().any(|c| c == Component::ParentDir)).then_some(path)
    }

    /// One row per conversation. Codex can import a Claude chat and lists what it imported; the row
    /// kept is the side that was carried on, the original if neither was, and both if both were.
    fn once(&self, chats: &mut Vec<Thread>) {
        let ledger = self.codex.with_file_name("external_agent_session_imports.json");
        let Some(ledger) = fs::read_to_string(ledger).ok().and_then(|t| record(&t)) else { return };
        let mut hidden: HashSet<String> = HashSet::new();
        for r in list(&ledger["records"]) {
            let source = format!("claude:{}", text(&r["source_path"]));
            let copied = format!("{}.jsonl", text(&r["imported_thread_id"]));
            let original = chats.iter().find(|c| c.id == source);
            let copy = chats.iter().find(|c| c.tool == "codex" && c.id.ends_with(&copied));
            let (Some(original), Some(copy)) = (original, copy) else { continue };
            let later = r["imported_at"].as_f64().unwrap_or(0.0) + 60.0;
            if copy.time <= later {
                hidden.insert(copy.id.clone());
            } else if original.time <= later {
                hidden.insert(original.id.clone());
            }
        }
        chats.retain(|c| !hidden.contains(&c.id));
    }

    fn marks(&self) -> HashMap<String, Mark> {
        fs::read_to_string(self.home.join(".gyoza/threads.json")).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
    }

    /// Every chat changed at or after `since`, newest first.
    fn chats(&self, since: f64) -> Vec<Thread> {
        let claude = files(&self.claude, 1).into_iter().map(|p| (p, "claude"));
        let codex = files(&self.codex, 3).into_iter().map(|p| (p, "codex"));
        let grok = files(&self.grok, 0).into_iter().map(|p| (p, "grok"));
        let marks = self.marks();
        let mut out: Vec<Thread> = claude.chain(codex).chain(grok)
            .filter_map(|(path, tool)| {
                let time = modified(&path).filter(|t| *t >= since)?;
                head(&path, tool, time).filter(|c| self.is_project(Path::new(&c.cwd))).map(|c| c.marked(&marks))
            })
            .collect();
        out.sort_by(|a, b| b.time.total_cmp(&a.time));
        out
    }

    /// Ids of Codex threads copied from a Claude chat that is still on this machine.
    pub(crate) fn copied(&self) -> HashSet<String> {
        let saved = fs::read_to_string(self.codex.with_file_name("external_agent_session_imports.json")).unwrap_or_default();
        let (mut left, mut ids) = (vec![serde_json::from_str(&saved).unwrap_or(Value::Null)], HashSet::new());
        while let Some(v) = left.pop() {
            if let (Some(id), Some(source)) = (v["imported_thread_id"].as_str(), v["source_path"].as_str()) {
                if Path::new(source).is_file() {
                    ids.insert(id.to_string());
                }
            }
            match v {
                Value::Array(a) => left.extend(a),
                Value::Object(o) => left.extend(o.into_iter().map(|(_, v)| v)),
                _ => {}
            }
        }
        ids
    }

    /// A folder the person works in: it still exists and is not a temporary or agent folder.
    pub(crate) fn is_project(&self, folder: &Path) -> bool {
        let own = [self.home.join(".gyoza"), self.home.join(".knowledge-factory")];
        let skip = own.iter().any(|o| folder.starts_with(o)) || TEMP.iter().any(|t| folder.starts_with(t));
        let loose = folder == self.home.join(".gyoza/chats"); // chats that belong to no project
        (!skip || loose || self.is_copy(folder)) && folder.is_dir()
    }

    /// Whether a thread works here in its own copy of a repo.
    fn is_copy(&self, folder: &Path) -> bool {
        let copies = self.home.join(".gyoza/worktrees");
        folder.starts_with(&copies) && folder != copies
    }

    /// The project a chat belongs to: a thread's copy counts as the repo it was copied from.
    pub(crate) fn home_of(&self, cwd: &str) -> String {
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

/// Whether a Codex file is one of these copies; its name ends with the thread id.
pub(crate) fn is_copied(path: &Path, copied: &HashSet<String>) -> bool {
    let stem = path.file_stem().unwrap_or_default().to_string_lossy();
    copied.contains(stem.get(stem.len().saturating_sub(36)..).unwrap_or(&stem))
}

/// Stops work that is over from asking for the person: a thread in the copy of a ticket that is
/// done, or that has since been run again, counts as done. `chats` are newest first.
fn settle(chats: &mut [Thread], tickets: &[Ticket]) {
    let mut seen = HashSet::new();
    for c in chats {
        let owners: Vec<&Ticket> = tickets.iter().filter(|t| t.copy == c.cwd).collect();
        if owners.is_empty() {
            continue;
        }
        let newer = !seen.insert(c.cwd.clone());
        let over = owners.iter().all(|t| t.status == "done" || (t.status == "doing" && t.updated > c.time));
        if (newer || over) && matches!(c.state, "failed" | "waiting") {
            c.state = "done";
        }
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
pub(crate) fn modified(path: &Path) -> Option<f64> {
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

/// cwd, title and how the latest turn ended, kept while the file's mtime and size stay the same.
struct Head {
    mtime: f64,
    size: u64,
    cwd: String,
    title: String,
    ended: &'static str,
    closed: bool,
    script: bool,
}

static HEADS: LazyLock<Mutex<HashMap<PathBuf, Head>>> = LazyLock::new(Mutex::default);

/// Folder and first request of a session, from the first lines of its file.
fn head(path: &Path, tool: &'static str, time: f64) -> Option<Thread> {
    let meta = fs::metadata(path).ok()?;
    let size = meta.len();
    if let Some(hit) = HEADS.lock().unwrap().get(path) {
        if hit.mtime == time && hit.size == size {
            return Some(Thread {
                id: format!("{tool}:{}", path.display()), tool, title: hit.title.clone(), cwd: hit.cwd.clone(),
                time, state: state_of(hit.ended, hit.closed, time), pinned: false, archived: false, watching: None,
                project: None, handed_from: None, handed_to: None, script: hit.script,
            });
        }
    }
    let (mut cwd, mut title, mut script) = (String::new(), String::new(), false);
    let history = if tool == "codex" { codex_history(path, &mut HashSet::new()) } else { String::new() };
    let mut own = BufReader::new(File::open(path).ok()?).split(b'\n');
    let first = own.next();
    for line in first.into_iter().chain(history.lines().map(|l| Ok(l.as_bytes().to_vec()))).chain(own).take(401) {
        if !cwd.is_empty() && !title.is_empty() {
            break;
        }
        let Some(d) = record(&String::from_utf8_lossy(&line.ok()?)) else { continue };
        let said = if tool == "codex" {
            let p = &d["payload"];
            if d["type"] == "session_meta" {
                if cwd.is_empty() {
                    script = p["source"] == "exec";
                    cwd = text(&p["cwd"]); // the file's own comes before its history's
                }
                continue;
            }
            if p["type"] == "message" && p["role"] == "user" { codex_request(p) } else { None }
        } else if d["type"] == "user" && !yes(&d["isMeta"]) && !yes(&d["isSidechain"]) {
            if cwd.is_empty() {
                script = d["entrypoint"] == "sdk-cli";
                cwd = text(&d["cwd"]);
            }
            // A bare command such as /clear says nothing about the thread, so it is not its title.
            let command = clean(&claude_text(&d["message"]["content"])).starts_with("<command-");
            claude_request(&d["message"]["content"]).filter(|said| !command || said.contains(' '))
        } else {
            None
        };
        title = said.unwrap_or(title);
    }
    if cwd.is_empty() {
        return None;
    }
    let title = if title.is_empty() { "(no message)".into() } else { cut(split_lines(&title).next().unwrap_or_default(), 120).to_string() };
    let records = tail(path);
    let (ended, closed) = if tool == "codex" { codex_end(&records) } else { claude_end(&records) };
    HEADS.lock().unwrap().insert(path.into(), Head { mtime: time, size, cwd: cwd.clone(), title: title.clone(), ended, closed, script });
    Some(Thread { id: format!("{tool}:{}", path.display()), tool, title, cwd, time, state: state_of(ended, closed, time), pinned: false, archived: false, watching: None, project: None, handed_from: None, handed_to: None, script })
}

/// The last records of a chat file, enough to see how the latest turn ended.
fn tail(path: &Path) -> Vec<Value> {
    let Ok(mut file) = File::open(path) else { return vec![] };
    let Ok(size) = file.metadata().map(|m| m.len()) else { return vec![] };
    let start = size.saturating_sub(65536);
    if start > 0 && file.seek(SeekFrom::Start(start)).is_err() {
        return vec![];
    }
    let mut data = Vec::new();
    if file.read_to_end(&mut data).is_err() {
        return vec![];
    }
    let text = String::from_utf8_lossy(&data);
    let mut lines: Vec<&str> = text.split('\n').collect();
    if start > 0 && !lines.is_empty() {
        lines.remove(0);
    }
    lines.into_iter().rev().take(120).collect::<Vec<_>>().into_iter().rev().filter_map(record).collect()
}

fn asked(text: &str) -> bool {
    text.trim().ends_with('?')
}

fn claude_said(d: &Value) -> String {
    let content = &d["message"]["content"];
    if let Some(s) = content.as_str() {
        return s.into();
    }
    list(content).iter().filter(|b| b["type"] == "text").map(|b| text(&b["text"])).collect::<Vec<_>>().join("\n")
}

/// How a Claude chat's latest turn ended, and whether the file holds that end.
fn claude_end(records: &[Value]) -> (&'static str, bool) {
    let mut pending: HashMap<String, bool> = HashMap::new();
    let (mut last_text, mut last_user, mut plan, mut ended, mut closed) = (String::new(), String::new(), false, "", false);
    let mut unread = false; // a message or tool result the agent has not replied to yet
    let mut why = String::new(); // what the latest failure said
    for d in records {
        let kind = d["type"].as_str().unwrap_or("");
        if kind == "assistant" && !yes(&d["isSidechain"]) {
            for b in list(&d["message"]["content"]) {
                if b["type"] == "tool_use" {
                    pending.insert(text(&b["id"]), b["name"].as_str().is_some_and(|n| ASKS.contains(&n)));
                    unread = false;
                } else if b["type"] == "text" {
                    let x = text(&b["text"]);
                    if !x.trim().is_empty() {
                        (last_text, ended, closed, unread) = (x.trim().into(), "", false, false);
                    }
                }
            }
            if !d["error"].is_null() {
                (ended, closed) = ("failed", true); // after the text, which is the error message itself
                why.clone_from(&last_text);
            }
        } else if kind == "user" && !yes(&d["isMeta"]) && !yes(&d["isSidechain"]) {
            let results: Vec<&Value> = list(&d["message"]["content"]).iter().filter(|b| b["type"] == "tool_result").collect();
            if !results.is_empty() {
                unread = true;
                for b in results {
                    pending.remove(&text(&b["tool_use_id"]));
                }
            } else {
                last_user = claude_said(d);
                plan = d["permissionMode"] == "plan";
                (last_text, ended, closed) = (String::new(), "", false);
                unread = !QUIET.iter().any(|q| last_user.starts_with(q));
                pending.clear();
            }
        } else if kind == "result" {
            let failed = yes(&d["is_error"]) || !matches!(d["subtype"].as_str(), None | Some("success"));
            (ended, closed) = (if failed { "failed" } else { "done" }, true);
            why = d["result"].as_str().filter(|r| !r.is_empty()).map_or_else(|| last_text.clone(), Into::into);
        }
    }
    if pending.values().any(|asks| *asks) {
        return ("waiting", true);
    }
    if (!pending.is_empty() || unread) && !closed {
        return ("running", false);
    }
    if ended != "failed" && (asked(&last_text) || (plan && ended == "done")) {
        return ("waiting", true);
    }
    // A run that stopped at its plan's limit is waiting, not failed.
    if ended == "failed" && LIMIT.is_match(&why) {
        return ("waiting", true);
    }
    if !ended.is_empty() {
        return (ended, closed);
    }
    if !last_text.is_empty() {
        return ("done", false);
    }
    (if last_user.is_empty() { "done" } else { "failed" }, false)
}

/// How a Codex chat's latest turn ended, and whether the file holds that end.
fn codex_end(records: &[Value]) -> (&'static str, bool) {
    let (mut last_text, mut last_user, mut ended, mut closed) = (String::new(), String::new(), "", false);
    let mut pending: HashSet<String> = HashSet::new();
    let mut unread = false;
    let mut why = String::new();
    for d in records {
        let p = &d["payload"];
        let kind = p["type"].as_str().unwrap_or("");
        if d["type"] == "response_item" && kind == "message" && matches!(p["role"].as_str(), Some("user" | "assistant")) {
            let said = list(&p["content"]).iter().map(|b| text(&b["text"])).collect::<Vec<_>>().join("\n");
            let said = said.trim();
            if p["role"] == "user" && !said.is_empty() && !said.starts_with("<environment_context>") && !said.starts_with("<user_instructions>") && !said.starts_with("# AGENTS.md") {
                (last_user, last_text, ended, closed) = (said.into(), String::new(), "", false);
                unread = !QUIET.iter().any(|q| said.starts_with(q));
                pending.clear();
            } else if p["role"] == "assistant" && !said.is_empty() {
                (last_text, ended, closed, unread) = (said.into(), "", false, false);
            }
        } else if d["type"] == "response_item" && matches!(kind, "function_call" | "custom_tool_call") {
            pending.insert(text(&p["call_id"]));
            unread = false;
        } else if d["type"] == "response_item" && matches!(kind, "function_call_output" | "custom_tool_call_output") {
            pending.remove(&text(&p["call_id"]));
            unread = true;
        } else if d["type"] == "event_msg" && kind == "turn_aborted" {
            pending.clear();
            unread = false;
        } else if d["type"] == "event_msg" && kind == "task_complete" {
            (ended, closed) = (if p["error"].is_object() || p["error"].is_string() { "failed" } else { "done" }, true);
            why = p["error"].to_string();
        } else if matches!(d["type"].as_str(), Some("turn.failed" | "error")) || matches!(kind, "turn.failed" | "error") {
            (ended, closed) = ("failed", true);
            why = d.to_string();
        }
    }
    if (!pending.is_empty() || unread) && !closed {
        return ("running", false);
    }
    if ended != "failed" && asked(&last_text) {
        return ("waiting", true);
    }
    // A run that stopped at its plan's limit is waiting, not failed.
    if ended == "failed" && LIMIT.is_match(&why) {
        return ("waiting", true);
    }
    if !ended.is_empty() {
        return (ended, closed);
    }
    if !last_text.is_empty() {
        return ("done", false);
    }
    (if last_user.is_empty() { "done" } else { "failed" }, false)
}

/// Whether a thread is running, finished, failed, or waiting for an answer.
fn state_of(ended: &'static str, closed: bool, at: f64) -> &'static str {
    if ended == "waiting" || closed {
        return ended;
    }
    if ended == "running" {
        return if now() - at < STUCK { "live" } else { "failed" };
    }
    if now() - at < LIVE {
        return "live";
    }
    ended
}

/// A chat's first request, for lists.
pub(crate) fn title(path: &Path, tool: &'static str) -> String {
    head(path, tool, modified(path).unwrap_or(0.0)).map_or_else(|| "(no message)".into(), |t| t.title)
}

/// One line of a chat file. Half of a surrogate pair, left where a tool cut an emoji, becomes "\ufffd".
pub(crate) fn record(line: &str) -> Option<Value> {
    serde_json::from_str(line).ok().or_else(|| {
        let whole = ESCAPE.replace_all(line, |m: &Captures| if m[0].len() == 6 { r"\ufffd".into() } else { m[0].to_string() });
        serde_json::from_str(&whole).ok()
    })
}

pub(crate) fn text(v: &Value) -> String {
    v.as_str().unwrap_or_default().into()
}

pub(crate) fn list(v: &Value) -> &[Value] {
    v.as_array().map_or(&[], Vec::as_slice)
}

pub(crate) fn yes(v: &Value) -> bool {
    v.as_bool().unwrap_or(false)
}

pub(crate) fn number(v: &Value) -> i64 {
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

/// A slash-command envelope as `/name` plus arguments, or None if the text is not one.
fn command_said(said: &str) -> Option<String> {
    if !said.starts_with("<command-") {
        return None;
    }
    let c = COMMAND.captures(said)?;
    let mut name = c.get(1).map(|m| m.as_str().trim().to_string()).unwrap_or_default();
    if name.is_empty() {
        return Some(String::new());
    }
    if !name.starts_with('/') {
        name.insert(0, '/');
    }
    let args = c.get(2).map(|m| m.as_str().trim()).unwrap_or("");
    Some(if args.is_empty() { name } else { format!("{name} {args}") })
}

/// What the person asked, or None for text the tool put there itself.
pub(crate) fn claude_request(content: &Value) -> Option<String> {
    let said = clean(&claude_text(content));
    if let Some(cmd) = command_said(&said) {
        return (!cmd.is_empty()).then_some(cmd);
    }
    let own = ["<local-command", "Caveat:"].iter().any(|s| said.starts_with(s));
    (!said.is_empty() && !own).then_some(said)
}

/// A Codex message without the marker lines it puts around each image.
fn codex_said(content: &Value) -> String {
    clean(&IMAGE_TAG.replace_all(&codex_text(content), ""))
}

pub(crate) fn codex_request(message: &Value) -> Option<String> {
    let said = codex_said(&message["content"]);
    let own = ["<environment_context>", "<user_instructions>", "# AGENTS.md"].iter().any(|s| said.starts_with(s));
    (!said.is_empty() && !own).then_some(said)
}

pub(crate) fn seconds(stamp: &Option<String>) -> Option<f64> {
    let at = OffsetDateTime::parse(stamp.as_deref()?, &Rfc3339).ok()?;
    Some((at.unix_timestamp_nanos() / 1000) as f64 / 1e6)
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
    if m.split('-').any(|p| matches!(p, "o1" | "o3" | "o4")) {
        return 200_000;
    }
    if m.contains("claude") || ["opus", "sonnet", "haiku", "fable", "mythos"].iter().any(|x| m.contains(x)) {
        // 4.6 and later, and the 5.x line, keep 1M tokens. Earlier Claude models keep 200k.
        let wide = ["opus", "sonnet", "haiku", "fable", "mythos"].iter().any(|family| {
            m.find(family).is_some_and(|i| {
                let rest = &m[i + family.len()..];
                let rest = rest.strip_prefix('-').unwrap_or(rest);
                rest.starts_with('5') || ["4-6", "4-7", "4-8", "4-9"].iter().any(|v| rest.starts_with(v))
            })
        });
        return if wide { 1_000_000 } else { 200_000 };
    }
    0
}

fn hit_of(read: i64, total: i64) -> i64 {
    if total > 0 { (100 * read + total / 2) / total } else { 0 }
}

fn counts(t: &Tokens) -> Counts {
    Counts { input: t.input.max(0), cache_write: t.write5m + t.write1h, cache_read: t.read, output: t.output }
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

/// Adds or takes back one API call, keeping the last call's context size as the turn's context.
fn apply_usage(tokens: &mut Usage, model: &str, call: &Counts, sign: i64, context: Option<i64>, window: i64) {
    let mut total = Counts { input: tokens.input, cache_write: tokens.cache_write, cache_read: tokens.cache_read, output: tokens.output };
    shift(&mut total, call, sign);
    tokens.input = total.input;
    tokens.cache_write = total.cache_write;
    tokens.cache_read = total.cache_read;
    tokens.output = total.output;
    if !model.is_empty() {
        let slot = tokens.by_model.entry(model.into()).or_default();
        shift(slot, call, sign);
        if sign > 0 {
            tokens.model = model.into();
        }
    }
    if sign < 0 && tokens.by_model.get(model).is_some_and(|c| !any_count(c)) {
        tokens.by_model.remove(model);
    }
    if let Some(context) = context {
        tokens.context = context;
    }
    if window > 0 {
        tokens.window = window;
    }
}

impl Turn {
    /// `pics` are images inside the message itself, used when it does not list them as attached files.
    fn new(stamp: Option<String>, request: String, cwd: String, pics: Vec<String>) -> Self {
        let (request, listed) = images::attached(&request);
        let images = if listed.is_empty() { pics } else { listed };
        Self { through: String::new(), end: stamp.clone(), time: stamp, request, images, cwd, steps: vec![], tokens: Usage::default(), usd: 0.0, ms: 0 }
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

    /// Adds one model call, taking off what was counted for an earlier line of the same call.
    fn used(&mut self, model: &str, now: Tokens, before: Option<(Tokens, String)>, context: i64, window: i64) {
        if let Some((old, old_model)) = before {
            let done = counts(&old);
            apply_usage(&mut self.tokens, &old_model, &done, -1, None, 0);
            self.usd -= usage::price(&old_model, &old).map_or(0.0, |p| p.0);
        }
        let call = counts(&now);
        apply_usage(&mut self.tokens, model, &call, 1, Some(context), window);
        self.usd += usage::price(model, &now).map_or(0.0, |p| p.0);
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

/// Adds the images each turn's closing text names.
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
/// (input, output, and for edits the changed lines). A helper's own file is all sidechain records.
fn claude_turns(path: &Path, file: &str, home: &Path) -> Vec<Turn> {
    claude_turns_from(path, file, home, false)
}

fn claude_turns_from(path: &Path, file: &str, home: &Path, sidechain: bool) -> Vec<Turn> {
    let mut shown = Shown::new();
    let mut out: Vec<Turn> = Vec::new();
    let mut calls: HashMap<String, (usize, usize)> = HashMap::new();
    let mut hooked: HashSet<String> = HashSet::new(); // hook lines not yet checked against a reply
    let mut previous = String::new();
    let mut counted: HashMap<String, (Tokens, String)> = HashMap::new(); // last usage and model by message id
    for d in file.lines().filter_map(record) {
        if d["attachment"]["hookEvent"] == "SessionStart" {
            hooked.extend(hook_lines(&d["attachment"]["content"]));
        }
        if (yes(&d["isSidechain"]) && !sidechain) || yes(&d["isMeta"]) {
            continue;
        }
        if d["type"] == "assistant" && !out.is_empty() { previous = text(&d["uuid"]); }
        let (msg, stamp) = (&d["message"], d["timestamp"].as_str().map(String::from));
        let content = &msg["content"];
        if d["type"] == "user" {
            let blocks = list(content).iter().filter(|b| b["type"] == "image");
            let pics: Vec<String> = blocks.flat_map(|b| images::inline(b, home)).collect();
            let said = claude_request(content);
            if said.is_some() || (!pics.is_empty() && clean(&claude_text(content)).is_empty()) {
                out.push(Turn::new(stamp, said.unwrap_or_default(), text(&d["cwd"]), pics));
                out.last_mut().unwrap().through = previous.clone();
                shown = images::known(&out[out.len() - 1].images);
                counted.clear();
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
                if let Some(agent) = d["toolUseResult"]["agentId"].as_str() {
                    call.agent = Some(agent.into());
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
                    let name = b["name"].as_str().unwrap_or("?");
                    t.tool(Tool {
                        id: b["id"].as_str().map(String::from),
                        name: name.into(),
                        input: input(&b["input"]),
                        connector: mcp_connector(name),
                        ..Tool::default()
                    });
                }
            }
            if !msg["usage"].is_null() {
                let now = Tokens::claude(&msg["usage"]);
                let model = text(&msg["model"]);
                if any_count(&counts(&now)) {
                    let mid = text(&msg["id"]);
                    let before = if mid.is_empty() { None } else { counted.insert(mid, (now, model.clone())) };
                    let context = now.input + now.read + now.write5m + now.write1h;
                    t.used(&model, now, before, context, 0);
                }
            }
        }
    }
    if !sidechain {
        attach_claude_helpers(path, &mut out, home);
    }
    finish(out, home)
}

/// claude_turns() for a Codex session file. Newer files record each finished step on its own;
/// older ones only hold the scripts the agent ran, so commands are read out of those.
fn codex_turns(path: &Path, file: &str, home: &Path, root: &Path) -> Vec<Turn> {
    let mut shown = Shown::new();
    let mut out: Vec<Turn> = Vec::new();
    let mut calls: HashMap<String, (usize, usize)> = HashMap::new();
    let mut cwd = String::new();
    let (mut model, mut last) = (String::new(), Value::Null);
    let mut previous = String::new();
    let file = &(codex_history(path, &mut HashSet::new()) + file);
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
        if group == "event_msg" && kind == "task_complete" { previous = text(&p["turn_id"]); }
        if group == "turn_context" && !text(&p["model"]).is_empty() {
            model = text(&p["model"]);
        }
        if group == "response_item" && kind == "message" && p["role"] == "user" {
            let pics = images::inline(&p["content"], home);
            let said = codex_request(p);
            if said.is_some() || (!pics.is_empty() && codex_said(&p["content"]).is_empty()) {
                out.push(Turn::new(stamp.clone(), said.unwrap_or_default(), cwd.clone(), pics));
                out.last_mut().unwrap().through = std::mem::take(&mut previous);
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
                let (u, total) = (&p["info"]["last_token_usage"], &p["info"]["total_token_usage"]);
                let call = Tokens::codex(u);
                let window = number(&p["info"]["model_context_window"]);
                if !u.is_null() && any_count(&counts(&call)) && (total.is_null() || *total != last) {
                    last = total.clone();
                    t.used(&model, call, None, number(&u["input_tokens"]), window);
                }
            }
            ("event_msg", "item_completed") => {
                let Some(mut tool) = codex_item(&p["item"]) else { continue };
                tool.id = p["item"]["id"].as_str().map(String::from);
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
                for mut tool in codex_script(p) {
                    tool.id = p["call_id"].as_str().map(String::from);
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
                    if call.name == "spawn_agent" {
                        if let Some(got) = record(&said) {
                            call.child = got["agent_id"].as_str().or(got["thread_id"].as_str()).map(String::from);
                        }
                    }
                }
            }
            _ => {}
        }
    }
    let mut seen = HashSet::from([path.to_path_buf()]);
    attach_codex_helpers(&mut out, home, root, &mut seen);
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
            connector: it["server"].as_str().or(it["server_name"].as_str()).filter(|s| !s.is_empty()).map(String::from),
            ..tool(it["tool"].as_str().unwrap_or("?"), input(&it["arguments"]))
        },
        "ImageView" => tool("view image", json!({ "path": text(&it["path"]).trim_start_matches("file://") })),
        "CollabAgentToolCall" if it["tool"] == "spawn_agent" => {
            let prompt = text(&it["prompt"]);
            let mut spawn = tool("spawn_agent", if prompt.is_empty() { json!({}) } else { json!({ "description": prompt, "prompt": prompt }) });
            spawn.child = list(&it["receiver_thread_ids"]).first().map(text);
            spawn
        }
        _ => return None,
    })
}

/// Every helper trace under this Claude session, nested under the Agent call that started it.
fn attach_claude_helpers(path: &Path, turns: &mut [Turn], home: &Path) {
    let folder = path.with_extension("").join("subagents");
    let Ok(entries) = fs::read_dir(&folder) else { return };
    let mut traces: HashMap<String, Vec<Step>> = HashMap::new();
    let mut by_call: HashMap<String, String> = HashMap::new();
    for entry in entries.flatten() {
        let trace = entry.path();
        let name = trace.file_name().and_then(|n| n.to_str()).unwrap_or_default();
        if !name.starts_with("agent-") || !name.ends_with(".jsonl") {
            continue;
        }
        let agent = name.trim_start_matches("agent-").trim_end_matches(".jsonl").to_string();
        let Ok(text) = fs::read_to_string(&trace) else { continue };
        let steps = claude_turns_from(&trace, &text, home, true).into_iter().flat_map(|t| t.steps).collect();
        traces.insert(agent.clone(), steps);
        let meta = fs::read_to_string(folder.join(format!("agent-{agent}.meta.json"))).ok().and_then(|s| record(&s));
        if let Some(call) = meta.as_ref().and_then(|m| m["toolUseId"].as_str()) {
            by_call.insert(call.into(), agent);
        }
    }
    for t in turns {
        fill_claude(&mut t.steps, &traces, &by_call);
    }
}

fn fill_claude(steps: &mut [Step], traces: &HashMap<String, Vec<Step>>, by_call: &HashMap<String, String>) {
    for step in steps {
        let Step::Tool(tool) = step else { continue };
        let agent = tool.id.as_ref().and_then(|id| by_call.get(id)).cloned().or_else(|| tool.agent.clone());
        if let Some(kids) = agent.as_ref().and_then(|a| traces.get(a)) {
            let mut nested = kids.clone();
            fill_claude(&mut nested, traces, by_call);
            tool.steps = nested;
        } else {
            fill_claude(&mut tool.steps, traces, by_call);
        }
        tool.agent = None;
    }
}

fn codex_file(root: &Path, thread: &str) -> Option<PathBuf> {
    let mut found = None;
    let mut dirs = vec![root.to_path_buf()];
    while let Some(dir) = dirs.pop() {
        for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
            let p = entry.path();
            if p.is_dir() {
                dirs.push(p);
            } else if p.extension().is_some_and(|x| x == "jsonl") && p.file_stem().is_some_and(|s| s.to_string_lossy().ends_with(thread)) {
                found = Some(p);
            }
        }
    }
    found
}

/// The lines a forked Codex thread took from its parent. Its own file starts after them and only says
/// how far into the parent they reach.
fn codex_history(path: &Path, seen: &mut HashSet<PathBuf>) -> String {
    let Some(root) = path.ancestors().nth(4) else { return String::new() }; // sessions/year/month/day/file
    let mut first = Vec::new();
    if File::open(path).and_then(|f| BufReader::new(f).read_until(b'\n', &mut first)).is_err() {
        return String::new();
    }
    let Some(d) = record(&String::from_utf8_lossy(&first)) else { return String::new() };
    let base = &d["payload"]["history_base"];
    let thread = base["thread_id"].as_str().filter(|t| !t.is_empty());
    let (Some(thread), Some(end)) = (thread, base["end_byte_offset"].as_u64()) else { return String::new() };
    let Some(parent) = codex_file(root, thread).filter(|p| seen.insert(p.clone())) else { return String::new() };
    let mut data = Vec::new();
    if File::open(&parent).and_then(|f| f.take(end).read_to_end(&mut data)).is_err() {
        return String::new();
    }
    let mut history = codex_history(&parent, seen);
    history.push_str(&String::from_utf8_lossy(&data));
    if !history.ends_with('\n') {
        history.push('\n');
    }
    history
}

fn attach_codex_helpers(turns: &mut [Turn], home: &Path, root: &Path, seen: &mut HashSet<PathBuf>) {
    for t in turns.iter_mut() {
        attach_codex_steps(&mut t.steps, home, root, seen);
    }
}

fn attach_codex_steps(steps: &mut [Step], home: &Path, root: &Path, seen: &mut HashSet<PathBuf>) {
    for step in steps {
        let Step::Tool(tool) = step else { continue };
        attach_codex_steps(&mut tool.steps, home, root, seen);
        if tool.name != "spawn_agent" {
            continue;
        }
        let Some(child) = tool.child.take() else { continue };
        let Some(other) = codex_file(root, &child) else { continue };
        if !seen.insert(other.clone()) {
            continue;
        }
        let Ok(file) = fs::read_to_string(&other) else { continue };
        let mut nested = codex_turns(&other, &file, home, root);
        attach_codex_helpers(&mut nested, home, root, seen);
        if tool.out.is_none() {
            tool.out = nested.iter().rev().flat_map(|t| t.steps.iter().rev()).find_map(|s| match s {
                Step::Text { text, .. } => Some(text.clone()),
                _ => None,
            });
        }
        tool.steps = nested.into_iter().flat_map(|t| t.steps).collect();
    }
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
        // Not named .git: an agent's sandbox refuses to write a .git/config.
        git(&["init", "-q", "--separate-git-dir", ".gitdata"]);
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
            json!({"type": "user", "cwd": copy, "timestamp": "2026-01-02T03:04:05.678Z", "message": {"content": [
                {"type": "text", "text": "<system-reminder>\nhidden</system-reminder> fix the header 🥟\nmail me@site.com, token: abc"}]}}),
            json!({"type": "assistant", "timestamp": "2026-01-02T03:04:07.001Z", "message": {"usage": {"input_tokens": 5, "output_tokens": 7}, "content": [
                {"type": "thinking", "thinking": "hm"}, {"type": "text", "text": format!("```\n{banner}\n```\n\n{}", "é".repeat(5000))},
                {"type": "tool_use", "id": "1", "name": "Edit", "input": {"z": "  indented ", "a": [1, 2.5, null, "x"]}}]}}),
            // one reply written as two lines, which is one model call
            json!({"type": "assistant", "timestamp": "2026-01-02T03:04:07.001Z", "requestId": "r", "message": {"id": "m", "model": "claude-sonnet-5-6", "usage": {"input_tokens": 1000, "cache_read_input_tokens": 500, "output_tokens": 1}, "content": []}}),
            json!({"type": "assistant", "uuid": "before-review", "timestamp": "2026-01-02T03:04:07.001Z", "requestId": "r", "message": {"id": "m", "model": "claude-sonnet-5-6", "usage": {"input_tokens": 1000, "cache_read_input_tokens": 500, "output_tokens": 100}, "content": []}}),
            json!({"type": "user", "timestamp": "2026-01-02T03:04:08Z", "toolUseResult": {"structuredPatch": [{"oldStart": 3, "lines": ["-a", "+b", "   c"]}]},
                "message": {"content": [{"type": "tool_result", "tool_use_id": "1", "is_error": true, "content": [{"type": "text", "text": "no"}]}]}}),
            json!({"type": "user", "cwd": copy, "timestamp": "2026-01-02T03:04:09Z", "message": {"content": "<command-name>/code-review</command-name>\n<command-message>code-review</command-message>\n<command-args>the header</command-args>"}}),
            json!({"type": "assistant", "timestamp": "2026-01-02T03:04:10Z", "message": {"content": [{"type": "text", "text": "Looks fine."}]}}),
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
            event(json!({"type": "task_complete", "turn_id": "footer-turn", "error": {"message": "limit reached"}}))]));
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
        // One thread of each tool renamed; the Codex one is also pinned, so it is listed although old.
        let mut marks = Map::new();
        marks.insert(format!("claude:{}", claude.display()), json!({"title": "Header", "archived": true, "watching": "Watching: CI on main", "ci": {}, "handed_to": format!("codex:{}", new.display())}));
        marks.insert(format!("codex:{}", new.display()), json!({"handed_from": format!("claude:{}", claude.display())}));
        marks.insert(format!("codex:{}", old.display()), json!({"title": "Old run", "pinned": true}));
        // Two folders where only a script ran an agent: one is left out, and one's chat was moved to a project.
        for name in ["left-out", "moved"] {
            let path = home.join(format!(".claude/projects/{name}/{name}.jsonl"));
            write(home.join(name).join("a"), "");
            write(path.clone(), lines(&[json!({"type": "user", "entrypoint": "sdk-cli", "cwd": home.join(name), "message": {"content": "Run it"}})]));
            File::options().write(true).open(&path).unwrap().set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(3600)).unwrap();
            if name == "moved" {
                marks.insert(format!("claude:{}", path.display()), json!({"project": home.join("added")}));
            }
        }
        write(home.join(".gyoza/threads.json"), Value::Object(marks).to_string());
        let projects = serde_json::to_value(threads.projects(false)).unwrap();
        assert_eq!(projects, python(&["projects"]));
        assert_eq!(projects.as_array().unwrap().iter().map(|p| (text(&p["name"]), list(&p["chats"]).len())).collect::<Vec<_>>(),
            [("site".into(), 3), ("added".into(), 1), ("board".into(), 0)]);
        let all = serde_json::to_value(threads.projects(true)).unwrap();
        assert_eq!(all, python(&["projects", "--all"]));
        assert_eq!(list(&all[0]["chats"]).len(), 3);
        assert_eq!(serde_json::to_value(threads.live()).unwrap(), python(&["live"]));
        // The price of a turn is worked out by the app alone.
        let read = |id: &str, since: f64| {
            let mut chat = serde_json::to_value(threads.read(id.into(), since).unwrap()).unwrap();
            for turn in chat["turns"].as_array_mut().into_iter().flatten() {
                turn.as_object_mut().unwrap().remove("usd");
            }
            chat
        };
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
            json!({"type": "user", "cwd": &site, "message": {"content": "count the tokens"}}),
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
            json!({"type": "session_meta", "payload": {"cwd": &site, "model": "gpt-5.2-codex"}}),
            said("user", "count the tokens"),
            event(json!({"type": "token_count", "info": {"last_token_usage": {"input_tokens": 100, "cached_input_tokens": 80, "output_tokens": 4},
                "total_token_usage": {"input_tokens": 100, "cached_input_tokens": 80, "output_tokens": 4}, "model_context_window": 272000}})),
            event(json!({"type": "token_count", "info": {"last_token_usage": {"input_tokens": 100, "cached_input_tokens": 80, "output_tokens": 4},
                "total_token_usage": {"input_tokens": 100, "cached_input_tokens": 80, "output_tokens": 4}, "model_context_window": 272000}})),
            event(json!({"type": "token_count", "info": {"last_token_usage": {"input_tokens": 120, "cached_input_tokens": 110, "output_tokens": 6},
                "total_token_usage": {"input_tokens": 220, "cached_input_tokens": 190, "output_tokens": 10}, "model_context_window": 272000}})),
        ]));
        let claude_chat = read(&format!("claude:{}", usage.display()), 0.0);
        assert_eq!(claude_chat, python(&["chat", &format!("claude:{}", usage.display())]));
        let tok = claude_chat["turns"][0]["tokens"].clone();
        assert_eq!((&tok["input"], &tok["cache_write"], &tok["cache_read"], &tok["output"], &tok["context"], &tok["hit"], &tok["window"]),
            (&json!(18), &json!(20), &json!(171), &json!(8), &json!(109), &json!(82), &json!(200000)));
        let codex_chat = read(&format!("codex:{}", usage2.display()), 0.0);
        assert_eq!(codex_chat, python(&["chat", &format!("codex:{}", usage2.display())]));
        let tok = codex_chat["turns"][0]["tokens"].clone();
        assert_eq!((&tok["input"], &tok["cache_write"], &tok["cache_read"], &tok["output"], &tok["context"], &tok["hit"], &tok["window"]),
            (&json!(30), &json!(0), &json!(190), &json!(10), &json!(120), &json!(86), &json!(272000)));
        fs::remove_file(&usage).unwrap();
        fs::remove_file(&usage2).unwrap();
        let grok = home.join(".gyoza/grok/example.jsonl");
        write(grok.clone(), lines(&[
            json!({"type":"user","cwd":site,"message":{"content":"Check it"}}),
            json!({"type":"assistant","timestamp":"2026-01-02T03:04:07.001Z","message":{"content":[{"type":"text","text":"Checked."}],"usage":{"input_tokens":10,"output_tokens":2}}}),
            json!({"type":"result","subtype":"success"}),
        ]));
        let id = format!("grok:{}", grok.display());
        assert_eq!(read(&id, 0.0), python(&["chat", &id]));
        assert_eq!(serde_json::to_value(threads.projects(false)).unwrap(), python(&["projects"]));
        assert_eq!(crate::usage::report(&threads, 0.0, f64::MAX, "", "grok").unwrap()["all"]["total"], 12);
        let reviewed = read(&format!("claude:{}", claude.display()), 0.0);
        assert_eq!(reviewed["turns"][1]["through"], "before-review");
        assert_eq!(reviewed["turns"][1]["request"], "/code-review the header");

        // A forked Codex file holds only its new messages and points at how much of its parent came before.
        let kept = fs::metadata(&new).unwrap().len();
        let after = format!("{}{}", fs::read_to_string(&new).unwrap(), lines(&[said("user", "after the fork")]));
        write(new.clone(), after);
        let fork = codex.join("rollout-fork.jsonl");
        write(fork.clone(), lines(&[json!({"type": "session_meta", "payload": {"cwd": copy, "forked_from_id": "new",
            "history_base": {"thread_id": "new", "end_byte_offset": kept}}}), said("user", "try again")]));
        let id = format!("codex:{}", fork.display());
        let forked = read(&id, 0.0);
        assert_eq!(forked["turns"][1]["through"], "footer-turn");
        assert_eq!(forked, python(&["chat", &id]));
        assert_eq!(list(&forked["turns"]).iter().map(|t| text(&t["request"])).collect::<Vec<_>>(), ["add a footer", "try again"]);
        let listed = serde_json::to_value(threads.projects(false)).unwrap();
        assert_eq!(listed, python(&["projects"]));
        let row = list(&listed[0]["chats"]).iter().find(|c| c["id"] == json!(id)).unwrap();
        assert_eq!((&row["title"], &row["cwd"]), (&json!("add a footer"), &json!(copy)));

        // Codex copies of a Claude chat: what came from Claude is not counted again, what Codex ran is.
        let spent = |n: u64| event(json!({"type": "token_count", "info": {"last_token_usage": {"input_tokens": n, "output_tokens": 1}}}));
        let before = crate::usage::report(&threads, 0.0, f64::MAX, "", "codex").unwrap()["all"]["total"].as_u64().unwrap();
        let (unused, resumed) = (codex.join("rollout-unused.jsonl"), codex.join("rollout-resumed.jsonl"));
        write(unused.clone(), lines(&[json!({"type": "session_meta", "payload": {"cwd": site}}), said("user", "copied"), spent(500)]));
        write(resumed.clone(), lines(&[json!({"type": "session_meta", "payload": {"cwd": site}}), said("user", "copied"), spent(600),
            json!({"type": "turn_context", "payload": {"model": "gpt-5"}}), said("user", "go on"), spent(40)]));
        write(home.join(".codex/external_agent_session_imports.json"), json!({"records": [
            {"source_path": claude, "imported_thread_id": "rollout-unused"}, {"source_path": claude, "imported_thread_id": "rollout-resumed"}]}).to_string());
        assert_eq!(crate::usage::report(&threads, 0.0, f64::MAX, "", "codex").unwrap()["all"]["total"], before + 41);
        for path in [&unused, &resumed] {
            fs::remove_file(path).unwrap();
        }

        // A done ticket's failure is over, and a chat Codex imported is not listed a second time.
        let failed = home.join(".claude/projects/-site/over.jsonl");
        let twin = codex.join("rollout-twin.jsonl");
        write(failed.clone(), lines(&[json!({"type": "user", "cwd": copy, "message": {"content": "add a header"}}),
            json!({"type": "result", "subtype": "error", "is_error": true})]));
        write(twin.clone(), lines(&[json!({"type": "session_meta", "payload": {"cwd": copy}}), said("user", "add a header")]));
        write(home.join(".gyoza/tickets.json"), json!({"counts": {}, "items": [{"id": "SITE-1", "project": site, "copy": copy, "status": "done"}]}).to_string());
        write(home.join(".codex/external_agent_session_imports.json"),
            json!({"records": [{"source_path": failed, "imported_thread_id": "twin", "imported_at": 4_000_000_000u64}]}).to_string());
        let listed = serde_json::to_value(threads.projects(false)).unwrap();
        assert_eq!(listed, python(&["projects"]));
        let rows: Vec<&Value> = list(&listed).iter().flat_map(|p| list(&p["chats"])).collect();
        assert!(rows.iter().all(|c| c["id"] != json!(format!("codex:{}", twin.display()))));
        assert_eq!(rows.iter().find(|c| c["id"] == json!(format!("claude:{}", failed.display()))).unwrap()["state"], "done");
        for path in [&failed, &twin] {
            fs::remove_file(path).unwrap();
        }

        let used = crate::usage::report(&threads, 0.0, f64::MAX, "", "claude").unwrap();
        assert_eq!((&used["all"]["calls"], &used["all"]["total"]), (&json!(2), &json!(1612)));
        assert!((used["all"]["cost"].as_f64().unwrap() - 0.00305).abs() < 1e-9);

        // A persistent agent's turns count too, under its name and its project, and are not threads.
        write(home.join(".gyoza/agents/scout/agent.json"), json!({"project": site}).to_string());
        write(home.join(".gyoza/agents/scout/usage.jsonl"), lines(&[json!({"at": 5.0, "tool": "claude", "model": "claude-sonnet-5-6",
            "usage": {"input_tokens": 200_000, "output_tokens": 1000}})]));
        let with = crate::usage::report(&threads, 0.0, f64::MAX, "", "claude").unwrap();
        assert_eq!((&with["all"]["total"], &with["sessions"]), (&json!(202_612), &used["sessions"]));
        let one = crate::usage::report(&threads, 0.0, f64::MAX, site.to_str().unwrap(), "").unwrap();
        assert_eq!(one["byAgent"]["scout"]["total"], 201_000);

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
        let shot = Path::new("/a/shot.png");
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
