use std::path::Path;
#[cfg(target_os = "macos")]
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::time::Duration;

use tauri::{AppHandle, Manager};

use crate::runtime::stop_bundled_runtime_before_update;
use crate::state::AppState;

fn schedule_exit(app: &AppHandle) {
    app.state::<AppState>()
        .quitting
        .store(true, Ordering::SeqCst);
    let app_exit = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(120)).await;
        app_exit.exit(0);
    });
}

pub(super) async fn hand_off_installer(app: &AppHandle, installer: &Path) -> bool {
    #[cfg(target_os = "windows")]
    {
        stop_bundled_runtime_before_update(app).await;
        if std::process::Command::new(installer)
            .arg("/S")
            .spawn()
            .is_ok()
        {
            schedule_exit(app);
            return true;
        }
    }

    #[cfg(target_os = "macos")]
    {
        if let Some(target_app) = current_macos_app_bundle() {
            if launch_macos_update(&target_app, installer) {
                stop_bundled_runtime_before_update(app).await;
                schedule_exit(app);
                return true;
            }
        }
        // Fallback: open downloaded DMG directly if app dir is read-only
        if std::process::Command::new("open")
            .arg(installer)
            .spawn()
            .is_ok()
        {
            return true;
        }
    }

    false
}

#[cfg(target_os = "macos")]
fn current_macos_app_bundle() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    for ancestor in exe.ancestors() {
        if ancestor
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("app"))
            .unwrap_or(false)
        {
            return Some(ancestor.to_path_buf());
        }
    }
    None
}

#[cfg(target_os = "macos")]
fn launch_macos_update(target_app: &Path, installer: &Path) -> bool {
    let parent_writable = target_app
        .parent()
        .map(|dir| {
            let probe = dir.join(format!(".summon-upd-probe-{}", std::process::id()));
            let ok = std::fs::File::create(&probe).is_ok();
            let _ = std::fs::remove_file(&probe);
            ok
        })
        .unwrap_or(false);
    if !parent_writable {
        return false;
    }
    let script_path =
        std::env::temp_dir().join(format!("summon-apply-update-{}.sh", std::process::id()));
    if std::fs::write(&script_path, MACOS_UPDATE_SCRIPT).is_err() {
        return false;
    }
    std::process::Command::new("/bin/sh")
        .arg(&script_path)
        .arg(std::process::id().to_string())
        .arg(installer)
        .arg(target_app)
        .arg(&script_path)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .is_ok()
}

#[cfg(target_os = "macos")]
const MACOS_UPDATE_SCRIPT: &str = r#"#!/bin/sh
OLD_PID="$1"
DMG_PATH="$2"
TARGET_APP="$3"
SCRIPT_PATH="$4"

i=0
# Allow the host to finish its 15-second runtime shutdown before replacing the bundle.
while kill -0 "$OLD_PID" 2>/dev/null && [ "$i" -lt 200 ]; do
  sleep 0.15
  i=$((i + 1))
done
MNT_DIR=
cleanup() {
  if [ -n "$MNT_DIR" ] && [ -d "$MNT_DIR" ]; then
    hdiutil detach "$MNT_DIR" -quiet 2>/dev/null || hdiutil detach "$MNT_DIR" -force -quiet 2>/dev/null || true
    rmdir "$MNT_DIR" 2>/dev/null || true
  fi
  rm -f "$SCRIPT_PATH" 2>/dev/null || true
}
trap cleanup EXIT
if kill -0 "$OLD_PID" 2>/dev/null; then exit 1; fi
MNT_DIR=$(mktemp -d /tmp/summon-update-mnt.XXXXXX) || exit 1

if ! hdiutil attach "$DMG_PATH" -nobrowse -readonly -mountpoint "$MNT_DIR" -quiet; then
  open "$DMG_PATH"
  exit 1
fi

SRC_APP="$MNT_DIR/Summon Bot.app"
if [ ! -d "$SRC_APP" ]; then
  SRC_APP=$(find "$MNT_DIR" -maxdepth 1 -name "*.app" | head -n 1)
fi
if [ -z "$SRC_APP" ] || [ ! -d "$SRC_APP" ]; then
  open "$DMG_PATH"
  exit 1
fi

STAGING="${TARGET_APP}.updating"
BACKUP="${TARGET_APP}.old"
rm -rf "$STAGING" "$BACKUP" 2>/dev/null || true
if ! ditto "$SRC_APP" "$STAGING"; then
  rm -rf "$STAGING" 2>/dev/null || true
  open "$DMG_PATH"
  exit 1
fi

if [ -d "$TARGET_APP" ]; then
  if ! mv "$TARGET_APP" "$BACKUP"; then
    rm -rf "$STAGING" 2>/dev/null || true
    open "$DMG_PATH"
    exit 1
  fi
fi

if mv "$STAGING" "$TARGET_APP"; then
  rm -rf "$BACKUP" 2>/dev/null || true
  xattr -dr com.apple.quarantine "$TARGET_APP" 2>/dev/null || true
  open "$TARGET_APP"
  exit 0
else
  if [ -d "$BACKUP" ]; then
    mv "$BACKUP" "$TARGET_APP" 2>/dev/null || true
  fi
  rm -rf "$STAGING" 2>/dev/null || true
  open "$DMG_PATH"
  exit 1
fi
"#;
