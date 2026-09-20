import { describe, it, expect } from 'vitest';
import {
    OWASP_CATEGORIES,
    categoryMeta,
    findingExtra,
    isSecretFinding,
    confidenceRank,
    filterByConfidence,
    coverageByCategory,
    findingsToMarkersByFile,
} from '../service';
import type { Finding } from '../../../../domain/modules/findings';

function sampleFinding(overrides: Partial<Finding> = {}): Finding {
    return {
        id: 'owasp-top10:A03-eval:abc123',
        module: 'owasp-top10',
        rule_id: 'A03-eval',
        severity: 'high',
        title: 'eval() executes a dynamically built string as code',
        detail: 'Avoid eval entirely.',
        file: '/repo/src/app.js',
        line: 10,
        evidence: 'A03-eval@10',
        status: 'open',
        first_seen: '2026-01-01T00:00:00Z',
        last_seen: '2026-01-01T00:00:00Z',
        extra: JSON.stringify({ owasp_category: 'A03', cwe: 'CWE-95', confidence: 'high', engine: 'sast' }),
        ...overrides,
    };
}

describe('category metadata', () => {
    it('has all 10 OWASP Top 10 (2021) categories', () => {
        const ids = OWASP_CATEGORIES.map((c) => c.id);
        expect(ids).toEqual(['A01', 'A02', 'A03', 'A04', 'A05', 'A06', 'A07', 'A08', 'A09', 'A10']);
    });

    it('every category has a title, description, and a real owasp.org cheat-sheet link', () => {
        for (const c of OWASP_CATEGORIES) {
            expect(c.title.length).toBeGreaterThan(3);
            expect(c.description.length).toBeGreaterThan(10);
            expect(c.cheatsheetUrl.startsWith('https://owasp.org/Top10/')).toBe(true);
        }
    });

    it('categoryMeta looks up by id and returns undefined for unknown ids', () => {
        expect(categoryMeta('A03')?.title).toBe('Injection');
        expect(categoryMeta('A99')).toBeUndefined();
    });
});

describe('findingExtra / isSecretFinding', () => {
    it('parses the extra JSON payload', () => {
        const f = sampleFinding();
        expect(findingExtra(f).owasp_category).toBe('A03');
        expect(findingExtra(f).cwe).toBe('CWE-95');
    });

    it('falls back to an empty object on invalid JSON', () => {
        expect(findingExtra(sampleFinding({ extra: 'not json' }))).toEqual({});
    });

    it('distinguishes secret findings from sast/config findings', () => {
        const secret = sampleFinding({ rule_id: 'SECRET-aws-access-key', extra: JSON.stringify({ engine: 'secret' }) });
        const sast = sampleFinding();
        expect(isSecretFinding(secret)).toBe(true);
        expect(isSecretFinding(sast)).toBe(false);
    });
});

describe('confidenceRank / filterByConfidence', () => {
    it('ranks low < medium < high', () => {
        expect(confidenceRank('low')).toBeLessThan(confidenceRank('medium'));
        expect(confidenceRank('medium')).toBeLessThan(confidenceRank('high'));
    });

    it('defaults unrecognized/missing confidence to medium', () => {
        expect(confidenceRank(undefined)).toBe(confidenceRank('medium'));
        expect(confidenceRank('bogus')).toBe(confidenceRank('medium'));
    });

    it('filters out findings below the minimum confidence', () => {
        const high = sampleFinding({ extra: JSON.stringify({ confidence: 'high' }) });
        const low = sampleFinding({ id: 'f2', extra: JSON.stringify({ confidence: 'low' }) });
        const result = filterByConfidence([high, low], 'medium');
        expect(result).toEqual([high]);
    });

    it('keeps everything when filtering at "low"', () => {
        const high = sampleFinding({ extra: JSON.stringify({ confidence: 'high' }) });
        const low = sampleFinding({ id: 'f2', extra: JSON.stringify({ confidence: 'low' }) });
        expect(filterByConfidence([high, low], 'low')).toHaveLength(2);
    });
});

describe('coverageByCategory', () => {
    it('counts only open/acknowledged findings per category', () => {
        const findings = [
            sampleFinding({ extra: JSON.stringify({ owasp_category: 'A03' }), status: 'open' }),
            sampleFinding({ id: 'f2', extra: JSON.stringify({ owasp_category: 'A03' }), status: 'acknowledged' }),
            sampleFinding({ id: 'f3', extra: JSON.stringify({ owasp_category: 'A03' }), status: 'fixed' }),
            sampleFinding({ id: 'f4', extra: JSON.stringify({ owasp_category: 'A02' }), status: 'open' }),
        ];
        const board = coverageByCategory(findings);
        expect(board.find((c) => c.category === 'A03')?.count).toBe(2);
        expect(board.find((c) => c.category === 'A02')?.count).toBe(1);
        expect(board.find((c) => c.category === 'A01')?.count).toBe(0);
        expect(board).toHaveLength(10);
    });
});

describe('findingsToMarkersByFile', () => {
    it('groups by file and maps severity to Monaco constants', () => {
        const findings = [
            sampleFinding({ file: '/repo/a.js', line: 10, severity: 'high' }),
            sampleFinding({ id: 'f2', file: '/repo/a.js', line: 20, severity: 'medium', rule_id: 'A05-debug-enabled' }),
            sampleFinding({ id: 'f3', file: '/repo/b.js', line: 5, severity: 'info', rule_id: 'A09-empty-catch' }),
        ];
        const byFile = findingsToMarkersByFile(findings);
        expect(Object.keys(byFile).sort()).toEqual(['/repo/a.js', '/repo/b.js']);
        expect(byFile['/repo/a.js']).toHaveLength(2);
        expect(byFile['/repo/a.js'][0].severity).toBe(8);
        expect(byFile['/repo/a.js'][1].severity).toBe(4);
        expect(byFile['/repo/b.js'][0].severity).toBe(1);
        expect(byFile['/repo/a.js'][0].source).toBe('owasp');
    });

    it('skips findings with no file or no line', () => {
        expect(findingsToMarkersByFile([sampleFinding({ file: null }), sampleFinding({ line: null })])).toEqual({});
    });
});
