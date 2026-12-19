use std::{
    ffi::CString,
    fs::{self, File},
    io::Read,
    os::unix::{ffi::OsStrExt, fs::MetadataExt, process::CommandExt},
    path::{Path, PathBuf},
    process::{Child, Command, Output, Stdio},
    thread,
    time::Duration,
};

use plist::Value;
use super::{handoff, Build, Release, Result, FAILED, STORAGE, VERSION};

pub(super) const PACKAGE: &str = "installer.dmg";
pub(super) const LOCATION: &str = "请将 Summon Bot Lite 拖到可写的“应用程序”目录，从那里打开后再试。不能在磁盘映像或只读目录中更新。";
const TRUST: &str = "无法确认 Apple 公证、开发团队或 Lite 应用身份，已阻止安装。请检查网络后重试。";
const APP: &str = "Summon Bot Lite.app";
const BINARY: &str = "Contents/MacOS/summon-bot-lite";
const ID: &str = "org.lin0.summon.lite";

pub(super) fn direct(path: &Path) -> bool {
    path.is_absolute() && fs::canonicalize(path).is_ok_and(|actual| actual == path)
}

fn bundle() -> Result<PathBuf> {
    let exe = std::env::current_exe().map_err(|_| LOCATION)?;
    let app = exe.ancestors().nth(3).ok_or(LOCATION)?;
    if !direct(&exe) || app.join(BINARY) != exe || app.extension().and_then(|v| v.to_str()) != Some("app") {
        return Err(LOCATION);
    }
    Ok(app.to_owned())
}

fn info(app: &Path) -> Result<Build> {
    let path = app.join("Contents/Info.plist");
    if !direct(&path) || !direct(&app.join(BINARY)) { return Err(TRUST); }
    let plist = Value::from_file(path).map_err(|_| VERSION)?;
    let dict = plist.as_dictionary().ok_or(VERSION)?;
    let field = |key: &str| dict.get(key).and_then(Value::as_string).ok_or(VERSION);
    if field("CFBundleIdentifier")? != ID || field("CFBundleExecutable")? != "summon-bot-lite"
        || field("CFBundleName")? != crate::TITLE
    {
        return Err(TRUST);
    }
    Ok(Build {
        version: field("CFBundleShortVersionString")?.to_owned(),
        build_number: field("CFBundleVersion")?.parse().map_err(|_| VERSION)?,
    })
}

pub(super) fn current(app: &tauri::AppHandle) -> Result<Build> {
    // Tauri omits MacConfig from the generated runtime config. Read the actual
    // bundleVersion (CFBundleVersion) beside this process, not the Cargo version.
    let build = info(&bundle()?)?;
    if app.package_info().version.to_string() != build.version { return Err(VERSION); }
    Ok(build)
}

fn run(cmd: &mut Command) -> Result<Output> {
    let output = cmd.stdin(Stdio::null()).output().map_err(|_| TRUST)?;
    if !output.status.success() { return Err(TRUST); }
    Ok(output)
}

pub(super) fn root() -> Result<PathBuf> {
    let app = bundle()?;
    Ok(app.parent().ok_or(LOCATION)?.to_owned())
}

pub(super) fn preflight() -> Result<()> {
    writable(&bundle()?)
}

fn writable(app: &Path) -> Result<()> {
    let path = CString::new(app.as_os_str().as_bytes()).map_err(|_| LOCATION)?;
    if app.starts_with("/Volumes") || app.iter().any(|part| part == "AppTranslocation")
        || unsafe { libc::access(path.as_ptr(), libc::W_OK | libc::X_OK) } != 0
    {
        return Err(LOCATION);
    }
    // Disk images may also be mounted outside /Volumes.
    let output = run(Command::new("/usr/bin/hdiutil").args(["info", "-plist"])).map_err(|_| LOCATION)?;
    let images = Value::from_reader(std::io::Cursor::new(output.stdout)).map_err(|_| LOCATION)?;
    let images = images.as_dictionary().and_then(|d| d.get("images")).and_then(Value::as_array).ok_or(LOCATION)?;
    for image in images {
        if let Some(entities) = image.as_dictionary().and_then(|d| d.get("system-entities")).and_then(Value::as_array) {
            for entity in entities {
                if entity.as_dictionary().and_then(|d| d.get("mount-point")).and_then(Value::as_string)
                    .is_some_and(|mount| app.starts_with(mount))
                {
                    return Err(LOCATION);
                }
            }
        }
    }
    Ok(())
}

fn team(app: &Path) -> Result<String> {
    let output = run(Command::new("/usr/bin/codesign").args(["-d", "--verbose=4"]).arg(app))?;
    let details = String::from_utf8(output.stderr).map_err(|_| TRUST)?;
    let team = details.lines().find_map(|s| s.strip_prefix("TeamIdentifier=")).ok_or(TRUST)?;
    if team.len() != 10 || !team.bytes().all(|v| v.is_ascii_uppercase() || v.is_ascii_digit()) {
        return Err(TRUST);
    }
    Ok(team.to_owned())
}

fn verify_code(path: &Path, team: &str, image: bool) -> Result<()> {
    if !direct(path) { return Err(TRUST); }
    let id = if image { format!("{ID}.dmg") } else { ID.to_owned() };
    let requirement = format!(
        "=anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists \
         and certificate leaf[subject.OU] = \"{team}\" and identifier \"{id}\" and notarized"
    );
    let mut code = Command::new("/usr/bin/codesign");
    code.args(["--verify", "--strict"]);
    if !image { code.arg("--deep"); }
    run(code.arg("-R").arg(requirement).arg(path))?;
    let mut gate = Command::new("/usr/sbin/spctl");
    gate.args(["--assess", "--type"]);
    if image { gate.args(["open", "--context", "context:primary-signature"]); }
    else { gate.arg("execute"); }
    run(gate.arg(path))?;
    Ok(())
}

fn verify_app(app: &Path, expected: &Build, team: &str) -> Result<()> {
    if !direct(app) || info(app)? != *expected { return Err(TRUST); }
    verify_code(app, team, false)?;
    // Thin little-endian Mach-O, CPU_TYPE_ARM64. No developer tools required.
    let mut header = [0u8; 8];
    File::open(app.join(BINARY)).and_then(|mut file| file.read_exact(&mut header)).map_err(|_| TRUST)?;
    if header != [0xcf, 0xfa, 0xed, 0xfe, 12, 0, 0, 1] { return Err(TRUST); }
    Ok(())
}

fn inspect_image(dir: &Path, release: &Release, team: &str) -> Result<()> {
    let image = dir.join(PACKAGE);
    if !direct(&image) { return Err(TRUST); }
    release.verify(&File::open(&image).map_err(|_| STORAGE)?)?;
    verify_code(&image, team, true)
}

pub(super) fn inspect(dir: &Path, release: &Release) -> Result<()> {
    let installed = bundle()?;
    let team = team(&installed)?;
    verify_app(&installed, &info(&installed)?, &team)?;
    inspect_image(dir, release, &team)?;
    let mount = dir.join("mount");
    fs::create_dir(&mount).map_err(|_| STORAGE)?;
    run(Command::new("/usr/bin/hdiutil").args(["attach", "-readonly", "-nobrowse", "-noautoopen", "-mountpoint"])
        .arg(&mount).arg(dir.join(PACKAGE)))?;
    let staged = dir.join(APP);
    let copied = (|| {
        let source = mount.join(APP);
        verify_app(&source, &release.build, &team)?;
        if staged.symlink_metadata().is_ok() { return Err(STORAGE); }
        run(Command::new("/usr/bin/ditto").arg(&source).arg(&staged)).map_err(|_| STORAGE)?;
        verify_app(&staged, &release.build, &team)
    })();
    run(Command::new("/usr/bin/hdiutil").arg("detach").arg(&mount))
        .or_else(|_| run(Command::new("/usr/bin/hdiutil").args(["detach", "-force"]).arg(&mount)))?;
    copied
}

pub(super) fn launch(dir: &Path, current: &Build, release: &Release) -> Result<Child> {
    // Authenticate the helper image itself before executing it. The team has to
    // match the freshly verified official DMG, even if the app moved since download.
    let app = bundle()?;
    let team = team(&app)?;
    inspect_image(dir, release, &team)?;
    verify_app(&app, current, &team)?;
    handoff::spawn(&app.join(BINARY))
}

fn identity(path: &Path) -> Result<(u64, u64)> {
    let m = fs::symlink_metadata(path).map_err(|_| LOCATION)?;
    if !m.is_dir() || !direct(path) { return Err(LOCATION); }
    Ok((m.dev(), m.ino()))
}

pub(super) struct Prepared {
    pid: u32,
    app: PathBuf,
    team: String,
    original: (u64, u64),
    staged: (u64, u64),
}

pub(super) fn prepare(dir: &Path, current: &Build, release: &Release, pid: u32) -> Result<Prepared> {
    let app = bundle()?;
    let mut path = [0u8; 4096];
    let n = unsafe { libc::proc_pidpath(pid as i32, path.as_mut_ptr().cast(), path.len() as u32) };
    if unsafe { libc::getppid() } != pid as i32 || n <= 0
        || &path[..n as usize] != app.join(BINARY).as_os_str().as_bytes()
    {
        return Err(LOCATION);
    }
    writable(&app)?;
    let team = team(&app)?;
    let original = identity(&app)?;
    let staged = identity(&dir.join(APP))?;
    if original.0 != staged.0 || original == staged { return Err(LOCATION); }
    verify_app(&app, current, &team)?;
    inspect_image(dir, release, &team)?;
    verify_app(&dir.join(APP), &release.build, &team)?;
    Ok(Prepared { pid, app, team, original, staged })
}

// Atomic, same-volume exchange. There is never a missing or half-copied live app.
fn exchange(a: &Path, b: &Path) -> Result<()> {
    let a = CString::new(a.as_os_str().as_bytes()).map_err(|_| LOCATION)?;
    let b = CString::new(b.as_os_str().as_bytes()).map_err(|_| LOCATION)?;
    if unsafe { libc::renamex_np(a.as_ptr(), b.as_ptr(), libc::RENAME_SWAP) } != 0 { return Err(LOCATION); }
    Ok(())
}

impl Prepared {
    pub fn wait_for_exit(&self) -> bool {
        for _ in 0..600 {
            if unsafe { libc::getppid() } != self.pid as i32 { return true; }
            thread::sleep(Duration::from_millis(100));
        }
        false
    }

    pub fn install(&mut self, dir: &Path, release: &Release) -> Result<()> {
        let staged = dir.join(APP);
        verify_app(&staged, &release.build, &self.team)?;
        if identity(&self.app)? != self.original || identity(&staged)? != self.staged { return Err(TRUST); }
        exchange(&self.app, &staged)
    }

    pub fn rollback(&self, dir: &Path) -> Result<()> {
        let original = dir.join(APP);
        if identity(&original)? != self.original { return Err(TRUST); }
        exchange(&self.app, &original)
    }

    pub fn reopen(&self, build: &Build) -> Result<Child> {
        verify_app(&self.app, build, &self.team)?;
        Command::new(self.app.join(BINARY)).current_dir("/").process_group(0)
            .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null())
            .spawn().map_err(|_| FAILED)
    }
}
