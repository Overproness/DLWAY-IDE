// Compliance Report Generator domain types — mirror compliance_reports.rs's
// wire format.

export type ReportTemplateId = 'security-audit' | 'pci-saq' | 'gdpr' | 'nist' | 'wcag' | 'full' | 'executive';

export const KNOWN_SOURCES = ['owasp-top10', 'gdpr-checker', 'pci-dss-auditor', 'nist-compliance', 'accessibility-checker', 'dependency-check-sca'] as const;
export type SourceId = (typeof KNOWN_SOURCES)[number];

export interface ReportConfig {
    template: string;
    sources: string[];
    sections: string[];
    scope_label: string;
}

export interface Branding {
    org: string;
    logo_data_uri?: string | null;
    primary_color: string;
    classification?: string | null;
    footer?: string | null;
}

export const DEFAULT_BRANDING: Branding = {
    org: 'Your Organization',
    logo_data_uri: null,
    primary_color: '#2563eb',
    classification: null,
    footer: null,
};

export interface ReportSection {
    id: string;
    heading: string;
    kind: string;
    data: unknown;
}

export interface ReportModel {
    title: string;
    generated_at: string;
    scope: string;
    sections: ReportSection[];
}

export interface ReportWriteResult {
    path: string;
}

export interface IComplianceReportsRepository {
    buildModel(root: string, config: ReportConfig): Promise<ReportModel>;
    write(root: string, path: string, html: string): Promise<ReportWriteResult>;
    configGet(root: string): Promise<ReportConfig>;
    configSave(root: string, config: ReportConfig): Promise<void>;
    brandingGet(root: string): Promise<Branding>;
    brandingSave(root: string, branding: Branding): Promise<void>;
}
