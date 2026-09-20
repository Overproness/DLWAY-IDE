// Adapter for the shared preview server (Phase 0 §4.7).

import { invoke } from '../../tauri_bridge';
import type { IPreviewServerRepository, PreviewServerHandle } from '../../domain/modules/previewServer';

export const previewServerRepository: IPreviewServerRepository = {
    serveDir(dir: string, workspaceRoot?: string): Promise<PreviewServerHandle> {
        return invoke<PreviewServerHandle>('preview_serve_dir', { dir, workspaceRoot });
    },
    stop(serverId: string): Promise<void> {
        return invoke<void>('preview_stop', { serverId });
    },
};
