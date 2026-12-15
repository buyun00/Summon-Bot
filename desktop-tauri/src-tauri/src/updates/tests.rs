use super::*;

fn manifest(raw: serde_json::Value) -> LatestReleaseManifest {
    let mut value = serde_json::json!({
        "version":"1.2.3", "buildNumber":42, "platform":"windows", "arch":"x64-tauri"
    });
    value
        .as_object_mut()
        .unwrap()
        .extend(raw.as_object().unwrap().clone());
    serde_json::from_value(value).unwrap()
}

#[test]
fn update_comparison_uses_build_first_then_numeric_padded_version_parts() {
    use std::cmp::Ordering::{Equal, Greater, Less};
    for (a, ver_a, b, ver_b, order) in [
        (8, "1", 7, "99", Greater),
        (2, "3.10", 2, "3.9.11", Greater),
        (9, "2.3", 9, "2.3.0", Equal),
        (9, "1.a.1", 9, "1.0.2", Less),
        (0, "1", 0, "1.0.0.1", Less),
        (5, "2.1", 6, "0.9", Less),
    ] {
        assert_eq!(compare_release_version(a, ver_a, b, ver_b), order);
    }
}

#[test]
fn release_defaults_choose_packaging_target_and_local_feed_before_github() {
    let release = ReleaseMeta::default();
    assert_eq!(release.update_mode, "automatic");
    assert_eq!(release.version, env!("CARGO_PKG_VERSION"));
    let expected = if cfg!(target_os = "macos") {
        "http://127.0.0.1:8787/api/releases/macos/arm64-tauri/"
    } else {
        "http://127.0.0.1:8787/api/releases/windows/x64-tauri/"
    };
    let (local, remote) = update_feeds(&release);
    assert_eq!(local, expected);
    assert_eq!(remote, "https://github.com/buyun00/Summon-Bot/releases/");
}

#[test]
fn download_url_takes_precedence_and_must_stay_under_the_feed() {
    let base = "https://example.invalid/releases/1/";
    let primary = manifest(serde_json::json!({"downloadUrl":"docs/a b.exe","mainFile":"other"}));
    assert_eq!(
        resolve_manifest_download_url(base, &primary).as_deref(),
        Some("https://example.invalid/releases/1/docs/a%20b.exe")
    );
    let fallback = manifest(serde_json::json!({"mainFile":"a.dmg"}));
    assert_eq!(
        resolve_manifest_download_url(base, &fallback).as_deref(),
        Some("https://example.invalid/releases/1/a.dmg")
    );
    for name in [
        "../a",
        "//other.invalid/a",
        "/releases/11/test",
        "http://example.invalid/releases/1/a",
    ] {
        let invalid = manifest(serde_json::json!({"downloadUrl":name}));
        assert!(
            resolve_manifest_download_url(base, &invalid).is_none(),
            "{name}"
        );
    }
    assert!(resolve_manifest_download_url("invalid", &fallback).is_none());
}

#[test]
fn update_wire_format_omits_absent_fields_but_keeps_zero_progress() {
    let mut update = UpdateState {
        status: "checking".into(),
        current_version: "1".into(),
        percent: Some(0),
        version: None,
        message: Some(String::new()),
        download_url: None,
    };
    assert_eq!(
        serde_json::to_value(&update).unwrap(),
        serde_json::json!({
            "status":"checking","currentVersion":"1","percent":0,"message":""
        })
    );
    update.status = "manual".into();
    update.version = Some("2".into());
    update.percent = None;
    update.message = None;
    update.download_url = Some("https://example.invalid/a".into());
    assert_eq!(
        serde_json::to_value(update).unwrap(),
        serde_json::json!({
            "status":"manual","currentVersion":"1","version":"2","downloadUrl":"https://example.invalid/a"
        })
    );
}

fn choose(
    release: &ReleaseMeta,
    local: Option<LatestReleaseManifest>,
    remote: Result<LatestReleaseManifest, ManifestFetchError>,
) -> UpdatePlan {
    plan_update(
        release,
        "http://localhost/test/".into(),
        local.ok_or(ManifestFetchError::NotFound),
        "https://example.invalid/releases/".into(),
        remote,
    )
}

fn candidate(build_number: u64, name: &str) -> LatestReleaseManifest {
    manifest(serde_json::json!({"buildNumber":build_number, "mainFile":name}))
}

fn release() -> ReleaseMeta {
    ReleaseMeta {
        version: "1.0".into(),
        build_number: 5,
        ..Default::default()
    }
}

fn finished(plan: UpdatePlan) -> UpdateState {
    let UpdatePlan::Finished(state) = plan else {
        panic!("unexpected download")
    };
    state
}

#[test]
fn tied_builds_prefer_local_with_remote_fallback_while_newer_remote_wins_alone() {
    let plan = choose(
        &release(),
        Some(candidate(7, "local.exe")),
        Ok(candidate(7, "remote.exe")),
    );
    let UpdatePlan::Download(primary, Some(fallback)) = plan else {
        panic!("missing fallback")
    };
    assert_eq!(primary.url, "http://localhost/test/local.exe");
    assert_eq!(primary.transfer_state(&release(), 0).status, "downloading");
    assert_eq!(primary.transfer_state(&release(), 100).status, "downloaded");
    assert_eq!(
        fallback.package().unwrap().url,
        "https://example.invalid/releases/download/client-v1.2.3/remote.exe"
    );
    let plan = choose(
        &release(),
        Some(candidate(7, "local.exe")),
        Ok(candidate(8, "remote.exe")),
    );
    let UpdatePlan::Download(primary, None) = plan else {
        panic!("expected remote only")
    };
    assert!(primary.url.ends_with("/remote.exe"));
}

#[test]
fn non_download_outcomes_keep_the_original_status_and_messages() {
    let state = finished(choose(&release(), None, Err(ManifestFetchError::NotFound)));
    assert_eq!(state.status, "unpublished");
    assert!(state.message.is_none());
    let state = finished(choose(
        &release(),
        None,
        Err(ManifestFetchError::Other("offline".into())),
    ));
    assert_eq!(state.status, "error");
    assert_eq!(state.message.as_deref(), Some("offline"));
    let state = finished(choose(
        &release(),
        Some(candidate(4, "old")),
        Err(ManifestFetchError::NotFound),
    ));
    assert_eq!(state.status, "current");
    assert_eq!(state.version.as_deref(), Some("1.2.3"));
    assert_eq!(state.message.as_deref(), Some(""));
    let state = finished(choose(
        &release(),
        Some(candidate(8, "../bad")),
        Ok(candidate(7, "good")),
    ));
    assert_eq!(state.status, "error");
    assert_eq!(
        state.message.as_deref(),
        Some("Invalid client download URL")
    );
}

#[test]
fn manual_release_reports_a_package_without_starting_a_download() {
    let release = ReleaseMeta {
        update_mode: "manual".into(),
        ..release()
    };
    let state = finished(choose(
        &release,
        Some(candidate(8, "new")),
        Err(ManifestFetchError::NotFound),
    ));
    assert_eq!(state.status, "manual");
    assert_eq!(
        state.download_url.as_deref(),
        Some("http://localhost/test/new")
    );
    assert_eq!(state.version.as_deref(), Some("1.2.3"));
    assert!(state.percent.is_none());
}

#[test]
fn background_and_forced_checks_respect_existing_download_and_busy_state() {
    let dev = AppState::new(release(), false, false);
    assert_eq!(begin_update_check(&dev, true).unwrap_err().status, "idle");
    assert!(!dev.checking_update.load(Ordering::SeqCst));
    let packaged = AppState::new(release(), true, false);
    packaged.update_state.lock().unwrap().status = "downloading".into();
    assert!(begin_update_check(&packaged, true).is_err());
    packaged.update_state.lock().unwrap().status = "downloaded".into();
    assert!(begin_update_check(&packaged, false).is_err());
    assert!(begin_update_check(&packaged, true).is_ok());
    assert!(begin_update_check(&packaged, true).is_err());
}

#[tokio::test]
async fn only_failed_local_downloads_retry_a_valid_newer_remote_package() {
    let release = release();
    for (remote, should_retry) in [
        (candidate(6, "ok"), true),
        (candidate(4, "old"), false),
        (candidate(7, "../invalid"), false),
    ] {
        let plan = choose(&release, Some(candidate(8, "local")), Ok(remote));
        let mut calls = Vec::new();
        let state = apply_plan(&release, plan, |package| {
            calls.push(package.url.clone());
            std::future::ready(if calls.len() == 1 {
                Err("local failed".into())
            } else {
                Ok(package.transfer_state(&release, 100))
            })
        })
        .await;
        assert_eq!(calls[0], "http://localhost/test/local");
        if should_retry {
            assert_eq!(
                calls,
                [
                    "http://localhost/test/local",
                    "https://example.invalid/releases/download/client-v1.2.3/ok"
                ]
            );
            assert_eq!(state.status, "downloaded");
            assert_eq!(state.download_url.as_ref(), calls.last());
        } else {
            assert_eq!(calls.len(), 1);
            assert_eq!(state.status, "error");
            assert_eq!(state.message.as_deref(), Some("local failed"));
        }
    }
}

#[tokio::test]
async fn successful_local_download_stops_and_second_failure_reports_remote_error() {
    let release = release();
    let plan = || {
        choose(
            &release,
            Some(candidate(8, "local")),
            Ok(candidate(7, "remote")),
        )
    };
    let mut calls = 0;
    let state = apply_plan(&release, plan(), |package| {
        calls += 1;
        std::future::ready(Ok(package.transfer_state(&release, 100)))
    })
    .await;
    assert_eq!(calls, 1);
    assert_eq!(state.status, "downloaded");

    let state = apply_plan(&release, plan(), |package| {
        std::future::ready(Err(format!("failed {}", package.url)))
    })
    .await;
    assert_eq!(state.status, "error");
    assert_eq!(
        state.message.as_deref(),
        Some("failed https://example.invalid/releases/download/client-v1.2.3/remote")
    );
}
