import React from 'react';
import type { FindingSeverity } from '../../../domain/modules/findings';

const COLORS: Record<FindingSeverity, string> = {
    critical: 'var(--color-accent-red, #f87171)',
    high: 'var(--color-accent-red, #f87171)',
    medium: 'var(--color-accent-yellow, #fbbf24)',
    low: 'var(--color-accent-blue, #60a5fa)',
    info: 'var(--color-text-muted)',
};

const SeverityBadge: React.FC<{ severity: FindingSeverity }> = ({ severity }) => (
    <span
        className="settings-badge"
        style={{
            background: 'transparent',
            border: `1px solid ${COLORS[severity]}`,
            color: COLORS[severity],
            fontSize: 9,
            textTransform: 'uppercase',
            fontWeight: 700,
        }}
    >
        {severity}
    </span>
);

export default SeverityBadge;
