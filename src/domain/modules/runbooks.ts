// Runbook Generator domain types — mirror runbooks.rs's wire format.

export interface RunbookLint {
    rule: string;
    severity: 'warning' | 'info';
    message: string;
    line?: number | null;
}

export interface RunbookMeta {
    path: string;
    title: string;
    service?: string | null;
    owner?: string | null;
    last_reviewed?: string | null;
    problems: RunbookLint[];
}

export interface DrillStep {
    text: string;
    verify?: string | null;
    done?: string | null;
    skipped?: boolean | null;
    note?: string | null;
}

export interface DrillState {
    runbook: string;
    started_at: string;
    steps: DrillStep[];
}

export type RunbookTemplateId = 'service-outage' | 'rollback' | 'db-failover' | 'security-incident' | 'oncall-handover' | 'custom';

export interface IRunbooksRepository {
    list(root: string): Promise<RunbookMeta[]>;
    read(root: string, path: string): Promise<{ markdown: string; mtime: number }>;
    write(root: string, path: string, markdown: string): Promise<{ mtime: number }>;
    create(root: string, title: string, body: string): Promise<{ path: string }>;
    drillGet(root: string): Promise<DrillState | null>;
    drillSave(root: string, state: DrillState | null): Promise<void>;
    parseSteps(markdown: string): Promise<DrillStep[]>;
}
