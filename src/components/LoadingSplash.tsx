import React, { useId } from 'react';
import { useLoadingSplash } from '../application/layout/loadingSplash';

// Branded splash card (brand/Artwork/Desktop IDE splash). Shown over the
// workbench, below the title bar so the window can still be moved or closed.
// Paths are the brand SVGs from brand/extracted artwork, inlined.

const DlwaySymbol: React.FC<{ gradientId: string }> = ({ gradientId }) => (
    <svg viewBox="-3 -6 96.64 109" width="88" height="99" aria-hidden>
        <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="0">
                <stop offset="0" stopColor="#9A6CFF" />
                <stop offset="1" stopColor="#DE6EFE" />
            </linearGradient>
        </defs>
        <path
            d="M45.32 -3 L90.64 100 L67.7 100 L45.32 49.14 L22.94 100 L17.37 100 L51.38 18 L13.22 100 L9.72 100 L43.73 18 L5.57 100 L0 100 Z"
            fill={`url(#${gradientId})`}
        />
    </svg>
);

const DlwayWordmark: React.FC = () => (
    <svg viewBox="0 0 410.64 101.77" width="200" height="50" role="img" aria-label="DLWAY">
        <g fill="#FCFBFF">
            <path d="M0 2.89 H37.39 C61.16 2.89 78 22.14 78 42.97 V58.82 C78 79.65 61.16 98.89 37.39 98.89 H0ZM16 17.39 V84.39 H37.2 C50.87 84.39 61.75 73.71 61.75 57.59 V44.19 C61.75 28.08 50.87 17.39 37.2 17.39Z" />
            <path d="M101 2.89 L117.25 2.89 L117.25 84.39 L158.25 84.39 L158.25 98.89 L101 98.89Z" />
            <path d="M145.8 2.89 L163.02 2.89 L189.84 64.21 L217.94 0 L246.03 64.21 L272.86 2.89 L290.06 2.89 L246.81 101.75 L217.94 35.75 L189.06 101.77Z" />
            <path d="M338.41 2.89 L355.62 2.89 L374.52 46.1 L393.43 2.89 L410.63 2.89 L382.75 66.63 L382.75 98.89 L366.5 98.89 L366.5 67.1Z" />
            <path d="M266.19 98.89 L309.46 0 L352.72 98.89 L335.52 98.89 L309.46 39.32 L283.39 98.89 L279.23 98.89 L309.62 25.84 L276.09 98.89 L273.49 98.89 L303.88 25.84 L270.36 98.89Z" />
        </g>
    </svg>
);

const LoadingSplash: React.FC = () => {
    const visible = useLoadingSplash(s => s.visible);
    // Show the most recently started task's status.
    const task = useLoadingSplash(s => s.tasks[s.tasks.length - 1]);
    const gradientId = `dlway-splash-${useId().replace(/:/g, '')}`;

    if (!visible) return null;

    const label = task?.label ?? 'Finishing up…';
    const progress = task?.progress;
    const determinate = typeof progress === 'number' && Number.isFinite(progress);
    const pct = determinate ? Math.round(Math.min(1, Math.max(0, progress)) * 100) : 0;

    return (
        <div className="dlway-splash-backdrop" role="status" aria-live="polite" aria-busy="true">
            <div className="dlway-splash-surface">
                <div className="dlway-splash-brand">
                    <DlwaySymbol gradientId={gradientId} />
                    <DlwayWordmark />
                    <div className="dlway-splash-subtitle">DESKTOP IDE</div>
                </div>
                <div className="dlway-splash-status">
                    <div className="dlway-splash-status-row">
                        <span className="dlway-splash-label">{label}</span>
                        {determinate && <span className="dlway-splash-pct">{pct}%</span>}
                    </div>
                    <div className="dlway-splash-track">
                        {determinate ? (
                            <div className="dlway-splash-fill" style={{ width: `${pct}%` }} />
                        ) : (
                            <div className="dlway-splash-fill dlway-splash-indeterminate" />
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
};

export default LoadingSplash;
