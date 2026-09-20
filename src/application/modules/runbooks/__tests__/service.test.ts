import { describe, it, expect } from 'vitest';
import { RUNBOOK_TEMPLATES, renderDrillReport } from '../service';
import type { DrillState } from '../../../../domain/modules/runbooks';

describe('RUNBOOK_TEMPLATES', () => {
    it('has exactly the 6 documented templates', () => {
        expect(RUNBOOK_TEMPLATES.map((t) => t.id).sort()).toEqual(
            ['custom', 'db-failover', 'oncall-handover', 'rollback', 'security-incident', 'service-outage'].sort(),
        );
    });

    it('every template substitutes the service name and includes all required sections', () => {
        for (const t of RUNBOOK_TEMPLATES) {
            const body = t.build('OrdersAPI');
            expect(body).toContain('OrdersAPI');
            expect(body).not.toContain('{{service}}');
            for (const section of ['Detection', 'Severity', 'Escalation', 'Steps', 'Rollback', 'Post-incident']) {
                expect(body).toContain(`## ${section}`);
            }
        }
    });

    it('every template has valid frontmatter with a last_reviewed date', () => {
        for (const t of RUNBOOK_TEMPLATES) {
            const body = t.build('X');
            expect(body.startsWith('---\n')).toBe(true);
            expect(body).toMatch(/last_reviewed: \d{4}-\d{2}-\d{2}/);
        }
    });
});

describe('renderDrillReport', () => {
    it('summarizes completed, skipped, and pending steps', () => {
        const state: DrillState = {
            runbook: 'docs/runbooks/db.md',
            started_at: '2026-01-01T00:00:00Z',
            steps: [
                { text: 'Freeze writes', verify: 'no writes', done: '2026-01-01T00:01:00Z' },
                { text: 'Promote replica', verify: 'accepts writes', skipped: true },
                { text: 'Notify customers', done: null },
            ],
        };
        const report = renderDrillReport(state, 'DB Failover');
        expect(report).toContain('# Drill report: DB Failover');
        expect(report).toContain('Freeze writes — done 2026-01-01T00:01:00Z');
        expect(report).toContain('Promote replica — SKIPPED');
        expect(report).toContain('Notify customers — not completed');
        expect(report).toContain('1/3 steps completed, 1 skipped.');
    });

    it('includes per-step notes when present', () => {
        const state: DrillState = {
            runbook: 'x',
            started_at: 'now',
            steps: [{ text: 'Step', note: 'Took longer than expected' }],
        };
        const report = renderDrillReport(state, 'Test');
        expect(report).toContain('Note: Took longer than expected');
    });
});
