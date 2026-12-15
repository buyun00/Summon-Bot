use std::path::Path;
use std::time::Duration;

use futures_util::StreamExt;
use tauri::{AppHandle, Manager};
use tokio::io::AsyncWriteExt;

use super::broadcast_update_state;
use crate::state::{AppState, UpdateState};

pub(super) async fn download_update_installer(
    app: &AppHandle,
    client: &reqwest::Client,
    url: &str,
    version: &str,
) -> Result<(), String> {
    let resp = client
        .get(url)
        .timeout(Duration::from_secs(600))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("下载更新失败（HTTP {}）", resp.status().as_u16()));
    }
    let dir = std::env::temp_dir().join("summon-tauri-update");
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| e.to_string())?;
    let ext = if cfg!(target_os = "macos") {
        "dmg"
    } else {
        "exe"
    };
    let file_path = dir.join(format!("Summon-Bot-{version}-tauri-setup.{ext}"));
    let partial = file_path.with_extension(format!("{ext}.part"));
    if let Err(error) = write_update_download(app, resp, url, version, &partial).await {
        let _ = tokio::fs::remove_file(&partial).await;
        return Err(error);
    }

    let state = app.state::<AppState>();
    let mut cache = state.installers.lock().await;
    if cache.handed_off.contains(&file_path) {
        let _ = tokio::fs::remove_file(&partial).await;
    } else if let Err(error) = tokio::fs::rename(&partial, &file_path).await {
        let _ = tokio::fs::remove_file(&partial).await;
        return Err(error.to_string());
    }
    cache.downloaded = Some(file_path.clone());
    if let Ok(mut files) = tokio::fs::read_dir(&dir).await {
        let suffix = format!("-tauri-setup.{ext}");
        let partial_suffix = format!("{suffix}.part");
        while let Ok(Some(entry)) = files.next_entry().await {
            let path = entry.path();
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if path != file_path
                && !cache.handed_off.contains(&path)
                && name.starts_with("Summon-Bot-")
                && (name.ends_with(suffix.as_str()) || name.ends_with(partial_suffix.as_str()))
            {
                let _ = tokio::fs::remove_file(path).await;
            }
        }
    }
    Ok(())
}

async fn write_update_download(
    app: &AppHandle,
    resp: reqwest::Response,
    url: &str,
    version: &str,
    partial: &Path,
) -> Result<(), String> {
    let total = resp.content_length().unwrap_or(0);
    let mut file = tokio::fs::File::create(partial)
        .await
        .map_err(|e| e.to_string())?;

    let mut stream = resp.bytes_stream();
    let mut received: u64 = 0;
    let mut last_pct: u8 = 0;
    let state = app.state::<AppState>();

    while let Some(chunk) = stream.next().await {
        let data = chunk.map_err(|e| e.to_string())?;
        file.write_all(&data).await.map_err(|e| e.to_string())?;
        received += data.len() as u64;
        if total > 0 {
            let pct = ((received * 100) / total).min(99) as u8;
            if pct != last_pct {
                last_pct = pct;
                broadcast_update_state(
                    app,
                    &state,
                    UpdateState {
                        status: "downloading".into(),
                        current_version: state.release.version.clone(),
                        version: Some(version.to_string()),
                        percent: Some(pct),
                        message: None,
                        download_url: Some(url.to_string()),
                    },
                );
            }
        }
    }
    file.flush().await.map_err(|e| e.to_string())
}
