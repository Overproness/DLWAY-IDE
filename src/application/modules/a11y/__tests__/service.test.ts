import { describe, it, expect } from 'vitest';
import {
    A11Y_RULES,
    ruleMeta,
    findingExtra,
    isRuntimeFinding,
    buildAxeJobSpec,
    joinJobStdout,
    simulateCvd,
    hexToRgb,
    rgbToHex,
    findingsToMarkersByFile,
} from '../service';
import type { Finding } from '../../../../domain/modules/findings';

function sampleFinding(overrides: Partial<Finding> = {}): Finding {
    return {
        id: 'accessibility-checker:img-alt:abc123',
        module: 'accessibility-checker',
        rule_id: 'img-alt',
        severity: 'high',
        title: '<img> has no alt text',
        detail: 'Every informative image needs alt text.',
        file: '/repo/src/Hero.tsx',
        line: 24,
        evidence: 'img-alt@24',
        status: 'open',
        first_seen: '2026-01-01T00:00:00Z',
        last_seen: '2026-01-01T00:00:00Z',
        extra: JSON.stringify({ wcag_sc: '1.1.1', level: 'A', kind: 'static' }),
        ...overrides,
    };
}

describe('rule metadata', () => {
    it('every rule has a WCAG success criterion, level, and help link', () => {
        for (const [id, meta] of Object.entries(A11Y_RULES)) {
            expect(meta.id).toBe(id);
            expect(meta.sc).toMatch(/^\d+\.\d+\.\d+$/);
            expect(['A', 'AA', 'AAA']).toContain(meta.level);
            expect(meta.help.length).toBeGreaterThan(10);
            expect(meta.helpUrl.startsWith('https://')).toBe(true);
        }
    });

    it('ruleMeta looks up by id and returns undefined for unknown ids', () => {
        expect(ruleMeta('img-alt')?.sc).toBe('1.1.1');
        expect(ruleMeta('not-a-real-rule')).toBeUndefined();
    });
});

describe('findingExtra / isRuntimeFinding', () => {
    it('parses the extra JSON payload', () => {
        const f = sampleFinding();
        expect(findingExtra(f).wcag_sc).toBe('1.1.1');
        expect(findingExtra(f).kind).toBe('static');
    });

    it('falls back to an empty object on invalid JSON', () => {
        const f = sampleFinding({ extra: 'not json' });
        expect(findingExtra(f)).toEqual({});
    });

    it('distinguishes runtime axe findings from static ones', () => {
        const runtime = sampleFinding({ extra: JSON.stringify({ kind: 'runtime' }) });
        const staticF = sampleFinding();
        expect(isRuntimeFinding(runtime)).toBe(true);
        expect(isRuntimeFinding(staticF)).toBe(false);
    });
});

describe('buildAxeJobSpec', () => {
    it('builds the documented npx @axe-core/cli invocation', () => {
        const spec = buildAxeJobSpec({ url: 'http://localhost:3000' });
        expect(spec.program).toBe('npx');
        expect(spec.args).toEqual(['--yes', '@axe-core/cli', 'http://localhost:3000', '--stdout']);
        expect(spec.label).toContain('http://localhost:3000');
    });
});

describe('joinJobStdout', () => {
    it('joins only stdout lines, dropping stderr', () => {
        const lines = [
            { stream: 'out' as const, text: '{"violations":' },
            { stream: 'err' as const, text: 'warning: something' },
            { stream: 'out' as const, text: '[]}' },
        ];
        expect(joinJobStdout(lines)).toBe('{"violations":\n[]}');
    });
});

describe('CVD simulation', () => {
    it('returns the same color unmodified for type "none"', () => {
        expect(simulateCvd([100, 150, 200], 'none')).toEqual([100, 150, 200]);
    });

    it('produces a clamped, valid RGB triple for each CVD type', () => {
        for (const type of ['protanopia', 'deuteranopia', 'tritanopia'] as const) {
            const result = simulateCvd([200, 50, 30], type);
            expect(result).toHaveLength(3);
            for (const channel of result) {
                expect(channel).toBeGreaterThanOrEqual(0);
                expect(channel).toBeLessThanOrEqual(255);
            }
        }
    });

    it('leaves pure grayscale colors close to unchanged (no hue to distort)', () => {
        const [r, g, b] = simulateCvd([128, 128, 128], 'deuteranopia');
        expect(r).toBeCloseTo(128, -1);
        expect(g).toBeCloseTo(128, -1);
        expect(b).toBeCloseTo(128, -1);
    });
});

describe('hexToRgb / rgbToHex', () => {
    it('roundtrips 6-digit hex', () => {
        expect(hexToRgb('#767676')).toEqual([0x76, 0x76, 0x76]);
        expect(rgbToHex([0x76, 0x76, 0x76])).toBe('#767676');
    });

    it('expands 3-digit hex', () => {
        expect(hexToRgb('#fff')).toEqual([255, 255, 255]);
    });
});

describe('findingsToMarkersByFile', () => {
    it('groups findings by file and maps severity to Monaco constants', () => {
        const findings = [
            sampleFinding({ file: '/repo/a.tsx', line: 10, severity: 'high' }),
            sampleFinding({ file: '/repo/a.tsx', line: 20, severity: 'medium', rule_id: 'label-control' }),
            sampleFinding({ file: '/repo/b.tsx', line: 5, severity: 'low', rule_id: 'tabindex-positive' }),
        ];
        const byFile = findingsToMarkersByFile(findings);
        expect(Object.keys(byFile).sort()).toEqual(['/repo/a.tsx', '/repo/b.tsx']);
        expect(byFile['/repo/a.tsx']).toHaveLength(2);
        expect(byFile['/repo/a.tsx'][0].severity).toBe(8); // high -> Error
        expect(byFile['/repo/a.tsx'][1].severity).toBe(4); // medium -> Warning
        expect(byFile['/repo/b.tsx'][0].severity).toBe(2); // low -> Info
        expect(byFile['/repo/a.tsx'][0].source).toBe('a11y');
        expect(byFile['/repo/a.tsx'][0].code).toBe('img-alt');
    });

    it('skips findings with no file or no line', () => {
        const findings = [sampleFinding({ file: null }), sampleFinding({ line: null })];
        expect(findingsToMarkersByFile(findings)).toEqual({});
    });
});
