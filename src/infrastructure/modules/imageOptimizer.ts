import { convertFileSrc, invoke, listen } from '../../tauri_bridge';
import type {
    CompareResult,
    ConvertProgressEvent,
    ConvertRequest,
    IImageOptimizerRepository,
    ImageEstimate,
    ImgOptState,
    ScanResult,
} from '../../domain/modules/imageOptimizer';

/** WebView-safe URL for a workspace-relative image path (thumbnails, compare
 * drawer) — the only place a component-facing helper is allowed to touch
 * the asset protocol, per the layering rule (components never call Tauri
 * directly). */
export function imageAssetUrl(root: string, relPath: string): string {
    const sep = root.endsWith('/') || root.endsWith('\\') ? '' : '/';
    return convertFileSrc(`${root}${sep}${relPath}`);
}

export const imageOptimizerRepository: IImageOptimizerRepository = {
    scan(root: string) {
        return invoke<ScanResult>('imgopt_scan', { root });
    },
    estimate(root: string, path: string, format: 'webp' | 'avif', quality: number, lossless: boolean) {
        return invoke<ImageEstimate>('imgopt_estimate', { root, path, format, quality, lossless });
    },
    convert(root: string, request: ConvertRequest) {
        return invoke<void>('imgopt_convert', { root, request });
    },
    cancel() {
        return invoke<void>('imgopt_cancel', {});
    },
    compare(root: string, path: string, format: 'webp' | 'avif', quality: number, avifSpeed: number) {
        return invoke<CompareResult>('imgopt_compare', { root, path, format, quality, avifSpeed });
    },
    stateGet(root: string) {
        return invoke<ImgOptState>('imgopt_state_get', { root });
    },
    stateSave(root: string, state: ImgOptState) {
        return invoke<void>('imgopt_state_save', { root, state });
    },
    async onProgress(handler: (event: ConvertProgressEvent) => void): Promise<() => void> {
        return listen<ConvertProgressEvent>('imgopt-progress', (e) => handler(e.payload));
    },
};
