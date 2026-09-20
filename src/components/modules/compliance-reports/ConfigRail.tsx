// Left config rail: template picker, data-source scope (checkboxes,
// uninstalled sources disabled with "—"), and section toggles (see plan
// §3's left "CONFIGURE" column).

import React from 'react';
import { useStore } from '../../../store';
import { KNOWN_SOURCES, type ReportConfig } from '../../../domain/modules/complianceReports';
import { REPORT_TEMPLATES, templateMeta } from '../../../application/modules/complianceReports/service';

export interface ConfigRailProps {
    config: ReportConfig;
    onChange: (config: ReportConfig) => void;
}

const SOURCE_LABELS: Record<string, string> = {
    'owasp-top10': 'OWASP Top 10',
    'gdpr-checker': 'GDPR',
    'pci-dss-auditor': 'PCI-DSS',
    'nist-compliance': 'NIST Compliance',
    'accessibility-checker': 'Accessibility (WCAG)',
    'dependency-check-sca': 'Dependency Scanner (SCA)',
};

const SECTION_LABELS: Record<string, string> = {
    summary: 'Executive summary',
    charts: 'Charts',
    findings: 'Findings tables',
};

const ConfigRail: React.FC<ConfigRailProps> = ({ config, onChange }) => {
    const isModuleEnabled = useStore((s) => s.isModuleEnabled);

    const changeTemplate = (template: string) => {
        const meta = templateMeta(template);
        onChange({ ...config, template, sources: meta?.defaultSources ?? config.sources, sections: meta?.defaultSections ?? config.sections });
    };

    const toggleSource = (source: string) => {
        const next = config.sources.includes(source) ? config.sources.filter((s) => s !== source) : [...config.sources, source];
        onChange({ ...config, sources: next });
    };

    const toggleSection = (section: string) => {
        const next = config.sections.includes(section) ? config.sections.filter((s) => s !== section) : [...config.sections, section];
        onChange({ ...config, sections: next });
    };

    return (
        <div style={{ width: 220, flexShrink: 0, borderRight: '1px solid var(--color-border)', padding: 12, overflowY: 'auto', fontSize: 11 }}>
            <div style={{ fontWeight: 600, marginBottom: 6 }}>Template</div>
            <select className="settings-select" style={{ width: '100%', marginBottom: 14, fontSize: 11 }} value={config.template} onChange={(e) => changeTemplate(e.target.value)}>
                {REPORT_TEMPLATES.map((t) => (
                    <option key={t.id} value={t.id}>
                        {t.title}
                    </option>
                ))}
            </select>

            <div style={{ fontWeight: 600, marginBottom: 6 }}>Scope</div>
            {KNOWN_SOURCES.map((source) => {
                const available = isModuleEnabled(source);
                return (
                    <label key={source} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '2px 0', opacity: available ? 1 : 0.5 }}>
                        <input type="checkbox" checked={config.sources.includes(source)} onChange={() => toggleSource(source)} disabled={!available} />
                        {SOURCE_LABELS[source]}
                        {!available && <span style={{ marginLeft: 'auto' }}>—</span>}
                    </label>
                );
            })}

            <div style={{ fontWeight: 600, margin: '14px 0 6px' }}>Sections</div>
            {Object.entries(SECTION_LABELS).map(([id, label]) => (
                <label key={id} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '2px 0' }}>
                    <input type="checkbox" checked={config.sections.includes(id)} onChange={() => toggleSection(id)} />
                    {label}
                </label>
            ))}

            <div style={{ fontWeight: 600, margin: '14px 0 6px' }}>Scope label</div>
            <input className="settings-input" style={{ width: '100%', fontSize: 11 }} value={config.scope_label} onChange={(e) => onChange({ ...config, scope_label: e.target.value })} placeholder="e.g. main branch" />
        </div>
    );
};

export default ConfigRail;
