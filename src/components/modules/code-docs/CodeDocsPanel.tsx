// Code Docs Generator panel — detects TypeDoc/JSDoc, Sphinx, and rustdoc,
// scaffolds minimal configs, runs them via the shared job runner, and
// shows a native doc-coverage report with worst-file rankings.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useStore } from '../../../store';
import { codeDocsRepository } from '../../../infrastructure/modules/codeDocs';
import type { DocCoverage, RunnerId, RunnerStatus, ScaffoldFile } from '../../../domain/modules/codeDocs';
import { buildRunJobSpec, outputDirFor, statusGlyph } from '../../../application/modules/codeDocs/service';
import { useModuleJob } from '../../../application/modules/useModuleJob';
import { usePreviewServer } from '../../../application/modules/usePreviewServer';
import ModulePanelShell, { PanelEmptyState, PanelErrorBanner, PanelSpinner } from '../ModulePanelShell';
import JobConsole from '../JobConsole';
import { BarChart } from '../charts';

type View = 'runners' | 'coverage' | 'preview';

const GLYPH_LABEL: Record<string, string> = {
    ready: '● Ready',
    'needs-config': '⚠ Needs config',
    'tool-missing': '✗ Tool missing',
    na: '– Not applicable',
};

const CodeDocsPanel: React.FC = () => {
    const activeModulePanel = useStore((s) => s.activeModulePanel);
    const activeRoot = useStore((s) => s.activeRoot);
    const open = activeModulePanel === 'code-docs-generator';

    const [statuses, setStatuses] = useState<RunnerStatus[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [view, setView] = useState<View>('runners');
    const [coverage, setCoverage] = useState<DocCoverage[] | null>(null);
    const [previewDir, setPreviewDir] = useState<string | null>(null);
    const [runningRunner, setRunningRunner] = useState<RunnerId | null>(null);
    const [pendingScaffold, setPendingScaffold] = useState<{ runner: RunnerId; files: ScaffoldFile[] } | null>(null);

    const job = useModuleJob('code-docs-generator');
    const preview = usePreviewServer(previewDir, activeRoot ?? undefined);

    const refresh = useCallback(async () => {
        if (!activeRoot) return;
        try {
            const found = await codeDocsRepository.detect(activeRoot);
            setStatuses(found);
        } catch (e) {
            setError(String(e));
        }
    }, [activeRoot]);

    useEffect(() => {
        if (!open || !activeRoot) return;
        setLoading(true);
        setError(null);
        refresh().finally(() => setLoading(false));
    }, [open, activeRoot, refresh]);

    const runRunner = useCallback(
        async (runner: RunnerId) => {
            if (!activeRoot) return;
            setRunningRunner(runner);
            await job.start(buildRunJobSpec(runner, activeRoot));
        },
        [activeRoot, job],
    );

    useEffect(() => {
        if (job.state === 'succeeded' && runningRunner) {
            void refresh();
        }
    }, [job.state, runningRunner, refresh]);

    const scaffoldRunner = useCallback(
        async (runner: RunnerId) => {
            if (!activeRoot) return;
            try {
                const files = await codeDocsRepository.scaffold(activeRoot, runner);
                setPendingScaffold({ runner, files });
            } catch (e) {
                setError(String(e));
            }
        },
        [activeRoot],
    );

    const confirmScaffold = useCallback(async () => {
        if (!activeRoot || !pendingScaffold) return;
        await codeDocsRepository.writeScaffold(activeRoot, pendingScaffold.files);
        setPendingScaffold(null);
        await refresh();
    }, [activeRoot, pendingScaffold, refresh]);

    const loadCoverage = useCallback(async () => {
        if (!activeRoot) return;
        setView('coverage');
        try {
            const cov = await codeDocsRepository.coverage(activeRoot);
            setCoverage(cov);
        } catch (e) {
            setError(String(e));
        }
    }, [activeRoot]);

    const overallCoveragePct = useMemo(() => {
        if (!coverage || coverage.length === 0) return null;
        const total = coverage.reduce((s, c) => s + c.total, 0);
        const documented = coverage.reduce((s, c) => s + c.documented, 0);
        return total === 0 ? 0 : Math.round((documented / total) * 100);
    }, [coverage]);

    return (
        <ModulePanelShell
            moduleId="code-docs-generator"
            title="Code Docs"
            codicon="book"
            status={
                statuses.length > 0
                    ? `${statuses.length} toolchains${overallCoveragePct != null ? ` · coverage ${overallCoveragePct}%` : ''}`
                    : undefined
            }
            actions={
                <>
                    <button type="button" className="settings-button" onClick={() => setView('runners')}>
                        Runners
                    </button>
                    <button type="button" className="settings-button" onClick={loadCoverage}>
                        Coverage
                    </button>
                </>
            }
        >
            {!activeRoot && <PanelEmptyState codicon="book" message="Open a folder to use Code Docs." />}
            {activeRoot && error && <PanelErrorBanner message={error} />}
            {activeRoot && !error && loading && <PanelSpinner />}

            {activeRoot && !error && !loading && view === 'runners' && (
                <div style={{ padding: 12, overflowY: 'auto', height: '100%' }}>
                    {statuses.map((s) => {
                        const glyph = statusGlyph(s.id, s);
                        return (
                            <div key={s.id} className="settings-card" style={{ marginBottom: 8, padding: 10 }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                    <div>
                                        <span style={{ fontWeight: 600, fontSize: 13, textTransform: 'capitalize' }}>{s.id}</span>
                                        <span style={{ marginLeft: 8, fontSize: 11, opacity: 0.7 }}>{GLYPH_LABEL[glyph]}</span>
                                    </div>
                                    <div style={{ display: 'flex', gap: 6 }}>
                                        {glyph === 'needs-config' && (
                                            <button type="button" className="settings-button" onClick={() => scaffoldRunner(s.id as RunnerId)}>
                                                Scaffold…
                                            </button>
                                        )}
                                        {glyph === 'ready' && (
                                            <button
                                                type="button"
                                                className="settings-button success"
                                                disabled={job.busy}
                                                onClick={() => runRunner(s.id as RunnerId)}
                                            >
                                                Run
                                            </button>
                                        )}
                                        {glyph === 'tool-missing' && s.install_hint && (
                                            <span style={{ fontSize: 10, opacity: 0.6, fontFamily: 'var(--font-mono)' }}>{s.install_hint}</span>
                                        )}
                                        <button
                                            type="button"
                                            className="settings-button"
                                            onClick={() => setPreviewDir(s.output_dir ?? outputDirFor(s.id as RunnerId))}
                                        >
                                            Preview
                                        </button>
                                    </div>
                                </div>
                                {s.config_path && <div style={{ fontSize: 10, opacity: 0.5, marginTop: 4 }}>config: {s.config_path}</div>}
                            </div>
                        );
                    })}

                    {pendingScaffold && (
                        <div className="settings-card" style={{ marginTop: 12, padding: 10 }}>
                            <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>Scaffold {pendingScaffold.runner}</div>
                            {pendingScaffold.files.map((f) => (
                                <div key={f.path} style={{ fontSize: 11, fontFamily: 'var(--font-mono)', marginBottom: 4 }}>
                                    {f.path}
                                </div>
                            ))}
                            <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                                <button type="button" className="settings-button success" onClick={confirmScaffold}>
                                    Write files
                                </button>
                                <button type="button" className="settings-button" onClick={() => setPendingScaffold(null)}>
                                    Cancel
                                </button>
                            </div>
                        </div>
                    )}

                    {(job.busy || job.lines.length > 0) && (
                        <div style={{ marginTop: 12, height: 200 }}>
                            <JobConsole state={job.state} lines={job.lines} busy={job.busy} onCancel={job.cancel} />
                        </div>
                    )}
                </div>
            )}

            {activeRoot && !error && !loading && view === 'coverage' && coverage && (
                <div style={{ padding: 12, overflowY: 'auto', height: '100%' }}>
                    {coverage.map((c) => (
                        <div key={c.language} className="settings-card" style={{ marginBottom: 12, padding: 10 }}>
                            <div style={{ fontSize: 13, fontWeight: 600 }}>
                                {c.language} · {c.total === 0 ? 0 : Math.round((c.documented / c.total) * 100)}% ({c.documented}/{c.total})
                            </div>
                            {c.by_dir.length > 0 && (
                                <div style={{ marginTop: 8 }}>
                                    <BarChart
                                        orientation="horizontal"
                                        data={c.by_dir.slice(0, 10).map((d) => ({ label: d.dir || '.', value: d.total === 0 ? 0 : Math.round((d.documented / d.total) * 100) }))}
                                        height={Math.min(240, 30 * c.by_dir.length + 20)}
                                    />
                                </div>
                            )}
                            <div style={{ fontSize: 10, fontWeight: 600, opacity: 0.7, marginTop: 8 }}>WORST FILES</div>
                            {c.worst_files.slice(0, 10).map((f) => (
                                <div key={f.path} style={{ fontSize: 11, fontFamily: 'var(--font-mono)', padding: '2px 0' }}>
                                    {f.path} — {f.documented}/{f.total}
                                </div>
                            ))}
                        </div>
                    ))}
                </div>
            )}

            {previewDir && (
                <div style={{ position: 'absolute', inset: 0, background: 'var(--color-surface)', display: view === 'preview' ? 'flex' : 'none', flexDirection: 'column' }}>
                    <div style={{ padding: 6, borderBottom: '1px solid var(--color-border)', display: 'flex', justifyContent: 'space-between' }}>
                        <span style={{ fontSize: 11, opacity: 0.6 }}>{preview.url ?? 'starting preview…'}</span>
                        <button type="button" className="settings-button" onClick={() => setPreviewDir(null)}>
                            Close preview
                        </button>
                    </div>
                    {preview.url && <iframe title="docs preview" src={preview.url} style={{ flex: 1, border: 'none' }} />}
                    {preview.error && <PanelErrorBanner message={preview.error} />}
                </div>
            )}
            {previewDir && view !== 'preview' && (
                <div style={{ position: 'absolute', bottom: 8, right: 8 }}>
                    <button type="button" className="settings-button success" onClick={() => setView('preview')}>
                        Open preview
                    </button>
                </div>
            )}
        </ModulePanelShell>
    );
};

export default CodeDocsPanel;
