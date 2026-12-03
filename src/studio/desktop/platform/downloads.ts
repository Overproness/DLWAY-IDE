// The web saves files by clicking `<a download href="blob:...">`. In the desktop window that would go to the
// WebView's own download manager, with no say over where the file lands. Here the click is caught and the
// file is written into the open project's `exports/` folder (a "Save as" dialog when no folder is open).
import { toast } from 'sonner';
import { currentFolder } from '../host/project';
import { baseName, directoryHandleFor, fsx, joinPath } from './fs';

const capturable = (anchor: HTMLAnchorElement) => anchor.hasAttribute('download') && /^(blob:|data:)/.test(anchor.href);

/** `name`, or `name (2)`, `name (3)`... when it is taken. */
async function freeName(folder: string, wanted: string): Promise<string> {
    const dot = wanted.lastIndexOf('.');
    const stem = dot > 0 ? wanted.slice(0, dot) : wanted;
    const extension = dot > 0 ? wanted.slice(dot) : '';
    for (let n = 1; n < 1000; n++) {
        const name = n === 1 ? wanted : `${stem} (${n})${extension}`;
        if (!(await fsx.statOrNull(joinPath(folder, name)))) return name;
    }
    return `${stem}-${Date.now()}${extension}`;
}

async function saveBlob(blob: Blob, requested: string): Promise<void> {
    const wanted = baseName(requested.replace(/[\\/:*?"<>|]+/g, '_')) || 'download';
    const folder = currentFolder();
    try {
        if (folder) {
            const exports = joinPath(folder, 'exports');
            await fsx.mkdir(exports);
            const name = await freeName(exports, wanted);
            const handle = await (await directoryHandleFor(exports)).getFileHandle(name, { create: true });
            const writable = await handle.createWritable();
            await writable.write(blob);
            await writable.close();
            toast.success(`Saved to exports/${name}`);
        } else {
            const handle = await (window as unknown as { showSaveFilePicker: (o: { suggestedName: string }) => Promise<{ createWritable(): Promise<{ write(b: Blob): Promise<void>; close(): Promise<void> }> }> }).showSaveFilePicker({ suggestedName: wanted });
            const writable = await handle.createWritable();
            await writable.write(blob);
            await writable.close();
            toast.success(`Saved ${wanted}`);
        }
    } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return;
        toast.error(`${wanted} could not be saved: ${error instanceof Error ? error.message : String(error)}`);
    }
}

/** Saves one at a time, so two files with the same name get "name" and "name (2)" instead of racing for the same name. */
let queue: Promise<void> = Promise.resolve();

function capture(anchor: HTMLAnchorElement): void {
    // The page may revoke the blob address right after the click, so the read starts now.
    const pending = fetch(anchor.href).then((response) => response.blob());
    const name = anchor.download || 'download';
    queue = queue.then(() =>
        pending.then(
            (blob) => saveBlob(blob, name),
            (error) => void toast.error(`${name} could not be saved: ${error instanceof Error ? error.message : String(error)}`),
        ),
    );
}

export function installDownloadCapture(): void {
    const original = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function click(this: HTMLAnchorElement) {
        if (capturable(this)) return capture(this);
        return original.call(this);
    };
    document.addEventListener(
        'click',
        (event) => {
            const anchor = (event.target as Element | null)?.closest?.('a');
            if (anchor && capturable(anchor)) {
                event.preventDefault();
                event.stopPropagation();
                capture(anchor);
            }
        },
        true,
    );
}
