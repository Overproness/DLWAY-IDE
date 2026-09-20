// Score gauges: one Donut per category, colored on Lighthouse's own
// 0-49/50-89/90-100 red/orange/green scale (not this app's accent tokens —
// the whole point is matching what Lighthouse itself would show).

import React from 'react';
import type { LhScores } from '../../../domain/modules/lighthouse';
import { scoreColor } from '../../../application/modules/lighthouse/service';
import { Donut } from '../charts';

export interface ScoreGaugesProps {
    scores: LhScores;
}

const ScoreGauges: React.FC<ScoreGaugesProps> = ({ scores }) => {
    const entries: Array<[string, number | null | undefined]> = [
        ['Perf', scores.performance],
        ['A11y', scores.accessibility],
        ['BP', scores.best_practices],
        ['SEO', scores.seo],
    ];
    if (scores.pwa != null) entries.push(['PWA', scores.pwa]);

    return (
        <div style={{ display: 'flex', gap: 20, flexWrap: 'wrap' }}>
            {entries.map(([label, score]) => {
                const value = score ?? 0;
                const color = scoreColor(value);
                return (
                    <div key={label} style={{ textAlign: 'center' }}>
                        <Donut
                            slices={[
                                { label, value, color },
                                { label: 'gap', value: 100 - value, color: 'var(--color-border)' },
                            ]}
                            centerValue={`${Math.round(value)}`}
                            size={80}
                        />
                        <div style={{ fontSize: 11, marginTop: 4 }}>{label}</div>
                    </div>
                );
            })}
        </div>
    );
};

export default ScoreGauges;
