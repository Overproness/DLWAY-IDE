import { invoke } from '../../tauri_bridge';
import type { DrillState, DrillStep, IRunbooksRepository, RunbookMeta } from '../../domain/modules/runbooks';

export const runbooksRepository: IRunbooksRepository = {
    list(root: string) {
        return invoke<RunbookMeta[]>('runbooks_list', { root });
    },
    read(root: string, path: string) {
        return invoke<{ markdown: string; mtime: number }>('runbooks_read', { root, path });
    },
    write(root: string, path: string, markdown: string) {
        return invoke<{ mtime: number }>('runbooks_write', { root, path, markdown });
    },
    create(root: string, title: string, body: string) {
        return invoke<{ path: string }>('runbooks_create', { root, title, body });
    },
    drillGet(root: string) {
        return invoke<DrillState | null>('runbooks_drill_get', { root });
    },
    drillSave(root: string, state: DrillState | null) {
        return invoke<void>('runbooks_drill_save', { root, state });
    },
    parseSteps(markdown: string) {
        return invoke<DrillStep[]>('runbooks_parse_steps', { markdown });
    },
};
