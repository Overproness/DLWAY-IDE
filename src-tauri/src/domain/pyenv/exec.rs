//! How a Python process is started: the environment's program folders go first on `PATH`, for that process
//! only (docs/mvs/05-managed-python.md section 4). Arguments are always a list, never a shell string.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Command;

use super::Kind;
use crate::infrastructure::process_ext::CommandExtHidden;

/// The part of an environment needed to run things in it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Env {
    pub prefix: PathBuf,
    pub python: PathBuf,
    pub kind: Kind,
}

/// `<prefix>/bin/python` or `<prefix>\Scripts\python.exe` for a venv; the root of a conda prefix on Windows.
pub fn python_in(prefix: &Path, kind: Kind) -> PathBuf {
    if cfg!(windows) {
        match kind {
            Kind::Venv => prefix.join("Scripts").join("python.exe"),
            Kind::Conda | Kind::System => prefix.join("python.exe"),
        }
    } else {
        prefix.join("bin").join("python")
    }
}

/// The folders whose programs belong to this environment, most important first.
pub fn bin_dirs(env: &Env) -> Vec<PathBuf> {
    if cfg!(windows) {
        match env.kind {
            Kind::Venv => vec![env.prefix.join("Scripts")],
            Kind::Conda => vec![
                env.prefix.clone(),
                env.prefix.join("Library").join("mingw-w64").join("bin"),
                env.prefix.join("Library").join("usr").join("bin"),
                env.prefix.join("Library").join("bin"),
                env.prefix.join("Scripts"),
            ],
            Kind::System => {
                let dir = env.python.parent().map(Path::to_path_buf).unwrap_or_else(|| env.prefix.clone());
                vec![dir.clone(), dir.join("Scripts")]
            }
        }
    } else {
        let dir = env.python.parent().map(Path::to_path_buf).unwrap_or_else(|| env.prefix.join("bin"));
        vec![dir]
    }
}

/// The environment variables a process in this environment gets: the inherited ones with `PATH` extended.
pub fn command_env(env: &Env, inherited: &[(OsString, OsString)], dlway_home: &Path) -> Vec<(OsString, OsString)> {
    let mut vars: Vec<(OsString, OsString)> = Vec::new();
    let mut path_key = OsString::from("PATH");
    let mut old_path = OsString::new();
    for (key, value) in inherited {
        let name = key.to_string_lossy();
        if name.eq_ignore_ascii_case("PATH") {
            path_key = key.clone();
            old_path = value.clone();
            continue;
        }
        // An inherited PYTHONHOME makes an environment's own interpreter import the wrong standard library.
        if name.eq_ignore_ascii_case("PYTHONHOME") || name.eq_ignore_ascii_case("VIRTUAL_ENV") || name.eq_ignore_ascii_case("CONDA_PREFIX") {
            continue;
        }
        vars.push((key.clone(), value.clone()));
    }
    let mut parts: Vec<PathBuf> = bin_dirs(env);
    parts.extend(std::env::split_paths(&old_path));
    let joined = std::env::join_paths(parts).unwrap_or(old_path);
    vars.push((path_key, joined));
    match env.kind {
        Kind::Venv => vars.push(("VIRTUAL_ENV".into(), env.prefix.clone().into_os_string())),
        Kind::Conda => vars.push(("CONDA_PREFIX".into(), env.prefix.clone().into_os_string())),
        Kind::System => {}
    }
    vars.push(("PYTHONUTF8".into(), "1".into()));
    vars.push(("PYTHONIOENCODING".into(), "utf-8".into()));
    vars.push(("PIP_DISABLE_PIP_VERSION_CHECK".into(), "1".into()));
    vars.push(("UV_CACHE_DIR".into(), dlway_home.join("cache").join("uv").into_os_string()));
    vars.push(("UV_PYTHON_INSTALL_DIR".into(), dlway_home.join("python").into_os_string()));
    vars
}

/// Finds `program` in the environment's folders first (adding `.exe`, `.cmd` and `.bat` on Windows).
pub fn find_program(env: &Env, program: &str) -> Option<PathBuf> {
    if program.contains(['/', '\\']) {
        return Some(PathBuf::from(program));
    }
    let extensions: &[&str] = if cfg!(windows) { &["", ".exe", ".cmd", ".bat"] } else { &[""] };
    for dir in bin_dirs(env) {
        for extension in extensions {
            let candidate = dir.join(format!("{program}{extension}"));
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

/// A command that runs `program` (`python` means the environment's own interpreter) in the environment.
pub fn py_command(env: &Env, program: &str, args: &[&str], dlway_home: &Path) -> Command {
    let exe = if program == "python" || program == "python3" { Some(env.python.clone()) } else { find_program(env, program) };
    let mut command = Command::new(exe.unwrap_or_else(|| PathBuf::from(program)));
    command.args(args);
    command.env_clear();
    let inherited: Vec<(OsString, OsString)> = std::env::vars_os().collect();
    command.envs(command_env(env, &inherited, dlway_home));
    command.hidden();
    command
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env(kind: Kind) -> Env {
        let prefix = std::env::temp_dir().join("dlway-exec-test-env");
        Env { python: python_in(&prefix, kind), prefix, kind }
    }

    fn value(vars: &[(OsString, OsString)], key: &str) -> Option<String> {
        vars.iter().find(|(k, _)| k.to_string_lossy().eq_ignore_ascii_case(key)).map(|(_, v)| v.to_string_lossy().into_owned())
    }

    #[test]
    fn path_starts_with_the_environment_and_keeps_the_rest() {
        let e = env(Kind::Venv);
        let inherited = vec![(OsString::from("PATH"), std::env::join_paths([PathBuf::from("/usr/bin"), PathBuf::from("/bin")]).unwrap())];
        let vars = command_env(&e, &inherited, Path::new("/home/me/.dlway"));
        let path = value(&vars, "PATH").unwrap();
        let parts: Vec<PathBuf> = std::env::split_paths(&path).collect();
        assert_eq!(parts[0], bin_dirs(&e)[0]);
        assert!(parts.contains(&PathBuf::from("/usr/bin")));
        assert!(parts.contains(&PathBuf::from("/bin")));
        assert_eq!(value(&vars, "VIRTUAL_ENV").unwrap(), e.prefix.to_string_lossy());
        assert_eq!(value(&vars, "PYTHONUTF8").as_deref(), Some("1"));
    }

    #[test]
    fn a_conda_environment_gets_conda_prefix_and_its_library_folders() {
        let e = env(Kind::Conda);
        let vars = command_env(&e, &[], Path::new("/h/.dlway"));
        assert_eq!(value(&vars, "CONDA_PREFIX").unwrap(), e.prefix.to_string_lossy());
        assert!(value(&vars, "VIRTUAL_ENV").is_none());
        if cfg!(windows) {
            assert!(bin_dirs(&e).iter().any(|d| d.ends_with("Library\\bin")));
        }
    }

    #[test]
    fn inherited_environment_names_that_would_confuse_python_are_dropped() {
        let e = env(Kind::Venv);
        let inherited = vec![
            (OsString::from("PYTHONHOME"), OsString::from("/elsewhere")),
            (OsString::from("VIRTUAL_ENV"), OsString::from("/another/venv")),
            (OsString::from("KEEP_ME"), OsString::from("yes")),
        ];
        let vars = command_env(&e, &inherited, Path::new("/h/.dlway"));
        assert!(value(&vars, "PYTHONHOME").is_none());
        assert_eq!(value(&vars, "VIRTUAL_ENV").unwrap(), e.prefix.to_string_lossy());
        assert_eq!(value(&vars, "KEEP_ME").as_deref(), Some("yes"));
    }

    #[test]
    fn programs_are_found_in_the_environment_before_anywhere_else() {
        let dir = std::env::temp_dir().join(format!("dlway-exec-find-{}", uuid::Uuid::new_v4()));
        let e = Env { prefix: dir.clone(), python: python_in(&dir, Kind::Venv), kind: Kind::Venv };
        let bin = bin_dirs(&e)[0].clone();
        std::fs::create_dir_all(&bin).unwrap();
        let name = if cfg!(windows) { "pytest.exe" } else { "pytest" };
        std::fs::write(bin.join(name), b"").unwrap();
        assert_eq!(find_program(&e, "pytest").unwrap(), bin.join(name));
        assert!(find_program(&e, "no-such-tool").is_none());
        assert_eq!(find_program(&e, "/abs/tool").unwrap(), PathBuf::from("/abs/tool"));
    }
}
