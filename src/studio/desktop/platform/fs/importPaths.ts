// "Open in Data Hub" from the IDE (docs/native-port/15 item 1): files on disk are handed to the Data Hub's own import,
// as if the person had chosen them with "Add data". The files carry their disk origin, so the engine copies them by
// path rather than through the page. (Plan 03 step 2 replaces this with an import that never reads the bytes here.)
import { fsx } from './native';
import { TauriFileHandle } from './handles';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The Data Hub's file input, once the Data Hub is on the page. */
export async function dataHubInput(timeoutMs = 20000): Promise<HTMLInputElement> {
    const started = Date.now();
    for (;;) {
        const input = document.querySelector<HTMLInputElement>('[data-studio-view="data"] input[type="file"]:not([webkitdirectory])');
        if (input) return input;
        if (Date.now() - started > timeoutMs) throw new Error('The Data Hub did not open.');
        await wait(200);
    }
}

export async function importPathsIntoDataHub(paths: string[]): Promise<void> {
    const files: File[] = [];
    const { convertOnDisk } = await import('../../overrides/lib/desktop/largeTables');
    for (const path of paths) {
        await fsx.allowFile(path);
        // A very large text table is converted to Parquet first, without reading it into the page (largeTables.ts).
        const stat = await fsx.stat(path);
        const converted = await convertOnDisk(path, path.split(/[\\/]/).pop() ?? path, stat.size);
        files.push(await new TauriFileHandle(converted?.path ?? path).getFile());
    }
    const input = await dataHubInput();
    const transfer = new DataTransfer();
    for (const file of files) transfer.items.add(file);
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
}
