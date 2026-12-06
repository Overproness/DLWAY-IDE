//! The Python the IDE's modules use when none is chosen: the first of `python`, `py`, `python3` (`python3`, `python`
//! off Windows) that answers. The PyTorch ML Studio's detect/install/verify commands that lived here went with it
//! (decision D-23); PyTorch is set up per project through `domain::pyenv` (CUDA, ROCm, CPU).

/// The first Python the machine answers with (`domain::pyenv::project::system_python`). The modules use `domain::pyenv::project::module_python`, which
/// takes the project's environment first.
pub fn resolve_python() -> Option<String> {
    crate::domain::pyenv::project::system_python()
}
