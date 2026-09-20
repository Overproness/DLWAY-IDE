import { describe, it, expect } from 'vitest';
import {
    CSF_FUNCTION_NAMES,
    CONTROL_FAMILY_NAMES,
    groupLabel,
    CONTROL_STATE_META,
    missingEvidenceSources,
    buildPoamMarkdown,
    buildPoamCsv,
    findingsCount,
} from '../service';
import type { Control80053, ControlState, PoamRow } from '../../../../domain/modules/nist';

function control(overrides: Partial<Control80053> = {}): Control80053 {
    return {
        id: 'IA-5',
        family: 'IA',
        title: 'Authenticator Management',
        baseline: ['low', 'moderate', 'high'],
        csf_subcategories: ['PR.AA-01'],
        state: 'gap',
        finding_ids: [],
        source_modules: ['owasp-top10', 'pci-dss-auditor'],
        ...overrides,
    };
}

describe('group labels', () => {
    it('has a name for every CSF function code', () => {
        for (const code of ['GV', 'ID', 'PR', 'DE', 'RS', 'RC']) {
            expect(CSF_FUNCTION_NAMES[code]).toBeTruthy();
        }
    });

    it('has a name for every 800-53 family this app uses', () => {
        for (const code of ['AC', 'AU', 'CA', 'CM', 'CP', 'IA', 'IR', 'MP', 'RA', 'SA', 'SC', 'SI', 'SR']) {
            expect(CONTROL_FAMILY_NAMES[code]).toBeTruthy();
        }
    });

    it('groupLabel picks the right table by framework', () => {
        expect(groupLabel('csf', 'PR')).toBe('Protect');
        expect(groupLabel('800-53', 'SC')).toBe('System and Communications Protection');
    });

    it('falls back to the raw code for an unknown group', () => {
        expect(groupLabel('csf', 'ZZ')).toBe('ZZ');
    });
});

describe('control-state metadata', () => {
    it('has metadata for every control state', () => {
        const states: ControlState[] = ['implemented', 'partial', 'gap', 'not-assessed'];
        for (const s of states) {
            expect(CONTROL_STATE_META[s].label.length).toBeGreaterThan(1);
        }
    });
});

describe('missingEvidenceSources', () => {
    it('returns the source modules when a control has no findings yet', () => {
        const c = control({ finding_ids: [] });
        expect(missingEvidenceSources(c)).toEqual(['owasp-top10', 'pci-dss-auditor']);
    });

    it('returns nothing once a control has at least one finding', () => {
        const c = control({ finding_ids: ['f1'] });
        expect(missingEvidenceSources(c)).toEqual([]);
    });
});

describe('POA&M builders', () => {
    const rows: PoamRow[] = [{ control_id: 'IA-5', weakness: 'AWS key committed', remediation: 'Rotate + secrets manager', owner: 'security-team', due: '2026-08-01', status: 'open' }];

    it('builds markdown with the disclaimer and a row per gap', () => {
        const md = buildPoamMarkdown(rows);
        expect(md).toContain('not an authorization decision');
        expect(md).toContain('| IA-5 | AWS key committed | Rotate + secrets manager | security-team | 2026-08-01 | open |');
    });

    it('builds CSV with a header row', () => {
        const csv = buildPoamCsv(rows);
        const lines = csv.trim().split('\n');
        expect(lines[0]).toBe('control_id,weakness,remediation,owner,due,status');
        expect(lines[1]).toContain('IA-5,AWS key committed');
    });

    it('quotes CSV fields containing commas', () => {
        const csv = buildPoamCsv([{ control_id: 'SC-28', weakness: 'PAN, CVV both found', remediation: 'x', owner: null, due: null, status: 'open' }]);
        expect(csv).toContain('"PAN, CVV both found"');
    });
});

describe('findingsCount', () => {
    it('deduplicates finding ids shared across multiple controls', () => {
        const items = [control({ finding_ids: ['f1', 'f2'] }), control({ id: 'SC-28', finding_ids: ['f2', 'f3'] })];
        expect(findingsCount(items)).toBe(3);
    });
});
