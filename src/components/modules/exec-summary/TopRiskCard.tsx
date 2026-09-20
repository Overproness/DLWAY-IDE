// One business-language risk card: impact, action, effort, expandable to
// the underlying technical finding ids (see plan §3 "1. Payment data
// exposure — HIGH — fix: encrypt/tokenize").

import React, { useState } from 'react';
import type { BusinessRisk } from '../../../application/modules/execSummary/service';
import { RISK_LEVEL_COLORS, riskLevelLabel } from '../../../application/modules/execSummary/service';

export interface TopRiskCardProps {
    risk: BusinessRisk;
    rank: number;
    showTechnicalDetail: boolean;
}

const TopRiskCard: React.FC<TopRiskCardProps> = ({ risk, rank, showTechnicalDetail }) => {
    const [expanded, setExpanded] = useState(false);
    const color = RISK_LEVEL_COLORS[risk.level] ?? '#6b7280';

    return (
        <div style={{ padding: '10px 12px', border: '1px solid var(--color-border)', borderRadius: 6, marginBottom: 6 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontWeight: 700, fontSize: 12 }}>{rank}.</span>
                <span style={{ fontSize: 12, fontWeight: 600, flex: 1 }}>{risk.title}</span>
                <span className="settings-badge" style={{ fontSize: 9, borderColor: color, color }}>
                    {riskLevelLabel(risk.level)}
                </span>
            </div>
            <div style={{ fontSize: 11, opacity: 0.85, marginTop: 6 }}>{risk.impact}</div>
            <div style={{ fontSize: 11, marginTop: 4 }}>
                <strong>Recommended:</strong> {risk.action} <span style={{ opacity: 0.6 }}>({risk.effort} effort)</span>
            </div>
            {showTechnicalDetail && (
                <div style={{ marginTop: 6 }}>
                    <button type="button" className="settings-button" style={{ fontSize: 9 }} onClick={() => setExpanded((v) => !v)}>
                        {expanded ? 'Hide' : 'Show'} technical detail
                    </button>
                    {expanded && (
                        <div style={{ fontSize: 10, fontFamily: 'var(--font-mono)', opacity: 0.7, marginTop: 4 }}>
                            {risk.module} · {risk.ruleId} · {risk.findingIds.length} finding{risk.findingIds.length === 1 ? '' : 's'}
                        </div>
                    )}
                </div>
            )}
        </div>
    );
};

export default TopRiskCard;
