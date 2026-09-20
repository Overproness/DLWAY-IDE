import { describe, it, expect } from 'vitest';
import { renderSection, renderFullDocument, isSectionStale, mergeIntoExisting } from '../service';
import type { OnboardingModel, SnapshotFacts, PrereqFacts, OwnersFacts } from '../../../../domain/modules/onboarding';

const snapshot: SnapshotFacts = {
    id: 'snapshot',
    name: 'my-app',
    description: 'does things',
    languages: [['ts', 40], ['rs', 10]],
    loc_estimate: 5000,
    truncated: false,
};

const prereqs: PrereqFacts = {
    id: 'prereqs',
    node_engine: '>=20',
    has_rust: true,
    has_python: false,
    has_docker_compose: false,
    machine_checks: [{ tool: 'node', available: true, version: 'v20.1.0' }, { tool: 'docker', available: false }],
};

function makeModel(sections: OnboardingModel['sections']): OnboardingModel {
    return { analyzed_at: '2026-01-01T00:00:00Z', sections };
}

describe('renderSection', () => {
    it('renders snapshot with name, description, and languages', () => {
        const md = renderSection(snapshot);
        expect(md).toContain('my-app');
        expect(md).toContain('does things');
        expect(md).toContain('.ts`: 40 files');
    });

    it('renders prereqs machine check with available/missing glyphs', () => {
        const md = renderSection(prereqs);
        expect(md).toContain('node: ✓ v20.1.0');
        expect(md).toContain('docker: ✗ not found');
    });

    it('renders owners "unavailable" note when git history is not available', () => {
        const owners: OwnersFacts = { id: 'owners', available: false, owners: [] };
        const md = renderSection(owners);
        expect(md).toContain('unavailable');
    });

    it('never includes an env var value, only the key and comment', () => {
        const md = renderSection({ id: 'setup', install_commands: [], env_vars: [{ key: 'SECRET', comment: 'do not leak' }], compose_services: [] });
        expect(md).toContain('`SECRET`');
        expect(md).not.toContain('sk-');
    });
});

describe('renderFullDocument', () => {
    it('wraps every section in begin/end markers with its input_hash', () => {
        const model = makeModel([{ id: 'snapshot', input_hash: 'abc123', facts: snapshot }]);
        const doc = renderFullDocument(model, 'MyApp');
        expect(doc).toContain('<!-- dlway:onboarding:begin snapshot abc123 -->');
        expect(doc).toContain('<!-- dlway:onboarding:end snapshot -->');
        expect(doc).toContain('# MyApp — Onboarding');
    });
});

describe('isSectionStale', () => {
    it('is false when there is no previous model', () => {
        const section = { id: 'snapshot', input_hash: 'abc', facts: snapshot };
        expect(isSectionStale(section, null)).toBe(false);
    });

    it('is true when the hash changed', () => {
        const previous = makeModel([{ id: 'snapshot', input_hash: 'old', facts: snapshot }]);
        const section = { id: 'snapshot', input_hash: 'new', facts: snapshot };
        expect(isSectionStale(section, previous)).toBe(true);
    });

    it('is false when the hash is unchanged', () => {
        const previous = makeModel([{ id: 'snapshot', input_hash: 'same', facts: snapshot }]);
        const section = { id: 'snapshot', input_hash: 'same', facts: snapshot };
        expect(isSectionStale(section, previous)).toBe(false);
    });

    it('is true for a brand-new section not in the previous model', () => {
        const previous = makeModel([]);
        const section = { id: 'snapshot', input_hash: 'x', facts: snapshot };
        expect(isSectionStale(section, previous)).toBe(true);
    });
});

describe('mergeIntoExisting', () => {
    const model = makeModel([{ id: 'snapshot', input_hash: 'hash1', facts: snapshot }]);

    it('generates fresh content when there is no existing file', () => {
        const result = mergeIntoExisting(null, model, 'MyApp');
        expect(result).toContain('# MyApp — Onboarding');
    });

    it('appends generated content after unmarked hand-written content, preserving it verbatim', () => {
        const existing = '# Welcome\n\nThis is a hand-written intro paragraph.\n';
        const result = mergeIntoExisting(existing, model, 'MyApp');
        expect(result).toContain('This is a hand-written intro paragraph.');
        expect(result).toContain('<!-- dlway:onboarding:begin snapshot hash1 -->');
        // Hand-written content comes before the generated block.
        expect(result.indexOf('hand-written')).toBeLessThan(result.indexOf('dlway:onboarding:begin'));
    });

    it('replaces a marked section in place and preserves text outside markers', () => {
        const existing = [
            '# MyApp',
            '',
            'Some intro the user wrote.',
            '',
            '<!-- dlway:onboarding:begin snapshot oldhash -->',
            '## Project Snapshot',
            '',
            'stale content',
            '<!-- dlway:onboarding:end snapshot -->',
            '',
            'A trailing note the user added.',
            '',
        ].join('\n');
        const result = mergeIntoExisting(existing, model, 'MyApp');
        expect(result).toContain('Some intro the user wrote.');
        expect(result).toContain('A trailing note the user added.');
        expect(result).toContain('hash1');
        expect(result).not.toContain('stale content');
        expect(result).not.toContain('oldhash');
    });

    it('appends a newly-added section that has no existing marker block', () => {
        const existing = '<!-- dlway:onboarding:begin owners oldhash -->\nold owners\n<!-- dlway:onboarding:end owners -->\n';
        const twoSectionModel = makeModel([
            { id: 'owners', input_hash: 'ownershash', facts: { id: 'owners', available: false, owners: [] } },
            { id: 'snapshot', input_hash: 'hash1', facts: snapshot },
        ]);
        const result = mergeIntoExisting(existing, twoSectionModel, 'MyApp');
        expect(result).toContain('<!-- dlway:onboarding:begin owners ownershash -->');
        expect(result).toContain('<!-- dlway:onboarding:begin snapshot hash1 -->');
    });

    it('handles an empty-string existing file the same as null', () => {
        const result = mergeIntoExisting('   \n', model, 'MyApp');
        expect(result).toContain('# MyApp — Onboarding');
    });
});
