import { describe, it, expect } from 'vitest';
import {
    REPORT_TEMPLATES,
    templateMeta,
    defaultReportFileName,
    escapeHtml,
    severityDonutSvg,
    buildReportHtml,
    isSelfContained,
} from '../service';
import type { Branding, ReportModel, ReportSection } from '../../../../domain/modules/complianceReports';

function baseModel(sections: ReportSection[]): ReportModel {
    return { title: 'Security Audit Report', generated_at: '2026-01-01T00:00:00Z', scope: 'workspace', sections };
}

function baseBranding(overrides: Partial<Branding> = {}): Branding {
    return { org: 'ACME Corp', logo_data_uri: null, primary_color: '#2563eb', classification: null, footer: null, ...overrides };
}

describe('template metadata', () => {
    it('has all 7 templates from the plan', () => {
        const ids = REPORT_TEMPLATES.map((t) => t.id);
        expect(ids).toEqual(['security-audit', 'pci-saq', 'gdpr', 'nist', 'wcag', 'full', 'executive']);
    });

    it('every template has at least one default source and section', () => {
        for (const t of REPORT_TEMPLATES) {
            expect(t.defaultSources.length).toBeGreaterThan(0);
            expect(t.defaultSections.length).toBeGreaterThan(0);
        }
    });

    it('templateMeta looks up by id', () => {
        expect(templateMeta('pci-saq')?.title).toBe('PCI-DSS SAQ Report');
        expect(templateMeta('bogus')).toBeUndefined();
    });

    it('defaultReportFileName places the file under docs/compliance/ with a date', () => {
        const name = defaultReportFileName('security-audit');
        expect(name).toMatch(/^docs\/compliance\/security-audit-\d{4}-\d{2}-\d{2}\.html$/);
    });
});

describe('escapeHtml', () => {
    it('escapes the five dangerous characters', () => {
        expect(escapeHtml(`<script>alert('x')</script> & "quotes"`)).toBe('&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt; &amp; &quot;quotes&quot;');
    });

    it('handles null/undefined/numbers gracefully', () => {
        expect(escapeHtml(null)).toBe('');
        expect(escapeHtml(undefined)).toBe('');
        expect(escapeHtml(42)).toBe('42');
    });
});

describe('severityDonutSvg', () => {
    it('renders a placeholder when there are no findings', () => {
        const svg = severityDonutSvg({});
        expect(svg).toContain('No findings');
        expect(svg).toContain('<svg');
    });

    it('renders one arc per non-zero severity and the total count', () => {
        const svg = severityDonutSvg({ critical: 3, high: 6, medium: 0 });
        const arcCount = (svg.match(/<circle/g) ?? []).length;
        expect(arcCount).toBe(2); // critical + high only, medium is zero
        expect(svg).toContain('>9<'); // 3 + 6 = 9 total, rendered as the center label
    });

    it('never references an external URL', () => {
        const svg = severityDonutSvg({ critical: 1 });
        expect(isSelfContained(svg)).toBe(true);
    });
});

describe('buildReportHtml', () => {
    it('produces a self-contained document with no external resource references', () => {
        const model = baseModel([
            { id: 'chart-severity', heading: 'Severity Distribution', kind: 'chart-severity', data: { counts: { high: 2 } } },
            { id: 'summary-owasp-top10', heading: 'OWASP Top 10 — Summary', kind: 'summary', data: { total: 2, by_severity: { high: 2 } } },
        ]);
        const html = buildReportHtml(model, baseBranding());
        expect(isSelfContained(html)).toBe(true);
        expect(html.startsWith('<!doctype html>')).toBe(true);
    });

    it('embeds the logo as a data-URI, never an external image URL', () => {
        const model = baseModel([]);
        const branding = baseBranding({ logo_data_uri: 'data:image/png;base64,iVBORw0KGgo=' });
        const html = buildReportHtml(model, branding);
        expect(html).toContain('src="data:image/png;base64,iVBORw0KGgo="');
        expect(isSelfContained(html)).toBe(true);
    });

    it('applies the primary color as a CSS custom property', () => {
        const html = buildReportHtml(baseModel([]), baseBranding({ primary_color: '#ff00aa' }));
        expect(html).toContain('--brand-color: #ff00aa;');
    });

    it('rejects an unsafe primary_color value from being injected into the stylesheet', () => {
        const html = buildReportHtml(baseModel([]), baseBranding({ primary_color: 'red; } body { display:none' }));
        expect(html).toContain('--brand-color: #2563eb;'); // falls back to the safe default
        expect(html).not.toContain('display:none');
    });

    it('shows the classification banner and footer when set', () => {
        const html = buildReportHtml(baseModel([]), baseBranding({ classification: 'Confidential', footer: 'Internal use only' }));
        expect(html).toContain('Confidential');
        expect(html).toContain('Internal use only');
    });

    it('omits the classification/footer markup entirely when unset', () => {
        const html = buildReportHtml(baseModel([]), baseBranding());
        expect(html).not.toContain('class="classification"');
        expect(html).not.toContain('class="footer"');
    });

    it('renders a findings table with severity, rule, title, and location', () => {
        const model = baseModel([
            {
                id: 'findings-owasp-top10',
                heading: 'OWASP Top 10 — Findings',
                kind: 'findings-table',
                data: {
                    findings: [{ id: 'x', module: 'owasp-top10', rule_id: 'A03-eval', severity: 'high', title: 'eval() found', detail: '', file: 'app.js', line: 10, evidence: null, status: 'open', first_seen: '', last_seen: '', extra: '{}' }],
                    truncated: false,
                    total: 1,
                },
            },
        ]);
        const html = buildReportHtml(model, baseBranding());
        expect(html).toContain('A03-eval');
        expect(html).toContain('eval() found');
        expect(html).toContain('app.js:10');
    });

    it('shows a truncation note when a findings table was capped', () => {
        const sample = { id: 'x', module: 'm', rule_id: 'R1', severity: 'low', title: 'a finding', detail: '', file: null, line: null, evidence: null, status: 'open', first_seen: '', last_seen: '', extra: '{}' };
        const model = baseModel([{ id: 'findings-x', heading: 'x', kind: 'findings-table', data: { findings: [sample], truncated: true, total: 300 } }]);
        const html = buildReportHtml(model, baseBranding());
        expect(html).toContain('Showing 1 of 300');
    });

    it('escapes finding data so a malicious title cannot break out of the table', () => {
        const model = baseModel([
            {
                id: 'findings-x',
                heading: 'x',
                kind: 'findings-table',
                data: { findings: [{ id: 'x', module: 'm', rule_id: 'R1', severity: 'high', title: '<img src=x onerror=alert(1)>', detail: '', file: null, line: null, evidence: null, status: 'open', first_seen: '', last_seen: '', extra: '{}' }], truncated: false, total: 1 },
            },
        ]);
        const html = buildReportHtml(model, baseBranding());
        expect(html).not.toContain('<img src=x onerror');
        expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    });

    it('renders a "no findings" note for an empty findings-table section', () => {
        const model = baseModel([{ id: 'findings-x', heading: 'x', kind: 'findings-table', data: { findings: [], truncated: false, total: 0 } }]);
        const html = buildReportHtml(model, baseBranding());
        expect(html).toContain('No findings.');
    });

    it('shows the install note for a summary section with no data source', () => {
        const model = baseModel([{ id: 'summary-x', heading: 'x — Summary', kind: 'summary', data: { source: 'accessibility-checker', installed: false, total: 0, by_severity: {}, note: "Accessibility (WCAG) isn't installed — install it and run a scan to include this section." } }]);
        const html = buildReportHtml(model, baseBranding());
        expect(html).toContain('install it and run a scan to include this section');
    });

    it('renders the PCI assessment section with gap count and control ids', () => {
        const model = baseModel([
            {
                id: 'assessment-pci',
                heading: 'PCI-DSS Checklist',
                kind: 'assessment-pci',
                data: { saq_type: 'D', controls: [{ id: '3.4', requirement: 3, title: 'PAN unreadable', status: 'non-compliant' }, { id: '4.2', requirement: 4, title: 'TLS', status: 'compliant' }] },
            },
        ]);
        const html = buildReportHtml(model, baseBranding());
        expect(html).toContain('SAQ D');
        expect(html).toContain('1 non-compliant control');
        expect(html).toContain('3.4');
        expect(html).not.toContain('>4.2<'); // compliant control isn't listed as a gap
    });

    it('renders the NIST assessment section with rounded coverage percent', () => {
        const model = baseModel([{ id: 'assessment-nist', heading: 'NIST', kind: 'assessment-nist', data: { overall_pct: 61.7, framework: 'csf', baseline: 'moderate', gaps: [{ id: 'IA-5', title: 'Authenticator Management' }] } }]);
        const html = buildReportHtml(model, baseBranding());
        expect(html).toContain('62% coverage');
        expect(html).toContain('IA-5');
    });

    it('renders the GDPR RoPA section as a table', () => {
        const model = baseModel([{ id: 'assessment-gdpr-ropa', heading: 'RoPA', kind: 'assessment-gdpr-ropa', data: [{ data_category: 'email', purpose: 'Login', storage: 'Postgres', retention: '3 years' }] }]);
        const html = buildReportHtml(model, baseBranding());
        expect(html).toContain('email');
        expect(html).toContain('Login');
    });
});

describe('isSelfContained', () => {
    it('flags an external script/img/link/iframe resource reference', () => {
        expect(isSelfContained('<script src="https://evil.example/x.js"></script>')).toBe(false);
        expect(isSelfContained('<img src="https://example.com/a.png">')).toBe(false);
        expect(isSelfContained('<link rel="stylesheet" href="https://fonts.example.com/a.css">')).toBe(false);
    });

    it('does not flag plain text mentioning a URL (e.g. an advisory link in a table cell)', () => {
        expect(isSelfContained('<td>https://nvd.nist.gov/vuln/detail/CVE-2020-1</td>')).toBe(true);
    });

    it('does not flag a data-URI image', () => {
        expect(isSelfContained('<img src="data:image/png;base64,abc=">')).toBe(true);
    });
});
