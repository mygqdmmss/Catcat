use super::geometry::Rect;
use windows_sys::Win32::Foundation::{HWND, RECT};
use windows_sys::Win32::Graphics::Gdi::{
    GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetWindowRect, GetWindowThreadProcessId, IsWindowVisible, SetWindowPos,
    SWP_ASYNCWINDOWPOS, SWP_NOACTIVATE, SWP_NOOWNERZORDER, SWP_NOSIZE,
    SWP_NOZORDER,
};

pub(super) fn move_without_activation(window: HWND, x: i32, y: i32) -> bool {
    let flags =
        SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOOWNERZORDER | SWP_NOSIZE | SWP_ASYNCWINDOWPOS;
    unsafe { SetWindowPos(window, std::ptr::null_mut(), x, y, 0, 0, flags) != 0 }
}

pub(super) fn belongs_to_us(window: HWND) -> bool {
    let mut pid = 0;
    !window.is_null()
        && unsafe { GetWindowThreadProcessId(window, &mut pid) } != 0
        && pid == std::process::id()
}

fn bounds(rect: RECT) -> Option<Rect> {
    (rect.right > rect.left && rect.bottom > rect.top).then_some(Rect {
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
    })
}

pub(super) fn window_rect(window: HWND) -> Option<Rect> {
    let mut rect = RECT { left: 0, top: 0, right: 0, bottom: 0 };
    if unsafe { IsWindowVisible(window) } == 0 || unsafe { GetWindowRect(window, &mut rect) } == 0 {
        return None;
    }
    bounds(rect)
}

pub(super) fn work_area(window: HWND) -> Option<Rect> {
    let monitor = unsafe { MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST) };
    let mut info: MONITORINFO = unsafe { std::mem::zeroed() };
    info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
    if monitor.is_null() || unsafe { GetMonitorInfoW(monitor, &mut info) } == 0 {
        return None;
    }
    bounds(info.rcWork)
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DestroyWindow, GetForegroundWindow, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
        WS_POPUP,
    };

    #[test]
    fn native_move_keeps_size_visibility_and_activation() {
        // A hidden, non-activating top-level HWND exercises the production positioning API.
        // It never accepts input or appears on the desktop or taskbar.
        let class: Vec<u16> = "STATIC\0".encode_utf16().collect();
        unsafe {
            let window = CreateWindowExW(
                WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW, class.as_ptr(), std::ptr::null(),
                WS_POPUP, 100, 100, 40, 30, std::ptr::null_mut(), std::ptr::null_mut(),
                std::ptr::null_mut(), std::ptr::null(),
            );
            assert!(!window.is_null());
            let work = work_area(window).unwrap();
            let target = (work.left + 30, work.top + 35);
            let moved = move_without_activation(window, target.0, target.1);
            let mut rect: RECT = std::mem::zeroed();
            let read = GetWindowRect(window, &mut rect);
            let visible = IsWindowVisible(window);
            let focused = GetForegroundWindow() == window;
            DestroyWindow(window);
            assert!(moved && read != 0);
            assert_eq!((rect.left, rect.top), target);
            assert_eq!((rect.right - rect.left, rect.bottom - rect.top), (40, 30));
            assert_eq!(visible, 0);
            assert!(!focused);
        }
    }
}
