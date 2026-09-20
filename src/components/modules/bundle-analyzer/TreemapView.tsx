// Treemap tab: chunk-level squarified treemap with a breadcrumb to drill
// from "all chunks" into one chunk's modules, per plan 09 §3.

import React, { useMemo, useState } from 'react';
import type { BundleAnalysis, BundleChunk } from '../../../domain/modules/bundleAnalyzer';
import { chunkToTreemapItems, formatBytes } from '../../../application/modules/bundleAnalyzer/service';
import { Treemap } from '../charts';

export interface TreemapViewProps {
    analysis: BundleAnalysis;
}

const TreemapView: React.FC<TreemapViewProps> = ({ analysis }) => {
    const [activeChunkId, setActiveChunkId] = useState<string | null>(null);
    const activeChunk = useMemo<BundleChunk | null>(
        () => (activeChunkId ? (analysis.chunks.find((c) => c.id === activeChunkId) ?? null) : null),
        [analysis.chunks, activeChunkId],
    );

    const chunkLevelItems = useMemo(
        () =>
            analysis.chunks
                .filter((c) => c.raw > 0)
                .map((c) => ({
                    id: c.id,
                    value: c.raw,
                    label: c.name,
                    color: c.initial ? 'var(--chart-cat-1)' : 'var(--chart-cat-2)',
                    meta: `${formatBytes(c.raw)} raw${c.gzip > 0 ? ` · ${formatBytes(c.gzip)} gzip` : ''} · ${c.modules.length} modules`,
                })),
        [analysis.chunks],
    );

    const moduleLevelItems = useMemo(() => (activeChunk ? chunkToTreemapItems(activeChunk) : []), [activeChunk]);

    return (
        <div style={{ padding: 12, height: '100%', display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ fontSize: 11, display: 'flex', gap: 4, alignItems: 'center' }}>
                <span
                    style={{ cursor: activeChunk ? 'pointer' : 'default', color: activeChunk ? 'var(--color-accent-blue)' : undefined }}
                    onClick={() => setActiveChunkId(null)}
                >
                    all chunks
                </span>
                {activeChunk && (
                    <>
                        <span style={{ opacity: 0.5 }}>▸</span>
                        <span>{activeChunk.name}</span>
                    </>
                )}
            </div>
            <div style={{ flex: 1, minHeight: 0 }}>
                {!activeChunk && chunkLevelItems.length === 0 && (
                    <div style={{ fontSize: 11, opacity: 0.6, padding: 16 }}>No chunk data to display.</div>
                )}
                {!activeChunk && chunkLevelItems.length > 0 && (
                    <Treemap items={chunkLevelItems} width={720} height={360} valueFormat={formatBytes} onSelect={(item) => setActiveChunkId(item.id)} />
                )}
                {activeChunk && moduleLevelItems.length === 0 && (
                    <div style={{ fontSize: 11, opacity: 0.6, padding: 16 }}>This chunk has no sized modules.</div>
                )}
                {activeChunk && moduleLevelItems.length > 0 && (
                    <Treemap items={moduleLevelItems} width={720} height={360} valueFormat={formatBytes} />
                )}
            </div>
        </div>
    );
};

export default TreemapView;
