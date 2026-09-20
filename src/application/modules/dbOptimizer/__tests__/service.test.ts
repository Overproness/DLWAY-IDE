import { describe, it, expect } from 'vitest';
import { formatMs, formatRows, flattenPlan, planEdges, heatColor, looksLikeSingleSelect, sortRecommendations } from '../service';
import type { IndexRec, PlanNode } from '../../../../domain/modules/dbOptimizer';

function node(overrides: Partial<PlanNode>): PlanNode {
    return {
        id: '1',
        node_type: 'Seq Scan',
        relation: null,
        cost: { startup: 0, total: 0 },
        rows: 0,
        actual_ms: null,
        actual_rows: null,
        loops: null,
        extra: {},
        children: [],
        warnings: [],
        ...overrides,
    };
}

describe('formatMs', () => {
    it('switches to microseconds under 1ms', () => {
        expect(formatMs(0.5)).toBe('500µs');
    });

    it('formats millisecond and second scale values', () => {
        expect(formatMs(12.345)).toBe('12.3ms');
        expect(formatMs(2500)).toBe('2.50s');
    });
});

describe('formatRows', () => {
    it('scales to K and M', () => {
        expect(formatRows(500)).toBe('500');
        expect(formatRows(12_000)).toBe('12.0K');
        expect(formatRows(3_400_000)).toBe('3.4M');
    });
});

describe('flattenPlan', () => {
    it('assigns depth and pre-order index across a nested tree', () => {
        const root = node({
            id: 'root',
            node_type: 'Nested Loop',
            cost: { startup: 0, total: 500 },
            children: [
                node({ id: 'a', node_type: 'Seq Scan', relation: 'orders', cost: { startup: 0, total: 100 } }),
                node({ id: 'b', node_type: 'Seq Scan', relation: 'items', cost: { startup: 0, total: 400 } }),
            ],
        });
        const flat = flattenPlan(root);
        expect(flat.map((n) => n.id)).toEqual(['root', 'a', 'b']);
        expect(flat[0].depth).toBe(0);
        expect(flat[1].depth).toBe(1);
        expect(flat[1].parentId).toBe('root');
        expect(flat.map((n) => n.order)).toEqual([0, 1, 2]);
    });

    it('computes heat relative to the most expensive node in the tree', () => {
        const root = node({
            id: 'root',
            cost: { startup: 0, total: 1000 },
            children: [node({ id: 'child', cost: { startup: 0, total: 250 } })],
        });
        const flat = flattenPlan(root);
        expect(flat[0].heat).toBe(1);
        expect(flat[1].heat).toBe(0.25);
    });

    it('reports hasWarnings from the node warnings list', () => {
        const root = node({ warnings: ['sequential scan over an estimated 50000 rows'] });
        const flat = flattenPlan(root);
        expect(flat[0].hasWarnings).toBe(true);
    });
});

describe('planEdges', () => {
    it('builds parent->child edges, skipping the root', () => {
        const flat = flattenPlan(node({ id: 'root', children: [node({ id: 'a' }), node({ id: 'b' })] }));
        const edges = planEdges(flat);
        expect(edges).toEqual([
            { id: 'root->a', source: 'root', target: 'a' },
            { id: 'root->b', source: 'root', target: 'b' },
        ]);
    });
});

describe('heatColor', () => {
    it('is green at 0 and red at 1', () => {
        expect(heatColor(0)).toBe('rgb(74, 222, 128)');
        expect(heatColor(1)).toBe('rgb(248, 113, 113)');
    });

    it('is yellow at the midpoint', () => {
        expect(heatColor(0.5)).toBe('rgb(251, 191, 36)');
    });

    it('clamps out-of-range values', () => {
        expect(heatColor(-5)).toBe(heatColor(0));
        expect(heatColor(5)).toBe(heatColor(1));
    });
});

describe('looksLikeSingleSelect', () => {
    it('accepts a plain select or CTE', () => {
        expect(looksLikeSingleSelect('SELECT * FROM orders')).toBe(true);
        expect(looksLikeSingleSelect('WITH x AS (SELECT 1) SELECT * FROM x')).toBe(true);
    });

    it('rejects mutating statements and multiple statements', () => {
        expect(looksLikeSingleSelect('DELETE FROM orders')).toBe(false);
        expect(looksLikeSingleSelect('SELECT 1; SELECT 2;')).toBe(false);
        expect(looksLikeSingleSelect('')).toBe(false);
    });

    it('tolerates a single trailing semicolon', () => {
        expect(looksLikeSingleSelect('SELECT * FROM orders;')).toBe(true);
    });
});

describe('sortRecommendations', () => {
    it('sorts high severity before medium before low', () => {
        const recs: IndexRec[] = [
            { severity: 'low', rationale: 'a', ddl: 'a', table: 't' },
            { severity: 'high', rationale: 'b', ddl: 'b', table: 't' },
            { severity: 'medium', rationale: 'c', ddl: 'c', table: 't' },
        ];
        expect(sortRecommendations(recs).map((r) => r.severity)).toEqual(['high', 'medium', 'low']);
    });
});
