mod boot;
mod files;
mod menus;
mod quit;
mod runtime;
mod session;
mod state;
mod updates;
mod windows;

use std::sync::atomic::Ordering;

use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};

use boot::{reveal_intro_and_handoff, spawn_boot_local_instance};
use menus::{setup_menu, setup_tray};
use runtime::load_release_meta;
use session::{inject_session_cookie, verify_sender};
use state::{AppState, UpdateState};
use updates::{
    launch_downloaded_installer_and_quit, open_manual_update_download, perform_check_update,
};
use windows::{
    animate_window_to_stage, hide_main_to_tray, show_main_window, start_window_dragging,
    theme_bg_color,
};

#[tauri::command]
fn desktop_info(
    window: WebviewWindow,
    state: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    verify_sender(&window, &state, false, true)?;
    Ok(state.desktop_info())
}

#[tauri::command]
fn desktop_ensure_session(
    window: WebviewWindow,
    state: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    verify_sender(&window, &state, false, true)?;
    let conn = state.connection.lock().unwrap().clone();
    let Some(conn) = conn else {
        return Ok(serde_json::json!({ "ok": false }));
    };
    inject_session_cookie(&window, &conn);
    Ok(serde_json::json!({ "ok": true, "token": conn.access_token }))
}

#[tauri::command]
fn set_theme(
    window: WebviewWindow,
    state: State<'_, AppState>,
    dark: bool,
) -> Result<bool, String> {
    verify_sender(&window, &state, false, true)?;
    let _ = window.set_background_color(Some(theme_bg_color(dark)));
    Ok(true)
}

#[tauri::command]
async fn pick_directory(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppState>,
) -> Result<String, String> {
    verify_sender(&window, &state, false, true)?;
    Ok(files::pick_directory(&app, &window).await)
}

#[tauri::command]
async fn open_attachment(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppState>,
    url: String,
    name: String,
) -> Result<serde_json::Value, String> {
    verify_sender(&window, &state, false, true)?;
    files::open_file(&app, &state, url, name).await
}

#[tauri::command]
async fn morph_window(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppState>,
    stage: String,
    duration: u64,
) -> Result<bool, String> {
    verify_sender(&window, &state, false, true)?;
    let target = match stage.as_str() {
        "model" | "engine" | "bot" | "main" => stage.as_str(),
        _ => "main",
    };
    Ok(animate_window_to_stage(&app, &window, target, duration).await)
}

#[tauri::command]
async fn preview_desktop_intro(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppState>,
) -> Result<bool, String> {
    verify_sender(&window, &state, false, true)?;
    animate_window_to_stage(&app, &window, "model", 380).await;
    let _ = window.emit("summon:preview-onboarding", ());
    Ok(true)
}

#[tauri::command]
fn boot_ready(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppState>,
) -> Result<bool, String> {
    verify_sender(&window, &state, true, false)?;
    reveal_intro_and_handoff(&app);
    Ok(true)
}

#[tauri::command]
fn boot_intro_done(window: WebviewWindow, state: State<'_, AppState>) -> Result<bool, String> {
    verify_sender(&window, &state, true, false)?;
    if let Some(tx) = state.intro_done_tx.lock().unwrap().take() {
        let _ = tx.send(());
    }
    Ok(true)
}

#[tauri::command]
fn boot_info(
    window: WebviewWindow,
    state: State<'_, AppState>,
) -> Result<serde_json::Value, String> {
    verify_sender(&window, &state, true, false)?;
    Ok(state.boot_info())
}

#[tauri::command]
async fn check_update(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppState>,
) -> Result<UpdateState, String> {
    verify_sender(&window, &state, true, true)?;
    Ok(perform_check_update(&app, true).await)
}

#[tauri::command]
async fn install_update(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppState>,
) -> Result<bool, String> {
    verify_sender(&window, &state, true, true)?;
    let status = state.update_state.lock().unwrap().status.clone();
    if status == "manual" {
        return Ok(open_manual_update_download(&app, &state));
    }
    if status != "downloaded" {
        return Ok(false);
    }
    Ok(launch_downloaded_installer_and_quit(&app, &state).await)
}

#[tauri::command]
fn window_start_dragging(window: WebviewWindow, state: State<'_, AppState>) -> Result<(), String> {
    verify_sender(&window, &state, false, true)?;
    start_window_dragging(&window)
}

#[tauri::command]
fn window_minimize(window: WebviewWindow, state: State<'_, AppState>) -> Result<(), String> {
    verify_sender(&window, &state, false, true)?;
    window.minimize().map_err(|e| e.to_string())
}

#[tauri::command]
fn window_toggle_maximize(
    window: WebviewWindow,
    state: State<'_, AppState>,
) -> Result<bool, String> {
    verify_sender(&window, &state, false, true)?;
    let maximized = window.is_maximized().unwrap_or(false);
    if maximized {
        let _ = window.unmaximize();
    } else {
        let _ = window.maximize();
    }
    let next = window.is_maximized().unwrap_or(!maximized);
    state.last_maximized.store(next, Ordering::SeqCst);
    let _ = window.emit("summon:window-maximized", next);
    Ok(next)
}

#[tauri::command]
fn window_close(window: WebviewWindow, state: State<'_, AppState>) -> Result<(), String> {
    verify_sender(&window, &state, false, true)?;
    if window.label() == "main" && !state.quitting.load(Ordering::SeqCst) {
        hide_main_to_tray(&window);
        return Ok(());
    }
    window.close().map_err(|e| e.to_string())
}

#[tauri::command]
fn window_is_maximized(window: WebviewWindow, state: State<'_, AppState>) -> Result<bool, String> {
    verify_sender(&window, &state, false, true)?;
    Ok(window.is_maximized().unwrap_or(false))
}

#[tauri::command]
async fn read_dropped_file(
    window: WebviewWindow,
    state: State<'_, AppState>,
    drop_id: String,
) -> Result<Vec<u8>, String> {
    verify_sender(&window, &state, false, true)?;
    files::read_drop(&state, drop_id).await
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let from_installer = std::env::args().any(|arg| arg == "--from-installer");

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main_window(app);
        }))
        .invoke_handler(tauri::generate_handler![
            desktop_info,
            desktop_ensure_session,
            set_theme,
            pick_directory,
            open_attachment,
            morph_window,
            preview_desktop_intro,
            boot_ready,
            boot_intro_done,
            boot_info,
            check_update,
            install_update,
            window_start_dragging,
            window_minimize,
            window_toggle_maximize,
            window_close,
            window_is_maximized,
            read_dropped_file
        ])
        .setup(move |app| {
            let handle = app.handle();
            let (release, is_packaged) = load_release_meta(handle);
            let state = AppState::new(release, is_packaged, from_installer);
            let _ = setup_menu(handle, &state.release);
            let _ = setup_tray(handle);
            app.manage(state);

            spawn_boot_local_instance(handle.clone(), 0);
            updates::schedule_checks(handle);

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Summon Bot Tauri application")
        .run(|app, event| match event {
            tauri::RunEvent::ExitRequested { api, code, .. } => {
                if code.is_none() {
                    let st = app.state::<AppState>();
                    if !st.quitting.load(Ordering::SeqCst) {
                        api.prevent_exit();
                        return;
                    }
                }
            }
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen {
                has_visible_windows,
                ..
            } => {
                if !has_visible_windows {
                    show_main_window(app);
                }
            }
            _ => {}
        });
}
