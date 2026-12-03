// The file dialogs the Python view uses.
import { open } from '@tauri-apps/plugin-dialog';

async function pickFile(title: string, filters?: Array<{ name: string; extensions: string[] }>): Promise<string | null> {
    const picked = await open({ title, multiple: false, directory: false, filters });
    return typeof picked === 'string' ? picked : null;
}

export const pickPythonInterpreter = () =>
    pickFile('Choose a Python interpreter', navigator.userAgent.includes('Windows') ? [{ name: 'python.exe', extensions: ['exe'] }] : undefined);

export const pickRequirementsFile = () => pickFile('Choose a requirements file', [{ name: 'Requirements', extensions: ['txt'] }]);
