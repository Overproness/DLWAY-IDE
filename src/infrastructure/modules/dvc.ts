// Adapter for the DVC Integration module — the only place that talks to
// Tauri for dvc_* commands. Everything that mutates DVC state (init, add,
// push, pull, remote add, etc.) runs through the shared module job runner
// (`moduleJobsRepository` / `useModuleJob`) instead of a dedicated command
// here — see `application/modules/dvc/service.ts`'s JobSpec builders.

import { invoke } from '../../tauri_bridge';
import type { DvcLocalModel, DvcStatus, IDvcRepository } from '../../domain/modules/dvc';

export const dvcRepository: IDvcRepository = {
    detect(root: string): Promise<DvcStatus> {
        return invoke<DvcStatus>('dvc_detect', { root });
    },
    parseLocal(root: string): Promise<DvcLocalModel> {
        return invoke<DvcLocalModel>('dvc_parse_local', { root });
    },
    parseJson(kind: 'status' | 'dag' | 'metrics', json: string): Promise<unknown> {
        return invoke<unknown>('dvc_parse_json', { kind, json });
    },
};
