// The open project, in the title bar beside the menus: its name, and a menu to start, open, switch, show, close or delete
// projects (application/workspace/projects.ts). Without a project open it offers to open or make one.
import React, { useEffect, useRef, useState } from 'react';
import { useStore } from '../store';
import { closeProject, deleteProject, missingProjects, openProject, removeFromRecent, revealProject } from '../application/workspace/projects';

const RECENT_SHOWN = 8;

const ProjectSwitcher: React.FC = () => {
    const activeRoot = useStore((s) => s.activeRoot);
    const activeRootName = useStore((s) => s.activeRootName);
    const recent = useStore((s) => s.recentWorkspaces);
    const [open, setOpen] = useState(false);
    const [missing, setMissing] = useState<Set<string>>(new Set());
    const ref = useRef<HTMLDivElement>(null);

    const others = recent.filter((r) => r.path !== activeRoot).slice(0, RECENT_SHOWN);

    useEffect(() => {
        if (!open) return;
        void missingProjects(others.map((r) => r.path)).then(setMissing);
        const away = (event: MouseEvent) => {
            if (ref.current && !ref.current.contains(event.target as Node)) setOpen(false);
        };
        const escape = (event: KeyboardEvent) => {
            if (event.key === 'Escape') setOpen(false);
        };
        document.addEventListener('mousedown', away);
        document.addEventListener('keydown', escape);
        return () => {
            document.removeEventListener('mousedown', away);
            document.removeEventListener('keydown', escape);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);

    const run = (action: () => unknown) => {
        setOpen(false);
        void action();
    };
    const command = (id: string) => run(() => (window as unknown as { executeCommand?: (id: string) => unknown }).executeCommand?.(id));

    return (
        <div ref={ref} className="project-switcher" style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
            <button
                type="button"
                className={`project-switcher-button${open ? ' open' : ''}${activeRoot ? '' : ' empty'}`}
                onClick={() => setOpen((o) => !o)}
                title={activeRoot ?? 'No project open'}
                aria-haspopup="menu"
                aria-expanded={open}
            >
                <i className={`codicon codicon-${activeRoot ? 'folder-opened' : 'folder'}`} aria-hidden />
                <span className="project-switcher-name">{activeRoot ? activeRootName || activeRoot : 'Open a project'}</span>
                <i className="codicon codicon-chevron-down" aria-hidden />
            </button>
            {open && (
                <div className="project-switcher-menu" role="menu">
                    {activeRoot && (
                        <div className="project-switcher-current">
                            <div className="project-switcher-current-name">{activeRootName}</div>
                            <div className="project-switcher-current-path" title={activeRoot}>{activeRoot}</div>
                            <div className="project-switcher-current-actions">
                                <button type="button" onClick={() => run(() => revealProject(activeRoot))}>
                                    <i className="codicon codicon-folder-library" aria-hidden /> Show in folder
                                </button>
                                <button type="button" onClick={() => run(closeProject)}>
                                    <i className="codicon codicon-close" aria-hidden /> Close
                                </button>
                                <button type="button" className="danger" onClick={() => run(() => deleteProject(activeRoot))}>
                                    <i className="codicon codicon-trash" aria-hidden /> Move to Trash
                                </button>
                            </div>
                        </div>
                    )}
                    <button type="button" role="menuitem" className="project-switcher-item" onClick={() => command('dlway.project.new')}>
                        <i className="codicon codicon-new-folder" aria-hidden /> New Project…
                    </button>
                    <button type="button" role="menuitem" className="project-switcher-item" onClick={() => command('explorer.openFolder')}>
                        <i className="codicon codicon-folder-opened" aria-hidden /> Open Folder…
                    </button>
                    {others.length > 0 && <div className="project-switcher-heading">Recent</div>}
                    {others.map((r) => {
                        const gone = missing.has(r.path);
                        return (
                            <div key={r.path} className={`project-switcher-recent${gone ? ' gone' : ''}`}>
                                <button type="button" role="menuitem" className="project-switcher-recent-open" onClick={() => run(() => openProject(r.path))} title={gone ? `${r.path} (not found)` : r.path}>
                                    <i className={`codicon codicon-${gone ? 'warning' : 'folder'}`} aria-hidden />
                                    <span className="project-switcher-recent-text">
                                        <span className="project-switcher-recent-name">{r.name}{gone ? ' · not found' : ''}</span>
                                        <span className="project-switcher-recent-path">{r.path}</span>
                                    </span>
                                </button>
                                <span className="project-switcher-recent-actions">
                                    {!gone && (
                                        <button type="button" title="Show in folder" aria-label={`Show ${r.name} in its folder`} onClick={() => run(() => revealProject(r.path))}>
                                            <i className="codicon codicon-folder-library" aria-hidden />
                                        </button>
                                    )}
                                    <button type="button" title="Remove from this list" aria-label={`Remove ${r.name} from the recent projects`} onClick={() => removeFromRecent(r.path)}>
                                        <i className="codicon codicon-close" aria-hidden />
                                    </button>
                                    {!gone && (
                                        <button type="button" className="danger" title="Move to Trash" aria-label={`Move ${r.name} to the Trash`} onClick={() => run(() => deleteProject(r.path))}>
                                            <i className="codicon codicon-trash" aria-hidden />
                                        </button>
                                    )}
                                </span>
                            </div>
                        );
                    })}
                </div>
            )}
        </div>
    );
};

export default ProjectSwitcher;
