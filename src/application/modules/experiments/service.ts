// Experiment Tracker — filter-DSL parser/evaluator, dynamic column
// discovery, leaderboard sort, and compare (param-diff + metric-compare)
// logic. All pure and unit-tested; the panel only renders these results.
//
// Filter DSL (this module's own concrete syntax — the plan's UX mockup is
// informal shorthand, this is the actual grammar): whitespace-separated
// clauses, each either `status:<substring>`, `metric:<key><op><value>`,
// `param:<key><op><value>` (op is one of `>`, `<`, `>=`, `<=`, `=`), or a
// bare word matching the run name/id. All clauses must match (AND).

import type { Run } from '../../../domain/modules/experiments';

export type FilterOp = '>=' | '<=' | '>' | '<' | '=';

export type FilterClause =
    | { kind: 'status'; value: string }
    | { kind: 'text'; value: string }
    | { kind: 'metric' | 'param'; key: string; op: FilterOp; value: string };

const KV_CLAUSE_RE = /^(metric|param):([^><=]+)(>=|<=|>|<|=)(.*)$/;

export function parseFilterDsl(input: string): FilterClause[] {
    const tokens = input.trim().split(/\s+/).filter(Boolean);
    const clauses: FilterClause[] = [];
    for (const token of tokens) {
        if (token.startsWith('status:')) {
            clauses.push({ kind: 'status', value: token.slice('status:'.length) });
            continue;
        }
        const m = token.match(KV_CLAUSE_RE);
        if (m) {
            const [, kind, key, op, value] = m;
            clauses.push({ kind: kind as 'metric' | 'param', key, op: op as FilterOp, value });
            continue;
        }
        clauses.push({ kind: 'text', value: token });
    }
    return clauses;
}

function coerceNumber(s: string | undefined): number | null {
    if (s === undefined || s.trim() === '') return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
}

function compareNumeric(a: number, op: FilterOp, b: number): boolean {
    switch (op) {
        case '>':
            return a > b;
        case '<':
            return a < b;
        case '>=':
            return a >= b;
        case '<=':
            return a <= b;
        case '=':
            return a === b;
    }
}

function matchesClause(run: Run, clause: FilterClause): boolean {
    switch (clause.kind) {
        case 'status':
            return run.status.toLowerCase().includes(clause.value.toLowerCase());
        case 'text':
            return run.name.toLowerCase().includes(clause.value.toLowerCase()) || run.id.toLowerCase().includes(clause.value.toLowerCase());
        case 'metric': {
            const v = run.metrics[clause.key];
            if (v === undefined) return false;
            const target = coerceNumber(clause.value);
            if (target === null) return true;
            return compareNumeric(v, clause.op, target);
        }
        case 'param': {
            const raw = run.params[clause.key];
            if (raw === undefined) return false;
            const rawNum = coerceNumber(raw);
            const targetNum = coerceNumber(clause.value);
            if (clause.op === '=') {
                if (rawNum !== null && targetNum !== null) return rawNum === targetNum;
                return raw.toLowerCase().includes(clause.value.toLowerCase());
            }
            // Ordering comparisons only make sense on numeric-looking values.
            if (rawNum === null || targetNum === null) return false;
            return compareNumeric(rawNum, clause.op, targetNum);
        }
    }
}

export function filterRuns(runs: Run[], filterText: string): Run[] {
    const clauses = parseFilterDsl(filterText);
    if (clauses.length === 0) return runs;
    return runs.filter((run) => clauses.every((c) => matchesClause(run, c)));
}

// --- dynamic column discovery -------------------------------------------

export function discoverParamKeys(runs: Run[]): string[] {
    const set = new Set<string>();
    for (const r of runs) for (const k of Object.keys(r.params)) set.add(k);
    return [...set].sort();
}

export function discoverMetricKeys(runs: Run[]): string[] {
    const set = new Set<string>();
    for (const r of runs) for (const k of Object.keys(r.metrics)) set.add(k);
    return [...set].sort();
}

// --- leaderboard ---------------------------------------------------------

export interface LeaderboardEntry {
    run: Run;
    rank: number;
    value: number;
}

export function leaderboard(runs: Run[], metricKey: string, direction: 'desc' | 'asc' = 'desc'): LeaderboardEntry[] {
    const withMetric = runs.filter((r) => typeof r.metrics[metricKey] === 'number');
    const sorted = [...withMetric].sort((a, b) => (direction === 'desc' ? b.metrics[metricKey] - a.metrics[metricKey] : a.metrics[metricKey] - b.metrics[metricKey]));
    return sorted.map((run, i) => ({ run, rank: i + 1, value: run.metrics[metricKey] }));
}

// --- compare: param diff + metric comparison ------------------------------
//
// A full parallel-coordinates chart + multi-run curve overlay (the plan's
// "Compare" mockup) is a documented v1 cut: `LineChart` (the shared chart
// kit) shares one x-axis across all series, which doesn't fit runs with
// different epoch counts without either truncating or falsifying data —
// see RunDetailDrawer for full per-run curves instead. Compare here is the
// param-diff table + a final-metrics side-by-side table, both real and
// exact.

export interface ParamDiffRow {
    key: string;
    values: Record<string, string | undefined>;
    differs: boolean;
}

export function paramDiff(runs: Run[]): ParamDiffRow[] {
    return discoverParamKeys(runs).map((key) => {
        const values: Record<string, string | undefined> = {};
        for (const r of runs) values[r.id] = r.params[key];
        const distinct = new Set(Object.values(values));
        return { key, values, differs: distinct.size > 1 };
    });
}

export interface MetricCompareRow {
    key: string;
    values: Record<string, number | undefined>;
}

export function metricCompare(runs: Run[]): MetricCompareRow[] {
    return discoverMetricKeys(runs).map((key) => {
        const values: Record<string, number | undefined> = {};
        for (const r of runs) values[r.id] = r.metrics[key];
        return { key, values };
    });
}
