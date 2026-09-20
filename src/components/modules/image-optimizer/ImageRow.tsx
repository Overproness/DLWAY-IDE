// One row in the Image Optimizer's file list: checkbox, thumbnail, path,
// dimensions, current size -> estimated size, and a "compare" link.

import React from 'react';
import type { ImageEntry, ImageEstimate } from '../../../domain/modules/imageOptimizer';
import { formatBytes } from '../../../application/modules/imageOptimizer/service';

export interface ImageRowProps {
    entry: ImageEntry;
    checked: boolean;
    onToggle: (path: string) => void;
    estimate: ImageEstimate | null | 'loading';
    thumbnailUrl: string;
    onCompare: (path: string) => void;
}

const ImageRow: React.FC<ImageRowProps> = ({ entry, checked, onToggle, estimate, thumbnailUrl, onCompare }) => {
    const hasEstimate = estimate && estimate !== 'loading';
    const delta = hasEstimate ? estimate.estimated_size - entry.size : 0;
    const pct = hasEstimate && entry.size > 0 ? (delta / entry.size) * 100 : 0;
    const larger = hasEstimate && delta >= 0;
    const alreadyOptimized = entry.has_webp || entry.has_avif;

    return (
        <div
            style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                padding: '6px 8px',
                borderBottom: '1px solid var(--color-border)',
                fontSize: 11,
            }}
        >
            <input type="checkbox" checked={checked} onChange={() => onToggle(entry.path)} />
            <img
                src={thumbnailUrl}
                alt=""
                width={32}
                height={32}
                style={{ objectFit: 'cover', borderRadius: 'var(--radius-sm)', background: 'var(--color-surface-raised)', flexShrink: 0 }}
            />
            <span style={{ fontFamily: 'var(--font-mono)', flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {entry.path}
            </span>
            <span style={{ opacity: 0.7, width: 90, flexShrink: 0 }}>
                {entry.width}×{entry.height}
            </span>
            <span style={{ width: 200, flexShrink: 0 }}>
                {alreadyOptimized ? (
                    <span style={{ opacity: 0.6 }}>
                        {entry.has_webp ? 'webp exists' : 'avif exists'} · {formatBytes(entry.size)}
                    </span>
                ) : estimate === 'loading' ? (
                    <span style={{ opacity: 0.5 }}>estimating…</span>
                ) : hasEstimate ? (
                    <span>
                        {formatBytes(entry.size)} → ~{formatBytes(estimate.estimated_size)}{' '}
                        <span style={{ color: larger ? 'var(--color-accent-yellow)' : 'var(--color-accent-green)' }}>
                            ({pct >= 0 ? '+' : ''}
                            {pct.toFixed(0)}%)
                        </span>
                        {larger && <span title="Estimated output is not smaller — skip suggested"> ⚠</span>}
                        {!estimate.exact && <span style={{ opacity: 0.5 }} title="Estimated from a downscaled probe"> ~</span>}
                    </span>
                ) : (
                    <span style={{ opacity: 0.5 }}>{formatBytes(entry.size)}</span>
                )}
            </span>
            <button type="button" className="settings-button" onClick={() => onCompare(entry.path)}>
                compare
            </button>
        </div>
    );
};

export default ImageRow;
