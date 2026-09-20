// NIST Compliance Tool domain types — mirror nist.rs's wire format.

export type ControlState = 'implemented' | 'partial' | 'gap' | 'not-assessed';
export type NistFramework = 'csf' | '800-53';
export type NistBaseline = 'low' | 'moderate' | 'high';
export type PoamStatus = 'open' | 'in-progress' | 'closed';

export interface CsfSubcategory {
    id: string;
    function: string;
    category: string;
    title: string;
    controls_800_53: string[];
    state: ControlState;
    finding_ids: string[];
}

export interface Control80053 {
    id: string;
    family: string;
    title: string;
    baseline: string[];
    csf_subcategories: string[];
    state: ControlState;
    finding_ids: string[];
    source_modules: string[];
}

export interface GroupCoverage {
    pct: number;
    total: number;
    met: number;
}

export interface NistCoverage {
    framework: string;
    baseline: string;
    overall: number;
    by_group: Record<string, GroupCoverage>;
}

export interface NistAssessment {
    coverage: NistCoverage;
    csf: CsfSubcategory[];
    nist: Control80053[];
}

export interface PoamRow {
    control_id: string;
    weakness: string;
    remediation: string;
    owner?: string | null;
    due?: string | null;
    status: PoamStatus;
}

export interface NistReportModel {
    framework: string;
    baseline: string;
    generated_at: string;
    overall_pct: number;
    gaps: Control80053[];
    poam: PoamRow[];
}

export interface NistProfile {
    framework: NistFramework;
    baseline: NistBaseline;
}

export const DEFAULT_NIST_PROFILE: NistProfile = { framework: 'csf', baseline: 'moderate' };

export interface CrosswalkResult {
    csf: string[];
    nist: string[];
}

export interface INistRepository {
    assess(root: string, framework: string, baseline: string): Promise<NistAssessment>;
    crosswalk(controlId: string): Promise<CrosswalkResult>;
    poamGet(root: string): Promise<PoamRow[]>;
    poamSave(root: string, rows: PoamRow[]): Promise<void>;
    report(root: string): Promise<NistReportModel>;
    profileGet(root: string): Promise<NistProfile>;
    profileSave(root: string, profile: NistProfile): Promise<void>;
}
