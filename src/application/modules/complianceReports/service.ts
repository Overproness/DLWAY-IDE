// Compliance Report Generator — the core HTML renderer (ReportModel ->
// self-contained HTML string) plus template metadata. This is the module's
// actual deliverable per the plan's design note: rendering lives here in
// TS (fast, instantly previewable, golden-testable) rather than in the
// backend, which only aggregates data.

import type { Finding } from '../../../domain/modules/findings';
import type { Branding, ReportModel, ReportSection, ReportTemplateId } from '../../../domain/modules/complianceReports';

// --- template metadata -------------------------------------------------

export interface ReportTemplateMeta {
    id: ReportTemplateId;
    title: string;
    defaultSources: string[];
    defaultSections: string[];
}

export const REPORT_TEMPLATES: ReportTemplateMeta[] = [
    { id: 'security-audit', title: 'Security Audit Report', defaultSources: ['owasp-top10', 'dependency-check-sca'], defaultSections: ['summary', 'charts', 'findings'] },
    { id: 'pci-saq', title: 'PCI-DSS SAQ Report', defaultSources: ['pci-dss-auditor'], defaultSections: ['summary', 'findings'] },
    { id: 'gdpr', title: 'GDPR Compliance Report', defaultSources: ['gdpr-checker'], defaultSections: ['summary', 'findings'] },
    { id: 'nist', title: 'NIST Assessment Report', defaultSources: ['nist-compliance'], defaultSections: ['summary'] },
    { id: 'wcag', title: 'Accessibility (WCAG) Report', defaultSources: ['accessibility-checker'], defaultSections: ['summary', 'findings'] },
    { id: 'full', title: 'Full Compliance Assessment', defaultSources: ['owasp-top10', 'gdpr-checker', 'pci-dss-auditor', 'nist-compliance', 'accessibility-checker', 'dependency-check-sca'], defaultSections: ['summary', 'charts', 'findings'] },
    { id: 'executive', title: 'Executive One-Pager', defaultSources: ['owasp-top10', 'gdpr-checker', 'pci-dss-auditor', 'nist-compliance', 'dependency-check-sca'], defaultSections: ['summary', 'charts'] },
];

export function templateMeta(id: string): ReportTemplateMeta | undefined {
    return REPORT_TEMPLATES.find((t) => t.id === id);
}

export function defaultReportFileName(template: string): string {
    const date = new Date().toISOString().slice(0, 10);
    return `docs/compliance/${template}-${date}.html`;
}

// --- HTML escaping ---------------------------------------------------

export function escapeHtml(value: unknown): string {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// --- inline SVG severity donut chart --------------------------------

const SEVERITY_ORDER = ['critical', 'high', 'medium', 'low', 'info'];
const SEVERITY_COLORS: Record<string, string> = { critical: '#dc2626', high: '#f97316', medium: '#eab308', low: '#3b82f6', info: '#9ca3af' };

export function severityDonutSvg(counts: Record<string, number>): string {
    const total = SEVERITY_ORDER.reduce((sum, k) => sum + (counts[k] ?? 0), 0);
    const cx = 70;
    const cy = 70;
    const radius = 55;
    const strokeWidth = 22;
    const circumference = 2 * Math.PI * radius;

    if (total === 0) {
        return `<svg viewBox="0 0 140 140" width="160" height="160" role="img" aria-label="No findings">
            <circle cx="${cx}" cy="${cy}" r="${radius}" fill="none" stroke="#e5e7eb" stroke-width="${strokeWidth}" />
            <text x="${cx}" y="${cy}" text-anchor="middle" dominant-baseline="middle" font-size="14" fill="#374151">No findings</text>
        </svg>`;
    }

    let cumulative = 0;
    const arcs = SEVERITY_ORDER.filter((k) => (counts[k] ?? 0) > 0)
        .map((k) => {
            const value = counts[k];
            const fraction = value / total;
            const dash = fraction * circumference;
            const offset = -cumulative * circumference;
            cumulative += fraction;
            return `<circle cx="${cx}" cy="${cy}" r="${radius}" fill="none" stroke="${SEVERITY_COLORS[k]}" stroke-width="${strokeWidth}" stroke-dasharray="${dash} ${circumference - dash}" stroke-dashoffset="${offset}" transform="rotate(-90 ${cx} ${cy})" />`;
        })
        .join('');

    const legend = SEVERITY_ORDER.filter((k) => (counts[k] ?? 0) > 0)
        .map((k) => `<span style="display:inline-flex;align-items:center;gap:4px;margin-right:10px;font-size:11px;"><span style="width:10px;height:10px;background:${SEVERITY_COLORS[k]};border-radius:2px;display:inline-block;"></span>${escapeHtml(k)}: ${counts[k]}</span>`)
        .join('');

    return `<div style="display:flex;align-items:center;gap:16px;flex-wrap:wrap;">
        <svg viewBox="0 0 140 140" width="160" height="160" role="img" aria-label="Severity distribution">${arcs}<text x="${cx}" y="${cy}" text-anchor="middle" dominant-baseline="middle" font-size="22" fill="#111827">${total}</text></svg>
        <div>${legend}</div>
    </div>`;
}

// --- section renderers -------------------------------------------------

function renderSummarySection(data: any): string {
    if (data.note) {
        return `<p class="note">${escapeHtml(data.note)}</p>`;
    }
    const bySeverity = data.by_severity ?? {};
    const items = Object.entries(bySeverity)
        .map(([sev, count]) => `<span class="sev-${escapeHtml(sev)}">${escapeHtml(sev)}: ${escapeHtml(count)}</span>`)
        .join(' &middot; ');
    return `<p>${escapeHtml(data.total)} total finding${data.total === 1 ? '' : 's'}${items ? ` — ${items}` : ''}</p>`;
}

function renderFindingsTableSection(data: any): string {
    const findings: Finding[] = data.findings ?? [];
    if (findings.length === 0) {
        return '<p class="note">No findings.</p>';
    }
    const rows = findings
        .map(
            (f) =>
                `<tr class="sev-${escapeHtml(f.severity)}"><td>${escapeHtml(f.severity)}</td><td>${escapeHtml(f.rule_id)}</td><td>${escapeHtml(f.title)}</td><td>${escapeHtml(f.file ?? '')}${f.line ? `:${f.line}` : ''}</td></tr>`,
        )
        .join('');
    const note = data.truncated ? `<p class="note">Showing ${findings.length} of ${data.total} — export the full findings list separately for the complete set.</p>` : '';
    return `<table><thead><tr><th>Severity</th><th>Rule</th><th>Title</th><th>Location</th></tr></thead><tbody>${rows}</tbody></table>${note}`;
}

function renderAssessmentPciSection(data: any): string {
    const controls: any[] = data.controls ?? [];
    const gaps = controls.filter((c) => c.status === 'non-compliant');
    const header = `<p>SAQ ${escapeHtml(data.saq_type)} — ${gaps.length} non-compliant control${gaps.length === 1 ? '' : 's'}.</p>`;
    if (gaps.length === 0) return header;
    const items = gaps.map((c) => `<li><strong>${escapeHtml(c.id)}</strong> (Req ${escapeHtml(c.requirement)}) — ${escapeHtml(c.title)}</li>`).join('');
    return `${header}<ul>${items}</ul>`;
}

function renderAssessmentNistSection(data: any): string {
    const pct = typeof data.overall_pct === 'number' ? Math.round(data.overall_pct) : 0;
    const gaps: any[] = data.gaps ?? [];
    const header = `<p>${pct}% coverage (${escapeHtml(data.framework)} · ${escapeHtml(data.baseline)}) — ${gaps.length} gap${gaps.length === 1 ? '' : 's'}.</p>`;
    if (gaps.length === 0) return header;
    const items = gaps.map((c) => `<li><strong>${escapeHtml(c.id)}</strong> — ${escapeHtml(c.title)}</li>`).join('');
    return `${header}<ul>${items}</ul>`;
}

function renderAssessmentGdprRopaSection(data: unknown): string {
    const rows = (Array.isArray(data) ? data : []) as any[];
    if (rows.length === 0) return '<p class="note">No RoPA rows drafted yet.</p>';
    const trs = rows.map((r) => `<tr><td>${escapeHtml(r.data_category)}</td><td>${escapeHtml(r.purpose)}</td><td>${escapeHtml(r.storage)}</td><td>${escapeHtml(r.retention)}</td></tr>`).join('');
    return `<table><thead><tr><th>Category</th><th>Purpose</th><th>Storage</th><th>Retention</th></tr></thead><tbody>${trs}</tbody></table>`;
}

function renderSection(section: ReportSection): string {
    let body: string;
    switch (section.kind) {
        case 'summary':
            body = renderSummarySection(section.data);
            break;
        case 'findings-table':
            body = renderFindingsTableSection(section.data);
            break;
        case 'chart-severity':
            body = severityDonutSvg((section.data as any)?.counts ?? {});
            break;
        case 'assessment-pci':
            body = renderAssessmentPciSection(section.data);
            break;
        case 'assessment-nist':
            body = renderAssessmentNistSection(section.data);
            break;
        case 'assessment-gdpr-ropa':
            body = renderAssessmentGdprRopaSection(section.data);
            break;
        default:
            body = '';
    }
    return `<section class="report-section"><h2>${escapeHtml(section.heading)}</h2>${body}</section>`;
}

// --- top-level document --------------------------------------------

const REPORT_STYLES = `
body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; color: #1a1a1a; margin: 0; padding: 32px; background: #fff; }
.header { display: flex; align-items: center; gap: 12px; border-bottom: 3px solid var(--brand-color); padding-bottom: 14px; margin-bottom: 20px; }
.header img { height: 40px; }
.header .titles { display: flex; flex-direction: column; }
.header .org-title { font-size: 20px; font-weight: 700; }
.header .meta { font-size: 11px; opacity: 0.7; }
.classification { margin-left: auto; font-weight: 700; color: var(--brand-color); text-transform: uppercase; font-size: 11px; }
.report-section { margin-bottom: 24px; }
.report-section h2 { font-size: 15px; border-bottom: 1px solid #e5e7eb; padding-bottom: 6px; }
table { width: 100%; border-collapse: collapse; margin: 8px 0; font-size: 12px; }
th, td { padding: 6px 8px; border-bottom: 1px solid #e5e7eb; text-align: left; }
.sev-critical, .sev-high { color: #b91c1c; font-weight: 600; }
.sev-medium { color: #92400e; }
.sev-low, .sev-info { color: #4b5563; }
.note { font-size: 12px; opacity: 0.7; font-style: italic; }
.footer { margin-top: 32px; font-size: 10px; opacity: 0.6; border-top: 1px solid #e5e7eb; padding-top: 8px; }
@media print {
  .no-print { display: none; }
  .report-section { page-break-inside: avoid; }
  tr { page-break-inside: avoid; }
  thead { display: table-header-group; }
}
`;

/** Renders a self-contained HTML document: inline CSS, inline SVG charts,
 * logo as a data-URI (never an external `<img src="http...">`). Opens
 * offline and prints cleanly via the browser's own print dialog. */
export function buildReportHtml(model: ReportModel, branding: Branding): string {
    const logo = branding.logo_data_uri ? `<img src="${escapeHtml(branding.logo_data_uri)}" alt="${escapeHtml(branding.org)} logo" />` : '';
    const classification = branding.classification ? `<div class="classification">${escapeHtml(branding.classification)}</div>` : '';
    const header = `<div class="header">
        ${logo}
        <div class="titles">
            <div class="org-title">${escapeHtml(branding.org)} — ${escapeHtml(model.title)}</div>
            <div class="meta">Generated ${escapeHtml(model.generated_at)} &middot; scope: ${escapeHtml(model.scope)}</div>
        </div>
        ${classification}
    </div>`;

    const sectionsHtml = model.sections.map(renderSection).join('\n');
    const footer = branding.footer ? `<div class="footer">${escapeHtml(branding.footer)}</div>` : '';

    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(branding.org)} — ${escapeHtml(model.title)}</title>
<style>:root { --brand-color: ${cssColor(branding.primary_color)}; } ${REPORT_STYLES}</style>
</head>
<body>
${header}
${sectionsHtml}
${footer}
</body>
</html>`;
}

/** Only allows a bounded, safe set of CSS color syntaxes into the
 * generated `<style>` block (hex or a plain named color) — branding is
 * user input, and this string is interpolated directly into CSS. */
function cssColor(value: string): string {
    const trimmed = value.trim();
    if (/^#[0-9a-fA-F]{3,8}$/.test(trimmed) || /^[a-zA-Z]+$/.test(trimmed)) {
        return trimmed;
    }
    return '#2563eb';
}

// --- self-containment check (used by tests + optionally the UI) --------

/** True if the HTML has no resource-loading references to an external
 * URL — the acceptance bar for "opens offline, no network calls". Text
 * content containing a URL (e.g. an advisory link) is fine; only actual
 * `src=`/`href=` resource loads matter. */
export function isSelfContained(html: string): boolean {
    const externalResourceRe = /<(script|img|link|iframe)\b[^>]*\b(?:src|href)\s*=\s*["']https?:\/\//i;
    return !externalResourceRe.test(html);
}
