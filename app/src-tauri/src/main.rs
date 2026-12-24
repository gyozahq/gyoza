// The Gyoza window: plain web pages in ../ui that read everything through the `gyoza` command.
// While it is open it runs the daytime learning and the persistent agents' turns.

use std::path::PathBuf;
use std::io::{BufRead, BufReader};
use std::process::{Command, Stdio};
use std::collections::HashMap;
use std::sync::Mutex;
use tauri::ipc::Channel;
use tauri_plugin_updater::UpdaterExt;

/// Chat messages running now, by the id the window gave each, so Stop ends the right one.
static RUNNING: Mutex<Option<HashMap<String, u32>>> = Mutex::new(None);
use std::{thread, time::Duration};

/// Where `gyoza` is: GYOZA_BIN, else the link `gyoza setup` makes, else whatever is on PATH.
fn bin() -> PathBuf {
    if let Ok(p) = std::env::var("GYOZA_BIN") {
        return PathBuf::from(p);
    }
    let link = PathBuf::from(std::env::var("HOME").unwrap_or_default()).join(".gyoza/gyoza");
    if link.exists() { link } else { PathBuf::from("gyoza") }
}

fn run(args: &[String]) -> Result<String, String> {
    let out = Command::new(bin())
        .args(args)
        .output()
        .map_err(|e| format!("could not start gyoza: {e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).lines().last().unwrap_or("gyoza failed").to_string())
    }
}

#[tauri::command]
async fn gyoza(args: Vec<String>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || run(&args))
        .await
        .map_err(|e| e.to_string())?
}

/// One chat message: runs `gyoza chat ...` and passes each line it prints to the window as it arrives.
#[tauri::command]
async fn chat(args: Vec<String>, id: String, on_event: Channel<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut child = Command::new(bin())
            .arg("chat")
            .args(&args)
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("could not start gyoza: {e}"))?;
        RUNNING.lock().unwrap().get_or_insert_with(HashMap::new).insert(id.clone(), child.id());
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

/// Ends the running chat message; the agent keeps what it already did.
#[tauri::command]
fn stop(id: String) {
    if let Some(pid) = RUNNING.lock().unwrap().as_ref().and_then(|m| m.get(&id).copied()) {
        let _ = Command::new("kill").arg(pid.to_string()).status();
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

fn main() {
    // one loop: agents get their turn every 5 minutes, learning runs every 15, both after a short wait.
    // Skipped when `gyoza setup` installed the daytime job, which already does both with the app closed.
    let job = PathBuf::from(std::env::var("HOME").unwrap_or_default())
        .join("Library/LaunchAgents/dev.gyoza.daytime.plist");
    thread::spawn(move || {
        for tick in 1u64.. {
            thread::sleep(Duration::from_secs(5 * 60));
            if job.exists() {
                continue;
            }
            let _ = run(&["agent".into(), "turn".into()]);
            if tick % 3 == 0 {
                let _ = run(&["watch".into()]);
            }
        }
    });
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![gyoza, chat, stop, app_update])
        .run(tauri::generate_context!())
        .expect("error while running Gyoza");
}
