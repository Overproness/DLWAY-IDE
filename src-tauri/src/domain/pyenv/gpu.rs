//! The NVIDIA GPU, read from `nvidia-smi` (installed with the driver; nothing else is needed).

use std::path::PathBuf;
use std::process::Command;

use super::parse::{nvidia_smi_cuda_version, nvidia_smi_query, Gpu};
use crate::infrastructure::process_ext::CommandExtHidden;

fn nvidia_smi() -> Option<PathBuf> {
    if let Ok(found) = which::which("nvidia-smi") {
        return Some(found);
    }
    let fixed: &[&str] = if cfg!(windows) {
        &["C:\\Windows\\System32\\nvidia-smi.exe", "C:\\Program Files\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe"]
    } else {
        &["/usr/bin/nvidia-smi", "/usr/local/nvidia/bin/nvidia-smi"]
    };
    fixed.iter().map(PathBuf::from).find(|p| p.is_file())
}

fn run(program: &PathBuf, args: &[&str]) -> Option<String> {
    let output = Command::new(program).args(args).hidden().output().ok()?;
    output.status.success().then(|| String::from_utf8_lossy(&output.stdout).into_owned())
}

/// The first NVIDIA GPU with its driver, supported CUDA version, load and memory; `None` when there is no NVIDIA driver.
pub fn info() -> Option<Gpu> {
    let smi = nvidia_smi()?;
    let mut gpu = nvidia_smi_query(&run(&smi, &["--query-gpu=name,driver_version,utilization.gpu,memory.used,memory.total", "--format=csv,noheader,nounits"])?)?;
    gpu.cuda = run(&smi, &[]).and_then(|text| nvidia_smi_cuda_version(&text));
    Some(gpu)
}

/// An AMD Radeon GPU's name, for PyTorch's ROCm build (docs/native-port/02 N-6: what the old PyTorch ML Studio offered).
/// Windows: the display adapters Windows lists; Linux: `rocm-smi` when ROCm is installed, else a display device whose
/// vendor is AMD (0x1002). `None` when there is none.
pub fn amd() -> Option<String> {
    if cfg!(windows) {
        let output = Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", "(Get-CimInstance Win32_VideoController).Name"])
            .hidden()
            .output()
            .ok()?;
        return amd_name(&String::from_utf8_lossy(&output.stdout));
    }
    if let Some(text) = which::which("rocm-smi").ok().and_then(|smi| run(&smi, &["--showproductname"])) {
        if let Some(name) = text.lines().find_map(|line| line.split_once("Card Series:").map(|(_, n)| n.trim().to_string())).filter(|n| !n.is_empty()) {
            return Some(name);
        }
    }
    let cards = std::fs::read_dir("/sys/class/drm").ok()?;
    cards
        .flatten()
        .any(|card| std::fs::read_to_string(card.path().join("device/vendor")).map(|v| v.trim() == "0x1002").unwrap_or(false))
        .then(|| "AMD Radeon GPU".to_string())
}

/// The first AMD Radeon among display adapter names, one per line (integrated "AMD Radeon(TM) Graphics" counts: ROCm
/// decides what it supports).
pub fn amd_name(adapters: &str) -> Option<String> {
    adapters.lines().map(str::trim).find(|line| {
        let lower = line.to_lowercase();
        lower.contains("radeon") || lower.starts_with("amd ")
    }).map(str::to_string)
}

#[cfg(test)]
mod tests {
    use super::amd_name;

    #[test]
    fn finds_the_amd_adapter_among_others() {
        assert_eq!(amd_name("Intel(R) UHD Graphics\r\nAMD Radeon RX 7900 XTX\r\n").as_deref(), Some("AMD Radeon RX 7900 XTX"));
        assert_eq!(amd_name("NVIDIA GeForce RTX 3050 Laptop GPU\nIntel(R) Iris(R) Xe Graphics\n"), None);
        assert_eq!(amd_name("").as_deref(), None);
    }
}
