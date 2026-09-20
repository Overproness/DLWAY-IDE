import { describe, it, expect } from 'vitest';
import { toJson, toMermaid, toSvgString, type ArchExportModel } from '../archExport';

const model: ArchExportModel = {
    files: [
        { id: 0, path: 'src/a.ts', functions: [] },
        { id: 1, path: 'src/b.ts', functions: [] },
        { id: 2, path: 'src/c.ts', functions: [] },
    ],
    imports: [
        { from: 'src/a.ts', to: 'src/b.ts', line: 1, kind: 'import' },
        { from: 'src/b.ts', to: 'src/c.ts', line: 1, kind: 'import' },
        { from: 'src/c.ts', to: 'src/a.ts', line: 1, kind: 'import' },
    ],
    cycles: [['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/a.ts']],
};

describe('toJson', () => {
    it('round-trips the model', () => {
        const json = toJson(model);
        const parsed = JSON.parse(json);
        expect(parsed.files).toHaveLength(3);
        expect(parsed.imports).toHaveLength(3);
        expect(parsed.cycles).toEqual(model.cycles);
    });
});

describe('toMermaid', () => {
    it('emits a graph LR with a node per file and an edge per import', () => {
        const mermaid = toMermaid(model);
        expect(mermaid).toMatch(/^graph LR/);
        expect(mermaid).toContain('src/a.ts');
        expect(mermaid).toContain('src/b.ts');
        expect(mermaid).toContain('src/c.ts');
    });

    it('marks cycle edges distinctly from non-cycle edges', () => {
        const mermaid = toMermaid(model);
        // Every edge in this fixture is part of the cycle.
        const cycleEdges = (mermaid.match(/-\. cycle \.->/g) || []).length;
        expect(cycleEdges).toBe(3);
    });

    it('does not mark non-cycle edges as cycles', () => {
        const dag: ArchExportModel = {
            files: model.files,
            imports: [{ from: 'src/a.ts', to: 'src/b.ts', line: 1, kind: 'import' }],
            cycles: [],
        };
        const mermaid = toMermaid(dag);
        expect(mermaid).not.toContain('cycle');
        expect(mermaid).toContain('-->');
    });

    it('sanitizes ids so mermaid never chokes on path separators', () => {
        const withSlashes: ArchExportModel = {
            files: [{ id: 0, path: 'src/deep/nested-file.ts', functions: [] }],
            imports: [],
            cycles: [],
        };
        const mermaid = toMermaid(withSlashes);
        // The generated node id itself must not contain a raw slash.
        const idLine = mermaid.split('\n')[1];
        const id = idLine.trim().split('[')[0];
        expect(id).not.toContain('/');
    });
});

describe('toSvgString', () => {
    it('produces a well-formed SVG with a rect per node and a line per edge', () => {
        const svg = toSvgString(
            [
                { id: 'a', label: 'a.ts', x: 0, y: 0, width: 100, height: 40, color: '#60a5fa' },
                { id: 'b', label: 'b.ts', x: 200, y: 0, width: 100, height: 40, color: '#60a5fa' },
            ],
            [{ fromId: 'a', toId: 'b', color: '#60a5fa' }],
            400,
            200,
        );
        expect(svg).toContain('<svg');
        expect(svg.match(/<rect/g)?.length).toBeGreaterThanOrEqual(2); // background + 2 nodes
        expect(svg).toContain('<line');
        expect(svg).toContain('a.ts');
        expect(svg).toContain('b.ts');
    });

    it('skips an edge whose endpoint node is missing rather than crashing', () => {
        const svg = toSvgString(
            [{ id: 'a', label: 'a.ts', x: 0, y: 0, width: 100, height: 40, color: '#60a5fa' }],
            [{ fromId: 'a', toId: 'missing', color: '#60a5fa' }],
            400,
            200,
        );
        expect(svg).not.toContain('<line');
    });

    it('escapes XML-significant characters in labels', () => {
        const svg = toSvgString(
            [{ id: 'a', label: '<script>&"test"</script>', x: 0, y: 0, width: 100, height: 40, color: '#fff' }],
            [],
            400,
            200,
        );
        expect(svg).not.toContain('<script>');
        expect(svg).toContain('&lt;script&gt;');
    });
});
