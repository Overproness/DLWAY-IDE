import React, { useCallback, useRef, useEffect, useLayoutEffect, useState, lazy, Suspense } from 'react';
import ActivityBar from './ActivityBar';
import Sidebar from './Sidebar';
import BrandedWelcomeScreen from './BrandedWelcomeScreen';
import OllamaProgressBar from './OllamaProgressBar';
import { useStore } from '../store';
import { RIGHT_SIDEBAR_MIN_WIDTH } from '../store/layoutSlice';
import { ACTIVITY_BAR_WIDTH, shellLayout } from '../domain/layout/shellLayout';
import { STUDIO_PAGE_TAB_ID } from '../store/editorSlice';
import TabStrip from './workbench/TabStrip';
import ToastManager from './ToastManager';
import { ErrorBoundary } from './ErrorBoundary';
import { useOpenOnPortableLink } from '../application/modules/portable/useOpenOnLink';
import { invoke } from '@tauri-apps/api/core';
import { getChatPanelVariant, PANEL_VARIANT_EVENT, type ChatPanelVariant } from '../application/chat/chatNavigation';

const BottomPanel = lazy(() => import('./BottomPanel'));

const CopilotPanel = lazy(() => import('./copilot/CopilotPanel'));
/** Previous chat panel, kept reachable via "Agent: Use Classic Chat Panel" while the new one beds in. */
const ClassicChatPanel = lazy(() => import('./RightSidebar'));
const Editor = lazy(() => import('./Editor'));
const SettingsPage = lazy(() => import('./SettingsPage'));
const McpStorePanel = lazy(() => import('./McpStorePanel'));
const CanvasView = lazy(() => import('./canvas/CanvasView'));
const PythonView = lazy(() => import('./dlway/python/PythonView'));
const FileViewer = lazy(() => import('./viewers/FileViewer'));
const NotebookEditor = lazy(() => import('./notebook/NotebookEditor'));
const HelpView = lazy(() => import('./help/HelpView'));
const NewProjectDialog = lazy(() => import('./NewProjectDialog'));
const VisualLab = lazy(() => import('./visual/VisualLab'));
const SpecsToCodeWizard = lazy(() => import('./SpecsToCodeWizard'));
const ActiveModulePanelHost = lazy(() => import('./modules/ActiveModulePanelHost'));
const BrowserPreviewWorkbench = lazy(() => import('./browser/BrowserPreviewWorkbench'));
const DiffViewer = lazy(() => import('./DiffViewer'));
const PlanningPanel = lazy(() => import('./PlanningPanel').then(m => ({ default: m.PlanningPanel })));
const GhostRuntimePanel = lazy(() => import('./GhostRuntimePanel').then(m => ({ default: m.GhostRuntimePanel })));
const ComposerOverlay = lazy(() => import('./ComposerOverlay'));
const DocumentOutline = lazy(() => import('./DocumentOutline'));
const StudioFrame = lazy(() => import('./dlway/StudioFrame'));

const PanelFallback = () => null;

/** The width of an element, kept current (0 until it has been laid out). */
function useWidth(ref: React.RefObject<HTMLElement | null>): number {
    const [width, setWidth] = useState(0);
    useLayoutEffect(() => {
        const node = ref.current;
        if (!node) return;
        setWidth(node.getBoundingClientRect().width);
        if (typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
        observer.observe(node);
        return () => observer.disconnect();
    }, [ref]);
    return width;
}

const OVERLAY_SHADOW_LEFT = '12px 0 32px -12px rgb(0 0 0 / 0.6)';
const OVERLAY_SHADOW_RIGHT = '-12px 0 32px -12px rgb(0 0 0 / 0.6)';

function useChatPanelVariant(): ChatPanelVariant {
    const [variant, setVariant] = useState<ChatPanelVariant>(getChatPanelVariant);
    useEffect(() => {
        const onChange = () => setVariant(getChatPanelVariant());
        window.addEventListener(PANEL_VARIANT_EVENT, onChange);
        return () => window.removeEventListener(PANEL_VARIANT_EVENT, onChange);
    }, []);
    return variant;
}

const Workbench: React.FC = () => {
    // A dlway:// link (the Studio's "Train on GPU", or one from the web) opens the Portable Projects panel. This has to be here and not in
    // the panel's host, which is only mounted once a panel is already open.
    useOpenOnPortableLink();
    const isSidebarOpen = useStore(state => state.isSidebarOpen);
    const isBottomPanelOpen = useStore(state => state.isBottomPanelOpen);
    const isRightSidebarOpen = useStore(state => state.isRightSidebarOpen);
    const chatPanelVariant = useChatPanelVariant();
    const sidebarWidth = useStore(state => state.sidebarWidth);
    const rightSidebarWidth = useStore(state => state.rightSidebarWidth);
    const bottomPanelHeight = useStore(state => state.bottomPanelHeight);

    const setSidebarWidth = useStore(state => state.setSidebarWidth);
    const setRightSidebarWidth = useStore(state => state.setRightSidebarWidth);
    const setBottomPanelHeight = useStore(state => state.setBottomPanelHeight);

    const tabs = useStore(state => state.tabs);
    const activeTabId = useStore(state => state.activeTabId);
    // A DLWAY module shown as a page fills the editor area with no tab strip, as in the web Studio.
    const onStudioPage = activeTabId === STUDIO_PAGE_TAB_ID;
    const layoutMode = useStore(state => state.layoutMode);
    const closeTab = useStore(state => state.closeTab);
    const setActiveTab = useStore(state => state.setActiveTab);
    const isVisualLabSplitView = useStore(state => state.isVisualLabSplitView);
    const isVisualLabOpen = useStore(state => state.isVisualLabOpen);
    const isSplitEditorOpen = useStore(state => state.isSplitEditorOpen);
    const splitEditorTabId = useStore(state => state.splitEditorTabId);
    const setSplitEditorTab = useStore(state => state.setSplitEditorTab);
    const toggleSplitEditor = useStore(state => state.toggleSplitEditor);
    const removeRecentWorkspace = useStore(state => state.removeRecentWorkspace);

    const isZenMode = useStore(state => (state as any).isZenMode ?? false);
    const toggleZenMode = useStore(state => (state as any).toggleZenMode);

    // Ctrl+\ = toggle split editor (global listener, works regardless of Monaco focus)
    // Ctrl+Shift+V = toggle markdown side-by-side preview (VS Code parity)
    // Ctrl+K Z = toggle zen mode; Escape exits zen mode
    useEffect(() => {
        const openPreviewHandler = (e: Event) => {
            const path = (e as CustomEvent).detail?.path as string | undefined;
            if (!path) return;
            import('../application/editor/openFile').then(({ openFileWithMarkdownPreview }) => {
                openFileWithMarkdownPreview(path).catch(console.error);
            });
        };
        window.addEventListener('ide:open-markdown-preview', openPreviewHandler);
        return () => window.removeEventListener('ide:open-markdown-preview', openPreviewHandler);
    }, []);

    useEffect(() => {
        const handler = (e: KeyboardEvent) => {
            if (e.key === 'Escape' && isZenMode) {
                e.preventDefault();
                toggleZenMode();
                return;
            }
            if ((e.ctrlKey || e.metaKey) && e.key === '\\') {
                e.preventDefault();
                toggleSplitEditor();
            }
            if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'V' || e.key === 'v')) {
                e.preventDefault();
                const s = useStore.getState() as any;
                s.toggleMarkdownPreview?.();
            }
        };
        window.addEventListener('keydown', handler);
        return () => window.removeEventListener('keydown', handler);
    }, [toggleSplitEditor, isZenMode, toggleZenMode]);

    const resizingRef = useRef<'sidebar' | 'right-sidebar' | 'panel' | null>(null);

    const startResizing = useCallback((type: 'sidebar' | 'right-sidebar' | 'panel') => {
        resizingRef.current = type;
        document.body.style.cursor = type === 'panel' ? 'row-resize' : 'col-resize';
        document.body.classList.add('resizing');

        const onMouseMove = (e: MouseEvent) => {
            if (resizingRef.current === 'sidebar') {
                const newWidth = Math.max(160, Math.min(600, e.clientX - 48)); // 48 is activity bar width
                setSidebarWidth(newWidth);
            } else if (resizingRef.current === 'right-sidebar') {
                // setRightSidebarWidth clamps to [RIGHT_SIDEBAR_MIN_WIDTH, MAX].
                setRightSidebarWidth(window.innerWidth - e.clientX);
            } else if (resizingRef.current === 'panel') {
                const newHeight = Math.max(100, Math.min(window.innerHeight - 100, window.innerHeight - e.clientY - 22)); // 22 is status bar height
                setBottomPanelHeight(newHeight);
            }
        };

        const onMouseUp = () => {
            resizingRef.current = null;
            document.body.style.cursor = '';
            document.body.classList.remove('resizing');
            window.removeEventListener('mousemove', onMouseMove);
            window.removeEventListener('mouseup', onMouseUp);
        };

        window.addEventListener('mousemove', onMouseMove);
        window.addEventListener('mouseup', onMouseUp);
    }, [setSidebarWidth, setRightSidebarWidth, setBottomPanelHeight]);

    // ── The editor keeps its room (domain/layout/shellLayout.ts) ──
    // In a narrow window the chat narrows, then the side bar; then the side bar opens over the editor from the activity bar.
    const workbenchRef = useRef<HTMLDivElement>(null);
    const workbenchWidth = useWidth(workbenchRef);
    const shellInput = {
        sidebarOpen: !isZenMode && isSidebarOpen,
        sidebarWidth,
        chatOpen: !isZenMode && isRightSidebarOpen,
        chatWidth: Math.max(RIGHT_SIDEBAR_MIN_WIDTH, rightSidebarWidth),
        chatMinWidth: RIGHT_SIDEBAR_MIN_WIDTH,
    };
    const shell = shellLayout(workbenchWidth, shellInput);
    // Whether the side bar, were it open, would lie over the editor.
    const sidebarOver = !isZenMode && !shellLayout(workbenchWidth, { ...shellInput, sidebarOpen: true }).sidebarDocked;
    const closeSidebar = useCallback(() => useStore.setState({ isSidebarOpen: false }), []);
    // On becoming too narrow the side bar closes rather than cover the editor (the activity bar opens it over the editor), and it comes
    // back when the window widens again.
    const reopenSidebar = useRef(false);
    useEffect(() => {
        if (sidebarOver && useStore.getState().isSidebarOpen) {
            reopenSidebar.current = true;
            closeSidebar();
        } else if (!sidebarOver && reopenSidebar.current) {
            reopenSidebar.current = false;
            useStore.setState({ isSidebarOpen: true });
        }
    }, [sidebarOver, closeSidebar]);
    // Over the editor, the side bar gets out of the way of the file it opened.
    const sidebarOverRef = useRef(sidebarOver);
    sidebarOverRef.current = sidebarOver;
    useEffect(() => {
        if (sidebarOverRef.current && useStore.getState().isSidebarOpen) closeSidebar();
    }, [activeTabId, closeSidebar]);

    const hasOpenFile = activeTabId !== null && tabs.length > 0;
    const activeRoot = useStore(state => state.activeRoot);

    // Sync persisted stealth-browser visibility preference to the Rust sidecar.
    useEffect(() => {
        const hidden = useStore.getState().browserStealthHidden;
        invoke('browser_set_headless', { headless: hidden }).catch(() => { /* dev / no Tauri */ });
    }, []);

    return (
        <div id="workbench" ref={workbenchRef} style={{ display: 'flex', flex: 1, height: '100%', minHeight: 0, overflow: 'hidden', position: 'relative' }}>
            <Suspense fallback={null}><NewProjectDialog /></Suspense>
            {!isZenMode && <ActivityBar />}
            {!isZenMode && isSidebarOpen && (shell.sidebarDocked ? (
                <div style={{ width: shell.sidebarWidth, flexShrink: 0, display: 'flex' }}><Sidebar /></div>
            ) : (
                <>
                    {/* Over the editor: a click beside it, Escape or opening a file puts it away. */}
                    <div
                        className="workbench-overlay-scrim"
                        aria-hidden
                        onMouseDown={closeSidebar}
                        style={{ position: 'absolute', top: 0, bottom: 0, left: ACTIVITY_BAR_WIDTH, right: 0, zIndex: 150, background: 'color-mix(in srgb, #000 32%, transparent)' }}
                    />
                    <div
                        className="workbench-sidebar-overlay"
                        onKeyDown={(e) => {
                            const t = e.target as HTMLElement;
                            // Escape in a field (a rename, the search box) belongs to the field.
                            if (e.key === 'Escape' && !e.defaultPrevented && !(t.isContentEditable || t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) closeSidebar();
                        }}
                        style={{ position: 'absolute', top: 0, bottom: 0, left: ACTIVITY_BAR_WIDTH, width: shell.sidebarWidth, zIndex: 151, display: 'flex', boxShadow: OVERLAY_SHADOW_LEFT, background: 'var(--vscode-sideBar-background)' }}
                    >
                        <Sidebar />
                    </div>
                </>
            ))}

            {!isZenMode && isSidebarOpen && shell.sidebarDocked && (
                <div
                    className="resizer-v"
                    id="sidebar-resizer"
                    onMouseDown={() => startResizing('sidebar')}
                />
            )}

            <div className="main-content" style={{ display: 'flex', flexDirection: 'column', flex: 1, overflow: 'hidden', minWidth: 0 }}>
                {layoutMode === 'editor' ? (
                    <main className="editors-layout" id="editors-layout" style={{ display: 'flex', flex: 1, overflow: 'hidden', background: 'var(--vscode-editor-background)' }}>
                        {/* Primary Editor Group */}
                        <div className="editor-group active" id="group-1" style={{ display: 'flex', flex: 1, flexDirection: 'column', overflow: 'hidden', minWidth: 0 }}>
                            <div className="editor-main" style={{ display: 'flex', flexDirection: 'column', flex: 1, overflow: 'hidden', width: '100%', height: '100%' }}>
                                {/* Tab strip */}
                                {!onStudioPage && <TabStrip />}

                                <div className="editor-wrapper" style={{ position: 'relative', width: '100%', height: '100%', flex: 1, overflow: 'hidden' }}>
                                    {/* DLWAY Studio modules: kept mounted, shown when a Studio tab is active */}
                                    <ErrorBoundary><Suspense fallback={<PanelFallback />}><StudioFrame /></Suspense></ErrorBoundary>
                                    {(!activeRoot && tabs.length === 0) ? (
                                        <BrandedWelcomeScreen />
                                    ) : hasOpenFile ? (
                                        /* Monaco Editor or Settings Page */
                                        <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: (isVisualLabSplitView && isVisualLabOpen) ? 'row' : 'column', position: 'relative' }}>
                                            {tabs.find(t => t.id === activeTabId)?.type === 'studio' ? null : tabs.find(t => t.id === activeTabId)?.type === 'settings' ? (
                                                <Suspense fallback={<PanelFallback />}><SettingsPage /></Suspense>
                                            ) : tabs.find(t => t.id === activeTabId)?.type === 'mcp-store' ? (
                                                <Suspense fallback={<PanelFallback />}><McpStorePanel /></Suspense>
                                            ) : tabs.find(t => t.id === activeTabId)?.type === 'python' ? (
                                                <ErrorBoundary><Suspense fallback={<PanelFallback />}><PythonView /></Suspense></ErrorBoundary>
                                            ) : tabs.find(t => t.id === activeTabId)?.type === 'canvas' ? (
                                                <Suspense fallback={<PanelFallback />}><CanvasView path={tabs.find(t => t.id === activeTabId)?.path || ''} /></Suspense>
                                            ) : tabs.find(t => t.id === activeTabId)?.type === 'notebook' ? (
                                                <ErrorBoundary><Suspense fallback={<PanelFallback />}><NotebookEditor key={activeTabId} tab={tabs.find(t => t.id === activeTabId)!} /></Suspense></ErrorBoundary>
                                            ) : tabs.find(t => t.id === activeTabId)?.type === 'help' ? (
                                                <ErrorBoundary><Suspense fallback={<PanelFallback />}><HelpView tab={tabs.find(t => t.id === activeTabId)!} /></Suspense></ErrorBoundary>
                                            ) : tabs.find(t => t.id === activeTabId)?.type === 'viewer' ? (
                                                <ErrorBoundary><Suspense fallback={<PanelFallback />}><FileViewer key={activeTabId} tab={tabs.find(t => t.id === activeTabId)!} /></Suspense></ErrorBoundary>
                                            ) : (
                                                <div style={{ display: 'flex', flex: 1, width: '100%', height: '100%', minWidth: 0 }}>
                                                    {/* Primary editor */}
                                                    <div style={{
                                                        flex: (isVisualLabSplitView && isVisualLabOpen) ? '0 0 50%' : (isSplitEditorOpen ? '0 0 50%' : 1),
                                                        borderRight: (isVisualLabSplitView && isVisualLabOpen) || isSplitEditorOpen ? '1px solid var(--vscode-panel-border)' : 'none',
                                                        height: '100%',
                                                        minWidth: 0,
                                                        display: 'flex',
                                                        flexDirection: 'column'
                                                    }}>
                                                        <Suspense fallback={<PanelFallback />}><Editor /></Suspense>
                                                    </div>
                                                    {/* Visual Lab split */}
                                                    {(isVisualLabSplitView && isVisualLabOpen) && (
                                                        <div style={{ flex: '0 0 50%', height: '100%', minWidth: 0, background: '#090909' }}>
                                                            <Suspense fallback={<PanelFallback />}><VisualLab isInline={true} /></Suspense>
                                                        </div>
                                                    )}
                                                    {/* Split editor pane (Ctrl+\) */}
                                                    {isSplitEditorOpen && !(isVisualLabSplitView && isVisualLabOpen) && (
                                                        <div style={{ flex: '0 0 50%', height: '100%', minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                                                            {/* Split pane tab strip */}
                                                            <div className="tabs-row" style={{ flexShrink: 0 }}>
                                                                {tabs.filter(tab => tab.id !== STUDIO_PAGE_TAB_ID).map(tab => (
                                                                    <div
                                                                        key={tab.id}
                                                                        className={`tab${splitEditorTabId === tab.id ? ' active' : ''}`}
                                                                        onClick={() => setSplitEditorTab(tab.id)}
                                                                        title={tab.path}
                                                                        style={{ maxWidth: '150px' }}
                                                                    >
                                                                        <span className="tab-label">{tab.filename}</span>
                                                                    </div>
                                                                ))}
                                                                <div
                                                                    title="Close split"
                                                                    onClick={() => setSplitEditorTab(null)}
                                                                    style={{ marginLeft: 'auto', padding: '0 8px', cursor: 'pointer', display: 'flex', alignItems: 'center', opacity: 0.5, fontSize: '12px', flexShrink: 0 }}
                                                                >
                                                                    <i className="codicon codicon-close" style={{ fontFamily: 'codicon', fontStyle: 'normal' }} />
                                                                </div>
                                                            </div>
                                                            <div style={{ flex: 1, overflow: 'hidden' }}>
                                                                {splitEditorTabId && <Suspense fallback={<PanelFallback />}><Editor tabId={splitEditorTabId} /></Suspense>}
                                                            </div>
                                                        </div>
                                                    )}
                                                </div>
                                            )}
                                            {!isVisualLabSplitView && isVisualLabOpen && (
                                                <Suspense fallback={<PanelFallback />}><VisualLab editorOverlay /></Suspense>
                                            )}
                                        </div>
                                    ) : (
                                        /* Folder open, no file — compact branded empty state */
                                        <BrandedWelcomeScreen compact />
                                    )}
                                </div>
                            </div>
                        </div>
                    </main>
                ) : (
                    <Suspense fallback={<PanelFallback />}><BrowserPreviewWorkbench /></Suspense>
                )}
                {!isZenMode && isBottomPanelOpen && (
                    <div
                        className="resizer-h"
                        id="panel-resizer"
                        onMouseDown={() => startResizing('panel')}
                    />
                )}
                {!isZenMode && (
                    <div style={{ height: isBottomPanelOpen ? bottomPanelHeight : 0, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
                        {isBottomPanelOpen && (
                            <Suspense fallback={null}>
                                <BottomPanel />
                            </Suspense>
                        )}
                    </div>
                )}
            </div>

            {/* Right Sidebar */}
            <div
                className="right-sidebar-container"
                style={{
                    display: 'flex',
                    width: !isZenMode && isRightSidebarOpen ? `${shell.chatWidth}px` : '0px',
                    transition: 'width 0.2s cubic-bezier(0.4, 0, 0.2, 1)',
                    // Over the editor only in a window narrower than the desktop app allows (a browser).
                    ...(shell.chatDocked ? { position: 'relative' as const } : { position: 'absolute' as const, top: 0, bottom: 0, right: 0, zIndex: 140, boxShadow: OVERLAY_SHADOW_RIGHT }),
                    flexShrink: 0,
                    overflow: 'visible'
                }}
            >
                {isRightSidebarOpen && (
                    <div
                        className="resizer-v"
                        id="right-sidebar-resizer"
                        onMouseDown={() => startResizing('right-sidebar')}
                        style={{ position: 'absolute', left: 0, height: '100%' }}
                    />
                )}
                {/* Content fills the container exactly. A fixed minWidth here
                    (was 350px inside a 300px default container) pushed the
                    chat past the window edge, where #workbench clipped it. */}
                <div style={{
                    flex: 1,
                    minWidth: 0,
                    overflow: 'hidden',
                    height: '100%',
                    display: 'flex',
                    flexDirection: 'column'
                }}>
                    {/* Panel content */}
                    <div style={{
                        flex: 1,
                        overflow: 'hidden',
                        display: 'flex',
                        flexDirection: 'column'
                    }}>
                        <Suspense fallback={<PanelFallback />}>
                            {chatPanelVariant === 'classic' ? <ClassicChatPanel /> : <CopilotPanel />}
                        </Suspense>
                    </div>
                </div>
            </div>

            <Suspense fallback={<PanelFallback />}><DocumentOutline /></Suspense>
            <Suspense fallback={<PanelFallback />}><SpecsToCodeWizard /></Suspense>
            {useStore(state => state.activeModulePanel) != null && (
                <Suspense fallback={<PanelFallback />}><ActiveModulePanelHost /></Suspense>
            )}
            {useStore(state => state.pendingChanges).length > 0 && (
                <Suspense fallback={<PanelFallback />}><DiffViewer /></Suspense>
            )}
            {useStore(state => {
                const s = state.taskPlannerState?.state;
                return s === 'Planning' || s === 'Running' || s === 'Reviewing';
            }) && (
                    <div style={{
                        position: 'absolute',
                        top: '48px',
                        right: '16px',
                        bottom: '96px',
                        width: '320px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '16px',
                        pointerEvents: 'none',
                        zIndex: 50,
                        overflow: 'hidden',
                    }}>
                        <div style={{ flex: 1, pointerEvents: 'auto', boxShadow: '0 25px 50px rgba(0,0,0,0.5)', borderRadius: '16px', overflow: 'hidden' }}>
                            <Suspense fallback={<PanelFallback />}><PlanningPanel /></Suspense>
                        </div>
                        <div style={{ height: '256px', pointerEvents: 'auto', boxShadow: '0 25px 50px rgba(0,0,0,0.5)', borderRadius: '16px', overflow: 'hidden' }}>
                            <Suspense fallback={<PanelFallback />}><GhostRuntimePanel /></Suspense>
                        </div>
                    </div>
                )}

            {/* Ollama Progress Bar */}
            <OllamaProgressBar />
            <Suspense fallback={<PanelFallback />}><ComposerOverlay /></Suspense>
            <ToastManager />
        </div >
    );
};

export default Workbench;
