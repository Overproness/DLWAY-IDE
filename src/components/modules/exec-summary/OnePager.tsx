// In-panel React render of the executive summary one-pager — instant,
// no served-HTML iframe needed since it's a single page (see plan §5's
// note: "one page, so in-panel React render is fine and instant; export
// serializes it").

import React from 'react';
import type { ExecSummaryModel } from '../../../domain/modules/execSummary';
import { showsTechnicalDetail, topRisksFor } from '../../../application/modules/execSummary/service';
import RiskPostureBar from './RiskPostureBar';
import TopRiskCard from './TopRiskCard';

export interface OnePagerProps {
    model: ExecSummaryModel;
}

function trendSparkline(trend: ExecSummaryModel['trend']): React.ReactNode {
    if (trend.length < 2) return <div style={{ fontSize: 11, opacity: 0.5 }}>Not enough history yet — snapshot again after some time has passed.</div>;
    const width = 240;
    const height = 60;
    const scores = trend.map((t) => t.risk_score);
    const max = Math.max(...scores, 1);
    const points = trend.map((t, i) => `${(i / (trend.length - 1)) * width},${height - (t.risk_score / max) * height}`).join(' ');
    return (
        <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height} role="img" aria-label="Risk score trend">
            <polyline points={points} fill="none" stroke="#f97316" strokeWidth={2} />
        </svg>
    );
}

const OnePager: React.FC<OnePagerProps> = ({ model }) => {
    const risks = topRisksFor(model);
    const technical = showsTechnicalDetail(model.audience);

    return (
        <div style={{ padding: 16, maxWidth: 640 }}>
            <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 4 }}>Security &amp; Compliance — Executive Summary</div>
            <div style={{ fontSize: 11, opacity: 0.6, marginBottom: 12 }}>Generated {new Date(model.generated_at).toLocaleDateString()}</div>

            <RiskPostureBar model={model} />

            <div style={{ fontSize: 12, marginBottom: 16 }}>{model.verdict}</div>

            <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>Top Risks</div>
            {risks.length === 0 ? (
                <div style={{ fontSize: 11, opacity: 0.6, marginBottom: 16 }}>No significant risks to report.</div>
            ) : (
                <div style={{ marginBottom: 16 }}>
                    {risks.map((r, i) => (
                        <TopRiskCard key={`${r.module}-${r.ruleId}`} risk={r} rank={i + 1} showTechnicalDetail={technical} />
                    ))}
                </div>
            )}

            <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>Trend</div>
            <div style={{ marginBottom: 16 }}>{trendSparkline(model.trend)}</div>

            <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>Compliance Scorecard</div>
            <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', fontSize: 11 }}>
                {model.scorecard.map((s) => (
                    <span key={s.framework}>
                        <strong>{s.framework}:</strong> {s.status}
                    </span>
                ))}
            </div>
        </div>
    );
};

export default OnePager;
