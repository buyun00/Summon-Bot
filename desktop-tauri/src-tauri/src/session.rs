use tauri::webview::Cookie;
use tauri::WebviewWindow;
use url::Url;

use crate::state::{AppState, LocalConnection};

pub(super) fn url_origin(raw: &str) -> Option<String> {
    let parsed = Url::parse(raw).ok()?;
    let scheme = parsed.scheme();
    if scheme != "http" && scheme != "https" {
        return None;
    }
    let host = parsed.host_str()?;
    match parsed.port() {
        Some(port) => Some(format!("{scheme}://{host}:{port}")),
        None => Some(format!("{scheme}://{host}")),
    }
}

pub(super) fn is_web_origin(state: &AppState, raw: &str) -> bool {
    let conn = state.connection.lock().unwrap();
    let Some(conn) = conn.as_ref() else {
        return false;
    };
    url_origin(raw).as_deref() == Some(conn.origin.as_str())
}

pub(super) fn verify_sender(
    window: &WebviewWindow,
    state: &AppState,
    allow_boot: bool,
    allow_main: bool,
) -> Result<(), String> {
    verify_window(window.label(), state, allow_boot, allow_main, || {
        window.url().ok()
    })
}

fn verify_window(
    label: &str,
    state: &AppState,
    allow_boot: bool,
    allow_main: bool,
    current_url: impl FnOnce() -> Option<Url>,
) -> Result<(), String> {
    if allow_boot && label == "intro" {
        return Ok(());
    }
    if allow_main && label == "main" {
        let current = current_url().ok_or_else(|| "Untrusted desktop request".to_string())?;
        if is_web_origin(state, current.as_str()) && current.path() == "/" {
            return Ok(());
        }
    }
    Err("Untrusted desktop request".to_string())
}

pub(super) fn inject_session_cookie(win: &WebviewWindow, conn: &LocalConnection) {
    let Ok(parsed) = Url::parse(&conn.origin) else {
        return;
    };
    let Some(host) = parsed.host_str() else {
        return;
    };
    let mut cookie = Cookie::new(conn.cookie_name.clone(), conn.cookie_value.clone());
    cookie.set_domain(host.to_string());
    cookie.set_path("/");
    cookie.set_http_only(true);
    cookie.set_secure(conn.secure);
    let _ = win.set_cookie(cookie);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn intro_and_popup_checks_do_not_read_the_main_window_url() {
        let state = AppState::new(Default::default(), false, false);
        let no_url = || unreachable!();
        assert!(verify_window("intro", &state, true, false, no_url).is_ok());
        assert!(verify_window("intro", &state, false, true, no_url).is_err());
        assert!(verify_window("main", &state, true, false, no_url).is_err());
        assert!(verify_window("popup-1", &state, true, true, no_url).is_err());
    }

    #[test]
    fn main_commands_require_the_connected_origin_and_workspace_root() {
        let state = AppState::new(Default::default(), false, false);
        let check = |raw: &str| verify_window("main", &state, false, true, || Url::parse(raw).ok());
        assert!(check("https://node.invalid/").is_err());
        *state.connection.lock().unwrap() = Some(LocalConnection {
            origin: "https://node.invalid".into(),
            data_root: String::new(),
            access_token: String::new(),
            cookie_name: String::new(),
            cookie_value: String::new(),
            secure: true,
            needs_intro: false,
            onboarding_stage: "main".into(),
        });
        assert!(check("https://node.invalid/?onboarding_window=model").is_ok());
        for url in [
            "unknown",
            "https://node.invalid/popup",
            "http://node.invalid/",
            "https://node.invalid:4433/",
        ] {
            assert_eq!(check(url).unwrap_err(), "Untrusted desktop request");
        }
    }

    #[test]
    fn http_origin_ignores_path_query_fragment_and_default_ports() {
        assert_eq!(
            url_origin("HTTPS://Node.Invalid:443/a?b=1#c").as_deref(),
            Some("https://node.invalid")
        );
        assert_eq!(
            url_origin("http://[::1]:8787/home").as_deref(),
            Some("http://[::1]:8787")
        );
        assert_eq!(
            url_origin("http://LOCALHOST:80/").as_deref(),
            Some("http://localhost")
        );
        for uri in [
            "/",
            "about:blank",
            "file:///a",
            "ftp://example.invalid/file",
        ] {
            assert!(url_origin(uri).is_none(), "{uri}");
        }
    }
}
