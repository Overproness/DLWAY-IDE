// Risk posture bar: level + score + trend arrow (see plan §3 "RISK
// POSTURE: ▉ HIGH score 68/100 ▲ from 54").

import React from 'react';
import type { ExecSummaryModel } from '../../../domain/modules/execSummary';
import { riskLevelLabel, trendArrow, RISK_LEVEL_COLORS } from '../../../application/modules/execSummary/service';

export interface RiskPostureBarProps {
    model: ExecSummaryModel;
}

const RiskPostureBar: React.FC<RiskPostureBarProps> = ({ model }) => {
    const color = RISK_LEVEL_COLORS[model.risk_level] ?? '#6b7280';
    const arrow = trendArrow(model.score_delta);

    return (
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: 12, borderLeft: `6px solid ${color}`, background: 'var(--color-active)', borderRadius: 4, marginBottom: 12 }}>
            <span style={{ fontSize: 20, fontWeight: 700, color }}>{riskLevelLabel(model.risk_level)}</span>
            <span style={{ fontSize: 13 }}>
                score {Math.round(model.risk_score)}/100 {arrow}
                {model.score_delta != null && ` from ${Math.round(model.risk_score - model.score_delta)}`}
            </span>
            <span style={{ fontSize: 11, opacity: 0.7, marginLeft: 'auto' }}>
                {model.metrics.open_critical} critical · {model.metrics.open_high} high
                {model.metrics.coverage_pct != null && ` · ${Math.round(model.metrics.coverage_pct)}% NIST coverage`}
            </span>
        </div>
    );
};

export default RiskPostureBar;
