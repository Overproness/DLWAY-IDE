#!/usr/bin/env node
// Runs the web repository's own tests for the libraries the desktop vendors against the desktop's Studio code
// (docs/mvs/40-quality-and-release.md §1, docs/native-port/16 step 6): scripts/studio-test.config.mjs. A test that
// fails for a known reason (its module is not vendored, it needs the browser or the web's server, or the desktop
// changes that behaviour on purpose) is listed in scripts/studio-test-known-failures.json; any other failure fails
// this script, and a listed test that passes again is reported so it can be taken off the list.
//
//   npm run studio:test            (the web repository next to this one, or DLWAY_WEB_DIR)
//   npm run studio:test -- --write (rewrite the list from this run: only after reading every new failure)
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const KNOWN = join(ROOT, 'scripts', 'studio-test-known-failures.json');
const report = join(tmpdir(), `dlway-studio-test-${process.pid}.json`);
const write = process.argv.includes('--write');

const web = process.env.DLWAY_WEB_DIR || join(ROOT, '..', 'DLWAY');
const run = spawnSync(process.execPath, [join(ROOT, 'node_modules', 'vitest', 'vitest.mjs'), 'run', '--config', join(ROOT, 'scripts', 'studio-test.config.mjs'), '--reporter=json', `--outputFile=${report}`], {
    // The tests read their fixtures and public/ relative to the working folder.
    cwd: web,
    stdio: ['ignore', 'ignore', 'inherit'],
    env: process.env,
});
if (!existsSync(report)) {
    console.error(`studio:test: vitest wrote no report (exit ${run.status}).`);
    process.exit(1);
}
const result = JSON.parse(readFileSync(report, 'utf8'));
rmSync(report, { force: true });

const name = (file) => relative(web, file).split('\\').join('/');
/** "<file>" for a file that did not load, "<file> > <test>" for a failing test. */
const failures = new Set();
let passed = 0;
for (const file of result.testResults ?? []) {
    const tests = file.assertionResults ?? [];
    if (tests.length === 0 && file.status === 'failed') failures.add(name(file.name));
    for (const test of tests) {
        if (test.status === 'passed') passed += 1;
        else if (test.status === 'failed') failures.add(`${name(file.name)} > ${test.fullName}`);
    }
}

// { reasons: { id: sentence }, failures: { "<file>" or "<file> > <test>": reason id } }
const known = existsSync(KNOWN) ? JSON.parse(readFileSync(KNOWN, 'utf8')) : { reasons: {}, failures: {} };
const knownFailures = Array.isArray(known.failures) ? Object.fromEntries(known.failures.map((f) => [f, 'unsorted'])) : (known.failures ?? {});
const listed = new Set(Object.keys(knownFailures));
const fresh = [...failures].filter((f) => !listed.has(f) && !listed.has(f.split(' > ')[0]));
const fixed = [...listed].filter((f) => !failures.has(f) && ![...failures].some((x) => x.startsWith(`${f} > `)));

console.log(`studio:test: ${result.numTotalTestSuites ?? '?'} suites, ${passed} tests passed, ${failures.size} failures (${failures.size - fresh.length} known)`);
// The tests are the web repository's as they are now; the code is the copy made by the last studio:sync.
try {
    const vendored = JSON.parse(readFileSync(join(ROOT, 'src', 'studio', 'VENDOR.json'), 'utf8')).web?.commit ?? '';
    const head = spawnSync('git', ['-C', web, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
    const changed = spawnSync('git', ['-C', web, 'status', '--porcelain', '--', '__tests__', 'lib', 'components'], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean).length;
    if (head && vendored && head !== vendored) console.log(`studio:test: note: the web repository is at ${head.slice(0, 8)}, the vendored code at ${vendored.slice(0, 8)}; a failure may be that difference.`);
    if (changed > 0) console.log(`studio:test: note: ${changed} test or source paths in the web repository have changes not yet vendored or committed.`);
} catch {
    /* no git: nothing to compare */
}
if (write) {
    // A failure keeps the reason it had; a new one is "unsorted" until someone says why.
    const next = Object.fromEntries([...failures].sort().map((f) => [f, knownFailures[f] ?? knownFailures[f.split(' > ')[0]] ?? 'unsorted']));
    writeFileSync(KNOWN, `${JSON.stringify({ reasons: known.reasons ?? {}, failures: next }, null, 1)}\n`);
    console.log(`studio:test: wrote ${failures.size} failures to ${relative(ROOT, KNOWN)}`);
    process.exit(0);
}
if (fixed.length > 0) console.log(`studio:test: passing again, take off the list:\n  ${fixed.join('\n  ')}`);
if (fresh.length > 0) {
    console.error(`studio:test: FAIL, new failures:\n  ${fresh.join('\n  ')}`);
    process.exit(1);
}
