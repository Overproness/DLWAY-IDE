// Bottom compare drawer: original vs. encoded-at-quality, synced zoom,
// byte sizes, and a diff% chip (mean-abs-pixel-diff — an honest simple
// metric, not SSIM; documented in the tooltip).

import React, { useState } from 'react';
import type { CompareResult } from '../../../domain/modules/imageOptimizer';
import { formatBytes } from '../../../application/modules/imageOptimizer/service';

export interface CompareDrawerProps {
    path: string;
    originalUrl: string;
    originalSize: number;
    result: CompareResult | 'loading' | null;
    format: 'webp' | 'avif';
    onClose: () => void;
}

const ZOOM_LEVELS = [1, 2, 4];

const CompareDrawer: React.FC<CompareDrawerProps> = ({ path, originalUrl, originalSize, result, format, onClose }) => {
    const [zoom, setZoom] = useState(1);
    const encodedUrl = result && result !== 'loading' ? `data:image/${format};base64,${result.encoded_base64}` : undefined;

    return (
        <div
            style={{
                position: 'absolute',
                left: 0,
                right: 0,
                bottom: 0,
                height: 320,
                borderTop: '1px solid var(--color-border)',
                background: 'var(--color-surface)',
                display: 'flex',
                flexDirection: 'column',
                zIndex: 10,
            }}
        >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '6px 10px', borderBottom: '1px solid var(--color-border)', fontSize: 11 }}>
                <span style={{ fontFamily: 'var(--font-mono)', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{path}</span>
                {ZOOM_LEVELS.map((z) => (
                    <button
                        key={z}
                        type="button"
                        className="settings-button"
                        style={{ fontWeight: zoom === z ? 700 : 400 }}
                        onClick={() => setZoom(z)}
                    >
                        {z}x
                    </button>
                ))}
                {result && result !== 'loading' && result.diff_pct != null && (
                    <span
                        title="Mean absolute pixel difference on a shared probe resolution — an approximation, not SSIM."
                        style={{ padding: '2px 8px', borderRadius: 'var(--radius-sm)', background: 'var(--color-surface-raised)' }}
                    >
                        diff {result.diff_pct.toFixed(1)}%
                    </span>
                )}
                <button type="button" className="settings-button" onClick={onClose}>
                    Close
                </button>
            </div>
            <div style={{ flex: 1, display: 'flex', overflow: 'auto' }}>
                <div style={{ flex: 1, borderRight: '1px solid var(--color-border)', overflow: 'auto', display: 'flex', flexDirection: 'column', alignItems: 'center', padding: 8 }}>
                    <div style={{ fontSize: 10, opacity: 0.7, marginBottom: 4 }}>original · {formatBytes(originalSize)}</div>
                    <img
                        src={originalUrl}
                        alt=""
                        style={{ transform: `scale(${zoom})`, transformOrigin: 'top left', imageRendering: zoom > 1 ? 'pixelated' : 'auto' }}
                    />
                </div>
                <div style={{ flex: 1, overflow: 'auto', display: 'flex', flexDirection: 'column', alignItems: 'center', padding: 8 }}>
                    <div style={{ fontSize: 10, opacity: 0.7, marginBottom: 4 }}>
                        {format} {result && result !== 'loading' ? `· ${formatBytes(result.encoded_size)}` : ''}
                    </div>
                    {result === 'loading' && <div style={{ fontSize: 11, opacity: 0.6 }}>Encoding…</div>}
                    {encodedUrl && (
                        <img
                            src={encodedUrl}
                            alt=""
                            style={{ transform: `scale(${zoom})`, transformOrigin: 'top left', imageRendering: zoom > 1 ? 'pixelated' : 'auto' }}
                        />
                    )}
                </div>
            </div>
        </div>
    );
};

export default CompareDrawer;
