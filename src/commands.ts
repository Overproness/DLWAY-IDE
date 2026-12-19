import { useStore } from './store';
import { invoke } from './tauri_bridge';
import { MODULE_PANELS } from './components/modules/modulePanels';
import { showToast } from './components/ToastManager';
import { installKeybindingDispatcher } from './application/keybindings/keybindingService';
import { STUDIO_MODULES, openStudioModule } from './application/studio/studioViews';
import { openPythonView, runActivePythonFile } from './application/python/runFile';
import { usePythonStore } from './application/python/pythonStore';
import { promptDialog } from './application/ui/appDialogs';

export type Command = {
    id: string;
    label: string;
    run: () => void;
};

let coreCommands: Command[] = [];
let moduleCommands: Command[] = [];
let commands: Command[] = [];
let paletteInitialized = false;

function getStore(): any {
    return (useStore as any).getState();
}

/** The code editor on screen, if any (an editor behind another tab does not count). */
function visibleEditor(): any | null {
    const editor = (window as any).activeEditor;
    const node = editor?.getDomNode?.() as HTMLElement | null | undefined;
    return node && node.isConnected && node.offsetParent !== null ? editor : null;
}

/** VS Code's panel toggles (Problems, Output, Debug Console): open on that tab, or close if it is showing. */
function togglePanelTab(tab: string) {
    const s = getStore();
    if (s.isBottomPanelOpen && s.activePanelTab === tab) s.toggleBottomPanel();
    else s.setActivePanelTab(tab); // also opens the panel
}

/** Step through the open editor tabs (Ctrl+Tab / Ctrl+PageDown). */
function cycleEditor(step: number) {
    const s = getStore();
    const tabs = s.tabs || [];
    if (tabs.length < 2) return;
    const i = tabs.findIndex((t: any) => t.id === s.activeTabId);
    s.setActiveTab(tabs[(i + step + tabs.length) % tabs.length].id);
}

/** Workspace symbol search: the command palette in "#" mode. */
function showAllSymbols() {
    const s = getStore();
    s.setCommandPaletteQuery('#');
    s.setCommandPaletteOpen(true);
}

/** Every registered command (core + modules); the Keyboard Shortcuts editor lists them. */
export function getCommands(): readonly Command[] {
    return commands;
}

function rebuildCommands() {
    commands = [...coreCommands, ...moduleCommands];
    (window as any).commandRegistry = commands;
}

/** Command palette entries for every installed+enabled module with a registered panel. */
function buildModuleCommands(): Command[] {
    const catalog = getStore().moduleCatalog;
    if (!catalog) return [];
    const next: Command[] = [];
    for (const m of catalog.modules) {
        if (!m.installed || !m.enabled) continue;
        const meta = MODULE_PANELS[m.id];
        if (!meta) continue;
        next.push({
            id: `modules.open.${m.id}`,
            label: `Modules: Open ${meta.title}`,
            run: () => {
                import('./application/modules/moduleLauncher').then(({ launchInstalledModule }) =>
                    launchInstalledModule(m.id).catch((e) => showToast(String(e), 'error')),
                );
            },
        });
    }
    return next;
}

export function refreshModuleCommands() {
    moduleCommands = buildModuleCommands();
    rebuildCommands();
}

function registerCoreCommands() {
    const store = getStore();

    coreCommands = [
        ...STUDIO_MODULES.map((m) => ({
            id: `dlway.open.${m.view}`,
            label: `DLWAY: Open ${m.title}`,
            run: () => openStudioModule(m.view),
        })),
        { id: 'dlway.modules.openAsPages', label: 'DLWAY: Open Modules as Pages (like the Web Studio)', run: () => getStore().setStudioOpenMode('page') },
        { id: 'dlway.modules.openAsTabs', label: 'DLWAY: Open Modules as Editor Tabs', run: () => getStore().setStudioOpenMode('tabs') },
        { id: 'dlway.python.manage', label: 'DLWAY: Manage Python', run: () => openPythonView() },
        { id: 'dlway.python.setup', label: 'DLWAY: Set up Python for this project', run: () => { usePythonStore.getState().requestPython(); openPythonView(); } },
        { id: 'dlway.python.runFile', label: 'Python: Run Python File', run: () => void runActivePythonFile() },
        // VS Code's Python and Jupyter command names, so the palette finds what people type (C-12).
        { id: 'python.setInterpreter', label: 'Python: Select Interpreter', run: () => openPythonView() },
        { id: 'python.createEnvironment', label: 'Python: Create Environment...', run: () => { usePythonStore.getState().requestPython(); openPythonView(); } },
        { id: 'python.debugInTerminal', label: 'Python: Debug Python File', run: () => (window as any).executeCommand?.('workbench.action.debug.start') },
        {
            id: 'python.restartLanguageServer',
            label: 'Python: Restart Language Server',
            run: () => void import('./application/python/lspFollowsEnvironment').then((m) => m.restartPythonLanguageServer()).then((ok) => { if (!ok) showToast('Open a Python file to start its language server.', 'info'); }),
        },
        {
            id: 'jupyter.createnewnotebook',
            label: 'Create: New Jupyter Notebook',
            run: () => void import('./application/notebook/notebookCommands').then((m) => m.newNotebook()).then((path) => { if (!path) showToast('Open a folder first: the notebook is made in it.', 'info'); }),
        },
        ...([
            ['notebook.execute', 'Notebook: Run All', 'runAll'],
            ['jupyter.interruptkernel', 'Notebook: Interrupt Kernel', 'interrupt'],
            ['jupyter.restartkernel', 'Notebook: Restart Kernel', 'restart'],
            ['notebook.clearAllCellsOutputs', 'Notebook: Clear All Outputs', 'clearOutputs'],
        ] as const).map(([id, label, action]) => ({
            id,
            label,
            run: () => void import('./application/notebook/notebookCommands').then((m) => { if (!m.notebookCommand(action)) showToast('Open a notebook first.', 'info'); }),
        })),
        {
            id: 'dlway.help.tour',
            label: 'Help: Take the Tour',
            run: () => void import('./application/onboarding/tour').then((m) => m.openTour()),
        },
        {
            id: 'dlway.help.gettingStarted',
            label: 'Help: Getting Started',
            run: () => void import('./application/onboarding/tour').then((m) => m.openGuide()),
        },
        {
            id: 'dlway.help.checkForUpdates',
            label: 'Help: Check for Updates...',
            run: () => void import('./application/updater/checkForUpdates').then((m) => m.checkForUpdates()),
        },
        {
            id: 'dlway.project.new',
            label: 'File: New Project…',
            run: () => void import('./application/workspace/newProject').then((m) => m.openNewProjectDialog()),
        },
        {
            id: 'dlway.help.open',
            label: 'Help: DLWAY Help (Documentation and Tutorials)',
            run: () => void import('./application/help/openHelp').then((m) => m.openHelp()),
        },
        {
            id: 'dlway.studio.importData',
            label: 'DLWAY: Import Data into the Data Hub...',
            run: () => void import('./application/studio/importData').then((m) => m.importDataWithDialog()).catch((e) => showToast(String(e), 'error')),
        },
        {
            id: 'dlway.model.serve',
            label: 'DLWAY: Serve an ONNX Model on This Computer...',
            run: () => void import('./application/studio/serveModel').then((m) => m.serveOnThisComputer()).catch((e) => showToast(String(e), 'error')),
        },
        {
            id: 'dlway.model.stopServing',
            label: 'DLWAY: Stop Serving Models',
            run: () => void import('./application/studio/serveModel').then((m) => m.stopServing()).then((n) => showToast(n ? `Stopped ${n} served model${n === 1 ? '' : 's'}.` : 'No model is being served.', 'info')),
        },
        {
            id: 'dlway.studio.trainOnGpu',
            label: 'DLWAY: Train on GPU (Model Builder)',
            run: () => openStudioModule('model'),
        },
        {
            id: 'dlway.setup.firstRun',
            label: 'DLWAY: Run First-Time Setup',
            run: () => void import('./application/onboarding/firstRun').then((m) => m.openFirstRun()),
        },
        {
            id: 'dlway.help.openLogs',
            label: 'Help: Open Logs Folder',
            run: () => void import('./infrastructure/editor/diagnosticsRepository').then((m) => m.logsOpen()).catch((e) => showToast(String(e), 'error')),
        },
        {
            id: 'dlway.help.reportIssue',
            label: 'Help: Report Issue',
            run: () => void import('./application/editor/reportIssue').then((m) => m.reportIssue()),
        },
        {
            id: 'dlway.python.runSelection',
            label: 'Python: Run Selection/Line in Python Terminal',
            run: () => {
                const editor = (window as any).activeEditor;
                const model = editor?.getModel?.();
                const selection = editor?.getSelection?.();
                if (!model || !selection) return;
                const text = selection.isEmpty() ? model.getLineContent(selection.startLineNumber) : model.getValueInRange(selection);
                void import('./application/python/runSelection').then((m) => m.runPythonSelection(text));
            },
        },
        {
            id: 'workbench.action.debug.start',
            label: 'Run: Start Debugging',
            run: () => {
                const now = useStore.getState();
                const tab = now.tabs.find((t) => t.id === now.activeTabId);
                if (tab && /\.py$/i.test(tab.path)) void import('./application/debug/debugPython').then((m) => m.debugActivePythonFile());
                else store.setActiveSidebarView('run-view');
            },
        },
        {
            id: 'workbench.action.debug.run',
            label: 'Run: Run Without Debugging',
            run: () => {
                const now = useStore.getState();
                const tab = now.tabs.find((t) => t.id === now.activeTabId);
                if (tab && /\.py$/i.test(tab.path)) void runActivePythonFile();
                else store.setActiveSidebarView('run-view');
            },
        },
        {
            id: 'workbench.action.toggleSidebarVisibility',
            label: 'View: Toggle Side Bar Visibility',
            run: () => store.toggleSidebar(),
        },
        {
            id: 'workbench.action.togglePanel',
            label: 'View: Toggle Panel',
            run: () => store.toggleBottomPanel(),
        },
        {
            id: 'workbench.action.toggleAuxiliaryBar',
            label: 'View: Toggle Auxiliary Bar',
            run: () => store.toggleRightSidebar(),
        },
        {
            id: 'agent.action.stop',
            label: 'Agent: Stop',
            run: () => { import('./application/agent/stopAgent').then(m => m.stopAgent()).catch(console.error); },
        },
        {
            id: 'agent.action.newChat',
            label: 'Agent: New Chat',
            run: () => {
                store.clearAgentMessages?.();
                import('./tauri_bridge').then(({ invoke }) => invoke('clear_ai_memory').catch(() => {}));
            },
        },
        {
            id: 'agent.action.useClassicChat',
            label: 'Agent: Use Classic Chat Panel',
            run: () => { import('./application/chat/chatNavigation').then(m => m.setChatPanelVariant('classic')); },
        },
        {
            id: 'agent.action.useNewChat',
            label: 'Agent: Use New Chat Panel',
            run: () => { import('./application/chat/chatNavigation').then(m => m.setChatPanelVariant('new')); },
        },
        {
            id: 'agent.action.openComposer',
            label: 'Agent: Open Composer',
            run: () => store.toggleComposer?.(true),
        },
        {
            id: 'agent.action.togglePlanMode',
            label: 'Agent: Toggle Plan Mode',
            run: () => store.togglePlanMode?.(),
        },
        {
            id: 'agent.action.toggleLiveEdits',
            label: 'Agent: Toggle Live Edits',
            run: () => store.toggleCascadeWriteMode?.(),
        },
        {
            id: 'agent.action.addSelectionToChat',
            label: 'Agent: Add Selection to Chat',
            run: () => {
                const ed = (window as any).activeEditor;
                const sel = ed?.getSelection?.();
                const model = ed?.getModel?.();
                if (!sel || !model || sel.isEmpty?.()) return;
                const text = model.getValueInRange(sel);
                const path = store.activeEditorPath || 'selection';
                store.attachFile?.({ id: `sel-${Date.now()}`, path, name: path.split(/[\\/]/).pop() || 'selection', type: 'file', gist: text });
                store.openChatPanel?.();
            },
        },
        {
            id: 'workbench.action.openChat',
            label: 'View: Open Chat',
            run: () => store.openChatPanel?.(),
        },
        {
            id: 'workbench.action.openMcpStore',
            label: 'View: Open MCP Store',
            run: () => store.openMcpStore?.('store'),
        },
        {
            id: 'workbench.action.manageMcpServers',
            label: 'MCP: Manage Servers',
            run: () => store.openMcpStore?.('manage'),
        },
        // External browser hidden:
        // {
        //     id: 'workbench.action.openBrowser',
        //     label: 'View: Launch External Browser',
        //     run: () => {
        //         import('./application/browser/openBrowserPanel').then(m => m.launchExternalBrowser());
        //     },
        // },
        // {
        //     id: 'workbench.action.toggleBrowser',
        //     label: 'View: Toggle External Browser',
        //     run: () => {
        //         import('./application/browser/openBrowserPanel').then(m => m.toggleExternalBrowser());
        //     },
        // },
        {
            id: 'workbench.action.toggleChat',
            label: 'View: Toggle Chat Panel',
            run: () => {
                const s = getStore();
                if (s.isChatPanelOpen && s.isRightSidebarOpen) s.closeChatPanel?.();
                else s.openChatPanel?.();
            },
        },
        {
            id: 'workbench.view.explorer',
            label: 'View: Show Explorer',
            run: () => store.setActiveSidebarView('explorer-view'),
        },
        {
            id: 'workbench.view.search',
            label: 'View: Show Search',
            run: () => store.setActiveSidebarView('search-view'),
        },
        {
            id: 'workbench.action.restartLanguageServer',
            label: 'Developer: Restart Language Server',
            run: () => {
                const root = getStore().activeRoot;
                import('./application/lsp/bootstrapLanguageServer').then(async m => {
                    await m.stopLanguageServer();
                    if (root) await m.bootstrapLanguageServer(root);
                });
            },
        },
        {
            id: 'workbench.view.ports',
            label: 'View: Show Ports',
            run: () => {
                getStore().setActivePanelTab('PORTS');
                getStore().toggleBottomPanel();
                if (!getStore().isBottomPanelOpen) getStore().toggleBottomPanel();
            },
        },
        {
            id: 'workbench.view.scm',
            label: 'View: Show Source Control',
            run: () => store.setActiveSidebarView('scm-view'),
        },
        {
            id: 'workbench.view.extensions',
            label: 'View: Show Extensions',
            run: () => store.setActiveSidebarView('extensions-view'),
        },
        {
            id: 'workbench.view.vectorSearch',
            label: 'View: Codebase Search',
            run: () => store.setActiveSidebarView('vector-search-view'),
        },
        {
            id: 'workbench.view.tasks',
            label: 'View: Tasks & Specs',
            run: () => store.setActiveSidebarView('tasks-view'),
        },
        {
            id: 'workbench.view.steering',
            label: 'View: Steering & Hooks',
            run: () => store.setActiveSidebarView('steering-view'),
        },
        {
            id: 'workbench.view.jsonVisualizer',
            label: 'View: JSON Visualizer',
            run: () => {
                const s = getStore();
                const activeTab = s.tabs?.find((t: any) => t.id === s.activeTabId);
                if (activeTab && (activeTab.path?.endsWith('.json') || activeTab.language === 'json')) {
                    s.setVisualLabData?.(activeTab.content);
                    s.setVisualLabMode?.('json');
                }
                s.toggleVisualLab?.(true);
            },
        },
        {
            id: 'workbench.action.openVisualLab',
            label: 'View: Open Visual Lab',
            run: () => {
                const s = getStore();
                const activeTab = s.tabs?.find((t: any) => t.id === s.activeTabId);
                if (activeTab?.content) s.setVisualLabData?.(activeTab.content);
                if (activeTab?.path?.endsWith('.sql')) {
                    s.setVisualLabMode?.('erd');
                } else if (activeTab?.path?.endsWith('.json') || activeTab?.language === 'json') {
                    s.setVisualLabMode?.('json');
                }
                s.toggleVisualLab?.(true);
            },
        },
        {
            id: 'workbench.action.closeActiveEditor',
            label: 'File: Close Editor',
            run: () => {
                const { activeTabId, closeTab } = getStore();
                if (activeTabId) closeTab(activeTabId);
            },
        },
        {
            id: 'workbench.action.files.save',
            label: 'File: Save',
            run: () => {
                getStore().saveActiveFile();
            },
        },
        {
            id: 'workbench.action.files.saveAs',
            label: 'File: Save As...',
            run: () => {
                getStore().saveActiveFile();
            },
        },
        {
            id: 'workbench.action.files.saveAll',
            label: 'File: Save All',
            run: () => {
                getStore().saveActiveFile();
            },
        },
        {
            id: 'workbench.action.showCommands',
            label: 'View: Show Command Palette',
            run: () => openCommandPalette(),
        },
        {
            id: 'explorer.openFolder',
            label: 'File: Open Folder...',
            run: async () => {
                const result = await invoke<string | null>('open_folder');
                if (result) {
                    store.setActiveRoot(result);
                    await store.addWorkspaceFolder(result);
                }
            },
        },
        {
            id: 'explorer.addFolderToWorkspace',
            label: 'File: Add Folder to Workspace...',
            run: async () => {
                const result = await invoke<string | null>('open_folder');
                if (!result) return;
                await store.addWorkspaceFolder(result);
                if (!store.activeRoot) {
                    store.setActiveRoot(result);
                } else {
                    await store.refreshFileTree();
                }
            },
        },
        {
            id: 'workbench.action.showWelcome',
            label: 'Help: Welcome',
            run: () => store.showWelcomeTab(),
        },
        {
            id: 'explorer.newFile',
            label: 'File: New File...',
            run: async () => {
                const path = getStore().activeRoot;
                if (!path) return;
                const name = (await promptDialog('Enter file name', 'untitled.txt'));
                if (!name) return;
                await invoke('create_file', { path: `${path}/${name}` });
                await store.refreshFileTree();
            },
        },
        {
            id: 'explorer.newFolder',
            label: 'File: New Folder...',
            run: async () => {
                const path = getStore().activeRoot;
                if (!path) return;
                const name = (await promptDialog('Enter folder name', 'new_folder'));
                if (!name) return;
                await invoke('create_directory', { path: `${path}/${name}` });
                await store.refreshFileTree();
            },
        },
        {
            id: 'workbench.action.closeFolder',
            label: 'File: Close Project',
            run: () => void import('./application/workspace/projects').then((m) => m.closeProject()),
        },
        {
            id: 'dlway.project.reveal',
            label: 'Project: Show in File Manager',
            run: () => {
                const root = useStore.getState().activeRoot;
                if (root) void import('./application/workspace/projects').then((m) => m.revealProject(root));
            },
        },
        {
            id: 'dlway.project.delete',
            label: 'Project: Move to Trash...',
            run: () => {
                const root = useStore.getState().activeRoot;
                if (root) void import('./application/workspace/projects').then((m) => m.deleteProject(root));
            },
        },
        {
            id: 'workbench.action.saveWorkspaceAs',
            label: 'File: Save Workspace As...',
            run: async () => {
                const { getWorkspaceFolders } = await import('./application/workspace/multiRootWorkspace');
                const folders = getWorkspaceFolders();
                if (folders.length === 0) {
                    alert('Open a folder before saving a workspace.');
                    return;
                }
                const defaultName = `${folders[0]?.name || 'workspace'}.code-workspace`;
                const target = (await promptDialog('Save workspace as (full path):', defaultName));
                if (!target) return;
                const payload = {
                    folders: folders.map((f) => ({ path: f.path, name: f.name })),
                };
                await invoke('write_file_content', {
                    path: target,
                    content: JSON.stringify(payload, null, 2),
                });
            },
        },
        {
            id: 'git.clone',
            label: 'Git: Clone Repository...',
            run: async () => {
                const url = (await promptDialog('Enter Repository URL'));
                if (!url) return;

                const result = await invoke<string | null>('open_folder');
                if (!result) return;

                try {
                    await invoke('git_clone', { url, path: result });
                    store.setActiveRoot(result);
                } catch (e) {
                    alert(`Clone failed: ${e}`);
                }
            },
        },
        {
            id: 'terminal.new',
            label: 'Terminal: New Terminal',
            run: () => {
                getStore().addTerminalGroup();
            },
        },
        {
            id: 'workbench.action.tasks.build',
            label: 'Terminal: Run Build Task',
            run: () => {
                const runInTerminal = (window as any).runInTerminal;
                if (!runInTerminal) {
                    alert('No active terminal to run build task.');
                    return;
                }
                const isRust = getStore().activeRoot && getStore().activeRoot.includes('rust');
                const cmd = isRust ? 'cargo build' : 'npm run build';
                runInTerminal(cmd);
            },
        },
        {
            id: 'editor.action.wordWrap',
            label: 'View: Toggle Word Wrap',
            run: () => {
                getStore().toggleEditorWordWrap?.();
            },
        },
        {
            id: 'workbench.action.zoomIn',
            label: 'View: Zoom In',
            // The whole window, as Settings → Appearance → Interface size (application/layout/uiScale.ts).
            run: () => { void import('./application/layout/uiScale').then(m => m.zoomUi(1)); },
        },
        {
            id: 'workbench.action.zoomOut',
            label: 'View: Zoom Out',
            run: () => { void import('./application/layout/uiScale').then(m => m.zoomUi(-1)); },
        },
        {
            id: 'editor.action.gotoLine',
            label: 'Go: Go to Line...',
            run: () => {
                const editor = (window as any).activeEditor;
                if (editor) {
                    editor.focus();
                    editor.trigger('menu', 'editor.action.gotoLine', null);
                }
            },
        },
        {
            id: 'workbench.action.gotoSymbol',
            label: 'Go: Go to Symbol in Editor...',
            run: () => {
                const editor = visibleEditor();
                if (!editor) return showAllSymbols();
                editor.focus();
                editor.trigger('keyboard', 'editor.action.quickOutline', null);
            },
        },
        {
            id: 'workbench.action.showAllSymbols',
            label: 'Go: Go to Symbol in Workspace...',
            run: () => showAllSymbols(),
        },
        {
            id: 'workbench.actions.view.problems',
            label: 'View: Toggle Problems',
            run: () => togglePanelTab('PROBLEMS'),
        },
        {
            id: 'workbench.action.output.toggleOutput',
            label: 'View: Toggle Output',
            run: () => togglePanelTab('OUTPUT'),
        },
        {
            id: 'workbench.debug.action.toggleRepl',
            label: 'View: Toggle Debug Console',
            run: () => togglePanelTab('DEBUG CONSOLE'),
        },
        {
            id: 'workbench.action.closeAllEditors',
            label: 'View: Close All Editors',
            run: () => {
                const s = getStore();
                for (const tab of [...(s.tabs || [])]) s.closeTab(tab.id);
            },
        },
        {
            id: 'workbench.action.nextEditor',
            label: 'View: Open Next Editor',
            run: () => cycleEditor(1),
        },
        {
            id: 'workbench.action.previousEditor',
            label: 'View: Open Previous Editor',
            run: () => cycleEditor(-1),
        },
        {
            id: 'git.blame.toggleEditorDecoration',
            label: 'Git: Toggle Blame',
            run: () => getStore().toggleGitBlame?.(),
        },
        {
            id: 'workbench.action.selectKeymap',
            label: 'Preferences: Keymap (VS Code / Cursor)...',
            run: () => (window as any).executeCommand?.('workbench.action.openGlobalKeybindings'),
        },
        {
            id: 'workbench.action.quickOpen',
            label: 'Go: Go to File...',
            run: () => window.dispatchEvent(new CustomEvent('ide:quick-open')),
        },
        {
            id: 'workbench.action.findInFiles',
            label: 'Search: Find in Files',
            run: () => { import('./application/search/focusSearch').then(m => m.focusSearchView({ replace: false })); },
        },
        {
            id: 'workbench.action.replaceInFiles',
            label: 'Search: Replace in Files',
            run: () => { import('./application/search/focusSearch').then(m => m.focusSearchView({ replace: true })); },
        },
        {
            id: 'actions.find',
            label: 'Edit: Find',
            run: () => {
                const editor = visibleEditor();
                if (!editor) return (window as any).executeCommand?.('workbench.action.findInFiles');
                editor.focus();
                editor.trigger('keyboard', 'actions.find', null);
            },
        },
        {
            id: 'editor.action.startFindReplaceAction',
            label: 'Edit: Replace',
            run: () => {
                const editor = visibleEditor();
                if (!editor) return (window as any).executeCommand?.('workbench.action.replaceInFiles');
                editor.focus();
                editor.trigger('keyboard', 'editor.action.startFindReplaceAction', null);
            },
        },
        {
            id: 'workbench.action.terminal.toggleTerminal',
            label: 'View: Toggle Terminal',
            run: () => {
                const s = getStore();
                if (s.isBottomPanelOpen && s.activePanelTab === 'TERMINAL') {
                    s.toggleBottomPanel();
                    return;
                }
                s.setActivePanelTab('TERMINAL'); // also opens the panel
                if (!s.terminalGroups?.length) void s.addTerminalGroup();
            },
        },
        {
            id: 'workbench.view.debug',
            label: 'View: Show Run and Debug',
            run: () => store.setActiveSidebarView('run-view'),
        },
        {
            id: 'workbench.action.openSettings',
            label: 'Preferences: Open Settings',
            run: () => getStore().openSettings?.('user'),
        },
        {
            id: 'workbench.action.openGlobalKeybindings',
            label: 'Preferences: Open Keyboard Shortcuts',
            run: () => {
                // A closed Settings page opens on the last item it showed; an open one listens for the event.
                try { localStorage.setItem('settings.item', 'keybindings'); } catch { /* storage unavailable */ }
                getStore().openSettings?.('user');
                window.dispatchEvent(new CustomEvent('settings:open-item', { detail: { item: 'keybindings' } }));
            },
        },
        {
            id: 'workbench.action.selectTheme',
            label: 'Preferences: Color Theme',
            run: () => window.dispatchEvent(new CustomEvent('ide:select-color-theme')),
        },
        {
            id: 'workbench.action.toggleZenMode',
            label: 'View: Toggle Zen Mode',
            run: () => getStore().toggleZenMode?.(),
        },
        {
            id: 'workbench.action.zoomReset',
            label: 'View: Reset Zoom',
            run: () => { void import('./application/layout/uiScale').then(m => m.zoomUi(0)); },
        },
        {
            id: 'agent.action.focusChat',
            label: 'Agent: Focus Chat',
            run: () => {
                getStore().openChatPanel?.();
                import('./application/chat/chatNavigation').then(m => m.focusChatComposer());
            },
        },
        {
            id: 'agent.action.newSession',
            label: 'Agent: New Session',
            run: () => {
                const s = getStore();
                s.createNewSession?.();
                s.openChatPanel?.();
            },
        },
        {
            id: 'agent.action.toggleComposer',
            label: 'Agent: Toggle Composer',
            run: () => getStore().toggleComposer?.(),
        },
    ];

    // Expose the command registry so the React CommandPalette component can access it
    rebuildCommands();
}

export function openCommandPalette() {
    const store = getStore();
    store.setCommandPaletteOpen(true);
    store.setCommandPaletteQuery('');
}

export function initCommands() {
    if (paletteInitialized) return;
    registerCoreCommands();
    refreshModuleCommands();
    useStore.subscribe((state: any, prev: any) => {
        if (state.moduleCatalog !== prev.moduleCatalog) refreshModuleCommands();
    });

    (window as any).showCommandPalette = () => openCommandPalette();
    (window as any).executeCommand = (id: string, ...args: unknown[]) => {
        const cmd = commands.find(c => c.id === id);
        if (cmd) {
            cmd.run();
            return;
        }
        const extCommands: Map<string, string> | undefined = (window as any).__extensionCommands;
        if (extCommands?.has(id)) {
            void import('./application/extensions/ExtHostBridge').then(({ executeExtensionCommand }) =>
                executeExtensionCommand(id, args),
            );
        }
    };

    // Keyboard shortcuts: see application/keybindings/keybindingService.ts for the table.
    installKeybindingDispatcher({
        run: (id) => (window as any).executeCommand(id),
        has: (id) => commands.some(c => c.id === id) || Boolean((window as any).__extensionCommands?.has(id)),
    });
    paletteInitialized = true;
}
