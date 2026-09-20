// Executive Summary Builder panel — a non-technical, leadership-ready
// one-pager: risk posture, top risks in plain language, trend, and a
// compliance scorecard. See catalog/plans/23-executive-summary.md.
//
// v1 scope note: the plan's optional "Refine tone (AI)" pass isn't wired
// up here — the deterministic plain-language mapping is the real
// deliverable and stands on its own (documented cut, not a silent gap).

import React, { useCallback, useEffect, useState } from 'react';
import { useStore } from '../../../store';
import { execSummaryRepository } from '../../../infrastructure/modules/execSummary';
import { buildOnePagerHtml, buildOnePagerMarkdown, AUDIENCE_LABELS } from '../../../application/modules/execSummary/service';
import { DEFAULT_EXEC_SUMMARY_CONFIG, type Audience, type ExecSummaryConfig, type ExecSummaryModel } from '../../../domain/modules/execSummary';
import ModulePanelShell, { PanelEmptyState, PanelErrorBanner, PanelSpinner } from '../ModulePanelShell';
import OnePager from './OnePager';

const MODULE_ID = 'executive-summary';

const ExecSummaryPanel: React.FC = () => {
    const activeModulePanel = useStore((s) => s.activeModulePanel);
    const activeRoot = useStore((s) => s.activeRoot);
    const open = activeModulePanel === MODULE_ID;

    const [config, setConfig] = useState<ExecSummaryConfig>(DEFAULT_EXEC_SUMMARY_CONFIG);
    const [model, setModel] = useState<ExecSummaryModel | null>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [status, setStatus] = useState<string | null>(null);

    const build = useCallback(async () => {
        if (!activeRoot) return;
        setLoading(true);
        setError(null);
        try {
            const result = await execSummaryRepository.build(activeRoot, config);
            setModel(result);
        } catch (e) {
            setError(String(e));
        } finally {
            setLoading(false);
        }
    }, [activeRoot, config]);

    useEffect(() => {
        if (!open || !activeRoot) return;
        execSummaryRepository.configGet(activeRoot).then(setConfig).catch(() => {});
    }, [open, activeRoot]);

    useEffect(() => {
        if (!open || !activeRoot || model) return;
        build();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, activeRoot]);

    const changeConfig = useCallback(
        (patch: Partial<ExecSummaryConfig>) => {
            const next = { ...config, ...patch };
            setConfig(next);
            if (activeRoot) execSummaryRepository.configSave(activeRoot, next).catch((e) => setError(String(e)));
        },
        [config, activeRoot],
    );

    const takeSnapshot = useCallback(async () => {
        if (!activeRoot || !model) return;
        try {
            await execSummaryRepository.snapshot(activeRoot, model.risk_score, model.metrics.open_critical);
            setStatus('Snapshot recorded.');
            build();
        } catch (e) {
            setStatus(`Snapshot failed: ${String(e)}`);
        }
    }, [activeRoot, model, build]);

    const exportHtml = useCallback(async () => {
        if (!activeRoot || !model) return;
        try {
            const path = await execSummaryRepository.write(activeRoot, 'docs/compliance/executive-summary.html', buildOnePagerHtml(model));
            setStatus(`Exported to ${path}`);
        } catch (e) {
            setStatus(`Export failed: ${String(e)}`);
        }
    }, [activeRoot, model]);

    const exportMarkdown = useCallback(async () => {
        if (!activeRoot || !model) return;
        try {
            const path = await execSummaryRepository.write(activeRoot, 'docs/compliance/executive-summary.md', buildOnePagerMarkdown(model));
            setStatus(`Exported to ${path}`);
        } catch (e) {
            setStatus(`Export failed: ${String(e)}`);
        }
    }, [activeRoot, model]);

    const copyMarkdown = useCallback(() => {
        if (!model) return;
        navigator.clipboard?.writeText(buildOnePagerMarkdown(model)).then(() => setStatus('Copied markdown to clipboard.'));
    }, [model]);

    const statusLine = model ? `risk ${model.risk_level.toUpperCase()} · ${model.metrics.open_critical} crit${model.score_delta ? (model.score_delta > 0 ? ' · ▲' : ' · ▼') : ''}` : undefined;

    return (
        <ModulePanelShell
            moduleId={MODULE_ID}
            title="Executive Summary"
            codicon="graph"
            status={statusLine}
            actions={
                <>
                    <select className="settings-select" style={{ fontSize: 11 }} value={config.audience} onChange={(e) => changeConfig({ audience: e.target.value as Audience })}>
                        {Object.entries(AUDIENCE_LABELS).map(([id, label]) => (
                            <option key={id} value={id}>
                                {label}
                            </option>
                        ))}
                    </select>
                    <button type="button" className="settings-button" disabled={!model} onClick={takeSnapshot}>
                        Snapshot
                    </button>
                    <button type="button" className="settings-button success" disabled={loading} onClick={build}>
                        {loading ? 'Building…' : 'Refresh'}
                    </button>
                    <button type="button" className="settings-button" disabled={!model} onClick={exportHtml}>
                        Export HTML
                    </button>
                    <button type="button" className="settings-button" disabled={!model} onClick={exportMarkdown}>
                        Export Markdown
                    </button>
                    <button type="button" className="settings-button" disabled={!model} onClick={copyMarkdown}>
                        Copy
                    </button>
                </>
            }
        >
            {!activeRoot && <PanelEmptyState codicon="graph" message="Open a folder to use the Executive Summary Builder." />}
            {activeRoot && error && <PanelErrorBanner message={error} />}
            {activeRoot && (
                <div style={{ height: '100%', overflowY: 'auto', position: 'relative' }}>
                    {loading && <PanelSpinner />}
                    {!model && !loading && <PanelEmptyState codicon="graph" message="Building the executive summary…" />}
                    {model && <OnePager model={model} />}
                    {status && <div style={{ padding: '4px 16px', fontSize: 10, opacity: 0.7 }}>{status}</div>}
                </div>
            )}
        </ModulePanelShell>
    );
};

export default ExecSummaryPanel;
