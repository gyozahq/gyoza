// Real shells for terminal panes: each has its own pseudo-terminal and lives until it is closed.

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

struct Shell {
    pty: File,
    child: Child,
}

impl Drop for Shell {
    /// Closing hangs up the shell and everything running in it.
    fn drop(&mut self) {
        unsafe { libc::killpg(self.child.id() as libc::pid_t, libc::SIGHUP) };
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn size(cols: u16, rows: u16) -> libc::winsize {
    libc::winsize { ws_col: cols.max(2), ws_row: rows.max(2), ws_xpixel: 0, ws_ypixel: 0 }
}

/// Starts `program` in `folder` on a new pseudo-terminal. Also returns the side to read output from.
fn start(program: &str, folder: &str, cols: u16, rows: u16) -> Result<(Shell, File), String> {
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
    let mut command = Command::new(program);
    command.arg("-l").current_dir(folder).env("TERM", "xterm-256color").stdin(copy()?).stdout(copy()?).stderr(copy()?);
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
    Ok((Shell { pty, child }, output))
}

fn with<T>(f: impl FnOnce(&mut HashMap<String, Shell>) -> T) -> T {
    f(OPEN.lock().unwrap().get_or_insert_with(HashMap::new))
}

/// Opens a shell for a pane. Output arrives as base64 pieces; an empty one means the shell ended.
#[tauri::command(async)]
pub fn term_open(id: String, folder: String, cols: u16, rows: u16, on_data: Channel<String>) -> Result<(), String> {
    let program = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
    let (shell, mut output) = start(&program, &folder, cols, rows)?;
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
    Ok(())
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
    drop(shell);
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
}
