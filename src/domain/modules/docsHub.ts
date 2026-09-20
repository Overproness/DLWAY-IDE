// Docs Hub domain types — mirror docs_hub.rs's wire format.

export interface AreaStatus {
    ok: boolean;
    headline: string;
    details: string[];
    metric?: number | null;
    applicable: boolean;
}

export interface Deduction {
    points: number;
    reason: string;
    area: string;
}

export interface DocsHubReport {
    score: number;
    partial: boolean;
    deductions: Deduction[];
    areas: Record<string, AreaStatus>;
    generated_at: string;
}

export interface IDocsHubRepository {
    report(root: string): Promise<DocsHubReport>;
}
