// Tickets: work items for a project. The same file, lock and fields as src/gyoza/tickets.py, so the
// app and `gyoza tickets` can both change them at any time.

use serde::{Deserialize, Serialize};
use serde_json::{ser::PrettyFormatter, Map, Serializer, Value};
use std::collections::BTreeMap;
use std::fs::{self, File, OpenOptions};
use std::io::{ErrorKind, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const STATES: [&str; 4] = ["todo", "doing", "review", "done"];

type Result<T> = std::result::Result<T, String>;

/// `other` keeps fields this version does not know, so saving never drops them.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Ticket {
    pub id: String,
    pub title: String,
    pub body: String,
    pub project: String,
    pub status: String,
    pub agent: String,
    pub copy: String,
    pub branch: String,
    pub chat: String,
    pub session: String,
    pub note: String,
    pub model: String,
    /// The person it is given to, by name.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub who: String,
    /// Screenshots the ticket's runs took.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub pictures: Vec<String>,
    pub created: f64,
    pub updated: f64,
    #[serde(flatten)]
    other: Map<String, Value>,
}

/// The fields to change on a ticket; the rest stay as they are.
#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Fields {
    title: Option<String>,
    body: Option<String>,
    status: Option<String>,
    agent: Option<String>,
    copy: Option<String>,
    branch: Option<String>,
    chat: Option<String>,
    session: Option<String>,
    note: Option<String>,
    model: Option<String>,
    who: Option<String>,
    pictures: Option<Vec<String>>,
}

/// A ticket's own copy of the repo, as `gyoza git copy` prints it.
#[derive(Deserialize)]
pub struct RepoCopy {
    pub path: String,
    pub branch: String,
}

#[derive(Serialize)]
pub struct Begun {
    #[serde(flatten)]
    ticket: Ticket,
    prompt: String,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Data {
    counts: BTreeMap<String, u64>,
    items: Vec<Ticket>,
    #[serde(flatten)]
    other: Map<String, Value>,
}

impl Ticket {
    /// A field only the Python side writes, such as `runs`.
    pub fn other(&self, name: &str) -> &Value {
        self.other.get(name).unwrap_or(&Value::Null)
    }
}

impl Data {
    fn find(&mut self, id: &str) -> Result<&mut Ticket> {
        self.items.iter_mut().find(|t| t.id.eq_ignore_ascii_case(id)).ok_or_else(|| format!("No ticket {id}."))
    }
}

pub struct Tickets {
    file: PathBuf,
}

impl Tickets {
    pub fn open() -> Result<Self> {
        let home = std::env::var("HOME").map_err(|_| "HOME is not set.")?;
        Ok(Self::at(Path::new(&home)))
    }

    /// The tickets kept under this home folder.
    pub fn at(home: &Path) -> Self {
        Self { file: home.join(".gyoza/tickets.json") }
    }

    /// No file means no tickets. A file that can't be read is an error, so it is never saved over.
    fn load(&self) -> Result<Data> {
        match fs::read(&self.file) {
            Ok(text) => serde_json::from_slice(&text).map_err(|e| format!("Could not read the tickets file: {e}")),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(Data::default()),
            Err(e) => Err(format!("Could not read the tickets file: {e}")),
        }
    }

    /// Lets `edit` change the tickets and saves them after, one process at a time.
    fn change<T>(&self, edit: impl FnOnce(&mut Data) -> Result<T>) -> Result<T> {
        let failed = |e: std::io::Error| format!("Could not save the tickets: {e}");
        if let Some(folder) = self.file.parent() {
            fs::create_dir_all(folder).map_err(failed)?;
        }
        let lock = File::create(self.file.with_extension("lock")).map_err(failed)?;
        lock.lock().map_err(failed)?;
        let mut data = self.load()?;
        let result = edit(&mut data)?;
        let mut text = Vec::new();
        data.serialize(&mut Serializer::with_formatter(&mut text, PrettyFormatter::with_indent(b" "))).map_err(|e| e.to_string())?;
        let tmp = self.file.with_extension("app.tmp");
        OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(&tmp)
            .and_then(|mut f| f.write_all(&text))
            .and_then(|()| fs::rename(&tmp, &self.file))
            .map_err(failed)?;
        Ok(result)
    }

    /// The tickets of one project, or all of them when `project` is empty.
    pub fn list(&self, project: &str) -> Result<Vec<Ticket>> {
        let mut items = self.load()?.items;
        if !project.is_empty() {
            let project = full_path(project);
            items.retain(|t| t.project == project);
        }
        Ok(items)
    }

    pub fn add(&self, project: &str, title: &str, body: &str) -> Result<Ticket> {
        let code = code(project);
        self.change(|d| {
            let n = d.counts.entry(code.clone()).or_default();
            *n += 1;
            let now = now();
            let t = Ticket {
                id: format!("{code}-{n}"),
                title: title.trim().into(),
                body: body.trim().into(),
                project: full_path(project),
                status: "todo".into(),
                created: now,
                updated: now,
                ..Ticket::default()
            };
            d.items.push(t.clone());
            Ok(t)
        })
    }

    pub fn set(&self, id: &str, fields: Fields) -> Result<Ticket> {
        if fields.status.as_deref().is_some_and(|s| !STATES.contains(&s)) {
            return Err(format!("Status is one of {}.", STATES.join(", ")));
        }
        self.change(|d| {
            let t = d.find(id)?;
            for (old, new) in [
                (&mut t.title, fields.title),
                (&mut t.body, fields.body),
                (&mut t.status, fields.status),
                (&mut t.agent, fields.agent),
                (&mut t.copy, fields.copy),
                (&mut t.branch, fields.branch),
                (&mut t.chat, fields.chat),
                (&mut t.session, fields.session),
                (&mut t.note, fields.note),
                (&mut t.model, fields.model),
                (&mut t.who, fields.who),
            ] {
                if let Some(new) = new {
                    *old = new;
                }
            }
            if let Some(new) = fields.pictures {
                t.pictures = new;
            }
            t.updated = now();
            Ok(t.clone())
        })
    }

    /// Marks the ticket doing. `isolate` makes its copy of the repo from a folder and a name, only if it has none.
    pub fn begin(&self, id: &str, isolate: impl FnOnce(&str, &str) -> Result<RepoCopy>) -> Result<Begun> {
        let t = self.load()?.find(id)?.clone();
        let mut fields = Fields { status: Some("doing".into()), note: Some(String::new()), ..Fields::default() };
        if t.copy.is_empty() || !Path::new(&t.copy).exists() {
            // Only the command line can make a copy on a pull request's branch.
            if !t.other("pr").is_null() {
                return Err(format!("This ticket fixes a pull request. Start it with `gyoza tickets go {}`.", t.id));
            }
            let name: String = format!("{} {}", t.id, t.title).chars().take(40).collect();
            let made = isolate(&t.project, &name)?;
            fields.copy = Some(made.path);
            fields.branch = Some(made.branch);
        }
        self.change(|d| {
            // A process id left by an earlier command line run.
            d.items.iter_mut().filter(|x| x.id == t.id).for_each(|x| {
                drop(x.other.remove("pid"));
                drop(x.other.remove("pid_start"));
            });
            Ok(())
        })?;
        let ticket = self.set(id, fields)?;
        Ok(Begun { prompt: prompt(&ticket), ticket })
    }

    /// The tickets of a copy that was merged back are done. The app still merges through `gyoza git merge`.
    #[cfg_attr(not(test), allow(dead_code))]
    pub fn merged(&self, copy: &str) -> Result<()> {
        self.change(|d| {
            for t in d.items.iter_mut().filter(|t| t.copy == copy) {
                t.status = "done".into();
                t.updated = now();
            }
            Ok(())
        })
    }
}

fn prompt(t: &Ticket) -> String {
    let text: String = format!("{}: {}\n\n{}", t.id, t.title, t.body).trim().into();
    match t.other("review").as_str() {
        Some(review) if !review.is_empty() && t.other("review_answered").as_bool() != Some(true) => {
            format!("{text}\n\nThe last review asked for this:\n{review}")
        }
        _ => text,
    }
}

/// A short project code for ticket ids, e.g. GYOZA-3.
fn code(project: &str) -> String {
    let name = Path::new(project).file_name().unwrap_or_default().to_string_lossy().to_uppercase();
    let code: String = name.chars().filter(|c| c.is_alphanumeric()).take(5).collect();
    if code.is_empty() { "T".into() } else { code }
}

/// The path with `~` filled in and no trailing slash, as Python's Path writes it.
fn full_path(project: &str) -> String {
    let path = match (project.strip_prefix('~'), std::env::var("HOME")) {
        (Some(rest), Ok(home)) if rest.is_empty() || rest.starts_with('/') => home + rest,
        _ => project.into(),
    };
    Path::new(&path).components().collect::<PathBuf>().to_string_lossy().into_owned()
}

fn now() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0.0, |d| d.as_secs_f64())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    /// The app and the Python command change one file at the same moment, and each sees what the other wrote.
    #[test]
    fn shares_the_file_with_python() {
        let home = std::env::temp_dir().join(format!("gyoza-tickets-{}", std::process::id()));
        let file = home.join(".gyoza/tickets.json");
        fs::create_dir_all(home.join(".gyoza")).unwrap();
        fs::write(&file, r#"{"counts": {"APP": 1}, "items": [{"id": "APP-1", "title": "Old", "project": "/x/app", "status": "todo", "copy": "", "note": "Codex: limit reached", "review": "Add the year.", "unrun": "Open Settings.", "later": 7}]}"#).unwrap();
        let python = |code: &str| {
            let mut c = Command::new(concat!(env!("CARGO_MANIFEST_DIR"), "/../../.venv/bin/python"));
            c.args(["-c", &format!("import json; from gyoza import tickets as t; {code}")])
                .env("HOME", &home)
                .env("PYTHONPATH", concat!(env!("CARGO_MANIFEST_DIR"), "/../../src"));
            c
        };
        let tickets = Tickets { file: file.clone() };

        let mut adding: Vec<_> = (0..10).map(|_| python("t.add('/x/app/', 'From Python')").spawn().unwrap()).collect();
        let mut added = 0;
        while adding.iter_mut().any(|p| p.try_wait().unwrap().is_none()) {
            tickets.add("/x/app/", " From the app 🥟 ", "").unwrap();
            added += 1;
        }
        assert!(adding.iter_mut().all(|p| p.wait().unwrap().success()));
        let mut ids: Vec<_> = tickets.list("/x/app").unwrap().into_iter().map(|t| t.id).collect();
        ids.sort_by_key(|id| id[4..].parse::<u32>().unwrap());
        assert_eq!(ids, (1..=11 + added).map(|n| format!("APP-{n}")).collect::<Vec<_>>());

        let copy = home.to_string_lossy().into_owned();
        let made = |_: &str, name: &str| Ok(RepoCopy { path: copy.clone(), branch: name.into() });
        assert_eq!(tickets.begin("app-1", made).unwrap().prompt, "APP-1: Old\n\nThe last review asked for this:\nAdd the year.");
        assert!(python("t.end('APP-1', ok=True)").status().unwrap().success());
        let next = tickets.begin("APP-1", |_, _| Err("it already has a copy".into())).unwrap();
        assert_eq!(next.prompt, "APP-1: Old");
        assert_eq!(next.ticket.other("unrun"), "Open Settings.");
        assert!(tickets.set("APP-1", Fields { status: Some("lost".into()), ..Fields::default() }).is_err());
        tickets.merged(&copy).unwrap();

        let seen = python("print(json.dumps(t.all_tickets('/x/app')))").output().unwrap();
        let seen: Value = serde_json::from_slice(&seen.stdout).unwrap();
        assert_eq!(seen, serde_json::to_value(tickets.list("/x/app").unwrap()).unwrap());
        assert_eq!((&seen[0]["status"], &seen[0]["branch"], &seen[0]["note"], &seen[0]["later"]), (&"done".into(), &"APP-1 Old".into(), &"".into(), &7.into()));

        fs::write(&file, "half a fi").unwrap();
        assert!(tickets.add("/x/app", "New", "").is_err() && fs::read(&file).unwrap() == b"half a fi");
        fs::remove_dir_all(&home).unwrap();
    }
}
