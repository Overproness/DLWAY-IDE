import React from 'react';
import { Package } from 'lucide-react';
import { useStore } from '../store';
import { STUDIO_MODULES, toggleStudioModule } from '../application/studio/studioViews';
import { STUDIO_PAGE_TAB_ID } from '../store/editorSlice';
import { openPythonView } from '../application/python/runFile';
import { invoke } from '../tauri_bridge';

// Stable sentinel so a missing viewsContainers entry never produces a fresh
// array reference; otherwise Zustand's selector identity check thrashes and
// React logs "The result of getSnapshot should be cached".
const EMPTY_EXTENSION_ITEMS: any[] = [];

/** "Explorer (Ctrl+Shift+E)" → the name the open rail shows and the shortcut beside it; "Canvases — …" → "Canvases". */
function labelOf(title: string): { label: string; shortcut?: string } {
    const shortcut = /\(([^)]*(?:Ctrl|Cmd|Alt|Shift)[^)]*)\)\s*$/.exec(title)?.[1];
    const label = title.replace(/\s*\([^)]*\)\s*$/, '').split(/\s[—:-]\s|:\s/)[0].trim();
    return { label: label || title, shortcut };
}

/** The name and shortcut shown beside an icon while the rail is open (it opens on hover, as the web Studio's does). */
const RailLabel: React.FC<{ title: string; label?: string }> = ({ title, label }) => {
    const parts = labelOf(title);
    return (
        <span className="activity-item-label" aria-hidden>
            <span className="activity-item-label-text">{label ?? parts.label}</span>
            {parts.shortcut && <kbd>{parts.shortcut}</kbd>}
        </span>
    );
};

const ActivityBar: React.FC = () => {
    const activeView = useStore(state => state.activeSidebarView);
    const layoutMode = useStore(state => state.layoutMode);
    const externalBrowserActive = useStore(state => state.externalBrowserActive);
    const setActiveView = useStore(state => state.setActiveSidebarView);
    const isSidebarOpen = useStore(state => state.isSidebarOpen);
    // A DLWAY module shown as a page (Settings → Appearance → Layout) fills the editor area, as in the web Studio.
    const onStudioPage = useStore(state => state.layoutMode === 'editor' && state.activeTabId === STUDIO_PAGE_TAB_ID);

    const extensionItems = useStore(
        state => state.extensionContributions?.viewsContainers?.activitybar ?? EMPTY_EXTENSION_ITEMS
    );

    const items = [
        { id: 'explorer-view', icon: 'files', title: 'Explorer (Ctrl+Shift+E)' },
        { id: 'search-view', icon: 'search', title: 'Search (Ctrl+Shift+F)' },
        { id: 'scm-view', icon: 'source-control', title: 'Source Control (Ctrl+Shift+G)' },
        { id: 'canvas-view', icon: 'layout', title: 'Canvases — interactive agent dashboards' },
        { id: 'debug-view', icon: 'debug-alt', title: 'Run and Debug (Ctrl+Shift+D)' },
        { id: 'extensions-view', icon: 'extensions', title: 'Extensions (Ctrl+Shift+X)' },
        // External browser hidden:
        // { id: 'browser-panel', icon: 'globe', title: 'External Browser — live Firefox (Ctrl+Shift+U)', isBrowser: true },
        ...extensionItems
            .filter((ext: any) => {
                const id = String(ext.id || '').toLowerCase();
                const title = String(ext.title || '').toLowerCase();
                const icon = String(ext.icon || '').toLowerCase();
                // Strictly exclude any agentic/specs/chat views to consolidate in the Right Sidebar
                // This targets robot, sparkle, bot, specs, and AI icons
                const isAgentic = id.includes('agent') || id.includes('specs') || id.includes('ai') || id.includes('chat') ||
                    title.includes('agent') || title.includes('specs') || title.includes('ai') || title.includes('chat') ||
                    icon.includes('robot') || icon.includes('sparkle') || icon.includes('bot') || icon.includes('stars');
                return !isAgentic;
            })
            .map((ext: any) => ({
                id: ext.id,
                icon: ext.icon,
                title: ext.title,
                base64_icon: ext.base64_icon,
                isExtension: true
            }))
    ];

    // The DLWAY modules open as a page or as editor tabs, so their slot lights up with that, not with the side bar view.
    const activeTab = useStore(state => (state.layoutMode === 'editor' ? state.tabs.find(t => t.id === state.activeTabId) : undefined));
    const dlwayItems = [
        ...STUDIO_MODULES.map(m => ({ id: m.view as string, icon: m.icon, title: `${m.title}: ${m.description}`, label: m.title, active: activeTab?.studioView === m.view, open: () => toggleStudioModule(m.view) })),
        { id: 'python', icon: Package, title: 'Python: environments, packages and GPU', label: 'Python', active: activeTab?.type === 'python', open: () => openPythonView() },
    ];
    // The everyday IDE views stay above the modules; canvases, extensions and PyTorch Studio sit below them.
    const below = ['canvas-view', 'extensions-view', 'pytorch-studio'];
    const coreItems = items.filter(item => !below.includes(item.id) && !(item as any).isExtension);
    const otherItems = items.filter(item => !coreItems.includes(item));

    // Same picker as Ctrl+K Ctrl+T (components/ColorThemePicker.tsx).
    const openThemePicker = () => (window as any).executeCommand?.('workbench.action.selectTheme');

    const renderViewItem = (item: (typeof items)[number]) => (
        <div
            key={item.id}
            className={`activity-item ${(activeView === item.id && isSidebarOpen && !onStudioPage) || ((item as any).isBrowser && externalBrowserActive) ? 'active' : ''}`}
            data-title={item.title}
            aria-label={labelOf(item.title).label}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); (e.currentTarget as HTMLElement).click(); } }}
            onClick={() => {
                if ((item as any).isBrowser) {
                    import('../application/browser/openBrowserPanel').then(m => m.toggleExternalBrowser());
                    return;
                }
                const store = (window as any).useStore?.getState();
                if (store && store.layoutMode !== 'editor') {
                    store.setLayoutMode('editor');
                }
                if (onStudioPage) {
                    // From a module page, Explorer, Search and the rest go back to the editor with that view open.
                    useStore.getState().closeStudioPage();
                    useStore.setState({ activeSidebarView: item.id, isSidebarOpen: true });
                } else {
                    setActiveView(item.id);
                }
                invoke("check_activation_event", { event: `onView:${item.id}` });
            }}
        >
            <div className="activity-item-icon">
                {item.base64_icon ? (
                    <img src={item.base64_icon} style={{ width: '24px', height: '24px', opacity: activeView === item.id ? 1 : 0.6 }} alt="" />
                ) : (
                    <i className={`codicon codicon-${item.icon}`} style={{ fontFamily: 'codicon', fontStyle: 'normal' }}></i>
                )}
            </div>
            <RailLabel title={item.title} />
        </div>
    );

    const bottomItem = (title: string, icon: string, onClick: () => void, id?: string) => (
        <div
            className="activity-item"
            data-title={title}
            aria-label={labelOf(title).label}
            role="button"
            tabIndex={0}
            id={id}
            onClick={onClick}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick(); } }}
        >
            <div className="activity-item-icon">
                <i className={`codicon codicon-${icon}`} style={{ fontFamily: 'codicon', fontStyle: 'normal' }} />
            </div>
            <RailLabel title={title} />
        </div>
    );

    return (
        // The rail keeps its narrow slot in the layout; the panel inside opens over what is beside it, so nothing moves.
        <div className="activity-rail">
        <aside className="activity-bar" id="activity-bar" aria-label="Views and modules">
            <div className="activity-bar-top">
                {coreItems.map(renderViewItem)}
                <div className="activity-separator" role="separator" />
                {dlwayItems.map(item => (
                    <div
                        key={item.id}
                        className={`activity-item ${item.active ? 'active' : ''}`}
                        data-title={item.title}
                        role="button"
                        tabIndex={0}
                        aria-label={item.label}
                        aria-pressed={item.active}
                        data-dlway-module={item.id}
                        onClick={item.open}
                        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); item.open(); } }}
                    >
                        <div className="activity-item-icon">
                            <item.icon className="module-icon" size={20} strokeWidth={1.6} aria-hidden />
                        </div>
                        <RailLabel title={item.title} label={item.label} />
                    </div>
                ))}
                <div className="activity-separator" role="separator" />
                {otherItems.map(renderViewItem)}
            </div>
            <div className="activity-bar-bottom">
                {bottomItem('Accounts & Subscription', 'account', () => (window as any).useStore?.getState().openSettings?.('user'))}
                {bottomItem('Color Theme (Ctrl+K Ctrl+T)', 'paintcan', openThemePicker)}
                {bottomItem('Settings', 'gear', () => (window as any).useStore?.getState().openSettings(), 'activity-settings')}
            </div>
        </aside>
        </div>
    );
};

export default ActivityBar;
