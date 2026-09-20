// Lighthouse CI panel — runs real Lighthouse audits through the shared
// module job runner, parses the JSON report natively, tracks scores over
// time, evaluates budgets, and generates CI config. See
// catalog/plans/14-lighthouse-ci.md.

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useStore } from '../../../store';
import { lighthouseRepository } from '../../../infrastructure/modules/lighthouse';
import { useModuleJob } from '../../../application/modules/useModuleJob';
import type { LhCapabilities, LhRun, LhRunConfig } from '../../../domain/modules/lighthouse';
import { buildLighthouseJobSpec } from '../../../application/modules/lighthouse/service';
import ModulePanelShell, { PanelEmptyState, PanelErrorBanner, PanelTabs } from '../ModulePanelShell';
import JobConsole from '../JobConsole';
import ScoreGauges from './ScoreGauges';
import VitalsRow from './VitalsRow';
import OpportunitiesList from './OpportunitiesList';
import BudgetsView from './BudgetsView';
import TrendsView from './TrendsView';
import CiConfigView from './CiConfigView';
import RunAuditDialog from './RunAuditDialog';

type ViewId = 'results' | 'budgets' | 'trends' | 'ci';

const LighthousePanel: React.FC = () => {
    const activeModulePanel = useStore((s) => s.activeModulePanel);
    const activeRoot = useStore((s) => s.activeRoot);
    const open = activeModulePanel === 'lighthouse-ci';

    const [capabilities, setCapabilities] = useState<LhCapabilities | null>(null);
    const [runs, setRuns] = useState<LhRun[]>([]);
    const [view, setView] = useState<ViewId>('results');
    const [error, setError] = useState<string | null>(null);
    const [showRunDialog, setShowRunDialog] = useState(false);
    const [selectedUrl, setSelectedUrl] = useState<string | null>(null);

    const job = useModuleJob('lighthouse-ci');
    const queueRef = useRef<{ urls: string[]; config: LhRunConfig | null; currentOutputPath: string | null }>({ urls: [], config: null, currentOutputPath: null });

    useEffect(() => {
        if (!open || !activeRoot) return;
        lighthouseRepository.detect(activeRoot).then(setCapabilities).catch((e) => setError(String(e)));
        lighthouseRepository.runs(activeRoot).then(setRuns).catch((e) => setError(String(e)));
    }, [open, activeRoot]);

    const runOne = useCallback(
        (url: string, config: LhRunConfig) => {
            if (!activeRoot || !capabilities?.tool) return;
            const outputPath = `${activeRoot}/.dlway/modules/lighthouse-ci/reports/${crypto.randomUUID()}.json`;
            queueRef.current.currentOutputPath = outputPath;
            const spec = buildLighthouseJobSpec({
                tool: capabilities.tool,
                url,
                outputPath,
                formFactor: config.formFactor,
                categories: config.categories,
                numberOfRuns: config.numberOfRuns,
                root: activeRoot,
            });
            void job.start(spec);
        },
        [activeRoot, capabilities, job],
    );

    const startAudit = useCallback(
        (config: LhRunConfig) => {
            setShowRunDialog(false);
            queueRef.current.config = config;
            queueRef.current.urls = config.urls.slice(1);
            if (config.urls.length > 0) runOne(config.urls[0], config);
        },
        [runOne],
    );

    useEffect(() => {
        if (job.state !== 'succeeded' && job.state !== 'failed' && job.state !== 'cancelled' && job.state !== 'timed_out') return;
        const outputPath = queueRef.current.currentOutputPath;
        const config = queueRef.current.config;
        if (!outputPath || !config || !activeRoot) return;
        queueRef.current.currentOutputPath = null;

        if (job.state === 'succeeded') {
            (async () => {
                try {
                    const run = await lighthouseRepository.parseReport(outputPath, config.formFactor);
                    await lighthouseRepository.runSave(activeRoot, run);
                    setRuns((prev) => [...prev, run]);
                    setSelectedUrl(run.url);
                } catch (e) {
                    setError(String(e));
                } finally {
                    advanceQueue();
                }
            })();
        } else {
            advanceQueue();
        }

        function advanceQueue() {
            const nextUrls = queueRef.current.urls;
            if (nextUrls.length > 0 && config) {
                const [next, ...rest] = nextUrls;
                queueRef.current.urls = rest;
                runOne(next, config);
            }
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [job.state]);

    const urlsWithRuns = [...new Set(runs.map((r) => r.url))];
    const latestForSelected = [...runs].reverse().find((r) => r.url === (selectedUrl ?? urlsWithRuns[0]));
    const latestAny = runs[runs.length - 1] ?? null;

    const status = latestForSelected
        ? `perf ${Math.round(latestForSelected.scores.performance)} · LCP ${(latestForSelected.vitals.lcp / 1000).toFixed(1)}s`
        : undefined;

    return (
        <ModulePanelShell
            moduleId="lighthouse-ci"
            title="Lighthouse CI"
            codicon="pulse"
            status={status}
            actions={
                <>
                    <button type="button" className="settings-button success" disabled={job.busy} onClick={() => setShowRunDialog(true)}>
                        {job.busy ? 'Running…' : 'Run audit'}
                    </button>
                    <PanelTabs
                        tabs={[
                            { id: 'results', label: 'Results' },
                            { id: 'budgets', label: 'Budgets' },
                            { id: 'trends', label: 'Trends' },
                            { id: 'ci', label: 'CI Config' },
                        ]}
                        active={view}
                        onChange={(id) => setView(id as ViewId)}
                    />
                </>
            }
        >
            {!activeRoot && <PanelEmptyState codicon="pulse" message="Open a folder to use Lighthouse CI." />}
            {activeRoot && error && <PanelErrorBanner message={error} />}
            {activeRoot && (
                <div style={{ height: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                    <div style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
                        {view === 'results' && (
                            <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 16 }}>
                                {urlsWithRuns.length > 1 && (
                                    <select className="settings-select" value={selectedUrl ?? urlsWithRuns[0]} onChange={(e) => setSelectedUrl(e.target.value)}>
                                        {urlsWithRuns.map((u) => (
                                            <option key={u} value={u}>
                                                {u}
                                            </option>
                                        ))}
                                    </select>
                                )}
                                {!latestForSelected && <PanelEmptyState codicon="pulse" message="No audits run yet — click Run audit to start one." />}
                                {latestForSelected && (
                                    <>
                                        <div style={{ fontSize: 11, opacity: 0.6 }}>
                                            {latestForSelected.url} · {latestForSelected.form_factor} · {new Date(latestForSelected.at).toLocaleString()}
                                        </div>
                                        <ScoreGauges scores={latestForSelected.scores} />
                                        <VitalsRow vitals={latestForSelected.vitals} />
                                        <div>
                                            <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 8 }}>Opportunities</div>
                                            <OpportunitiesList opportunities={latestForSelected.opportunities} />
                                        </div>
                                    </>
                                )}
                            </div>
                        )}
                        {view === 'budgets' && <BudgetsView root={activeRoot} latestRun={latestAny} />}
                        {view === 'trends' && <TrendsView runs={runs} />}
                        {view === 'ci' && <CiConfigView root={activeRoot} urls={urlsWithRuns} />}
                    </div>
                    {job.busy && (
                        <div style={{ height: 160, borderTop: '1px solid var(--color-border)' }}>
                            <JobConsole state={job.state} lines={job.lines} busy={job.busy} onCancel={job.cancel} />
                        </div>
                    )}
                </div>
            )}
            {showRunDialog && capabilities && (
                <RunAuditDialog capabilities={capabilities} onRun={startAudit} onClose={() => setShowRunDialog(false)} />
            )}
        </ModulePanelShell>
    );
};

export default LighthousePanel;
