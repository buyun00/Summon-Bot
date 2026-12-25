use std::sync::atomic::Ordering;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use tauri::webview::{NewWindowFeatures, NewWindowResponse};
use tauri::window::Color;
use tauri::{
    AppHandle, DragDropEvent, Emitter, LogicalPosition, LogicalSize, Manager, Monitor,
    PhysicalPosition, PhysicalSize, Position, Size, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_opener::OpenerExt;
use url::Url;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

use crate::boot::spawn_boot_local_instance;
use crate::files::handle_native_drop;
use crate::session::is_web_origin;
use crate::state::{AppState, RectPx};

#[cfg(target_os = "windows")]
mod smooth_drag;

const BRIDGE_JS: &str = include_str!("../../bridge.js");

pub(super) fn monitor_work_area(monitor: &Monitor) -> RectPx {
    let area = monitor.work_area();
    RectPx {
        x: area.position.x,
        y: area.position.y,
        width: area.size.width,
        height: area.size.height,
        scale: monitor.scale_factor(),
    }
}

fn monitor_full_bounds(monitor: &Monitor) -> RectPx {
    let pos = monitor.position();
    let size = monitor.size();
    RectPx {
        x: pos.x,
        y: pos.y,
        width: size.width,
        height: size.height,
        scale: monitor.scale_factor(),
    }
}

pub(super) fn target_monitor_for_main(app: &AppHandle) -> Option<Monitor> {
    if let Some(main) = app.get_webview_window("main") {
        if let Ok(Some(m)) = main.current_monitor() {
            return Some(m);
        }
    }
    app.primary_monitor().ok().flatten()
}

pub(super) fn compute_stage_bounds_logical(stage: &str, work_area: RectPx) -> (f64, f64, f64, f64) {
    let scale = work_area.scale.max(1.0);
    let area_x = work_area.x as f64 / scale;
    let area_y = work_area.y as f64 / scale;
    let area_w = work_area.width as f64 / scale;
    let area_h = work_area.height as f64 / scale;

    let (width, height) = match stage {
        "main" => (
            1280.0_f64.min(840.0_f64.max(area_w - 64.0)),
            900.0_f64.min(620.0_f64.max(area_h - 64.0)),
        ),
        "bot" => (
            780.0_f64.min(480.0_f64.max(area_w - 40.0)),
            740.0_f64.min(560.0_f64.max(area_h - 40.0)),
        ),
        _ => (
            620.0_f64.min(480.0_f64.max(area_w - 40.0)),
            700.0_f64.min(560.0_f64.max(area_h - 40.0)),
        ),
    };
    let x = (area_x + (area_w - width) / 2.0).round();
    let y = (area_y + (area_h - height) / 2.0).round();
    (x, y, width.round(), height.round())
}

fn default_dark_mode() -> bool {
    #[cfg(target_os = "windows")]
    {
        let output = std::process::Command::new("reg")
            .args([
                "query",
                r"HKCU\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize",
                "/v",
                "AppsUseLightTheme",
            ])
            .creation_flags(0x08000000)
            .output();
        if let Ok(out) = output {
            let text = String::from_utf8_lossy(&out.stdout);
            if text.contains("0x0") {
                return true;
            }
        }
    }
    false
}

pub(super) fn theme_bg_color(dark: bool) -> Color {
    if dark {
        Color(0x0b, 0x0c, 0x10, 0xff)
    } else {
        Color(0xf8, 0xf6, 0xf1, 0xff)
    }
}

pub(super) fn create_or_show_intro_window(
    app: &AppHandle,
    from_installer_param: bool,
) -> Result<WebviewWindow, String> {
    let state = app.state::<AppState>();
    let monitor = target_monitor_for_main(app);
    let bounds = monitor.as_ref().map(monitor_full_bounds).unwrap_or(RectPx {
        x: 0,
        y: 0,
        width: 1280,
        height: 800,
        scale: 1.0,
    });
    *state.intro_bounds.lock().unwrap() = Some(bounds);

    // Match Electron Windows DWM transparent frameless fullscreen workaround (+1px height)
    let win_height = if cfg!(target_os = "windows") {
        bounds.height + 1
    } else {
        bounds.height
    };

    if let Some(existing) = app.get_webview_window("intro") {
        let _ = existing.set_position(Position::Physical(PhysicalPosition::new(
            bounds.x, bounds.y,
        )));
        let _ = existing.set_size(Size::Physical(PhysicalSize::new(bounds.width, win_height)));
        let _ = existing.show();
        let _ = existing.set_focus();
        return Ok(existing);
    }

    let defer_reveal = state.from_installer && !state.installer_handed_off.load(Ordering::SeqCst);
    let url = WebviewUrl::App(
        format!(
            "index.html?from_installer={}",
            if from_installer_param { "1" } else { "0" }
        )
        .into(),
    );

    let builder = WebviewWindowBuilder::new(app, "intro", url)
        .title("Summon Bot")
        .decorations(false)
        .transparent(true)
        .resizable(false)
        .shadow(false)
        .always_on_top(true)
        .visible(false)
        .initialization_script(format!(
            "window.__SUMMON_TAURI_WINDOW__ = 'intro';\n{BRIDGE_JS}"
        ));

    let win = builder.build().map_err(|e| e.to_string())?;
    let _ = win.set_position(Position::Physical(PhysicalPosition::new(
        bounds.x, bounds.y,
    )));
    let _ = win.set_size(Size::Physical(PhysicalSize::new(bounds.width, win_height)));
    if !defer_reveal {
        let _ = win.show();
        let _ = win.set_focus();
    }
    Ok(win)
}

fn allow_navigation(app: &AppHandle, raw: &str) -> bool {
    if raw == "about:blank" {
        return true;
    }
    let st = app.state::<AppState>();
    if is_web_origin(&st, raw) {
        return true;
    }
    if raw.starts_with("http://") || raw.starts_with("https://") {
        let _ = app.opener().open_url(raw, None::<&str>);
    }
    false
}

fn open_popup(
    app: &AppHandle,
    target_url: Url,
    features: NewWindowFeatures,
) -> NewWindowResponse<tauri::Wry> {
    let raw = target_url.as_str();
    if raw.starts_with("http://") || raw.starts_with("https://") {
        let st = app.state::<AppState>();
        if is_web_origin(&st, raw) {
            let child_label = format!(
                "popup-{}",
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map(|d| d.as_millis())
                    .unwrap_or(0)
            );
            let mut child_builder = WebviewWindowBuilder::new(
                app,
                child_label,
                WebviewUrl::External(target_url.clone()),
            )
            .title("Summon Bot")
            .inner_size(1120.0, 800.0)
            .min_inner_size(420.0, 420.0)
            .window_features(features);
            child_builder = child_builder.background_color(theme_bg_color(default_dark_mode()));
            if let Ok(popup) = child_builder.build() {
                let _ = popup.show();
                return NewWindowResponse::Create { window: popup };
            }
        } else {
            let _ = app.opener().open_url(raw, None::<&str>);
        }
    }
    NewWindowResponse::Deny
}

fn set_main_occluded(app: &AppHandle, win: &WebviewWindow, occluded: bool) {
    let st = app.state::<AppState>();
    let prev = st.last_occluded.swap(occluded, Ordering::SeqCst);
    if prev != occluded {
        let _ = win.emit("summon:window-occluded", occluded);
    }
}

fn watch_main_window(app: &AppHandle, win: &WebviewWindow) {
    let app_for_events = app.clone();
    let win_for_events = win.clone();
    win.on_window_event(move |event| match event {
        WindowEvent::Focused(active) => {
            let _ = win_for_events.emit("summon:window-active", *active);
            // Only clear occlusion when window becomes focused & visible; NEVER mark occluded
            // on blur so visible unfocused windows keep 100% of bot avatars & animations alive.
            if *active
                && !win_for_events.is_minimized().unwrap_or(false)
                && win_for_events.is_visible().unwrap_or(true)
            {
                set_main_occluded(&app_for_events, &win_for_events, false);
            }
        }
        WindowEvent::CloseRequested { api, .. } => {
            let st = app_for_events.state::<AppState>();
            if !st.quitting.load(Ordering::SeqCst) {
                api.prevent_close();
                hide_main_to_tray(&win_for_events);
            }
        }
        WindowEvent::Resized(_) => {
            let minimized = win_for_events.is_minimized().unwrap_or(false);
            if minimized {
                set_main_occluded(&app_for_events, &win_for_events, true);
            } else if win_for_events.is_visible().unwrap_or(true) {
                set_main_occluded(&app_for_events, &win_for_events, false);
            }
            if let Ok(maximized) = win_for_events.is_maximized() {
                let st = app_for_events.state::<AppState>();
                let prev = st.last_maximized.swap(maximized, Ordering::SeqCst);
                if prev != maximized {
                    let _ = win_for_events.emit("summon:window-maximized", maximized);
                }
            }
        }
        WindowEvent::DragDrop(DragDropEvent::Drop { paths, position }) => {
            let st = app_for_events.state::<AppState>();
            handle_native_drop(&win_for_events, &st, paths, position);
        }
        _ => {}
    });
}

pub(super) fn create_main_window(
    app: &AppHandle,
    show_immediately: bool,
    initial_bounds: (f64, f64, f64, f64),
) -> Result<WebviewWindow, String> {
    if let Some(existing) = app.get_webview_window("main") {
        let (x, y, w, h) = initial_bounds;
        let _ = existing.set_position(Position::Logical(LogicalPosition::new(x, y)));
        let _ = existing.set_size(Size::Logical(LogicalSize::new(w, h)));
        if show_immediately {
            let _ = existing.unminimize();
            let _ = existing.show();
            let _ = existing.set_focus();
            set_main_occluded(app, &existing, false);
        }
        return Ok(existing);
    }

    let dark = default_dark_mode();
    let (x, y, w, h) = initial_bounds;

    let app_for_nav = app.clone();
    let app_for_new = app.clone();

    let mut builder = WebviewWindowBuilder::new(
        app,
        "main",
        WebviewUrl::External(Url::parse("about:blank").unwrap()),
    )
    .title("Summon Bot")
    .position(x, y)
    .inner_size(w, h)
    .min_inner_size(440.0, 560.0)
    .visible(false)
    .resizable(true)
    .shadow(true)
    .background_color(theme_bg_color(dark))
    .initialization_script(format!(
        "window.__SUMMON_TAURI_WINDOW__ = 'main';\n{BRIDGE_JS}"
    ))
    .on_navigation(move |target_url| allow_navigation(&app_for_nav, target_url.as_str()))
    .on_new_window(move |target_url, features| open_popup(&app_for_new, target_url, features));

    #[cfg(target_os = "windows")]
    {
        builder = builder.decorations(false);
    }

    #[cfg(target_os = "macos")]
    {
        builder = builder
            .decorations(true)
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true)
            // On the same Mac, Y = 16 and 34 put the centers 14pt and 32pt below
            // the window top. Y = 25 targets the toolbar center at 23pt.
            .traffic_light_position(LogicalPosition::new(16.0, 25.0));
    }

    let win = builder.build().map_err(|e| e.to_string())?;

    #[cfg(target_os = "windows")]
    smooth_drag::attach(&win);
    watch_main_window(app, &win);

    Ok(win)
}

pub(super) async fn animate_window_to_stage(
    app: &AppHandle,
    win: &WebviewWindow,
    stage: &str,
    duration_ms: u64,
) -> bool {
    let state = app.state::<AppState>();
    let seq = state.morph_seq.fetch_add(1, Ordering::SeqCst) + 1;
    if win.is_maximized().unwrap_or(false) {
        let _ = win.unmaximize();
    }
    let monitor = win
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| target_monitor_for_main(app));
    let work_area = monitor.as_ref().map(monitor_work_area).unwrap_or(RectPx {
        x: 0,
        y: 0,
        width: 1440,
        height: 900,
        scale: 1.0,
    });
    let (tx, ty, tw, th) = compute_stage_bounds_logical(stage, work_area);
    let scale = win.scale_factor().unwrap_or(work_area.scale).max(1.0);
    let cur_pos = win.outer_position().unwrap_or(PhysicalPosition::new(0, 0));
    let cur_size = win.inner_size().unwrap_or(PhysicalSize::new(1280, 900));
    let sx = cur_pos.x as f64 / scale;
    let sy = cur_pos.y as f64 / scale;
    let sw = cur_size.width as f64 / scale;
    let sh = cur_size.height as f64 / scale;

    if (sw - tw).abs() <= 2.0
        && (sh - th).abs() <= 2.0
        && (sx - tx).abs() <= 2.0
        && (sy - ty).abs() <= 2.0
    {
        let _ = win.set_position(Position::Logical(LogicalPosition::new(tx, ty)));
        let _ = win.set_size(Size::Logical(LogicalSize::new(tw, th)));
        return true;
    }

    let ms = duration_ms.clamp(120, 800) as f64;
    let start = Instant::now();
    loop {
        if state.morph_seq.load(Ordering::SeqCst) != seq {
            return false;
        }
        let elapsed = start.elapsed().as_secs_f64() * 1000.0;
        let raw = (elapsed / ms).min(1.0);
        let p = 1.0 - (1.0 - raw).powi(3);
        let nx = (sx + (tx - sx) * p).round();
        let ny = (sy + (ty - sy) * p).round();
        let nw = (sw + (tw - sw) * p).round();
        let nh = (sh + (th - sh) * p).round();
        let _ = win.set_position(Position::Logical(LogicalPosition::new(nx, ny)));
        let _ = win.set_size(Size::Logical(LogicalSize::new(nw, nh)));
        if raw >= 1.0 {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(12)).await;
    }
}

pub(super) fn show_main_window(app: &AppHandle) {
    let target = app
        .get_webview_window("intro")
        .or_else(|| app.get_webview_window("main"));
    if let Some(win) = target {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        if win.label() == "main" {
            set_main_occluded(app, &win, false);
            let _ = win.emit("summon:window-active", true);
        }
    } else {
        spawn_boot_local_instance(app.clone(), 0);
    }
}

pub(super) fn hide_main_to_tray(win: &WebviewWindow) {
    set_main_occluded(win.app_handle(), win, true);
    let _ = win.emit("summon:window-active", false);
    let _ = win.hide();
}

pub(super) fn start_window_dragging(win: &WebviewWindow) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        smooth_drag::start_dragging(win)
    }
    #[cfg(not(target_os = "windows"))]
    {
        win.start_dragging().map_err(|e| e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stage_geometry_centers_on_a_scaled_monitor_with_a_negative_origin() {
        let screen = RectPx {
            x: -3200,
            y: 80,
            width: 3200,
            height: 2000,
            scale: 2.0,
        };
        for (stage, bounds) in [
            ("main", (-1440.0, 90.0, 1280.0, 900.0)),
            ("bot", (-1190.0, 170.0, 780.0, 740.0)),
            ("model", (-1110.0, 190.0, 620.0, 700.0)),
            ("engine", (-1110.0, 190.0, 620.0, 700.0)),
        ] {
            assert_eq!(compute_stage_bounds_logical(stage, screen), bounds);
        }
    }

    #[test]
    fn stage_geometry_applies_minimums_and_rounds_half_pixels() {
        let screen = RectPx {
            x: 0,
            y: 0,
            width: 621,
            height: 501,
            scale: 0.5,
        };
        assert_eq!(
            compute_stage_bounds_logical("main", screen),
            (-110.0, -60.0, 840.0, 620.0)
        );
        assert_eq!(
            compute_stage_bounds_logical("bot", screen),
            (20.0, -30.0, 581.0, 560.0)
        );
        let screen = RectPx {
            width: 1000,
            height: 800,
            ..screen
        };
        assert_eq!(
            compute_stage_bounds_logical("main", screen),
            (32.0, 32.0, 936.0, 736.0)
        );
    }

    #[test]
    fn theme_color_includes_opaque_alpha() {
        for (dark, expected) in [(true, [11, 12, 16, 255]), (false, [248, 246, 241, 255])] {
            let Color(r, g, b, a) = theme_bg_color(dark);
            assert_eq!([r, g, b, a], expected);
        }
    }
}
