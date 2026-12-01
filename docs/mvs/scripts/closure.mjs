#!/usr/bin/env node
// Import-graph tool for the DLWAY web repository (docs/mvs/00-master-plan.md §3.1).
//
// Prints, for each named group of entry files, how many files and lines it pulls in through
// static imports, re-exports and dynamic import(), following "@/..." (the web's root alias) and
// relative paths. It also lists the npm packages the group needs and flags server-only imports
// and "/api/..." URLs, which are the places a desktop override is needed.
//
// Usage (from DLWAY-IDE/):
//   node docs/mvs/scripts/closure.mjs ../DLWAY datahub=components/studio/DataHub.tsx builder=components/studio/ModelBuilder.tsx
// Environment:
//   RUNTIME=1          skip `import type` / `export type` statements (what the bundle needs; tsc needs more)
//   CHAIN=<path>       print one import chain from the entries to the file ending in <path>
//   LIST=1             print every file of each group
//
// Limits: a regular-expression scan, not a TypeScript parse. It misses `require()`,
// `new Worker(new URL(...))` and imports built from strings, and it counts `from "x"` inside
// template strings (generated-code templates) as imports. Good for sizing; the sync tool
// (scripts/studio-sync.mjs) should use the TypeScript compiler API instead.

import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, dirname, resolve, relative } from 'node:path';

const root = resolve(process.argv[2] ?? '.');
const groups = process.argv.slice(3).map((arg) => {
    const [name, entries] = arg.split('=');
    return { name, entries: entries.split(',') };
});
const EXTENSIONS = ['.ts', '.tsx', '.js', '.mjs', '.jsx'];
const IMPORT_RE = /(?:import|export)\s+(?:type\s+)?(?:[^'"`;]*?\s+from\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;
const SERVER_ONLY = /^(firebase|firebase-admin|mongoose|mongodb|stripe|nodemailer|bcrypt|pg|mysql2|mssql|snowflake-sdk|@google-cloud|ws)$/;

function resolveFile(base) {
    if (existsSync(base) && statSync(base).isFile()) return base;
    for (const ext of EXTENSIONS) if (existsSync(base + ext)) return base + ext;
    for (const ext of EXTENSIONS) if (existsSync(join(base, 'index' + ext))) return join(base, 'index' + ext);
    return null;
}

const rel = (file) => relative(root, file).split('\\').join('/');

function closure(entries) {
    const parent = new Map();
    const seen = new Set();
    const packages = new Map();
    const flags = new Map();
    const flag = (key, file) => {
        if (!flags.has(key)) flags.set(key, new Set());
        flags.get(key).add(rel(file));
    };
    const stack = entries.map((entry) => resolve(root, entry));
    while (stack.length) {
        const file = stack.pop();
        if (seen.has(file)) continue;
        seen.add(file);
        let source;
        try {
            source = readFileSync(file, 'utf8');
        } catch {
            continue;
        }
        for (const match of source.matchAll(IMPORT_RE)) {
            const spec = match[1] || match[2];
            if (!spec) continue;
            const typeOnly = /^(?:import|export)\s+type\s/.test(match[0]);
            if (typeOnly && process.env.RUNTIME) continue;
            let target = null;
            if (spec.startsWith('@/')) target = resolveFile(join(root, spec.slice(2)));
            else if (spec.startsWith('.')) target = resolveFile(resolve(dirname(file), spec));
            else {
                if (typeOnly) continue;
                const pkg = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];
                if (!packages.has(pkg)) packages.set(pkg, new Set());
                packages.get(pkg).add(rel(file));
                if (/^next(\/|$)/.test(spec) || spec.startsWith('node:') || SERVER_ONLY.test(pkg)) flag(spec, file);
                continue;
            }
            if (target) {
                if (!parent.has(target) && !seen.has(target)) parent.set(target, file);
                stack.push(target);
            }
        }
        for (const url of source.match(/['"`]\/api\/[a-z0-9/_-]+/gi) ?? []) flag('API ' + url.slice(1), file);
    }
    if (process.env.CHAIN) {
        const target = [...seen].find((f) => rel(f).endsWith(process.env.CHAIN));
        const chain = [];
        for (let cursor = target; cursor; cursor = parent.get(cursor)) chain.push(rel(cursor));
        console.log('CHAIN:', chain.reverse().join('  ->  ') || '(not reached)');
    }
    return { seen, packages, flags };
}

const union = new Map();
for (const group of groups) {
    const { seen, packages, flags } = closure(group.entries);
    let lines = 0;
    const byFolder = new Map();
    for (const file of seen) {
        const count = readFileSync(file, 'utf8').split('\n').length;
        lines += count;
        const path = rel(file);
        const depth = path.startsWith('components/studio') || path.startsWith('lib/') ? 3 : 2;
        const folder = path.split('/').slice(0, depth).join('/');
        byFolder.set(folder, (byFolder.get(folder) ?? 0) + count);
        union.set(path, count);
    }
    console.log(`\n### ${group.name}: ${seen.size} files, ${lines} lines`);
    console.log('largest folders:', [...byFolder].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([k, v]) => `${k} (${v})`).join(', '));
    console.log('npm:', [...packages.keys()].sort().join(', '));
    if (flags.size) console.log('needs a desktop answer:', [...flags.keys()].sort().join(', '));
    if (process.env.LIST) for (const file of [...seen].map(rel).sort()) console.log('  ' + file);
}
let total = 0;
for (const count of union.values()) total += count;
console.log(`\n### all groups together: ${union.size} files, ${total} lines`);
