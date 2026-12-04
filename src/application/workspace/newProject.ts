// "New Project" (docs/native-port/15 item 7, docs/mvs/04-ide-core.md C-6): a project from a template opens in the IDE;
// a Python environment for it is made when asked (DLWAY's own, in the project), and its main file opens.
import { useStore } from '../../store';
import { createProject, type ProjectTemplate } from '../../infrastructure/workspace/newProject';
import { usePythonStore } from '../python/pythonStore';
import { openFile } from '../editor/openFile';

export const NEW_PROJECT_EVENT = 'dlway:new-project';

export function openNewProjectDialog(): void {
    window.dispatchEvent(new Event(NEW_PROJECT_EVENT));
}

const MAIN_FILE: Record<ProjectTemplate, string> = {
    empty: 'README.md',
    'python-data-science': 'notebooks/explore.ipynb',
    iris: 'notebooks/iris.ipynb',
    digits: 'train.py',
};

export async function makeProject(options: { parent: string; name: string; template: ProjectTemplate; git: boolean; python: boolean }): Promise<string> {
    const root = await createProject(options.parent, options.name, options.template, options.git);
    const store = useStore.getState();
    store.setActiveRoot(root);
    await store.addWorkspaceFolder?.(root);
    await openFile(`${root.replace(/[\\/]+$/, '')}/${MAIN_FILE[options.template]}`).catch(() => {});
    if (options.python) {
        // The Python view binds to the new folder first; then the environment is made there (a job it shows).
        for (let i = 0; i < 50 && usePythonStore.getState().root !== root; i++) await new Promise((resolve) => setTimeout(resolve, 200));
        void usePythonStore.getState().create({ manager: 'venv', pythonVersion: '3.12', preset: 'base', torch: options.template === 'digits' ? 'auto' : 'none' });
    }
    return root;
}
