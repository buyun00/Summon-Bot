use tauri::menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::tray::TrayIconBuilder;
#[cfg(not(target_os = "macos"))]
use tauri::tray::{MouseButton, MouseButtonState, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};

use crate::quit::spawn_confirmed_quit;
use crate::state::{AppState, ReleaseMeta};
use crate::updates::{
    launch_downloaded_installer_and_quit, open_manual_update_download, perform_check_update,
};
use crate::windows::show_main_window;

pub(super) fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let show_item = MenuItemBuilder::with_id("tray-show", "显示主窗口").build(app)?;
    let check_item = MenuItemBuilder::with_id("check-update", "检查更新").build(app)?;
    let quit_item = MenuItemBuilder::with_id("tray-quit", "退出 Summon Bot").build(app)?;

    let tray_menu = MenuBuilder::new(app)
        .item(&show_item)
        .item(&check_item)
        .separator()
        .item(&quit_item)
        .build()?;

    let mut builder = TrayIconBuilder::with_id("summon-tray")
        .tooltip("Summon Bot")
        .menu(&tray_menu);

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }

    #[cfg(target_os = "macos")]
    {
        builder = builder.show_menu_on_left_click(true);
    }

    #[cfg(not(target_os = "macos"))]
    {
        builder = builder
            .show_menu_on_left_click(false)
            .on_tray_icon_event(|tray, event| {
                if let TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } = event
                {
                    show_main_window(tray.app_handle());
                }
            });
    }

    let _tray = builder.build(app)?;
    Ok(())
}

pub(super) fn setup_menu(app: &AppHandle, release: &ReleaseMeta) -> tauri::Result<()> {
    let check_item = MenuItemBuilder::with_id("check-update", "检查更新").build(app)?;
    let install_label = if release.update_mode == "manual" {
        "下载更新"
    } else {
        "重启并更新"
    };
    let install_item = MenuItemBuilder::with_id("install-update", install_label).build(app)?;
    let quit_item = MenuItemBuilder::with_id("tray-quit", "退出 Summon Bot")
        .accelerator("CmdOrCtrl+Q")
        .build(app)?;

    let app_submenu = SubmenuBuilder::new(app, "Summon Bot")
        .item(&check_item)
        .item(&install_item)
        .separator()
        .item(&quit_item)
        .build()?;

    let edit_submenu = SubmenuBuilder::new(app, "编辑")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;

    let window_submenu = SubmenuBuilder::new(app, "窗口")
        .minimize()
        .maximize()
        .separator()
        .close_window()
        .build()?;

    let menu = MenuBuilder::new(app)
        .item(&app_submenu)
        .item(&edit_submenu)
        .item(&window_submenu)
        .build()?;

    #[cfg(target_os = "macos")]
    {
        app.set_menu(menu)?;
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = menu;
    }
    app.on_menu_event(|app, event| handle_menu_event(app, event.id().as_ref()));
    Ok(())
}

fn handle_menu_event(app: &AppHandle, id: &str) {
    match id {
        "tray-show" => {
            show_main_window(app);
        }
        "tray-quit" => {
            spawn_confirmed_quit(app.clone());
        }
        "check-update" => {
            if let Some(main) = app.get_webview_window("main") {
                show_main_window(app);
                let _ = main.emit("summon:open-updates", ());
            } else {
                let app_clone = app.clone();
                tauri::async_runtime::spawn(async move {
                    let _ = perform_check_update(&app_clone, true).await;
                });
            }
        }
        "install-update" => {
            let st = app.state::<AppState>();
            let status = st.update_state.lock().unwrap().status.clone();
            if status == "manual" {
                let _ = open_manual_update_download(app, &st);
            } else if status == "downloaded" {
                if let Some(main) = app.get_webview_window("main") {
                    show_main_window(app);
                    let _ = main.emit("summon:request-install", ());
                } else {
                    let app_clone = app.clone();
                    tauri::async_runtime::spawn(async move {
                        let st = app_clone.state::<AppState>();
                        let _ = launch_downloaded_installer_and_quit(&app_clone, &st).await;
                    });
                }
            }
        }
        _ => {}
    }
}
