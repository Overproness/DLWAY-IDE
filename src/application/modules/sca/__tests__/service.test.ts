import { describe, it, expect } from 'vitest';
import { findingExtra, isFixable, upgradeCommand, groupByPackage, buildDcJobSpec, isCopyleftLicense } from '../service';
import type { Finding } from '../../../../domain/modules/findings';

function sampleFinding(overrides: Partial<Finding> = {}): Finding {
    return {
        id: 'dependency-check-sca:CVE-2020-28500:abc',
        module: 'dependency-check-sca',
        rule_id: 'CVE-2020-28500',
        severity: 'medium',
        title: 'ReDoS in lodash',
        detail: 'lodash@4.17.20 — fixed in 4.17.21',
        file: null,
        line: null,
        evidence: 'npm:lodash@4.17.20',
        status: 'open',
        first_seen: '2026-01-01T00:00:00Z',
        last_seen: '2026-01-01T00:00:00Z',
        extra: JSON.stringify({ ecosystem: 'npm', package: 'lodash', version: '4.17.20', fixed_version: '4.17.21', advisory_url: 'https://example.com', source: 'osv' }),
        ...overrides,
    };
}

describe('findingExtra / isFixable', () => {
    it('parses the extra JSON payload', () => {
        const f = sampleFinding();
        expect(findingExtra(f).package).toBe('lodash');
        expect(findingExtra(f).fixed_version).toBe('4.17.21');
    });

    it('falls back to an empty object on invalid JSON', () => {
        expect(findingExtra(sampleFinding({ extra: 'not json' }))).toEqual({});
    });

    it('isFixable is true only when a fixed_version exists', () => {
        expect(isFixable(sampleFinding())).toBe(true);
        expect(isFixable(sampleFinding({ extra: JSON.stringify({ fixed_version: null }) }))).toBe(false);
    });
});

describe('upgradeCommand', () => {
    it('formats the right command per ecosystem', () => {
        expect(upgradeCommand('npm', 'lodash', '4.17.21')).toBe('npm install lodash@4.17.21');
        expect(upgradeCommand('cargo', 'serde', '1.0.200')).toBe('cargo update -p serde --precise 1.0.200');
        expect(upgradeCommand('pip', 'requests', '2.31.0')).toBe('pip install requests==2.31.0');
    });

    it('falls back to a generic message for an unknown ecosystem', () => {
        expect(upgradeCommand('gem', 'rails', '7.0.0')).toContain('Upgrade rails to 7.0.0');
    });
});

describe('groupByPackage', () => {
    it('groups findings by ecosystem+package+version and sorts by count desc', () => {
        const findings = [
            sampleFinding({ id: 'f1' }),
            sampleFinding({ id: 'f2', rule_id: 'CVE-2021-1', extra: JSON.stringify({ ecosystem: 'npm', package: 'lodash', version: '4.17.20' }) }),
            sampleFinding({ id: 'f3', extra: JSON.stringify({ ecosystem: 'npm', package: 'axios', version: '0.21.0' }) }),
        ];
        const groups = groupByPackage(findings);
        expect(groups[0].package).toBe('lodash');
        expect(groups[0].findings).toHaveLength(2);
        expect(groups[1].package).toBe('axios');
    });

    it('skips findings with incomplete package metadata', () => {
        const findings = [sampleFinding({ extra: '{}' })];
        expect(groupByPackage(findings)).toEqual([]);
    });
});

describe('buildDcJobSpec', () => {
    it('builds the dependency-check CLI invocation', () => {
        const spec = buildDcJobSpec({ root: '/repo', outputDir: '/repo/.dlway/modules/dependency-check-sca/dc-out' });
        expect(spec.program).toBe('dependency-check');
        expect(spec.args).toEqual(['--format', 'JSON', '--out', '/repo/.dlway/modules/dependency-check-sca/dc-out', '--scan', '/repo']);
        expect(spec.cwd).toBe('/repo');
    });
});

describe('isCopyleftLicense', () => {
    it('flags known copyleft licenses', () => {
        expect(isCopyleftLicense('GPL-3.0')).toBe(true);
        expect(isCopyleftLicense('AGPL-3.0')).toBe(true);
    });

    it('does not flag permissive licenses', () => {
        expect(isCopyleftLicense('MIT')).toBe(false);
        expect(isCopyleftLicense('Apache-2.0')).toBe(false);
    });
});
