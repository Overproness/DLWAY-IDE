// The desktop's data engine: DuckDB running natively in the IDE, behind the web's interface. In a plain
// browser (the smoke test), in a worker, or if the native engine cannot start, the web's WebAssembly engine
// is used instead. `localStorage['dlway.engine'] = 'wasm'` forces that, for comparing the two.
import type { EngineHandle } from './types';

export type { DiskFile, EngineColumn, EngineHandle, EngineQueryResult } from './types';

async function webEngine(): Promise<EngineHandle> {
    note('wasm');
    const module = await import('@/lib/dataHub/engine/duckdb');
    return module.createEngine();
}

function nativeWanted(): boolean {
    try {
        return typeof window !== 'undefined' && window.parent !== window && !!window.parent.__dlwayTauri && localStorage.getItem('dlway.engine') !== 'wasm';
    } catch {
        return false;
    }
}

/** Which engine served last, for diagnostics (and the real-window checks). */
function note(engine: 'native' | 'wasm') {
    if (typeof document !== 'undefined') document.documentElement.dataset.studioEngine = engine;
}

/** Set when the native engine failed to start, so every later call does not try again. */
let nativeFailed = false;

async function open(): Promise<EngineHandle> {
    if (nativeWanted() && !nativeFailed) {
        try {
            const [{ createNativeEngine }, { withRemoteFallback }] = await Promise.all([import('../../../../platform/engine/native'), import('../../../../platform/engine/remoteFallback')]);
            const native = await createNativeEngine();
            note('native');
            return withRemoteFallback(native, webEngine);
        } catch (error) {
            nativeFailed = true;
            console.warn('[studio] the native data engine did not start; using the WebAssembly one', error);
        }
    }
    return webEngine();
}

export async function createEngine(): Promise<EngineHandle> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The first call may download DuckDB's time zone extension.
    return Promise.race([
        open(),
        new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('Loading the data engine timed out. Please retry.')), 60_000);
        }),
    ]).finally(() => clearTimeout(timer));
}

/** How many queries a view may usefully have run at once, each on a connection of its own (the dashboard's charts). The native engine
 *  runs them side by side on the machine's cores: the five queries of a dashboard over 7.5 million rows took 730 ms so, against 900 ms
 *  one after another on one connection (docs/mvs/spikes.md). The WebAssembly engine runs one at a time. */
export function engineLanes(): number {
    return nativeWanted() && !nativeFailed ? 4 : 1;
}

/** From how many rows a dataset whose rows the page holds anyway (an inline one) has its dashboard charts worked out by the engine rather than by the page's own
 *  arithmetic; null: never. Below this the page's arithmetic is as fast and has no table to read in first (decision D-46). */
export function inlineEngineMinRows(): number | null {
    return nativeWanted() && !nativeFailed ? 20_000 : null;
}

/** The setting that turns on `inlineFlowEngineMinRows`: a number of rows, kept in the webview's local storage. */
export const INLINE_FLOW_ENGINE_KEY = 'dlway.prepflow.inlineEngineMinRows';

/** From how many rows a PrepFlow flow whose Source the page holds in full (an inline dataset of a Data Hub version) is read by the data engine and run there as one query; null: never,
 *  which it is until a person asks (decision D-64). Off by default because it is slower: the same ten-step flow over 20,000 to 50,000 rows took 150-220 ms in the page and 480-560 ms through
 *  DuckDB's own Node build, as the native engine is DuckDB too (every step's first rows and count are one more query). A person turns it on with the number of rows in
 *  `localStorage["dlway.prepflow.inlineEngineMinRows"]`. */
export function inlineFlowEngineMinRows(): number | null {
    try {
        const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(INLINE_FLOW_ENGINE_KEY);
        const rows = raw === null ? Number.NaN : Number(raw);
        return Number.isFinite(rows) && rows >= 1 ? Math.floor(rows) : null;
    } catch {
        return null;
    }
}

/** Starts the engine ahead of its first use. Safe to call repeatedly. */
let warming: Promise<void> | null = null;
export function warmEngine(): Promise<void> {
    if (!warming)
        warming = createEngine()
            .then((engine) => engine.close())
            .catch((error) => {
                warming = null;
                throw error;
            });
    return warming;
}

/** True when the browser asks pages to save data or is on a slow connection. */
function connectionIsConstrained(): boolean {
    const connection = typeof navigator !== 'undefined' ? (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection : undefined;
    return !!connection && (connection.saveData === true || connection.effectiveType === 'slow-2g' || connection.effectiveType === '2g');
}

/** Warms the engine once the page is idle. Returns a function that cancels it if it has not started yet. */
export function warmEngineInBackground(): () => void {
    // The native engine needs no download or compilation to wait for.
    if (typeof window === 'undefined' || nativeWanted() || connectionIsConstrained()) return () => {};
    const timer = setTimeout(() => void warmEngine().catch(() => {}), 1500);
    return () => clearTimeout(timer);
}
