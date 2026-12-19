//! A one-shot child, never a service. It can only run for its live Lite parent,
//! and must pin the verified package and acknowledge readiness before we exit.
use std::{
    fs::{self, File},
    io::{self, BufRead, Read, Write},
    path::{Path, PathBuf},
    process::{self, Child, Command, Stdio},
    sync::mpsc,
    thread,
    time::Duration,
};

use serde::{Deserialize, Serialize};
use tempfile::TempDir;

use super::{platform, Build, Release, Result, STORAGE};

const MODE: &str = "--summon-lite-handoff";
const PREFIX: &str = ".summon-lite-";
const HANDOFF: &str = "更新交接未就绪，Lite 将继续运行。请检查安装目录权限后重试。";
const INTERRUPTED: &str = "上次安装未完成或重启后的版本与预期不符，请重新检查更新。";

#[derive(Serialize, Deserialize)]
struct Ticket {
    pid: u32,
    job: String,
    current: Build,
    release: Release,
}

fn marker() -> Result<PathBuf> {
    let data = dirs::data_local_dir().ok_or(STORAGE)?.join("org.lin0.summon.lite");
    fs::create_dir_all(&data).map_err(|_| STORAGE)?;
    Ok(data.join("lite-install.json"))
}

pub(super) fn workspace() -> Result<TempDir> {
    platform::preflight()?;
    let mut builder = tempfile::Builder::new();
    builder.prefix(PREFIX).rand_bytes(24);
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(fs::Permissions::from_mode(0o700));
    }
    builder.tempdir_in(platform::root()?).map_err(|_| platform::LOCATION)
}

fn transaction(job: &str) -> Result<PathBuf> {
    let suffix = job.strip_prefix(PREFIX).ok_or(STORAGE)?;
    if suffix.len() != 24 || !suffix.bytes().all(|b| b.is_ascii_alphanumeric()) { return Err(STORAGE); }
    let dir = platform::root()?.join(job);
    if !fs::symlink_metadata(&dir).is_ok_and(|m| m.is_dir()) || !platform::direct(&dir) {
        return Err(STORAGE);
    }
    Ok(dir)
}

pub(super) fn spawn(exe: &Path) -> Result<Child> {
    let mut cmd = Command::new(exe);
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    cmd.arg(MODE)
        .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null())
        .spawn().map_err(|_| HANDOFF)
}

pub(super) fn start(dir: TempDir, current: Build, release: Release) -> Result<()> {
    let job = dir.path().file_name().and_then(|n| n.to_str()).ok_or(STORAGE)?.to_owned();
    if transaction(&job)? != dir.path() { return Err(STORAGE); }
    let ticket = Ticket { pid: process::id(), job, current, release };
    let mut child = platform::launch(dir.path(), &ticket.current, &ticket.release)?;
    let mut send = || -> Result<()> {
        let mut input = child.stdin.take().ok_or(HANDOFF)?;
        let output = child.stdout.take().ok_or(HANDOFF)?;
        writeln!(input, "{}", serde_json::to_string(&ticket).map_err(|_| HANDOFF)?).map_err(|_| HANDOFF)?;
        let (tx, rx) = mpsc::channel();
        thread::spawn(move || {
            let mut answer = String::new();
            let _ = io::BufReader::new(output).read_line(&mut answer);
            let _ = tx.send(answer);
        });
        let ack = rx.recv_timeout(Duration::from_secs(120)).map_err(|_| HANDOFF)?;
        match ack.trim() {
            "ready" => (),
            "untrusted" => return Err("安装包或本机应用已变化，无法再次确认可信身份。请重新检查。"),
            "location" => return Err(platform::LOCATION),
            _ => return Err(HANDOFF),
        }
        input.write_all(b"1").map_err(|_| HANDOFF)?;
        Ok(())
    };
    if let Err(reason) = send() {
        let _ = child.kill();
        let _ = child.wait();
        if let Ok(path) = marker() {
            if read_ticket(&path).is_some_and(|v| v.job == ticket.job) { let _ = fs::remove_file(path); }
        }
        return Err(reason);
    }
    // From here only the child or the next running Lite owns transaction cleanup.
    let _ = dir.keep();
    Ok(())
}

fn read_ticket(path: &Path) -> Option<Ticket> {
    serde_json::from_reader(File::open(path).ok()?.take(8192)).ok()
}

pub fn handoff_mode() -> bool {
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new(MODE)) {
        if let Err(error) = worker() {
            let reason = match error {
                HANDOFF | STORAGE => "failed",
                platform::LOCATION => "location",
                _ => "untrusted",
            };
            let _ = writeln!(io::stdout(), "{reason}");
        }
        return true;
    }
    // Prevent a manual relaunch from taking the single-instance slot mid-install.
    marker().ok().and_then(|p| File::options().read(true).write(true).open(p).ok())
        .is_some_and(|file| file.try_lock().is_err())
}

fn worker() -> Result<()> {
    let mut input = io::stdin().lock();
    let mut line = String::new();
    (&mut input).take(8192).read_line(&mut line).map_err(|_| HANDOFF)?;
    let ticket: Ticket = serde_json::from_str(&line).map_err(|_| HANDOFF)?;
    if !ticket.release.build.newer_than(&ticket.current) { return Err(HANDOFF); }
    let dir = transaction(&ticket.job)?;
    let mut prepared = platform::prepare(&dir, &ticket.current, &ticket.release, ticket.pid)?;
    let path = marker()?;
    let mut claim = File::create_new(&path).map_err(|_| HANDOFF)?;
    if claim.try_lock().is_err() || claim.write_all(line.as_bytes()).and_then(|_| claim.sync_all()).is_err() {
        drop(claim);
        let _ = fs::remove_file(path);
        return Err(STORAGE);
    }
    writeln!(io::stdout(), "ready").and_then(|_| io::stdout().flush()).map_err(|_| HANDOFF)?;
    let mut go = [0];
    if input.read_exact(&mut go).is_err() || go != *b"1" { return Err(HANDOFF); }
    if !prepared.wait_for_exit() { return recovery_notice(); }
    // Process exit releases the old single-instance lock. Probe the exact bridge
    // socket as well before allowing an installer or a new WebView to run.
    if !port_released() { return recovery_notice(); }
    let installed = prepared.install(&dir, &ticket.release).is_ok();
    drop(claim);
    if installed {
        if let Ok(mut app) = prepared.reopen(&ticket.release.build) {
            // An immediate launch failure before the new instance took over
            // must not discard the old app. Never replace a live process.
            for _ in 0..300 {
                if !path.exists() { return Ok(()); }
                if matches!(app.try_wait(), Ok(Some(_))) { break; }
                thread::sleep(Duration::from_millis(100));
            }
            if !path.exists() || !matches!(app.try_wait(), Ok(Some(_))) { return Ok(()); }
        }
        if prepared.rollback(&dir).is_err() { return recovery_notice(); }
    }
    if prepared.reopen(&ticket.current).is_err() { return recovery_notice(); }
    Ok(())
}

fn recovery_notice() -> Result<()> {
    rfd::MessageDialog::new().set_title(crate::TITLE).set_level(rfd::MessageLevel::Error)
        .set_description("未能自动重启本机 Lite。请确认旧窗口已退出且 43871 端口空闲，再从原安装位置打开 Lite。")
        .show();
    Ok(())
}

fn port_released() -> bool {
    for _ in 0..600 {
        if crate::bridge::bind().is_ok() { return true; }
        thread::sleep(Duration::from_millis(100));
    }
    false
}

pub(super) fn outcome(current: Option<&Build>) -> Option<Result<Build>> {
    let path = marker().ok()?;
    if !path.exists() { return None; }
    let Some(ticket) = read_ticket(&path) else {
        let _ = fs::remove_file(path);
        return Some(Err(INTERRUPTED));
    };
    let expected = ticket.release.build;
    let result = if current == Some(&expected) && expected.newer_than(&ticket.current) {
        Ok(expected)
    } else { Err(INTERRUPTED) };
    let _ = fs::remove_file(path);
    if let Ok(dir) = transaction(&ticket.job) {
        // On Windows the helper image can still be mapped for a moment.
        thread::spawn(move || {
            for _ in 0..40 {
                if fs::remove_dir_all(&dir).is_ok() || !dir.exists() { break; }
                thread::sleep(Duration::from_millis(125));
            }
        });
    }
    Some(result)
}
