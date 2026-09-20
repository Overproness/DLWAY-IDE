// Core Web Vitals row — pass/needs-improvement/fail per Google's published
// thresholds (classifyVital), not a re-derivation of Lighthouse's own
// per-metric sub-scores.

import React from 'react';
import type { LhVitals } from '../../../domain/modules/lighthouse';
import { classifyVital, formatVital, type VitalKey } from '../../../application/modules/lighthouse/service';

export interface VitalsRowProps {
    vitals: LhVitals;
}

const VITAL_LABELS: Record<VitalKey, string> = { lcp: 'LCP', cls: 'CLS', tbt: 'TBT', fcp: 'FCP', si: 'SI', tti: 'TTI' };
const RATING_ICON: Record<string, string> = { good: '✓', 'needs-improvement': '⚠', poor: '✗' };
const RATING_COLOR: Record<string, string> = { good: 'var(--color-accent-green)', 'needs-improvement': 'var(--color-accent-yellow)', poor: 'var(--color-accent-red)' };

const VitalsRow: React.FC<VitalsRowProps> = ({ vitals }) => (
    <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', fontFamily: 'var(--font-mono)', fontSize: 12 }}>
        {(Object.keys(VITAL_LABELS) as VitalKey[]).map((key) => {
            const value = vitals[key];
            const rating = classifyVital(key, value);
            return (
                <span key={key} style={{ color: RATING_COLOR[rating] }}>
                    {VITAL_LABELS[key]} {formatVital(key, value)} {RATING_ICON[rating]}
                </span>
            );
        })}
    </div>
);

export default VitalsRow;
