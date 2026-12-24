// The images in a chat, kept as file paths. The same rules as src/gyoza/images.py: change both together.

use base64::{engine::general_purpose::STANDARD, Engine};
use regex::Regex;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs::{self, DirBuilder};
use std::os::unix::fs::DirBuilderExt;
use std::path::{Component, Path, PathBuf};
use std::sync::LazyLock;
use std::time::UNIX_EPOCH;

const ATTACHED: &str = "\n\nAttached files (read them):\n";
const ENDINGS: [&str; 6] = [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"];

static BREAKS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"[\s\x1c-\x1f"'`()<>\[\]|;,=]+"#).unwrap());
/// Quoted text, for names with spaces.
static QUOTED: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#""([^"\n]{1,300})"|'([^'\n]{1,300})'|`([^`\n]{1,300})`"#).unwrap());

/// Images already shown, each with when it was written, so a newer version of one still shows.
pub type Shown = HashSet<(String, u64)>;

fn is_image(name: &str) -> bool {
    let name = name.to_lowercase();
    ENDINGS.iter().any(|e| name.ends_with(e))
}

fn written_at(path: &str) -> Option<f64> {
    Some(fs::metadata(path).ok()?.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_secs_f64())
}

/// The image type a file's first bytes show.
fn kind(head: &[u8]) -> Option<&'static str> {
    let starts: [(&[u8], &str); 3] = [(b"\x89PNG\r\n\x1a\n", "png"), (b"\xff\xd8\xff", "jpeg"), (b"GIF8", "gif")];
    if let Some((_, kind)) = starts.iter().find(|(start, _)| head.starts_with(start)) {
        return Some(kind);
    }
    if head.starts_with(b"RIFF") && head.get(8..12) == Some(b"WEBP") {
        return Some("webp");
    }
    head.windows(4).any(|w| w == b"<svg").then_some("svg")
}

/// Keeps an image that is only inside the chat file as a file of its own, named by its content.
fn save(data: &str, home: &Path) -> Option<String> {
    let kind = kind(&STANDARD.decode(data.get(..2000).unwrap_or(data)).ok()?)?;
    let folder = home.join(".gyoza/images");
    let name: String = Sha256::digest(data).iter().take(12).map(|b| format!("{b:02x}")).collect();
    let path = folder.join(format!("{name}.{kind}"));
    if !path.exists() {
        DirBuilder::new().recursive(true).mode(0o700).create(&folder).ok()?;
        let part = path.with_extension(std::process::id().to_string());
        fs::write(&part, STANDARD.decode(data).ok()?).ok()?;
        fs::rename(&part, &path).ok()?;
    }
    Some(path.to_string_lossy().into_owned())
}

/// Saves every image found inside a message or tool result and gives their paths.
pub fn inline(v: &Value, home: &Path) -> Vec<String> {
    match v {
        Value::Array(a) => a.iter().flat_map(|x| inline(x, home)).collect(),
        Value::Object(o) if v["type"] != "image" && v["type"] != "input_image" => o.values().flat_map(|x| inline(x, home)).collect(),
        Value::Object(_) => {
            let source = if v["source"].is_object() { &v["source"] } else { v };
            let url = source["image_url"].as_str().and_then(|u| u.split_once(";base64,")).map(|(_, d)| d);
            let data = source["data"].as_str().filter(|d| !d.is_empty()).or(url);
            data.and_then(|d| save(d, home)).into_iter().collect()
        }
        _ => vec![],
    }
}

/// A request without the images listed under it, and those images. Other attached files stay listed.
pub fn attached(text: &str) -> (String, Vec<String>) {
    let Some((said, tail)) = text.rsplit_once(ATTACHED) else { return (text.into(), vec![]) };
    if !tail.lines().all(|l| l.starts_with("- ")) {
        return (text.into(), vec![]);
    }
    let (pics, rest): (Vec<&str>, Vec<&str>) = tail.lines().partition(|l| is_image(l));
    let kept = if rest.is_empty() { String::new() } else { format!("{ATTACHED}{}", rest.join("\n")) };
    (format!("{said}{kept}"), pics.iter().map(|l| l[2..].into()).collect())
}

fn words<'a>(v: &'a Value, out: &mut Vec<&'a str>) {
    match v {
        Value::String(s) => {
            out.extend(BREAKS.split(s));
            out.extend(QUOTED.captures_iter(s).filter_map(|m| m.get(1).or(m.get(2)).or(m.get(3))).map(|m| m.as_str()));
        }
        Value::Array(a) => a.iter().for_each(|x| words(x, out)),
        Value::Object(o) => o.values().for_each(|x| words(x, out)),
        _ => {}
    }
}

/// A path with "." and ".." worked out, as Python's normpath does.
fn normal(path: PathBuf) -> String {
    let mut out = PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => drop(out.pop()),
            part => out.push(part),
        }
    }
    out.to_string_lossy().into_owned()
}

/// The image files that some text or tool input names and that exist, with when each was last written.
fn named(v: &Value, cwd: &str, home: &Path) -> Vec<(String, f64)> {
    let mut all = Vec::new();
    words(v, &mut all);
    let mut out: Vec<(String, f64)> = Vec::new();
    for w in all {
        let w = w.strip_prefix("file://").unwrap_or(w).trim_matches('*').trim_end_matches(['.', ':', '!', '?']);
        if !is_image(w) {
            continue;
        }
        let full = match w.strip_prefix("~/") {
            Some(rest) => home.join(rest),
            None => Path::new(cwd).join(w),
        };
        let path = normal(full);
        if let Some(at) = written_at(&path).filter(|_| !out.iter().any(|(p, _)| *p == path)) {
            out.push((path, at));
        }
    }
    out
}

pub fn known(paths: &[String]) -> Shown {
    let files = paths.iter().filter(|p| Path::new(p).is_file());
    files.filter_map(|p| Some((p.clone(), written_at(p)?.to_bits()))).collect()
}

/// The named images written between two times, so a file that is only mentioned does not count.
pub fn written(v: &Value, cwd: &str, (start, end): (f64, f64), home: &Path) -> Vec<String> {
    named(v, cwd, home).into_iter().filter(|(_, at)| start - 1.0 <= *at && *at <= end + 2.0).map(|(p, _)| p).collect()
}

/// The images one tool call gave: files it wrote, else those in its result. `said` is its input and output
/// text. `shown` holds what the turn already shows, so reading a picture back does not repeat it.
pub fn of_step(said: &Value, result: &Value, cwd: &str, (start, end): (f64, f64), shown: &mut Shown, home: &Path) -> Vec<String> {
    let files = named(said, cwd, home);
    let repeat = files.iter().any(|(p, at)| shown.contains(&(p.clone(), at.to_bits())));
    let new: Vec<_> = files.into_iter()
        .filter(|(p, at)| start - 1.0 <= *at && *at <= end + 2.0 && !shown.contains(&(p.clone(), at.to_bits())))
        .collect();
    if new.is_empty() {
        return if repeat { vec![] } else { inline(result, home) };
    }
    shown.extend(new.iter().map(|(p, at)| (p.clone(), at.to_bits())));
    new.into_iter().map(|(p, _)| p).collect()
}
