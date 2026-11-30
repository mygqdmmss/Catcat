use crate::mcp::AgentCompanionEvent;
use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::Emitter;

const CAPACITY: usize = 50;
// Legacy notifications can have neither a turn id nor a start event. Coalesce a
// short burst, then allow another terminal-only task from the very same client.
const DUPLICATE_MS: u64 = 15_000;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct JournalEntry {
    id: String,
    status: Outcome,
    source: String,
    thread_id: Option<String>,
    ts: u64,
    unread: bool,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Outcome { Done, Error }

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct JournalSnapshot {
    entries: Vec<JournalEntry>,
    unread_count: usize,
}

#[derive(Clone, Serialize, Deserialize)]
struct Row {
    #[serde(flatten)]
    entry: JournalEntry,
    scope: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    turn: Option<u64>,
    #[serde(default, skip_serializing_if = "is_false")]
    recovering: bool,
}

fn is_false(value: &bool) -> bool { !*value }

#[derive(Clone, Serialize, Deserialize)]
struct OpenTask {
    scope: u64,
    turn: Option<u64>,
    since: u64,
}

#[derive(Default, Clone, Serialize, Deserialize)]
struct Book {
    next_id: u64,
    rows: Vec<Row>,
    // A start immediately before the application restarts still separates two
    // tasks in a chat. Only store correlation keys, never intermediate output.
    open: Vec<OpenTask>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Change { None, Internal, Visible }

// Stable across restarts/compiler versions. Free-form source/session values and
// turn identifiers are used for equality only; never write their text to disk.
fn key(parts: &[&str]) -> u64 {
    let mut hash = 0xcbf29ce484222325u64;
    for part in parts {
        for byte in (part.len() as u64).to_le_bytes().into_iter().chain(part.bytes()) {
            hash = (hash ^ u64::from(byte)).wrapping_mul(0x100000001b3);
        }
    }
    hash
}

fn source_label(raw: &str) -> &'static str {
    match raw {
        "codex" | "codex cli" | "openai codex" => "Codex",
        "claude" | "claude code" => "Claude",
        "deepseek" | "dsh" => "DeepSeek",
        "workbuddy" | "codebuddy" => "WorkBuddy",
        "cursor" => "Cursor",
        "copilot" | "github copilot" => "Copilot",
        "antigravity" => "Antigravity",
        "gemini" | "gemini cli" => "Gemini",
        "opencode" | "open code" => "OpenCode",
        "trae" | "trae ai" => "Trae",
        "windsurf" => "Windsurf",
        "doubao" | "豆包工作版" => "豆包工作版",
        "qwen" | "千问" => "千问",
        "mcp" => "MCP",
        _ => "AI",
    }
}

fn codex_id(id: &str) -> bool {
    id.len() == 36 && id.bytes().enumerate().all(|(index, byte)| match index {
        8 | 13 | 18 | 23 => byte == b'-',
        _ => byte.is_ascii_hexdigit(),
    })
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

impl Book {
    fn snapshot(&self) -> JournalSnapshot {
        JournalSnapshot {
            entries: self.rows.iter().map(|r| r.entry.clone()).collect(),
            unread_count: self.rows.iter().filter(|r| r.entry.unread).count(),
        }
    }

    fn mark_read(&mut self, ids: &[String]) -> Change {
        let mut change = Change::None;
        for row in &mut self.rows {
            if row.entry.unread && ids.contains(&row.entry.id) {
                row.entry.unread = false;
                change = Change::Visible;
            }
        }
        change
    }

    fn next_id(&mut self) -> String {
        self.next_id += 1;
        format!("j-{:x}", self.next_id)
    }

    fn insert(&mut self, row: Row) {
        let index = self.rows.partition_point(|r| r.entry.ts > row.entry.ts);
        self.rows.insert(index, row);
        self.rows.truncate(CAPACITY);
    }

    fn reconcile(&mut self, at: usize, turn: Option<u64>, status: Outcome, ts: u64) -> Change {
        if self.rows[at].entry.status == Outcome::Error && status == Outcome::Done {
            let mut row = self.rows.remove(at);
            row.turn = row.turn.or(turn);
            row.entry.status = status;
            row.recovering = false;
            row.entry.ts = ts.max(row.entry.ts);
            // A stale 'mark read' for an error must not swallow its new resolution.
            row.entry.id = self.next_id();
            row.entry.unread = true;
            self.insert(row);
            return Change::Visible;
        }
        if turn.is_some() && self.rows[at].turn.is_none() {
            self.rows[at].turn = turn;
            return Change::Internal;
        }
        Change::None
    }

    fn observe(&mut self, event: &AgentCompanionEvent) -> Change {
        if event.kind != "status" { return Change::None; }
        let outcome = match event.status.as_deref() {
            Some("done") => Some(Outcome::Done),
            Some("error") => Some(Outcome::Error),
            Some("working" | "thinking" | "waiting") => None,
            _ => return Change::None,
        };
        let timestamp = now_ms();
        let ts = if event.ts == 0 || event.ts > timestamp.saturating_add(60_000) { timestamp } else { event.ts };
        let raw_source = event.source.as_deref().unwrap_or("ai").trim().to_ascii_lowercase();
        let source = source_label(&raw_source);
        let origin = if source == "AI" { raw_source.as_str() } else { source };
        let session = event.session.as_deref().unwrap_or("").trim();
        let thread_id = if source == "Codex" && codex_id(session) { Some(session.to_ascii_lowercase()) } else { None };
        let scope = key(&[origin, thread_id.as_deref().unwrap_or(session)]);
        let turn = event.journal_turn.as_deref().map(str::trim).filter(|t| !t.is_empty()).map(|t| key(&[t]));

        if let Some(id) = turn {
            if let Some(at) = self.rows.iter().position(|r| r.scope == scope && r.turn == Some(id)) {
                return outcome.map_or(Change::None, |status| self.reconcile(at, turn, status, ts));
            }
        }
        let active = self.open.iter().position(|o| o.scope == scope);
        let latest = self.rows.iter().position(|r| r.scope == scope);
        if outcome.is_none() {
            if let Some(at) = active {
                let open = &mut self.open[at];
                if ts < open.since { return Change::None; }
                if event.journal_start && (open.turn != turn || ts > open.since) {
                    open.turn = turn;
                    open.since = ts;
                    return Change::Internal;
                }
                if turn.is_some() && open.turn != turn {
                    if open.turn.is_some() { open.since = ts; }
                    open.turn = turn;
                    return Change::Internal;
                }
                return Change::None;
            }
            if let Some(at) = latest {
                let row = &self.rows[at];
                if ts < row.entry.ts && turn.is_none() { return Change::None; }
                if !event.journal_start && row.entry.status == Outcome::Error
                    && (row.turn == turn || row.turn.is_none() || turn.is_none()) {
                    // Continuing to use tools after a failure is a recovery attempt.
                    if !row.recovering || (row.turn.is_none() && turn.is_some()) {
                        let row = &mut self.rows[at];
                        row.turn = row.turn.or(turn);
                        row.recovering = true;
                        return Change::Internal;
                    }
                    return Change::None;
                }
            }
            if self.open.len() >= CAPACITY * 2 { self.open.remove(0); }
            self.open.push(OpenTask { scope, turn, since: ts });
            return Change::Internal;
        }
        let status = outcome.unwrap();
        let matches_open = active.is_some_and(|at| {
            let open = &self.open[at];
            ts >= open.since && (turn.is_none() || open.turn.is_none() || open.turn == turn)
        });
        if !matches_open {
            if let Some(at) = latest {
                let row = &self.rows[at];
                let compatible = row.turn.is_none() || turn.is_none();
                let burst = row.entry.ts.abs_diff(ts) <= DUPLICATE_MS;
                // Named sessions can recover hours later through an unlabelled Stop.
                // With no session we cannot correlate distant terminal-only reports.
                let recovery = (!session.is_empty() || row.recovering) && active.is_none()
                    && row.entry.status == Outcome::Error && status == Outcome::Done && ts >= row.entry.ts;
                if compatible && (burst || recovery) {
                    return self.reconcile(at, turn, status, ts);
                }
                if turn.is_none() && ts < row.entry.ts { return Change::None; }
            }
        }
        let linked_turn = if matches_open {
            turn.or(self.open.remove(active.unwrap()).turn)
        } else { turn };
        let id = self.next_id();
        self.insert(Row {
            scope, turn: linked_turn, recovering: false,
            entry: JournalEntry { id, source: source.to_owned(), thread_id, status, ts, unread: true },
        });
        Change::Visible
    }
}

struct Store {
    path: PathBuf,
    book: Option<Book>,
}

impl Store {
    fn new(path: PathBuf) -> Self { Self { path, book: None } }

    fn load(&mut self) -> Result<&Book, String> {
        if self.book.is_none() {
            let book = match fs::read(&self.path) {
                Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| format!("Cannot read task journal: {e}"))?,
                Err(e) if e.kind() == io::ErrorKind::NotFound => Book::default(),
                Err(e) => return Err(format!("Cannot open task journal: {e}")),
            };
            self.book = Some(book);
        }
        Ok(self.book.as_ref().unwrap())
    }

    fn update(&mut self, edit: impl FnOnce(&mut Book) -> Change) -> Result<Change, String> {
        let mut next = self.load()?.clone();
        let change = edit(&mut next);
        if change != Change::None {
            save(&self.path, &next).map_err(|e| format!("Cannot save task journal: {e}"))?;
            self.book = Some(next);
        }
        Ok(change)
    }
}

static TEMP_ID: AtomicU64 = AtomicU64::new(0);

fn save(path: &Path, book: &Book) -> io::Result<()> {
    let data = serde_json::to_vec(book)?;
    fs::create_dir_all(path.parent().unwrap())?;
    // Never delete the previous journal. rename replaces it atomically on the
    // same filesystem, including Windows. create_new avoids stale temp collisions.
    let (tmp, mut file) = loop {
        let sequence = TEMP_ID.fetch_add(1, Ordering::Relaxed);
        let tmp = path.with_extension(format!("tmp-{}-{sequence}", std::process::id()));
        match OpenOptions::new().create_new(true).write(true).open(&tmp) {
            Ok(file) => break (tmp, file),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    };
    let result = (|| {
        file.write_all(&data)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&tmp, path)
    })();
    if result.is_err() { let _ = fs::remove_file(tmp); }
    result
}

static JOURNAL: OnceLock<Mutex<Store>> = OnceLock::new();

fn store() -> Result<std::sync::MutexGuard<'static, Store>, String> {
    JOURNAL.get_or_init(|| Mutex::new(Store::new(crate::config::app_data_dir().join("task-journal.json"))))
        .lock().map_err(|_| "Task journal lock unavailable".to_string())
}

pub(crate) fn record(event: &AgentCompanionEvent) -> Result<bool, String> {
    if event.kind != "status" { return Ok(false); }
    Ok(store()?.update(|b| b.observe(event))? == Change::Visible)
}

#[tauri::command]
pub(crate) fn list_task_journal() -> Result<JournalSnapshot, String> {
    Ok(store()?.load()?.snapshot())
}

#[tauri::command]
pub(crate) fn mark_task_journal_read(app: tauri::AppHandle, ids: Vec<String>) -> Result<JournalSnapshot, String> {
    let (change, snapshot) = {
        let mut store = store()?;
        let change = store.update(|book| book.mark_read(&ids))?;
        (change, store.load()?.snapshot())
    };
    if change == Change::Visible { let _ = app.emit("kuro-task-journal", ()); }
    Ok(snapshot)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::Arc;

    const CHAT: &str = "00000000-abcd-4000-8000-000000000001";

    fn event(status: &str, source: &str, session: Option<&str>, turn: Option<&str>, start: bool, ts: u64) -> AgentCompanionEvent {
        serde_json::from_value(json!({
            "kind": "status", "source": source, "session": session, "status": status,
            "journalTurn": turn, "journalStart": start, "ts": ts,
            "text": "PRIVATE MESSAGE", "tool": "PRIVATE COMMAND"
        })).unwrap()
    }

    fn codex(status: &str, turn: Option<&str>, ts: u64) -> AgentCompanionEvent {
        event(status, "Codex", Some(CHAT), turn, status == "working", ts)
    }

    #[test]
    fn late_notify_and_new_turn_share_chat_without_losing_either_task() {
        let mut book = Book::default();
        book.observe(&codex("working", Some("one"), 1));
        book.observe(&codex("done", None, 2)); // Stop without a turn id
        book.observe(&codex("working", Some("two"), 3));
        assert_eq!(book.observe(&codex("done", Some("one"), 4)), Change::None);
        assert_eq!(book.observe(&codex("done", Some("two"), 5)), Change::Visible);
        assert_eq!(book.observe(&codex("done", None, 6)), Change::None);
        assert_eq!(book.snapshot().unread_count, 2);
        assert_eq!(book.rows[0].entry.thread_id.as_deref(), Some(CHAT));
        assert_eq!(book.rows[1].entry.ts, 2);
    }

    #[test]
    fn native_stop_and_notify_inputs_converge_via_the_real_hook_parser() {
        let mut book = Book::default();
        for turn in ["task-1", "task-2"] {
            let prompt = json!({"hook_event_name":"UserPromptSubmit","session_id":CHAT,"turn_id":turn});
            let stop = json!({"hook_event_name":"Stop","session_id":CHAT});
            let notify = json!({"type":"agent-turn-complete","thread-id":CHAT,"turn-id":turn});
            for (payload, source) in [(&prompt, Some("Codex")), (&stop, Some("Codex")), (&notify, None)] {
                let event = crate::mcp::parse_hook_payload(payload, source, None, None).unwrap();
                book.observe(&event);
            }
        }
        assert_eq!(book.snapshot().unread_count, 2);
        assert!(book.rows.iter().all(|r| r.turn.is_some() && r.entry.thread_id.as_deref() == Some(CHAT)));
    }

    #[test]
    fn error_recovery_has_one_updated_unread_row_and_a_stale_receipt_cannot_read_it() {
        let mut book = Book::default();
        book.observe(&codex("error", None, 1));
        let id = book.rows[0].entry.id.clone();
        book.mark_read(std::slice::from_ref(&id));
        book.observe(&codex("thinking", None, 2));
        book.observe(&codex("done", None, 3600000));
        assert_eq!(book.rows.len(), 1);
        assert_eq!(book.rows[0].entry.status, Outcome::Done);
        assert_eq!(book.mark_read(&[id]), Change::None);
        assert_eq!(book.snapshot().unread_count, 1);
        book.observe(&codex("working", None, 3600001));
        book.observe(&codex("error", None, 3600002));
        book.observe(&codex("working", None, 3600003)); // actual new prompt after error
        book.observe(&codex("done", None, 3600004));
        assert_eq!(book.rows.len(), 3);
    }

    #[test]
    fn explicit_turns_separate_notify_only_tasks_even_at_the_same_timestamp() {
        let mut book = Book::default();
        book.observe(&codex("done", Some("a"), 1));
        book.observe(&codex("done", Some("b"), 1));
        book.observe(&codex("done", Some("a"), 999999));
        assert_eq!(book.rows.len(), 2);
    }

    #[test]
    fn missing_turn_on_open_is_enriched_and_late_unseen_turn_does_not_close_its_successor() {
        let mut book = Book::default();
        book.observe(&codex("working", None, 1));
        book.observe(&codex("thinking", Some("enriched"), 2));
        book.observe(&codex("done", None, 3));
        assert_eq!(book.rows[0].turn, Some(key(&["enriched"])));
        book.observe(&codex("working", None, 4));
        book.observe(&codex("done", None, 5));
        book.observe(&codex("working", Some("current"), 6));
        assert_eq!(book.observe(&codex("done", Some("previous"), 7)), Change::Internal);
        assert_eq!(book.open[0].turn, Some(key(&["current"])));
        assert_eq!(book.rows[0].turn, Some(key(&["previous"])));
        book.observe(&codex("done", None, 8));
        assert_eq!(book.rows.len(), 3);
        assert_eq!(book.rows[0].turn, Some(key(&["current"])));
    }

    #[test]
    fn actual_new_prompt_replaces_an_unfinished_turn_even_if_its_id_is_missing() {
        let mut book = Book::default();
        book.observe(&codex("working", Some("abandoned"), 1));
        book.observe(&codex("working", None, 2));
        book.observe(&codex("done", None, 3));
        book.observe(&codex("done", Some("current"), 4));
        assert_eq!(book.rows.len(), 1);
        assert_eq!(book.rows[0].turn, Some(key(&["current"])));
    }

    #[test]
    fn anonymous_sources_and_named_sessions_have_independent_scopes() {
        let mut book = Book::default();
        for (source, session) in [("MCP", None), ("Gemini", None), ("MCP", Some("PRIVATE SESSION"))] {
            book.observe(&event("done", source, session, None, false, 1));
        }
        assert_eq!(book.observe(&event("done","MCP", None, None, false, 2)), Change::None);
        book.observe(&event("done","MCP", None, None, false, DUPLICATE_MS + 2));
        assert_eq!(book.rows.len(), 4);
        book.observe(&event("working","MCP",None,None,false,DUPLICATE_MS + 3));
        book.observe(&event("done","MCP",None,None,false,DUPLICATE_MS + 4));
        assert_eq!(book.rows.len(), 5);
    }

    #[test]
    fn corrections_after_anonymous_recovery_progress_survive_an_idle_gap() {
        let mut book = Book::default();
        book.observe(&event("error","MCP",None,None,false,1));
        book.observe(&event("thinking","MCP",None,None,false,2));
        book.observe(&event("done","MCP",None,None,false,1_200_000));
        assert_eq!(book.rows.len(), 1);
        assert_eq!(book.rows[0].entry.status, Outcome::Done);
    }

    #[test]
    fn capacity_chronology_and_data_minimization() {
        let mut book = Book::default();
        for i in 1..=70 {
            book.observe(&event("done", "PRIVATE CLIENT", Some("PRIVATE SESSION"), Some(&format!("PRIVATE TURN {i}")), false, i));
        }
        assert_eq!(book.rows.len(), CAPACITY);
        assert_eq!(book.rows.first().unwrap().entry.ts, 70);
        assert_eq!(book.rows.last().unwrap().entry.ts, 21);
        let serialized = serde_json::to_string(&book).unwrap();
        assert!(!serialized.contains("PRIVATE"));
        assert!(book.snapshot().entries.iter().all(|e| e.source == "AI" && e.thread_id.is_none()));
    }

    fn temporary_store() -> (PathBuf, Store) {
        let n = TEMP_ID.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("kuro-journal-test-{}-{}-{n}", std::process::id(), now_ms()));
        let path = dir.join("book.json");
        (dir, Store::new(path))
    }

    #[test]
    fn restart_and_concurrent_acknowledgment_only_consume_the_ids_seen() {
        let (dir, mut store) = temporary_store();
        store.update(|b| b.observe(&codex("done", Some("old"), 1))).unwrap();
        let old_id = store.load().unwrap().rows[0].entry.id.clone();
        let path = store.path.clone();
        let store = Arc::new(Mutex::new(store));
        std::thread::scope(|s| {
            let writer = Arc::clone(&store);
            s.spawn(move || writer.lock().unwrap().update(|b| b.observe(&codex("done",Some("new"),2))).unwrap());
            let reader = Arc::clone(&store);
            s.spawn(move || reader.lock().unwrap().update(|b| b.mark_read(&[old_id])).unwrap());
        });
        let mut restarted = Store::new(path.clone());
        let snapshot = restarted.load().unwrap().snapshot();
        assert_eq!(snapshot.unread_count, 1);
        assert!(snapshot.entries[0].unread);
        assert!(!snapshot.entries[1].unread);
        assert_eq!(restarted.update(|b| b.observe(&codex("done",Some("old"),3))).unwrap(), Change::None);
        restarted.update(|b| b.observe(&codex("working", None, 4))).unwrap();
        let mut restarted_again = Store::new(path.clone());
        restarted_again.update(|b| b.observe(&codex("done", None, 5))).unwrap();
        assert_eq!(restarted_again.load().unwrap().rows.len(), 3);
        fs::remove_file(path).unwrap();
        fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn broken_file_is_preserved_and_failed_save_does_not_eat_a_retry() {
        let (dir, mut store) = temporary_store();
        fs::create_dir_all(&dir).unwrap();
        fs::write(&store.path, b"broken").unwrap();
        assert!(store.update(|b| b.observe(&codex("done",Some("x"),1))).is_err());
        assert_eq!(fs::read(&store.path).unwrap(), b"broken");
        fs::remove_file(&store.path).unwrap();
        store.load().unwrap();
        fs::create_dir(&store.path).unwrap(); // force atomic rename to fail
        assert!(store.update(|b| b.observe(&codex("done",Some("x"),1))).is_err());
        assert!(store.load().unwrap().rows.is_empty());
        fs::remove_dir(&store.path).unwrap();
        assert_eq!(store.update(|b| b.observe(&codex("done",Some("x"),1))).unwrap(), Change::Visible);
        fs::remove_file(&store.path).unwrap();
        fs::remove_dir(dir).unwrap();
    }
}
