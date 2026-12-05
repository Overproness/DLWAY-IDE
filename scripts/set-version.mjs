#!/usr/bin/env node
// Sets DLWAY's version everywhere it is written: package.json, package-lock.json, src-tauri/Cargo.toml and
// src-tauri/Cargo.lock. The installer's name, the updater (which compares it with latest.json) and the release tag all
// take it from these, and the release checks that they agree.
//
//   node scripts/set-version.mjs 0.1.2
//
// scripts/release.ps1 -Version runs it. Only the version lines change; line endings and everything else stay.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const version = (process.argv[2] ?? '').replace(/^v/, '');
if (!/^\d+\.\d+\.\d+$/.test(version)) {
    console.error('usage: node scripts/set-version.mjs <major.minor.patch>, for example 0.1.2');
    process.exit(1);
}

/** Replaces what `pattern` matches in `file` with `$1<version>`; `count` is how many matches there must be. */
function setIn(file, pattern, count) {
    const path = join(root, file);
    const text = readFileSync(path, 'utf8');
    const found = text.match(new RegExp(pattern.source, `${pattern.flags.replace('g', '')}g`)) ?? [];
    if (found.length !== count) throw new Error(`${file}: expected ${count} version line(s), found ${found.length}.`);
    writeFileSync(path, text.replace(new RegExp(pattern.source, `${pattern.flags.replace('g', '')}g`), `$1${version}`));
}

// package.json: the top-level "version" (two-space indent; dependencies sit deeper).
setIn('package.json', /^( {2}"version":\s*")[^"]+(?=")/m, 1);
// package-lock.json: the top level and packages[""], both right after "name": "dlway".
setIn('package-lock.json', /("name":\s*"dlway",\s*"version":\s*")[^"]+(?=")/, 2);
// Cargo.toml: the [package] table's version.
setIn('src-tauri/Cargo.toml', /(\[package\]\r?\nname = "dlway"\r?\nversion = ")[^"]+(?=")/, 1);
// Cargo.lock: the dlway package's entry.
setIn('src-tauri/Cargo.lock', /(\[\[package\]\]\r?\nname = "dlway"\r?\nversion = ")[^"]+(?=")/, 1);

const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
if (pkg.version !== version || lock.version !== version || lock.packages[''].version !== version) {
    throw new Error('package.json or package-lock.json did not take the new version.');
}
console.log(`DLWAY version set to ${version} in package.json, package-lock.json, src-tauri/Cargo.toml and src-tauri/Cargo.lock.`);
