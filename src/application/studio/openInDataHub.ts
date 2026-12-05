// "Open in Data Hub" for files in the IDE (docs/native-port/15 item 1, 16 step 2): shows the Data Hub and asks the
// Studio frame to import the files.
import type { StudioFrameApi, StudioViewName } from '../../studio/desktop/bridge';
import { openStudioModule } from './studioViews';

function studioFrame(): StudioFrameApi | undefined {
    const frame = document.querySelector<HTMLIFrameElement>('iframe[title="DLWAY Studio"]');
    try {
        return frame?.contentWindow?.__dlwayStudio;
    } catch {
        return undefined;
    }
}

/** Imports the files into the Data Hub; with `then`, opens that module on the new dataset once it is imported. */
export async function openInDataHub(paths: string[], then?: StudioViewName): Promise<void> {
    openStudioModule('data');
    // The frame may still be loading its code when a module is opened for the first time.
    for (let i = 0; i < 100; i++) {
        const frame = studioFrame();
        if (frame?.importFiles) return frame.importFiles(paths, then);
        await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error('The Studio did not open.');
}
