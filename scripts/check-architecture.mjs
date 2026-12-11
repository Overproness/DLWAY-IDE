#!/usr/bin/env node
// Architecture layering check (docs/overhaul/CONVENTIONS.md §1).
//
// Rule: UI layers never talk to Tauri directly. `invoke(` / `@tauri-apps/api`
// belong in src/infrastructure (adapters) and src/tauri_bridge / tauri_api_shim.
// Components and the store consume adapters or hooks instead.
//
// Existing violations are grandfathered in BASELINE below — the check fails
// only when a NEW file violates the rule or a clean file regresses. Shrink
// the baseline as A2 migrations land; never grow it.

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

// `.pathname` on a file:// URL yields a POSIX-style path (leading slash,
// e.g. "/D:/GitHub/...") on Windows, which path.join/readdir mishandle.
// fileURLToPath gives the correct platform path on every OS.
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CHECKED_DIRS = ['src/components', 'src/store'];
const PATTERNS = [
    /from\s+['"]@tauri-apps\/api/,
    /\binvoke\s*</, // typed invoke<...>(
    /\binvoke\s*\(/,
];
// Imports of the in-repo bridge are allowed only via adapters; direct use in
// components is part of the same debt. Tracked in the same baseline.
const BRIDGE_IMPORT = /from\s+['"][./]*tauri_bridge['"]/;

const baselinePath = join(ROOT, 'scripts', 'architecture-baseline.json');
let baseline = [];
try {
    baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
} catch {
    /* no baseline yet — strict mode */
}

function* walk(dir) {
    for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        const st = statSync(p);
        if (st.isDirectory()) yield* walk(p);
        else if (/\.(ts|tsx)$/.test(name)) yield p;
    }
}

const violations = [];
for (const dir of CHECKED_DIRS) {
    for (const file of walk(join(ROOT, dir))) {
        const src = readFileSync(file, 'utf8');
        const hit = PATTERNS.some((re) => re.test(src)) || BRIDGE_IMPORT.test(src);
        // Normalize to forward slashes so the committed baseline compares
        // identically whether generated/checked on Windows or POSIX CI.
        if (hit) violations.push(relative(ROOT, file).split('\\').join('/'));
    }
}

// ── The Studio boundary (docs/native-port/16 step 6) ──────────────────────────────────────────────────────────────
// The Studio runs in its own frame, built separately (scripts/vite-studio.mjs, the `@/` alias for the web's code).
// The IDE reaches it only through the typed bridge (and the web's help content, which is plain data); the frame's
// host reaches the IDE's code only through infrastructure adapters. No baseline: this holds today.
const STUDIO = 'src/studio/';
// lib/notebook and lib/tour are written to be shared: self-contained, with their own styles and no Studio state.
const IDE_MAY_IMPORT_FROM_STUDIO = [/^src\/studio\/desktop\/bridge(\.ts)?$/, /^src\/studio\/vendor\/lib\/(content|notebook|tour)\//];
const HOST_MAY_IMPORT_FROM_IDE = [/^src\/infrastructure\//];
const IMPORT = /(?:from|import)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g;

const boundary = [];
for (const file of walk(join(ROOT, 'src'))) {
    const from = relative(ROOT, file).split('\\').join('/');
    const inStudio = from.startsWith(STUDIO);
    // The vendored copy is checked against the web repository instead (npm run studio:check).
    if (from.startsWith(`${STUDIO}vendor/`)) continue;
    const src = readFileSync(file, 'utf8');
    for (const match of src.matchAll(IMPORT)) {
        const target = relative(ROOT, join(file, '..', match[1])).split('\\').join('/');
        if (!target.startsWith('src/')) continue;
        const targetInStudio = target.startsWith(STUDIO);
        if (!inStudio && targetInStudio && !IDE_MAY_IMPORT_FROM_STUDIO.some((re) => re.test(target))) {
            boundary.push(`${from} imports ${match[1]}: the IDE reaches the Studio only through studio/desktop/bridge`);
        }
        if (inStudio && !targetInStudio && !HOST_MAY_IMPORT_FROM_IDE.some((re) => re.test(target))) {
            boundary.push(`${from} imports ${match[1]}: the Studio frame uses the IDE's code only through src/infrastructure adapters`);
        }
    }
}
if (boundary.length > 0) {
    console.error(`check-architecture: FAIL — Studio boundary:\n  ${boundary.join('\n  ')}`);
    process.exit(1);
}

const baselineSet = new Set(baseline);
const newViolations = violations.filter((v) => !baselineSet.has(v));
const fixed = baseline.filter((b) => !violations.includes(b));

if (fixed.length > 0) {
    console.log(
        `check-architecture: ${fixed.length} baseline file(s) now clean — remove from scripts/architecture-baseline.json:\n  ${fixed.join('\n  ')}`,
    );
}

if (newViolations.length > 0) {
    console.error(
        `check-architecture: FAIL — direct Tauri access in UI layers (use src/infrastructure adapters):\n  ${newViolations.join('\n  ')}`,
    );
    process.exit(1);
}

console.log(
    `check-architecture: OK (${violations.length} grandfathered, 0 new violations)`,
);
