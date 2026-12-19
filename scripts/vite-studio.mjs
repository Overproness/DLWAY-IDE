// Vite plumbing for the web Studio that is vendored into src/studio/ (docs/mvs/02-studio-host.md H-5).
//
// - "@/x" inside src/studio resolves to src/studio/desktop/overrides/x when that file exists,
//   otherwise to src/studio/vendor/x.
// - A relative import inside vendored code is redirected to an override of the same file, so a
//   web file importing "./storage" cannot bypass the override.
// - "next-themes" resolves to the desktop shim.

import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const STUDIO = join(ROOT, 'src', 'studio');
const VENDOR = join(STUDIO, 'vendor');
const DESKTOP = join(STUDIO, 'desktop');
const OVERRIDES = join(DESKTOP, 'overrides');
const SHIMS = {
    'next-themes': join(DESKTOP, 'shims', 'next-themes.ts'),
    'next/server': join(DESKTOP, 'shims', 'next-server.ts'),
    // Tauri's channels and events only reach the top window, so the frame calls through the IDE's bridge.
    '@tauri-apps/api/core': join(DESKTOP, 'shims', 'tauri-core.ts'),
    '@tauri-apps/api/event': join(DESKTOP, 'shims', 'tauri-event.ts'),
    '@tauri-apps/plugin-dialog': join(DESKTOP, 'shims', 'tauri-dialog.ts'),
};
const EXTENSIONS = ['', '.ts', '.tsx', '.js', '.mjs', '.jsx', '.json', '.css'];

const isFile = (path) => existsSync(path) && statSync(path).isFile();

function resolveFile(base) {
    for (const ext of EXTENSIONS) if (isFile(base + ext)) return base + ext;
    for (const ext of EXTENSIONS.slice(1)) if (isFile(join(base, `index${ext}`))) return join(base, `index${ext}`);
    return null;
}

// On Windows the same folder can arrive with a lower-case or an upper-case drive letter, depending on how the tool was started.
const fold = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
const inside = (file, dir) => fold(file) === fold(dir) || fold(file).startsWith(fold(dir) + sep);

// One file must have exactly one id, or its module runs twice (the web's transform registry then throws
// "Duplicate transform id"). Vite builds ids from the folder the tool was started in and this file from where it
// is on disk; on Windows those can differ in the case of the drive letter, so every id this plugin returns is the
// file's real path.
const canonCache = new Map();
function canon(file) {
    let real = canonCache.get(file);
    if (real === undefined) {
        try {
            real = realpathSync.native(file);
        } catch {
            real = file;
        }
        canonCache.set(file, real);
    }
    return real;
}

/** The id Vite should use: the real path, forward slashes, with any ?query put back. */
const id = (file, query) => canon(file).split('\\').join('/') + query;

// The web builds workers with a bundler that accepts them as classic scripts; Vite emits ES modules,
// so `new Worker(new URL("x", import.meta.url))` without options needs { type: "module" }.
const CLASSIC_WORKER = /new Worker\(\s*(new URL\([^()]*?,\s*import\.meta\.url\s*,?\s*\))\s*,?\s*\)/g;

const DUCKDB_OPEN = 'await db.open({ filesystem: { ...REMOTE_READ_SETTINGS } });';
const DUCKDB_LOCAL_EXTENSIONS = [
    '        {',
    '          const setup = await db.connect();',
    '          const repository = new URL("/duckdb/extensions", self.location.origin).href;',
    "          await setup.query(\"SET GLOBAL custom_extension_repository = '\" + repository + \"'\");",
    '          await setup.close();',
    '        }',
].join('\n');

const NEWLINE = String.fromCharCode(10);

// Small edits to vendored files that no override can express. Each one fails the build when the web code it
// patches changes, so a sync never leaves a patch silently missing.
const PATCHES = [
    {
        file: ['hooks', 'use-tfjs.tsx'],
        find: 'new Worker(runtimeWorkerUrl("/tfjs-worker.js"))',
        replace: 'new Worker(runtimeWorkerUrl("/studio-tfjs-worker.js"))',
        why: "the TF.js worker reads image datasets from the project's store, not the origin-private file system (src/public/studio-tfjs-worker.js)",
    },
    {
        file: ['lib', 'runtime', 'tfjsClient.ts'],
        find: 'new Worker(runtimeWorkerUrl("/tfjs-worker.js"))',
        replace: 'new Worker(runtimeWorkerUrl("/studio-tfjs-worker.js"))',
        why: "the TF.js worker reads image datasets from the project's store, not the origin-private file system (src/public/studio-tfjs-worker.js)",
    },
    {
        file: ['components', 'studio', 'PrepFlowPanel', 'index.tsx'],
        find: 'import { usePrepFlowStore } from "../../../lib/ml/preprocessing/prepFlowStore";',
        replace: [
            'import { usePrepFlowStore } from "../../../lib/ml/preprocessing/prepFlowStore";',
            'import { usePrepFlowDefaultTarget } from "@/lib/desktop/prepflowRuntime";',
            'import { PrepFlowInstallOffer } from "@/lib/desktop/PrepFlowInstallOffer";',
        ].join(NEWLINE),
        why: "PrepFlow runs on the project's Python by default only when it has the packages the generated code needs (docs/native-port/04 step 3)",
    },
    {
        file: ['components', 'studio', 'PrepFlowPanel', 'index.tsx'],
        find: ['  const runtimeTarget: "browser" | "remote" =', '    runtimePreference === "browser" || !remoteAttached ? "browser" : "remote";'].join(NEWLINE),
        replace: [
            '  const desktopTarget = usePrepFlowDefaultTarget();',
            '  const runtimeTarget: "browser" | "remote" =',
            '    (runtimePreference ?? desktopTarget) === "browser" || !remoteAttached ? "browser" : "remote";',
        ].join(NEWLINE),
        why: "PrepFlow runs on the project's Python by default only when it has the packages the generated code needs (docs/native-port/04 step 3)",
    },
    {
        file: ['components', 'studio', 'PrepFlowPanel', 'index.tsx'],
        find: '      {activeDataset?.queryBacked && (',
        replace: [
            '      <PrepFlowInstallOffer chosen={runtimePreference} keepBrowser={() => setRuntimePreference("browser")} />',
            '',
            '      {activeDataset?.queryBacked && (',
        ].join(NEWLINE),
        why: "PrepFlow asks to install the packages its Python lacks into the project's environment, or keeps the browser (docs/native-port/04 step 3)",
    },
    {
        file: ['components', 'studio', 'builder', 'MemoryCheck.tsx'],
        find: '              : "This is the figure you entered. A browser does not report GPU memory itself."}',
        replace:
            '              : (budget as { card?: string }).card ? `What ${(budget as { card?: string }).card} has free now, less the share the desktop keeps spare. Enter a figure to hold runs to less.` : "This is the figure you entered. A browser does not report GPU memory itself."}',
        why: "on the desktop the budget for a PyTorch run on CUDA is the card's free memory (overrides/components/studio/builder/memoryBudget.ts), not a figure the person entered",
    },
    {
        file: ['components', 'studio', 'builder', 'MemoryCheck.tsx'],
        find: '          {!budget.assumed && (',
        replace: '          {!budget.assumed && !(budget as { card?: string }).card && (',
        why: "the card's budget was not entered, so there is nothing to remove",
    },
    {
        file: ['lib', 'portable', 'desktop.ts'],
        find: 'export function launchDesktop(url: string, environment?: Partial<LaunchEnvironment>): Promise<LaunchResult> {',
        replace: [
            'export function launchDesktop(url: string, environment?: Partial<LaunchEnvironment>): Promise<LaunchResult> {',
            '  if (!environment) return import("@/lib/desktop/launchRun").then((m) => m.launchOnThisComputer(url));',
        ].join(NEWLINE),
        why: 'the run is started on this computer by the IDE, not handed to another app',
    },
    {
        file: ['lib', 'dataHub', 'storage', 'opfs.ts'],
        find: ['const root = await navigator.storage.getDirectory();', '  return root.getDirectoryHandle(ROOT_DIR, { create: true });'].join(NEWLINE),
        replace: 'return (await import("@/lib/desktop/storageRoot")).blobsRoot(ROOT_DIR);',
        why: 'dataset blobs go to <project>/.dlway/store instead of the origin-private file system',
    },
    {
        file: ['components', 'studio', 'ModelBuilder.tsx'],
        find: 'import { DatasetMenu, RuntimeMenu, VersionMenu } from "./builder/DatasetMenu";',
        replace: [
            'import { DatasetMenu, VersionMenu } from "./builder/DatasetMenu";',
            'import { RuntimeMenu } from "@/lib/desktop/training/RuntimeMenu";',
            'import { desktopPreferredTarget } from "@/lib/desktop/training/engine";',
        ].join(NEWLINE),
        why: 'the Train menu offers PyTorch on this computer (docs/native-port/02 A)',
    },
    {
        file: ['components', 'studio', 'ModelBuilder.tsx'],
        find: 'runtimePreference === "browser" || !remoteAttached ? "browser" : "remote";',
        replace: '(runtimePreference ?? desktopPreferredTarget()) === "browser" || !remoteAttached ? "browser" : "remote";',
        why: 'the local Python attached as "This computer" does not make Keras the default (docs/native-port/02 A)',
    },
    {
        file: ['components', 'studio', 'DataHub.tsx'],
        find: ['      const { file, folder, archiveDepth, parseOverrides } = rawInput;', '      const detection = await detectFileFormat(file);'].join(NEWLINE),
        replace: [
            '      const { folder, archiveDepth, parseOverrides } = rawInput;',
            '      const file = await (await import("@/lib/desktop/largeTables")).asNativeTable(rawInput.file, ctx.report);',
            '      const detection = await detectFileFormat(file);',
        ].join(NEWLINE),
        why: 'a very large CSV, TSV or JSON-lines file from the disk is imported as Parquet made natively (docs/native-port/03 step 2)',
    },
    {
        file: ['components', 'studio', 'DataHub.tsx'],
        find: ['            if (result.truncated) {', '              toast({', '                title: "Large file, showing a partial import",'].join(NEWLINE),
        replace: [
            '            if (result.truncated && formatId === "parquet") (loaded as { wholeTableRows?: number | null }).wholeTableRows = await (await import("@/lib/desktop/largeTables")).parquetRows(file);',
            '            if (result.truncated && !(loaded as { wholeTableRows?: number | null }).wholeTableRows) {',
            '              toast({',
            '                title: "Large file, showing a partial import",',
        ].join(NEWLINE),
        why: 'a Parquet file the page reads only in part (its first 100,000 rows) is kept whole for profiling, PrepFlow and pipelines: its store file is on the disk, where the engine reads it (docs/mvs/decisions.md D-25)',
    },
    {
        file: ['components', 'studio', 'DataHub.tsx'],
        find: [
            '              parsedTable: { hash: parsed.hash, size: parsed.size, contentType: "application/json" },',
            '              headers: f.parsed.headers,',
            '              rowCount: f.parsed.rows.length,',
        ].join(NEWLINE),
        replace: [
            '              parsedTable: { hash: parsed.hash, size: parsed.size, contentType: "application/json" },',
            '              ...((f as { wholeTableRows?: number | null }).wholeTableRows ? { parquet: { hash: stored.hash, size: stored.size, contentType: f.file.type || undefined } } : {}),',
            '              headers: f.parsed.headers,',
            '              rowCount: (f as { wholeTableRows?: number | null }).wholeTableRows ?? f.parsed.rows.length,',
        ].join(NEWLINE),
        why: 'the readers read such a Parquet file whole (`parquet` is the copy reads prefer), and the dataset counts all its rows (docs/mvs/decisions.md D-25)',
    },
    {
        file: ['components', 'studio', 'DataHub.tsx'],
        find: ['                  totalBytes: stored.size,', '                  rowCount: f.parsed.rows.length,'].join(NEWLINE),
        replace: ['                  totalBytes: stored.size,', '                  rowCount: (f as { wholeTableRows?: number | null }).wholeTableRows ?? f.parsed.rows.length,'].join(NEWLINE),
        why: 'the version counts all the rows of a Parquet file kept whole (docs/mvs/decisions.md D-25)',
    },
    {
        file: ['lib', 'dataHub', 'model', 'toLegacyDataSource.ts'],
        find: '  const file = parsedHit ? null : await getBlobByHash(dataset.projectId, (asset.parsedTable ?? asset.blob).hash);',
        replace: [
            '  const wholeRows = version.stats.rowCount ?? asset.rowCount ?? null;',
            '  const wholeHeaders = asset.headers?.length ? asset.headers : (asset.schema ?? version.schema)?.columns.map((c) => c.name) ?? [];',
            '  if (asset.formatId === "parquet" && asset.parquet && asset.parsedTable && wholeRows !== null && wholeRows > LEGACY_INLINE_MAX_ROWS && wholeHeaders.length > 0) {',
            '    return (await getBlobHandle(dataset.projectId, asset.parquet.hash)) ? engineReadSource(base, asset.parquet.hash, wholeHeaders, wholeRows) : null;',
            '  }',
            '  const whole = asset.formatId === "parquet" && !!asset.parquet && !!asset.parsedTable && (wholeRows ?? Infinity) <= LEGACY_INLINE_MAX_ROWS;',
            '  const file = parsedHit ? null : await getBlobByHash(dataset.projectId, (whole ? asset.parquet! : asset.parsedTable ?? asset.blob).hash);',
        ].join(NEWLINE),
        why: 'PrepFlow reads a Parquet file kept whole in full (up to the page row limit, LEGACY_INLINE_MAX_ROWS = 50,000, D-52), not the first 100,000 rows the page saved; one over that limit is a cursor the data engine reads whole (the Dashboard draws it there), not the 100,000 rows, and is only checked to be there, not read (docs/mvs/decisions.md D-25, D-43)',
    },
    {
        file: ['lib', 'dataHub', 'model', 'toLegacyDataSource.ts'],
        find: '  } else if (asset.parsedTable || isLegacyBlobHash(asset.blob.hash)) {',
        replace: '  } else if ((asset.parsedTable && !whole) || isLegacyBlobHash(asset.blob.hash)) {',
        why: 'with the patch above: such a file goes through the engine, as a file the page did not parse does',
    },
    {
        file: ['components', 'studio', 'builder', 'BuilderCanvas.tsx'],
        find: ['      let generated: Generated;', '      let runDataset: typeof dataset = dataset;'].join(NEWLINE),
        replace: [
            '      if (!b.head && !isClassicalGraph(b.graph.nodes) && !pinned) {',
            '        const saved = persistGraph();',
            '        const design = saved?.id ? { id: saved.id, name: runModelName.trim() || "Untitled model graph", graph: { nodes: b.graph.nodes, connections: b.graph.connections }, training: { ...b.training, modelName: runModelName, seed: runSeed } } : null;',
            '        if (design && (await (await import("@/lib/desktop/training/pytorch")).trainHere({ design, dataset: dataset ?? null, openDock }))) return;',
            '      }',
            '      let generated: Generated;',
            '      let runDataset: typeof dataset = dataset;',
        ].join(NEWLINE),
        why: 'Train runs PyTorch in the project\'s Python when that is the engine (docs/native-port/02 A)',
    },
    {
        file: ['components', 'studio', 'builder', 'BuilderCanvas.tsx'],
        find: '      const prepared = await prepareWholeTableRun({',
        replace: [
            '      if (!isClassicalGraph(b.graph.nodes) && !pinned) {',
            '        const saved = persistGraph();',
            '        const design = saved?.id ? { id: saved.id, name: runModelName.trim() || "Untitled model graph", graph: { nodes: b.graph.nodes, connections: b.graph.connections }, training: { ...b.training, modelName: runModelName, seed: runSeed } } : null;',
            '        if (design && (await (await import("@/lib/desktop/training/pytorch")).trainHere({ design, dataset: null, wholeTable: { name: tableName, totalRows, headers: source.headers, mlSchema: source.mlSchema, open: source.open }, openDock }))) return;',
            '      }',
            '      const prepared = await prepareWholeTableRun({',
        ].join(NEWLINE),
        why: 'Train on a table the data engine holds runs PyTorch over every row when that is the engine (the project is written from the table by the engine)',
    },
    {
        file: ['lib', 'dataHub', 'storage', 'opfs.ts'],
        find: ['  const opfsKey = newOpfsKey();', '  const blobsDir = await getBlobsDir(projectId, true);', '  const handle = await blobsDir.getFileHandle(opfsKey, { create: true });'].join(NEWLINE),
        replace: [
            '  const opfsKey = newOpfsKey();',
            '  const blobsDir = await getBlobsDir(projectId, true);',
            '  const fromDisk = await (await import("@/lib/desktop/storageRoot")).copyFromDisk(source, blobsDir, opfsKey);',
            '  if (fromDisk) {',
            '    const diskHash = fromDisk.hash as ContentHash;',
            '    opts?.onProgress?.(fromDisk.size);',
            '    const diskDb = await openStudioDb();',
            '    const same = await idbGet<BlobRow>(diskDb, "blobs", [projectId, diskHash]);',
            '    if (same) {',
            '      await blobsDir.removeEntry(opfsKey).catch(() => {});',
            '      await idbPut(diskDb, "blobs", { ...same, refCount: same.refCount + 1 });',
            '      return { hash: diskHash, opfsKey: same.opfsKey, size: same.size, deduped: true };',
            '    }',
            '    await idbPut(diskDb, "blobs", { projectId, hash: diskHash, opfsKey, size: fromDisk.size, refCount: 1, createdAt: Date.now() } as BlobRow);',
            '    return { hash: diskHash, opfsKey, size: fromDisk.size, deduped: false };',
            '  }',
            '  const handle = await blobsDir.getFileHandle(opfsKey, { create: true });',
        ].join(NEWLINE),
        why: 'a file on disk is copied and hashed by Rust, not streamed through the page (docs/native-port/03 steps 2 and 9)',
    },
    {
        file: ['lib', 'cloudDrive', 'config.ts'],
        find: "if (!configured) return { ok: false, reason: `${PROVIDER_NAME[provider]} is not set up on this copy of DLWAY (its app registration has not been added to the site's settings).` };",
        replace:
            'if (!configured) return { ok: false, reason: `${PROVIDER_NAME[provider]} is not in DLWAY Desktop yet. Download the files from ${PROVIDER_NAME[provider]} and add them from your computer, or use the website.` };',
        why: 'the drives have no app registration in the desktop build: say so (docs/native-port/14 step 5)',
    },
    {
        file: ['lib', 'ml', 'preprocessing', 'transforms', 'analysis', 'textTools.ts'],
        find: [
            'import { cleanTokensEach, sentencesEach } from "../../../../text/tokenize";',
            'import { STOP_LANGUAGES, type StopLanguage } from "../../../../text/stopwords";',
            'import { detectLanguage } from "../../../../text/language";',
            'import { scoreSentiment } from "../../../../text/sentiment";',
            'import { chiSquareTerms, rake, rakeCorpus, topNgrams } from "../../../../text/keywords";',
            'import { fitLdaCorpus, inferTopics, LdaCorpusBuilder, topWords, type TopicModel } from "../../../../text/topics";',
            'import { similarity } from "../../../../text/similarity";',
        ].join(NEWLINE),
        replace: [
            'import { chiSquareTerms, cleanTokensEach, detectLanguage, fitLdaCorpus, inferTopics, LdaCorpusBuilder, rake, rakeCorpus, scoreSentiment, sentencesEach, similarity, topNgrams, topWords, type TopicModel } from "@/lib/desktop/textKernels";',
            'import { STOP_LANGUAGES, type StopLanguage } from "../../../../text/stopwords";',
        ].join(NEWLINE),
        why: 'the text steps take the results Rust worked out for a large column (docs/mvs/decisions.md D-27)',
    },
    {
        file: ['lib', 'ml', 'preprocessing', 'pipeline.ts'],
        find: ['  if (t.fitAsync) return fitOnce(t, df, params);', '  return t.fitTransform(df, params as never);'].join(NEWLINE),
        replace: ['  if (t.fitAsync) return fitOnce(t, df, params);', '  return (await import("@/lib/desktop/textKernels")).runPrepared(t.id, df, params, () => t.fitTransform(df, params as never));'].join(NEWLINE),
        why: 'a text step over a large column asks Rust first (docs/mvs/decisions.md D-27)',
    },
    {
        file: ['lib', 'ml', 'preprocessing', 'pipeline.ts'],
        find: ['  if (t.transformAsync) return transformOnce(t, df, params, state);', '  return t.transform(df, params as never, state as never);'].join(NEWLINE),
        replace: [
            '  if (t.transformAsync) return transformOnce(t, df, params, state);',
            '  return (await import("@/lib/desktop/textKernels")).runPrepared(t.id, df, params, () => t.transform(df, params as never, state as never));',
        ].join(NEWLINE),
        why: 'a text step over a large column asks Rust first (docs/mvs/decisions.md D-27)',
    },
    {
        file: ['lib', 'ml', 'preprocessing', 'graph', 'graphRunner.ts'],
        find: ['    : transform.fitAsync', '      ? await fitOnce(transform, input, params)', '      : transform.fitTransform(input, params as never);'].join(NEWLINE),
        replace: [
            '    : transform.fitAsync',
            '      ? await fitOnce(transform, input, params)',
            '      : await (await import("@/lib/desktop/textKernels")).runPrepared(transform.id, input, params, () => transform.fitTransform(input, params as never));',
        ].join(NEWLINE),
        why: 'a text step over a large column asks Rust first (docs/mvs/decisions.md D-27)',
    },
    {
        file: ['lib', 'dataHub', 'parse', 'sqlite.ts'],
        find: 'import { runtimeAssetUrl } from "@/lib/ai/runtime-assets";',
        replace: ['import { runtimeAssetUrl } from "@/lib/ai/runtime-assets";', 'import { sqlWasmUrl } from "@/lib/desktop/sqlWasm";'].join(NEWLINE),
        why: "sql.js's WebAssembly comes from the sql.js this app installs: the CDN's pinned version does not fit it and the import never finished (src/studio/desktop/overrides/lib/desktop/sqlWasm.ts)",
    },
    {
        file: ['lib', 'dataHub', 'parse', 'sqlite.ts'],
        find: '{ locateFile: (f) => runtimeAssetUrl(SQLJS_CDN_BASE + f) }',
        replace: '{ locateFile: (f) => sqlWasmUrl(f) }',
        why: "sql.js's WebAssembly comes from the sql.js this app installs: the CDN's pinned version does not fit it and the import never finished (src/studio/desktop/overrides/lib/desktop/sqlWasm.ts)",
    },
    {
        file: ['lib', 'ml', 'preprocessing', 'transforms', 'imaging', 'visionSteps.ts'],
        find: '        const result: Raster = step ? applyStep(raster, step) : raster;',
        replace: '        const result: Raster = step ? await (await import("@/lib/desktop/visionKernels")).applyStepNative(raster, step) : raster;',
        why: 'a picture step on a large picture runs in Rust (docs/mvs/decisions.md D-27)',
    },
];

/** The vendored files the build edits (studio-sync.mjs asks for a review when one of them changes in the web). */
/**
 * Wording for the desktop app. The web Studio says "in this browser" in hundreds of places (where models, checkpoints, keys
 * and settings are kept); in the desktop app that is DLWAY on this computer, and "browser" reads as a fault. Rewritten in the
 * vendored code's text as it is built, longest phrases first, keeping a capital where the sentence starts. The phrases all
 * contain spaces, so no name in the code can match. Not applied under Vitest (npm run studio:test runs the web's own tests,
 * which read the web's wording).
 */
const DESKTOP_WORDING = [
    [/\b([Ii])n this browser's storage\b/g, (_m, i) => `${i === 'I' ? 'I' : 'i'}n DLWAY's storage`],
    [/\b([Tt])his browser's storage\b/g, (_m, t) => `${t === 'T' ? 'D' : 'D'}LWAY's storage`],
    [/\b([Ii])n this browser tab\b/g, (_m, i) => `${i}n DLWAY`],
    [/\b([Ii])n this browser\b/g, (_m, i) => `${i === 'I' ? 'O' : 'o'}n this computer`],
    [/\b([Oo])n this browser\b/g, (_m, o) => `${o}n this computer`],
    [/\b([Ii])nto this browser\b/g, (_m, i) => `${i}nto DLWAY`],
    [/\bto this browser\b/g, () => 'to this computer'],
    [/\b[Tt]his browser\b/g, () => 'DLWAY'],
];
const DESKTOP_WORDING_ON = !process.env.VITEST;

/** The desktop wording, applied to one vendored file's text. */
export function desktopWording(code) {
    if (!code.includes('this browser') && !code.includes('This browser')) return code;
    let next = code;
    for (const [pattern, replace] of DESKTOP_WORDING) next = next.replace(pattern, replace);
    return next;
}

export const PATCHED_FILES = [...new Set([...PATCHES.map((p) => p.file.join('/')), 'lib/dataHub/engine/duckdb.ts'])];

export function studioResolver() {
    return {
        name: 'dlway-studio-resolver',
        enforce: 'pre',
        transform(code, file) {
            const path = resolve(file.split('?')[0]);
            if (!inside(path, VENDOR)) return null;
            // A checkout on Windows may have CRLF line endings; the patches below are written with LF.
            let next = code.includes('\r\n') ? code.split('\r\n').join(NEWLINE) : code;
            if (next.includes('new Worker(')) next = next.replace(CLASSIC_WORKER, 'new Worker($1, { type: "module" })');
            if (fold(path) === fold(join(VENDOR, 'lib', 'dataHub', 'engine', 'duckdb.ts'))) {
                // Load DuckDB extensions from the app's own copies (scripts/studio-assets.mjs).
                if (!next.includes(DUCKDB_OPEN)) this.error('duckdb.ts changed: the local-extension patch needs updating (scripts/vite-studio.mjs)');
                next = next.replace(DUCKDB_OPEN, `${DUCKDB_OPEN}
${DUCKDB_LOCAL_EXTENSIONS}`);
            }
            for (const patch of PATCHES) {
                if (fold(path) !== fold(join(VENDOR, ...patch.file))) continue;
                if (!next.includes(patch.find)) this.error(`${patch.file.join('/')} changed: the patch for "${patch.why}" needs updating (scripts/vite-studio.mjs)`);
                next = next.replace(patch.find, () => patch.replace);
            }
            if (DESKTOP_WORDING_ON) next = desktopWording(next);
            return next === code ? null : { code: next, map: null };
        },
        resolveId(source, importer) {
            if (!importer) return null;
            const from = resolve(importer.split('?')[0]);
            if (!inside(from, STUDIO)) return null;
            const [spec, ...rest] = source.split('?');
            const query = rest.length ? `?${rest.join('?')}` : '';
            if (SHIMS[spec]) return id(SHIMS[spec], query);

            if (spec.startsWith('@/')) {
                const sub = spec.slice(2);
                const found = resolveFile(join(OVERRIDES, sub)) ?? resolveFile(join(VENDOR, sub));
                return found ? id(found, query) : null;
            }
            if (!spec.startsWith('.')) return null;
            const base = resolve(dirname(from), spec);
            if (inside(from, VENDOR) && inside(base, VENDOR)) {
                const found = resolveFile(join(OVERRIDES, relative(VENDOR, base))) ?? resolveFile(base);
                return found ? id(found, query) : null;
            }
            // An override importing a sibling that only exists in vendor/.
            if (inside(from, OVERRIDES) && inside(base, OVERRIDES) && !resolveFile(base)) {
                const found = resolveFile(join(VENDOR, relative(OVERRIDES, base)));
                return found ? id(found, query) : null;
            }
            const found = resolveFile(base);
            return found ? id(found, query) : null;
        },
    };
}

/**
 * Windows: no file may be bundled under two spellings of its path (React twice is a blank window). When the tool was
 * started under another spelling than the disk's (`d:\...`), Vite and its plugins name some files that way and others as
 * the disk does, so every file is then named as the disk does. Any build that still holds one file twice is stopped.
 */
export function oneIdPerFile() {
    if (process.platform !== 'win32') return null;
    const misspelt = [resolve(ROOT), process.argv[1]].some((path) => path && canon(path) !== path);
    return {
        name: 'dlway-one-id-per-file',
        enforce: 'pre',
        // Builds only: the dev server recognises its own client files by the spelling it started with.
        apply: 'build',
        async resolveId(source, importer, options) {
            if (!misspelt) return null;
            const found = await this.resolve(source, importer, { ...options, skipSelf: true });
            if (!found || found.external || !/^[a-zA-Z]:/.test(found.id)) return null;
            const [file, ...rest] = found.id.split('?');
            const spelt = id(file, rest.length ? `?${rest.join('?')}` : '');
            return spelt === found.id ? null : { ...found, id: spelt };
        },
        buildEnd(error) {
            if (error) return;
            const seen = new Map();
            for (const moduleId of this.getModuleIds()) {
                const other = seen.get(fold(moduleId));
                if (other) this.error(`One file is bundled under two ids: ${other} and ${moduleId}`);
                seen.set(fold(moduleId), moduleId);
            }
        },
    };
}

/**
 * For running the web repository's own tests against the code the desktop ships (scripts/studio-test.mjs): from a test
 * file in `<web>/__tests__`, `@/x` and a relative import of the web's source resolve to the desktop's override of that
 * file, else to its vendored copy, exactly as inside the Studio. A file the desktop does not vendor stays unresolved,
 * so its test fails on import (listed in scripts/studio-test-known-failures.json).
 */
export function webTestResolver(web) {
    const WEB = resolve(web);
    const TESTS = join(WEB, '__tests__');
    const studioFile = (rel) => resolveFile(join(OVERRIDES, rel)) ?? resolveFile(join(VENDOR, rel));
    return {
        name: 'dlway-web-tests',
        enforce: 'pre',
        async resolveId(source, importer, options) {
            if (!importer) return null;
            const from = resolve(importer.split('?')[0]);
            if (!inside(from, TESTS)) return null;
            const [spec, ...rest] = source.split('?');
            const query = rest.length ? `?${rest.join('?')}` : '';
            // A web file the desktop does not vendor fails the test that needs it, rather than loading the web's own copy
            // next to the vendored ones (two step registries, two stores).
            const notVendored = (what) => {
                throw new Error(`${what} is not vendored in the desktop (src/studio/manifest.json)`);
            };
            if (spec.startsWith('@/')) {
                const found = studioFile(spec.slice(2));
                return found ? id(found, query) : notVendored(spec);
            }
            if (!spec.startsWith('.') && !spec.startsWith('/') && !/^[a-zA-Z]:/.test(spec) && !spec.startsWith('node:')) {
                // A package: the copy the Studio code uses (this repository's), so a test and the code it tests share
                // one React and one TensorFlow.js. One this repository does not have comes from the web's.
                return (await this.resolve(source, join(VENDOR, 'package.json'), { ...options, skipSelf: true })) ?? null;
            }
            if (!spec.startsWith('.')) return null;
            const base = resolve(dirname(from), spec);
            if (inside(base, TESTS) || !inside(base, WEB)) return null;
            const rel = relative(WEB, base);
            // The web's public/ and scripts/ are read as files, not vendored code.
            if (!/^(lib|components|app|hooks)[\\/]/.test(rel)) return null;
            const found = studioFile(rel);
            return found ? id(found, query) : notVendored(rel.split(sep).join('/'));
        },
    };
}

/** process.env.NEXT_PUBLIC_* values the vendored code reads. Unset ones are features that are off. */
export function studioDefines() {
    const ownCopies = join(ROOT, 'src', 'public', 'runtime-assets', 'own-copies.json');
    let bases;
    if (existsSync(ownCopies)) {
        bases = JSON.parse(readFileSync(ownCopies, 'utf8')).bases;
    }
    const values = {
        NEXT_PUBLIC_OWN_COPY_BASES: bases ? JSON.stringify(bases) : undefined,
        NEXT_PUBLIC_DUCKDB_BUNDLE: undefined,
        NEXT_PUBLIC_STUDIO_RUNTIME_ASSET_BASE: undefined,
        NEXT_PUBLIC_STUDIO_MODEL_BASE: undefined,
        NEXT_PUBLIC_TESSERACT_BUNDLE: undefined,
        NEXT_PUBLIC_HF_OAUTH_CLIENT_ID: undefined,
        NEXT_PUBLIC_GOOGLE_DRIVE_CLIENT_ID: undefined,
        NEXT_PUBLIC_GOOGLE_DRIVE_API_KEY: undefined,
        NEXT_PUBLIC_GOOGLE_DRIVE_APP_ID: undefined,
        NEXT_PUBLIC_MS_CLIENT_ID: undefined,
        NEXT_PUBLIC_DLWAY_OFFLINE_DEV: undefined,
        // Web code that differs only in what a desktop can do (open a file on the computer: SQLite connections).
        NEXT_PUBLIC_DLWAY_DESKTOP: '1',
        NEXT_PUBLIC_X: undefined,
    };
    return Object.fromEntries(
        Object.entries(values).map(([key, value]) => [`process.env.${key}`, value === undefined ? 'undefined' : JSON.stringify(value)]),
    );
}
