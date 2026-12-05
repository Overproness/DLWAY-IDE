//! Native inference (docs/native-port/08): ONNX models run through ONNX Runtime (the `ort` crate), on the GPU through
//! DirectML on Windows, else on the CPU. ONNX Runtime is not bundled: DLWAY downloads a pinned copy on first use
//! (`runtime.rs`), as it does uv and Python. No `tauri::` imports here.

pub mod embed;
pub mod onnx;
pub mod runtime;
pub mod serve;
