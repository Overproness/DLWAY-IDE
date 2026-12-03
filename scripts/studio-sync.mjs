#!/usr/bin/env node
// Copies the parts of the DLWAY web Studio that the desktop app renders into src/studio/vendor/
// (docs/mvs/02-studio-host.md H-1). It is the only thing that should write that folder.
//
//   npm run studio:sync               copy and write src/studio/VENDOR.json
//   npm run studio:sync -- --dry-run  report only
//   npm run studio:check              fail if a vendored file was edited by hand
//
// The web repository is ../DLWAY, or set DLWAY_WEB_DIR.

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const STUDIO = join(ROOT, 'src', 'studio');
const VENDOR = join(STUDIO, 'vendor');
const OVERRIDES = join(STUDIO, 'desktop', 'overrides');
const PUBLIC_OUT = join(ROOT, 'src', 'public');
const manifest = JSON.parse(readFileSync(join(STUDIO, 'manifest.json'), 'utf8'));
const WEB = resolve(ROOT, process.env.DLWAY_WEB_DIR || '../DLWAY');
const args = new Set(process.argv.slice(2));

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const posix = (p) => p.split('\\').join('/');
const EXTENSIONS = ['', '.ts', '.tsx', '.js', '.mjs', '.jsx', '.d.ts', '.json', '.css'];

function walk(dir) {
    if (!existsSync(dir)) return [];
    return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
}

// ── --check: vendored files must equal what the last sync wrote ──────────────────────────────
if (args.has('--check')) {
    const lock = JSON.parse(readFileSync(join(STUDIO, 'VENDOR.json'), 'utf8'));
    const problems = [];
    const seen = new Set();
    for (const file of walk(VENDOR)) {
        const rel = posix(relative(VENDOR, file));
        seen.add(rel);
        if (!lock.files[rel]) problems.push(`not written by studio:sync: ${rel}`);
        else if (sha256(readFileSync(file)) !== lock.files[rel]) problems.push(`edited by hand: ${rel}`);
    }
    for (const rel of Object.keys(lock.files)) if (!seen.has(rel)) problems.push(`missing: ${rel}`);
    if (problems.length) {
        console.error(`studio:check failed (${problems.length}):\n  ${problems.slice(0, 20).join('\n  ')}`);
        process.exit(1);
    }
    console.log(`studio:check OK (${seen.size} vendored files, web ${lock.web.commit.slice(0, 8)})`);
    process.exit(0);
}

if (!existsSync(join(WEB, 'components', 'studio'))) {
    console.error(`studio:sync: no web repository at ${WEB} (set DLWAY_WEB_DIR)`);
    process.exit(1);
}

function resolveFile(base) {
    for (const ext of EXTENSIONS) {
        const candidate = base + ext;
        if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
    }
    for (const ext of EXTENSIONS.slice(1)) {
        const candidate = join(base, 'index' + ext);
        if (existsSync(candidate)) return candidate;
    }
    return null;
}

const isServerOnly = (spec) =>
    manifest.serverOnly.some((s) => (s.endsWith(':') || s.endsWith('/') ? spec.startsWith(s) : spec === s || spec.startsWith(`${s}/`)));
const WORKER_RE = /new URL\(\s*['"](\.[^'"]+)['"]\s*,\s*import\.meta\.url/g;

/** The override for a web file (same path under desktop/overrides), or null. */
function overrideOf(webFile) {
    const rel = posix(relative(WEB, webFile)).replace(/\.(ts|tsx|js|mjs|jsx)$/, '');
    for (const ext of EXTENSIONS) {
        const candidate = join(OVERRIDES, rel) + ext;
        if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
    }
    return null;
}

/** The files reached from the entries, the npm packages they import, and server-only imports.
 *  A web file that has a desktop override is not copied and its own imports are not followed: the
 *  desktop never loads it, so its server-only imports (databases, auth) never enter the build. The
 *  override's imports are followed instead. */
function closure() {
    const files = new Set();
    const overridden = new Set();
    const packages = new Map(); // name -> first importer
    const server = []; // [importer, specifier]
    const unresolved = [];
    const stack = [...manifest.entries, ...manifest.alsoCopy].map((entry) => {
        const found = resolveFile(join(WEB, entry));
        if (!found) throw new Error(`studio:sync: entry not found: ${entry}`);
        return found;
    });
    while (stack.length) {
        const file = stack.pop();
        if (files.has(file) || overridden.has(file)) continue;
        const override = overrideOf(file);
        if (override) overridden.add(file);
        else files.add(file);
        if (!/\.(ts|tsx|js|mjs|jsx)$/.test(file)) continue;
        const sourceFile = override ?? file;
        const text = readFileSync(sourceFile, 'utf8');
        const info = ts.preProcessFile(text, true, true);
        const specs = info.importedFiles.map((f) => f.fileName).concat([...text.matchAll(WORKER_RE)].map((m) => m[1]));
        const importer = posix(relative(WEB, file));
        for (const spec of specs) {
            let base = null;
            if (spec.startsWith('@/')) base = join(WEB, spec.slice(2));
            else if (spec.startsWith('.')) {
                base = resolve(dirname(sourceFile), spec);
                // An override reaching a sibling that only exists in the web repository.
                if (override && base.startsWith(OVERRIDES)) base = join(WEB, relative(OVERRIDES, base));
                else if (override) continue; // the desktop's own code
            }
            if (base === null) {
                // Import-shaped text inside generated-code templates is not a package.
                if (!/^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~:/]*$/i.test(spec)) continue;
                if (isServerOnly(spec)) server.push([importer, spec]);
                const name = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];
                if (!spec.startsWith('node:') && !packages.has(name)) packages.set(name, importer);
                continue;
            }
            const target = resolveFile(base);
            if (target) stack.push(target);
            else unresolved.push([importer, spec]);
        }
    }
    return { files: [...files].map((f) => posix(relative(WEB, f))).sort(), packages, server, unresolved };
}

const { files, packages, server, unresolved } = closure();
const lines = files.filter((f) => /\.(ts|tsx)$/.test(f)).reduce((n, f) => n + readFileSync(join(WEB, f), 'utf8').split('\n').length, 0);
console.log(`studio:sync: ${files.length} files (${lines} lines of TypeScript) from ${WEB}`);

const idePackage = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const webPackage = JSON.parse(readFileSync(join(WEB, 'package.json'), 'utf8'));
const have = { ...idePackage.dependencies, ...idePackage.devDependencies };
const wanted = { ...webPackage.dependencies, ...webPackage.devDependencies };
const missing = [...packages.keys()].filter((p) => !have[p] && wanted[p]).sort();
const unknown = [...packages.keys()].filter((p) => !have[p] && !wanted[p] && p !== 'next').sort();
if (missing.length) console.log(`\nnpm packages the Studio imports that the IDE does not have:\n  ${missing.map((p) => `${p}@${wanted[p]}  (e.g. ${packages.get(p)})`).join('\n  ')}`);
if (unknown.length) console.log(`\nimported, but in neither package.json: ${unknown.map((p) => `${p} (${packages.get(p)})`).join(', ')}`);
const uncovered = server.filter(([importer]) => !existsSync(join(OVERRIDES, importer)));
if (uncovered.length) console.log(`\nserver-only imports with no desktop override (${uncovered.length}):\n  ${uncovered.map(([f, s]) => `${f} -> ${s}`).slice(0, 30).join('\n  ')}`);
if (unresolved.length) console.log(`\nunresolved (${unresolved.length}): ${unresolved.slice(0, 8).map(([f, s]) => `${f} -> ${s}`).join('; ')}`);

if (args.has('--dry-run')) process.exit(0);

// ── copy ────────────────────────────────────────────────────────────────────────────────────
const wantedSet = new Set(files);
let removed = 0;
for (const file of walk(VENDOR)) {
    if (!wantedSet.has(posix(relative(VENDOR, file)))) {
        rmSync(file);
        removed += 1;
    }
}
const hashes = {};
for (const rel of files) {
    let bytes = readFileSync(join(WEB, rel));
    // A checkout on Windows may use CRLF. The vendored copy is always LF, so it (and its hash) does not
    // depend on how the web repository was checked out.
    if (/\.(ts|tsx|js|mjs|jsx|css|json|md)$/.test(rel) && bytes.includes(13)) {
        bytes = Buffer.from(bytes.toString('utf8').replace(/\r\n/g, '\n'), 'utf8');
    }
    const target = join(VENDOR, rel);
    mkdirSync(dirname(target), { recursive: true });
    if (!existsSync(target) || sha256(readFileSync(target)) !== sha256(bytes)) writeFileSync(target, bytes);
    hashes[rel] = sha256(bytes);
}
for (const item of manifest.public) {
    const from = join(WEB, 'public', item);
    if (!existsSync(from)) {
        console.log(`public/${item}: not in the web repository, skipped`);
        continue;
    }
    cpSync(from, join(PUBLIC_OUT, item), { recursive: true });
}

// The web's global stylesheet, without its own Tailwind import: studio.css imports Tailwind itself
// so that only the Studio's sources are scanned for class names.
const globals = readFileSync(join(WEB, 'app', 'globals.css'), 'utf8').replace(/^@import "tailwindcss";\s*$/m, '');
mkdirSync(join(STUDIO, 'desktop', 'generated'), { recursive: true });
writeFileSync(join(STUDIO, 'desktop', 'generated', 'web-globals.css'), `/* Written by scripts/studio-sync.mjs from the web's app/globals.css. Do not edit. */
${globals}`);

const git = (...a) => execFileSync('git', a, { cwd: WEB, encoding: 'utf8' }).trim();
const lock = {
    web: { commit: git('rev-parse', 'HEAD'), dirty: git('status', '--porcelain', '--', 'app/globals.css', 'lib', 'components', 'hooks') !== '' },
    files: hashes,
};
writeFileSync(join(STUDIO, 'VENDOR.json'), `${JSON.stringify(lock, null, 1)}\n`);
console.log(`\ncopied ${files.length} files${removed ? `, removed ${removed}` : ''}; wrote src/studio/VENDOR.json (web ${lock.web.commit.slice(0, 8)}${lock.web.dirty ? ', dirty' : ''})`);
