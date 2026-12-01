/**
 * Getting files and images into the composer: native picker (with embedding
 * "gist"), drag-and-drop, clipboard paste, and a one-shot screen capture.
 */
import { useStore } from '../../store';
import { pickAndProcessAttachments, saveScreenCapture } from '../../infrastructure/chat/chatPanelGateway';

const EMBED_HINTS = ['embed', 'nomic', 'mxbai'];

function pickEmbeddingModel(): string {
    const models: any[] = useStore.getState().availableModels || [];
    const hit = models.find((m) => m.provider === 'ollama' && EMBED_HINTS.some((h) => String(m.id).toLowerCase().includes(h)))?.id;
    if (!hit) return '';
    return hit.includes('|') ? hit.split('|').pop()! : (hit.includes('/') ? hit.split('/').pop()! : hit);
}

export async function attachViaPicker(): Promise<number> {
    const results = await pickAndProcessAttachments(pickEmbeddingModel());
    if (!results.length) return 0;
    useStore.getState().attachFile(results.map((r) => ({
        id: r.path || `neural-${Date.now()}-${Math.random()}`,
        type: 'file' as const,
        name: r.name,
        path: r.path,
        gist: r.gist,
        thumbnail: r.thumbnail,
        data: r.data,
    })));
    return results.length;
}

function readAsDataUrl(file: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = reject;
        reader.readAsDataURL(file);
    });
}

/** Images are inlined as data URLs so vision models receive them. */
export async function attachDroppedFiles(files: FileList | File[]): Promise<void> {
    const list = Array.from(files);
    const stamp = Date.now();
    await Promise.all(list.map(async (file, i) => {
        const path = (file as any).path || file.name;
        const id = `dropped-${stamp}-${i}`;
        if (file.type.startsWith('image/')) {
            try {
                const dataUrl = await readAsDataUrl(file);
                useStore.getState().attachFile({ id, type: 'attachment', name: file.name, path, data: dataUrl, thumbnail: dataUrl });
                return;
            } catch { /* fall through to a plain reference */ }
        }
        useStore.getState().attachFile({ id, type: file.type.startsWith('image/') ? 'attachment' : 'file', name: file.name, path });
    }));
}

/** Returns true when the clipboard held an image (caller should preventDefault). */
export function attachPastedImage(items: DataTransferItemList): boolean {
    const item = Array.from(items).find((it) => it.type.startsWith('image/'));
    const file = item?.getAsFile();
    if (!file) return false;
    const stamp = Date.now();
    void readAsDataUrl(file).then((dataUrl) => {
        useStore.getState().attachFile({
            id: `pasted-${stamp}`,
            type: 'attachment',
            name: `pasted-image-${stamp}.png`,
            path: `pasted-${stamp}.png`,
            data: dataUrl,
            thumbnail: dataUrl,
        });
    });
    return true;
}

export function attachContextSource(source: { path: string; name: string }, kind: 'special' | 'file'): void {
    const st = useStore.getState();
    if (st.attachedFiles.some((f) => f.path === source.path)) return;
    st.attachFile({ id: source.path, type: kind as any, name: source.name, path: source.path });
}

/**
 * Ask the OS for a screen/window, grab one frame, and attach it.
 * The frame is also saved as an Antigravity brain artifact when a folder is open.
 */
export async function captureScreenToChat(): Promise<void> {
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
    try {
        const video = document.createElement('video');
        video.srcObject = stream;
        video.muted = true;
        await video.play();
        await new Promise((r) => setTimeout(r, 120));
        const canvas = document.createElement('canvas');
        canvas.width = video.videoWidth || 1280;
        canvas.height = video.videoHeight || 720;
        canvas.getContext('2d')?.drawImage(video, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL('image/png');
        const stamp = Date.now();
        let path = `screen-${stamp}.png`;

        const st = useStore.getState();
        const b64 = dataUrl.split(',')[1];
        if (st.activeRoot && b64) {
            let cascadeId = st.activeCascadeId;
            if (!cascadeId) {
                cascadeId = `cascade-${stamp}`;
                st.setActiveCascadeId(cascadeId);
            }
            try { path = await saveScreenCapture(st.activeRoot, cascadeId, b64); } catch (e) { console.warn('[chat] screen capture save failed:', e); }
        }
        st.attachFile({ id: `screen-${stamp}`, type: 'attachment', name: `Screen ${new Date(stamp).toLocaleTimeString()}`, path, data: dataUrl, thumbnail: dataUrl });
    } finally {
        stream.getTracks().forEach((t) => t.stop());
    }
}
