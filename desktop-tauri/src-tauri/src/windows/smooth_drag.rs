use std::sync::atomic::{AtomicBool, Ordering};
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, WPARAM};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, ReleaseCapture, VK_LBUTTON, VK_RBUTTON,
};
use windows_sys::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetCursorPos, GetSystemMetrics, PostMessageW, HTCAPTION, SM_SWAPBUTTON, WM_ENTERSIZEMOVE,
    WM_EXITSIZEMOVE, WM_MOVE, WM_MOVING, WM_NCDESTROY, WM_NCLBUTTONDOWN,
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

fn primary_mouse_button_down() -> bool {
    unsafe {
        let vk = if GetSystemMetrics(SM_SWAPBUTTON) != 0 {
            VK_RBUTTON
        } else {
            VK_LBUTTON
        };
        (GetAsyncKeyState(vk as i32) as u16 & 0x8000) != 0
    }
}

fn pack_point_lparam(x: i32, y: i32) -> LPARAM {
    let lo = (x as i16) as u16 as usize;
    let hi = ((y as i16) as u16 as usize) << 16;
    (hi | lo) as LPARAM
}

pub(super) fn start_dragging(win: &tauri::WebviewWindow) -> Result<(), String> {
    let win_clone = win.clone();
    win.run_on_main_thread(move || {
        // Bypass tao's Windows `window_state.dragging` latch, which permanently wedges if
        // WM_NCLBUTTONDOWN(HTCAPTION) arrives after mouse release and WM_EXITSIZEMOVE never fires.
        if !primary_mouse_button_down() {
            return;
        }
        let Ok(hwnd) = win_clone.hwnd() else {
            return;
        };
        let raw_hwnd = hwnd.0 as HWND;
        unsafe {
            let mut pos = POINT { x: 0, y: 0 };
            let _ = GetCursorPos(&mut pos);
            let _ = ReleaseCapture();
            let _ = PostMessageW(
                raw_hwnd,
                WM_NCLBUTTONDOWN,
                HTCAPTION as WPARAM,
                pack_point_lparam(pos.x, pos.y),
            );
        }
    })
    .map_err(|e| e.to_string())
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
