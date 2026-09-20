// Executive Summary Builder — the plain-language mapping table (the
// module's actual deliverable per the plan: technical finding clusters ->
// business title/impact/action/effort), audience presets, risk-posture
// display helpers, and the HTML/markdown one-pager renderers.

import type { Audience, ExecSummaryModel, FindingCluster, RiskLevel } from '../../../domain/modules/execSummary';

// --- plain-language mapping (the core value) ----------------------------

export interface BusinessRisk {
    title: string;
    level: RiskLevel;
    impact: string;
    action: string;
    effort: 'low' | 'medium' | 'high';
    findingIds: string[];
    module: string;
    ruleId: string;
}

interface BusinessRiskTemplate {
    rulePrefix: string;
    title: string;
    impact: string;
    action: string;
    effort: 'low' | 'medium' | 'high';
}

// Ordered by prefix specificity where it matters (e.g. "PCI-3." before a
// hypothetical bare "PCI-" catch-all) — deterministic, no AI required.
const BUSINESS_RISK_TEMPLATES: BusinessRiskTemplate[] = [
    { rulePrefix: 'SECRET-', title: 'Exposed credentials in source code', impact: 'An attacker who finds this repository could use these credentials to access company systems or third-party services.', action: 'Rotate the exposed credential and remove it from source control history.', effort: 'low' },
    { rulePrefix: 'PCI-3.', title: 'Cardholder data may be stored insecurely', impact: 'Customer payment data could be exposed in a breach, triggering regulatory fines and loss of customer trust.', action: 'Ensure payment data is masked, tokenized, or encrypted wherever it is stored.', effort: 'medium' },
    { rulePrefix: 'PCI-4.', title: 'Payment data transmission may not be fully protected', impact: 'Payment data in transit could be intercepted by an attacker on the network path.', action: 'Enforce strong TLS on every channel that carries payment data.', effort: 'low' },
    { rulePrefix: 'PCI-8.', title: 'Weak authentication near payment systems', impact: 'Hardcoded or default credentials near payment processing increase the chance of unauthorized access.', action: 'Remove hardcoded credentials and enforce strong authentication.', effort: 'low' },
    { rulePrefix: 'A02-', title: 'Weak cryptography in use', impact: 'Sensitive data protected with outdated cryptography could be exposed if intercepted or stolen.', action: 'Upgrade to modern, strong cryptographic algorithms and secure randomness.', effort: 'medium' },
    { rulePrefix: 'A03-', title: 'Injection vulnerabilities in the application', impact: "An attacker could manipulate the application into running unintended commands or database queries, potentially exposing or destroying data.", action: 'Sanitize and parameterize all user input before it reaches a query, command, or the page.', effort: 'medium' },
    { rulePrefix: 'A05-', title: 'Insecure system configuration', impact: 'Default or misconfigured settings could give attackers an easier path into systems.', action: 'Review and harden configuration settings (debug mode, default credentials, container hygiene).', effort: 'low' },
    { rulePrefix: 'A07-', title: 'Weak authentication controls', impact: 'Attackers could impersonate legitimate users or bypass login/token verification.', action: 'Fix authentication and token-validation logic; never accept an unsigned token.', effort: 'medium' },
    { rulePrefix: 'A08-', title: 'Software supply chain integrity gap', impact: 'Unverified or unpinned dependencies and CI steps could introduce malicious code without warning.', action: 'Pin dependencies and CI actions to verified versions; avoid piping downloads directly into a shell.', effort: 'low' },
    { rulePrefix: 'A09-', title: 'Sensitive data may be exposed in logs', impact: 'Logged credentials or tokens can be read by anyone with log access, widening the blast radius of a breach.', action: 'Redact secrets and credentials before logging.', effort: 'low' },
    { rulePrefix: 'A10-', title: 'Server-side request forgery exposure', impact: "An attacker could trick the server into reaching internal systems it shouldn't be able to access.", action: 'Validate and allowlist any server-side outbound request destination.', effort: 'medium' },
    { rulePrefix: 'GDPR-pii-', title: 'Personal data handling may need review', impact: 'Mishandled personal data can lead to regulatory fines and loss of customer trust under GDPR.', action: 'Review data collection points and document a lawful basis and retention policy for each.', effort: 'medium' },
    { rulePrefix: 'GDPR-transfer', title: 'Personal data may be sent abroad without a documented transfer basis', impact: 'International data transfers without a documented safeguard can violate GDPR.', action: 'Document the transfer mechanism (SCCs, adequacy decision) for each third party receiving personal data.', effort: 'medium' },
    { rulePrefix: 'GDPR-tracker', title: 'Tracking scripts may run without documented consent', impact: 'Running trackers before consent violates GDPR/ePrivacy rules and can draw regulatory attention.', action: 'Verify a consent-management flow gates tracker initialization.', effort: 'low' },
    { rulePrefix: 'CVE-', title: 'Known-vulnerable third-party dependency', impact: 'Publicly known vulnerabilities in dependencies are actively scanned for and exploited by attackers.', action: 'Upgrade the affected package to its fixed version.', effort: 'low' },
    { rulePrefix: 'GHSA-', title: 'Known-vulnerable third-party dependency', impact: 'Publicly known vulnerabilities in dependencies are actively scanned for and exploited by attackers.', action: 'Upgrade the affected package to its fixed version.', effort: 'low' },
];

const GENERIC_TEMPLATE: BusinessRiskTemplate = {
    rulePrefix: '',
    title: 'Security finding requiring review',
    impact: "This finding hasn't been mapped to business language yet — review the underlying technical detail.",
    action: 'Review and remediate the underlying technical finding.',
    effort: 'medium',
};

function templateFor(ruleId: string): BusinessRiskTemplate {
    return BUSINESS_RISK_TEMPLATES.find((t) => ruleId.startsWith(t.rulePrefix)) ?? GENERIC_TEMPLATE;
}

export function clusterToBusinessRisk(cluster: FindingCluster): BusinessRisk {
    const template = templateFor(cluster.rule_id);
    const suffix = cluster.count > 1 ? ` (${cluster.count} occurrences)` : '';
    return {
        title: template.title + suffix,
        level: cluster.max_severity as RiskLevel,
        impact: template.impact,
        action: template.action,
        effort: template.effort,
        findingIds: cluster.sample_finding_ids,
        module: cluster.module,
        ruleId: cluster.rule_id,
    };
}

export function topRisksFor(model: ExecSummaryModel): BusinessRisk[] {
    return model.clusters.map(clusterToBusinessRisk);
}

// --- audience presets --------------------------------------------------

export const AUDIENCE_LABELS: Record<Audience, string> = {
    board: 'Board',
    ciso: 'CISO',
    'engineering-leadership': 'Engineering Leadership',
};

/** Whether the raw module/rule id should be shown alongside the business
 * title — hidden for the Board preset, shown for technical audiences. */
export function showsTechnicalDetail(audience: string): boolean {
    return audience !== 'board';
}

// --- risk posture display helpers ---------------------------------------

export const RISK_LEVEL_COLORS: Record<RiskLevel, string> = {
    critical: '#dc2626',
    high: '#f97316',
    medium: '#eab308',
    low: '#16a34a',
};

export function riskLevelLabel(level: string): string {
    return level.charAt(0).toUpperCase() + level.slice(1);
}

export function trendArrow(delta: number | null | undefined): '▲' | '▼' | '—' {
    if (delta == null || Math.abs(delta) < 0.5) return '—';
    return delta > 0 ? '▲' : '▼';
}

// --- one-pager renderers -------------------------------------------------

function escapeHtml(value: unknown): string {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export function buildOnePagerHtml(model: ExecSummaryModel): string {
    const risks = topRisksFor(model);
    const technical = showsTechnicalDetail(model.audience);
    const color = RISK_LEVEL_COLORS[model.risk_level] ?? '#6b7280';
    const arrow = trendArrow(model.score_delta);

    const risksHtml = risks
        .map(
            (r, i) => `<li><strong>${i + 1}. ${escapeHtml(r.title)}</strong> — <span style="color:${RISK_LEVEL_COLORS[r.level] ?? '#6b7280'}">${escapeHtml(riskLevelLabel(r.level))}</span><br/>
        <span>${escapeHtml(r.impact)}</span><br/>
        <em>Recommended: ${escapeHtml(r.action)} (${escapeHtml(r.effort)} effort)</em>
        ${technical ? `<br/><code style="font-size:10px;opacity:0.6">${escapeHtml(r.module)} · ${escapeHtml(r.ruleId)}</code>` : ''}
        </li>`,
        )
        .join('');

    const scorecardHtml = model.scorecard.map((s) => `<span style="margin-right:14px;">${escapeHtml(s.framework)}: ${escapeHtml(s.status)}</span>`).join('');

    return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><title>Security &amp; Compliance — Executive Summary</title>
<style>
body { font-family: -apple-system, sans-serif; padding: 32px; color: #111827; }
.posture { display:flex; align-items:center; gap:12px; padding: 12px; border-left: 6px solid ${color}; background: #f9fafb; margin-bottom: 16px; }
.posture .level { font-size: 20px; font-weight: 700; color: ${color}; }
ol { padding-left: 18px; }
li { margin-bottom: 12px; font-size: 13px; }
.note { font-size: 12px; opacity: 0.7; font-style: italic; }
</style>
</head>
<body>
<h1>Security &amp; Compliance — Executive Summary</h1>
<div class="posture"><span class="level">${escapeHtml(riskLevelLabel(model.risk_level))}</span><span>score ${escapeHtml(Math.round(model.risk_score))}/100 ${arrow}</span></div>
<p>${escapeHtml(model.verdict)}</p>
<p>${model.metrics.open_critical} critical · ${model.metrics.open_high} high${model.metrics.coverage_pct != null ? ` · ${Math.round(model.metrics.coverage_pct)}% NIST coverage` : ''}</p>
<h2>Top Risks</h2>
${risks.length === 0 ? '<p class="note">No significant risks to report.</p>' : `<ol>${risksHtml}</ol>`}
<h2>Compliance Scorecard</h2>
<p>${scorecardHtml}</p>
</body>
</html>`;
}

export function buildOnePagerMarkdown(model: ExecSummaryModel): string {
    const risks = topRisksFor(model);
    const arrow = trendArrow(model.score_delta);
    const lines: string[] = [
        '# Security & Compliance — Executive Summary',
        '',
        `**Risk posture:** ${riskLevelLabel(model.risk_level)} — score ${Math.round(model.risk_score)}/100 ${arrow}`,
        '',
        model.verdict,
        '',
        `${model.metrics.open_critical} critical · ${model.metrics.open_high} high${model.metrics.coverage_pct != null ? ` · ${Math.round(model.metrics.coverage_pct)}% NIST coverage` : ''}`,
        '',
        '## Top Risks',
        '',
    ];
    if (risks.length === 0) {
        lines.push('_No significant risks to report._');
    } else {
        risks.forEach((r, i) => {
            lines.push(`${i + 1}. **${r.title}** (${riskLevelLabel(r.level)}) — ${r.impact} _Recommended: ${r.action} (${r.effort} effort)._`);
        });
    }
    lines.push('', '## Compliance Scorecard', '');
    for (const s of model.scorecard) {
        lines.push(`- **${s.framework}**: ${s.status}`);
    }
    return lines.join('\n') + '\n';
}
