import { useEffect, useState } from 'react';
import { previewServerRepository } from '../../infrastructure/modules/previewServer';

export interface UsePreviewServerResult {
    url: string | null;
    error: string | null;
    loading: boolean;
}

/**
 * Serves `dir` (must be inside the workspace root or ~/.dlway/modules/) for
 * as long as the calling component is mounted with a non-null `dir`, and
 * stops it on unmount or when `dir` changes. Used by every panel that
 * previews generated docs/reports in an iframe (code-docs, api-docs,
 * compliance-reports).
 */
export function usePreviewServer(dir: string | null, workspaceRoot?: string): UsePreviewServerResult {
    const [url, setUrl] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [loading, setLoading] = useState(false);

    useEffect(() => {
        if (!dir) {
            setUrl(null);
            return;
        }
        let cancelled = false;
        let serverId: string | null = null;
        setLoading(true);
        setError(null);
        previewServerRepository
            .serveDir(dir, workspaceRoot)
            .then((handle) => {
                if (cancelled) {
                    previewServerRepository.stop(handle.server_id).catch(() => {});
                    return;
                }
                serverId = handle.server_id;
                setUrl(handle.url);
            })
            .catch((e) => {
                if (!cancelled) setError(String(e));
            })
            .finally(() => {
                if (!cancelled) setLoading(false);
            });

        return () => {
            cancelled = true;
            if (serverId) previewServerRepository.stop(serverId).catch(() => {});
        };
    }, [dir, workspaceRoot]);

    return { url, error, loading };
}
