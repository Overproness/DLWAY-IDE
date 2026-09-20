// Types for the shared preview server (Phase 0 §4.7) — serves generated
// docs/reports (rustdoc, typedoc, Sphinx, compliance report HTML) from a
// local ephemeral port for in-panel iframe preview.

export interface PreviewServerHandle {
    server_id: string;
    url: string;
}

export interface IPreviewServerRepository {
    serveDir(dir: string, workspaceRoot?: string): Promise<PreviewServerHandle>;
    stop(serverId: string): Promise<void>;
}
