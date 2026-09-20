import { describe, it, expect } from 'vitest';
import { buildImportEdgeMeta } from '../ArchitectureGraph';
import type { ArchitectureImportEdge } from '../../../infrastructure/workspaceArchitecture';

const edges: ArchitectureImportEdge[] = [
    { from: 'a.ts', to: 'b.ts', line: 1, kind: 'import' },
    { from: 'a.ts', to: 'c.ts', line: 2, kind: 'import' },
    { from: 'b.ts', to: 'c.ts', line: 1, kind: 'import' },
    { from: 'c.ts', to: 'a.ts', line: 1, kind: 'import' },
];

describe('buildImportEdgeMeta', () => {
    it('computes fan-out (imports) per file', () => {
        const { fanOut } = buildImportEdgeMeta(edges, []);
        expect(fanOut.get('a.ts')).toBe(2);
        expect(fanOut.get('b.ts')).toBe(1);
        expect(fanOut.get('c.ts')).toBe(1);
    });

    it('computes fan-in (imported by) per file', () => {
        const { fanIn } = buildImportEdgeMeta(edges, []);
        expect(fanIn.get('b.ts')).toBe(1);
        expect(fanIn.get('c.ts')).toBe(2);
        expect(fanIn.get('a.ts')).toBe(1);
    });

    it('leaves fan-in/out undefined for files with no edges', () => {
        const { fanIn, fanOut } = buildImportEdgeMeta(edges, []);
        expect(fanIn.get('d.ts')).toBeUndefined();
        expect(fanOut.get('d.ts')).toBeUndefined();
    });

    it('builds a cycle-pair lookup covering every consecutive pair in each cycle', () => {
        const { cyclePairs } = buildImportEdgeMeta(edges, [['a.ts', 'b.ts', 'c.ts', 'a.ts']]);
        expect(cyclePairs.has('a.ts->b.ts')).toBe(true);
        expect(cyclePairs.has('b.ts->c.ts')).toBe(true);
        expect(cyclePairs.has('c.ts->a.ts')).toBe(true);
        expect(cyclePairs.has('a.ts->c.ts')).toBe(false);
    });

    it('returns an empty cyclePairs set when there are no cycles', () => {
        const { cyclePairs } = buildImportEdgeMeta(edges, []);
        expect(cyclePairs.size).toBe(0);
    });
});
