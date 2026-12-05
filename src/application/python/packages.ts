// Two package helpers for the Python view (docs/mvs/05-managed-python.md "Not yet"): looking a name up on PyPI before
// installing it, and writing the environment's packages to the project's requirements.txt.
import { pyenv, type PackageInfo, type PyPackage } from '../../infrastructure/pyenv/api';
import { fileRepository } from '../../infrastructure/editor/TauriFileRepository';
import { confirmed } from '../../infrastructure/tauri/confirm';
import { openFile } from '../editor/openFile';
import { lookupName, requirementsText } from '../../domain/python/requirements';

export { lookupName };

export const lookUpPackage = (name: string): Promise<PackageInfo> => pyenv.packageInfo(name);

/** Writes `<root>/requirements.txt` from the environment (asking before it replaces one) and opens it. */
export async function exportRequirements(root: string, packages: PyPackage[]): Promise<string | null> {
    const text = requirementsText(packages);
    const path = `${root.replace(/[\\/]+$/, '')}/requirements.txt`;
    const existing = await fileRepository.read(path).catch(() => null);
    if (existing !== null && existing !== text) {
        const count = text.split('\n').filter(Boolean).length;
        if (!(await confirmed(`requirements.txt already exists. Replace it with this environment's ${count} packages?`))) return null;
    }
    await fileRepository.write(path, text);
    await openFile(path);
    return path;
}
