#!/usr/bin/env node
// Type-checks the Studio (vendored web code, overrides, desktop code) and fails on any error that is not a known one
// in the vendored web code (docs/native-port/16 step 6). Known errors are the web's to fix: they are listed here by
// file and error code so a new one, anywhere, still fails.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
/** [vendored file, TypeScript error code]: the web compiles these with settings the desktop does not share. */
const KNOWN = [['src/studio/vendor/lib/research/execution/browser.ts', 'TS18048']];

const run = spawnSync(process.execPath, ['--stack-size=10000', 'node_modules/typescript/bin/tsc', '-p', 'src/studio/tsconfig.json'], { cwd: ROOT, encoding: 'utf8' });
const lines = `${run.stdout}${run.stderr}`.split(/\r?\n/).filter((line) => /error TS\d+/.test(line));
const known = (line) => KNOWN.some(([file, code]) => line.replace(/\\/g, '/').startsWith(file) && line.includes(`error ${code}:`));
const unexpected = lines.filter((line) => !known(line));
for (const line of lines) console.log(`${known(line) ? '(known) ' : ''}${line}`);
if (unexpected.length) {
    console.error(`studio:typecheck: ${unexpected.length} error(s) beyond the known ones.`);
    process.exit(1);
}
console.log(`studio:typecheck OK (${lines.length} known error(s) in vendored web code).`);
