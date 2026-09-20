import { describe, it, expect } from 'vitest';
import {
    GDPR_ARTICLES,
    articleMeta,
    findingExtra,
    isTrackerFinding,
    isSpecialCategoryFinding,
    buildRopaMarkdown,
    buildRopaCsv,
    findingsToMarkersByFile,
} from '../service';
import type { Finding } from '../../../../domain/modules/findings';
import type { RopaRow } from '../../../../domain/modules/gdpr';

function sampleFinding(overrides: Partial<Finding> = {}): Finding {
    return {
        id: 'gdpr-checker:GDPR-pii-schema:abc123',
        module: 'gdpr-checker',
        rule_id: 'GDPR-pii-schema',
        severity: 'medium',
        title: '`email` is a personal-data field (email)',
        detail: '',
        file: '/repo/schema.prisma',
        line: 3,
        evidence: 'GDPR-pii-schema@3:email',
        status: 'open',
        first_seen: '2026-01-01T00:00:00Z',
        last_seen: '2026-01-01T00:00:00Z',
        extra: JSON.stringify({ article: 'Art.5', data_category: 'email', special: false, context: 'schema', confidence: 'high' }),
        ...overrides,
    };
}

describe('article metadata', () => {
    it('has the four articles the backend actually stamps onto findings', () => {
        const ids = GDPR_ARTICLES.map((a) => a.id);
        expect(ids).toEqual(['Art.5', 'Art.9', 'Art.13', 'Art.44']);
    });

    it('every article has a title, description, and a real gdpr-info.eu link', () => {
        for (const a of GDPR_ARTICLES) {
            expect(a.title.length).toBeGreaterThan(5);
            expect(a.description.length).toBeGreaterThan(10);
            expect(a.url.startsWith('https://gdpr-info.eu/')).toBe(true);
        }
    });

    it('articleMeta looks up by id and returns undefined for unknown ids', () => {
        expect(articleMeta('Art.9')?.title).toContain('special categories');
        expect(articleMeta('Art.99')).toBeUndefined();
    });
});

describe('findingExtra / isTrackerFinding / isSpecialCategoryFinding', () => {
    it('parses the extra JSON payload', () => {
        const f = sampleFinding();
        expect(findingExtra(f).data_category).toBe('email');
        expect(findingExtra(f).article).toBe('Art.5');
    });

    it('falls back to an empty object on invalid JSON', () => {
        expect(findingExtra(sampleFinding({ extra: 'not json' }))).toEqual({});
    });

    it('distinguishes tracker findings by rule_id', () => {
        const tracker = sampleFinding({ rule_id: 'GDPR-tracker' });
        const pii = sampleFinding();
        expect(isTrackerFinding(tracker)).toBe(true);
        expect(isTrackerFinding(pii)).toBe(false);
    });

    it('flags special-category findings from the extra payload', () => {
        const special = sampleFinding({ extra: JSON.stringify({ special: true }) });
        const ordinary = sampleFinding({ extra: JSON.stringify({ special: false }) });
        expect(isSpecialCategoryFinding(special)).toBe(true);
        expect(isSpecialCategoryFinding(ordinary)).toBe(false);
    });
});

describe('RoPA builders', () => {
    const rows: RopaRow[] = [
        { data_category: 'email', special: false, purpose: 'Account login', storage: 'Postgres (eu-west-1)', recipients: ['SendGrid'], retention: '3 years', lawful_basis: 'Contract' },
        { data_category: 'health', special: true, purpose: 'TBD', storage: 'TBD', recipients: [], retention: 'TBD', lawful_basis: null },
    ];

    it('builds a valid markdown table with the disclaimer', () => {
        const md = buildRopaMarkdown(rows);
        expect(md).toContain('not legal advice');
        expect(md).toContain('| email | no | Account login | Postgres (eu-west-1) | SendGrid | 3 years | Contract |');
        expect(md).toContain('| health | yes | TBD | TBD |  | TBD |  |');
    });

    it('builds valid CSV with a header row', () => {
        const csv = buildRopaCsv(rows);
        const lines = csv.trim().split('\n');
        expect(lines[0]).toBe('data_category,special,purpose,storage,recipients,retention,lawful_basis');
        expect(lines[1]).toContain('email,no,Account login');
    });

    it('quotes CSV fields containing commas', () => {
        const csv = buildRopaCsv([{ data_category: 'name', special: false, purpose: 'Marketing, analytics', storage: 'S3', recipients: [], retention: '1 year', lawful_basis: null }]);
        expect(csv).toContain('"Marketing, analytics"');
    });

    it('handles an empty row list', () => {
        expect(buildRopaCsv([])).toBe('data_category,special,purpose,storage,recipients,retention,lawful_basis\n');
        expect(buildRopaMarkdown([])).toContain('| Data category |');
    });
});

describe('findingsToMarkersByFile', () => {
    it('groups by file and maps severity to Monaco constants', () => {
        const findings = [
            sampleFinding({ file: '/repo/a.ts', line: 10, severity: 'high' }),
            sampleFinding({ id: 'f2', file: '/repo/a.ts', line: 20, severity: 'medium' }),
            sampleFinding({ id: 'f3', file: '/repo/b.ts', line: 5, severity: 'low' }),
        ];
        const byFile = findingsToMarkersByFile(findings);
        expect(Object.keys(byFile).sort()).toEqual(['/repo/a.ts', '/repo/b.ts']);
        expect(byFile['/repo/a.ts']).toHaveLength(2);
        expect(byFile['/repo/a.ts'][0].severity).toBe(8);
        expect(byFile['/repo/b.ts'][0].severity).toBe(2);
        expect(byFile['/repo/a.ts'][0].source).toBe('gdpr');
    });

    it('skips findings with no file or no line', () => {
        expect(findingsToMarkersByFile([sampleFinding({ file: null }), sampleFinding({ line: null })])).toEqual({});
    });
});
