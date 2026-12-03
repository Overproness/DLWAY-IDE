#!/usr/bin/env node
// Copies the large generated files the Studio loads at run time (DuckDB-WASM, pdf.js, the offline
// copies of CDN libraries) from the web repository's public/ folder into src/public/. They are not
// committed (see .gitignore). Run `npm install` in ../DLWAY first so its postinstall made them.

import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const WEB = resolve(ROOT, process.env.DLWAY_WEB_DIR || '../DLWAY');
const FROM = join(WEB, 'public');
const TO = join(ROOT, 'src', 'public');

if (!existsSync(FROM)) {
    console.warn(`[studio-assets] no web repository at ${WEB}; the Studio's data engine and charts will not work until this runs`);
    process.exit(0);
}

const items = [
    'duckdb/duckdb-eh.wasm',
    'duckdb/duckdb-browser-eh.worker.js',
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
for (const item of items) {
    const source = join(FROM, item);
    if (!existsSync(source)) {
        missing.push(item);
        continue;
    }
    mkdirSync(join(TO, item, '..'), { recursive: true });
    cpSync(source, join(TO, item), { recursive: true });
    copied += 1;
}
console.log(`[studio-assets] copied ${copied} of ${items.length} items from ${FROM}`);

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
        console.warn(`[studio-assets] could not download ${url}: ${response.statusText}`);
        continue;
    }
    writeFileSync(file, Buffer.from(await response.arrayBuffer()));
    console.log(`[studio-assets] downloaded DuckDB extension ${name}`);
}
if (missing.length) console.warn(`[studio-assets] missing (run npm install in the web repository): ${missing.join(', ')}`);
