use std::sync::Arc;
use crate::ai_engine::Sentient;
use crate::memory_layer::MemoryLayer;
use crate::shadow_workspace::ShadowWorkspace;
use crate::patch_engine::PatchEngine;
use crate::ghost_runtime::GhostRuntime;

pub struct DlwayHarness {
    pub sentient: Arc<Sentient>,
    pub memory_layer: Arc<MemoryLayer>,
    pub shadow_workspace: Arc<ShadowWorkspace>,
    pub patch_engine: Arc<tokio::sync::Mutex<PatchEngine>>,
    pub ghost_runtime: Arc<GhostRuntime>,
}

impl DlwayHarness {
    pub fn new(
        sentient: Arc<Sentient>,
        memory_layer: Arc<MemoryLayer>,
        shadow_workspace: Arc<ShadowWorkspace>,
        patch_engine: Arc<tokio::sync::Mutex<PatchEngine>>,
        ghost_runtime: Arc<GhostRuntime>,
    ) -> Self {
        Self {
            sentient,
            memory_layer,
            shadow_workspace,
            patch_engine,
            ghost_runtime,
        }
    }
}
