#!/usr/bin/env node
// Shows why a CI step failed as error annotations on the run, which can be read without access to the job's log:
// the lines of a captured log that look like errors, then its last lines.
//
//   node scripts/ci-annotate.mjs <log file> [title]
import { existsSync, readFileSync } from 'node:fs';

const [file, title = 'Build failed'] = process.argv.slice(2);
if (!file || !existsSync(file)) {
    console.log(`::error title=${title}::No log was captured.`);
    process.exit(0);
}
// Colour codes would use up the annotation's length.
const lines = readFileSync(file, 'utf8').replace(/\u001b\[[0-9;]*m/g, '').split(/\r?\n/).filter((l) => l.trim());
const escape = (text) => text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const emit = (name, chunk) => chunk.length && console.log(`::error title=${name}::${escape(chunk.join('\n').slice(0, 3800))}`);

const errors = [];
for (let i = 0; i < lines.length && errors.length < 60; i++) {
    if (/(^|\W)(error(\[E\d+\])?:|error TS\d+|FAILED|panicked at|✗|×|ERR!|WARN:)/.test(lines[i]) && !/warning/.test(lines[i])) errors.push(...lines.slice(i, i + 4));
}
emit(`${title}: errors`, errors.slice(0, 40));
emit(`${title}: more errors`, errors.slice(40, 80));
emit(`${title}: end of log`, lines.slice(-40));
