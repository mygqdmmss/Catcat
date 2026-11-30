//! Move the pet out of an external selection or drag without taking activation or mouse capture.
mod geometry;
mod native;

use geometry::{destination, Gesture, Point, Rect};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Manager};
use native::{belongs_to_us, move_without_activation, window_rect, work_area};
use windows_sys::Win32::Foundation::{HWND, POINT};
use windows_sys::Win32::UI::WindowsAndMessaging::{GetAncestor, WindowFromPoint, GA_ROOT};

// The native pet-drag fallback polls more slowly than the input hook. A fast external drag
// can cross the pet before its next poll, so retain the actual press owner until release.
static EXTERNAL_PRESS: AtomicBool = AtomicBool::new(false);

pub(super) fn external_press() -> bool {
    EXTERNAL_PRESS.load(Ordering::Acquire)
}

#[derive(Default)]
pub(super) struct MouseYield {
    gesture: Gesture,
    window: HWND,
    // Freeze the initial geometry so moving/resizing the pet cannot turn into an external drag.
    pet: Option<Rect>,
    scale: f64,
}

impl MouseYield {
    pub fn release(&mut self) {
        EXTERNAL_PRESS.store(false, Ordering::Release);
        self.gesture.origin = None;
        self.pet = None;
    }

    pub fn press(&mut self, app: &AppHandle, at: Option<Point>) {
        self.release();
        if excluded(app) {
            return;
        }
        let Some(origin) = at else { return };
        let Some(window) = self.pet_window(app) else {
            return;
        };
        let Some(pet) = window_rect(window) else {
            return;
        };
        self.gesture.press(origin, pet);
        if self.gesture.origin.is_none() {
            return;
        }
        // WindowFromPoint also identifies a newly clicked background window before activation.
        let point = POINT { x: origin.0, y: origin.1 };
        let hit = unsafe { GetAncestor(WindowFromPoint(point), GA_ROOT) };
        if hit.is_null() || belongs_to_us(hit) || crate::win_is_true_fullscreen_app(hit, window) {
            self.release();
            return;
        }
        EXTERNAL_PRESS.store(true, Ordering::Release);
        self.scale = crate::win_window_scale_factor_fast(window)
            .or_else(|| app.get_webview_window("main")?.scale_factor().ok())
            .unwrap_or(1.0);
        self.pet = Some(pet);
    }

    pub fn motion(&mut self, app: &AppHandle, cursor: Point) {
        let Some(pet) = self.pet else { return };
        let px = |logical: f64| (logical * self.scale).round() as i32;
        let Some(origin) = self.gesture.approach(cursor, pet, px(8.0), px(26.0)) else {
            return;
        };
        self.pet = None;
        let window = self.window;
        if !(crate::input_hook::win_async_primary_button_down()
            || crate::input_hook::win_hook_left_button_down())
            || excluded(app)
            || !belongs_to_us(window)
            || window_rect(window) != Some(pet)
            || crate::win_is_true_fullscreen_app(crate::win_foreground_hwnd(), window)
        {
            return;
        }
        let Some(work) = work_area(window) else { return };
        let Some((x, y)) = destination(origin, cursor, pet, work, px(54.0)) else {
            return;
        };
        if crate::win_needs_win7_ulw() {
            crate::win7_layered::set_position(x, y);
        } else {
            move_without_activation(window, x, y);
        }
    }

    fn pet_window(&mut self, app: &AppHandle) -> Option<HWND> {
        if crate::win_needs_win7_ulw() {
            self.window = crate::win7_layered::hwnd()?;
        } else if !belongs_to_us(self.window) {
            self.window = app.get_webview_window("main")?.hwnd().ok()?.0 as HWND;
        }
        (!self.window.is_null()).then_some(self.window)
    }
}

fn excluded(app: &AppHandle) -> bool {
    let Some(state) = app.try_state::<crate::AppState>() else {
        return true;
    };
    crate::game_detect::is_heavy_gpu_app_active()
        || crate::input_hook::is_live_pen_active()
        || state.paused_guard.load(Ordering::Acquire)
        || state.dragging.load(Ordering::Acquire)
        || state.menu_open.load(Ordering::Acquire)
        || state.update_banner_open.load(Ordering::Acquire)
        || state.treat_active.load(Ordering::Acquire)
        || state.tail_picker_bounds.lock().map_or(true, |v| v.is_some())
        || state.peek_edge.lock().map_or(true, |edge| *edge != "none")
}
