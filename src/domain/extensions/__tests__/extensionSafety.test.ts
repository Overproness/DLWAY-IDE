import { describe, expect, it } from 'vitest';
import { assessExtensionSafety, findLookalike, type ExtensionSafetyInfo } from '../extensionSafety';

const prettier: ExtensionSafetyInfo = {
    id: 'esbenp.prettier-vscode',
    version: '12.4.0',
    displayName: 'Prettier - Code formatter',
    verified: true,
    unrelatedPublisher: false,
    deprecated: false,
    downloadCount: 10_078_909,
    signed: true,
    hasChecksum: true,
    repository: 'https://github.com/prettier/prettier-vscode.git',
};

const known = [{ id: 'esbenp.prettier-vscode', name: 'prettier-vscode', displayName: 'Prettier - Code formatter', downloadCount: 10_078_909 }];

describe('assessExtensionSafety', () => {
    it('trusts a verified, signed, popular extension', () => {
        const a = assessExtensionSafety(prettier, known);
        expect(a.level).toBe('trusted');
        expect(a.warnings).toEqual([]);
        expect(a.assurances.join(' ')).toMatch(/Verified publisher/);
    });

    it('blocks anything on the removed-packages list', () => {
        const a = assessExtensionSafety({ ...prettier, blocked: { id: 'esbenp.prettier-vscode', kind: 'Malware', date: '11/29/2026' } });
        expect(a.level).toBe('blocked');
        expect(a.warnings[0]).toMatch(/Malware/);
    });

    it('flags an unverified copycat of a popular extension', () => {
        const copycat: ExtensionSafetyInfo = {
            ...prettier,
            id: 'prettier-official.prettier-vscode',
            verified: false,
            downloadCount: 40,
            signed: false,
        };
        const a = assessExtensionSafety(copycat, known);
        expect(a.level).toBe('caution');
        expect(a.warnings[0]).toMatch(/Looks like/);
        expect(a.warnings.join(' ')).toMatch(/not verified/);
        expect(a.warnings.join(' ')).toMatch(/40 installs/);
    });

    it('warns about deprecated and unrelated-publisher versions', () => {
        const a = assessExtensionSafety({ ...prettier, deprecated: true, unrelatedPublisher: true }, known);
        expect(a.level).toBe('caution');
        expect(a.warnings.join(' ')).toMatch(/Deprecated/);
        expect(a.warnings.join(' ')).toMatch(/not a member/);
    });
});

describe('findLookalike', () => {
    it('ignores the extension itself and popular-enough look-alikes', () => {
        expect(findLookalike(prettier, known)).toBeUndefined();
        expect(findLookalike({ ...prettier, id: 'someone.prettier-vscode', downloadCount: 5_000_000 }, known)).toBeUndefined();
    });

    it('matches on display name too, ignoring punctuation and case', () => {
        const other = { ...prettier, id: 'x.formatter', displayName: 'prettier code formatter', downloadCount: 3 };
        expect(findLookalike(other, known)?.id).toBe('esbenp.prettier-vscode');
    });
});
