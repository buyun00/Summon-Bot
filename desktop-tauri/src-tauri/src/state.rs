use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tokio::sync::oneshot;

pub(super) fn stage_progress(stage: &str) -> (u8, &'static str) {
    match stage {
        "extract" => (64, "正在准备核心运行组件…"),
        "prepare" => (74, "正在准备本机环境…"),
        "upgrade" => (78, "正在平滑升级本机运行时…"),
        "gateway" => (84, "正在启动核心服务…"),
        "web" => (92, "正在启动本机工作台…"),
        "connect" => (97, "正在唤醒 Summon Bot…"),
        _ => (74, "正在准备本机环境…"),
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ReleaseMeta {
    pub(super) version: String,
    pub(super) build_number: u64,
    pub(super) github_repository: String,
    pub(super) update_path: String,
    pub(super) update_mode: String,
}

impl Default for ReleaseMeta {
    fn default() -> Self {
        let update_path = if cfg!(target_os = "macos") {
            "/api/releases/macos/arm64-tauri/".to_string()
        } else {
            "/api/releases/windows/x64-tauri/".to_string()
        };
        Self {
            version: env!("CARGO_PKG_VERSION").to_string(),
            build_number: 0,
            github_repository: "buyun00/Summon-Bot".to_string(),
            update_path,
            update_mode: "automatic".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct BootState {
    pub(super) status: String,
    pub(super) percent: u8,
    pub(super) stage: String,
    pub(super) error: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct UpdateState {
    pub(super) status: String,
    pub(super) current_version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) percent: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) download_url: Option<String>,
}

#[derive(Debug, Clone)]
pub(super) struct LocalConnection {
    pub(super) origin: String,
    #[allow(dead_code)]
    pub(super) data_root: String,
    pub(super) access_token: String,
    pub(super) cookie_name: String,
    pub(super) cookie_value: String,
    pub(super) secure: bool,
    pub(super) needs_intro: bool,
    pub(super) onboarding_stage: String,
}

#[derive(Debug, Clone, Copy)]
pub(super) struct RectPx {
    pub(super) x: i32,
    pub(super) y: i32,
    pub(super) width: u32,
    pub(super) height: u32,
    pub(super) scale: f64,
}

#[derive(Default)]
pub(super) struct InstallerCache {
    pub(super) downloaded: Option<PathBuf>,
    pub(super) handed_off: HashSet<PathBuf>,
}

pub(super) struct AppState {
    pub(super) release: ReleaseMeta,
    pub(super) is_packaged: bool,
    pub(super) from_installer: bool,
    pub(super) installer_handed_off: AtomicBool,
    pub(super) booting: AtomicBool,
    pub(super) checking_update: AtomicBool,
    pub(super) boot_state: Mutex<BootState>,
    pub(super) update_state: Mutex<UpdateState>,
    pub(super) installers: tokio::sync::Mutex<InstallerCache>,
    pub(super) connection: Mutex<Option<LocalConnection>>,
    pub(super) intro_done_tx: Mutex<Option<oneshot::Sender<()>>>,
    pub(super) intro_bounds: Mutex<Option<RectPx>>,
    pub(super) morph_seq: AtomicU64,
    pub(super) drop_seq: AtomicU64,
    pub(super) dropped_files: Mutex<HashMap<String, PathBuf>>,
    pub(super) last_maximized: AtomicBool,
    pub(super) last_occluded: AtomicBool,
    pub(super) quitting: AtomicBool,
    pub(super) quit_dialog_open: AtomicBool,
}

impl AppState {
    pub(super) fn desktop_info(&self) -> serde_json::Value {
        let update = self.update_state.lock().unwrap().clone();
        let is_win = cfg!(target_os = "windows");
        let is_mac = cfg!(target_os = "macos");
        serde_json::json!({
            "version": self.release.version,
            "platform": node_platform(),
            "arch": node_arch(),
            "engine": "tauri",
            "customWindowControls": is_win,
            "customDragRegion": true,
            "windowControlsInsets": {
                "left": if is_mac { 80 } else { 0 },
                "right": if is_win { 146 } else { 0 }
            },
            "localInstance": true,
            "update": update
        })
    }

    pub(super) fn boot_info(&self) -> serde_json::Value {
        let boot = self.boot_state.lock().unwrap().clone();
        let update = self.update_state.lock().unwrap().clone();
        serde_json::json!({
            "status": boot.status,
            "percent": boot.percent,
            "stage": boot.stage,
            "error": boot.error,
            "version": self.release.version,
            "update": update
        })
    }

    pub(super) fn new(release: ReleaseMeta, is_packaged: bool, from_installer: bool) -> Self {
        let current_version = release.version.clone();
        let init_boot = BootState {
            status: "booting".into(),
            percent: if from_installer { 56 } else { 14 },
            stage: if from_installer {
                stage_progress("extract").1.into()
            } else {
                stage_progress("prepare").1.into()
            },
            error: String::new(),
        };
        let init_update = UpdateState {
            status: "idle".into(),
            current_version,
            version: None,
            percent: None,
            message: None,
            download_url: None,
        };

        Self {
            release,
            is_packaged,
            from_installer,
            installer_handed_off: AtomicBool::new(false),
            booting: AtomicBool::new(false),
            checking_update: AtomicBool::new(false),
            boot_state: Mutex::new(init_boot),
            update_state: Mutex::new(init_update),
            installers: tokio::sync::Mutex::new(InstallerCache::default()),
            connection: Mutex::new(None),
            intro_done_tx: Mutex::new(None),
            intro_bounds: Mutex::new(None),
            morph_seq: AtomicU64::new(0),
            drop_seq: AtomicU64::new(0),
            dropped_files: Mutex::new(HashMap::new()),
            last_maximized: AtomicBool::new(false),
            last_occluded: AtomicBool::new(false),
            quitting: AtomicBool::new(false),
            quit_dialog_open: AtomicBool::new(false),
        }
    }
}

fn node_platform() -> &'static str {
    if cfg!(target_os = "macos") {
        "darwin"
    } else if cfg!(target_os = "windows") {
        "win32"
    } else {
        "linux"
    }
}

fn node_arch() -> &'static str {
    if cfg!(target_arch = "aarch64") {
        "arm64"
    } else {
        "x64"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_windows_start_with_the_same_version_and_idle_update() {
        for (installer, percent, stage) in [(true, 56, "extract"), (false, 14, "prepare")] {
            let state = AppState::new(ReleaseMeta::default(), true, installer);
            let desktop = state.desktop_info();
            let boot = state.boot_info();
            assert_eq!(boot["status"], "booting");
            assert_eq!(boot["percent"], percent);
            assert_eq!(boot["stage"], stage_progress(stage).1);
            assert_eq!(boot["version"], desktop["version"]);
            assert_eq!(desktop["update"], boot["update"]);
            assert_eq!(
                desktop["update"],
                serde_json::json!({
                    "status": "idle", "currentVersion": env!("CARGO_PKG_VERSION")
                })
            );
            assert_eq!(desktop["engine"], "tauri");
            assert_eq!(desktop["localInstance"], true);
            assert_eq!(desktop["customWindowControls"], cfg!(target_os = "windows"));
            assert_eq!(
                desktop["windowControlsInsets"]["left"],
                if cfg!(target_os = "macos") { 80 } else { 0 }
            );
            assert_eq!(
                desktop["windowControlsInsets"]["right"],
                if cfg!(target_os = "windows") { 146 } else { 0 }
            );
        }
    }
}
