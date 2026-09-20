// Onboarding Docs panel — analyzes the repo into 8 fact sections, renders
// them as editable markdown blocks, tracks staleness per section, and
// writes docs/ONBOARDING.md with a marker-based merge that preserves
// hand-edited content outside the generated blocks.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useStore } from '../../../store';
import { onboardingRepository } from '../../../infrastructure/modules/onboarding';
import type { OnboardingModel } from '../../../domain/modules/onboarding';
import { renderSection, isSectionStale, mergeIntoExisting } from '../../../application/modules/onboarding/service';
import ModulePanelShell, { PanelEmptyState, PanelErrorBanner, PanelSpinner } from '../ModulePanelShell';

const SECTION_LABELS: Record<string, string> = {
    snapshot: 'Project Snapshot',
    prereqs: 'Prerequisites',
    setup: 'Setup',
    run: 'Run / Test / Build',
    dirmap: 'Directory Map',
    owners: 'Who to Ask',
    cicd: 'CI/CD',
    glossary: 'Glossary',
};

const OnboardingPanel: React.FC = () => {
    const activeModulePanel = useStore((s) => s.activeModulePanel);
    const activeRoot = useStore((s) => s.activeRoot);
    const open = activeModulePanel === 'onboarding-docs';

    const [model, setModel] = useState<OnboardingModel | null>(null);
    const [previous, setPrevious] = useState<OnboardingModel | null>(null);
    const [loading, setLoading] = useState(true);
    const [analyzing, setAnalyzing] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [message, setMessage] = useState('');

    useEffect(() => {
        if (!open || !activeRoot) return;
        setLoading(true);
        setError(null);
        onboardingRepository
            .modelGet(activeRoot)
            .then((existing) => {
                setModel(existing);
                setPrevious(existing);
            })
            .catch((e) => setError(String(e)))
            .finally(() => setLoading(false));
    }, [open, activeRoot]);

    const analyze = useCallback(async () => {
        if (!activeRoot) return;
        setAnalyzing(true);
        setError(null);
        try {
            const fresh = await onboardingRepository.analyze(activeRoot);
            setPrevious(model);
            setModel(fresh);
            await onboardingRepository.modelSave(activeRoot, fresh);
        } catch (e) {
            setError(String(e));
        } finally {
            setAnalyzing(false);
        }
    }, [activeRoot, model]);

    const staleCount = useMemo(() => {
        if (!model) return 0;
        return model.sections.filter((s) => isSectionStale(s, previous)).length;
    }, [model, previous]);

    const writeFiles = useCallback(async () => {
        if (!activeRoot || !model) return;
        try {
            const existing = await onboardingRepository.readExisting(activeRoot);
            const merged = mergeIntoExisting(existing, model, activeRoot.split(/[\\/]/).pop() ?? 'Project');
            await onboardingRepository.write(activeRoot, [['docs/ONBOARDING.md', merged]]);
            setMessage('Wrote docs/ONBOARDING.md');
        } catch (e) {
            setMessage(String(e));
        } finally {
            setTimeout(() => setMessage(''), 3000);
        }
    }, [activeRoot, model]);

    return (
        <ModulePanelShell
            moduleId="onboarding-docs"
            title="Onboarding Docs"
            codicon="mortar-board"
            status={model ? `${staleCount} sections stale` : undefined}
            actions={
                <>
                    <button type="button" className="settings-button" disabled={analyzing} onClick={analyze}>
                        {analyzing ? 'Analyzing…' : 'Analyze repo'}
                    </button>
                    <button type="button" className="settings-button success" disabled={!model} onClick={writeFiles}>
                        Write files
                    </button>
                </>
            }
        >
            {!activeRoot && <PanelEmptyState codicon="mortar-board" message="Open a folder to use Onboarding Docs." />}
            {activeRoot && error && <PanelErrorBanner message={error} />}
            {activeRoot && !error && loading && <PanelSpinner />}
            {activeRoot && !error && !loading && !model && (
                <PanelEmptyState codicon="mortar-board" message="No analysis yet." action={{ label: 'Analyze repo', onClick: analyze }} />
            )}
            {activeRoot && !error && !loading && model && (
                <div style={{ display: 'flex', height: '100%' }}>
                    <div style={{ width: 200, borderRight: '1px solid var(--color-border)', overflowY: 'auto', padding: 8 }}>
                        {model.sections.map((s) => (
                            <div key={s.id} style={{ fontSize: 12, padding: '5px 8px' }}>
                                {isSectionStale(s, previous) ? '⟳' : '✓'} {SECTION_LABELS[s.id] ?? s.id}
                            </div>
                        ))}
                    </div>
                    <div style={{ flex: 1, overflowY: 'auto', padding: '12px 20px' }}>
                        <div style={{ fontSize: 10, opacity: 0.5, marginBottom: 12 }}>Analyzed {new Date(model.analyzed_at).toLocaleString()}</div>
                        {model.sections.map((s) => (
                            <div key={s.id} className="settings-card" style={{ marginBottom: 12, padding: 10 }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                                    <span style={{ fontSize: 12, fontWeight: 600 }}>{SECTION_LABELS[s.id] ?? s.id}</span>
                                    {isSectionStale(s, previous) && (
                                        <span className="settings-badge" style={{ background: 'var(--color-accent-yellow)', fontSize: 9 }}>
                                            stale
                                        </span>
                                    )}
                                </div>
                                <pre style={{ fontSize: 11, whiteSpace: 'pre-wrap', fontFamily: 'var(--font-mono)', margin: 0 }}>
                                    {renderSection(s.facts)}
                                </pre>
                            </div>
                        ))}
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

export default OnboardingPanel;
