// Trends tab: score/LCP over time per URL, plus an A/B compare picker.
// Annotates Lighthouse version changes since a major-version bump can
// rename/remove audits (e.g. "v11→v12: TTI removed").

import React, { useMemo, useState } from 'react';
import type { LhRun } from '../../../domain/modules/lighthouse';
import { diffRuns } from '../../../application/modules/lighthouse/service';
import { LineChart } from '../charts';

export interface TrendsViewProps {
    runs: LhRun[];
}

const TrendsView: React.FC<TrendsViewProps> = ({ runs }) => {
    const urls = useMemo(() => [...new Set(runs.map((r) => r.url))], [runs]);
    const [selectedUrl, setSelectedUrl] = useState(urls[0] ?? '');
    const forUrl = useMemo(() => runs.filter((r) => r.url === (selectedUrl || urls[0])).sort((a, b) => a.at.localeCompare(b.at)), [runs, selectedUrl, urls]);

    const [compareA, setCompareA] = useState(0);
    const [compareB, setCompareB] = useState(Math.max(0, forUrl.length - 1));

    const versionChanges = useMemo(() => {
        const changes: string[] = [];
        for (let i = 1; i < forUrl.length; i++) {
            if (forUrl[i].tool_version && forUrl[i - 1].tool_version && forUrl[i].tool_version !== forUrl[i - 1].tool_version) {
                changes.push(`${forUrl[i - 1].tool_version} → ${forUrl[i].tool_version} at run #${i + 1}`);
            }
        }
        return changes;
    }, [forUrl]);

    if (runs.length === 0) {
        return <div style={{ padding: 16, fontSize: 11, opacity: 0.6 }}>No runs recorded yet.</div>;
    }

    const diff = forUrl[compareA] && forUrl[compareB] ? diffRuns(forUrl[compareA], forUrl[compareB]) : null;

    return (
        <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 16, height: '100%', overflowY: 'auto' }}>
            {urls.length > 1 && (
                <select className="settings-select" value={selectedUrl || urls[0]} onChange={(e) => setSelectedUrl(e.target.value)}>
                    {urls.map((u) => (
                        <option key={u} value={u}>
                            {u}
                        </option>
                    ))}
                </select>
            )}

            <div>
                <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 6 }}>Performance score</div>
                <LineChart x={forUrl.map((_, i) => i)} series={[{ name: 'Performance', values: forUrl.map((r) => r.scores.performance) }]} width={480} height={180} areaFill />
            </div>
            <div>
                <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 6 }}>LCP</div>
                <LineChart x={forUrl.map((_, i) => i)} series={[{ name: 'LCP (ms)', values: forUrl.map((r) => r.vitals.lcp) }]} width={480} height={180} />
            </div>

            {versionChanges.length > 0 && (
                <div style={{ fontSize: 10, opacity: 0.7 }}>
                    {versionChanges.map((c, i) => (
                        <div key={i}>Lighthouse version change: {c}</div>
                    ))}
                </div>
            )}

            {forUrl.length >= 2 && (
                <div>
                    <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 6 }}>Compare runs</div>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8 }}>
                        <select className="settings-select" value={compareA} onChange={(e) => setCompareA(Number(e.target.value))}>
                            {forUrl.map((r, i) => (
                                <option key={i} value={i}>
                                    #{i + 1} · {new Date(r.at).toLocaleString()}
                                </option>
                            ))}
                        </select>
                        <span>→</span>
                        <select className="settings-select" value={compareB} onChange={(e) => setCompareB(Number(e.target.value))}>
                            {forUrl.map((r, i) => (
                                <option key={i} value={i}>
                                    #{i + 1} · {new Date(r.at).toLocaleString()}
                                </option>
                            ))}
                        </select>
                    </div>
                    {diff && (
                        <div style={{ fontSize: 11, display: 'flex', gap: 16, flexWrap: 'wrap' }}>
                            <span>Δ perf {diff.performanceDelta >= 0 ? '+' : ''}{diff.performanceDelta.toFixed(0)}</span>
                            <span>Δ LCP {diff.lcpDelta >= 0 ? '+' : ''}{(diff.lcpDelta / 1000).toFixed(1)}s</span>
                            <span>Δ CLS {diff.clsDelta >= 0 ? '+' : ''}{diff.clsDelta.toFixed(2)}</span>
                            <span>Δ TBT {diff.tbtDelta >= 0 ? '+' : ''}{diff.tbtDelta.toFixed(0)}ms</span>
                        </div>
                    )}
                </div>
            )}
        </div>
    );
};

export default TrendsView;
