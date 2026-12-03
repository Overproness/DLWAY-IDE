#!/usr/bin/env node
/**
 * Pre-build hook: freeze sidecar binaries into src-tauri/binaries/ before
 * `tauri build` so the MSI/NSIS installer ships them without Python or a
 * separate cargo build on the user's machine.
 *
 *   browser-agent.exe  — invisible_playwright (PyInstaller)
 *   claurst.exe        — optional GPL agent backend (cargo release), with its licence and source
 *
 * Also puts the licence texts into src-tauri/bundles/licenses/, so the installer carries them.
 *
 * Runs directly under Node >=23.6 (native TypeScript type stripping).
 */
import { execSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { platform } from 'node:os';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const binariesDir = join(root, 'src-tauri', 'binaries');
const sidecarOut = join(binariesDir, 'browser-agent.exe');
const claurstOut = join(binariesDir, 'claurst.exe');
const ipDir = join(root, 'invisible_playwright');
const claurstDir = join(root, 'claurst', 'src-rust');

function runPs1(script: string): void {
    execSync(`powershell -ExecutionPolicy Bypass -File ${script}`, {
        cwd: root,
        stdio: 'inherit',
    });
}

function fetchBundledRipgrep(): void {
    const rgBin = join(root, 'src-tauri', 'bundles', 'ripgrep', platform() === 'win32' ? 'rg.exe' : 'rg');
    if (existsSync(rgBin) && !process.env.FORCE_BUNDLE_FETCH) {
        console.log('[prebuild] ripgrep bundle present — skip (FORCE_BUNDLE_FETCH=1 to re-fetch).');
        return;
    }
    console.log('[prebuild] Fetching bundled ripgrep …');
    try {
        execSync('node scripts/fetch-ripgrep.ts', { cwd: root, stdio: 'inherit' });
    } catch (e) {
        console.warn('[prebuild] fetch-ripgrep.ts failed (non-fatal for dev):', (e as Error)?.message ?? e);
    }
    if (!existsSync(rgBin)) {
        console.warn('[prebuild] ripgrep not ready — run node scripts/fetch-ripgrep.ts');
    } else {
        console.log('[prebuild] OK — ripgrep bundle ready.');
    }
}

function fetchLspBundles(): void {
    const tsLspLeaf = platform() === 'win32' ? 'typescript-language-server.cmd' : 'typescript-language-server';
    const tsLsp = join(binariesDir, 'lsp', 'typescript-language-server', tsLspLeaf);
    if (existsSync(tsLsp) && !process.env.FORCE_LSP_FETCH) {
        console.log('[prebuild] LSP bundle present — skip (FORCE_LSP_FETCH=1 to re-fetch).');
        return;
    }
    console.log('[prebuild] Fetching language server bundles …');
    try {
        execSync('node scripts/fetch-lsp-binaries.ts', { cwd: root, stdio: 'inherit' });
    } catch (e) {
        console.warn('[prebuild] fetch-lsp-binaries.ts failed (non-fatal for dev):', (e as Error)?.message ?? e);
    }
    if (!existsSync(tsLsp)) {
        console.warn('[prebuild] typescript-language-server missing — run node scripts/fetch-lsp-binaries.ts manually.');
    } else {
        console.log('[prebuild] OK — LSP bundles ready.');
    }
}

/** The installer takes everything under src-tauri/bundles/. */
function copyLicenceTexts(): void {
    const out = join(root, 'src-tauri', 'bundles', 'licenses');
    mkdirSync(out, { recursive: true });
    for (const [from, to] of [
        ['LICENSE.md', 'LICENSE.md'],
        [join('ee', 'LICENSE.md'), 'LICENSE-ENTERPRISE.md'],
        ['LICENSE-UPSTREAM-MIT.txt', 'LICENSE-UPSTREAM-MIT.txt'],
        ['THIRD_PARTY_NOTICES.md', 'THIRD_PARTY_NOTICES.md'],
    ]) {
        copyFileSync(join(root, from), join(out, to));
    }
    console.log('[prebuild] OK — licence texts copied for the installer.');
}

copyLicenceTexts();
fetchBundledRipgrep();
fetchLspBundles();

if (platform() !== 'win32') {
    console.log('[prebuild] Non-Windows: ripgrep + LSP bundles handled above; Windows-only sidecar freeze (browser-agent/claurst/portable-git) skipped.');
    process.exit(0);
}

// ── invisible_playwright → browser-agent.exe ────────────────────────────────
if (existsSync(sidecarOut) && !process.env.FORCE_SIDECAR_REBUILD) {
    console.log('[prebuild] browser-agent.exe present — skip (FORCE_SIDECAR_REBUILD=1 to rebuild).');
} else if (!existsSync(ipDir)) {
    console.warn('[prebuild] invisible_playwright/ missing — browser will need Python at runtime.');
} else {
    console.log('[prebuild] Freezing invisible_playwright -> browser-agent.exe …');
    runPs1('scripts/build-sidecar.ps1');
    if (!existsSync(sidecarOut)) {
        console.error('[prebuild] browser-agent.exe not produced. pip install -e invisible_playwright pyinstaller playwright');
        process.exit(1);
    }
    console.log('[prebuild] OK — browser-agent.exe ready.');
}

// ── claurst → claurst.exe + licence and source ─────────────────────────────
// GPL-3.0: the exe goes out only with the source it was built from. So it is built every time
// (cargo does nothing when nothing changed), and an exe left from before is never shipped.
const claurstLegal = join(binariesDir, 'claurst-legal');
if (!existsSync(claurstDir)) {
    console.warn('[prebuild] claurst/src-rust missing — claurst is left out of the installer.');
    rmSync(claurstOut, { force: true });
    rmSync(claurstLegal, { recursive: true, force: true });
} else {
    console.log('[prebuild] Building claurst -> claurst.exe …');
    runPs1('scripts/build-claurst.ps1');
    if (!existsSync(claurstOut) || !existsSync(join(claurstLegal, 'claurst-source.tar.gz'))) {
        console.error('[prebuild] claurst.exe or its source archive was not produced.');
        process.exit(1);
    }
    console.log('[prebuild] OK — claurst.exe, licence and source ready.');
}

// ── Git is not shipped (DLWAY downloads it on first start) ──────────────────
// An older checkout may still hold a copy, and the installer takes everything under bundles/.
rmSync(join(root, 'src-tauri', 'bundles', 'portable-git'), { recursive: true, force: true });

// ── Hermes skills bundle for the installer ─────────────────────────────────
if (existsSync(join(root, 'hermes-agent')) && !existsSync(join(root, 'src-tauri', 'bundles', 'hermes-skills', 'skills'))) {
    try {
        runPs1('scripts/fetch-bundles.ps1');
    } catch (e) {
        console.warn('[prebuild] fetch-bundles.ps1 failed (non-fatal for dev):', (e as Error)?.message ?? e);
    }
}

console.log('[prebuild] Sidecar binaries ready for bundle.');
