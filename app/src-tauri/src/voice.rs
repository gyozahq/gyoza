//! Voice input: passes what `voice.m` hears to the message box. Mac only.

use tauri::ipc::Channel;

#[cfg(target_os = "macos")]
mod mac {
    use std::ffi::{c_char, c_int, CStr, CString};
    use std::sync::Mutex;
    use tauri::ipc::Channel;

    static LISTENER: Mutex<Option<Channel<String>>> = Mutex::new(None);

    extern "C" {
        fn gyoza_voice_start(words: *const c_char, to: extern "C" fn(c_int, *const c_char));
        fn gyoza_voice_stop();
    }

    extern "C" fn report(kind: c_int, text: *const c_char) {
        let text = unsafe { CStr::from_ptr(text) }.to_string_lossy();
        let event = match kind {
            0 => serde_json::json!({ "t": "words", "text": text }),
            1 => serde_json::json!({ "t": "problem", "text": text }),
            _ => serde_json::json!({ "t": "end" }),
        };
        if let Some(to) = LISTENER.lock().unwrap().as_ref() {
            let _ = to.send(event.to_string());
        }
    }

    pub fn start(words: Vec<String>, to: Channel<String>) {
        // Whoever was listening before is told it is over.
        if let Some(old) = LISTENER.lock().unwrap().replace(to) {
            let _ = old.send(serde_json::json!({ "t": "end" }).to_string());
        }
        let words = CString::new(words.join("\n").replace('\0', "")).unwrap_or_default();
        unsafe { gyoza_voice_start(words.as_ptr(), report) }
    }

    pub fn stop() {
        unsafe { gyoza_voice_stop() }
    }
}

/// Listens until stopped. `words` are names the recognizer should expect, such as file names.
#[tauri::command]
pub fn voice_start(words: Vec<String>, on_event: Channel<String>) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    return Ok(mac::start(words, on_event));
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (words, on_event);
        Err("Voice input needs a Mac.".into())
    }
}

#[tauri::command]
pub fn voice_stop() {
    #[cfg(target_os = "macos")]
    mac::stop();
}
