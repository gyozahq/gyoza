// The Gyoza window: plain web pages in ../ui. Tickets and chats are read here; everything else goes through the `gyoza` command.
// While it is open it runs the daytime learning and the persistent agents' turns.

mod engine;
mod images;
mod term;
mod threads;
mod tickets;
mod usage;
mod voice;

use std::path::PathBuf;
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, Command, Stdio};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tauri::ipc::Channel;
use tauri::{Emitter, Manager};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_updater::UpdaterExt;
use threads::{Chat, Project, Thread, Threads};
use tickets::{Begun, Fields, Ticket, Tickets};

/// Chat messages running now, by the id the window gave each, so Stop ends the right one.
type Input = Arc<Mutex<std::process::ChildStdin>>;
static RUNNING: Mutex<Option<HashMap<String, (u32, Option<Input>)>>> = Mutex::new(None);
/// The process that keeps this Mac awake while agents work, if that setting is on.
static AWAKE: Mutex<Option<Child>> = Mutex::new(None);
use std::{thread, time::Duration};

/// Runs one command. `input` goes to its stdin, for data too big to be an argument.
fn run(args: &[String], input: Option<String>) -> Result<String, String> {
    let mut child = Command::new(engine::bin()?)
        .args(args)
        .stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("could not start gyoza: {e}"))?;
    if let (Some(mut pipe), Some(text)) = (child.stdin.take(), input) {
        let _ = pipe.write_all(text.as_bytes());
    }
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).lines().last().unwrap_or("gyoza failed").to_string())
    }
}

#[tauri::command]
async fn gyoza(args: Vec<String>, input: Option<String>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || run(&args, input))
        .await
        .map_err(|e| e.to_string())?
}

/// Gets the engine ready, which on first open unpacks the one the app carries, reporting percent done.
#[tauri::command]
async fn engine_open(on_event: Channel<u8>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let ready = thread::spawn(engine::bin);
        while !ready.is_finished() {
            let _ = on_event.send(engine::PERCENT.load(std::sync::atomic::Ordering::Relaxed));
            thread::sleep(Duration::from_millis(100));
        }
        ready.join().map_err(|_| "could not set up the engine".to_string())?.map(|_| ())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command(async)]
fn tickets_list(folder: String) -> Result<Vec<Ticket>, String> {
    Tickets::open()?.list(&folder)
}

#[tauri::command(async)]
fn tickets_add(folder: String, title: String, body: String) -> Result<Ticket, String> {
    Tickets::open()?.add(&folder, &title, &body)
}

#[tauri::command(async)]
fn tickets_set(id: String, fields: Fields) -> Result<Ticket, String> {
    Tickets::open()?.set(&id, fields)
}

/// Starts a ticket. Its copy of the repo, made the first time, still comes from `gyoza git copy`.
#[tauri::command(async)]
fn tickets_begin(id: String) -> Result<Begun, String> {
    Tickets::open()?.begin(&id, |folder, name| {
        let made = run(&["git".into(), "copy".into(), folder.into(), name.into()], None)?;
        serde_json::from_str(&made).map_err(|e| e.to_string())
    })
}

#[tauri::command(async)]
fn threads_projects(older: Option<bool>) -> Result<Vec<Project>, String> {
    Ok(Threads::open()?.projects(older.unwrap_or(false)))
}

#[tauri::command(async)]
fn threads_live() -> Result<Vec<Thread>, String> {
    Ok(Threads::open()?.live())
}

#[tauri::command(async)]
fn threads_read(id: String, since: f64) -> Result<Chat, String> {
    Threads::open()?.read(id, since)
}

/// Tokens and cost between two times (seconds); an empty project or agent means all of them.
#[tauri::command(async)]
fn usage_report(since: f64, until: f64, project: String, tool: String) -> Result<serde_json::Value, String> {
    usage::report(&Threads::open()?, since, until, &project, &tool)
}

/// One chat message: runs `gyoza chat ...` and passes each line it prints to the window as it arrives.
#[tauri::command]
async fn chat(args: Vec<String>, id: String, on_event: Channel<String>) -> Result<(), String> {
    pipe("chat", args, id, on_event).await
}

/// One project command (tests, dev server): runs `gyoza exec <folder> <command>`, streamed the same way.
#[tauri::command]
async fn exec(args: Vec<String>, id: String, on_event: Channel<String>) -> Result<(), String> {
    pipe("exec", args, id, on_event).await
}

/// Installs an agent's own tool or starts its own sign-in.
#[tauri::command]
async fn connect(args: Vec<String>, id: String, on_event: Channel<String>) -> Result<(), String> {
    pipe("connect", args, id, on_event).await
}

async fn pipe(sub: &'static str, args: Vec<String>, id: String, on_event: Channel<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut child = Command::new(engine::bin()?)
            .arg(sub)
            .args(&args)
            .stdin(if sub == "chat" { Stdio::piped() } else { Stdio::null() })
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("could not start gyoza: {e}"))?;
        let input = child.stdin.take().map(|pipe| Arc::new(Mutex::new(pipe)));
        RUNNING.lock().unwrap().get_or_insert_with(HashMap::new).insert(id.clone(), (child.id(), input));
        if let Some(out) = child.stdout.take() {
            for line in BufReader::new(out).lines().map_while(Result::ok) {
                let _ = on_event.send(line);
            }
        }
        let done = child.wait().map(|_| ()).map_err(|e| e.to_string());
        RUNNING.lock().unwrap().get_or_insert_with(HashMap::new).remove(&id);
        done
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command(async)]
fn reply(id: String, message: serde_json::Value) -> Result<(), String> {
    let input = RUNNING.lock().unwrap().as_ref().and_then(|m| m.get(&id)).and_then(|entry| entry.1.clone())
        .ok_or("This chat has ended")?;
    let mut pipe = input.lock().unwrap();
    writeln!(pipe, "{message}").map_err(|e| e.to_string())
}

/// Ends the running chat message; the agent keeps what it already did.
#[tauri::command]
fn stop(id: String) {
    if let Some(pid) = RUNNING.lock().unwrap().as_ref().and_then(|m| m.get(&id).map(|entry| entry.0)) {
        let _ = Command::new("kill").arg(pid.to_string()).status();
    }
}

/// Keeps the Mac awake while agents work, or lets it sleep again. Returns whether that succeeded.
#[tauri::command]
fn keep_awake(on: bool) -> Result<bool, String> {
    let mut slot = AWAKE.lock().map_err(|e| e.to_string())?;
    if !on {
        if let Some(mut child) = slot.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        return Ok(true);
    }
    if slot.is_some() {
        return Ok(true);
    }
    let started = if cfg!(target_os = "macos") {
        // It ends with this app, so a quit never leaves the Mac awake.
        Command::new("caffeinate").args(["-is", "-w", &std::process::id().to_string()]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn()
    } else {
        Command::new("systemd-inhibit")
            .args(["--what=idle:sleep", "--who=Gyoza", "--why=Agents working", "--mode=block", "sleep", "infinity"])
            .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn()
    };
    match started {
        Ok(child) => {
            *slot = Some(child);
            Ok(true)
        }
        Err(_) => Ok(false),
    }
}

/// A newer app release, if there is one. With `install`, downloads it, replaces this app and restarts.
#[tauri::command]
async fn app_update(app: tauri::AppHandle, install: bool) -> Result<Option<String>, String> {
    let Some(update) = app.updater().map_err(|e| e.to_string())?.check().await.map_err(|e| e.to_string())? else {
        return Ok(None);
    };
    if install {
        update.download_and_install(|_, _| {}, || {}).await.map_err(|e| e.to_string())?;
        app.restart();
    }
    Ok(Some(update.version))
}

/// Apps opened from the Dock get a bare PATH, so `claude` and `codex` would not be found.
/// Take the PATH the person's login shell uses, falling back to the usual install folders.
fn fix_path() {
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
    let from_shell = Command::new(&shell)
        .args(["-ilc", "printf %s \"$PATH\""])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .filter(|p| p.contains('/'));
    let home = std::env::var("HOME").unwrap_or_default();
    let mut parts: Vec<String> = from_shell.unwrap_or_default().split(':').filter(|x| !x.is_empty()).map(String::from).collect();
    for extra in [format!("{home}/.local/bin"), "/opt/homebrew/bin".into(), "/usr/local/bin".into()] {
        if !parts.contains(&extra) { parts.push(extra); }
    }
    for x in std::env::var("PATH").unwrap_or_default().split(':') {
        if !x.is_empty() && !parts.iter().any(|p| p == x) { parts.push(x.into()); }
    }
    std::env::set_var("PATH", parts.join(":"));
}

fn main() {
    fix_path();
    // Keep thread watches independent of the slower daytime job and long agent turns.
    thread::spawn(|| loop {
        let _ = run(&["ci".into(), "poll".into()], None);
        thread::sleep(Duration::from_secs(120));
    });
    // one loop: due agents get their turn each minute, learning runs every 15, both after a short wait.
    // Skipped when `gyoza setup` installed the daytime job, which already does both with the app closed.
    let job = PathBuf::from(std::env::var("HOME").unwrap_or_default())
        .join("Library/LaunchAgents/dev.gyoza.daytime.plist");
    thread::spawn(move || {
        for tick in 1u64.. {
            thread::sleep(Duration::from_secs(60));
            if job.exists() {
                continue;
            }
            let _ = run(&["agent".into(), "turn".into()], None);
            if tick % 15 == 0 {
                let _ = run(&["watch".into()], None);
            }
        }
    });
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![engine_open, gyoza, tickets_list, tickets_add, tickets_set, tickets_begin, threads_projects, threads_live, threads_read, usage_report, chat, exec, connect, reply, stop, keep_awake, app_update, term::term_open, term::term_write, term::term_resize, term::term_close, voice::voice_start, voice::voice_stop])
        .setup(|app| {
            let handle = app.handle().clone();
            // A click on a thread notification brings the window forward and opens that thread.
            let _ = app.notification().on_action(move |action| {
                let thread = action.notification().and_then(|n| n.extra().get("thread")).and_then(|v| v.as_str()).unwrap_or("").to_string();
                if thread.is_empty() {
                    return;
                }
                if let Some(window) = handle.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.unminimize();
                    let _ = window.set_focus();
                }
                let _ = handle.emit("open-thread", thread);
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Gyoza");
}
