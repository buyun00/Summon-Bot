use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;
use tauri::{AppHandle, Emitter, PhysicalPosition, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use tokio::sync::oneshot;
use url::Url;

use crate::session::url_origin;
use crate::state::AppState;

pub(super) async fn pick_directory(app: &AppHandle, window: &WebviewWindow) -> String {
    let (tx, rx) = oneshot::channel();
    app.dialog()
        .file()
        .set_parent(window)
        .pick_folder(move |folder| {
            let path = folder
                .and_then(|f| f.into_path().ok())
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_default();
            let _ = tx.send(path);
        });
    rx.await.unwrap_or_default()
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct NativeDropFileMeta {
    drop_id: String,
    path: String,
    name: String,
    size: u64,
    mime: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct NativeDropPayload {
    files: Vec<NativeDropFileMeta>,
    x: f64,
    y: f64,
}

fn guess_mime(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("svg") => "image/svg+xml",
        Some("pdf") => "application/pdf",
        Some("json") => "application/json",
        Some("txt") | Some("md") | Some("log") => "text/plain",
        Some("html") | Some("htm") => "text/html",
        Some("css") => "text/css",
        Some("js") | Some("mjs") | Some("cjs") => "text/javascript",
        Some("zip") => "application/zip",
        _ => "application/octet-stream",
    }
}

pub(super) fn handle_native_drop(
    win: &WebviewWindow,
    st: &AppState,
    paths: &[PathBuf],
    position: &PhysicalPosition<f64>,
) {
    let mut dropped_meta = Vec::new();
    let mut map = st.dropped_files.lock().unwrap();
    if map.len() > 200 {
        map.clear();
    }
    for path in paths {
        let Ok(meta) = std::fs::metadata(path) else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("file")
            .to_string();
        let seq = st.drop_seq.fetch_add(1, Ordering::SeqCst);
        let drop_id = format!("drop-{seq}");
        map.insert(drop_id.clone(), path.clone());
        dropped_meta.push(NativeDropFileMeta {
            drop_id,
            path: path.to_string_lossy().to_string(),
            name,
            size: meta.len(),
            mime: guess_mime(path).to_string(),
        });
    }
    drop(map);
    if !dropped_meta.is_empty() {
        let scale = win.scale_factor().unwrap_or(1.0);
        let payload = NativeDropPayload {
            files: dropped_meta,
            x: position.x / scale,
            y: position.y / scale,
        };
        let _ = win.emit("summon:native-file-drop", payload);
    }
}

pub(super) async fn read_drop(state: &AppState, drop_id: String) -> Result<Vec<u8>, String> {
    let path = state
        .dropped_files
        .lock()
        .unwrap()
        .get(&drop_id)
        .cloned()
        .ok_or_else(|| "文件授权已失效，请重新拖入".to_string())?;
    let meta = tokio::fs::metadata(&path)
        .await
        .map_err(|e| format!("无法读取文件：{e}"))?;
    if meta.len() > 20 * 1024 * 1024 {
        return Err("文件超过 20 MB，请选择小一些的文件。".to_string());
    }
    tokio::fs::read(&path)
        .await
        .map_err(|e| format!("读取文件失败：{e}"))
}

fn is_allowed_attachment_path(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    let rest = if let Some(after) = lower.strip_prefix("/nodes/") {
        let Some((_, tail)) = after.split_once('/') else {
            return false;
        };
        format!("/{tail}")
    } else {
        lower
    };
    if let Some(after) = rest.strip_prefix("/api/attachments/") {
        let parts: Vec<&str> = after.split('/').collect();
        return (parts.len() == 1 && !parts[0].is_empty())
            || (parts.len() == 2
                && !parts[0].is_empty()
                && (parts[1] == "preview" || parts[1] == "view"));
    }
    if let Some(after) = rest.strip_prefix("/api/files/") {
        let parts: Vec<&str> = after.split('/').collect();
        return parts.len() == 2 && !parts[0].is_empty() && parts[1] == "download";
    }
    if let Some(after) = rest.strip_prefix("/api/workspaces/") {
        let parts: Vec<&str> = after.split('/').collect();
        return parts.len() == 2 && !parts[0].is_empty() && parts[1] == "file";
    }
    false
}

fn sanitize_filename(name: &str) -> String {
    let base = Path::new(name)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("file");
    let cleaned: String = base
        .chars()
        .map(|c| {
            if matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
                || (c as u32) < 0x20
            {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim_end_matches(['.', ' ']).trim();
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        "file".to_string()
    } else {
        trimmed.to_string()
    }
}

fn attachment_url(origin: &str, url: &str) -> Result<Url, String> {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return Err("无效的文件地址".to_string());
    }
    let base = Url::parse(origin).map_err(|_| "无效的文件地址".to_string())?;
    let target = base
        .join(trimmed)
        .map_err(|_| "无效的文件地址".to_string())?;
    if url_origin(target.as_str()).as_deref() != Some(origin) {
        return Err("仅支持打开当前工作台的文件".to_string());
    }
    if !is_allowed_attachment_path(target.path()) {
        return Err("不支持打开该路径".to_string());
    }
    Ok(target)
}

pub(super) async fn open_file(
    app: &AppHandle,
    state: &AppState,
    url: String,
    name: String,
) -> Result<serde_json::Value, String> {
    let conn = state
        .connection
        .lock()
        .unwrap()
        .clone()
        .ok_or_else(|| "无效的文件地址".to_string())?;
    let target = attachment_url(&conn.origin, &url)?;

    let client = reqwest::Client::new();
    let resp = client
        .get(target.as_str())
        .header(
            "Cookie",
            format!("{}={}", conn.cookie_name, conn.cookie_value),
        )
        .header("Cache-Control", "no-store")
        .send()
        .await
        .map_err(|e| format!("读取文件失败：{e}"))?;
    if !resp.status().is_success() {
        return Err(format!("读取文件失败（HTTP {}）", resp.status().as_u16()));
    }
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("读取文件失败：{e}"))?;

    let safe_name = sanitize_filename(&name);
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let dir = std::env::temp_dir()
        .join("summon-open")
        .join(format!("{:x}", stamp));
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| e.to_string())?;
    let file_path = dir.join(&safe_name);
    tokio::fs::write(&file_path, &bytes)
        .await
        .map_err(|e| e.to_string())?;

    let path_str = file_path.to_string_lossy().to_string();
    app.opener()
        .open_path(&path_str, None::<&str>)
        .map_err(|e| e.to_string())?;
    Ok(serde_json::json!({ "ok": true, "path": path_str }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn attachment_routes_accept_explicit_actions_directly_and_through_a_node() {
        for path in [
            "/api/attachments/one",
            "/api/attachments/one/preview",
            "/API/attachments/a%2Fb/VIEW",
            "/api/files/test/download",
            "/api/workspaces/test/file",
        ] {
            assert!(is_allowed_attachment_path(path), "{path}");
            assert!(
                is_allowed_attachment_path(&format!("/nodes/laptop{path}")),
                "{path}"
            );
        }
        for path in [
            "/nodes/id",
            "/api/attachments/",
            "/api/attachments//view",
            "/api/attachments/a/delete",
            "/api/attachments/a/view/more",
            "/api/files/a",
            "/api/files/a/download/",
            "/api/workspaces/a/list",
            "/nodes/one/nodes/two/api/attachments/a",
        ] {
            assert!(!is_allowed_attachment_path(path), "{path}");
        }
    }

    #[test]
    fn filename_keeps_unicode_basename_and_normalizes_control_characters() {
        for (name, expected) in [
            ("folder/ 图像?.png. ", "图像_.png"),
            ("x<y>|*\u{1}a", "x_y____a"),
            ("", "file"),
            (" .. ", "file"),
            ("...", "file"),
        ] {
            assert_eq!(sanitize_filename(name), expected, "{name}");
        }
    }

    #[test]
    fn native_drop_preserves_ids_mime_types_size_and_logical_coordinates() {
        for (name, mime) in [
            ("x.JPEG", "image/jpeg"),
            ("x.PDF", "application/pdf"),
            ("x.mjs", "text/javascript"),
            ("x.Md", "text/plain"),
            ("x.zip", "application/zip"),
            ("no_ext", "application/octet-stream"),
        ] {
            assert_eq!(guess_mime(Path::new(name)), mime);
        }
        let drop = NativeDropPayload {
            files: vec![NativeDropFileMeta {
                drop_id: "drop-7".into(),
                path: "mock/a.txt".into(),
                name: "a.txt".into(),
                size: 123,
                mime: "text/plain".into(),
            }],
            x: 34.25,
            y: 56.5,
        };
        assert_eq!(
            serde_json::to_value(drop).unwrap(),
            serde_json::json!({
                "files":[{"dropId":"drop-7", "path":"mock/a.txt", "name":"a.txt", "size":123, "mime":"text/plain"}],
                "x":34.25,"y":56.5
            })
        );
    }

    #[test]
    fn attachment_resolution_retains_query_but_rejects_other_origins_and_routes() {
        let origin = "http://localhost:8787";
        let url = attachment_url(origin, " /nodes/a/api/workspaces/x/file?path=test ").unwrap();
        assert_eq!(
            url.as_str(),
            "http://localhost:8787/nodes/a/api/workspaces/x/file?path=test"
        );
        for (path, reason) in [
            (" ", "无效的文件地址"),
            (
                "//localhost:8788/api/attachments/x",
                "仅支持打开当前工作台的文件",
            ),
            ("/api/attachments/a/../../rooms", "不支持打开该路径"),
        ] {
            assert_eq!(attachment_url(origin, path).unwrap_err(), reason);
        }
    }
}
