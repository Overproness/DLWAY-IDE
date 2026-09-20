// Pure runbook helpers: the 6 template builders and the drill-report
// markdown renderer.

import type { DrillState, RunbookTemplateId } from '../../../domain/modules/runbooks';

export interface RunbookTemplateDef {
    id: RunbookTemplateId;
    label: string;
    description: string;
    build: (service: string) => string;
}

const frontmatter = (title: string) => `---\ntitle: ${title}\nservice: {{service}}\nseverity: [SEV1, SEV2]\nowner: {{service}}-team\nlast_reviewed: ${new Date().toISOString().slice(0, 10)}\n---\n`;

const commonSections = `\n## Detection\n\nHow this incident is detected (alert name, dashboard, symptom).\n\n## Severity\n\nSEV1: full outage. SEV2: degraded.\n\n## Escalation\n\nPage @{{service}}-oncall or {{service}}-oncall@example.com.\n\n## Prerequisites\n\nAccess needed before starting.\n\n## Steps\n\n1. First action.\n   Verify: expected observable result.\n2. Second action.\n   Verify: expected observable result.\n\n## Rollback\n\nHow to undo the steps above if they make things worse.\n\n## Post-incident\n\nFile a postmortem within 48 hours.\n`;

function fill(template: string, service: string): string {
    return template.replace(/\{\{service\}\}/g, service);
}

export const RUNBOOK_TEMPLATES: RunbookTemplateDef[] = [
    {
        id: 'service-outage',
        label: 'Service outage',
        description: 'Full or partial service outage response.',
        build: (service) => fill(`${frontmatter(`${service} Outage`)}\n# ${service} Outage\n${commonSections}`, service),
    },
    {
        id: 'rollback',
        label: 'Rollback / redeploy',
        description: 'Roll back a bad deploy.',
        build: (service) => fill(`${frontmatter(`${service} Rollback`)}\n# ${service} Rollback\n${commonSections}`, service),
    },
    {
        id: 'db-failover',
        label: 'Database failover',
        description: 'Promote a replica after primary failure.',
        build: (service) => fill(`${frontmatter(`${service} Database Failover`)}\n# ${service} Database Failover\n${commonSections}`, service),
    },
    {
        id: 'security-incident',
        label: 'Security incident',
        description: 'Suspected breach or security event.',
        build: (service) => fill(`${frontmatter(`${service} Security Incident`)}\n# ${service} Security Incident\n${commonSections}`, service),
    },
    {
        id: 'oncall-handover',
        label: 'On-call handover',
        description: 'End-of-shift handover checklist.',
        build: (service) => fill(`${frontmatter(`${service} On-Call Handover`)}\n# ${service} On-Call Handover\n${commonSections}`, service),
    },
    {
        id: 'custom',
        label: 'Custom (blank skeleton)',
        description: 'Empty runbook with the required section anatomy.',
        build: (service) => fill(`${frontmatter(service)}\n# ${service}\n${commonSections}`, service),
    },
];

/** Renders a completed drill into a markdown report for docs/runbooks/drills/. */
export function renderDrillReport(state: DrillState, runbookTitle: string): string {
    const lines: string[] = [];
    lines.push(`# Drill report: ${runbookTitle}`);
    lines.push('');
    lines.push(`Started: ${state.started_at}`);
    lines.push('');
    lines.push('## Steps');
    lines.push('');
    for (const [i, step] of state.steps.entries()) {
        const status = step.skipped ? 'SKIPPED' : step.done ? `done ${step.done}` : 'not completed';
        lines.push(`${i + 1}. ${step.text} — ${status}`);
        if (step.verify) lines.push(`   Verify: ${step.verify}`);
        if (step.note) lines.push(`   Note: ${step.note}`);
    }
    const completed = state.steps.filter((s) => s.done && !s.skipped).length;
    const skipped = state.steps.filter((s) => s.skipped).length;
    lines.push('');
    lines.push(`## Summary`);
    lines.push('');
    lines.push(`${completed}/${state.steps.length} steps completed, ${skipped} skipped.`);
    return lines.join('\n') + '\n';
}
