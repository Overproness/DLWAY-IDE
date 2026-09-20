import { describe, it, expect } from 'vitest';
import { parseFilterDsl, filterRuns, discoverParamKeys, discoverMetricKeys, leaderboard, paramDiff, metricCompare } from '../service';
import type { Run } from '../../../../domain/modules/experiments';

function run(overrides: Partial<Run> = {}): Run {
    return {
        id: 'run1',
        experimentId: 'exp1',
        name: 'bold-fox-14',
        status: 'FINISHED',
        startedAt: '2026-01-01T00:00:00Z',
        params: {},
        metrics: {},
        tags: {},
        ...overrides,
    };
}

describe('parseFilterDsl', () => {
    it('parses a status clause', () => {
        expect(parseFilterDsl('status:done')).toEqual([{ kind: 'status', value: 'done' }]);
    });

    it('parses a metric clause with a comparison operator', () => {
        expect(parseFilterDsl('metric:acc>0.9')).toEqual([{ kind: 'metric', key: 'acc', op: '>', value: '0.9' }]);
    });

    it('parses a param clause', () => {
        expect(parseFilterDsl('param:lr<0.01')).toEqual([{ kind: 'param', key: 'lr', op: '<', value: '0.01' }]);
    });

    it('parses a bare token as free text', () => {
        expect(parseFilterDsl('bold-fox')).toEqual([{ kind: 'text', value: 'bold-fox' }]);
    });

    it('parses multiple space-separated clauses', () => {
        expect(parseFilterDsl('status:done metric:acc>0.9')).toHaveLength(2);
    });

    it('ignores extra whitespace', () => {
        expect(parseFilterDsl('  status:done   metric:acc>0.9  ')).toHaveLength(2);
    });

    it('returns an empty array for an empty filter', () => {
        expect(parseFilterDsl('')).toEqual([]);
    });
});

describe('filterRuns', () => {
    const runs = [
        run({ id: 'a', name: 'bold-fox', status: 'FINISHED', metrics: { acc: 0.95 }, params: { lr: '0.001' } }),
        run({ id: 'b', name: 'calm-owl', status: 'FAILED', metrics: { acc: 0.5 }, params: { lr: '0.01' } }),
    ];

    it('returns all runs when the filter is empty', () => {
        expect(filterRuns(runs, '')).toHaveLength(2);
    });

    it('filters by status substring (case-insensitive)', () => {
        expect(filterRuns(runs, 'status:failed').map((r) => r.id)).toEqual(['b']);
    });

    it('filters by a numeric metric comparison', () => {
        expect(filterRuns(runs, 'metric:acc>0.9').map((r) => r.id)).toEqual(['a']);
    });

    it('filters by a numeric param comparison', () => {
        expect(filterRuns(runs, 'param:lr<0.005').map((r) => r.id)).toEqual(['a']);
    });

    it('drops runs missing the referenced metric entirely', () => {
        expect(filterRuns(runs, 'metric:loss<1')).toEqual([]);
    });

    it('filters by free-text run name', () => {
        expect(filterRuns(runs, 'owl').map((r) => r.id)).toEqual(['b']);
    });

    it('combines multiple clauses with AND', () => {
        expect(filterRuns(runs, 'status:finished metric:acc>0.9').map((r) => r.id)).toEqual(['a']);
        expect(filterRuns(runs, 'status:finished metric:acc>0.99')).toEqual([]);
    });

    it('treats param equality as numeric when both sides look numeric', () => {
        expect(filterRuns(runs, 'param:lr=0.001').map((r) => r.id)).toEqual(['a']);
    });

    it('falls back to substring match for non-numeric param equality', () => {
        const withStringParam = [run({ id: 'c', params: { model: 'resnet18' } })];
        expect(filterRuns(withStringParam, 'param:model=resnet').map((r) => r.id)).toEqual(['c']);
    });
});

describe('discoverParamKeys / discoverMetricKeys', () => {
    it('discovers the union of keys across all runs, sorted', () => {
        const runs = [run({ params: { lr: '0.01' }, metrics: { acc: 0.9 } }), run({ id: 'b', params: { epochs: '20' }, metrics: { loss: 0.1 } })];
        expect(discoverParamKeys(runs)).toEqual(['epochs', 'lr']);
        expect(discoverMetricKeys(runs)).toEqual(['acc', 'loss']);
    });

    it('returns an empty array for no runs', () => {
        expect(discoverParamKeys([])).toEqual([]);
    });
});

describe('leaderboard', () => {
    const runs = [
        run({ id: 'a', metrics: { acc: 0.8 } }),
        run({ id: 'b', metrics: { acc: 0.95 } }),
        run({ id: 'c', metrics: {} }),
        run({ id: 'd', metrics: { acc: 0.6 } }),
    ];

    it('ranks runs descending by default, excluding runs missing the metric', () => {
        const board = leaderboard(runs, 'acc');
        expect(board.map((e) => e.run.id)).toEqual(['b', 'a', 'd']);
        expect(board[0].rank).toBe(1);
    });

    it('supports ascending order', () => {
        const board = leaderboard(runs, 'acc', 'asc');
        expect(board.map((e) => e.run.id)).toEqual(['d', 'a', 'b']);
    });
});

describe('paramDiff', () => {
    it('flags keys whose values differ across runs', () => {
        const runs = [run({ id: 'a', params: { lr: '0.001', model: 'mlp' } }), run({ id: 'b', params: { lr: '0.003', model: 'mlp' } })];
        const diff = paramDiff(runs);
        const lr = diff.find((d) => d.key === 'lr')!;
        const model = diff.find((d) => d.key === 'model')!;
        expect(lr.differs).toBe(true);
        expect(model.differs).toBe(false);
        expect(lr.values).toEqual({ a: '0.001', b: '0.003' });
    });

    it('treats a missing key on one run as differing', () => {
        const runs = [run({ id: 'a', params: { lr: '0.001' } }), run({ id: 'b', params: {} })];
        const diff = paramDiff(runs);
        expect(diff.find((d) => d.key === 'lr')!.differs).toBe(true);
    });
});

describe('metricCompare', () => {
    it('builds one row per discovered metric key with per-run values', () => {
        const runs = [run({ id: 'a', metrics: { acc: 0.9, loss: 0.1 } }), run({ id: 'b', metrics: { acc: 0.8 } })];
        const rows = metricCompare(runs);
        const acc = rows.find((r) => r.key === 'acc')!;
        expect(acc.values).toEqual({ a: 0.9, b: 0.8 });
        const loss = rows.find((r) => r.key === 'loss')!;
        expect(loss.values.b).toBeUndefined();
    });
});
