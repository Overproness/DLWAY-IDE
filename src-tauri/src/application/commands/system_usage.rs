//! What the computer is doing while a model trains, for the Model Builder's Monitor tab (src/studio/desktop/overrides/lib/studio/
//! systemUsage.ts): the whole machine's CPU and memory, DLWAY's own share, and each GPU's load and memory where its driver says.
//!
//! CPU load is the change since the last call, so the first call reads as 0 and the tab asks about once a second.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;
use sysinfo::{Pid, System};

#[derive(Serialize, Clone, Default)]
pub struct GpuUsage {
    pub name: String,
    /// Load, 0–100; absent when the driver does not report it (most integrated GPUs).
    pub load_percent: Option<f32>,
    pub memory_used_bytes: Option<u64>,
    pub memory_total_bytes: Option<u64>,
    /// Where the figures come from: "nvidia-smi", "amdgpu" or "name only".
    pub source: String,
}

#[derive(Serialize, Clone)]
pub struct SystemUsage {
    pub cpu_percent: f32,
    pub cpu_cores: usize,
    pub memory_used_bytes: u64,
    pub memory_total_bytes: u64,
    /// DLWAY and the processes it started (the web view, Python, language servers). On Linux the proportional share of each
    /// process (memory shared between them counted once); elsewhere their resident memory, at most what the machine uses.
    pub app_memory_bytes: Option<u64>,
    /// The same processes' CPU, as a share of the whole machine (0–100, like cpu_percent).
    pub app_cpu_percent: Option<f32>,
    pub gpus: Vec<GpuUsage>,
}

struct Sampler {
    system: System,
    gpus: Vec<GpuUsage>,
    gpus_at: Option<Instant>,
}

static SAMPLER: Mutex<Option<Sampler>> = Mutex::new(None);

/// GPUs are read at most every two seconds: nvidia-smi is a program of its own.
const GPU_EVERY: Duration = Duration::from_secs(2);

#[tauri::command]
pub async fn studio_system_usage() -> Result<SystemUsage, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut guard = SAMPLER.lock().map_err(|e| e.to_string())?;
        let sampler = guard.get_or_insert_with(|| {
            let mut system = System::new();
            system.refresh_cpu();
            Sampler { system, gpus: Vec::new(), gpus_at: None }
        });
        sampler.system.refresh_cpu();
        sampler.system.refresh_memory();
        sampler.system.refresh_processes();
        if sampler.gpus_at.map_or(true, |at| at.elapsed() >= GPU_EVERY) {
            sampler.gpus = read_gpus();
            sampler.gpus_at = Some(Instant::now());
        }
        let system = &sampler.system;
        let (app_memory, app_cpu) = app_usage(system);
        Ok(SystemUsage {
            cpu_percent: system.global_cpu_info().cpu_usage(),
            cpu_cores: system.cpus().len(),
            memory_used_bytes: system.total_memory().saturating_sub(system.available_memory()),
            memory_total_bytes: system.total_memory(),
            app_memory_bytes: Some(app_memory),
            app_cpu_percent: Some(app_cpu),
            gpus: sampler.gpus.clone(),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// DLWAY's process and everything it started: their memory (see SystemUsage::app_memory_bytes) and CPU share of the machine.
fn app_usage(system: &System) -> (u64, f32) {
    let root = Pid::from_u32(std::process::id());
    let processes = system.processes();
    let in_tree = |mut pid: Pid| {
        for _ in 0..64 {
            if pid == root {
                return true;
            }
            match processes.get(&pid).and_then(|p| p.parent()) {
                Some(parent) => pid = parent,
                None => return false,
            }
        }
        false
    };
    // sysinfo lists every thread as well, each with its process's memory: only the processes themselves count.
    let tree: Vec<Pid> = processes.keys().copied().filter(|pid| is_process(pid.as_u32()) && in_tree(*pid)).collect();
    let cores = system.cpus().len().max(1) as f32;
    let cpu = tree.iter().filter_map(|pid| processes.get(pid)).map(|p| p.cpu_usage()).sum::<f32>() / cores;
    #[cfg(not(target_os = "linux"))]
    let resident: u64 = tree.iter().filter_map(|pid| processes.get(pid)).map(|p| p.memory()).sum();
    #[cfg(target_os = "linux")]
    let memory: u64 = tree
        .iter()
        .filter_map(|pid| processes.get(pid).map(|p| proportional_bytes(pid.as_u32()).unwrap_or_else(|| p.memory())))
        .sum();
    #[cfg(not(target_os = "linux"))]
    let memory = resident;
    let used = system.total_memory().saturating_sub(system.available_memory());
    (memory.min(used.max(1)), cpu.clamp(0.0, 100.0))
}

/// Whether a pid is a process rather than one of its threads (on Linux a thread's Tgid is its process's pid).
#[cfg(target_os = "linux")]
fn is_process(pid: u32) -> bool {
    std::fs::read_to_string(format!("/proc/{pid}/status"))
        .ok()
        .and_then(|text| text.lines().find(|l| l.starts_with("Tgid:")).and_then(|l| l.split_whitespace().nth(1)).and_then(|v| v.parse::<u32>().ok()))
        .map_or(true, |tgid| tgid == pid)
}

#[cfg(not(target_os = "linux"))]
fn is_process(_pid: u32) -> bool {
    true
}

/// A process's proportional share of memory (Pss: pages it shares are divided among those that share them), from
/// /proc/<pid>/smaps_rollup. None when it cannot be read (the process ended, or the kernel has no smaps_rollup).
#[cfg(target_os = "linux")]
fn proportional_bytes(pid: u32) -> Option<u64> {
    let text = std::fs::read_to_string(format!("/proc/{pid}/smaps_rollup")).ok()?;
    let line = text.lines().find(|l| l.starts_with("Pss:"))?;
    let kb: u64 = line.split_whitespace().nth(1)?.parse().ok()?;
    Some(kb * 1024)
}

fn read_gpus() -> Vec<GpuUsage> {
    let mut gpus = Vec::new();
    if let Some(gpu) = crate::domain::pyenv::gpu::info() {
        let mb = |v: Option<f32>| v.map(|m| (m as f64 * 1024.0 * 1024.0) as u64);
        gpus.push(GpuUsage { name: gpu.name, load_percent: gpu.utilization, memory_used_bytes: mb(gpu.memory_used_mb), memory_total_bytes: mb(gpu.memory_total_mb), source: "nvidia-smi".into() });
    }
    #[cfg(target_os = "linux")]
    gpus.extend(linux_drm_gpus(!gpus.is_empty()));
    gpus
}

/// AMD cards report their load and video memory in sysfs; Intel's and others' are named only. NVIDIA ones are skipped when
/// nvidia-smi already answered for them.
#[cfg(target_os = "linux")]
fn linux_drm_gpus(have_nvidia: bool) -> Vec<GpuUsage> {
    let read = |path: std::path::PathBuf| std::fs::read_to_string(path).ok().map(|s| s.trim().to_string());
    let mut found = Vec::new();
    let Ok(entries) = std::fs::read_dir("/sys/class/drm") else { return found };
    let mut seen = std::collections::HashSet::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        // card0, card1 … (not card0-eDP-1, the connectors).
        if !name.starts_with("card") || name.contains('-') {
            continue;
        }
        let device = entry.path().join("device");
        let Some(vendor) = read(device.join("vendor")) else { continue };
        let id = read(device.join("device")).unwrap_or_default();
        if !seen.insert(format!("{vendor}:{id}:{}", std::fs::canonicalize(&device).map(|p| p.display().to_string()).unwrap_or_default())) {
            continue;
        }
        match vendor.as_str() {
            "0x1002" => found.push(GpuUsage {
                name: "AMD Radeon GPU".into(),
                load_percent: read(device.join("gpu_busy_percent")).and_then(|v| v.parse().ok()),
                memory_used_bytes: read(device.join("mem_info_vram_used")).and_then(|v| v.parse().ok()),
                memory_total_bytes: read(device.join("mem_info_vram_total")).and_then(|v| v.parse().ok()),
                source: "amdgpu".into(),
            }),
            "0x10de" if have_nvidia => {}
            "0x8086" => found.push(GpuUsage { name: "Intel graphics".into(), source: "name only".into(), ..Default::default() }),
            "0x10de" => found.push(GpuUsage { name: "NVIDIA GPU (nvidia-smi not found)".into(), source: "name only".into(), ..Default::default() }),
            _ => {}
        }
    }
    found
}
