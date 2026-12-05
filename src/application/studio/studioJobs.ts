// The Studio's jobs (imports, profiling, pipeline runs…) in the IDE's Jobs panel, with Stop (docs/native-port/16
// step 2, docs/mvs/03-native-seams.md N-12). The jobs live in the Studio frame; the panel asks it for them.
import type { StudioFrameApi, StudioJobSummary } from '../../studio/desktop/bridge';

function studioFrame(): StudioFrameApi | undefined {
    const frame = document.querySelector<HTMLIFrameElement>('iframe[title="DLWAY Studio"]');
    try {
        return frame?.contentWindow?.__dlwayStudio;
    } catch {
        return undefined;
    }
}

export async function listStudioJobs(): Promise<StudioJobSummary[]> {
    const frame = studioFrame();
    if (!frame?.jobs) return [];
    return frame.jobs().catch(() => []);
}

export async function cancelStudioJob(id: string): Promise<void> {
    await studioFrame()?.cancelJob?.(id);
}
