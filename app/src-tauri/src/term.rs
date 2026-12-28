// Real shells for terminal panes. With tmux installed, each shell runs in a detached gyoza- session
// that outlives the app; closing its pane ends it. Without tmux, a shell ends when the app quits.

use base64::Engine;
use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Write};
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::process::CommandExt;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use tauri::ipc::Channel;

/// Open shells, by the id of the pane showing each.
static OPEN: Mutex<Option<HashMap<String, Shell>>> = Mutex::new(None);

/// Gyoza's own tmux server, kept apart from the person's own sessions.
const SOCKET: &str = "gyoza";

struct Shell {
    pty: File,
    child: Child,
    /// The tmux session to end when the pane closes, if this shell lives in one.
    session: Option<String>,
}

impl Drop for Shell {
    /// Closing hangs up the pane's process. A kept tmux session is ended by `term_close` first.
    fn drop(&mut self) {
        unsafe { libc::killpg(self.child.id() as libc::pid_t, libc::SIGHUP) };
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn size(cols: u16, rows: u16) -> libc::winsize {
    libc::winsize { ws_col: cols.max(2), ws_row: rows.max(2), ws_xpixel: 0, ws_ypixel: 0 }
}

/// Quotes a path for the shell tmux starts the pane's program with.
fn quote(text: &str) -> String {
    format!("'{}'", text.replace('\'', "'\\''"))
}

/// tmux session name for a pane: `gyoza-` and the pane id, with other characters made safe.
fn session_name(pane: &str) -> String {
    let clean: String = pane.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '-' }).collect();
    let clean = if clean.is_empty() { "pane".to_string() } else { clean };
    format!("gyoza-{clean}")
}

/// Exact tmux target, so one session name never matches a longer one with the same start.
fn target(name: &str) -> String {
    format!("={name}")
}

/// Whether a pane starts a new tmux session or reattaches to a live one.
struct Plan {
    name: String,
    attach: bool,
}

fn plan(pane: &str, exists: impl FnOnce(&str) -> bool) -> Plan {
    let name = session_name(pane);
    let attach = exists(&name);
    Plan { name, attach }
}

fn new_session_args(name: &str, folder: &str, cols: u16, rows: u16, program: &str) -> Vec<String> {
    vec![
        "new-session".into(), "-d".into(), "-s".into(), name.into(),
        "-c".into(), folder.into(), "-x".into(), cols.to_string(), "-y".into(), rows.to_string(),
        format!("exec {} -l", quote(program)),
    ]
}

fn attach_args(name: &str) -> Vec<String> {
    vec!["attach-session".into(), "-t".into(), target(name)]
}

fn capture_args(name: &str) -> Vec<String> {
    vec!["capture-pane".into(), "-p".into(), "-e".into(), "-S".into(), "-".into(), "-E".into(), "-1".into(), "-t".into(), target(name)]
}

fn resize_args(name: &str, cols: u16, rows: u16) -> Vec<String> {
    vec!["resize-window".into(), "-t".into(), target(name), "-x".into(), cols.to_string(), "-y".into(), rows.to_string()]
}

fn kill_args(name: &str) -> Vec<String> {
    vec!["kill-session".into(), "-t".into(), target(name)]
}

fn tmux(args: &[&str]) -> Command {
    let mut command = Command::new("tmux");
    // Launched from inside another tmux, inherited session variables would block attaching.
    command.env_remove("TMUX").env_remove("TMUX_PANE").args(["-L", SOCKET, "-f", "/dev/null"]).args(args);
    command
}

fn tmux_args(args: &[String]) -> Command {
    tmux(&args.iter().map(String::as_str).collect::<Vec<_>>())
}

fn installed() -> bool {
    Command::new("tmux")
        .arg("-V")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

fn has_session(name: &str) -> bool {
    let target = target(name);
    tmux(&["has-session", "-t", &target])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

/// The text above the visible pane, so a reopened pane keeps its scrollback.
fn history(name: &str) -> Vec<u8> {
    tmux_args(&capture_args(name))
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| o.stdout)
        .unwrap_or_default()
}

/// Ends captured lines the way a terminal expects and scrolls them into scrollback, so the pane
/// redraw about to come keeps the history above it.
fn replay(history: &[u8], rows: u16) -> Vec<u8> {
    if history.is_empty() {
        return Vec::new();
    }
    let mut out = Vec::with_capacity(history.len() + 2 * rows as usize + 2);
    for &byte in history {
        if byte == b'\n' && out.last() != Some(&b'\r') {
            out.push(b'\r');
        }
        out.push(byte);
    }
    if out.last() != Some(&b'\n') {
        out.extend_from_slice(b"\r\n");
    }
    for _ in 0..rows {
        out.extend_from_slice(b"\r\n");
    }
    out
}

/// Sets the tmux server options Gyoza's panes need: no status bar, no alternate screen (so xterm
/// keeps scrollback), and a longer history.
fn configure() {
    for args in [
        vec!["set-option", "-g", "status", "off"],
        vec!["set-option", "-s", "terminal-overrides", "*:smcup@:rmcup@"],
        vec!["set-option", "-g", "history-limit", "10000"],
    ] {
        let _ = tmux(&args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status();
    }
}

/// Opens a pseudo-terminal around `command` and returns the shell and the side to read output from.
fn spawn(mut command: Command, folder: &str, cols: u16, rows: u16, session: Option<String>) -> Result<(Shell, File), String> {
    let (mut main, mut side) = (0, 0);
    let mut window = size(cols, rows);
    let made = unsafe { libc::openpty(&mut main, &mut side, std::ptr::null_mut(), std::ptr::null_mut(), &mut window) };
    if made != 0 {
        return Err(format!("could not open a terminal: {}", std::io::Error::last_os_error()));
    }
    let (pty, side) = unsafe { (File::from_raw_fd(main), File::from_raw_fd(side)) };
    // Without this every later shell would hold this one open.
    unsafe { libc::fcntl(pty.as_raw_fd(), libc::F_SETFD, libc::FD_CLOEXEC) };
    let copy = || side.try_clone().map(Stdio::from).map_err(|e| e.to_string());
    command.current_dir(folder).env("TERM", "xterm-256color").stdin(copy()?).stdout(copy()?).stderr(copy()?);
    unsafe {
        command.pre_exec(|| {
            // The shell leads its own session with this terminal, so Ctrl+C reaches what runs in it.
            if libc::setsid() < 0 || libc::ioctl(0, libc::TIOCSCTTY as _, 0) < 0 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let child = command.spawn().map_err(|e| format!("could not start a shell: {e}"))?;
    let output = pty.try_clone().map_err(|e| e.to_string())?;
    Ok((Shell { pty, child, session }, output))
}

/// Starts `program` in `folder` on a new pseudo-terminal. Also returns the side to read output from.
fn start(program: &str, folder: &str, cols: u16, rows: u16) -> Result<(Shell, File), String> {
    let mut command = Command::new(program);
    command.arg("-l");
    spawn(command, folder, cols, rows, None)
}

/// Starts or reattaches to a tmux session for this pane. Returns the shell, output side and scrollback.
fn start_kept(pane: &str, folder: &str, cols: u16, rows: u16, program: &str) -> Result<(Shell, File, Vec<u8>), String> {
    let plan = plan(pane, has_session);
    if !plan.attach {
        let made = tmux_args(&new_session_args(&plan.name, folder, cols, rows, program))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .output()
            .map_err(|e| format!("could not start tmux: {e}"))?;
        if !made.status.success() {
            return Err(String::from_utf8_lossy(&made.stderr).trim().to_string());
        }
    }
    configure();
    let _ = tmux_args(&resize_args(&plan.name, cols, rows))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    let history = if plan.attach { replay(&history(&plan.name), rows) } else { Vec::new() };
    match spawn(tmux_args(&attach_args(&plan.name)), folder, cols, rows, Some(plan.name.clone())) {
        Ok((shell, output)) => Ok((shell, output, history)),
        Err(e) => {
            if !plan.attach {
                let _ = tmux_args(&kill_args(&plan.name)).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status();
            }
            Err(e)
        }
    }
}

fn with<T>(f: impl FnOnce(&mut HashMap<String, Shell>) -> T) -> T {
    f(OPEN.lock().unwrap().get_or_insert_with(HashMap::new))
}

/// Opens a shell for a pane. Output arrives as base64 pieces; an empty one means the shell ended.
/// Returns true when the shell lives in a tmux session that outlives the app.
#[tauri::command(async)]
pub fn term_open(id: String, folder: String, cols: u16, rows: u16, on_data: Channel<String>) -> Result<bool, String> {
    let program = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
    let kept = if installed() {
        match start_kept(&id, &folder, cols, rows, &program) {
            Ok((shell, output, history)) => Some((shell, output, history)),
            Err(_) => None,
        }
    } else {
        None
    };
    let (shell, mut output, kept, history) = match kept {
        Some((shell, output, history)) => (shell, output, true, history),
        None => {
            let (shell, output) = start(&program, &folder, cols, rows)?;
            (shell, output, false, Vec::new())
        }
    };
    if !history.is_empty() {
        let _ = on_data.send(base64::engine::general_purpose::STANDARD.encode(&history));
    }
    with(|open| open.insert(id, shell));
    std::thread::spawn(move || {
        let mut piece = [0u8; 8192];
        while let Ok(n) = output.read(&mut piece) {
            if n == 0 {
                break;
            }
            let _ = on_data.send(base64::engine::general_purpose::STANDARD.encode(&piece[..n]));
        }
        let _ = on_data.send(String::new());
    });
    Ok(kept)
}

#[tauri::command(async)]
pub fn term_write(id: String, data: String) -> Result<(), String> {
    // Written outside the lock, so a shell that is not reading cannot hold up the others.
    let mut pty = with(|open| open.get(&id).map(|s| s.pty.try_clone()))
        .ok_or("this terminal is closed")?
        .map_err(|e| e.to_string())?;
    pty.write_all(data.as_bytes()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn term_resize(id: String, cols: u16, rows: u16) {
    with(|open| {
        if let Some(shell) = open.get(&id) {
            unsafe { libc::ioctl(shell.pty.as_raw_fd(), libc::TIOCSWINSZ as _, &size(cols, rows)) };
        }
    });
}

#[tauri::command(async)]
pub fn term_close(id: String) {
    let shell = with(|open| open.remove(&id));
    let session = shell.as_ref().and_then(|s| s.session.clone());
    drop(shell);
    if let Some(name) = session {
        let _ = tmux_args(&kill_args(&name)).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_shell_runs_in_the_folder() {
        let folder = std::env::temp_dir().canonicalize().unwrap();
        let (mut shell, mut output) = match start("/bin/sh", folder.to_str().unwrap(), 200, 24) {
            Ok(started) => started,
            // An agent's sandbox refuses terminals. Written straight to stderr so cargo does not hide it.
            Err(e) if e.contains("Operation not permitted") => {
                let _ = writeln!(std::io::stderr(), "SKIPPED a_shell_runs_in_the_folder: {e}");
                return;
            }
            Err(e) => panic!("{e}"),
        };
        shell.pty.write_all(b"test -t 0 && echo \"at $(pwd -P) $(stty size)\"; exit\n").unwrap();
        let mut seen = Vec::new();
        let mut piece = [0u8; 1024];
        while let Ok(n @ 1..) = output.read(&mut piece) {
            seen.extend_from_slice(&piece[..n]);
        }
        let seen = String::from_utf8_lossy(&seen);
        assert!(seen.contains(&format!("at {} 24 200", folder.display())), "{seen}");
    }

    #[test]
    fn panes_get_gyoza_sessions_and_reattach_to_live_ones() {
        let name = session_name("pane-42");
        assert_eq!(name, "gyoza-pane-42");
        assert_eq!(session_name("same.id:1"), "gyoza-same-id-1");
        assert_eq!(session_name(""), "gyoza-pane");

        // A live session is attached to, with its history replayed before the screen redraws.
        let live = plan("pane-42", |asked| {
            assert_eq!(asked, "gyoza-pane-42");
            true
        });
        assert!(live.attach);
        assert_eq!(attach_args(&live.name), vec!["attach-session".to_string(), "-t".to_string(), "=gyoza-pane-42".to_string()]);
        assert_eq!(
            capture_args(&live.name),
            vec!["capture-pane", "-p", "-e", "-S", "-", "-E", "-1", "-t", "=gyoza-pane-42"].iter().map(|s| s.to_string()).collect::<Vec<_>>()
        );
        assert_eq!(kill_args(&live.name), vec!["kill-session".to_string(), "-t".to_string(), "=gyoza-pane-42".to_string()]);

        // A missing session is started detached in the pane's folder and size.
        let fresh = plan("pane-43", |_| false);
        assert!(!fresh.attach);
        let made = new_session_args(&fresh.name, "/tmp/my folder", 120, 40, "/bin/zsh");
        assert_eq!(&made[..4], ["new-session", "-d", "-s", "gyoza-pane-43"]);
        assert!(made.contains(&"/tmp/my folder".to_string()));
        assert!(made.contains(&"120".to_string()) && made.contains(&"40".to_string()));
        assert!(made.iter().any(|arg| arg.contains("/bin/zsh") && arg.contains("-l")));

        // Replayed history uses CRLF and leaves the pane clear for tmux to redraw.
        assert_eq!(replay(b"old\nlines\n", 2), b"old\r\nlines\r\n\r\n\r\n".to_vec());
        assert!(replay(b"", 2).is_empty());
    }
}
