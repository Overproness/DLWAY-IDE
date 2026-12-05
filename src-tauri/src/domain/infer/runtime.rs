//! ONNX Runtime as DLWAY manages it: the shared library from Microsoft's own PyPI wheel (pinned by SHA-256), kept in
//! `<DLWAY home>/runtime/onnxruntime-<version>/` with its licence files, loaded once per process.
//!
//! Windows uses the DirectML build (`onnxruntime-directml`), which also has the CPU provider: one download serves any
//! DirectX 12 GPU (NVIDIA, AMD, Intel) and the CPU. Linux uses the CPU build. ONNX Runtime is MIT-licensed; DirectML's
//! redistributable licence comes with the wheel (`ThirdPartyNotices.txt`).

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use crate::domain::pyenv::uv::{extract_from_archive, fetch_checked, install_file, Download};

/// The ONNX Runtime release DLWAY uses. `ort` is built for its C API (feature `api-24`).
pub const ORT_VERSION: &str = "1.24.4";

struct Wheel {
    url: &'static str,
    sha256: &'static str,
    /// The shared library `ort` loads, then the files it needs beside it.
    files: &'static [&'static str],
    /// What the download provides, for the settings and messages.
    kind: &'static str,
}

fn wheel() -> Result<Wheel, String> {
    if cfg!(all(windows, target_arch = "x86_64")) {
        Ok(Wheel {
            url: "https://files.pythonhosted.org/packages/be/90/99566dc6398028e7691a5b12720fd85f757a0901818b84599d28abb3f085/onnxruntime_directml-1.24.4-cp311-cp311-win_amd64.whl",
            sha256: "96642a787e5a6f33bf043521c0f06eb1eb663f6b830e5862a2026d03f9c90543",
            files: &["onnxruntime.dll", "onnxruntime_providers_shared.dll", "DirectML.dll"],
            kind: "DirectML (any DirectX 12 GPU) and CPU",
        })
    } else if cfg!(all(target_os = "linux", target_arch = "x86_64")) {
        Ok(Wheel {
            url: "https://files.pythonhosted.org/packages/d5/b6/7a4df417cdd01e8f067a509e123ac8b31af450a719fa7ed81787dd6057ec/onnxruntime-1.24.4-cp311-cp311-manylinux_2_27_x86_64.manylinux_2_28_x86_64.whl",
            sha256: "e54ad52e61d2d4618dcff8fa1480ac66b24ee2eab73331322db1049f11ccf330",
            files: &["libonnxruntime.so.1.24.4", "libonnxruntime_providers_shared.so"],
            kind: "CPU",
        })
    } else {
        Err("Running ONNX models natively is not available on this computer yet.".to_string())
    }
}

pub fn runtime_dir(home: &Path) -> PathBuf {
    home.join("runtime").join(format!("onnxruntime-{ORT_VERSION}"))
}

/// The shared library, when it has been downloaded.
pub fn library(home: &Path) -> Option<PathBuf> {
    let wheel = wheel().ok()?;
    let wanted = wheel.files.iter().map(|f| runtime_dir(home).join(f));
    let all: Vec<PathBuf> = wanted.collect();
    all.iter().all(|p| p.is_file()).then(|| all[0].clone())
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeStatus {
    pub available: bool,
    pub installed: bool,
    pub version: &'static str,
    pub kind: Option<&'static str>,
    pub path: Option<String>,
    pub loaded: bool,
}

pub fn status(home: &Path) -> RuntimeStatus {
    let wheel = wheel().ok();
    let path = library(home);
    RuntimeStatus {
        available: wheel.is_some(),
        installed: path.is_some(),
        version: ORT_VERSION,
        kind: wheel.map(|w| w.kind),
        path: path.map(|p| p.display().to_string()),
        loaded: matches!(*lock(), Some(Ok(_))),
    }
}

/// Downloads ONNX Runtime once (about 25 MB on Windows) unless it is there.
pub async fn ensure(home: &Path, report: &(dyn Fn(&str) + Send + Sync)) -> Result<PathBuf, String> {
    if let Some(found) = library(home) {
        return Ok(found);
    }
    let wheel = wheel()?;
    report("Getting ONNX Runtime, once");
    let archive = fetch_checked(&Download { url: wheel.url.to_string(), sha256: wheel.sha256 }, "ONNX Runtime", report).await?;
    let dir = runtime_dir(home);
    // The library last, so a half-finished download never looks complete.
    for name in wheel.files.iter().skip(1).chain(wheel.files.iter().take(1)) {
        install_file(&dir.join(name), &extract_from_archive(&archive, true, name)?)?;
    }
    for name in ["LICENSE", "ThirdPartyNotices.txt"] {
        if let Ok(bytes) = extract_from_archive(&archive, true, name) {
            let _ = install_file(&dir.join(name), &bytes);
        }
    }
    library(home).ok_or_else(|| "ONNX Runtime was downloaded but is not complete.".to_string())
}

static LOADED: Mutex<Option<Result<PathBuf, String>>> = Mutex::new(None);

fn lock() -> std::sync::MutexGuard<'static, Option<Result<PathBuf, String>>> {
    LOADED.lock().unwrap_or_else(|p| p.into_inner())
}

/// Loads the library into this process (once; ONNX Runtime cannot be swapped while the app runs).
pub fn load(library: &Path) -> Result<(), String> {
    let mut slot = lock();
    if let Some(outcome) = slot.as_ref() {
        return outcome.clone().map(|_| ());
    }
    let outcome = match ort::init_from(library) {
        Ok(builder) => {
            builder.with_name("dlway").commit();
            Ok(library.to_path_buf())
        }
        Err(error) => Err(format!("ONNX Runtime could not be loaded from {}: {error}", library.display())),
    };
    *slot = Some(outcome.clone());
    outcome.map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_download_is_pinned_and_the_library_comes_first() {
        if let Ok(wheel) = wheel() {
            assert_eq!(wheel.sha256.len(), 64);
            assert!(wheel.url.starts_with("https://files.pythonhosted.org/"));
            assert!(wheel.url.contains(ORT_VERSION));
            assert!(wheel.files[0].contains("onnxruntime"));
        }
        let home = std::env::temp_dir().join(format!("dlway-ort-{}", uuid::Uuid::new_v4()));
        assert!(library(&home).is_none());
        assert!(!status(&home).installed);
    }
}
