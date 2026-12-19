use std::{fs::File, io::{Read, Write}, path::Path, time::Duration};

use reqwest::{redirect::Policy, Client, StatusCode, Url};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

use super::{Build, Result, Updater, STORAGE};

const LATEST: &str = "https://api.github.com/repos/buyun00/Summon-Bot/releases/latest";
const BASE: &str = "https://github.com/buyun00/Summon-Bot/releases/download";
const NETWORK: &str = "无法连接 GitHub 或请求超时，请检查网络和代理后重试。";
const RATE: &str = "GitHub 暂时限制访问，请稍后重试或检查代理。";
const INVALID: &str = "正式发行、Lite 清单与本机平台不匹配，已停止更新。请稍后重新检查。";
const UNTRUSTED: &str = "GitHub 正式资产缺少可信校验信息或内容已变化，已阻止安装。请重新检查。";

#[cfg(all(windows, target_arch = "x86_64"))]
const TARGET: (&str, &str, &str) = ("windows", "x64-lite", "win-x64.exe");
#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
const TARGET: (&str, &str, &str) = ("macos", "arm64-lite", "mac-arm64.dmg");

#[derive(Clone, Serialize, Deserialize, PartialEq)]
pub(super) struct Release {
    pub build: Build,
    pub size: u64,
    digest: String,
    release_id: u64,
    asset_id: u64,
}

impl Release {
    fn name(&self) -> String {
        format!("Summon-Bot-Lite-{}-{}-{}", self.build.version, self.build.build_number, TARGET.2)
    }

    fn url(&self) -> String {
        format!("{BASE}/client-v{}/{}", self.build.version, self.name())
    }

    pub fn verify(&self, mut file: &File) -> Result<()> {
        let mut hasher = Sha256::new();
        let mut buf = [0; 65536];
        let mut size = 0;
        loop {
            let n = file.read(&mut buf).map_err(|_| STORAGE)?;
            if n == 0 { break; }
            size += n as u64;
            if size > self.size { return Err(UNTRUSTED); }
            hasher.update(&buf[..n]);
        }
        if size != self.size || checksum(hasher) != self.digest { return Err(UNTRUSTED); }
        Ok(())
    }
}

fn checksum(hasher: Sha256) -> String {
    use std::fmt::Write;
    let mut text = String::from("sha256:");
    for byte in hasher.finalize() {
        let _ = write!(text, "{byte:02x}");
    }
    text
}

fn asset<'a>(release: &'a Value, name: &str, url: &str, maximum: u64) -> Result<(&'a str, u64, u64)> {
    let mut matches = release["assets"].as_array().ok_or(INVALID)?.iter().filter(|a| a["name"] == name);
    let item = matches.next().ok_or(INVALID)?;
    if matches.next().is_some() || item["state"] != "uploaded" || item["browser_download_url"] != url {
        return Err(INVALID);
    }
    let size = item["size"].as_u64().filter(|v| (1..=maximum).contains(v)).ok_or(INVALID)?;
    let digest = item["digest"].as_str().ok_or(UNTRUSTED)?;
    if !digest.strip_prefix("sha256:").is_some_and(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())) {
        return Err(UNTRUSTED);
    }
    Ok((digest, size, item["id"].as_u64().ok_or(INVALID)?))
}

fn client() -> Result<Client> {
    Client::builder()
        .user_agent("Summon-Bot-Lite")
        .https_only(true)
        .referer(false)
        .redirect(Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .read_timeout(Duration::from_secs(25))
        .build().map_err(|_| NETWORK)
}

// The only redirect from a versioned GitHub asset is to GitHub's signed HTTPS
// object URL. Never follow an API redirect or expose a signed URL in errors.
async fn fetch(client: &Client, url: &str, limit: u64, mut output: impl Write, progress: Option<&Updater>) -> Result<(String, u64)> {
    let mut res = client.get(url).send().await.map_err(|_| NETWORK)?;
    if url != LATEST && matches!(res.status().as_u16(), 301 | 302 | 303 | 307 | 308) {
        let dest = res.headers().get("location").and_then(|v| v.to_str().ok())
            .and_then(|s| Url::parse(s).ok()).ok_or(UNTRUSTED)?;
        if dest.scheme() != "https" || dest.host_str() != Some("release-assets.githubusercontent.com")
            || dest.port().is_some() || !dest.username().is_empty() || dest.password().is_some()
            || dest.fragment().is_some() || !dest.path().starts_with("/github-production-release-asset/")
        {
            return Err(UNTRUSTED);
        }
        res = client.get(dest).send().await.map_err(|_| NETWORK)?;
    }
    match res.status() {
        StatusCode::OK => {}
        StatusCode::FORBIDDEN | StatusCode::TOO_MANY_REQUESTS => return Err(RATE),
        status if status.is_redirection() => return Err(UNTRUSTED),
        _ => return Err(NETWORK),
    }
    if res.content_length().is_some_and(|n| n > limit) { return Err(UNTRUSTED); }
    let mut size = 0;
    let mut hasher = Sha256::new();
    while let Some(chunk) = res.chunk().await.map_err(|_| NETWORK)? {
        size += chunk.len() as u64;
        if size > limit { return Err(UNTRUSTED); }
        output.write_all(&chunk).map_err(|_| STORAGE)?;
        hasher.update(&chunk);
        if let Some(task) = progress { task.progress(size); }
    }
    Ok((checksum(hasher), size))
}

async fn latest(client: &Client) -> Result<Release> {
    let mut json = Vec::new();
    fetch(client, LATEST, 2 * 1024 * 1024, &mut json, None).await?;
    let metadata: Value = serde_json::from_slice(&json).map_err(|_| INVALID)?;
    let tag = metadata["tag_name"].as_str().ok_or(INVALID)?;
    let version = tag.strip_prefix("client-v").ok_or(INVALID)?;
    if metadata["draft"] != false || metadata["prerelease"] != false
        || !metadata["published_at"].is_string() || !Build::valid_version(version)
    {
        return Err(INVALID);
    }

    let (platform, arch, _) = TARGET;
    let manifest = format!("latest-{platform}-{arch}.json");
    let url = format!("{BASE}/{tag}/{manifest}");
    let (digest, size, _) = asset(&metadata, &manifest, &url, 1024 * 1024)?;
    json.clear();
    let (actual, bytes) = fetch(client, &url, size, &mut json, None).await?;
    if actual != digest || bytes != size { return Err(UNTRUSTED); }
    let info: Value = serde_json::from_slice(&json).map_err(|_| INVALID)?;
    let build: Build = serde_json::from_slice(&json).map_err(|_| INVALID)?;
    if !build.valid() || build.version != version || info["platform"] != platform || info["arch"] != arch
        || info["source"] != "github" || info["updateMode"] != "automatic"
        || !info["sourceCommit"].is_string() || info["sourceCommit"] != metadata["target_commitish"]
    {
        return Err(INVALID);
    }

    let mut release = Release {
        build, size: 0, digest: String::new(), asset_id: 0,
        release_id: metadata["id"].as_u64().ok_or(INVALID)?,
    };
    let name = release.name();
    let url = release.url();
    let (digest, size, id) = asset(&metadata, &name, &url, 256 * 1024 * 1024)?;
    let files = info["files"].as_array().ok_or(INVALID)?;
    if info["mainFile"] != name || info["downloadUrl"] != url || files.len() != 1
        || files[0]["name"] != name || files[0]["url"] != url || files[0]["size"] != size
    {
        return Err(INVALID);
    }
    release.digest = digest.to_owned();
    release.size = size;
    release.asset_id = id;
    Ok(release)
}

pub(super) async fn check() -> Result<Release> {
    let client = client()?;
    for attempt in 0..2 {
        let result = tokio::time::timeout(Duration::from_secs(35), latest(&client)).await.unwrap_or(Err(NETWORK));
        if attempt == 0 && matches!(result, Err(NETWORK)) {
            tokio::time::sleep(Duration::from_secs(1)).await;
        } else { return result; }
    }
    Err(NETWORK)
}

pub(super) async fn download(release: &Release, path: &Path, updater: &Updater) -> Result<()> {
    let client = client()?;
    let mut output = File::create_new(path).map_err(|_| STORAGE)?;
    for attempt in 0..2 {
        updater.progress(0);
        let result = tokio::time::timeout(Duration::from_secs(600),
            fetch(&client, &release.url(), release.size, &mut output, Some(updater))
        ).await.unwrap_or(Err(NETWORK));
        match result {
            Ok((digest, size)) if digest == release.digest && size == release.size => {
                return output.sync_all().map_err(|_| STORAGE);
            }
            Err(NETWORK) if attempt == 0 => {
                use std::io::Seek;
                output.set_len(0).and_then(|_| output.rewind()).map_err(|_| STORAGE)?;
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
            Err(error) => return Err(error),
            Ok(_) => return Err(UNTRUSTED),
        }
    }
    Err(NETWORK)
}
