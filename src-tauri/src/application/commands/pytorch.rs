//! The Python the IDE's modules use when none is chosen: the first of `python`, `py`, `python3` (`python3`, `python`
//! off Windows) that answers. The PyTorch ML Studio's detect/install/verify commands that lived here went with it
//! (decision D-23); PyTorch is set up per project through `domain::pyenv` (CUDA, ROCm, CPU).

use crate::process_ext::hidden_command;

fn python_candidates() -> Vec<&'static str> {
    if cfg!(windows) {
        vec!["python", "py", "python3"]
    } else {
        vec!["python3", "python"]
    }
}

pub fn resolve_python() -> Option<String> {
    for cand in python_candidates() {
        let ok = hidden_command(cand)
            .arg("-c")
            .arg("import sys; print(sys.executable)")
            .output()
            .ok()
            .filter(|o| o.status.success());
        if let Some(out) = ok {
            let path = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if !path.is_empty() {
                return Some(path);
            }
        }
    }
    None
}
