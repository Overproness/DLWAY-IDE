// Adapter for the Feature Store (Feast) module — the only place that talks
// to Tauri for feast_* commands. `apply`/`materialize`/`retrieve` run
// through the shared module job runner instead (see
// `application/modules/featureStore/service.ts`'s JobSpec builders).

import { invoke } from '../../tauri_bridge';
import type { FeastRegistry, FeastStatus, IFeatureStoreRepository } from '../../domain/modules/featureStore';

export const featureStoreRepository: IFeatureStoreRepository = {
    detect(root: string): Promise<FeastStatus> {
        return invoke<FeastStatus>('feast_detect', { root });
    },
    registry(root: string): Promise<FeastRegistry> {
        return invoke<FeastRegistry>('feast_registry', { root });
    },
    listDefinitionFiles(root: string): Promise<string[]> {
        return invoke<string[]>('feast_list_definition_files', { root });
    },
    readDefinitionFile(root: string, relPath: string): Promise<string> {
        return invoke<string>('feast_read_definition_file', { root, relPath });
    },
    writeDefinitionFile(root: string, relPath: string, content: string): Promise<void> {
        return invoke<void>('feast_write_definition_file', { root, relPath, content });
    },
    writeSnippet(root: string, name: string, code: string): Promise<string> {
        return invoke<string>('feast_write_snippet', { root, name, code });
    },
};
