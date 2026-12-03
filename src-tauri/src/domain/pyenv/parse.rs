//! Readers for what uv, pip, conda, the Windows `py` launcher and `nvidia-smi` print.

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// A Python build uv can install, or has installed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PythonBuild {
    pub version: String,
    pub installed: bool,
    pub path: Option<String>,
}

/// `uv python list --output-format json`: CPython builds only, one per version, newest first.
pub fn uv_python_list(json: &str) -> Vec<PythonBuild> {
    let Ok(Value::Array(items)) = serde_json::from_str::<Value>(json) else { return Vec::new() };
    let mut builds: Vec<PythonBuild> = Vec::new();
    for item in items {
        if item.get("implementation").and_then(Value::as_str).map(|i| i != "cpython").unwrap_or(false) {
            continue;
        }
        // Free-threaded and debug builds are variants of the same version.
        if item.get("variant").and_then(Value::as_str).map(|v| v != "default").unwrap_or(false) {
            continue;
        }
        let Some(version) = item.get("version").and_then(Value::as_str) else { continue };
        if version.contains(['a', 'b', 'c']) && version.chars().any(|c| c.is_ascii_alphabetic()) {
            continue; // a pre-release
        }
        let path = item.get("path").and_then(Value::as_str).map(str::to_string);
        match builds.iter_mut().find(|b| b.version == version) {
            Some(existing) => {
                if existing.path.is_none() && path.is_some() {
                    existing.installed = true;
                    existing.path = path;
                }
            }
            None => builds.push(PythonBuild { version: version.to_string(), installed: path.is_some(), path }),
        }
    }
    builds.sort_by(|a, b| version_key(&b.version).cmp(&version_key(&a.version)));
    builds
}

pub fn version_key(version: &str) -> Vec<u32> {
    version.split('.').map(|part| part.chars().take_while(char::is_ascii_digit).collect::<String>().parse().unwrap_or(0)).collect()
}

/// The newest installable patch version of a minor series: "3.12" gives "3.12.9" when that is what uv lists.
pub fn newest_patch(builds: &[PythonBuild], series: &str) -> Option<String> {
    builds.iter().filter(|b| b.version == series || b.version.starts_with(&format!("{series}."))).map(|b| b.version.clone()).max_by_key(|v| version_key(v))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Package {
    pub name: String,
    pub version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub latest_version: Option<String>,
}

/// `uv pip list --format json` (with `--outdated` it also has `latest_version`).
pub fn pip_list(json: &str) -> Vec<Package> {
    let Ok(Value::Array(items)) = serde_json::from_str::<Value>(json) else { return Vec::new() };
    let mut packages: Vec<Package> = items
        .iter()
        .filter_map(|item| {
            Some(Package {
                name: item.get("name")?.as_str()?.to_string(),
                version: item.get("version")?.as_str()?.to_string(),
                latest_version: item.get("latest_version").and_then(Value::as_str).map(str::to_string),
            })
        })
        .collect();
    packages.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    packages
}

/// `conda env list --json`: the prefixes.
pub fn conda_env_list(json: &str) -> Vec<String> {
    serde_json::from_str::<Value>(json)
        .ok()
        .and_then(|v| v.get("envs").and_then(Value::as_array).map(|envs| envs.iter().filter_map(|e| e.as_str().map(str::to_string)).collect()))
        .unwrap_or_default()
}

/// `py -0p` on Windows: lines such as ` -V:3.12 *        C:\Python312\python.exe` or ` -3.11-64        C:\...\python.exe`.
pub fn py_launcher_list(text: &str) -> Vec<String> {
    text.lines()
        .filter_map(|line| {
            let line = line.trim();
            if !line.starts_with('-') {
                return None;
            }
            let start = line.find(|c: char| c.is_ascii_alphabetic()).and_then(|_| line.find(":\\").or_else(|| line.find(":/"))).map(|i| i.saturating_sub(1))?;
            let path = line[start..].trim();
            path.to_lowercase().ends_with("python.exe").then(|| path.to_string())
        })
        .collect()
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Gpu {
    pub name: String,
    pub driver: String,
    /// The newest CUDA the driver supports, for example "13.0".
    pub cuda: Option<String>,
    pub utilization: Option<f32>,
    pub memory_used_mb: Option<f32>,
    pub memory_total_mb: Option<f32>,
}

/// `nvidia-smi --query-gpu=name,driver_version,utilization.gpu,memory.used,memory.total --format=csv,noheader,nounits`
pub fn nvidia_smi_query(csv: &str) -> Option<Gpu> {
    let line = csv.lines().find(|l| !l.trim().is_empty())?;
    let fields: Vec<&str> = line.split(',').map(str::trim).collect();
    if fields.len() < 2 {
        return None;
    }
    let number = |i: usize| fields.get(i).and_then(|f| f.parse::<f32>().ok());
    Some(Gpu { name: fields[0].to_string(), driver: fields[1].to_string(), cuda: None, utilization: number(2), memory_used_mb: number(3), memory_total_mb: number(4) })
}

/// The header of plain `nvidia-smi`: `| NVIDIA-SMI 551.61   Driver Version: 551.61   CUDA Version: 12.4 |`.
pub fn nvidia_smi_cuda_version(text: &str) -> Option<String> {
    let rest = text.split("CUDA Version:").nth(1)?;
    let version: String = rest.trim_start().chars().take_while(|c| c.is_ascii_digit() || *c == '.').collect();
    (!version.is_empty()).then_some(version)
}

/// "12.4" as (12, 4).
pub fn cuda_pair(version: &str) -> Option<(u32, u32)> {
    let mut parts = version.split('.');
    Some((parts.next()?.parse().ok()?, parts.next().unwrap_or("0").parse().ok()?))
}

/// PyTorch wheel indexes for CUDA, newest first, as (tag, major, minor).
pub const CUDA_WHEELS: &[(&str, u32, u32)] = &[("cu130", 13, 0), ("cu128", 12, 8), ("cu126", 12, 6), ("cu124", 12, 4), ("cu121", 12, 1), ("cu118", 11, 8)];

/// The wheel indexes a driver with the given CUDA support can use, best first.
pub fn usable_cuda_wheels(driver_cuda: &str) -> Vec<&'static str> {
    let Some(have) = cuda_pair(driver_cuda) else { return Vec::new() };
    CUDA_WHEELS.iter().filter(|(_, major, minor)| (*major, *minor) <= have).map(|(tag, _, _)| *tag).collect()
}

/// A PyPI project name as pip accepts it; anything else must not reach a URL or a command line.
pub fn valid_package_name(name: &str) -> bool {
    !name.is_empty() && name.len() <= 100 && name.chars().next().is_some_and(|c| c.is_ascii_alphanumeric()) && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
}

/// A requirement such as `pandas`, `numpy>=1.26` or `uvicorn[standard]`. Options (`--index-url`), paths, URLs and markers are refused.
pub fn valid_requirement(spec: &str) -> bool {
    let spec = spec.trim();
    if spec.is_empty() || spec.len() > 200 || spec.starts_with('-') {
        return false;
    }
    let (name, rest) = spec.split_at(spec.find(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))).unwrap_or(spec.len()));
    if !valid_package_name(name) {
        return false;
    }
    let rest = match rest.strip_prefix('[') {
        Some(after) => match after.find(']') {
            Some(end) if after[..end].chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, ',' | '-' | '_' | '.')) => &after[end + 1..],
            _ => return false,
        },
        None => rest,
    };
    rest.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '=' | '<' | '>' | '!' | '~' | '*' | ',' | '+' | '-' | '_'))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_uv_python_list() {
        let json = r#"[
          {"key":"cpython-3.13.1-windows-x86_64-none","version":"3.13.1","path":null,"implementation":"cpython","variant":"default"},
          {"key":"cpython-3.12.8-windows-x86_64-none","version":"3.12.8","path":"C:\\Users\\a\\.dlway\\python\\cpython-3.12.8\\python.exe","implementation":"cpython","variant":"default"},
          {"key":"cpython-3.12.7-windows-x86_64-none","version":"3.12.7","path":null,"implementation":"cpython","variant":"default"},
          {"key":"cpython-3.13.1+freethreaded-windows-x86_64-none","version":"3.13.1","path":null,"implementation":"cpython","variant":"freethreaded"},
          {"key":"pypy-3.10.14","version":"3.10.14","path":null,"implementation":"pypy","variant":"default"},
          {"key":"cpython-3.14.0rc1","version":"3.14.0rc1","path":null,"implementation":"cpython","variant":"default"}
        ]"#;
        let builds = uv_python_list(json);
        assert_eq!(builds.iter().map(|b| b.version.as_str()).collect::<Vec<_>>(), vec!["3.13.1", "3.12.8", "3.12.7"]);
        assert!(builds[1].installed && !builds[0].installed);
        assert_eq!(newest_patch(&builds, "3.12").as_deref(), Some("3.12.8"));
        assert_eq!(newest_patch(&builds, "3.9"), None);
        assert!(uv_python_list("not json").is_empty());
    }

    #[test]
    fn reads_pip_lists() {
        let packages = pip_list(r#"[{"name":"Pandas","version":"2.2.3"},{"name":"numpy","version":"2.1.0","latest_version":"2.2.0","latest_filetype":"wheel"}]"#);
        assert_eq!(packages[0].name, "numpy");
        assert_eq!(packages[0].latest_version.as_deref(), Some("2.2.0"));
        assert_eq!(packages[1].latest_version, None);
    }

    #[test]
    fn reads_conda_and_the_launcher() {
        assert_eq!(conda_env_list(r#"{"envs":["C:\\miniconda3","C:\\miniconda3\\envs\\ml"]}"#), vec!["C:\\miniconda3", "C:\\miniconda3\\envs\\ml"]);
        let launcher = " -V:3.12 *        C:\\Python312\\python.exe\n -V:3.11          C:\\Python311\\python.exe\n -3.9-64          C:\\Python39\\python.exe\n";
        assert_eq!(py_launcher_list(launcher), vec!["C:\\Python312\\python.exe", "C:\\Python311\\python.exe", "C:\\Python39\\python.exe"]);
        assert!(py_launcher_list("No installed Pythons found!").is_empty());
    }

    #[test]
    fn reads_nvidia_smi() {
        let gpu = nvidia_smi_query("NVIDIA GeForce RTX 3050 6GB Laptop GPU, 551.61, 23, 1210, 6144\n").unwrap();
        assert_eq!(gpu.name, "NVIDIA GeForce RTX 3050 6GB Laptop GPU");
        assert_eq!(gpu.utilization, Some(23.0));
        assert_eq!(gpu.memory_total_mb, Some(6144.0));
        assert!(nvidia_smi_query("").is_none());
        let header = "| NVIDIA-SMI 551.61                 Driver Version: 551.61         CUDA Version: 12.4     |";
        assert_eq!(nvidia_smi_cuda_version(header).as_deref(), Some("12.4"));
        assert_eq!(nvidia_smi_cuda_version("no gpu"), None);
    }

    #[test]
    fn picks_wheels_the_driver_can_run() {
        assert_eq!(usable_cuda_wheels("12.4"), vec!["cu124", "cu121", "cu118"]);
        assert_eq!(usable_cuda_wheels("13.0")[0], "cu130");
        assert_eq!(usable_cuda_wheels("11.7"), Vec::<&str>::new());
        assert!(usable_cuda_wheels("garbage").is_empty());
    }

    #[test]
    fn only_plain_requirements_pass() {
        for ok in ["pandas", "numpy>=1.26", "torch==2.5.1", "scikit-learn", "uvicorn[standard]", "a.b_c", "pandas>=2,<3"] {
            assert!(valid_requirement(ok), "{ok} should be allowed");
        }
        for bad in ["", "--index-url=http://evil", "-r x.txt", "git+https://x/y.git", "./local", "..\\x", "pkg; os_name=='nt'", "a b", "pkg @ http://x", "pkg\nmore", "$(whoami)"] {
            assert!(!valid_requirement(bad), "{bad:?} should be refused");
        }
        assert!(valid_package_name("scikit-learn"));
        assert!(!valid_package_name("../etc"));
    }
}
