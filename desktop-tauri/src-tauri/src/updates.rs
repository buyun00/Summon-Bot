use std::cmp::Ordering as VersionOrder;
use std::future::Future;
use std::sync::atomic::Ordering;
use std::time::Duration;

use serde::Deserialize;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_opener::OpenerExt;
use url::Url;

use crate::state::{AppState, ReleaseMeta, UpdateState};

mod download;
mod installer;
use download::download_update_installer;
use installer::hand_off_installer;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LatestReleaseManifest {
    platform: String,
    arch: String,
    version: String,
    build_number: u64,
    download_url: Option<String>,
    main_file: Option<String>,
}

fn broadcast_update_state(app: &AppHandle, state: &AppState, next: UpdateState) {
    {
        let mut guard = state.update_state.lock().unwrap();
        *guard = next.clone();
    }
    for label in ["main", "intro"] {
        if let Some(win) = app.get_webview_window(label) {
            let _ = win.emit("summon:update-state", next.clone());
        }
    }
}

fn update_feeds(release: &ReleaseMeta) -> (String, String) {
    let local = format!("http://127.0.0.1:8787{}", release.update_path);
    let remote = format!("https://github.com/{}/releases/", release.github_repository);
    (local, remote)
}

fn parse_semver(version: &str) -> Vec<u64> {
    version
        .split('.')
        .map(|part| part.parse::<u64>().unwrap_or(0))
        .collect()
}

fn compare_release_version(
    build_a: u64,
    ver_a: &str,
    build_b: u64,
    ver_b: &str,
) -> std::cmp::Ordering {
    match build_a.cmp(&build_b) {
        std::cmp::Ordering::Equal => {
            let a = parse_semver(ver_a);
            let b = parse_semver(ver_b);
            let len = a.len().max(b.len());
            for i in 0..len {
                let ord = a
                    .get(i)
                    .copied()
                    .unwrap_or(0)
                    .cmp(&b.get(i).copied().unwrap_or(0));
                if ord != std::cmp::Ordering::Equal {
                    return ord;
                }
            }
            std::cmp::Ordering::Equal
        }
        other => other,
    }
}

enum ManifestFetchError {
    NotFound,
    Other(String),
}

async fn fetch_release_manifest(
    client: &reqwest::Client,
    url: &str,
    timeout: Duration,
    platform: &str,
    arch: &str,
) -> Result<LatestReleaseManifest, ManifestFetchError> {
    let resp = client
        .get(url)
        .header("Cache-Control", "no-cache, no-store")
        .header("Pragma", "no-cache")
        .timeout(timeout)
        .send()
        .await
        .map_err(|e| ManifestFetchError::Other(e.to_string()))?;
    if resp.status().as_u16() == 404 {
        return Err(ManifestFetchError::NotFound);
    }
    if !resp.status().is_success() {
        return Err(ManifestFetchError::Other(format!(
            "Update unavailable (HTTP {})",
            resp.status().as_u16()
        )));
    }
    let manifest = resp
        .json::<LatestReleaseManifest>()
        .await
        .map_err(|e| ManifestFetchError::Other(e.to_string()))?;
    if manifest.platform != platform || manifest.arch != arch {
        return Err(ManifestFetchError::Other(
            "Update package is for another platform".into(),
        ));
    }
    Ok(manifest)
}

fn resolve_manifest_download_url(feed: &str, manifest: &LatestReleaseManifest) -> Option<String> {
    let base_url = Url::parse(feed).ok()?;
    let raw_dl = manifest
        .download_url
        .as_deref()
        .or(manifest.main_file.as_deref())
        .unwrap_or_default();
    let resolved = base_url.join(raw_dl).ok()?.to_string();
    if resolved.starts_with(feed) {
        Some(resolved)
    } else {
        None
    }
}

struct Candidate {
    feed: String,
    manifest: LatestReleaseManifest,
}

impl Candidate {
    fn compare_version(&self, build: u64, version: &str) -> VersionOrder {
        compare_release_version(
            self.manifest.build_number,
            &self.manifest.version,
            build,
            version,
        )
    }

    fn is_newer_than(&self, release: &ReleaseMeta) -> bool {
        self.compare_version(release.build_number, &release.version) == VersionOrder::Greater
    }

    fn package(self) -> Option<Package> {
        let url = resolve_manifest_download_url(&self.feed, &self.manifest)?;
        Some(Package {
            version: self.manifest.version,
            url,
        })
    }
}

struct Package {
    version: String,
    url: String,
}

impl Package {
    fn transfer_state(&self, release: &ReleaseMeta, percent: u8) -> UpdateState {
        UpdateState {
            status: if percent == 100 {
                "downloaded"
            } else {
                "downloading"
            }
            .into(),
            current_version: release.version.clone(),
            version: Some(self.version.clone()),
            percent: Some(percent),
            message: None,
            download_url: Some(self.url.clone()),
        }
    }
}

enum UpdatePlan {
    Finished(UpdateState),
    Download(Package, Option<Candidate>),
}

fn failure(release: &ReleaseMeta, message: String) -> UpdateState {
    UpdateState {
        status: "error".into(),
        current_version: release.version.clone(),
        version: None,
        percent: None,
        message: Some(message),
        download_url: None,
    }
}

fn plan_update(
    release: &ReleaseMeta,
    local_feed: String,
    local_result: Result<LatestReleaseManifest, ManifestFetchError>,
    remote_feed: String,
    remote_result: Result<LatestReleaseManifest, ManifestFetchError>,
) -> UpdatePlan {
    let local = local_result.ok().map(|manifest| Candidate {
        feed: local_feed,
        manifest,
    });
    let remote = remote_result.map(|manifest| Candidate {
        feed: format!("{remote_feed}download/client-v{}/", manifest.version),
        manifest,
    });

    // Local wins ties. Only a failed local transfer may fall back to the remote package.
    let (primary, fallback) = match (local, remote) {
        (Some(local), Ok(remote)) => {
            if local.compare_version(remote.manifest.build_number, &remote.manifest.version)
                != VersionOrder::Less
            {
                (local, Some(remote))
            } else {
                (remote, None)
            }
        }
        (Some(local), Err(_)) => (local, None),
        (None, Ok(remote)) => (remote, None),
        (None, Err(ManifestFetchError::NotFound)) => {
            return UpdatePlan::Finished(UpdateState {
                status: "unpublished".into(),
                current_version: release.version.clone(),
                version: None,
                percent: None,
                message: None,
                download_url: None,
            })
        }
        (None, Err(ManifestFetchError::Other(message))) => {
            return UpdatePlan::Finished(failure(release, message))
        }
    };

    if !primary.is_newer_than(release) {
        return UpdatePlan::Finished(UpdateState {
            status: "current".into(),
            current_version: release.version.clone(),
            version: Some(primary.manifest.version),
            percent: None,
            message: Some(String::new()),
            download_url: None,
        });
    }

    let Some(package) = primary.package() else {
        return UpdatePlan::Finished(failure(release, "Invalid client download URL".into()));
    };
    if release.update_mode == "manual" {
        return UpdatePlan::Finished(UpdateState {
            status: "manual".into(),
            current_version: release.version.clone(),
            version: Some(package.version),
            percent: None,
            message: None,
            download_url: Some(package.url),
        });
    }
    UpdatePlan::Download(package, fallback)
}

async fn transfer_package(
    app: &AppHandle,
    state: &AppState,
    client: &reqwest::Client,
    package: Package,
) -> Result<UpdateState, String> {
    broadcast_update_state(app, state, package.transfer_state(&state.release, 0));
    download_update_installer(app, client, &package.url, &package.version).await?;
    Ok(package.transfer_state(&state.release, 100))
}

async fn apply_plan<F: Future<Output = Result<UpdateState, String>>>(
    release: &ReleaseMeta,
    plan: UpdatePlan,
    mut transfer: impl FnMut(Package) -> F,
) -> UpdateState {
    let (primary, fallback) = match plan {
        UpdatePlan::Finished(result) => return result,
        UpdatePlan::Download(primary, fallback) => (primary, fallback),
    };
    let first_error = match transfer(primary).await {
        Ok(done) => return done,
        Err(error) => error,
    };
    let retry = fallback
        .filter(|f| f.is_newer_than(release))
        .and_then(Candidate::package);
    match retry {
        Some(package) => transfer(package)
            .await
            .unwrap_or_else(|error| failure(release, error)),
        None => failure(release, first_error),
    }
}

fn begin_update_check(state: &AppState, force: bool) -> Result<(), UpdateState> {
    {
        let current = state.update_state.lock().unwrap().clone();
        if current.status == "downloading" || (!force && current.status == "downloaded") {
            return Err(current);
        }
        if !state.is_packaged {
            return Err(current);
        }
    }
    if state.checking_update.swap(true, Ordering::SeqCst) {
        return Err(state.update_state.lock().unwrap().clone());
    }
    Ok(())
}

pub(super) async fn perform_check_update(app: &AppHandle, force: bool) -> UpdateState {
    let state = app.state::<AppState>();
    if let Err(current) = begin_update_check(&state, force) {
        return current;
    }
    broadcast_update_state(
        app,
        &state,
        UpdateState {
            status: "checking".into(),
            current_version: state.release.version.clone(),
            version: None,
            percent: Some(0),
            message: Some(String::new()),
            download_url: None,
        },
    );

    let (local_feed, remote_feed) = update_feeds(&state.release);
    let (platform, arch) = if cfg!(target_os = "macos") {
        ("macos", "arm64-tauri")
    } else {
        ("windows", "x64-tauri")
    };
    let local_manifest = format!("{local_feed}latest.json");
    let remote_manifest = format!("{remote_feed}latest/download/latest-{platform}-{arch}.json");
    let client = reqwest::Client::builder()
        .user_agent("Summon-Bot-Tauri")
        .build()
        .unwrap_or_else(|_| reqwest::Client::new());

    let (local_res, remote_res) = tokio::join!(
        fetch_release_manifest(
            &client,
            &local_manifest,
            Duration::from_millis(1200),
            platform,
            arch,
        ),
        fetch_release_manifest(
            &client,
            &remote_manifest,
            Duration::from_secs(15),
            platform,
            arch,
        ),
    );
    let plan = plan_update(
        &state.release,
        local_feed,
        local_res,
        remote_feed,
        remote_res,
    );
    let final_state = apply_plan(&state.release, plan, |package| {
        transfer_package(app, &state, &client, package)
    })
    .await;
    state.checking_update.store(false, Ordering::SeqCst);
    broadcast_update_state(app, &state, final_state.clone());
    final_state
}

pub(super) fn open_manual_update_download(app: &AppHandle, state: &AppState) -> bool {
    let cur = state.update_state.lock().unwrap().clone();
    if cur.status != "manual" {
        return false;
    }
    let Some(dl) = cur.download_url else {
        return false;
    };
    let (local_feed, remote_feed) = update_feeds(&state.release);
    let remote_package = format!(
        "{remote_feed}download/client-v{}/",
        cur.version.as_deref().unwrap_or_default()
    );
    if !dl.starts_with(&local_feed) && !dl.starts_with(&remote_package) {
        return false;
    }
    app.opener().open_url(&dl, None::<&str>).is_ok()
}

pub(super) async fn launch_downloaded_installer_and_quit(
    app: &AppHandle,
    state: &AppState,
) -> bool {
    let mut cache = state.installers.lock().await;
    let Some(installer) = cache.downloaded.clone() else {
        return false;
    };
    if !installer.exists() {
        return false;
    }
    if hand_off_installer(app, &installer).await {
        cache.handed_off.insert(installer);
        return true;
    }
    false
}

pub(super) fn schedule_checks(handle: &AppHandle) {
    // Periodic background update check (15s after launch, then every 4 hours)
    let app_upd = handle.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(15)).await;
        let _ = perform_check_update(&app_upd, false).await;
        let mut interval = tokio::time::interval(Duration::from_secs(4 * 60 * 60));
        interval.tick().await;
        loop {
            interval.tick().await;
            let _ = perform_check_update(&app_upd, false).await;
        }
    });
}

#[cfg(test)]
mod tests;
