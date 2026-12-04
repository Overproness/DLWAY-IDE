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
];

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
        NEXT_PUBLIC_X: undefined,
    };
    return Object.fromEntries(
        Object.entries(values).map(([key, value]) => [`process.env.${key}`, value === undefined ? 'undefined' : JSON.stringify(value)]),
    );
}
