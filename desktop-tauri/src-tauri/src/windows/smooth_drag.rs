use std::sync::atomic::{AtomicBool, Ordering};
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    WM_ENTERSIZEMOVE, WM_EXITSIZEMOVE, WM_MOVE, WM_MOVING, WM_NCDESTROY,
};

const SUBCLASS_ID: usize = 0x5355_4D01;

struct DragThrottle {
    in_size_move: AtomicBool,
}

unsafe extern "system" fn subclass_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    _uid: usize,
    ref_data: usize,
) -> LRESULT {
    let state = &*(ref_data as *const DragThrottle);
    match msg {
        WM_ENTERSIZEMOVE => {
            state.in_size_move.store(true, Ordering::Relaxed);
            DefSubclassProc(hwnd, msg, wparam, lparam)
        }
        WM_MOVING if state.in_size_move.load(Ordering::Relaxed) => 1,
        WM_MOVE if state.in_size_move.load(Ordering::Relaxed) => 0,
        WM_EXITSIZEMOVE => {
            state.in_size_move.store(false, Ordering::Relaxed);
            let res = DefSubclassProc(hwnd, msg, wparam, lparam);
            // Notify WebView2 once after drag finishes so popups and IME stay aligned.
            let _ = DefSubclassProc(hwnd, WM_MOVE, 0, 0);
            res
        }
        WM_NCDESTROY => {
            let res = DefSubclassProc(hwnd, msg, wparam, lparam);
            let _ = RemoveWindowSubclass(hwnd, Some(subclass_proc), SUBCLASS_ID);
            drop(Box::from_raw(ref_data as *mut DragThrottle));
            res
        }
        _ => DefSubclassProc(hwnd, msg, wparam, lparam),
    }
}

pub(super) fn attach(win: &tauri::WebviewWindow) {
    let win_clone = win.clone();
    let _ = win.run_on_main_thread(move || {
        if let Ok(hwnd) = win_clone.hwnd() {
            let raw_hwnd = hwnd.0 as HWND;
            let data = Box::into_raw(Box::new(DragThrottle {
                in_size_move: AtomicBool::new(false),
            })) as usize;
            unsafe {
                if SetWindowSubclass(raw_hwnd, Some(subclass_proc), SUBCLASS_ID, data) == 0 {
                    drop(Box::from_raw(data as *mut DragThrottle));
                }
            }
        }
    });
}
