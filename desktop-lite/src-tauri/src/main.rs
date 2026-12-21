#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bridge;
mod credentials;
mod hub;
mod session;
mod updates;

use std::{path::PathBuf, sync::Arc};

use cookie::{Cookie, SameSite};
use rfd::{FileDialog, MessageDialog, MessageLevel};
use tauri::{
    webview::{DownloadEvent, NewWindowResponse},
    App, Assets, Manager, Url, WebviewUrl, WebviewWindowBuilder, Wry,
};

const TITLE: &str = "Summon Bot Lite";

// WKWebView can turn a download link into a request before the normal navigation
// callback. Cookies are host-scoped, so also block cross-port link actions at source.
const LINK_POLICY: &str = r#"
(() => {
  function checkLink(event) {
    const link = event.target.closest?.('a[href], area[href]');
    if (!link) return;
    try {
      const target = new URL(link.getAttribute('href'), location.href);
      if (target.origin === location.origin && !target.username && !target.password) return;
    } catch {}
    // The trusted click handler opens message links outside this WebView.
    event.preventDefault();
  }
  for (const type of ['click', 'auxclick', 'contextmenu', 'dragstart']) {
    window.addEventListener(type, checkLink, true);
  }
})();
"#;

fn main() {
    if updates::handoff_mode() {
        return;
    }
    let mut context = tauri::generate_context!();
    // The bridge alone serves the embedded files, with exact keys and no SPA fallback.
    let empty =
        tauri::utils::assets::EmbeddedAssets::new(Default::default(), &[], Default::default());
    let assets = context.set_assets(Box::new(empty));
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .setup(move |app| {
            if let Err(message) = start(app, assets) {
                MessageDialog::new()
                    .set_level(MessageLevel::Error)
                    .set_title(TITLE)
                    .set_description(message)
                    .show();
                app.handle().exit(1);
            }
            Ok(())
        })
        .run(context)
        .expect("Failed to run Summon Bot Lite");
}

fn start(app: &mut App, assets: Box<dyn Assets<Wry>>) -> Result<(), &'static str> {
    // Do not create even the blank webview until our process owns the listening socket.
    let listener = bridge::bind()
        .map_err(|_| "无法独占 127.0.0.1:43871。端口可能已被占用，Summon Bot Lite 已停止启动。")?;
    let bootstrap = bridge::random_key()?;
    let updater = updates::Updater::new(app.handle().clone());
    let bridge = bridge::Bridge::new(assets, bootstrap.clone(), updater.clone())?;
    // Convert the single non-blocking listener directly; std::net::TcpListener::try_clone()
    // duplicates the Winsock handle in blocking mode on Windows and stalls Tokio/Hyper.
    let listener = {
        let runtime = tauri::async_runtime::handle();
        let _guard = runtime.inner().enter();
        Arc::new(
            tokio::net::TcpListener::from_std(listener).map_err(|_| "无法建立 Lite 本机连接。")?,
        )
    };
    // Keep the port reserved for the entire lifetime of the trusted window.
    app.manage(listener.clone());
    tauri::async_runtime::spawn(bridge.serve(listener));

    let home = Url::parse(bridge::ORIGIN).unwrap();
    let initial = WebviewUrl::External(Url::parse("about:blank").unwrap());
    let navigation = updater.clone();
    let builder = WebviewWindowBuilder::new(app, "main", initial)
        .title(TITLE)
        .inner_size(1200.0, 800.0)
        .min_inner_size(760.0, 520.0)
        .decorations(true)
        .devtools(false)
        .general_autofill_enabled(false)
        .disable_drag_drop_handler()
        .initialization_script(LINK_POLICY)
        .on_navigation(move |url| {
            !navigation.installing() && (url.as_str() == "about:blank"
                || (bridge::local(url) && url.path() == "/" && url.query().is_none()))
        })
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_download(|_, event| match event {
            DownloadEvent::Requested { url, destination } => {
                bridge::local(&url) && hub::is_file(url.path()) && choose_destination(destination)
            }
            _ => true,
        });

    #[cfg(windows)]
    let builder = builder.data_directory(
        app.path()
            .app_local_data_dir()
            .map_err(|_| "无法定位 Lite 数据目录。")?
            .join("WebView2"),
    );
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        // On the same Mac, Y = 16 and 34 put the centers 14pt and 32pt below
        // the window top. Y = 25 targets the toolbar center at 23pt.
        .traffic_light_position(tauri::LogicalPosition::new(16.0, 25.0))
        // Match the full client's left inset without exposing its desktop bridge.
        .initialization_script("window.__SUMMON_LITE_MAC_INSET__ = 80;")
        .data_store_identifier(*b"SummonBotLite001")
        .allow_link_preview(false);

    let window = builder.build().map_err(|_| "无法创建 Lite 窗口。")?;
    let close_guard = updater.clone();
    window.on_window_event(move |event| {
        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
            if !close_guard.closing() {
                api.prevent_close();
            }
        }
    });
    // Only this WebView profile receives the per-process capability. No page script,
    // URL, command-line argument or user agent ever carries it.
    let cookie = Cookie::build((bridge::COOKIE_NAME, bootstrap.clone()))
        .domain("127.0.0.1")
        .path("/")
        .http_only(true)
        .same_site(SameSite::Strict)
        .build();
    window
        .set_cookie(cookie)
        .map_err(|_| "无法授权 Lite 窗口。")?;
    // WebView2's AddOrUpdateCookie dispatches asynchronously without a completion callback.
    // Querying the same CookieManager before navigate flushes the cookie pipe deterministically.
    #[cfg(windows)]
    if !window
        .cookies_for_url(home.clone())
        .map_err(|_| "无法确认 Lite 窗口授权。")?
        .iter()
        .any(|c| c.name() == bridge::COOKIE_NAME && c.value() == bootstrap)
    {
        return Err("无法授权 Lite 窗口。");
    }
    window.navigate(home).map_err(|_| "无法载入 Lite 界面。")?;
    updater.on_started();
    Ok(())
}

fn choose_destination(destination: &mut PathBuf) -> bool {
    let name = destination
        .file_name()
        .and_then(|v| v.to_str())
        .filter(|v| !v.contains(['/', '\\', ':']) && !v.chars().any(char::is_control))
        .unwrap_or("download");
    let Some(path) = FileDialog::new()
        .set_title("保存文件")
        .set_file_name(name)
        .save_file()
    else {
        return false;
    };
    *destination = path;
    true
}
