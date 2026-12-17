// Runbook Generator panel — templates, section-anatomy lint, and a drill
// runner that walks Steps as a timestamped checklist and exports a report.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import MonacoEditor from '@monaco-editor/react';
import { useStore } from '../../../store';
import { runbooksRepository } from '../../../infrastructure/modules/runbooks';
import { RUNBOOK_TEMPLATES, renderDrillReport } from '../../../application/modules/runbooks/service';
import type { DrillState, RunbookMeta } from '../../../domain/modules/runbooks';
import ModulePanelShell, { PanelEmptyState, PanelErrorBanner, PanelSpinner, PanelTabs } from '../ModulePanelShell';
import PagePreview from '../knowledge-base/PagePreview';
import { promptDialog } from '../../../application/ui/appDialogs';

type View = 'edit' | 'preview' | 'drill';

const RunbooksPanel: React.FC = () => {
    const activeModulePanel = useStore((s) => s.activeModulePanel);
    const activeRoot = useStore((s) => s.activeRoot);
    const theme = useStore((s) => s.theme);
    const open = activeModulePanel === 'runbook-generator';

    const [runbooks, setRunbooks] = useState<RunbookMeta[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [message, setMessage] = useState('');

    const [currentPath, setCurrentPath] = useState<string | null>(null);
    const [markdown, setMarkdown] = useState('');
    const [dirty, setDirty] = useState(false);
    const [view, setView] = useState<View>('edit');
    const [newMenuOpen, setNewMenuOpen] = useState(false);
    const [drill, setDrill] = useState<DrillState | null>(null);

    const refresh = useCallback(async () => {
        if (!activeRoot) return;
        try {
            setRunbooks(await runbooksRepository.list(activeRoot));
        } catch (e) {
            setError(String(e));
        }
    }, [activeRoot]);

    useEffect(() => {
        if (!open || !activeRoot) return;
        setLoading(true);
        setError(null);
        Promise.all([refresh(), runbooksRepository.drillGet(activeRoot).then(setDrill)]).finally(() => setLoading(false));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, activeRoot]);

    const openRunbook = useCallback(
        async (path: string) => {
            if (!activeRoot) return;
            try {
                const r = await runbooksRepository.read(activeRoot, path);
                setCurrentPath(path);
                setMarkdown(r.markdown);
                setDirty(false);
                setView('edit');
            } catch (e) {
                setMessage(String(e));
            }
        },
        [activeRoot],
    );

    const save = useCallback(async () => {
        if (!activeRoot || !currentPath) return;
        try {
            await runbooksRepository.write(activeRoot, currentPath, markdown);
            setDirty(false);
            await refresh();
            setMessage('Saved');
        } catch (e) {
            setMessage(String(e));
        } finally {
            setTimeout(() => setMessage(''), 2000);
        }
    }, [activeRoot, currentPath, markdown, refresh]);

    const createFromTemplate = useCallback(
        async (templateId: string) => {
            if (!activeRoot) return;
            setNewMenuOpen(false);
            const template = RUNBOOK_TEMPLATES.find((t) => t.id === templateId);
            if (!template) return;
            const service = await promptDialog('Service name', 'my-service');
            if (!service) return;
            try {
                const result = await runbooksRepository.create(activeRoot, template.build(service).match(/^title: (.+)$/m)?.[1] ?? service, template.build(service));
                await refresh();
                await openRunbook(result.path);
            } catch (e) {
                setMessage(String(e));
            }
        },
        [activeRoot, refresh, openRunbook],
    );

    const startDrill = useCallback(async () => {
        if (!activeRoot || !currentPath) return;
        const steps = await runbooksRepository.parseSteps(markdown);
        if (steps.length === 0) {
            setMessage('No Steps section found');
            return;
        }
        const state: DrillState = { runbook: currentPath, started_at: new Date().toISOString(), steps };
        setDrill(state);
        await runbooksRepository.drillSave(activeRoot, state);
        setView('drill');
    }, [activeRoot, currentPath, markdown]);

    const updateDrillStep = useCallback(
        async (index: number, patch: Partial<DrillState['steps'][number]>) => {
            if (!activeRoot || !drill) return;
            const steps = drill.steps.map((s, i) => (i === index ? { ...s, ...patch } : s));
            const next = { ...drill, steps };
            setDrill(next);
            await runbooksRepository.drillSave(activeRoot, next);
        },
        [activeRoot, drill],
    );

    const finishDrill = useCallback(async () => {
        if (!activeRoot || !drill) return;
        const meta = runbooks.find((r) => r.path === drill.runbook);
        const report = renderDrillReport(drill, meta?.title ?? drill.runbook);
        const date = new Date().toISOString().slice(0, 10);
        const base = (meta?.title ?? 'runbook').toLowerCase().replace(/[^a-z0-9]+/g, '-');
        const reportPath = `docs/runbooks/drills/${base}-${date}.md`;
        try {
            await runbooksRepository.write(activeRoot, reportPath, report);
            await runbooksRepository.drillSave(activeRoot, null);
            setDrill(null);
            setMessage(`Drill report saved to ${reportPath}`);
        } catch (e) {
            setMessage(String(e));
        }
    }, [activeRoot, drill, runbooks]);

    const currentMeta = runbooks.find((r) => r.path === currentPath);
    const elapsed = useMemo(() => {
        if (!drill) return '';
        const ms = Date.now() - new Date(drill.started_at).getTime();
        const m = Math.floor(ms / 60000);
        const s = Math.floor((ms % 60000) / 1000);
        return `${m}:${s.toString().padStart(2, '0')}`;
    }, [drill]);
    const drillProgress = drill ? Math.round((drill.steps.filter((s) => s.done || s.skipped).length / drill.steps.length) * 100) : 0;

    return (
        <ModulePanelShell
            moduleId="runbook-generator"
            title="Runbooks"
            codicon="checklist"
            status={runbooks.length > 0 ? `${runbooks.length} runbooks · ${runbooks.filter((r) => r.problems.length > 0).length} with lint warnings` : undefined}
            actions={
                <div style={{ position: 'relative' }}>
                    <button type="button" className="settings-button success" onClick={() => setNewMenuOpen((v) => !v)}>
                        + New from template
                    </button>
                    {newMenuOpen && (
                        <div style={{ position: 'absolute', top: '100%', right: 0, marginTop: 4, background: 'var(--color-surface-overlay)', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', boxShadow: 'var(--shadow-md)', zIndex: 20, minWidth: 220 }}>
                            {RUNBOOK_TEMPLATES.map((t) => (
                                <div key={t.id} style={{ padding: '6px 12px', fontSize: 12, cursor: 'pointer' }} onClick={() => createFromTemplate(t.id)}>
                                    <div>{t.label}</div>
                                    <div style={{ fontSize: 10, opacity: 0.6 }}>{t.description}</div>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            }
        >
            {!activeRoot && <PanelEmptyState codicon="checklist" message="Open a folder to use Runbooks." />}
            {activeRoot && error && <PanelErrorBanner message={error} />}
            {activeRoot && !error && loading && <PanelSpinner />}
            {activeRoot && !error && !loading && runbooks.length === 0 && (
                <PanelEmptyState codicon="checklist" message="No runbooks yet — create one from a template." />
            )}
            {activeRoot && !error && !loading && runbooks.length > 0 && (
                <div style={{ display: 'flex', height: '100%' }}>
                    <div style={{ width: 220, borderRight: '1px solid var(--color-border)', overflowY: 'auto', padding: 8 }}>
                        {runbooks.map((r) => (
                            <div key={r.path} onClick={() => openRunbook(r.path)} style={{ padding: '5px 8px', fontSize: 12, borderRadius: 4, cursor: 'pointer', background: r.path === currentPath ? 'var(--color-active)' : 'transparent' }}>
                                {r.title}
                                {r.problems.length > 0 && <span style={{ marginLeft: 4, color: 'var(--color-accent-yellow)' }}>⚠{r.problems.length}</span>}
                            </div>
                        ))}
                        {currentMeta && currentMeta.problems.length > 0 && (
                            <div style={{ marginTop: 12, borderTop: '1px solid var(--color-border)', paddingTop: 8 }}>
                                <div style={{ fontSize: 10, fontWeight: 600, opacity: 0.7 }}>LINT</div>
                                {currentMeta.problems.map((p, i) => (
                                    <div key={i} style={{ fontSize: 10, padding: '3px 0', color: p.severity === 'warning' ? 'var(--color-accent-yellow)' : 'var(--color-text-muted)' }}>
                                        {p.message}
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                    <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                        {!currentPath && <PanelEmptyState codicon="checklist" message="Select a runbook." />}
                        {currentPath && (
                            <>
                                <div style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 12px', borderBottom: '1px solid var(--color-border)' }}>
                                    <PanelTabs
                                        tabs={[{ id: 'edit', label: 'Edit' }, { id: 'preview', label: 'Preview' }, { id: 'drill', label: 'Drill' }]}
                                        active={view}
                                        onChange={(id) => setView(id as View)}
                                    />
                                    <div style={{ display: 'flex', gap: 6 }}>
                                        {view === 'edit' && (
                                            <button type="button" className="settings-button success" disabled={!dirty} onClick={save}>
                                                Save
                                            </button>
                                        )}
                                        {!drill && <button type="button" className="settings-button" onClick={startDrill}>Start drill</button>}
                                    </div>
                                </div>
                                <div style={{ flex: 1, minHeight: 0 }}>
                                    {view === 'edit' && (
                                        <MonacoEditor
                                            height="100%"
                                            language="markdown"
                                            theme={theme}
                                            value={markdown}
                                            onChange={(v) => {
                                                setMarkdown(v ?? '');
                                                setDirty(true);
                                            }}
                                            options={{ minimap: { enabled: false }, fontSize: 13, wordWrap: 'on' }}
                                        />
                                    )}
                                    {view === 'preview' && <PagePreview markdown={markdown} onNavigate={() => {}} />}
                                    {view === 'drill' && drill && drill.runbook === currentPath && (
                                        <div style={{ padding: 16, overflowY: 'auto', height: '100%' }}>
                                            <div style={{ fontSize: 12, marginBottom: 8 }}>
                                                Elapsed {elapsed} · {drillProgress}% complete
                                            </div>
                                            <div style={{ height: 6, background: 'var(--color-border)', borderRadius: 3, marginBottom: 16 }}>
                                                <div style={{ height: '100%', width: `${drillProgress}%`, background: 'var(--color-accent)', borderRadius: 3 }} />
                                            </div>
                                            {drill.steps.map((step, i) => (
                                                <div key={i} className="settings-card" style={{ marginBottom: 8, padding: 10, opacity: step.done || step.skipped ? 0.6 : 1 }}>
                                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                                        <span style={{ fontSize: 12 }}>
                                                            {i + 1}. {step.text}
                                                        </span>
                                                        <div style={{ display: 'flex', gap: 6 }}>
                                                            {!step.done && !step.skipped && (
                                                                <>
                                                                    <button type="button" className="settings-button success" onClick={() => updateDrillStep(i, { done: new Date().toISOString() })}>
                                                                        ✓ Done
                                                                    </button>
                                                                    <button type="button" className="settings-button" onClick={() => updateDrillStep(i, { skipped: true })}>
                                                                        Skip
                                                                    </button>
                                                                </>
                                                            )}
                                                            {step.done && <span style={{ fontSize: 10, opacity: 0.6 }}>done {new Date(step.done).toLocaleTimeString()}</span>}
                                                            {step.skipped && <span style={{ fontSize: 10, opacity: 0.6 }}>skipped</span>}
                                                        </div>
                                                    </div>
                                                    {step.verify && <div style={{ fontSize: 10, opacity: 0.6, marginTop: 4 }}>Verify: {step.verify}</div>}
                                                    <input
                                                        className="settings-input"
                                                        placeholder="Note…"
                                                        style={{ fontSize: 11, marginTop: 6, width: '100%' }}
                                                        value={step.note ?? ''}
                                                        onChange={(e) => updateDrillStep(i, { note: e.target.value })}
                                                    />
                                                </div>
                                            ))}
                                            <button type="button" className="settings-button success" onClick={finishDrill}>
                                                Finish &amp; export report
                                            </button>
                                        </div>
                                    )}
                                </div>
                            </>
                        )}
                    </div>
                </div>
            )}
            {message && (
                <div style={{ position: 'absolute', bottom: 8, left: 8, fontSize: 11, padding: '4px 8px', background: 'var(--color-surface-overlay)', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)' }}>
                    {message}
                </div>
            )}
        </ModulePanelShell>
    );
};

export default RunbooksPanel;
