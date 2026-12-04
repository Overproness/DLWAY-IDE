// "New Project" (src-tauri/src/application/commands/new_project.rs; docs/native-port/15 item 7).
import { invoke } from '../../tauri_bridge';

export type ProjectTemplate = 'empty' | 'python-data-science' | 'iris' | 'digits';

export const createProject = (parent: string, name: string, template: ProjectTemplate, git: boolean) => invoke<string>('project_create', { parent, name, template, git });
export const defaultProjectsFolder = () => invoke<string>('project_default_parent');

export async function pickFolder(defaultPath?: string): Promise<string | null> {
    const { open } = await import('@tauri-apps/plugin-dialog');
    const chosen = await open({ directory: true, multiple: false, defaultPath, title: 'Where to make the project' });
    return typeof chosen === 'string' ? chosen : null;
}
