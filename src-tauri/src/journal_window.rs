use std::sync::Mutex;
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder};

// DOM hit bounds in logical client coordinates, measured from the full main window.
static LAUNCHER: Mutex<Option<[i32; 4]>> = Mutex::new(None);
static OPEN_LOCK: Mutex<()> = Mutex::new(());
const LABEL: &str = "journal";

#[tauri::command]
pub(crate) fn set_task_journal_rect(rect: Option<[f64; 4]>) {
    *LAUNCHER.lock().unwrap() = rect.and_then(|[l, t, r, b]| {
        ([l, t, r, b].iter().all(|p| p.is_finite()) && r > l && b > t)
            .then(|| [l.floor() as i32, t.floor() as i32, r.ceil() as i32, b.ceil() as i32])
    });
}

#[cfg(not(target_os = "linux"))]
pub(crate) fn over_launcher(x: f64, y: f64) -> bool {
    LAUNCHER.lock().unwrap().is_some_and(|[l, t, r, b]| {
        x >= l as f64 && x < r as f64 && y >= t as f64 && y < b as f64
    })
}

#[cfg(target_os = "linux")]
pub(crate) fn launcher_region() -> Option<(i32, i32, i32, i32)> {
    LAUNCHER.lock().unwrap().map(|[l, t, r, b]| (l, t, r - l, b - t))
}

fn can_open(app: &AppHandle) -> bool {
    !crate::input_hook::password_privacy_active() && crate::is_pet_visible(app)
        && !app.state::<crate::AppState>().paused_guard.load(std::sync::atomic::Ordering::Acquire)
}

#[tauri::command]
pub(crate) async fn open_task_journal(app: AppHandle) -> Result<(), String> {
    // Creating WebView2 windows must run outside the Windows UI message loop.
    let _guard = OPEN_LOCK.lock().map_err(|_| "Journal is unavailable")?;
    if !can_open(&app) { return Ok(()); }
    let (pet, fallback_area, scale) = crate::current_pet_rect_and_monitor(&app).ok_or("Pet position unavailable")?;
    let area = app.get_webview_window("main").and_then(|w| w.current_monitor().ok().flatten())
        .map(|m| { let a = m.work_area(); (a.position.x, a.position.y, a.size.width as i32, a.size.height as i32) })
        .unwrap_or(fallback_area);
    let pad = (6.0 * scale).round() as i32;
    let w = ((294.0 * scale).round() as i32).min((area.2 - 2 * pad).max(1));
    let h = ((310.0 * scale).round() as i32).min((area.3 - 2 * pad).max(1));
    let (x, y) = crate::compute_side_menu_pos(pet, area, (w, h), pad, pad);
    let win = match app.get_webview_window(LABEL) {
        Some(win) => win,
        None => WebviewWindowBuilder::new(&app, LABEL, WebviewUrl::App("journal.html".into()))
            .title("KuroCat · Task Journal").inner_size(294.0, 310.0)
            .decorations(false).resizable(false).always_on_top(true).skip_taskbar(true)
            .visible(false).focused(false).additional_browser_args(crate::WEBVIEW_BROWSER_ARGS)
            .build().map_err(|e| e.to_string())?,
    };
    if !can_open(&app) { let _ = win.close(); return Ok(()); }
    let position = PhysicalPosition::new(x, y);
    win.set_position(position).map_err(|e| e.to_string())?;
    win.set_size(PhysicalSize::new(w as u32, h as u32)).map_err(|e| e.to_string())?;
    win.set_position(position).map_err(|e| e.to_string())?;
    win.show().map_err(|e| e.to_string())?;
    win.set_focus().map_err(|e| e.to_string())
}

pub(crate) fn dismiss(app: &AppHandle) {
    if let Some(win) = app.get_webview_window(LABEL) { let _ = win.close(); }
}

#[tauri::command]
pub(crate) async fn close_task_journal(app: AppHandle) { dismiss(&app); }
