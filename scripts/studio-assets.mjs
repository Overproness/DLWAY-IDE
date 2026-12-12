#!/usr/bin/env node
// Copies the large generated files the Studio loads at run time (DuckDB-WASM, pdf.js, the offline
// copies of CDN libraries) from the web repository's public/ folder into src/public/. They are not
// committed (see .gitignore). Run `npm install` in ../DLWAY first so its postinstall made them.

import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const WEB = resolve(ROOT, process.env.DLWAY_WEB_DIR || '../DLWAY');
const FROM = join(WEB, 'public');
const TO = join(ROOT, 'src', 'public');
// A release build (DLWAY_RELEASE=1, set by .github/workflows/release.yml) must not ship without these files:
// what only warns in a developer's install fails there (docs/mvs/decisions.md D-13).
const STRICT = process.env.DLWAY_RELEASE === '1';
const problems = [];
const warn = (message) => {
    console.warn(`[studio-assets] ${message}`);
    problems.push(message);
};

if (!existsSync(FROM)) {
    warn(`no web repository at ${WEB}; the Studio's data engine and charts will not work until this runs`);
    if (STRICT) {
        console.error('[studio-assets] a release build needs the web repository (and its npm install) next to this one');
        process.exit(1);
    }
    process.exit(0);
}

// The web serves DuckDB from a folder named after its contents (public/duckdb/<version>/, its
// scripts/duckdb-bundle.mjs); the desktop serves it from duckdb/ itself. Only that version is taken: an older checkout
// can still hold earlier files directly under duckdb/.
const duckdbBundle = join(WEB, 'scripts', 'duckdb-bundle.mjs');
let duckdbFolder = 'duckdb';
if (existsSync(duckdbBundle) && existsSync(join(WEB, 'node_modules', '@duckdb', 'duckdb-wasm'))) {
    const { duckdbBundleVersion } = await import(pathToFileURL(duckdbBundle).href);
    duckdbFolder = `duckdb/${duckdbBundleVersion(WEB)}`;
}

const items = [
    ['duckdb/duckdb-eh.wasm', `${duckdbFolder}/duckdb-eh.wasm`],
    ['duckdb/duckdb-browser-eh.worker.js', `${duckdbFolder}/duckdb-browser-eh.worker.js`],
    'pdfjs',
    'runtime-assets/cdn.jsdelivr.net/npm/@tensorflow',
    'runtime-assets/cdn.jsdelivr.net/npm/d3@7.9.2',
    'runtime-assets/cdn.jsdelivr.net/npm/topojson-client@3.1.0',
    'runtime-assets/cdn.jsdelivr.net/npm/leaflet@1.9.4',
    'runtime-assets/cdn.jsdelivr.net/npm/leaflet.heat@0.2.0',
    'runtime-assets/cdn.jsdelivr.net/npm/world-atlas@2.0.2',
    'runtime-assets/cdn.jsdelivr.net/npm/sql.js@1.14.1',
    'runtime-assets/cdn.jsdelivr.net/npm/typescript@5.4.5',
    'runtime-assets/unpkg.com',
];

rmSync(join(TO, 'runtime-assets'), { recursive: true, force: true });
let copied = 0;
const missing = [];
for (const entry of items) {
    // [where it goes, where it comes from], or one path for both.
    const [item, from] = Array.isArray(entry) ? entry : [entry, entry];
    const source = join(FROM, from);
    if (!existsSync(source)) {
        missing.push(from);
        continue;
    }
    mkdirSync(join(TO, item, '..'), { recursive: true });
    cpSync(source, join(TO, item), { recursive: true });
    copied += 1;
}
console.log(`[studio-assets] copied ${copied} of ${items.length} items from ${FROM}`);

// pdf.js: the Studio's code is bundled with this repository's pdfjs-dist, and pdf.js only works with a worker of its own
// version (it asks for /pdfjs/<version>/pdf.worker.mjs). The web's copy above is the web's version; when this
// repository has another, parsing a PDF (Research's sources) waited for a worker that was never served. Copy this
// repository's as the web's scripts/postinstall-pdf.mjs does.
const pdfjsDist = join(ROOT, 'node_modules', 'pdfjs-dist');
if (existsSync(join(pdfjsDist, 'package.json'))) {
    const { version } = JSON.parse(readFileSync(join(pdfjsDist, 'package.json'), 'utf8'));
    const out = join(TO, 'pdfjs', version);
    mkdirSync(out, { recursive: true });
    cpSync(join(pdfjsDist, 'legacy', 'build', 'pdf.worker.mjs'), join(out, 'pdf.worker.mjs'));
    for (const directory of ['standard_fonts', 'cmaps', 'wasm']) {
        if (existsSync(join(pdfjsDist, directory))) cpSync(join(pdfjsDist, directory), join(out, directory), { recursive: true });
    }
    console.log(`[studio-assets] pdf.js ${version} worker, fonts and decoders`);
} else warn('pdfjs-dist is not installed: PDFs cannot be read');

// Tell the workers which CDN libraries are served locally: only the ones actually copied, so a
// library we do not ship is not redirected to a missing file.
const webList = join(FROM, 'runtime-assets', 'own-copies.json');
if (existsSync(webList)) {
    const list = JSON.parse(readFileSync(webList, 'utf8'));
    const bases = list.bases.filter((base) => {
        const url = new URL(base);
        return existsSync(join(TO, 'runtime-assets', url.hostname, ...url.pathname.split('/').filter(Boolean)));
    });
    writeFileSync(join(TO, 'runtime-assets', 'own-copies.json'), JSON.stringify({ ...list, bases }, null, 2));
    writeFileSync(join(TO, 'runtime-assets', 'own-copies.js'), `self.DLWAY_OWN_COPY_BASES = ${JSON.stringify(bases)};
`);
    console.log(`[studio-assets] ${bases.length} libraries served locally`);
}

// DuckDB loads some formats from extensions it otherwise downloads on first use; keep local copies so
// the engine works offline. The version is the DuckDB inside @duckdb/duckdb-wasm.
const DUCKDB_VERSION = 'v1.5.4';
const extensionDir = join(TO, 'duckdb', 'extensions', DUCKDB_VERSION, 'wasm_eh');
mkdirSync(extensionDir, { recursive: true });
for (const name of ['parquet', 'json', 'icu']) {
    const file = join(extensionDir, `${name}.duckdb_extension.wasm`);
    if (existsSync(file)) continue;
    const url = `https://extensions.duckdb.org/${DUCKDB_VERSION}/wasm_eh/${name}.duckdb_extension.wasm`;
    const response = await fetch(url).catch((error) => ({ ok: false, statusText: error.message }));
    if (!response.ok) {
        warn(`could not download ${url}: ${response.statusText}`);
        continue;
    }
    writeFileSync(file, Buffer.from(await response.arrayBuffer()));
    console.log(`[studio-assets] downloaded DuckDB extension ${name}`);
}
if (missing.length) warn(`missing (run npm install in the web repository): ${missing.join(', ')}`);

// TensorFlow.js and ONNX Runtime for the Deployment preview, which loads them from this app and never from a CDN
// (the web does the same with its scripts/postinstall-tfjs.mjs). Each is copied only when it is the exact file the
// vendored web code pins by hash.
const pins = readFileSync(join(ROOT, 'src', 'studio', 'vendor', 'lib', 'deploy', 'pins.ts'), 'utf8');
const pin = (name) => new RegExp(`${name} = "([^"]+)"`).exec(pins)?.[1];
const vendorDir = join(TO, 'deploy-runtime', 'vendor');
rmSync(vendorDir, { recursive: true, force: true });
mkdirSync(vendorDir, { recursive: true });

/** The package's dist folder whose `script` has the pinned hash: this app's own install, else the web repository's. */
function pinnedDist(packagePath, script, integrity) {
    for (const base of [ROOT, WEB]) {
        const dist = join(base, 'node_modules', ...packagePath.split('/'), 'dist');
        const file = join(dist, script);
        if (existsSync(file) && `sha384-${createHash('sha384').update(readFileSync(file)).digest('base64')}` === integrity) return dist;
    }
    return null;
}

const tfDist = pinnedDist('@tensorflow/tfjs', 'tf.min.js', pin('TFJS_INTEGRITY'));
if (tfDist) {
    cpSync(join(tfDist, 'tf.min.js'), join(vendorDir, `tf-${pin('TFJS_VERSION')}.min.js`));
    console.log(`[studio-assets] TensorFlow.js ${pin('TFJS_VERSION')} for the deployment preview`);
} else warn('the pinned TensorFlow.js is not installed: the Deployment preview will not run');

const ortDist = pinnedDist('onnxruntime-web', 'ort.wasm.min.js', pin('ORT_INTEGRITY'));
if (ortDist) {
    const version = pin('ORT_VERSION');
    cpSync(join(ortDist, 'ort.wasm.min.js'), join(vendorDir, `ort-${version}.wasm.min.js`));
    cpSync(join(ortDist, 'ort-wasm-simd-threaded.mjs'), join(vendorDir, `ort-${version}.engine.mjs`));
    cpSync(join(ortDist, 'ort-wasm-simd-threaded.wasm'), join(vendorDir, `ort-${version}.engine.wasm`));
    console.log(`[studio-assets] ONNX Runtime Web ${version} for the deployment preview`);
} else warn('the pinned ONNX Runtime is not installed: ONNX models will not preview');

if (STRICT && problems.length) {
    console.error(`[studio-assets] a release build cannot go without these:\n  ${problems.join('\n  ')}`);
    process.exit(1);
}
