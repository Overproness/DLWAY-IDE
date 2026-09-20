// Shared findings types (Phase 0 §4.5). Every compliance/quality scanner
// module (accessibility, OWASP, GDPR, PCI, SCA, model monitoring, …) writes
// to the same normalized store; every reporter (compliance reports,
// executive summary, NIST) reads from it. Field names are snake_case to
// match the Rust wire format exactly (see findings_store.rs).

export type FindingSeverity = 'critical' | 'high' | 'medium' | 'low' | 'info';
export type FindingStatus = 'open' | 'acknowledged' | 'fixed' | 'false_positive';

export interface Finding {
    id: string;
    module: string;
    rule_id: string;
    severity: FindingSeverity;
    title: string;
    detail: string;
    file?: string | null;
    line?: number | null;
    evidence?: string | null;
    status: FindingStatus;
    first_seen: string;
    last_seen: string;
    /** Module-specific JSON payload (CVE ids, WCAG success criterion, CVSS vector, …). */
    extra: string;
}

export interface FindingsFilter {
    modules?: string[];
    severities?: FindingSeverity[];
    statuses?: FindingStatus[];
    text?: string;
    limit?: number;
    offset?: number;
}

export interface FindingsStats {
    total: number;
    by_module: Record<string, number>;
    by_severity: Record<string, number>;
    by_status: Record<string, number>;
}

export interface IFindingsRepository {
    query(root: string, filter: FindingsFilter): Promise<Finding[]>;
    setStatus(root: string, ids: string[], status: FindingStatus): Promise<number>;
    stats(root: string): Promise<FindingsStats>;
    exportJson(root: string, filter: FindingsFilter): Promise<string>;
}

export const SEVERITY_ORDER: FindingSeverity[] = ['critical', 'high', 'medium', 'low', 'info'];

export function severityRank(s: FindingSeverity): number {
    const idx = SEVERITY_ORDER.indexOf(s);
    return idx === -1 ? SEVERITY_ORDER.length : idx;
}
