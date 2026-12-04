// The Data Hub's column profile on the desktop (docs/native-port/03 step 5): on the native engine, Rust runs the web's
// own profiling SQL (one aggregate, then a histogram or top values per column) in one call instead of one round trip
// per query, and the profile is built here exactly as the web builds it (same bucket labels, same kinds). Any other
// engine (the WebAssembly one, for data read over the network) uses the web's code unchanged.
import { invoke } from '@tauri-apps/api/core';
import type { ColumnProfile, NumericSummary } from '@/lib/dataHub/eda';
import type { EngineColumn, EngineHandle } from '@/lib/dataHub/engine/types';
import { profileTableSql as webProfileTableSql } from '../../../../../vendor/lib/dataHub/engine/profile';
import { nativeSessionOf } from '../../../../platform/engine/session';

const NUMERIC_TYPE_PREFIXES = ['Int', 'Uint', 'Float', 'Decimal'];
const isNumericType = (type: string) => NUMERIC_TYPE_PREFIXES.some((p) => type.startsWith(p));
const BOOLEAN_TOKENS = new Set(['true', 'false', 'yes', 'no', '0', '1']);

// The web's formatNum (lib/dataHub/engine/profile.ts and eda.ts): the labels must be the same.
function formatNum(n: number): string {
    if (Math.abs(n) >= 1000) return n.toFixed(0);
    if (Number.isInteger(n)) return String(n);
    return n.toFixed(2);
}

interface NativeColumn {
    nonNull: number;
    distinct: number;
    stats?: (number | null)[];
    buckets?: number[];
    top?: [string, number][];
}

/** Builds the web's ColumnProfile[] from what Rust measured. Exported for tests. */
export function profilesFrom(columns: EngineColumn[], measured: { total: number; columns: NativeColumn[] }): ColumnProfile[] {
    const total = measured.total;
    return columns.map((column, i) => {
        const m = measured.columns[i];
        const nonNull = m.nonNull;
        const distinct = m.distinct;
        if (nonNull === 0) return { header: column.name, kind: 'empty', count: total, missing: total, distinct: 0 };
        if (isNumericType(column.type)) {
            const stats = m.stats ?? [];
            const zero = (v: number | null | undefined) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
            const [lo, hi, mean, std, median] = [0, 1, 2, 3, 4].map((k) => zero(stats[k]));
            const shape = (v: number | null | undefined) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
            let histogram: NumericSummary['histogram'];
            if (lo === hi) histogram = [{ bucket: formatNum(lo), count: nonNull }];
            else {
                const width = (hi - lo) / 8;
                const counts = m.buckets ?? new Array(8).fill(0);
                histogram = counts.map((count, k) => ({ bucket: `${formatNum(lo + k * width)}-${formatNum(lo + (k + 1) * width)}`, count }));
            }
            return {
                header: column.name,
                kind: 'numeric',
                count: total,
                missing: total - nonNull,
                distinct,
                numeric: { min: lo, max: hi, mean, median, std, n: nonNull, skewness: shape(stats[5]), kurtosis: shape(stats[6]), histogram },
            };
        }
        const topValues = (m.top ?? []).map(([value, count]) => ({ value: String(value), count }));
        const topSum = topValues.reduce((sum, v) => sum + v.count, 0);
        const isBoolean = distinct > 0 && distinct <= 2 && topValues.every((v) => BOOLEAN_TOKENS.has(v.value.trim().toLowerCase()));
        return { header: column.name, kind: isBoolean ? 'boolean' : 'categorical', count: total, missing: total - nonNull, distinct, categorical: { topValues, otherCount: nonNull - topSum } };
    });
}

export async function profileTableSql(engine: EngineHandle, tableSql: string, columns: EngineColumn[]): Promise<ColumnProfile[]> {
    if (columns.length === 0) return [];
    const session = nativeSessionOf(engine);
    if (session === null) return webProfileTableSql(engine, tableSql, columns);
    try {
        const measured = await invoke<{ total: number; columns: NativeColumn[] }>('engine_profile', {
            session,
            tableSql,
            columns: columns.map((c) => ({ name: c.name, numeric: isNumericType(c.type) })),
        });
        return profilesFrom(columns, measured);
    } catch (error) {
        throw error instanceof Error ? error : new Error(String(error));
    }
}
