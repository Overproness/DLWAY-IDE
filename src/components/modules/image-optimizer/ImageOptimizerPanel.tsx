// Image Optimizer panel — scan workspace images, estimate WebP/AVIF savings,
// batch-convert with per-file progress, compare, and snippets. Everything
// encodes in-process (Rust) — no external CLI. See
// catalog/plans/10-image-optimizer.md.

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../../../store';
import { imageOptimizerRepository, imageAssetUrl } from '../../../infrastructure/modules/imageOptimizer';
import type {
    CompareResult,
    ConvertRequest,
    ConvertResultItem,
    ImageEntry,
    ImageEstimate,
    ImgOptState,
    OutputMode,
} from '../../../domain/modules/imageOptimizer';
import {
    aggregateSavings,
    estimateCacheKey,
    formatBytes,
    runWithConcurrencyLimit,
    shouldAutoUncheck,
    summarizeConvertResults,
} from '../../../application/modules/imageOptimizer/service';
import ModulePanelShell, { PanelEmptyState, PanelErrorBanner, PanelSpinner } from '../ModulePanelShell';
import ImageRow from './ImageRow';
import CompareDrawer from './CompareDrawer';
import SnippetsDialog, { type SnippetTarget } from './SnippetsDialog';
import ConvertSummary from './ConvertSummary';

type SingleFormat = 'webp' | 'avif';

const ImageOptimizerPanel: React.FC = () => {
    const activeModulePanel = useStore((s) => s.activeModulePanel);
    const activeRoot = useStore((s) => s.activeRoot);
    const open = activeModulePanel === 'image-optimizer';

    const [images, setImages] = useState<ImageEntry[]>([]);
    const [truncated, setTruncated] = useState(false);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    const [format, setFormat] = useState<ImgOptState['format']>('webp');
    const [quality, setQuality] = useState(80);
    const [lossless, setLossless] = useState(false);
    const [avifSpeed, setAvifSpeed] = useState(6);
    const [output, setOutput] = useState<OutputMode>({ mode: 'alongside' });

    const [selected, setSelected] = useState<Set<string>>(new Set());
    const [estimates, setEstimates] = useState<Map<string, ImageEstimate>>(new Map());
    const [estimating, setEstimating] = useState<Set<string>>(new Set());

    const [comparePath, setComparePath] = useState<string | null>(null);
    const [compareResult, setCompareResult] = useState<CompareResult | 'loading' | null>(null);

    const [converting, setConverting] = useState(false);
    const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
    const [convertResults, setConvertResults] = useState<ConvertResultItem[]>([]);
    const [showSummary, setShowSummary] = useState(false);
    const [showSnippets, setShowSnippets] = useState(false);

    const estimateRunId = useRef(0);
    const unlistenRef = useRef<(() => void) | null>(null);

    const compareFormat: SingleFormat = format === 'avif' ? 'avif' : 'webp';

    const refreshScan = useCallback(async () => {
        if (!activeRoot) return;
        setLoading(true);
        setError(null);
        try {
            const result = await imageOptimizerRepository.scan(activeRoot);
            setImages(result.images);
            setTruncated(result.truncated);
            setSelected(new Set(result.images.filter((i) => !i.has_webp && !i.has_avif).map((i) => i.path)));
            setEstimates(new Map());
        } catch (e) {
            setError(String(e));
        } finally {
            setLoading(false);
        }
    }, [activeRoot]);

    useEffect(() => {
        if (!open || !activeRoot) return;
        (async () => {
            try {
                const state = await imageOptimizerRepository.stateGet(activeRoot);
                setFormat(state.format);
                setQuality(state.quality);
                setLossless(state.lossless);
                setAvifSpeed(state.avif_speed);
                setOutput(state.output);
            } catch {
                // no saved state yet — defaults are fine
            }
            await refreshScan();
        })();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, activeRoot]);

    useEffect(() => {
        if (!open) return;
        imageOptimizerRepository.onProgress((e) => {
            setProgress({ done: e.done, total: e.total });
            setConvertResults((prev) => [...prev, e.item]);
        }).then((u) => {
            unlistenRef.current = u;
        });
        return () => {
            unlistenRef.current?.();
            unlistenRef.current = null;
        };
    }, [open]);

    // Debounced (400ms) estimate recompute whenever the format/quality/lossless
    // settings change or the scanned file list changes.
    useEffect(() => {
        if (!activeRoot || images.length === 0) return;
        const runId = ++estimateRunId.current;
        const singleFormat: SingleFormat = format === 'avif' ? 'avif' : 'webp';
        const timer = setTimeout(async () => {
            const candidates = images.filter((i) => !i.has_webp && !i.has_avif);
            setEstimating(new Set(candidates.map((i) => i.path)));
            const results = await runWithConcurrencyLimit(candidates, 2, async (entry) => {
                try {
                    return await imageOptimizerRepository.estimate(activeRoot, entry.path, singleFormat, quality, lossless);
                } catch {
                    return null;
                }
            });
            if (runId !== estimateRunId.current) return; // a newer settings change superseded this run

            setEstimates((prev) => {
                const next = new Map(prev);
                results.forEach((est, i) => {
                    if (est) next.set(estimateCacheKey(candidates[i].path, singleFormat, quality, lossless), est);
                });
                return next;
            });
            setSelected((prev) => {
                const next = new Set(prev);
                results.forEach((est, i) => {
                    if (est && shouldAutoUncheck(candidates[i].size, est.estimated_size)) {
                        next.delete(candidates[i].path);
                    }
                });
                return next;
            });
            setEstimating(new Set());
        }, 400);
        return () => clearTimeout(timer);
    }, [activeRoot, images, format, quality, lossless]);

    const persistState = useCallback(
        (patch: Partial<ImgOptState>) => {
            if (!activeRoot) return;
            const next: ImgOptState = { format, quality, lossless, avif_speed: avifSpeed, output, ...patch };
            void imageOptimizerRepository.stateSave(activeRoot, next);
        },
        [activeRoot, format, quality, lossless, avifSpeed, output],
    );

    const toggleRow = useCallback((path: string) => {
        setSelected((prev) => {
            const next = new Set(prev);
            if (next.has(path)) next.delete(path);
            else next.add(path);
            return next;
        });
    }, []);

    const eligible = useMemo(() => images.filter((i) => !i.has_webp && !i.has_avif), [images]);
    const selectedEntries = useMemo(() => eligible.filter((i) => selected.has(i.path)), [eligible, selected]);
    const singleFormat: SingleFormat = format === 'avif' ? 'avif' : 'webp';
    const savings = useMemo(() => {
        const rows = selectedEntries.map((e) => {
            const est = estimates.get(estimateCacheKey(e.path, singleFormat, quality, lossless));
            return { originalSize: e.size, estimatedSize: est?.estimated_size ?? e.size };
        });
        return aggregateSavings(rows);
    }, [selectedEntries, estimates, singleFormat, quality, lossless]);

    const startConvert = useCallback(async () => {
        if (!activeRoot || selectedEntries.length === 0) return;
        setConverting(true);
        setConvertResults([]);
        setProgress({ done: 0, total: selectedEntries.length * (format === 'both' ? 2 : 1) });
        setShowSummary(false);
        const request: ConvertRequest = {
            files: selectedEntries.map((e) => e.path),
            format,
            quality,
            lossless,
            avif_speed: avifSpeed,
            output,
        };
        try {
            await imageOptimizerRepository.convert(activeRoot, request);
        } catch (e) {
            setError(String(e));
        }
    }, [activeRoot, selectedEntries, format, quality, lossless, avifSpeed, output]);

    useEffect(() => {
        if (converting && progress && progress.total > 0 && progress.done >= progress.total) {
            setConverting(false);
            setShowSummary(true);
        }
    }, [converting, progress]);

    const cancelConvert = useCallback(async () => {
        await imageOptimizerRepository.cancel();
        setConverting(false);
    }, []);

    const openCompare = useCallback(
        async (path: string) => {
            if (!activeRoot) return;
            setComparePath(path);
            setCompareResult('loading');
            try {
                const result = await imageOptimizerRepository.compare(activeRoot, path, compareFormat, quality, avifSpeed);
                setCompareResult(result);
            } catch (e) {
                setError(String(e));
                setComparePath(null);
                setCompareResult(null);
            }
        },
        [activeRoot, compareFormat, quality, avifSpeed],
    );

    const originalSizes = useMemo(() => Object.fromEntries(images.map((i) => [i.path, i.size])), [images]);
    const summary = useMemo(() => summarizeConvertResults(convertResults, originalSizes), [convertResults, originalSizes]);

    const snippetTargets: SnippetTarget[] = useMemo(() => {
        const byPath = new Map<string, SnippetTarget>();
        for (const item of convertResults) {
            if (!item.out_path) continue;
            const entry = images.find((i) => i.path === item.path);
            const existing = byPath.get(item.path) ?? { sourcePath: item.path, width: entry?.width ?? 0 };
            if (item.format === 'webp') existing.webpPath = item.out_path;
            if (item.format === 'avif') existing.avifPath = item.out_path;
            byPath.set(item.path, existing);
        }
        return [...byPath.values()];
    }, [convertResults, images]);

    const status = images.length > 0
        ? `${images.length} images${truncated ? ' (truncated)' : ''} · est. −${formatBytes(Math.max(0, savings.savedBytes))}`
        : undefined;

    return (
        <ModulePanelShell
            moduleId="image-optimizer"
            title="Image Optimizer"
            codicon="file-media"
            status={status}
            actions={
                <>
                    <button type="button" className="settings-button" onClick={refreshScan} disabled={loading || converting}>
                        Rescan
                    </button>
                    <button
                        type="button"
                        className="settings-button success"
                        disabled={converting || selectedEntries.length === 0}
                        onClick={startConvert}
                    >
                        Convert selected ({selectedEntries.length})
                    </button>
                </>
            }
        >
            {!activeRoot && <PanelEmptyState codicon="file-media" message="Open a folder to use Image Optimizer." />}
            {activeRoot && error && <PanelErrorBanner message={error} />}
            {activeRoot && !error && loading && <PanelSpinner />}
            {activeRoot && !error && !loading && images.length === 0 && (
                <PanelEmptyState codicon="file-media" message="No raster images (png/jpg/gif/bmp/tiff) found in this workspace." />
            )}
            {activeRoot && !error && !loading && images.length > 0 && (
                <div style={{ height: '100%', display: 'flex', flexDirection: 'column', position: 'relative' }}>
                    <div style={{ display: 'flex', gap: 16, alignItems: 'center', padding: '8px 12px', borderBottom: '1px solid var(--color-border)', fontSize: 11, flexWrap: 'wrap' }}>
                        <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                            Format
                            <select
                                className="settings-select"
                                value={format}
                                onChange={(e) => {
                                    const next = e.target.value as ImgOptState['format'];
                                    setFormat(next);
                                    persistState({ format: next });
                                }}
                            >
                                <option value="webp">WebP</option>
                                <option value="avif">AVIF</option>
                                <option value="both">Both</option>
                            </select>
                        </label>
                        <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                            Quality {quality}
                            <input
                                type="range"
                                min={1}
                                max={100}
                                value={quality}
                                onChange={(e) => {
                                    const next = Number(e.target.value);
                                    setQuality(next);
                                    persistState({ quality: next });
                                }}
                            />
                        </label>
                        {format !== 'avif' && (
                            <label style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                                <input
                                    type="checkbox"
                                    checked={lossless}
                                    onChange={(e) => {
                                        setLossless(e.target.checked);
                                        persistState({ lossless: e.target.checked });
                                    }}
                                />
                                lossless
                            </label>
                        )}
                        {format !== 'webp' && (
                            <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                                AVIF speed {avifSpeed}
                                <input
                                    type="range"
                                    min={1}
                                    max={10}
                                    value={avifSpeed}
                                    onChange={(e) => {
                                        const next = Number(e.target.value);
                                        setAvifSpeed(next);
                                        persistState({ avif_speed: next });
                                    }}
                                />
                            </label>
                        )}
                        <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                            Output
                            <select
                                className="settings-select"
                                value={output.mode}
                                onChange={(e) => {
                                    const next: OutputMode = e.target.value === 'dir' ? { mode: 'dir', dir: 'optimized' } : { mode: 'alongside' };
                                    setOutput(next);
                                    persistState({ output: next });
                                }}
                            >
                                <option value="alongside">alongside</option>
                                <option value="dir">dir…</option>
                            </select>
                        </label>
                        {output.mode === 'dir' && (
                            <input
                                className="settings-input"
                                style={{ width: 140 }}
                                value={output.dir}
                                onChange={(e) => {
                                    const next: OutputMode = { mode: 'dir', dir: e.target.value };
                                    setOutput(next);
                                    persistState({ output: next });
                                }}
                            />
                        )}
                    </div>

                    <div style={{ flex: 1, overflowY: 'auto' }}>
                        {images.map((entry) => {
                            const key = estimateCacheKey(entry.path, singleFormat, quality, lossless);
                            const est = estimating.has(entry.path) ? 'loading' : (estimates.get(key) ?? null);
                            return (
                                <ImageRow
                                    key={entry.path}
                                    entry={entry}
                                    checked={selected.has(entry.path)}
                                    onToggle={toggleRow}
                                    estimate={entry.has_webp || entry.has_avif ? null : est}
                                    thumbnailUrl={activeRoot ? imageAssetUrl(activeRoot, entry.path) : ''}
                                    onCompare={openCompare}
                                />
                            );
                        })}
                    </div>

                    {converting && progress && (
                        <div style={{ padding: '8px 12px', borderTop: '1px solid var(--color-border)', fontSize: 11, display: 'flex', alignItems: 'center', gap: 10 }}>
                            <div style={{ flex: 1, height: 6, background: 'var(--color-surface-raised)', borderRadius: 3, overflow: 'hidden' }}>
                                <div
                                    style={{
                                        width: `${progress.total > 0 ? (progress.done / progress.total) * 100 : 0}%`,
                                        height: '100%',
                                        background: 'var(--color-accent-blue)',
                                    }}
                                />
                            </div>
                            <span>
                                {progress.done}/{progress.total}
                            </span>
                            <button type="button" className="settings-button danger" onClick={cancelConvert}>
                                Cancel
                            </button>
                        </div>
                    )}

                    {showSummary && !converting && (
                        <ConvertSummary
                            summary={summary}
                            onOpenSnippets={() => setShowSnippets(true)}
                            onDismiss={() => setShowSummary(false)}
                        />
                    )}

                    {comparePath && (
                        <CompareDrawer
                            path={comparePath}
                            originalUrl={activeRoot ? imageAssetUrl(activeRoot, comparePath) : ''}
                            originalSize={images.find((i) => i.path === comparePath)?.size ?? 0}
                            result={compareResult}
                            format={compareFormat}
                            onClose={() => {
                                setComparePath(null);
                                setCompareResult(null);
                            }}
                        />
                    )}

                    {showSnippets && <SnippetsDialog targets={snippetTargets} onClose={() => setShowSnippets(false)} />}
                </div>
            )}
        </ModulePanelShell>
    );
};

export default ImageOptimizerPanel;
