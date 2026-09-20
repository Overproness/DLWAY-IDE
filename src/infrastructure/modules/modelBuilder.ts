// Adapter for the Visual Model Builder — the only place that talks to
// Tauri for mlbuild_* commands. Training/validation reuse ML Studio's
// existing adapter (`src/application/ml/mlStudio.ts`), not this one.

import { invoke } from '../../tauri_bridge';
import type { IModelBuilderRepository, ModelGraph, ModelGraphSummary } from '../../domain/modules/modelBuilder';

export const modelBuilderRepository: IModelBuilderRepository = {
    graphGet(root: string, name: string): Promise<ModelGraph | null> {
        return invoke<ModelGraph | null>('mlbuild_graph_get', { root, name });
    },
    graphSave(root: string, name: string, graph: ModelGraph): Promise<void> {
        return invoke<void>('mlbuild_graph_save', { root, name, graph });
    },
    writeCode(root: string, name: string, code: string): Promise<{ path: string }> {
        return invoke<{ path: string }>('mlbuild_write_code', { root, name, code });
    },
    list(root: string): Promise<ModelGraphSummary[]> {
        return invoke<ModelGraphSummary[]>('mlbuild_list', { root });
    },
};
