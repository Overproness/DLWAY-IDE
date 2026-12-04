// In the web Studio the Code editor owns the project's files: other modules ask it, by window
// events, to write or open files and to list saved models. On the desktop the IDE answers.
import { publishDiskHandles, publishModelArtifact, publishSavedModels, takePendingEditorRequests } from '@/lib/workspace-store';
import { OPEN_VIEW_EVENT, type OpenViewRequest } from '@/lib/studioNavigation';
import { hostIde, isStudioViewName } from '../bridge';

export function installEditorRole(): () => void {
    const on = (name: string, handler: (event: Event) => void) => {
        window.addEventListener(name, handler);
        return () => window.removeEventListener(name, handler);
    };
    const answerPending = () => {
        const pending = takePendingEditorRequests();
        if (pending.models) publishSavedModels([]);
        if (pending.handles) publishDiskHandles(null);
        pending.artifacts.forEach((path) => publishModelArtifact(path, null));
    };

    const cleanups = [
        on('studio:applyFileChanges', (event) => {
            const { files, deletions } = (event as CustomEvent<{ files: Record<string, string>; deletions?: string[] }>).detail;
            void hostIde()?.writeFiles(files, deletions ?? []);
        }),
        on('studio:openFile', (event) => {
            const { path } = (event as CustomEvent<{ path: string }>).detail;
            hostIde()?.openFile(path);
        }),
        // Saved models on disk are read once the file access polyfill exists.
        on('studio:requestSavedModels', answerPending),
        on('studio:requestModelArtifact', answerPending),
        on('studio:requestDiskHandles', answerPending),
        on(OPEN_VIEW_EVENT, (event) => {
            const detail = (event as CustomEvent<OpenViewRequest>).detail;
            if (!detail) return;
            if (isStudioViewName(detail.view)) hostIde()?.openView(detail.view);
            // The web's AI settings are the IDE's here (docs/native-port/14 step 1).
            else if (detail.view === 'settings') hostIde()?.openSettings(settingsItemFor(detail));
        }),
    ];
    answerPending();
    return () => cleanups.forEach((cleanup) => cleanup());
}

/** The IDE settings item for a request to open the web's settings: AI requests land on Models & API Keys. */
export function settingsItemFor(request: OpenViewRequest): string | undefined {
    const section = (request as { target?: { section?: string } }).target?.section;
    if (request.tab === 'ai' || request.tab === 'research' || section === 'ai' || section === 'research') return 'models';
    return undefined;
}
