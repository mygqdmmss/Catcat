use std::fs::File;
use std::io::{BufRead, BufReader, Seek, SeekFrom};
use std::path::PathBuf;
use std::sync::Mutex;

static PAPER_RECT: Mutex<Option<[f64; 4]>> = Mutex::new(None);

#[derive(Clone, serde::Serialize)]
pub(crate) struct ThreadState {
    id: String,
    status: String,
    ts: u64,
}

// Hooks start listening before the WebView has registered its event handlers.
// Retain only the latest status per chat so a fresh or reloaded view can catch up.
static RECENT: Mutex<Vec<ThreadState>> = Mutex::new(Vec::new());

pub(crate) fn record(event: &crate::mcp::AgentCompanionEvent) {
    let (Some(id), Some(status), Some(source)) = (&event.session, &event.status, &event.source) else { return };
    if event.kind != "status" || !source.eq_ignore_ascii_case("Codex") || thread_url(id).is_err() {
        return;
    }
    let mut recent = RECENT.lock().unwrap();
    if let Some(index) = recent.iter().position(|e| e.id == *id) {
        if recent[index].ts > event.ts { return; }
        recent.remove(index);
    } else if recent.len() >= 256 {
        recent.remove(0);
    }
    recent.push(ThreadState { id: id.clone(), status: status.clone(), ts: event.ts });
}

#[tauri::command]
pub(crate) fn codex_note_states() -> Vec<ThreadState> {
    RECENT.lock().unwrap().clone()
}

fn thread_url(id: &str) -> Result<String, String> {
    let valid = id.len() == 36 && id.bytes().enumerate().all(|(i, b)| match i {
        8 | 13 | 18 | 23 => b == b'-',
        _ => b.is_ascii_hexdigit(),
    });
    if !valid {
        return Err("Invalid Codex thread id".to_string());
    }
    Ok(format!("codex://threads/{id}"))
}

#[tauri::command]
pub(crate) fn open_codex_thread(thread_id: String) -> Result<(), String> {
    crate::updater::open_system_url(&thread_url(&thread_id)?)
}

// The local index contains user-visible titles only. Read a bounded tail and use the
// last matching entry so renames win; session transcripts are never needed.
fn indexed_title(file: File, id: &str) -> Option<String> {
    let start = file.metadata().ok()?.len().saturating_sub(2 * 1024 * 1024);
    let mut reader = BufReader::new(file);
    reader.seek(SeekFrom::Start(start)).ok()?;
    if start > 0 {
        reader.read_until(b'\n', &mut Vec::new()).ok()?;
    }
    let mut title = None;
    for line in reader.lines().map_while(Result::ok) {
        if !line.contains(id) { continue; }
        let Ok(row) = serde_json::from_str::<serde_json::Value>(&line) else { continue };
        if row["id"].as_str() == Some(id) {
            if let Some(name) = row["thread_name"].as_str() {
                let short: String = name.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(32).collect();
                if !short.is_empty() { title = Some(short); }
            }
        }
    }
    title
}

#[tauri::command]
pub(crate) async fn codex_thread_title(thread_id: String) -> Option<String> {
    thread_url(&thread_id).ok()?;
    let dir = std::env::var_os("CODEX_HOME").map(PathBuf::from).or_else(|| {
        std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
            .map(|p| PathBuf::from(p).join(".codex"))
    })?;
    tauri::async_runtime::spawn_blocking(move || {
        indexed_title(File::open(dir.join("session_index.jsonl")).ok()?, &thread_id)
    }).await.ok().flatten()
}

#[tauri::command]
pub(crate) fn set_codex_paper_rect(rect: Option<[f64; 4]>) {
    *PAPER_RECT.lock().unwrap() = rect;
}

#[cfg(not(target_os = "linux"))]
pub(crate) fn over_paper(x: f64, y: f64) -> bool {
    PAPER_RECT.lock().unwrap().is_some_and(|[l, t, r, b]| {
        (l..=r).contains(&x) && (t..=b).contains(&y)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opens_only_the_requested_local_chat() {
        let id = "00000000-abcd-4000-8000-000000000001";
        assert_eq!(thread_url(id).unwrap(), format!("codex://threads/{id}"));
        for invalid in ["", "http://example.org", "codex://settings", &format!("{id}?view=other")] {
            assert!(thread_url(invalid).is_err());
        }
    }
}
