//! Captures mouse-wheel and horizontal-wheel input over a drag's source window
//! while Win32 OLE `DoDragDrop` owns mouse capture and swallows `WM_MOUSEWHEEL`.
use std::ptr::null_mut;
use std::sync::atomic::{AtomicI32, AtomicUsize, Ordering};
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, POINT, WPARAM},
    UI::WindowsAndMessaging::*,
};

static ACTIVE_SOURCE_HWND: AtomicUsize = AtomicUsize::new(0);
static WHEEL_DELTA_X: AtomicI32 = AtomicI32::new(0);
static WHEEL_DELTA_Y: AtomicI32 = AtomicI32::new(0);

unsafe fn is_over_source(source: HWND, pt: POINT) -> bool {
    let mut rect = std::mem::zeroed();
    if GetWindowRect(source, &mut rect) == 0
        || pt.x < rect.left
        || pt.x >= rect.right
        || pt.y < rect.top
        || pt.y >= rect.bottom
    {
        return false;
    }
    let hit = WindowFromPoint(pt);
    if hit.is_null() {
        return true;
    }
    let root = GetAncestor(hit, GA_ROOT);
    root == source || (!root.is_null() && GetWindow(root, GW_OWNER) == source)
}

fn record_wheel_delta(msg: u32, mouse_data: u32) -> bool {
    let delta = ((mouse_data >> 16) as i16) as i32;
    if delta == 0 {
        return false;
    }
    if msg == WM_MOUSEWHEEL {
        WHEEL_DELTA_Y.fetch_add(delta, Ordering::Relaxed);
        true
    } else if msg == WM_MOUSEHWHEEL {
        WHEEL_DELTA_X.fetch_add(delta, Ordering::Relaxed);
        true
    } else {
        false
    }
}

unsafe extern "system" fn mouse_wheel_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32 {
        let msg = wparam as u32;
        if msg == WM_MOUSEWHEEL || msg == WM_MOUSEHWHEEL {
            let source = ACTIVE_SOURCE_HWND.load(Ordering::Relaxed);
            if source != 0 && lparam != 0 {
                let info = &*(lparam as *const MSLLHOOKSTRUCT);
                if is_over_source(source as HWND, info.pt)
                    && record_wheel_delta(msg, info.mouseData)
                {
                    return 1;
                }
            }
        }
    }
    CallNextHookEx(null_mut(), code, wparam, lparam)
}

pub(crate) struct DragWheelCapture {
    hook: HHOOK,
    px_per_detent: f64,
}

impl DragWheelCapture {
    /// Installs a thread-pumped wheel hook scoped to `source` for the duration
    /// of the current drag. Must be created and dropped on the polling thread.
    pub fn new(source: HWND) -> Self {
        WHEEL_DELTA_X.store(0, Ordering::Relaxed);
        WHEEL_DELTA_Y.store(0, Ordering::Relaxed);
        ACTIVE_SOURCE_HWND.store(source as usize, Ordering::Relaxed);
        let hook = unsafe { SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_wheel_proc), null_mut(), 0) };
        Self {
            hook,
            px_per_detent: system_wheel_pixels_per_detent(),
        }
    }

    /// Pumps queued thread messages for up to `timeout_ms` so low-level wheel
    /// callbacks run without adding latency, then drains any accumulated CSS px
    /// wheel deltas (`deltaX` right+, `deltaY` down+).
    pub fn poll(&self, timeout_ms: u32) -> Option<(f64, f64)> {
        unsafe {
            let _ = MsgWaitForMultipleObjects(0, null_mut(), 0, timeout_ms, QS_ALLINPUT);
            let mut msg: MSG = std::mem::zeroed();
            while PeekMessageW(&mut msg, null_mut(), 0, 0, PM_REMOVE) != 0 {
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
        let raw_x = WHEEL_DELTA_X.swap(0, Ordering::Relaxed);
        let raw_y = WHEEL_DELTA_Y.swap(0, Ordering::Relaxed);
        if raw_x == 0 && raw_y == 0 {
            return None;
        }
        let detent = WHEEL_DELTA as f64;
        Some((
            (raw_x as f64 / detent) * self.px_per_detent,
            (-raw_y as f64 / detent) * self.px_per_detent,
        ))
    }
}

impl Drop for DragWheelCapture {
    fn drop(&mut self) {
        ACTIVE_SOURCE_HWND.store(0, Ordering::Relaxed);
        WHEEL_DELTA_X.store(0, Ordering::Relaxed);
        WHEEL_DELTA_Y.store(0, Ordering::Relaxed);
        if !self.hook.is_null() {
            unsafe {
                let _ = UnhookWindowsHookEx(self.hook);
            }
        }
    }
}

fn system_wheel_pixels_per_detent() -> f64 {
    let mut lines: u32 = 3;
    let ok = unsafe {
        SystemParametersInfoW(
            SPI_GETWHEELSCROLLLINES,
            0,
            (&mut lines as *mut u32).cast(),
            0,
        )
    };
    let effective = if ok == 0 {
        3
    } else if lines == u32::MAX {
        12
    } else {
        lines.clamp(1, 30)
    };
    (effective as f64) * (100.0 / 3.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wheel_capture_converts_detents_and_cleans_up_hook() {
        unsafe {
            let source = CreateWindowExW(
                WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TOPMOST,
                windows_sys::w!("STATIC"),
                windows_sys::w!("wheel test source"),
                WS_POPUP | WS_VISIBLE,
                100,
                100,
                200,
                200,
                null_mut(),
                null_mut(),
                null_mut(),
                null_mut(),
            );
            assert!(!source.is_null());
            let capture = DragWheelCapture::new(source);
            assert_eq!(ACTIVE_SOURCE_HWND.load(Ordering::Relaxed), source as usize);
            // Outside the source bounds, wheel events pass through untouched.
            assert!(!is_over_source(source, POINT { x: 20, y: 20 }));
            assert!(record_wheel_delta(
                WM_MOUSEWHEEL,
                ((-120i16 as u16) as u32) << 16
            ));
            assert!(record_wheel_delta(
                WM_MOUSEHWHEEL,
                ((60i16 as u16) as u32) << 16
            ));
            let (dx, dy) = capture.poll(0).expect("wheel delta captured");
            assert!(dx > 0.0);
            assert!(dy > 0.0);
            assert!(capture.poll(0).is_none());
            drop(capture);
            assert_eq!(ACTIVE_SOURCE_HWND.load(Ordering::Relaxed), 0);
            DestroyWindow(source);
        }
    }
}
