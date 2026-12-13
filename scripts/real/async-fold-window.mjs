// The steps that wait on the page (Custom Code, the 13 picture steps, Sentence Embedding, Automated Schema Discovery: D-63) run inside the desktop window: the native DuckDB through
// Tauri's IPC, the WebView2 canvas and its private file system, the sandbox workers under the app's own security policy. Each step is folded (what the Data Hub and PrepFlow do in the engine)
// and run in memory from the same table; the table, the notes, what the step learned and a hash of every stored picture must be the same.
//
// The page is the web repo's scripts/async-fold-check.entry.ts (the same checks the browser run uses), bundled here with its `@/…` imports left to the window's own module server, so what it
// imports is what the app loads (the desktop's overrides first, then the vendored studio). Needs a test instance whose front end comes from Vite (scripts/real/README.md); run it with
// Windows node:
//
//   node scripts/real/async-fold-window.mjs [out-dir] [--no-python] [--model] [--project <empty folder>] [--python <python.exe>]
//
// On the desktop Python runs in a project's own environment (a kernel, src/studio/desktop/platform/python), so the Python check needs a project: --project opens the given folder as one (it is
// trusted for the run, given the Python named by --python, and closed again, and the folder is left as it was). --model needs the language model (about 25 MB) and so the internet. The page
// leaves in the window's file system only what it removes again.

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { start } from './lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ide = path.join(here, '..', '..');
const web = process.env.DLWAY_WEB_REPO ?? path.join(ide, '..', 'DLWAY');
const origin = process.env.DLWAY_VITE_ORIGIN ?? 'http://localhost:5199';
const args = process.argv.slice(2);
const out = args.find((a, i) => !a.startsWith('--') && !['--project', '--python'].includes(args[i - 1]));
const python = !args.includes('--no-python');
const model = args.includes('--model');
const optionValue = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const project = optionValue('--project');
const pythonExe = optionValue('--python') ?? 'D:\\Installed\\Python\\python.exe';
const dlwayHome = process.env.DLWAY_HOME ?? path.join(process.env.LOCALAPPDATA ?? '', 'Temp', 'dlway-test-home-1');

const esbuild = createRequire(path.join(ide, 'package.json'))('esbuild');
const exists = (file) => fs.existsSync(file) && fs.statSync(file).isFile();
/** `@/lib/x` as the window's module server names it: the desktop's override of it when there is one, else the vendored studio's. */
function windowUrl(specifier) {
    const rel = specifier.slice(2);
    for (const [dir, url] of [[path.join(ide, 'src', 'studio', 'desktop', 'overrides'), '/studio/desktop/overrides/'], [path.join(ide, 'src', 'studio', 'vendor'), '/studio/vendor/']]) {
        for (const tail of ['', '.ts', '.tsx', '/index.ts', '/index.tsx']) if (exists(path.join(dir, rel + tail))) return origin + url + rel + tail;
    }
    throw new Error(`no module for ${specifier}`);
}
const built = await esbuild.build({
    entryPoints: [path.join(web, 'scripts', 'async-fold-check.entry.ts')],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    write: false,
    logLevel: 'warning',
    plugins: [{ name: 'window-modules', setup: (b) => b.onResolve({ filter: /^@\// }, (a) => ({ path: windowUrl(a.path), external: true })) }],
});
const bundle = built.outputFiles[0].text;

const h = await start(out);
const forward = (file) => file.replace(/\\/g, '/');
const trustFile = path.join(dlwayHome, 'trusted-folders.json');
let trustBefore = null;
if (project) {
    fs.mkdirSync(project, { recursive: true });
    trustBefore = fs.existsSync(trustFile) ? fs.readFileSync(trustFile, 'utf8') : null;
    const trusted = trustBefore ? JSON.parse(trustBefore) : { trusted: [] };
    trusted.trusted = [...new Set([...(trusted.trusted ?? []), forward(project).toLowerCase()])];
    fs.writeFileSync(trustFile, JSON.stringify(trusted));
    await h.eval(`window.useStore.getState().setActiveRoot(${JSON.stringify(forward(project))})`);
    await h.module('model', 6000);
    console.log('project opened:', await h.frame(`(async () => JSON.stringify(await window.parent.__dlwayTauri.invoke('pyenv_env_select', { root: ${JSON.stringify(forward(project))}, python: ${JSON.stringify(pythonExe)} })).slice(0, 200))()`));
    // The Studio binds the folder a moment after the window has it, and the page's Python worker (one for the whole page, made at its first use) keeps the answer it got when there was no
    // folder: so the Studio frame starts afresh with the folder bound, and the page runs in that frame.
    const bound = async () => h.frame(`(async () => (await import('/studio/desktop/host/project.ts')).currentFolder())()`);
    for (let i = 0; i < 60 && (await bound()) !== forward(project); i++) await new Promise((r) => setTimeout(r, 1000));
    await h.frame(`setTimeout(() => location.reload(), 50); 0`);
    await new Promise((r) => setTimeout(r, 4000));
    let now = null;
    for (let i = 0; i < 90 && now !== forward(project); i++) {
        await new Promise((r) => setTimeout(r, 1000));
        now = await bound().catch(() => null);
    }
    if (now !== forward(project)) console.log('the Studio did not bind the folder:', now);
}
const expression = `(async () => {
    localStorage.setItem('dlway.engine', 'native');
    let engine = null;
    try {
        const { createEngine } = await import('/studio/desktop/overrides/lib/dataHub/engine/index.ts');
        engine = await createEngine();
        // an earlier version of the page named its tables ac_1, ac_2, ... and left them in the engine's session
        for (const row of (await engine.query("SELECT table_name FROM information_schema.tables")).rows) if (/^ac_\\d+$/.test(String(row[0]))) await engine.query('DROP TABLE IF EXISTS ' + row[0]);
        globalThis.__asyncFoldEngine = engine;
        globalThis.__asyncFoldReport = undefined;
        const url = URL.createObjectURL(new Blob([${JSON.stringify(bundle)}], { type: 'text/javascript' }));
        const search = new URLSearchParams(location.search);
        history.replaceState(null, '', location.pathname + '?python=${python ? 1 : 0}&model=${model ? 1 : 0}');
        try { await import(url); } finally { history.replaceState(null, '', location.pathname + (search.toString() ? '?' + search : '')); }
        for (let i = 0; i < 900 && !globalThis.__asyncFoldReport; i++) await new Promise((r) => setTimeout(r, 1000));
        return JSON.stringify({ report: globalThis.__asyncFoldReport ?? null, studioEngine: document.documentElement.dataset.studioEngine ?? null });
    } finally {
        try { await engine?.close(); } catch { /* the session is gone with the window anyway */ }
        delete globalThis.__asyncFoldEngine;
        localStorage.removeItem('dlway.engine');
    }
})()`;
const raw = await h.frame(expression);
if (project) {
    await h.frame(`(async () => { try { await window.parent.__dlwayTauri.invoke('pyenv_env_clear', { root: ${JSON.stringify(forward(project))} }); } catch {} })()`);
    await h.eval(`(() => { const s = window.useStore.getState(); s.setActiveRoot(null); s.removeRecentWorkspace(${JSON.stringify(forward(project))}); })()`);
    // the Studio's own record of the folder and its project go too
    await new Promise((r) => setTimeout(r, 2000));
    await h.frame(`(async () => {
        const folders = JSON.parse(localStorage.getItem('dlway.desktop.folders') ?? '{}');
        const key = Object.keys(folders).find((k) => k.toLowerCase() === ${JSON.stringify(forward(project).toLowerCase())});
        if (!key) return;
        const id = folders[key]?.id ?? folders[key];
        delete folders[key];
        localStorage.setItem('dlway.desktop.folders', JSON.stringify(folders));
        try { await (await import('/studio/vendor/lib/project-store.ts')).deleteProject(id); } catch (e) { console.warn('deleteProject', e); }
    })()`);
    if (trustBefore === null) fs.rmSync(trustFile, { force: true });
    else fs.writeFileSync(trustFile, trustBefore);
}
h.close();
let parsed;
try {
    parsed = JSON.parse(raw);
} catch {
    console.log('FAIL the window did not answer:\n' + String(raw).slice(0, 1500));
    process.exit(1);
}
const { report, studioEngine } = parsed;
if (!report) {
    console.log('FAIL the page did not report');
    process.exit(1);
}
console.log(report.agent);
console.log(`engine: ${report.engine} (the window's engine mode: ${studioEngine}); OffscreenCanvas: ${report.offscreenCanvas}, OPFS: ${report.opfs}, engine up in ${report.engineMs} ms`);
let failed = 0;
for (const c of report.checks ?? []) {
    console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.name} (${c.ms} ms)${c.detail ? ` - ${c.detail}` : ''}`);
    if (!c.ok) failed++;
}
if (report.error) {
    console.log('FAIL the page stopped:\n' + report.error);
    failed++;
}
if (report.timing300) console.log('300 pictures: ' + JSON.stringify(report.timing300));
console.log(failed ? `\n${failed} check(s) failed` : `\nall ${(report.checks ?? []).length} checks passed`);
process.exit(failed ? 1 : 0);
