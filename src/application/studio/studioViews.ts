// The DLWAY Studio modules as the IDE lists them (activity bar, editor tabs and command palette).
// The icons are the ones the website uses for the same modules.
import { BookOpen, Boxes, BrainCircuit, ChartColumn, Database, FlaskConical, Plug, Rocket, Waypoints, Workflow, type LucideIcon } from 'lucide-react';
import { STUDIO_VIEW_TITLES, type StudioViewName } from '../../studio/desktop/bridge';
import { useStore } from '../../store';
import { STUDIO_PAGE_TAB_ID } from '../../store/editorSlice';

export interface StudioModule {
    view: StudioViewName;
    title: string;
    icon: LucideIcon;
    description: string;
}

const MODULES: Array<Omit<StudioModule, 'title'>> = [
    { view: 'data', icon: Database, description: 'Import, preview and profile datasets' },
    { view: 'connections', icon: Plug, description: 'PostgreSQL, MySQL and SQLite databases' },
    { view: 'prepflow', icon: Workflow, description: 'Clean and prepare data visually' },
    { view: 'model', icon: Boxes, description: 'Design and train models' },
    { view: 'experiments', icon: FlaskConical, description: 'Compare runs' },
    { view: 'pipelines', icon: Waypoints, description: 'Repeatable, scheduled jobs' },
    { view: 'dashboard', icon: ChartColumn, description: 'Charts and dashboards' },
    { view: 'deploy', icon: Rocket, description: 'Turn a model into an app' },
    { view: 'finetune', icon: BrainCircuit, description: 'Fine-tune a model' },
    { view: 'research', icon: BookOpen, description: 'From a paper to a run' },
];

export const STUDIO_MODULES: StudioModule[] = MODULES.map((m) => ({ ...m, title: STUDIO_VIEW_TITLES[m.view] }));

export function studioModule(view: StudioViewName): StudioModule | undefined {
    return STUDIO_MODULES.find((m) => m.view === view);
}

export function openStudioModule(view: StudioViewName): void {
    const store = useStore.getState();
    if (store.layoutMode !== 'editor') store.setLayoutMode('editor');
    store.openStudio(view, STUDIO_VIEW_TITLES[view]);
}

/** A module's activity bar button. Shown as a page, a second click goes back to what was open before it. */
export function toggleStudioModule(view: StudioViewName): void {
    const store = useStore.getState();
    const page = store.layoutMode === 'editor' && store.activeTabId === STUDIO_PAGE_TAB_ID ? store.tabs.find((t) => t.id === STUDIO_PAGE_TAB_ID) : undefined;
    if (page?.studioView === view) store.closeStudioPage();
    else openStudioModule(view);
}
