use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::Deserialize;
use tauri::{AppHandle, Manager};
use tokio::io::{AsyncBufReadExt, BufReader};

use crate::state::{LocalConnection, ReleaseMeta};

pub(super) fn profile_root() -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        if let Ok(appdata) = std::env::var("APPDATA") {
            return PathBuf::from(appdata).join("Relay");
        }
        if let Ok(home) = std::env::var("USERPROFILE") {
            return PathBuf::from(home)
                .join("AppData")
                .join("Roaming")
                .join("Relay");
        }
    }
    #[cfg(target_os = "macos")]
    {
        if let Ok(home) = std::env::var("HOME") {
            return PathBuf::from(home)
                .join("Library")
                .join("Application Support")
                .join("Relay");
        }
    }
    std::env::temp_dir().join("Relay")
}

fn read_env_value(file: &Path, target_key: &str) -> Option<String> {
    let raw = std::fs::read_to_string(file).ok()?;
    for raw_line in raw.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        if key.trim() == target_key {
            let trimmed = value.trim().trim_matches('"').trim_matches('\'').trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

fn resolve_local_data_root_sync(profile: &Path) -> PathBuf {
    if let Ok(custom) = std::env::var("SUMMON_DATA_ROOT") {
        let trimmed = custom.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    if let Some(from_env) = read_env_value(&profile.join(".env"), "SUMMON_DATA_ROOT") {
        return PathBuf::from(from_env);
    }
    profile.join("data")
}

pub(super) fn is_fresh_install_sync(profile: &Path) -> bool {
    let data_root = resolve_local_data_root_sync(profile);
    let model_path = data_root.join("config").join("model-connections.json");
    let Ok(raw) = std::fs::read_to_string(&model_path) else {
        return true;
    };
    let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return true;
    };
    val.get("activeId")
        .and_then(|v| v.as_str())
        .map(|s| s.is_empty())
        .unwrap_or(true)
}

fn clean_host_path(path: PathBuf) -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        if let Some(raw) = path.to_str() {
            if let Some(stripped) = raw.strip_prefix(r"\\?\") {
                return PathBuf::from(stripped);
            }
        }
    }
    path
}

fn resolve_runtime_paths(app: &AppHandle) -> (PathBuf, PathBuf, PathBuf, bool) {
    let node_name = if cfg!(target_os = "windows") {
        "node.exe"
    } else {
        "node"
    };

    if let Ok(res_dir) = app.path().resource_dir() {
        let res_dir = clean_host_path(res_dir);
        let candidates = [
            res_dir.join("summon-runtime"),
            res_dir.join("resources").join("summon-runtime"),
        ];
        for runtime in candidates {
            if runtime.join("scripts/installation/desktop.mjs").exists() {
                let node_bin = runtime.join("runtime").join(node_name);
                let helper = runtime.join("tauri-boot-helper.mjs");
                if node_bin.exists() && helper.exists() {
                    return (runtime, node_bin, helper, true);
                }
            }
        }
    }

    // Development fallback: repo root (parent of desktop-tauri)
    let dev_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .and_then(|p| p.parent())
        .map(|p| p.to_path_buf())
        .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));

    let helper = dev_root.join("desktop-tauri").join("boot-helper.mjs");

    (dev_root, PathBuf::from(node_name), helper, false)
}

pub(super) fn load_release_meta(app: &AppHandle) -> (ReleaseMeta, bool) {
    if let Ok(res_dir) = app.path().resource_dir() {
        for candidate in [
            res_dir.join("release.json"),
            res_dir.join("resources").join("release.json"),
            res_dir.join("summon-runtime").join("tauri-release.json"),
        ] {
            if let Ok(raw) = std::fs::read_to_string(&candidate) {
                if let Ok(meta) = serde_json::from_str::<ReleaseMeta>(&raw) {
                    return (meta, true);
                }
            }
        }
    }

    let dev_release = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .and_then(|p| p.parent())
        .map(|p| p.join("release.json"));
    let mut meta = ReleaseMeta::default();
    if let Some(path) = dev_release {
        if let Ok(raw) = std::fs::read_to_string(path) {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
                if let Some(v) = val.get("version").and_then(|x| x.as_str()) {
                    meta.version = v.to_string();
                }
                if let Some(b) = val.get("buildNumber").and_then(|x| x.as_u64()) {
                    meta.build_number = b;
                }
                if let Some(r) = val.get("githubRepository").and_then(|x| x.as_str()) {
                    meta.github_repository = r.to_string();
                }
            }
        }
    }
    (meta, false)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HelperEvent {
    event: String,
    stage: Option<String>,
    message: Option<String>,
    origin: Option<String>,
    data_root: Option<String>,
    access_token: Option<String>,
    cookie_name: Option<String>,
    cookie_value: Option<String>,
    secure: Option<bool>,
    needs_intro: Option<bool>,
    onboarding_stage: Option<String>,
}

async fn read_boot_events(
    reader: &mut tokio::io::Lines<impl tokio::io::AsyncBufRead + Unpin>,
    on_stage: &impl Fn(&str),
) -> Result<LocalConnection, Option<String>> {
    while let Ok(Some(line)) = reader.next_line().await {
        let trimmed = line.trim();
        if trimmed.is_empty() || !trimmed.starts_with('{') {
            continue;
        }
        let Ok(ev) = serde_json::from_str::<HelperEvent>(trimmed) else {
            continue;
        };
        match ev.event.as_str() {
            "progress" => {
                if let Some(stage) = ev.stage.as_deref() {
                    on_stage(stage);
                }
            }
            "ready" => {
                return Ok(LocalConnection {
                    origin: ev.origin.unwrap_or_else(|| "http://127.0.0.1:8787".into()),
                    data_root: ev.data_root.unwrap_or_default(),
                    access_token: ev.access_token.unwrap_or_default(),
                    cookie_name: ev
                        .cookie_name
                        .unwrap_or_else(|| "summon_local_session".into()),
                    cookie_value: ev.cookie_value.unwrap_or_default(),
                    secure: ev.secure.unwrap_or(false),
                    needs_intro: ev.needs_intro.unwrap_or(false),
                    onboarding_stage: ev.onboarding_stage.unwrap_or_else(|| "main".into()),
                });
            }
            "error" => return Err(ev.message),
            _ => {}
        }
    }
    Err(None)
}

fn boot_error(message: Option<String>, code: Option<i32>, stderr: &str) -> String {
    if let Some(message) = message {
        return message;
    }
    let detail = stderr.trim();
    if detail.is_empty() {
        format!("本机服务启动失败（exit {}）", code.unwrap_or(-1))
    } else {
        detail.chars().take(200).collect()
    }
}

pub(super) async fn run_boot_helper(
    app: &AppHandle,
    profile: &Path,
    on_stage: impl Fn(&str),
) -> Result<LocalConnection, String> {
    let (runtime_root, node_bin, helper_path, _) = resolve_runtime_paths(app);
    let mut cmd = tokio::process::Command::new(&node_bin);
    cmd.arg(&helper_path)
        .arg("--runtime")
        .arg(&runtime_root)
        .arg("--profile")
        .arg(profile)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .stdin(std::process::Stdio::null());

    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(0x08000000);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("无法启动本机运行环境：{e}"))?;

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "无法读取本机启动输出".to_string())?;
    let stderr = child.stderr.take();

    let stderr_task = tokio::spawn(async move {
        let mut buf = String::new();
        if let Some(err) = stderr {
            let mut reader = BufReader::new(err);
            let mut line = String::new();
            while reader.read_line(&mut line).await.unwrap_or(0) > 0 {
                if buf.len() < 800 {
                    buf.push_str(&line);
                }
                line.clear();
            }
        }
        buf
    });

    let mut reader = BufReader::new(stdout).lines();
    let last_error = match read_boot_events(&mut reader, &on_stage).await {
        Ok(conn) => {
            let _ = child.start_kill();
            return Ok(conn);
        }
        Err(message) => message,
    };

    let status = child.wait().await.ok();
    let err_out = stderr_task.await.unwrap_or_default();
    Err(boot_error(
        last_error,
        status.and_then(|s| s.code()),
        &err_out,
    ))
}

pub(super) async fn stop_bundled_runtime_before_update(app: &AppHandle) {
    let (runtime_root, node_bin, helper_path, is_bundled) = resolve_runtime_paths(app);
    if !is_bundled || !node_bin.exists() || !helper_path.exists() {
        return;
    }
    let profile = profile_root();
    let mut cmd = tokio::process::Command::new(&node_bin);
    cmd.arg(&helper_path)
        .arg("--stop-local")
        .arg("--runtime")
        .arg(&runtime_root)
        .arg("--profile")
        .arg(&profile)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .stdin(std::process::Stdio::null());
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(0x08000000);
    }
    if let Ok(mut child) = cmd.spawn() {
        let _ = tokio::time::timeout(Duration::from_secs(15), child.wait()).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn helper_uses_camel_case_ready_fields_and_supports_progress_and_error() {
        let ready: HelperEvent = serde_json::from_value(serde_json::json!({
            "event": "ready", "origin": "https://node.invalid:1234", "dataRoot": "example",
            "accessToken": "value", "cookieName": "session", "cookieValue": "mock",
            "secure": true, "needsIntro": true, "onboardingStage": "engine"
        }))
        .unwrap();
        assert_eq!(ready.event, "ready");
        assert_eq!(ready.origin.as_deref(), Some("https://node.invalid:1234"));
        assert_eq!(ready.data_root.as_deref(), Some("example"));
        assert_eq!(ready.access_token.as_deref(), Some("value"));
        assert_eq!(ready.cookie_name.as_deref(), Some("session"));
        assert_eq!(ready.cookie_value.as_deref(), Some("mock"));
        assert_eq!((ready.secure, ready.needs_intro), (Some(true), Some(true)));
        assert_eq!(ready.onboarding_stage.as_deref(), Some("engine"));
        let progress: HelperEvent =
            serde_json::from_str(r#"{"event":"progress","stage":"gateway"}"#).unwrap();
        assert_eq!(progress.stage.as_deref(), Some("gateway"));
        assert!(progress.cookie_value.is_none());
        let error: HelperEvent =
            serde_json::from_str(r#"{"event":"error","message":"not ready"}"#).unwrap();
        assert_eq!(error.message.as_deref(), Some("not ready"));
        assert!(serde_json::from_str::<HelperEvent>(r#"{"stage":"web"}"#).is_err());
    }

    #[test]
    fn host_paths_keep_relative_components_and_only_strip_windows_device_prefix() {
        let normal = PathBuf::from("relative/path");
        assert_eq!(clean_host_path(normal.clone()), normal);
        let extended = PathBuf::from(r"\\?\C:\Example\node.exe");
        let expected = if cfg!(target_os = "windows") {
            PathBuf::from(r"C:\Example\node.exe")
        } else {
            extended.clone()
        };
        assert_eq!(clean_host_path(extended), expected);
    }

    #[tokio::test]
    async fn helper_discards_noise_and_finishes_on_first_ready_or_error() {
        let source = br#"startup
{invalid}
{"event":"progress"}
{"event":"progress","stage":"web"}
{"event":"other"}
{"event":"ready"}
{"event":"error","message":"ignored"}"#;
        let mut reader = source.as_slice().lines();
        let stages = std::cell::RefCell::new(Vec::new());
        let conn = read_boot_events(&mut reader, &|stage| {
            stages.borrow_mut().push(stage.to_string())
        })
        .await
        .unwrap();
        assert_eq!(&*stages.borrow(), &["web"]);
        assert_eq!(conn.origin, "http://127.0.0.1:8787");
        assert_eq!(conn.cookie_name, "summon_local_session");
        assert_eq!(conn.onboarding_stage, "main");
        assert!(!conn.needs_intro && !conn.secure);
        let error = read_boot_events(&mut reader, &|_| unreachable!())
            .await
            .unwrap_err();
        assert_eq!(error.as_deref(), Some("ignored"));
        assert!(read_boot_events(&mut reader, &|_| unreachable!())
            .await
            .unwrap_err()
            .is_none());
    }

    #[test]
    fn helper_reports_explicit_message_before_truncated_stderr_and_exit_code() {
        assert_eq!(
            boot_error(Some("failed".into()), Some(8), "details"),
            "failed"
        );
        assert_eq!(boot_error(None, None, "  "), "本机服务启动失败（exit -1）");
        assert_eq!(
            boot_error(None, Some(2), &"字".repeat(201)),
            "字".repeat(200)
        );
        assert_eq!(boot_error(None, Some(9), ""), "本机服务启动失败（exit 9）");
    }
}
