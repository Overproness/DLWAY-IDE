// Dependency Scanner (SCA) pure helpers: ecosystem -> upgrade-command
// formatter, finding-extra parsing, by-package grouping, and the
// Dependency-Check JobSpec builder.

import type { Finding } from '../../../domain/modules/findings';
import type { JobSpec } from '../../../domain/modules/jobs';

// --- finding extra payload -------------------------------------------------

export interface ScaFindingExtra {
    ecosystem?: string;
    package?: string;
    version?: string;
    fixed_version?: string | null;
    cvss_vector?: string | null;
    advisory_url?: string;
    source?: 'osv' | 'owasp-dc';
}

export function findingExtra(finding: Finding): ScaFindingExtra {
    try {
        return JSON.parse(finding.extra) as ScaFindingExtra;
    } catch {
        return {};
    }
}

export function isFixable(finding: Finding): boolean {
    return !!findingExtra(finding).fixed_version;
}

// --- upgrade-command formatter ---------------------------------------

/** One copyable command per ecosystem — the plan's "a copyable upgrade
 * command per ecosystem" (see PCI/GDPR's export helpers for the same
 * "small, real, no dependency" spirit). */
export function upgradeCommand(ecosystem: string, packageName: string, fixedVersion: string): string {
    switch (ecosystem) {
        case 'npm':
            return `npm install ${packageName}@${fixedVersion}`;
        case 'cargo':
            return `cargo update -p ${packageName} --precise ${fixedVersion}`;
        case 'pip':
            return `pip install ${packageName}==${fixedVersion}`;
        default:
            return `Upgrade ${packageName} to ${fixedVersion}`;
    }
}

// --- by-package grouping (flat, not a transitive tree — v1 simplification,
// documented in sca.rs's module doc comment) ------------------------------

export interface PackageGroup {
    key: string;
    package: string;
    ecosystem: string;
    version: string;
    findings: Finding[];
}

export function groupByPackage(findings: Finding[]): PackageGroup[] {
    const groups = new Map<string, PackageGroup>();
    for (const f of findings) {
        const extra = findingExtra(f);
        if (!extra.package || !extra.ecosystem || !extra.version) continue;
        const key = `${extra.ecosystem}:${extra.package}@${extra.version}`;
        const existing = groups.get(key);
        if (existing) {
            existing.findings.push(f);
        } else {
            groups.set(key, { key, package: extra.package, ecosystem: extra.ecosystem, version: extra.version, findings: [f] });
        }
    }
    return [...groups.values()].sort((a, b) => b.findings.length - a.findings.length);
}

// --- Dependency-Check JobSpec builder --------------------------------

export interface DcJobParams {
    root: string;
    outputDir: string;
}

/** Assumes `dependency-check` is already on PATH — this app doesn't
 * automate the download/checksum-verify of the pinned release ZIP (see
 * sca_owasp_dc.rs's module doc for why); a user with it installed can
 * still run it through the shared job runner. */
export function buildDcJobSpec(params: DcJobParams): Omit<JobSpec, 'module_id'> {
    return {
        label: `OWASP Dependency-Check: ${params.root}`,
        program: 'dependency-check',
        args: ['--format', 'JSON', '--out', params.outputDir, '--scan', params.root],
        cwd: params.root,
    };
}

// --- license inventory ---------------------------------------------------

const COPYLEFT_LICENSES = new Set(['GPL-2.0', 'GPL-3.0', 'AGPL-3.0', 'LGPL-2.1', 'LGPL-3.0', 'GPL-2.0-only', 'GPL-3.0-only', 'AGPL-3.0-only']);

export function isCopyleftLicense(license: string): boolean {
    return COPYLEFT_LICENSES.has(license);
}
