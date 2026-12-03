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
