/**
 * How safe an Open VSX extension looks before installing it — the signals the
 * VS Code Marketplace shows (verified publisher, reported malware, lookalike
 * names), computed from what Open VSX and Microsoft's public removed-packages
 * list publish. The download itself is checked separately (checksum and
 * signature) by the backend before anything is written to disk.
 * Pure: runs under vitest's node environment.
 */

export interface ExtensionSafetyInfo {
    /** "publisher.name" */
    id: string;
    version: string;
    displayName?: string | null;
    verified: boolean;
    unrelatedPublisher: boolean;
    deprecated: boolean;
    downloadCount: number;
    averageRating?: number | null;
    reviewCount?: number;
    publishedAt?: string | null;
    repository?: string | null;
    license?: string | null;
    publisherLogin?: string | null;
    signed: boolean;
    hasChecksum: boolean;
    blocked?: { id: string; kind: string; date: string } | null;
}

/** A well-known extension to compare names against (e.g. Open VSX's most installed). */
export interface KnownExtension {
    id: string;
    name: string;
    displayName?: string | null;
    downloadCount?: number | null;
}

export type SafetyLevel = 'trusted' | 'caution' | 'blocked';

export interface SafetyAssessment {
    level: SafetyLevel;
    /** Reasons to stop or think twice, most serious first. */
    warnings: string[];
    /** What checks out. */
    assurances: string[];
}

/** Below this many installs an extension counts as new or little-used. */
export const FEW_INSTALLS = 1000;

function normalizeName(s: string | null | undefined): string {
    return (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * A well-known extension this one could be mistaken for: same name or display
 * name, different publisher, and far fewer installs.
 */
export function findLookalike(info: ExtensionSafetyInfo, known: KnownExtension[]): KnownExtension | undefined {
    const [, ...rest] = info.id.split('.');
    const name = normalizeName(rest.join('.'));
    const display = normalizeName(info.displayName);
    const id = info.id.toLowerCase();
    return known.find((k) => {
        if (k.id.toLowerCase() === id) return false;
        const sameName = (name && normalizeName(k.name) === name) || (display && normalizeName(k.displayName) === display);
        return sameName && (k.downloadCount ?? 0) > Math.max(info.downloadCount * 10, FEW_INSTALLS);
    });
}

export function assessExtensionSafety(info: ExtensionSafetyInfo, known: KnownExtension[] = []): SafetyAssessment {
    const warnings: string[] = [];
    const assurances: string[] = [];
    const namespace = info.id.split('.')[0];

    if (info.blocked) {
        return {
            level: 'blocked',
            warnings: [
                `Microsoft removed ${info.blocked.id} from the VS Code Marketplace as ${info.blocked.kind} (${info.blocked.date}). DLWAY will not install it.`,
            ],
            assurances: [],
        };
    }

    const lookalike = findLookalike(info, known);
    if (lookalike) {
        warnings.push(
            `Looks like “${lookalike.displayName || lookalike.name}” (${lookalike.id}), a much more popular extension from a different publisher. Make sure this is the one you want.`,
        );
    }
    if (info.unrelatedPublisher) {
        warnings.push(`This version was published by someone who is not a member of the “${namespace}” namespace.`);
    }
    if (info.verified) {
        assurances.push(`Verified publisher: the owner of “${namespace}” has proven ownership on Open VSX.`);
    } else {
        warnings.push(`Publisher not verified: nobody has proven ownership of the “${namespace}” namespace on Open VSX.`);
    }
    if (info.deprecated) {
        warnings.push('Deprecated by its publisher; it may no longer get fixes.');
    }
    if (info.downloadCount < FEW_INSTALLS) {
        warnings.push(`Only ${info.downloadCount.toLocaleString('en-US')} installs; new or little-used extensions deserve a closer look.`);
    } else {
        assurances.push(`${info.downloadCount.toLocaleString('en-US')} installs.`);
    }
    if (info.signed) {
        assurances.push('Signed by Open VSX: the download is checked against its signature and checksum before installing.');
    } else if (info.hasChecksum) {
        warnings.push('Not signed; DLWAY can only check the download against Open VSX’s checksum.');
    } else {
        warnings.push('Not signed and no checksum published; DLWAY will refuse to install it from the store.');
    }
    if (info.repository) assurances.push(`Source: ${info.repository}`);
    else warnings.push('No source repository listed.');

    return { level: warnings.length > 0 ? 'caution' : 'trusted', warnings, assurances };
}
