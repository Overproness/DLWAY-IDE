//! The hardware acceleration setting (docs/native-port/12): how DLWAY uses this computer's GPU, and what it found.
//!
//! The choice is about the computer, not a project, so it lives in the app's own data
//! (`<DLWAY home>/hardware.json`). Training reads it (`training_device`); inference and analytics will as their GPU
//! paths land (plans 05 and 08).

use std::path::Path;

use serde::{Deserialize, Serialize};

use super::parse::Gpu;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "kebab-case")]
pub enum Acceleration {
    /// Use the GPU where it is faster and available.
    #[default]
    Auto,
    /// As Automatic, and use the GPU for every operation that has a GPU path.
    PreferGpu,
    /// Never use the GPU.
    CpuOnly,
}

#[derive(Serialize, Deserialize, Default)]
struct HardwareFile {
    #[serde(default)]
    acceleration: Acceleration,
}

fn file(home: &Path) -> std::path::PathBuf {
    home.join("hardware.json")
}

pub fn read_choice(home: &Path) -> Acceleration {
    std::fs::read_to_string(file(home)).ok().and_then(|text| serde_json::from_str::<HardwareFile>(&text).ok()).map(|f| f.acceleration).unwrap_or_default()
}

pub fn write_choice(home: &Path, choice: Acceleration) -> Result<(), String> {
    std::fs::create_dir_all(home).map_err(|e| format!("Could not save the setting: {e}"))?;
    let text = serde_json::to_string_pretty(&HardwareFile { acceleration: choice }).map_err(|e| e.to_string())?;
    std::fs::write(file(home), text).map_err(|e| format!("Could not save the setting: {e}"))
}

/// What PyTorch in the project's Python reports.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct TorchProbe {
    pub python: String,
    /// None when PyTorch is not installed.
    pub torch: Option<String>,
    /// The CUDA version the PyTorch build was made for (None for a CPU build).
    pub cuda_build: Option<String>,
    pub cuda_available: bool,
    pub mps_available: bool,
    pub device_name: Option<String>,
}

/// What the Settings page shows and what each part will use.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AccelStatus {
    pub choice: Acceleration,
    pub gpu: Option<Gpu>,
    pub cpu_threads: usize,
    /// None when the project has no Python set up (or it could not be asked).
    pub python: Option<TorchProbe>,
    /// "cuda", "mps" or "cpu": what a training run will use.
    pub training_device: String,
    pub training: String,
    pub analytics: String,
    pub inference: String,
    /// Something the person can do, in a sentence; None when everything is in order.
    pub advice: Option<String>,
}

/// The device a training run uses, from the choice and what PyTorch can see.
pub fn training_device(choice: Acceleration, probe: Option<&TorchProbe>) -> &'static str {
    if choice == Acceleration::CpuOnly {
        return "cpu";
    }
    match probe {
        Some(p) if p.cuda_available => "cuda",
        Some(p) if p.mps_available => "mps",
        _ => "cpu",
    }
}

pub fn status(choice: Acceleration, gpu: Option<Gpu>, probe: Option<TorchProbe>, cpu_threads: usize) -> AccelStatus {
    let device = training_device(choice, probe.as_ref());
    let cpu = format!("CPU, {cpu_threads} threads");
    let training = match device {
        "cuda" => {
            let name = probe.as_ref().and_then(|p| p.device_name.clone()).or_else(|| gpu.as_ref().map(|g| g.name.clone())).unwrap_or_else(|| "GPU".into());
            let cuda = probe.as_ref().and_then(|p| p.cuda_build.clone()).map(|v| format!(" (CUDA {v})")).unwrap_or_default();
            format!("{name}{cuda}")
        }
        "mps" => "Apple GPU (Metal)".to_string(),
        _ => match &probe {
            None => "CPU (no Python set up for this project)".to_string(),
            Some(p) if p.torch.is_none() => "CPU (PyTorch is not installed)".to_string(),
            _ if choice == Acceleration::CpuOnly => "CPU (GPU turned off)".to_string(),
            _ => "CPU".to_string(),
        },
    };
    let advice = if choice == Acceleration::CpuOnly {
        None
    } else {
        match (&gpu, &probe) {
            (Some(g), Some(p)) if p.torch.is_some() && !p.cuda_available => Some(format!(
                "{} is there, but the PyTorch in {} is a CPU build. Install the CUDA build of PyTorch in this environment (about 2.5 GB), or choose an environment that has it.",
                g.name, p.python
            )),
            (Some(_), Some(p)) if p.torch.is_none() => Some("PyTorch is not installed in this project's Python. Install it from the Python view to train on the GPU.".to_string()),
            (Some(_), None) => Some("Set up Python for this project to train on the GPU.".to_string()),
            _ => None,
        }
    };
    AccelStatus {
        choice,
        gpu,
        cpu_threads,
        python: probe,
        training_device: device.to_string(),
        training,
        // Plan 05: Rust with all cores; GPU paths come with PyTorch for the listed operations.
        analytics: cpu.clone(),
        // Plan 08: ONNX Runtime, on any DirectX 12 GPU through DirectML on Windows.
        inference: if choice == Acceleration::CpuOnly || !cfg!(windows) { cpu } else { "GPU through DirectML (ONNX Runtime), the CPU when there is none".to_string() },
        advice,
    }
}

/// The Python that asks PyTorch what it sees; prints one JSON line.
pub const TORCH_PROBE: &str = r#"
import json, sys
out = {"python": sys.executable, "torch": None, "cudaBuild": None, "cudaAvailable": False, "mpsAvailable": False, "deviceName": None}
try:
    import torch
    out["torch"] = torch.__version__
    out["cudaBuild"] = torch.version.cuda
    out["cudaAvailable"] = bool(torch.cuda.is_available())
    if out["cudaAvailable"]:
        out["deviceName"] = torch.cuda.get_device_name(0)
    mps = getattr(torch.backends, "mps", None)
    out["mpsAvailable"] = bool(mps and mps.is_available())
except Exception:
    pass
print(json.dumps(out))
"#;

pub fn parse_probe(stdout: &str) -> Option<TorchProbe> {
    stdout.lines().rev().find(|l| l.trim_start().starts_with('{')).and_then(|line| serde_json::from_str(line.trim()).ok())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rtx() -> Gpu {
        Gpu { name: "NVIDIA GeForce RTX 3050".into(), driver: "560.94".into(), cuda: Some("12.6".into()), utilization: None, memory_used_mb: None, memory_total_mb: Some(4096.0) }
    }

    fn probe(cuda: bool) -> TorchProbe {
        TorchProbe { python: "D:/p/.venv/python.exe".into(), torch: Some("2.5.1".into()), cuda_build: cuda.then(|| "12.4".into()), cuda_available: cuda, mps_available: false, device_name: cuda.then(|| "NVIDIA GeForce RTX 3050 Laptop GPU".into()) }
    }

    #[test]
    fn cuda_ready_trains_on_the_gpu_unless_cpu_only() {
        let ready = status(Acceleration::Auto, Some(rtx()), Some(probe(true)), 12);
        assert_eq!(ready.training_device, "cuda");
        assert_eq!(ready.training, "NVIDIA GeForce RTX 3050 Laptop GPU (CUDA 12.4)");
        assert!(ready.advice.is_none());
        let off = status(Acceleration::CpuOnly, Some(rtx()), Some(probe(true)), 12);
        assert_eq!(off.training_device, "cpu");
        assert_eq!(off.training, "CPU (GPU turned off)");
    }

    #[test]
    fn no_gpu_and_no_python_are_said_plainly() {
        let none = status(Acceleration::Auto, None, None, 8);
        assert_eq!(none.training_device, "cpu");
        assert_eq!(none.training, "CPU (no Python set up for this project)");
        assert_eq!(none.analytics, "CPU, 8 threads");
        assert!(none.advice.is_none());
        let no_python = status(Acceleration::Auto, Some(rtx()), None, 8);
        assert!(no_python.advice.unwrap().contains("Set up Python"));
    }

    #[test]
    fn a_cpu_build_of_torch_beside_a_gpu_gets_advice() {
        let cpu_build = status(Acceleration::PreferGpu, Some(rtx()), Some(probe(false)), 8);
        assert_eq!(cpu_build.training_device, "cpu");
        assert!(cpu_build.advice.unwrap().contains("CPU build"));
    }

    #[test]
    fn the_choice_is_kept_in_the_app_data() {
        let home = std::env::temp_dir().join(format!("dlway-accel-{}", uuid::Uuid::new_v4()));
        assert_eq!(read_choice(&home), Acceleration::Auto);
        write_choice(&home, Acceleration::CpuOnly).unwrap();
        assert_eq!(read_choice(&home), Acceleration::CpuOnly);
        assert_eq!(std::fs::read_to_string(home.join("hardware.json")).unwrap().contains("cpu-only"), true);
        let _ = std::fs::remove_dir_all(home);
    }

    #[test]
    fn reads_the_probe_after_other_output() {
        let parsed = parse_probe("some warning\n{\"python\":\"p\",\"torch\":\"2.1\",\"cudaBuild\":null,\"cudaAvailable\":false,\"mpsAvailable\":false,\"deviceName\":null}\n").unwrap();
        assert_eq!(parsed.torch.as_deref(), Some("2.1"));
        assert!(parse_probe("no json").is_none());
    }
}
