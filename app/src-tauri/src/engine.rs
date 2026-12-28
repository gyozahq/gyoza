// Which engine the app runs: the person's own if they have one, else the one the app carries,
// unpacked into ~/.gyoza/engine so its path stays the same when the app moves or updates.

use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::Mutex;

/// How much of the engine is unpacked, 0 to 100.
pub static PERCENT: AtomicU8 = AtomicU8::new(0);
static UNPACKING: Mutex<()> = Mutex::new(());

fn home() -> PathBuf {
    PathBuf::from(std::env::var("HOME").unwrap_or_default()).join(".gyoza")
}

/// GYOZA_BIN, else the link `gyoza setup` makes, else `gyoza` on PATH.
fn theirs(gyoza: &Path) -> Option<PathBuf> {
    if let Ok(p) = std::env::var("GYOZA_BIN") {
        return Some(p.into());
    }
    let link = gyoza.join("gyoza");
    // `gyoza setup` run by the app's engine links back to it, which still has to be kept up to date.
    let ours = std::fs::read_link(&link).is_ok_and(|to| to.starts_with(gyoza.join("engine")));
    if link.exists() && !ours {
        return Some(link);
    }
    std::env::split_paths(&std::env::var_os("PATH")?).map(|p| p.join("gyoza")).find(|p| p.is_file())
}

/// The folder in the app that holds its engine. A development build has none.
fn carried() -> Option<PathBuf> {
    Some(std::env::current_exe().ok()?.parent()?.parent()?.join("Resources/engine"))
}

/// Links ~/.gyoza/screens to the app's screens, so whichever engine runs can show them on paired devices.
pub fn link_screens() {
    if let Some(from) = carried().map(|p| p.join("screens")).filter(|p| p.is_dir()) {
        let link = home().join("screens");
        let _ = std::fs::create_dir_all(home());
        let _ = std::fs::remove_file(&link);
        let _ = std::os::unix::fs::symlink(from, link);
    }
}

/// Where `gyoza` is, unpacking the app's engine first if that is the one to use.
pub fn bin() -> Result<PathBuf, String> {
    if let Some(found) = theirs(&home()) {
        return Ok(found);
    }
    match carried().filter(|p| p.join("version").is_file()) {
        Some(from) => unpack(&from, &home().join("engine")),
        None => Ok("gyoza".into()), // a development build carries none
    }
}

/// Unpacks the archive in `from` into `to/<version>` and points `to/current` at it, once per version.
fn unpack(from: &Path, to: &Path) -> Result<PathBuf, String> {
    let _one = UNPACKING.lock().map_err(|e| e.to_string())?;
    let fail = |e: std::io::Error| format!("could not set up the engine: {e}");
    let stamp = std::fs::read_to_string(from.join("version")).map_err(fail)?;
    let (version, files) = stamp.trim().split_once(' ').ok_or("the app's engine is damaged")?;
    let files: usize = files.parse().map_err(|_| "the app's engine is damaged")?;
    let current = to.join("current");
    let before = std::fs::read_link(&current).ok();
    let folder = to.join(version);
    if !folder.join("bin/gyoza").is_file() {
        let partial = to.join(format!(".{version}.partial"));
        let _ = std::fs::remove_dir_all(&partial);
        std::fs::create_dir_all(&partial).map_err(fail)?;
        let mut tar = Command::new("tar")
            .arg("-xzvf").arg(from.join("engine.tar.gz")).arg("-C").arg(&partial)
            .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped())
            .spawn().map_err(fail)?;
        // macOS tar names each file on stderr, GNU tar on stdout. The other stream stays empty.
        let names: Box<dyn std::io::Read> = if cfg!(target_os = "macos") {
            Box::new(tar.stderr.take().ok_or("no output from tar")?)
        } else {
            Box::new(tar.stdout.take().ok_or("no output from tar")?)
        };
        for (n, _) in BufReader::new(names).split(b'\n').enumerate() {
            PERCENT.store((n * 100 / files.max(1)).min(99) as u8, Ordering::Relaxed);
        }
        if !tar.wait().map_err(fail)?.success() {
            let _ = std::fs::remove_dir_all(&partial);
            return Err("could not unpack the engine. Check that this Mac has free space.".into());
        }
        let _ = std::fs::remove_dir_all(&folder);
        std::fs::rename(&partial, &folder).map_err(fail)?;
    }
    if before.as_deref() != Some(Path::new(version)) {
        let next = to.join(".current");
        let _ = std::fs::remove_file(&next);
        std::os::unix::fs::symlink(version, &next).map_err(fail)?;
        std::fs::rename(&next, &current).map_err(fail)?;
        // The one before stays for runs that are still using it.
        for old in std::fs::read_dir(to).map_err(fail)?.flatten() {
            let name = old.file_name();
            if name != "current" && name != version && Some(Path::new(&name)) != before.as_deref() {
                let _ = std::fs::remove_dir_all(old.path());
            }
        }
    }
    PERCENT.store(100, Ordering::Relaxed);
    Ok(current.join("bin/gyoza"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_open_then_app_updates() {
        let root = std::env::temp_dir().join(format!("gyoza-engine-{}", std::process::id()));
        let (from, to, made) = (root.join("app"), root.join("engine"), root.join("made"));
        std::fs::create_dir_all(&from).unwrap();
        std::fs::create_dir_all(made.join("bin")).unwrap();
        let carry = |version: &str| {
            std::fs::write(made.join("bin/gyoza"), version).unwrap();
            assert!(Command::new("tar").arg("-czf").arg(from.join("engine.tar.gz")).arg("-C").arg(&made).arg(".").status().unwrap().success());
            std::fs::write(from.join("version"), format!("{version} 3\n")).unwrap();
            unpack(&from, &to).unwrap()
        };
        for version in ["one", "two", "three"] {
            assert_eq!(std::fs::read_to_string(carry(version)).unwrap(), version);
        }
        assert!(!to.join("one").exists() && to.join("two").exists());
        std::fs::remove_dir_all(root).unwrap();
    }
}
