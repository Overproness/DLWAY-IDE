// Where sql.js finds its WebAssembly (the Data Hub's reader for a small SQLite file).
//
// The web loads it from a CDN, pinned to one version (`SQLJS_VERSION` in lib/dataHub/parse/sqlite.ts), and this app keeps an own copy of that
// pinned file (scripts/studio-assets.mjs). But the script that loads it is this repository's sql.js, a newer version, and the two do not fit:
// the module asks for the file, instantiates it and never answers, so every SQLite file under 100,000 rows "imported" with no dataset and no
// error (found in the real window, 6 Dec 2026). The wasm file that ships with the installed sql.js is the one that fits.
import browserWasm from 'sql.js/dist/sql-wasm-browser.wasm?url';
import wasm from 'sql.js/dist/sql-wasm.wasm?url';

/** The address of one of sql.js's files (it asks for `sql-wasm-browser.wasm` in a browser build, `sql-wasm.wasm` otherwise). */
export function sqlWasmUrl(file: string): string {
    return /browser/.test(file) ? browserWasm : wasm;
}
