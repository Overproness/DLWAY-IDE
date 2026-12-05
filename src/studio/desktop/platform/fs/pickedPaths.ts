// The paths of files dropped on the Studio or chosen in its file inputs (docs/native-port/03 step 2b). The browser
// gives the page such a file without its path; on Windows the window can ask WebView2 for it
// (`chrome.webview.postMessageWithAdditionalObjects`; the Rust side is src-tauri/src/application/picked_paths.rs, which
// also allows the file as one the person picked). With the path known, the file counts as read from the disk
// (handles.ts `rememberOrigin`): the engine and the project store copy it there by path, and a very large text table
// is converted natively (largeTables.ts), instead of its bytes going back through the page.
//
// The drop or the input's change goes on to the Studio as before: the question is asked at the same moment, and
// whoever needs the path first waits for the answer (`diskOriginSettled`, at most a few seconds).
import { listen } from '@tauri-apps/api/event';
import { diskOriginOf, expectOrigin, rememberOrigin } from './handles';

interface Answer {
    id: number;
    files: ({ path: string; stat: { kind: string; size: number; modifiedMs: number } } | null)[];
}

interface WebViewHost {
    postMessageWithAdditionalObjects(message: unknown, objects: ArrayLike<unknown>): void;
}

const ANSWER_WAIT_MS = 3000;
/** Smaller files are read as the page has them: a path saves little there, and every file asked about is added to the
 *  files the Studio may open (a folder of 10,000 pictures would make that list long for nothing). */
export const BY_PATH_FROM = 1024 * 1024;
const MAX_PER_PICK = 500;
/** The message: a string shaped as a Tauri request with an invoke key that is not Tauri's, which Tauri's own handler of
 *  page messages drops; a message that is not a string would stop WebView2 before the handler that answers it (see
 *  picked_paths.rs). */
export const requestMessage = (id: number) =>
    JSON.stringify({ cmd: 'dlway|file-paths', callback: 0, error: 0, payload: { id }, options: null, __TAURI_INVOKE_KEY__: 'dlway-file-paths' });
const waiting = new Map<number, (answer: Answer) => void>();
let nextId = 1;
let listening: Promise<unknown> | null = null;

/** WebView2's host object: on the IDE window (the Studio frame shares its origin), or on this window. */
function webViewHost(): WebViewHost | null {
    for (const w of [window.parent, window]) {
        try {
            const host = (w as unknown as { chrome?: { webview?: Partial<WebViewHost> } }).chrome?.webview;
            if (typeof host?.postMessageWithAdditionalObjects === 'function') return host as WebViewHost;
        } catch {
            /* a parent of another origin */
        }
    }
    return null;
}

/** Asks for the paths of files from a drop or a file input; each one found is remembered as read from that path. */
export function lookUpPaths(files: readonly File[]): void {
    const wanted = files.filter((file) => file.size >= BY_PATH_FROM && !diskOriginOf(file)).slice(0, MAX_PER_PICK);
    const host = webViewHost();
    if (wanted.length === 0 || !host) return;
    const id = nextId++;
    const lookup = (async () => {
        listening ??= listen<Answer>('studio-file-paths', (event) => waiting.get(event.payload.id)?.(event.payload));
        await listening;
        const answer = await new Promise<Answer | null>((resolve) => {
            const timer = setTimeout(() => {
                waiting.delete(id);
                resolve(null);
            }, ANSWER_WAIT_MS);
            waiting.set(id, (reply) => {
                clearTimeout(timer);
                waiting.delete(id);
                resolve(reply);
            });
            try {
                host.postMessageWithAdditionalObjects(requestMessage(id), wanted);
            } catch (error) {
                console.warn('[studio] could not ask for the paths of the dropped files', error);
                clearTimeout(timer);
                waiting.delete(id);
                resolve(null);
            }
        });
        answer?.files.forEach((found, i) => {
            const file = wanted[i];
            if (found && file && found.stat.kind === 'file' && found.stat.size === file.size) {
                rememberOrigin(file, { path: found.path, size: found.stat.size, modifiedMs: found.stat.modifiedMs });
            }
        });
    })();
    for (const file of wanted) expectOrigin(file, lookup);
}

/** Watches the Studio's drops and file inputs. Returns the function that stops it. */
export function watchPickedFiles(doc: Document = document): () => void {
    if (!webViewHost()) return () => {};
    const onDrop = (event: DragEvent) => {
        const files = event.dataTransfer?.files;
        if (files && files.length > 0) lookUpPaths(Array.from(files));
    };
    const onChange = (event: Event) => {
        const input = event.target;
        if (input instanceof HTMLInputElement && input.type === 'file' && input.files && input.files.length > 0) lookUpPaths(Array.from(input.files));
    };
    // Capture: before the Studio's own handlers, which start reading the files.
    doc.addEventListener('drop', onDrop, true);
    doc.addEventListener('change', onChange, true);
    return () => {
        doc.removeEventListener('drop', onDrop, true);
        doc.removeEventListener('change', onChange, true);
    };
}
