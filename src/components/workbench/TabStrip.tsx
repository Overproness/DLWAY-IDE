import React from 'react';
import { Package, type LucideIcon } from 'lucide-react';
import { useStore } from '../../store';
import { STUDIO_PAGE_TAB_ID } from '../../store/editorSlice';
import type { EditorTab } from '../../store/types';
import { studioModule } from '../../application/studio/studioViews';
import { confirmed } from '../../infrastructure/tauri/confirm';

function detectLanguageIcon(filename: string): { type: 'icon' | 'img'; value: string } {
    const ext = filename.split('.').pop()?.toLowerCase() ?? '';
    const fileSvg = `data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyNCIgaGVpZ2h0PSIyNCIgdmlld0JveD0iMCAwIDI0IDI0IiBmaWxsPSJub25lIiBzdHJva2U9IiNhZGRmZmYiIHN0cm9rZS13aWR0aD0iMiIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIiBzdHJva2UtbGluZWpvaW49InJvdW5kIj48cGF0aCBkPSJNMTMgM0g2YTIgMiAwIDAgMC0yIDJ2MTRhMiAyIDAgMCAwIDIgMmgxMmEyIDIgMCAwIDAgMi0yVjlsLTYtNnoiPjwvcGF0aD48cG9seWxpbmUgcG9pbnRzPSIxMyAzIDEzIDkgMTkgOSI+PC9wb2x5bGluZT48L3N2Zz4=`;
    const codeSvg = `data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyNCIgaGVpZ2h0PSIyNCIgdmlld0JveD0iMCAwIDI0IDI0IiBmaWxsPSJub25lIiBzdHJva2U9IiM3OWI4ZmYiIHN0cm9rZS13aWR0aD0iMiIgc3Ryb2tlLWxpbmVjYXA9InJvdW5kIiBzdHJva2UtbGluZWpvaW49InJvdW5kIj48cG9seWxpbmUgcG9pbnRzPSIxNiAxOCAyMiAxMiAxNiA2Ii8+PHBvbHlsaW5lIHBvaW50cz0iOCA2IDIgMTIgOCAxOCIvPjwvc3ZnPg==`;
    const codeExts = ['rs', 'ts', 'tsx', 'js', 'jsx', 'c', 'cpp', 'py', 'go', 'java'];
    return codeExts.includes(ext)
        ? { type: 'img', value: codeSvg }
        : { type: 'img', value: fileSvg };
}

/** DLWAY's own views carry the icon the activity bar shows for them; files get one from their name. */
function tabIcon(tab: EditorTab): { type: 'icon' | 'img'; value: string } | { type: 'lucide'; value: LucideIcon } {
    if (tab.type === 'studio' && tab.studioView) {
        const module = studioModule(tab.studioView);
        if (module) return { type: 'lucide', value: module.icon };
    }
    if (tab.type === 'python') return { type: 'lucide', value: Package };
    if (tab.type === 'settings') return { type: 'icon', value: 'codicon codicon-settings-gear' };
    if (tab.type === 'mcp-store') return { type: 'icon', value: 'codicon codicon-plug' };
    return detectLanguageIcon(tab.filename);
}

const TabStrip: React.FC = () => {
    const tabs = useStore(state => state.tabs);
    const activeTabId = useStore(state => state.activeTabId);
    const closeTab = useStore(state => state.closeTab);
    const setActiveTab = useStore(state => state.setActiveTab);

    return (
        <div className="tabs-row">
            {/* A module shown as a page has no tab (Settings → Appearance → Layout). */}
            {tabs.filter(tab => tab.id !== STUDIO_PAGE_TAB_ID).map(tab => {
                const isActive = tab.id === activeTabId;
                const icon = tabIcon(tab);
                return (
                    <div
                        key={tab.id}
                        className={`tab${isActive ? ' active' : ''}`}
                        onClick={() => setActiveTab(tab.id)}
                        title={tab.path}
                    >
                        {icon.type === 'lucide' ? (
                            <icon.value className="tab-icon tab-module-icon" size={14} strokeWidth={1.8} aria-hidden style={{ marginRight: '6px', opacity: isActive ? 1 : 0.6 }} />
                        ) : icon.type === 'img' ? (
                            <img src={icon.value} style={{ width: '14px', height: '14px', marginRight: '6px', opacity: isActive ? 1 : 0.6 }} />
                        ) : (
                            <i className={`${icon.value} tab-icon`} style={{ fontFamily: 'codicon', fontStyle: 'normal', fontSize: '14px', marginRight: '6px', color: isActive ? 'inherit' : 'var(--vscode-tab-activeForeground)', opacity: isActive ? 1 : 0.6 }} />
                        )}
                        <span className="tab-label">{tab.filename}</span>
                        <div className="tab-actions">
                            {tab.isModified && <span className="dirty-indicator" style={{ marginRight: '2px' }} />}
                            <i
                                className="codicon codicon-close"
                                style={{ fontFamily: 'codicon', fontStyle: 'normal' }}
                                title={tab.isModified ? 'Close (unsaved changes)' : 'Close'}
                                onClick={async (e) => {
                                    e.stopPropagation();
                                    if (tab.isModified) {
                                        const choice = await confirmed(
                                            `'${tab.filename}' has unsaved changes.\n\nOK = Save and close\nCancel = Don't save`
                                        );
                                        if (choice) {
                                            useStore.getState().saveActiveFile().then(() => closeTab(tab.id));
                                        } else {
                                            const discard = await confirmed(`Discard unsaved changes in '${tab.filename}'?`);
                                            if (discard) closeTab(tab.id);
                                        }
                                    } else {
                                        closeTab(tab.id);
                                    }
                                }}
                            />
                        </div>
                    </div>
                );
            })}
            {/* Run and debug the Python file on screen (docs/native-port/15 items 2 and 4), as VS Code's editor title does. */}
            {(() => {
                const active = tabs.find((t) => t.id === activeTabId);
                if (!active || (active.type && active.type !== 'file') || !/\.py$/i.test(active.path)) return null;
                const run = (id: string) => (window as any).executeCommand?.(id);
                return (
                    <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 2, paddingRight: 8, flexShrink: 0 }}>
                        <i className="codicon codicon-play" role="button" aria-label="Run Python File" title="Run Python File (Ctrl+F5)" onClick={() => run('workbench.action.debug.run')} style={{ fontFamily: 'codicon', fontStyle: 'normal', cursor: 'pointer', padding: 4, color: 'var(--brand-primary, var(--vscode-foreground))' }} />
                        <i className="codicon codicon-debug-alt" role="button" aria-label="Debug Python File" title="Debug Python File (F5)" onClick={() => run('workbench.action.debug.start')} style={{ fontFamily: 'codicon', fontStyle: 'normal', cursor: 'pointer', padding: 4 }} />
                    </div>
                );
            })()}
        </div>
    );
};

export default TabStrip;
