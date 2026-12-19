import React, { useEffect, useState } from 'react';
import { openStudioModule } from '../application/studio/studioViews';
import { AI_ENGINEER_PILLARS, AI_ENGINEER_TAGLINE } from '../lib/aiEngineerManifesto';
import { useStore } from '../store';
import DlwayAppIcon from './DlwayAppIcon';
import { version as APP_VERSION } from '../../package.json';
import { getKeybindingLabel } from '../application/keybindings/keybindingService';
import { deleteProject, missingProjects, openProject, removeFromRecent, revealProject } from '../application/workspace/projects';

const DISMISS_KEY = 'welcome.dismissed';
const PILLARS = AI_ENGINEER_PILLARS;
/** Codicons for the pillars, in AI_ENGINEER_PILLARS order. */
const PILLAR_ICONS = ['shield', 'beaker', 'sparkle'] as const;

const START_ACTIONS = [
    { label: 'New Project…', desc: 'Iris, digits, data science or empty, ready to run', icon: 'new-folder', cmd: 'dlway.project.new' },
    { label: 'New File…', desc: 'Start an empty file', icon: 'new-file', cmd: 'explorer.newFile' },
    { label: 'Open Folder…', desc: 'Open a project from your computer', icon: 'folder-opened', cmd: 'explorer.openFolder' },
    { label: 'Model Builder', desc: 'Design a model and train it on your GPU', icon: 'beaker', cmd: 'dlway.modelBuilder' },
    { label: 'Clone Repository…', desc: 'Copy a Git repository to your computer', icon: 'source-control', cmd: 'git.clone' },
    { label: 'New AI Project…', desc: 'Turn an idea into a planned project', icon: 'sparkle', cmd: 'specs.newProject' },
] as const;
/** Start actions shown as the hero's buttons rather than in the list below it. */
const HERO_COMMANDS: ReadonlySet<string> = new Set(['explorer.openFolder', 'git.clone']);

export interface BrandedWelcomeScreenProps {
    compact?: boolean;
}

const BrandedWelcomeScreen: React.FC<BrandedWelcomeScreenProps> = ({ compact = false }) => {
    const tabs = useStore(s => s.tabs);
    const activeRoot = useStore(s => s.activeRoot);
    const recentWorkspaces = useStore(s => s.recentWorkspaces);
    const welcomeForceVisible = useStore(s => s.welcomeForceVisible);
    const setWelcomeForceVisible = useStore(s => s.setWelcomeForceVisible);

    const [dismissed, setDismissed] = useState<boolean>(() => {
        try { return localStorage.getItem(DISMISS_KEY) === '1'; } catch { return false; }
    });
    const [neverShowOnStartup, setNeverShowOnStartup] = useState(false);
    const [recent, setRecent] = useState<string[]>([]);
    const [missing, setMissing] = useState<Set<string>>(new Set());

    useEffect(() => {
        try {
            const raw = localStorage.getItem('recentFolders');
            const arr = raw ? JSON.parse(raw) : [];
            if (Array.isArray(arr)) setRecent(arr.filter(s => typeof s === 'string').slice(0, 6));
        } catch { /* ignore */ }
    }, []);

    useEffect(() => {
        const onShow = () => {
            try { localStorage.removeItem(DISMISS_KEY); } catch { /* */ }
            setDismissed(false);
            setWelcomeForceVisible(true);
        };
        window.addEventListener('welcome:show', onShow);
        return () => window.removeEventListener('welcome:show', onShow);
    }, [setWelcomeForceVisible]);

    // Folders on the recent list that are not there any more are marked, not opened.
    useEffect(() => {
        let current = true;
        void missingProjects([...recentWorkspaces.map((r) => r.path), ...recent]).then((gone) => { if (current) setMissing(gone); });
        return () => { current = false; };
    }, [recentWorkspaces, recent]);

    const runAction = (cmd: string) => {
        if (cmd === 'specs.newProject') {
            const s = useStore.getState();
            s.setSpecsWizardStep?.('generator');
            s.setSpecsWizardOpen?.(true);
            return;
        }
        if (cmd === 'dlway.modelBuilder') {
            openStudioModule('model');
            return;
        }
        (window as any).executeCommand?.(cmd);
    };

    const onDismissChange = (checked: boolean) => {
        setNeverShowOnStartup(checked);
        if (checked) {
            try { localStorage.setItem(DISMISS_KEY, '1'); } catch { /* */ }
            setDismissed(true);
            setWelcomeForceVisible(false);
        } else {
            try { localStorage.removeItem(DISMISS_KEY); } catch { /* */ }
            setDismissed(false);
        }
    };

    if (compact) {
        return (
            <div className="welcome-compact">
                <DlwayAppIcon size={48} />
                <h2 className="welcome-compact-title">DLWAY</h2>
                <p className="welcome-compact-sub">{AI_ENGINEER_TAGLINE}</p>
                <button type="button" className="welcome-compact-link" onClick={() => useStore.getState().openChatPanel?.()}>
                    Open the agent chat · {getKeybindingLabel('agent.action.focusChat') ?? 'Ctrl+Alt+I'}
                </button>
            </div>
        );
    }

    const visible = welcomeForceVisible || (!dismissed && tabs.length === 0 && !activeRoot);
    if (!visible) return null;

    const recentList = recentWorkspaces.length > 0
        ? recentWorkspaces
        : recent.map(p => ({ path: p, name: p.split(/[\\/]/).slice(-1)[0], openedAt: 0 }));

    // Laid out like the website's hero (dlway.org): pill, "Deep learning, your way.", lede, a
    // gradient primary action beside a ghost one; then the start actions and recent folders.
    return (
        <div className="welcome-simple welcome-screen-overlay">
            <div className="welcome-atmosphere" aria-hidden />
            <div className="welcome-simple-inner">
                <header className="welcome-intro">
                    <p className="dlway-pill">Desktop · v{APP_VERSION}</p>
                    <h1 className="welcome-intro-title">
                        Deep learning,<br />
                        <em className="dlway-gradient-text">your way.</em>
                    </h1>
                    <p className="welcome-intro-lede">{AI_ENGINEER_TAGLINE}</p>
                    <div className="welcome-intro-actions">
                        <button type="button" className="dlway-btn dlway-btn-primary" onClick={() => runAction('explorer.openFolder')}>
                            Open Folder
                            <i className="codicon codicon-arrow-right" aria-hidden />
                        </button>
                        <button type="button" className="dlway-btn dlway-btn-ghost" onClick={() => runAction('git.clone')}>
                            <i className="codicon codicon-source-control" aria-hidden />
                            Clone Repository
                        </button>
                    </div>
                </header>

                <div className="welcome-simple-columns">
                    <section className="welcome-simple-section">
                        <h2 className="dlway-eyebrow">Start</h2>
                        <div className="welcome-simple-actions">
                            {START_ACTIONS.filter(item => !HERO_COMMANDS.has(item.cmd)).map(item => (
                                <button
                                    key={item.cmd}
                                    type="button"
                                    className="welcome-simple-action"
                                    onClick={() => runAction(item.cmd)}
                                >
                                    <span className="welcome-action-icon">
                                        <i className={`codicon codicon-${item.icon}`} />
                                    </span>
                                    <span>
                                        <span className="welcome-simple-action-label">{item.label}</span>
                                        <span className="welcome-simple-action-desc">{item.desc}</span>
                                    </span>
                                    <i className="codicon codicon-arrow-right welcome-action-arrow" aria-hidden />
                                </button>
                            ))}
                        </div>
                    </section>

                    <section className="welcome-simple-section">
                        <h2 className="dlway-eyebrow">Recent</h2>
                        {recentList.length === 0 ? (
                            <div className="welcome-simple-empty">
                                <i className="codicon codicon-history" />
                                <span>No recent folders yet.</span>
                                <span className="welcome-simple-empty-hint">Folders you open show up here.</span>
                            </div>
                        ) : (
                            <div className="welcome-simple-recents">
                                {recentList.map(ws => {
                                    const gone = missing.has(ws.path);
                                    return (
                                        <div key={ws.path} className={`welcome-simple-recent-row${gone ? ' gone' : ''}`}>
                                            <button
                                                type="button"
                                                className="welcome-simple-recent"
                                                onClick={() => void openProject(ws.path)}
                                                title={gone ? `${ws.path} (not found)` : ws.path}
                                            >
                                                <span className="welcome-action-icon">
                                                    <i className={`codicon codicon-${gone ? 'warning' : 'folder'}`} />
                                                </span>
                                                <span>
                                                    <span className="welcome-simple-action-label">{ws.name}{gone ? ' · not found' : ''}</span>
                                                    <span className="welcome-simple-action-desc">{ws.path}</span>
                                                </span>
                                            </button>
                                            <span className="welcome-recent-actions">
                                                {!gone && (
                                                    <button type="button" title="Show in folder" aria-label={`Show ${ws.name} in its folder`} onClick={() => void revealProject(ws.path)}>
                                                        <i className="codicon codicon-folder-library" aria-hidden />
                                                    </button>
                                                )}
                                                <button type="button" title="Remove from this list" aria-label={`Remove ${ws.name} from the recent projects`} onClick={() => removeFromRecent(ws.path)}>
                                                    <i className="codicon codicon-close" aria-hidden />
                                                </button>
                                                {!gone && (
                                                    <button type="button" className="danger" title="Move to Trash" aria-label={`Move ${ws.name} to the Trash`} onClick={() => void deleteProject(ws.path)}>
                                                        <i className="codicon codicon-trash" aria-hidden />
                                                    </button>
                                                )}
                                            </span>
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                    </section>
                </div>

                <section className="welcome-simple-section welcome-pillars-section">
                    <h2 className="dlway-eyebrow">Inside DLWAY</h2>
                    <div className="welcome-simple-pillars">
                        {PILLARS.map((p, i) => (
                            <div key={p.title} className="welcome-simple-pillar">
                                <span className="welcome-pillar-icon">
                                    <i className={`codicon codicon-${PILLAR_ICONS[i] ?? 'sparkle'}`} />
                                </span>
                                <div className="welcome-simple-pillar-title">{p.title}</div>
                                <div className="welcome-simple-pillar-desc">{p.desc}</div>
                            </div>
                        ))}
                    </div>
                </section>

                <label className="welcome-simple-dismiss">
                    <input
                        type="checkbox"
                        checked={neverShowOnStartup}
                        onChange={(e) => onDismissChange(e.target.checked)}
                    />
                    Don&apos;t show this on startup
                </label>
            </div>
        </div>
    );
};

export default BrandedWelcomeScreen;
