use std::{
    ffi::OsString,
    fs::{self, File, OpenOptions},
    io::{self, Read},
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        fs::{MetadataExt, OpenOptionsExt},
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
        process::CommandExt,
    },
    path::{Component, Path, PathBuf, Prefix},
    process::{Child, Command, Stdio},
    ptr,
};

use sha2::{Digest, Sha256};
use windows_sys::Win32::{
    Foundation::WAIT_OBJECT_0,
    Storage::FileSystem::{
        GetFileInformationByHandle, GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW,
        BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_REPARSE_POINT,
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES,
        FILE_SHARE_READ, FILE_SHARE_WRITE, VS_FIXEDFILEINFO,
    },
    System::{
        Pipes::GetNamedPipeServerProcessId,
        Threading::{OpenProcess, QueryFullProcessImageNameW, WaitForSingleObject,
            PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE},
    },
};
use winreg::{enums::*, RegKey};

use super::{handoff, Build, Release, Result, FAILED, STORAGE, VERSION};

pub(super) const PACKAGE: &str = "installer.exe";
pub(super) const LOCATION: &str = "请从当前用户已安装的 Summon Bot Lite 目录启动，并确认目录可写。";
const EXE: &str = "summon-bot-lite.exe";
const HELPER: &str = "handoff.exe";
const KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\Summon Bot Lite";

pub(super) fn current(app: &tauri::AppHandle) -> Result<Build> {
    let v = &app.package_info().version;
    if !v.pre.is_empty() { return Err(VERSION); }
    Ok(Build {
        version: format!("{}.{}.{}", v.major, v.minor, v.patch),
        build_number: v.build.as_str().parse().map_err(|_| VERSION)?,
    })
}

fn path_of(path: &Path) -> Result<PathBuf> {
    let path = dunce::canonicalize(path).map_err(|_| LOCATION)?;
    // NSIS /D= needs a normal local drive path, never a device or UNC path.
    if !matches!(path.components().next(), Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_))) {
        return Err(LOCATION);
    }
    Ok(path)
}

pub(super) fn direct(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| m.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0)
        && path_of(path).is_ok_and(|resolved| resolved == path)
}

fn registry() -> Result<RegKey> {
    RegKey::predef(HKEY_CURRENT_USER).open_subkey_with_flags(KEY, KEY_READ | KEY_WOW64_64KEY)
        .map_err(|_| LOCATION)
}

pub(super) fn root() -> Result<PathBuf> {
    let key = registry()?;
    let name: String = key.get_value("MainBinaryName").map_err(|_| LOCATION)?;
    let location: String = key.get_value("InstallLocation").map_err(|_| LOCATION)?;
    let dir = PathBuf::from(location.trim_matches('"'));
    if name != EXE || !dir.is_absolute() || !direct(&dir) || dir.parent().is_none()
        || dir.join("summon-runtime").exists() || dir.join("summon-bot-tauri.exe").exists()
        || !direct(&dir.join(EXE)) || !direct(&dir.join("uninstall.exe"))
    {
        return Err(LOCATION);
    }
    Ok(dir)
}

fn running() -> Result<PathBuf> {
    path_of(&std::env::current_exe().map_err(|_| LOCATION)?)
}

pub(super) fn preflight() -> Result<()> {
    if running()? != root()?.join(EXE) { return Err(LOCATION); }
    Ok(())
}

// Deny writes and deletion from verification through CreateProcess. Pin every
// parent directory without FILE_SHARE_DELETE to prevent a junction/path swap.
fn pin(path: &Path) -> Result<File> {
    if !direct(path) { return Err(STORAGE); }
    let file = OpenOptions::new().read(true).share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT).open(path).map_err(|_| STORAGE)?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0
        || info.nNumberOfLinks != 1
        || !file.metadata().is_ok_and(|m| m.is_file() && m.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0)
    {
        return Err(STORAGE);
    }
    Ok(file)
}

fn pin_dirs(dir: &Path) -> Result<Vec<File>> {
    dir.ancestors().take_while(|p| p.parent().is_some()).map(|p| {
        if !direct(p) { return Err(LOCATION); }
        OpenOptions::new().access_mode(FILE_READ_ATTRIBUTES)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .open(p).map_err(|_| LOCATION)
    }).collect()
}

fn version_matches(path: &Path, expected: &Build) -> Result<()> {
    let path: Vec<_> = path.as_os_str().encode_wide().chain([0]).collect();
    // VerQueryValue returns a pointer into our version-info block.
    let info = unsafe {
        let size = GetFileVersionInfoSizeW(path.as_ptr(), ptr::null_mut());
        if size == 0 || size > 1024 * 1024 { return Err(VERSION); }
        let mut data = vec![0u8; size as usize];
        let mut info = ptr::null_mut();
        let mut len = 0;
        if GetFileVersionInfoW(path.as_ptr(), 0, size, data.as_mut_ptr().cast()) == 0
            || VerQueryValueW(data.as_ptr().cast(), [92, 0].as_ptr(), &mut info, &mut len) == 0
            || info.is_null() || len < std::mem::size_of::<VS_FIXEDFILEINFO>() as u32
        {
            return Err(VERSION);
        }
        info.cast::<VS_FIXEDFILEINFO>().read_unaligned()
    };
    let ms = info.dwFileVersionMS;
    let ls = info.dwFileVersionLS;
    if info.dwSignature != 0xfeef04bd || expected.version != format!("{}.{}.{}", ms >> 16, ms & 65535, ls >> 16)
        || expected.build_number != ls & 65535
    {
        return Err(VERSION);
    }
    Ok(())
}

pub(super) fn inspect(dir: &Path, release: &Release) -> Result<()> {
    release.verify(&pin(&dir.join(PACKAGE))?)
}

fn copy_pinned(from: &Path, to: &Path) -> Result<File> {
    let mut source = pin(from)?;
    let mut dest = File::create_new(to).map_err(|_| STORAGE)?;
    let mut digest = Sha256::new();
    let mut buf = [0; 65536];
    loop {
        use io::Write;
        let n = source.read(&mut buf).map_err(|_| STORAGE)?;
        if n == 0 { break; }
        digest.update(&buf[..n]);
        dest.write_all(&buf[..n]).map_err(|_| STORAGE)?;
    }
    dest.sync_all().map_err(|_| STORAGE)?;
    drop(dest);
    let mut copy = pin(to)?;
    let mut verified = Sha256::new();
    loop {
        let n = copy.read(&mut buf).map_err(|_| STORAGE)?;
        if n == 0 { break; }
        verified.update(&buf[..n]);
    }
    if digest.finalize() != verified.finalize() { return Err(STORAGE); }
    Ok(copy)
}

pub(super) fn launch(dir: &Path, current: &Build, release: &Release) -> Result<Child> {
    let _dirs = pin_dirs(dir)?;
    let exe = running()?;
    if root()?.join(EXE) != exe { return Err(LOCATION); }
    version_matches(&exe, current)?;
    inspect(dir, release)?;
    let child = dir.join(HELPER);
    let _image = copy_pinned(&exe, &child)?;
    handoff::spawn(&child)
}

fn parent_handle(pid: u32, exe: &Path) -> Result<OwnedHandle> {
    let mut server = 0;
    let mut buf = vec![0u16; 32768];
    let mut len = buf.len() as u32;
    // Only accept a pipe created by the still-running installed Lite.
    unsafe {
        if GetNamedPipeServerProcessId(io::stdin().as_raw_handle(), &mut server) == 0 || server != pid {
            return Err(LOCATION);
        }
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE, 0, pid);
        if handle.is_null() { return Err(LOCATION); }
        let process = OwnedHandle::from_raw_handle(handle);
        if QueryFullProcessImageNameW(handle, 0, buf.as_mut_ptr(), &mut len) == 0
            || path_of(Path::new(&OsString::from_wide(&buf[..len as usize])))? != exe
        {
            return Err(LOCATION);
        }
        Ok(process)
    }
}

pub(super) struct Prepared {
    parent: OwnedHandle,
    _dirs: Vec<File>,
    _installer: File,
    _uninstaller: File,
    base: PathBuf,
    old_version: String,
}

pub(super) fn prepare(dir: &Path, current: &Build, release: &Release, pid: u32) -> Result<Prepared> {
    let base = root()?;
    if running()? != dir.join(HELPER) || dir.parent() != Some(base.as_path()) { return Err(LOCATION); }
    let parent = parent_handle(pid, &base.join(EXE))?;
    let dirs = pin_dirs(dir)?;
    version_matches(&base.join(EXE), current)?;
    let installer = pin(&dir.join(PACKAGE))?;
    release.verify(&installer)?;
    let uninstaller = copy_pinned(&base.join("uninstall.exe"), &dir.join("previous-uninstall.exe"))?;
    let old_version = registry()?.get_value("DisplayVersion").map_err(|_| LOCATION)?;
    Ok(Prepared { parent, _dirs: dirs, _installer: installer, _uninstaller: uninstaller, base, old_version })
}

impl Prepared {
    pub fn wait_for_exit(&self) -> bool {
        unsafe { WaitForSingleObject(self.parent.as_raw_handle(), 60000) == WAIT_OBJECT_0 }
    }

    pub fn install(&mut self, dir: &Path, release: &Release) -> Result<()> {
        if self.base != root()? || !direct(dir) { return Err(LOCATION); }
        // NSIS writes these two paths. Reject links to a different installation.
        for name in [EXE, "uninstall.exe"] {
            drop(pin(&self.base.join(name))?);
        }
        // The pinned file and all ancestor handles stay open until NSIS exits.
        // /UPDATE skips uninstall, /S suppresses the wizard. /R is deliberately
        // omitted: only the supervisor reopens after checking the installed image.
        // NSIS requires /D= last, raw and unquoted even with spaces. No shell.
        let mut destination = OsString::from("/D=");
        destination.push(self.base.as_os_str());
        let status = Command::new(dir.join(PACKAGE))
            .args(["/S", "/UPDATE"]).raw_arg(destination)
            .current_dir(dir).status().map_err(|_| FAILED)?;
        if !status.success() || version_matches(&self.base.join(EXE), &release.build).is_err() {
            self.rollback(dir)?;
            return Err(FAILED);
        }
        Ok(())
    }

    pub fn rollback(&self, dir: &Path) -> Result<()> {
        // The running helper is an exact copy of the original Lite binary.
        for (from, name) in [(HELPER, EXE), ("previous-uninstall.exe", "uninstall.exe")] {
            let temp = dir.join("restore.exe");
            drop(copy_pinned(&dir.join(from), &temp)?);
            fs::rename(temp, self.base.join(name)).map_err(|_| STORAGE)?;
        }
        if let Ok(key) = RegKey::predef(HKEY_CURRENT_USER).open_subkey_with_flags(KEY, KEY_SET_VALUE | KEY_WOW64_64KEY) {
            let _ = key.set_value("DisplayVersion", &self.old_version);
        }
        Ok(())
    }

    pub fn reopen(&self, build: &Build) -> Result<Child> {
        let exe = self.base.join(EXE);
        let _image = pin(&exe)?;
        version_matches(&exe, build)?;
        Command::new(exe).current_dir(&self.base)
            .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null())
            .spawn().map_err(|_| FAILED)
    }
}
