// OWASP Top 10 Checker pure helpers: category metadata (id -> title/
// description/cheat-sheet link), confidence filtering, coverage-board
// math, secret-finding helpers, and the Finding -> Monaco marker mapping.
// CWE/confidence/category per finding come straight from the backend's
// `extra` JSON payload rather than a duplicated frontend table.

import type { Finding, FindingSeverity } from '../../../domain/modules/findings';
import type { OwaspConfidence } from '../../../domain/modules/owasp';

// --- category metadata ---------------------------------------------------

export interface OwaspCategoryMeta {
    id: string;
    title: string;
    description: string;
    cheatsheetUrl: string;
}

const OWASP_BASE = 'https://owasp.org/Top10/';

export const OWASP_CATEGORIES: OwaspCategoryMeta[] = [
    { id: 'A01', title: 'Broken Access Control', description: 'Restrictions on what authenticated users are allowed to do are not properly enforced.', cheatsheetUrl: `${OWASP_BASE}A01_2021-Broken_Access_Control/` },
    { id: 'A02', title: 'Cryptographic Failures', description: 'Weak or missing cryptography exposes sensitive data — often the root cause behind broader failures like credential theft.', cheatsheetUrl: `${OWASP_BASE}A02_2021-Cryptographic_Failures/` },
    { id: 'A03', title: 'Injection', description: 'Untrusted data is sent to an interpreter (SQL, shell, eval, HTML) as part of a command or query.', cheatsheetUrl: `${OWASP_BASE}A03_2021-Injection/` },
    { id: 'A04', title: 'Insecure Design', description: 'Missing or ineffective security controls by design — inherently hard to detect statically; addressed by threat modeling and architecture review, not pattern matching.', cheatsheetUrl: `${OWASP_BASE}A04_2021-Insecure_Design/` },
    { id: 'A05', title: 'Security Misconfiguration', description: 'Insecure default configs, verbose errors, permissive CORS, unnecessary features left enabled.', cheatsheetUrl: `${OWASP_BASE}A05_2021-Security_Misconfiguration/` },
    { id: 'A06', title: 'Vulnerable and Outdated Components', description: 'Using libraries/frameworks with known vulnerabilities. Full CVE coverage needs the Dependency-Check hand-off, not this static scan.', cheatsheetUrl: `${OWASP_BASE}A06_2021-Vulnerable_and_Outdated_Components/` },
    { id: 'A07', title: 'Identification and Authentication Failures', description: 'Weak session/credential handling — hardcoded secrets, broken JWT config, plaintext password comparison.', cheatsheetUrl: `${OWASP_BASE}A07_2021-Identification_and_Authentication_Failures/` },
    { id: 'A08', title: 'Software and Data Integrity Failures', description: "Code or infrastructure that doesn't verify integrity — unpinned CI actions, curl-pipe-shell installs, unsafe deserialization.", cheatsheetUrl: `${OWASP_BASE}A08_2021-Software_and_Data_Integrity_Failures/` },
    { id: 'A09', title: 'Security Logging and Monitoring Failures', description: 'Insufficient logging/alerting, or logging the wrong (sensitive) things, delays breach detection.', cheatsheetUrl: `${OWASP_BASE}A09_2021-Security_Logging_and_Monitoring_Failures/` },
    { id: 'A10', title: 'Server-Side Request Forgery (SSRF)', description: 'The server is tricked into making a request to an unintended destination using attacker-controlled input.', cheatsheetUrl: `${OWASP_BASE}A10_2021-Server-Side_Request_Forgery_%28SSRF%29/` },
];

export function categoryMeta(id: string): OwaspCategoryMeta | undefined {
    return OWASP_CATEGORIES.find((c) => c.id === id);
}

// --- finding extra payload -------------------------------------------------

export interface OwaspFindingExtra {
    owasp_category?: string;
    cwe?: string;
    confidence?: OwaspConfidence;
    engine?: 'sast' | 'secret' | 'config';
    snippet?: string;
    secret_hash?: string;
    entropy?: number;
}

export function findingExtra(finding: Finding): OwaspFindingExtra {
    try {
        return JSON.parse(finding.extra) as OwaspFindingExtra;
    } catch {
        return {};
    }
}

export function isSecretFinding(finding: Finding): boolean {
    return findingExtra(finding).engine === 'secret';
}

// --- confidence filtering --------------------------------------------------

const CONFIDENCE_RANK: Record<OwaspConfidence, number> = { low: 0, medium: 1, high: 2 };

export function confidenceRank(c: string | undefined): number {
    return CONFIDENCE_RANK[(c as OwaspConfidence) ?? 'medium'] ?? 1;
}

/** Low-confidence heuristics are off by default (plan §1) — this is a
 * display-time filter, not a scan-time one (see owasp.rs's module doc for
 * why: scan-time suppression would fight the findings store's "preserve
 * triage status across rescans" guarantee). */
export function filterByConfidence(findings: Finding[], min: OwaspConfidence): Finding[] {
    const minRank = confidenceRank(min);
    return findings.filter((f) => confidenceRank(findingExtra(f).confidence) >= minRank);
}

// --- coverage board ---------------------------------------------------------

export interface CoverageCell {
    category: string;
    title: string;
    count: number;
}

/** Counts only open/acknowledged findings per category — fixed/suppressed
 * findings shouldn't keep a coverage cell looking "hit". */
export function coverageByCategory(findings: Finding[]): CoverageCell[] {
    const counts = new Map<string, number>();
    for (const f of findings) {
        if (f.status !== 'open' && f.status !== 'acknowledged') continue;
        const category = findingExtra(f).owasp_category;
        if (!category) continue;
        counts.set(category, (counts.get(category) ?? 0) + 1);
    }
    return OWASP_CATEGORIES.map((c) => ({ category: c.id, title: c.title, count: counts.get(c.id) ?? 0 }));
}

// --- Monaco marker mapping (mirrors a11y's findingsToMarkersByFile) ------

export interface OwaspMarker {
    startLineNumber: number;
    endLineNumber: number;
    startColumn: number;
    endColumn: number;
    message: string;
    severity: number;
    source: string;
    code: string;
}

const MONACO_SEVERITY: Record<FindingSeverity, number> = {
    critical: 8,
    high: 8,
    medium: 4,
    low: 2,
    info: 1,
};

export function findingsToMarkersByFile(findings: Finding[]): Record<string, OwaspMarker[]> {
    const byFile: Record<string, OwaspMarker[]> = {};
    for (const f of findings) {
        if (!f.file || f.line == null) continue;
        const marker: OwaspMarker = {
            startLineNumber: f.line,
            endLineNumber: f.line,
            startColumn: 1,
            endColumn: 1000,
            message: f.detail ? `${f.title} — ${f.detail}` : f.title,
            severity: MONACO_SEVERITY[f.severity] ?? 4,
            source: 'owasp',
            code: f.rule_id,
        };
        (byFile[f.file] ??= []).push(marker);
    }
    return byFile;
}
