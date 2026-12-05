//! The tools DLWAY downloads on first use into `~/.dlway/tools/`: uv (Python builds, environments,
//! packages) and micromamba (conda environments). Pinned versions, checked against a SHA-256 written
//! here, so a changed download is refused.

use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

use futures::StreamExt;
use sha2::{Digest, Sha256};

pub const UV_VERSION: &str = "0.13.12";
pub const MICROMAMBA_VERSION: &str = "2.10.0-0";

pub(crate) struct Download {
    pub(crate) url: String,
    pub(crate) sha256: &'static str,
}

fn uv_download() -> Result<Download, String> {
    let (file, sha256) = if cfg!(all(windows, target_arch = "x86_64")) {
        ("uv-x86_64-pc-windows-msvc.zip", "12c4aa5774d2924cbc8b9b7a6b351951f9dfc5d7f11995742ed558434114bd1d")
    } else if cfg!(all(windows, target_arch = "aarch64")) {
        ("uv-aarch64-pc-windows-msvc.zip", "7c824762c7e6b38f30b3284876b58aa891373e67b759f9b70e0dfc2b4d2e2765")
    } else if cfg!(all(target_os = "linux", target_arch = "x86_64")) {
        ("uv-x86_64-unknown-linux-gnu.tar.gz", "0bc2e0afabc7791518b20545e54bc5dec8c401b4063ce4b5060133a73210f8ee")
    } else if cfg!(all(target_os = "linux", target_arch = "aarch64")) {
        ("uv-aarch64-unknown-linux-gnu.tar.gz", "33566e9a9736a658745e843cae59e9d749c46b370ec1a96394a1bbae4cfc64bc")
    } else {
        return Err("DLWAY does not have a Python manager for this system yet.".to_string());
    };
    Ok(Download { url: format!("https://github.com/astral-sh/uv/releases/download/{UV_VERSION}/{file}"), sha256 })
}

fn micromamba_download() -> Result<Download, String> {
    let (file, sha256) = if cfg!(all(windows, target_arch = "x86_64")) {
        ("micromamba-win-64", "f8b4284bd4eb1134122eaf93b3ea6c7be567e596de5829e1a6f478e34e41974a")
    } else if cfg!(all(target_os = "linux", target_arch = "x86_64")) {
        ("micromamba-linux-64", "701f39c06f8e6a670a0e186c8479b9e5c0502a2f0cda6cef65d83bdd2875e8bd")
    } else {
        return Err("DLWAY cannot download conda tools for this system yet. Install conda yourself and DLWAY will use it.".to_string());
    };
    Ok(Download { url: format!("https://github.com/mamba-org/micromamba-releases/releases/download/{MICROMAMBA_VERSION}/{file}"), sha256 })
}

fn exe_name(base: &str) -> String {
    if cfg!(windows) {
        format!("{base}.exe")
    } else {
        base.to_string()
    }
}

pub fn managed_uv(home: &Path) -> PathBuf {
    home.join("tools").join("uv").join(UV_VERSION).join(exe_name("uv"))
}

pub fn managed_micromamba(home: &Path) -> PathBuf {
    home.join("tools").join("micromamba").join(MICROMAMBA_VERSION).join(exe_name("micromamba"))
}

/// uv as DLWAY manages it, or one already on `PATH`.
pub fn find_uv(home: &Path) -> Option<PathBuf> {
    let managed = managed_uv(home);
    if managed.is_file() {
        return Some(managed);
    }
    which::which("uv").ok()
}

pub fn find_micromamba(home: &Path) -> Option<PathBuf> {
    let managed = managed_micromamba(home);
    if managed.is_file() {
        return Some(managed);
    }
    which::which("micromamba").ok()
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Downloads a file into memory, reporting megabytes as it goes, and checks its SHA-256.
pub(crate) async fn fetch_checked(download: &Download, what: &str, status: &(dyn Fn(&str) + Send + Sync)) -> Result<Vec<u8>, String> {
    let client = reqwest::Client::builder().user_agent("DLWAY").connect_timeout(std::time::Duration::from_secs(20)).timeout(std::time::Duration::from_secs(600)).build().map_err(|e| e.to_string())?;
    let response = client.get(&download.url).send().await.map_err(|e| format!("Downloading {what} failed: no network? ({})", e.without_url()))?;
    if !response.status().is_success() {
        return Err(format!("Downloading {what} failed: the server answered {}.", response.status().as_u16()));
    }
    let total = response.content_length();
    let mut bytes: Vec<u8> = Vec::with_capacity(total.unwrap_or(0) as usize);
    let mut stream = response.bytes_stream();
    let mut next_report = 0u64;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| format!("Downloading {what} failed: {}", e.without_url()))?;
        bytes.extend_from_slice(&chunk);
        if bytes.len() as u64 >= next_report {
            let done = bytes.len() as f64 / 1_048_576.0;
            status(&match total {
                Some(t) => format!("Downloading {what}: {done:.0} of {:.0} MB", t as f64 / 1_048_576.0),
                None => format!("Downloading {what}: {done:.0} MB"),
            });
            next_report = bytes.len() as u64 + 4_000_000;
        }
    }
    let actual = hex(&Sha256::digest(&bytes));
    if actual != download.sha256 {
        return Err(format!("The downloaded {what} does not match the expected checksum, so it was not used."));
    }
    Ok(bytes)
}

fn make_executable(path: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(meta) = fs::metadata(path) {
            let mut permissions = meta.permissions();
            permissions.set_mode(0o755);
            let _ = fs::set_permissions(path, permissions);
        }
    }
    #[cfg(not(unix))]
    let _ = path;
}

/// Writes `bytes` to `target` through a temporary file, so a half-written tool is never left in place.
pub(crate) fn install_file(target: &Path, bytes: &[u8]) -> Result<(), String> {
    let dir = target.parent().ok_or("The tools folder is invalid.")?;
    fs::create_dir_all(dir).map_err(|e| format!("The tools folder could not be made: {e}"))?;
    let temp = target.with_extension("download");
    fs::write(&temp, bytes).map_err(|e| format!("The tool could not be saved: {e}"))?;
    make_executable(&temp);
    fs::rename(&temp, target).map_err(|e| format!("The tool could not be saved: {e}"))
}

/// The file called `name` inside a .zip or .tar.gz archive, wherever it sits.
pub fn extract_from_archive(archive: &[u8], is_zip: bool, name: &str) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    if is_zip {
        let mut zip = zip::ZipArchive::new(std::io::Cursor::new(archive)).map_err(|e| format!("The download is not a valid archive: {e}"))?;
        for i in 0..zip.len() {
            let mut file = zip.by_index(i).map_err(|e| e.to_string())?;
            if file.is_file() && Path::new(file.name()).file_name().map(|n| n == name).unwrap_or(false) {
                file.read_to_end(&mut out).map_err(|e| e.to_string())?;
                return Ok(out);
            }
        }
    } else {
        let mut tar = tar::Archive::new(flate2::read::GzDecoder::new(archive));
        for entry in tar.entries().map_err(|e| format!("The download is not a valid archive: {e}"))? {
            let mut entry = entry.map_err(|e| e.to_string())?;
            let matches = entry.header().entry_type().is_file() && entry.path().ok().and_then(|p| p.file_name().map(|n| n == name)).unwrap_or(false);
            if matches {
                entry.read_to_end(&mut out).map_err(|e| e.to_string())?;
                return Ok(out);
            }
        }
    }
    Err(format!("{name} was not in the download."))
}

/// uv, downloaded once into `~/.dlway/tools/uv/<version>/` when there is neither that nor one on `PATH`.
pub async fn ensure_uv(home: &Path, status: &(dyn Fn(&str) + Send + Sync)) -> Result<PathBuf, String> {
    if let Some(found) = find_uv(home) {
        return Ok(found);
    }
    let download = uv_download()?;
    status("Getting DLWAY's Python manager (uv), once");
    let archive = fetch_checked(&download, "the Python manager", status).await?;
    let exe = extract_from_archive(&archive, download.url.ends_with(".zip"), &exe_name("uv"))?;
    let target = managed_uv(home);
    install_file(&target, &exe)?;
    Ok(target)
}

/// micromamba, for conda environments when the person has no conda.
pub async fn ensure_micromamba(home: &Path, status: &(dyn Fn(&str) + Send + Sync)) -> Result<PathBuf, String> {
    if let Some(found) = find_micromamba(home) {
        return Ok(found);
    }
    let download = micromamba_download()?;
    status("Getting the conda tool (micromamba), once");
    let exe = fetch_checked(&download, "the conda tool", status).await?;
    let target = managed_micromamba(home);
    install_file(&target, &exe)?;
    Ok(target)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn extracts_a_file_from_a_zip_and_a_tar_gz() {
        let mut zip_bytes = Vec::new();
        {
            let mut writer = zip::ZipWriter::new(std::io::Cursor::new(&mut zip_bytes));
            let options = zip::write::FileOptions::default();
            writer.start_file("uvx.exe", options).unwrap();
            writer.write_all(b"other").unwrap();
            writer.start_file("uv.exe", options).unwrap();
            writer.write_all(b"the tool").unwrap();
            writer.finish().unwrap();
        }
        assert_eq!(extract_from_archive(&zip_bytes, true, "uv.exe").unwrap(), b"the tool");
        assert!(extract_from_archive(&zip_bytes, true, "missing.exe").is_err());

        let mut tar_bytes = Vec::new();
        {
            let encoder = flate2::write::GzEncoder::new(&mut tar_bytes, flate2::Compression::fast());
            let mut builder = tar::Builder::new(encoder);
            let content = b"linux tool";
            let mut header = tar::Header::new_gnu();
            header.set_size(content.len() as u64);
            header.set_mode(0o755);
            header.set_cksum();
            builder.append_data(&mut header, "uv-x86_64-unknown-linux-gnu/uv", &content[..]).unwrap();
            builder.into_inner().unwrap().finish().unwrap();
        }
        assert_eq!(extract_from_archive(&tar_bytes, false, "uv").unwrap(), b"linux tool");
    }

    #[test]
    fn this_system_has_a_pinned_uv_download() {
        if cfg!(any(all(windows, any(target_arch = "x86_64", target_arch = "aarch64")), all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))) {
            let download = uv_download().unwrap();
            assert!(download.url.contains(UV_VERSION));
            assert_eq!(download.sha256.len(), 64);
        }
    }

    /// Downloads uv for real and checks the pinned checksum; run with `cargo test -- --ignored` when online.
    #[tokio::test]
    #[ignore]
    async fn the_pinned_uv_download_matches_its_checksum() {
        let home = std::env::temp_dir().join(format!("dlway-uv-real-{}", uuid::Uuid::new_v4()));
        let path = ensure_uv(&home, &|_| {}).await.unwrap();
        let output = std::process::Command::new(&path).arg("--version").output().unwrap();
        assert!(String::from_utf8_lossy(&output.stdout).contains(UV_VERSION));
    }
}
