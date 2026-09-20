// PCI-DSS Auditor domain types — mirror pci.rs's wire format.

export type ControlStatus = 'compliant' | 'non-compliant' | 'not-applicable' | 'in-progress' | 'not-tested';

export interface PciControl {
    id: string;
    requirement: number;
    requirement_title: string;
    title: string;
    text: string;
    saq_scope: string[];
    automatable: boolean;
    status: ControlStatus;
    owner?: string | null;
    notes?: string | null;
    evidence_ids: string[];
}

export interface PciAssessment {
    saq_type: string;
    controls: PciControl[];
    updated_at: string;
}

export interface PanHit {
    file: string;
    line: number;
    masked: string;
    luhn_valid: boolean;
    brand: string;
    known_test_card: boolean;
    confidence: string;
}

export interface EvidenceSummary {
    pan_hits: number;
    sensitive_auth_hits: number;
    tls_hits: number;
    cred_hits: number;
    files_scanned: number;
}

export interface EvidenceScanResult {
    hits: PanHit[];
    summary: EvidenceSummary;
}

export interface ReportModel {
    saq_type: string;
    generated_at: string;
    total_controls: number;
    compliant: number;
    non_compliant: number;
    not_applicable: number;
    in_progress: number;
    not_tested: number;
    gaps: PciControl[];
}

export const SAQ_TYPES = ['A', 'A-EP', 'B', 'C', 'D'] as const;
export type SaqType = (typeof SAQ_TYPES)[number];

export interface IPciRepository {
    scanEvidence(root: string): Promise<EvidenceScanResult>;
    assessmentGet(root: string): Promise<PciAssessment>;
    assessmentSave(root: string, assessment: PciAssessment): Promise<void>;
    applyEvidence(root: string): Promise<number>;
    report(root: string, saqType: string): Promise<ReportModel>;
}
