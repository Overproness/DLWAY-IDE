// "Help: Check for Updates" (docs/native-port/15 item 9): ask the release page for a newer DLWAY, download it, save the
// open files and restart into it. Nothing is looked up unless the person asks.
import { version as APP_VERSION } from '../../../package.json';
import { showToast } from '../../components/ToastManager';
import { askUser, findUpdate, restartApp, tellUser } from '../../infrastructure/updater/updaterRepository';
import { useStore } from '../../store';
import { saveTab } from '../editor/saveFile';

let running = false;

export async function checkForUpdates(): Promise<void> {
    if (running) return;
    running = true;
    try {
        showToast('Checking for updates…', 'info');
        const update = await findUpdate();
        if (!update) {
            await tellUser(`DLWAY ${APP_VERSION} is the latest version.`);
            return;
        }
        if (!(await askUser(`DLWAY ${update.version} is available (you have ${update.currentVersion}). Download it now?`, 'Download'))) return;

        showToast(`Downloading DLWAY ${update.version}. You can keep working.`, 'info', 8000);
        await update.download();

        const ready =
            `DLWAY ${update.version} is ready to install. DLWAY will save your open files, close and start again.\n\n` +
            'Running terminals and Python runs will stop, and unsaved work in a Studio module will be lost.';
        if (!(await askUser(ready, 'Install and restart'))) return;
        if (!(await saveOpenFiles())) return;

        // On Windows the app ends inside install().
        await update.install();
        await restartApp();
    } catch (error) {
        await tellUser(`The update did not work.\n\n${error instanceof Error ? error.message : String(error)}`, 'error');
    } finally {
        running = false;
    }
}

/** Saves every modified tab. False when one has no file to be saved to, so closing the app would lose it. */
async function saveOpenFiles(): Promise<boolean> {
    const modified = useStore.getState().tabs.filter((t) => t.isModified);
    const withoutFile = modified.filter((t) => !t.path || t.path.startsWith('untitled:') || t.path.includes('://'));
    if (withoutFile.length > 0) {
        await tellUser(`Nothing was installed. Save or close these first, then check for updates again: ${withoutFile.map((t) => t.filename).join(', ')}`);
        return false;
    }
    for (const tab of modified) await saveTab(tab.id);
    return true;
}
