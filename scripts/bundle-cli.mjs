#!/usr/bin/env node
// Puts the `dlway` command line (src-tauri/src/bin/dlway_cli.rs) into src-tauri/binaries/cli/, which the installer takes
// as a resource; the IDE's terminals have it as `dlway`.
//
// `tauri build` runs this between compiling and bundling (beforeBundleCommand in src-tauri/tauri.release.conf.json).
// Its cargo run builds every program in Cargo.toml (--bins), the command line too, so it comes from the same compile as
// the app. Building it in a cargo run of its own first made cargo compile the whole library twice: the Tauri CLI sets
// TAURI_CONFIG for its run, and a new file under binaries/ makes the build script run again.
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
if (!/^name = "dlway-cli"\s*$/m.test(readFileSync(join(root, 'src-tauri', 'Cargo.toml'), 'utf8'))) {
    console.log('[bundle-cli] src-tauri/Cargo.toml declares no dlway-cli binary: nothing to copy.');
    process.exit(0);
}

const exe = (name) => (process.platform === 'win32' ? `${name}.exe` : name);
const target = process.env.CARGO_TARGET_DIR ? resolve(process.env.CARGO_TARGET_DIR) : join(root, 'src-tauri', 'target');
const profile = process.env.TAURI_ENV_DEBUG === 'true' ? 'debug' : 'release';
const triple = process.env.TAURI_ENV_TARGET_TRIPLE;
// `tauri build --target <triple>` builds into target/<triple>/<profile>.
const folder = [triple && join(target, triple, profile), join(target, profile)].filter(Boolean).find((f) => existsSync(join(f, exe('dlway-cli'))));
if (!folder) {
    console.error(`[bundle-cli] ${exe('dlway-cli')} was not built by this tauri build.`);
    process.exit(1);
}

// A copy left from an earlier build would go into the installer unnoticed: it must be about as new as the app.
const cli = join(folder, exe('dlway-cli'));
const app = join(folder, exe('dlway'));
if (existsSync(app) && statSync(cli).mtimeMs < statSync(app).mtimeMs - 15 * 60 * 1000) {
    console.error(`[bundle-cli] ${cli} is older than ${app}: it was not built in this run.`);
    process.exit(1);
}

const out = join(root, 'src-tauri', 'binaries', 'cli');
mkdirSync(out, { recursive: true });
copyFileSync(cli, join(out, exe('dlway-cli')));
console.log(`[bundle-cli] ${cli} -> src-tauri/binaries/cli/`);
