// Live dashboard tab: hit-ratio trend + memory sparkline + a stat row,
// sampled every ~2s from the backend poller (see CachingTesterPanel).

import React, { useMemo } from 'react';
import type { CacheStats } from '../../../domain/modules/cachingTester';
import { extractSeries, formatBytes, formatOpsPerSec, formatPct } from '../../../application/modules/cachingTester/service';
import { LineChart, Sparkline } from '../charts';

export interface CacheDashboardProps {
    samples: CacheStats[];
}

const CacheDashboard: React.FC<CacheDashboardProps> = ({ samples }) => {
    const latest = samples[samples.length - 1] ?? null;
    const hitRatioSeries = useMemo(() => extractSeries(samples, 'hit_ratio'), [samples]);
    const memSeries = useMemo(() => extractSeries(samples, 'mem_used'), [samples]);

    if (!latest) {
        return <div style={{ padding: 16, fontSize: 11, opacity: 0.6 }}>No samples yet — start live sampling to see the dashboard.</div>;
    }

    return (
        <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap' }}>
                <div style={{ flex: 1, minWidth: 280 }}>
                    <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 6 }}>Hit ratio (live)</div>
                    <LineChart x={samples.map((_, i) => i)} series={[{ name: 'Hit ratio', values: hitRatioSeries }]} yTickFormat={(v) => formatPct(v)} width={420} height={160} areaFill />
                </div>
                <div style={{ minWidth: 160 }}>
                    <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 6 }}>Memory used</div>
                    <Sparkline values={memSeries} width={160} height={40} />
                    <div style={{ fontSize: 10, opacity: 0.7, marginTop: 4 }}>
                        {formatBytes(latest.mem_used)} / {formatBytes(latest.mem_peak)} peak
                    </div>
                </div>
            </div>

            <div style={{ display: 'flex', gap: 20, flexWrap: 'wrap', fontFamily: 'var(--font-mono)', fontSize: 12 }}>
                <span>hits {latest.hits.toLocaleString()}</span>
                <span>misses {latest.misses.toLocaleString()}</span>
                <span>ops/s {formatOpsPerSec(latest.ops_per_sec)}</span>
                <span>evicted {latest.evicted.toLocaleString()}</span>
                <span>expired {latest.expired.toLocaleString()}</span>
                <span>clients {latest.clients}</span>
                {latest.fragmentation != null && <span>frag {latest.fragmentation.toFixed(2)}x</span>}
            </div>
        </div>
    );
};

export default CacheDashboard;
