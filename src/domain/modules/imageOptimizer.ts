// Image Optimizer domain types — mirror image_optimizer.rs's wire format.

export interface ImageEntry {
    path: string;
    width: number;
    height: number;
    size: number;
    format: string;
    has_webp: boolean;
    has_avif: boolean;
}

export interface ScanResult {
    images: ImageEntry[];
    truncated: boolean;
}

export interface ImageEstimate {
    path: string;
    format: 'webp' | 'avif';
    quality: number;
    lossless: boolean;
    estimated_size: number;
    exact: boolean;
}

export type OutputMode = { mode: 'alongside' } | { mode: 'dir'; dir: string };

export interface ConvertRequest {
    files: string[];
    format: 'webp' | 'avif' | 'both';
    quality: number;
    lossless: boolean;
    avif_speed: number;
    output: OutputMode;
}

export interface ConvertResultItem {
    path: string;
    format: string;
    out_path?: string | null;
    out_size?: number | null;
    skipped?: 'larger' | 'error' | null;
    error?: string | null;
}

export interface ConvertProgressEvent {
    done: number;
    total: number;
    item: ConvertResultItem;
}

export interface CompareResult {
    encoded_base64: string;
    encoded_size: number;
    diff_pct: number | null;
}

export interface ImgOptState {
    format: 'webp' | 'avif' | 'both';
    quality: number;
    lossless: boolean;
    avif_speed: number;
    output: OutputMode;
}

export interface IImageOptimizerRepository {
    scan(root: string): Promise<ScanResult>;
    estimate(root: string, path: string, format: 'webp' | 'avif', quality: number, lossless: boolean): Promise<ImageEstimate>;
    convert(root: string, request: ConvertRequest): Promise<void>;
    cancel(): Promise<void>;
    compare(root: string, path: string, format: 'webp' | 'avif', quality: number, avifSpeed: number): Promise<CompareResult>;
    stateGet(root: string): Promise<ImgOptState>;
    stateSave(root: string, state: ImgOptState): Promise<void>;
    onProgress(handler: (event: ConvertProgressEvent) => void): Promise<() => void>;
}
