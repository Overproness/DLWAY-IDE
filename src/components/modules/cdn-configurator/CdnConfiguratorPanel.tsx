// CDN Configurator panel — cache policy builder, per-target generators
// (Cloudflare/Fastly/Netlify/Vercel), an existing-config validator, and an
// opt-in live header check. See catalog/plans/13-cdn-configurator.md.
//
// Config-as-artifact: this module never calls a CDN's API — it generates
// files the user commits/deploys themselves (plan §1 non-goal).

import React, { useCallback, useEffect, useState } from 'react';
import { useStore } from '../../../store';
import { cdnConfiguratorRepository } from '../../../infrastructure/modules/cdnConfigurator';
import type { CachePolicy, GeneratedFile } from '../../../domain/modules/cdnConfigurator';
import ModulePanelShell, { PanelErrorBanner, PanelTabs } from '../ModulePanelShell';
import PolicyTable from './PolicyTable';
import GenerateView from './GenerateView';
import ValidateView from './ValidateView';
import LiveCheckView from './LiveCheckView';
import SettingsChecklist from './SettingsChecklist';

type ViewId = 'policy' | 'generate' | 'validate' | 'live';

const CdnConfiguratorPanel: React.FC = () => {
    const activeModulePanel = useStore((s) => s.activeModulePanel);
    const activeRoot = useStore((s) => s.activeRoot);
    const open = activeModulePanel === 'cdn-configurator';

    const [policy, setPolicy] = useState<CachePolicy>({ rules: [] });
    const [view, setView] = useState<ViewId>('policy');
    const [error, setError] = useState<string | null>(null);
    const [dirty, setDirty] = useState(false);

    useEffect(() => {
        if (!open || !activeRoot) return;
        cdnConfiguratorRepository
            .policyGet(activeRoot)
            .then((p) => {
                setPolicy(p);
                setDirty(false);
            })
            .catch((e) => setError(String(e)));
    }, [open, activeRoot]);

    const updatePolicy = useCallback((next: CachePolicy) => {
        setPolicy(next);
        setDirty(true);
    }, []);

    const savePolicy = useCallback(async () => {
        if (!activeRoot) return;
        try {
            await cdnConfiguratorRepository.policySave(activeRoot, policy);
            setDirty(false);
        } catch (e) {
            setError(String(e));
        }
    }, [activeRoot, policy]);

    const writeFiles = useCallback(
        async (files: GeneratedFile[]) => {
            if (!activeRoot) throw new Error('Open a folder to write generated files.');
            await cdnConfiguratorRepository.writeFiles(activeRoot, files);
        },
        [activeRoot],
    );

    const status = `${policy.rules.length} rule${policy.rules.length === 1 ? '' : 's'}${dirty ? ' (unsaved)' : ''}`;

    return (
        <ModulePanelShell
            moduleId="cdn-configurator"
            title="CDN Configurator"
            codicon="cloud"
            status={status}
            actions={
                <>
                    <PanelTabs
                        tabs={[
                            { id: 'policy', label: 'Policy' },
                            { id: 'generate', label: 'Generate' },
                            { id: 'validate', label: 'Validate' },
                            { id: 'live', label: 'Live Check' },
                        ]}
                        active={view}
                        onChange={(id) => setView(id as ViewId)}
                    />
                    {activeRoot && (
                        <button type="button" className="settings-button success" disabled={!dirty} onClick={savePolicy}>
                            Save policy
                        </button>
                    )}
                </>
            }
        >
            {error && <PanelErrorBanner message={error} />}
            {!activeRoot && view !== 'live' && (
                <div style={{ padding: 8 }}>
                    <div style={{ fontSize: 11, opacity: 0.6, marginBottom: 8 }}>
                        No folder open — the policy is editable in memory but won't persist, and Write is disabled. Live Check still works.
                    </div>
                </div>
            )}
            <div style={{ height: '100%', display: 'flex', overflow: 'hidden' }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                    {view === 'policy' && <PolicyTable policy={policy} onChange={updatePolicy} />}
                    {view === 'generate' && (
                        <GenerateView policy={policy} onWrite={writeFiles} writeDisabledReason={activeRoot ? undefined : 'Open a folder to write files'} />
                    )}
                    {view === 'validate' && activeRoot && <ValidateView root={activeRoot} />}
                    {view === 'validate' && !activeRoot && <div style={{ padding: 16, fontSize: 11, opacity: 0.6 }}>Open a folder to validate an existing config.</div>}
                    {view === 'live' && <LiveCheckView policy={policy} />}
                </div>
                {view === 'generate' && <SettingsChecklist />}
            </div>
        </ModulePanelShell>
    );
};

export default CdnConfiguratorPanel;
