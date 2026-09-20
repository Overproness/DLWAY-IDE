import { describe, it, expect } from 'vitest';
import {
    CONTROL_STATUS_META,
    ALL_CONTROL_STATUSES,
    SAQ_DESCRIPTIONS,
    groupByRequirement,
    overallProgress,
    rankGaps,
    buildReportMarkdown,
    needsOverrideConfirmation,
} from '../service';
import type { PciControl, ReportModel } from '../../../../domain/modules/pci';

function control(overrides: Partial<PciControl> = {}): PciControl {
    return {
        id: '3.4',
        requirement: 3,
        requirement_title: 'Protect stored account data',
        title: 'PAN is rendered unreadable anywhere it is stored',
        text: 'text',
        saq_scope: ['A-EP', 'B', 'C', 'D'],
        automatable: true,
        status: 'not-tested',
        owner: null,
        notes: null,
        evidence_ids: [],
        ...overrides,
    };
}

describe('status/SAQ metadata', () => {
    it('has metadata for every control status', () => {
        for (const s of ALL_CONTROL_STATUSES) {
            expect(CONTROL_STATUS_META[s].label.length).toBeGreaterThan(1);
        }
    });

    it('has a description for every SAQ type', () => {
        for (const saq of ['A', 'A-EP', 'B', 'C', 'D'] as const) {
            expect(SAQ_DESCRIPTIONS[saq].length).toBeGreaterThan(10);
        }
    });
});

describe('groupByRequirement', () => {
    it('groups controls and computes addressed/in-scope counts', () => {
        const controls = [
            control({ id: '3.1', status: 'compliant' }),
            control({ id: '3.2', status: 'not-tested' }),
            control({ id: '3.4', status: 'non-compliant' }),
            control({ id: '4.1', requirement: 4, requirement_title: 'Encrypt transmission', status: 'not-applicable' }),
        ];
        const groups = groupByRequirement(controls);
        const req3 = groups.find((g) => g.requirement === 3)!;
        expect(req3.inScopeCount).toBe(3);
        expect(req3.addressedCount).toBe(2); // compliant + non-compliant, not the not-tested one

        const req4 = groups.find((g) => g.requirement === 4)!;
        expect(req4.inScopeCount).toBe(0); // the only req-4 control is not-applicable
    });
});

describe('overallProgress', () => {
    it('excludes not-applicable controls from the denominator', () => {
        const controls = [
            control({ id: 'a', status: 'compliant' }),
            control({ id: 'b', status: 'non-compliant' }),
            control({ id: 'c', status: 'not-tested' }),
            control({ id: 'd', status: 'not-applicable' }),
        ];
        const progress = overallProgress(controls);
        expect(progress.total).toBe(3);
        expect(progress.addressed).toBe(2);
        expect(progress.percent).toBe(67);
    });
});

describe('rankGaps', () => {
    it('ranks requirement 3 first, then 4, then everything else', () => {
        const controls = [
            control({ id: '8.2', requirement: 8, status: 'non-compliant' }),
            control({ id: '4.2', requirement: 4, status: 'non-compliant' }),
            control({ id: '3.4', requirement: 3, status: 'non-compliant' }),
            control({ id: '3.2', requirement: 3, status: 'compliant' }), // not a gap
        ];
        const gaps = rankGaps(controls);
        expect(gaps.map((c) => c.id)).toEqual(['3.4', '4.2', '8.2']);
    });
});

describe('buildReportMarkdown', () => {
    it('includes the disclaimer, status table, and gap list', () => {
        const report: ReportModel = {
            saq_type: 'D',
            generated_at: '2026-01-01T00:00:00Z',
            total_controls: 10,
            compliant: 3,
            non_compliant: 2,
            not_applicable: 0,
            in_progress: 1,
            not_tested: 4,
            gaps: [control({ status: 'non-compliant', notes: 'Found in checkout.ts' })],
        };
        const md = buildReportMarkdown(report);
        expect(md).toContain('not a QSA/ASV audit');
        expect(md).toContain('| Non-compliant | 2 |');
        expect(md).toContain('**3.4** (Req 3)');
        expect(md).toContain('Found in checkout.ts');
    });

    it('shows a clean message when there are no gaps', () => {
        const report: ReportModel = { saq_type: 'A', generated_at: 'now', total_controls: 5, compliant: 5, non_compliant: 0, not_applicable: 20, in_progress: 0, not_tested: 0, gaps: [] };
        expect(buildReportMarkdown(report)).toContain('No non-compliant controls');
    });
});

describe('needsOverrideConfirmation', () => {
    it('requires confirmation for an automatable, evidenced control flipping to compliant', () => {
        const c = control({ automatable: true, evidence_ids: ['f1'] });
        expect(needsOverrideConfirmation(c, 'compliant')).toBe(true);
    });

    it('does not require confirmation for non-automatable controls', () => {
        const c = control({ automatable: false, evidence_ids: [] });
        expect(needsOverrideConfirmation(c, 'compliant')).toBe(false);
    });

    it('does not require confirmation when there is no evidence yet', () => {
        const c = control({ automatable: true, evidence_ids: [] });
        expect(needsOverrideConfirmation(c, 'compliant')).toBe(false);
    });

    it('does not require confirmation for statuses other than compliant', () => {
        const c = control({ automatable: true, evidence_ids: ['f1'] });
        expect(needsOverrideConfirmation(c, 'in-progress')).toBe(false);
    });
});
