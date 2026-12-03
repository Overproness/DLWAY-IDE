#!/usr/bin/env node
// What GPL-3.0 requires to go out with claurst.exe: the licence text and the matching source.
//
//   node scripts/package-claurst-source.mjs
//       -> src-tauri/binaries/claurst-legal/ (goes into the installer): the licence, claurst's own
//          source, and where the complete source is.
//   node scripts/package-claurst-source.mjs --complete <file.tar.gz>
//       -> claurst's source with every library compiled into it (published next to the installer).
//
// Run it right after building claurst, so that the source is the one the exe was built from.
import { execFileSync } from 'node:child_process';
import { appendFileSync, copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const claurst = join(root, 'claurst', 'src-rust');
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const complete = process.argv.indexOf('--complete');
const completeOut = complete > -1 ? resolve(process.argv[complete + 1]) : null;
const completeName = `claurst-complete-source-${version}.tar.gz`;

const buildNotes = `claurst, as shipped with DLWAY ${version}.

Licence: GNU General Public License, version 3 or later (COPYING).

To build claurst.exe (Windows, stable Rust with the MSVC tools):

    cargo build --release --locked --bin claurst

The versions of all libraries are fixed in Cargo.lock.
`;

/** Copies claurst's source, without its build output, to \`<stage>/claurst-source\`. */
function stageSource(stage) {
    const target = join(stage, 'claurst-source');
    cpSync(claurst, target, {
        recursive: true,
        filter: (from) => !from.slice(claurst.length).split(sep).includes('target'),
    });
    writeFileSync(join(target, 'BUILD.txt'), buildNotes);
    return target;
}

/** Writes \`<stage>/claurst-source\` as a .tar.gz. Relative names: GNU tar reads "C:" as a host. */
function pack(stage, destination) {
    execFileSync('tar', ['-czf', 'out.tar.gz', 'claurst-source'], { cwd: stage, stdio: 'inherit' });
    mkdirSync(dirname(destination), { recursive: true });
    rmSync(destination, { force: true });
    try {
        renameSync(join(stage, 'out.tar.gz'), destination);
    } catch {
        copyFileSync(join(stage, 'out.tar.gz'), destination); // another drive
    }
}

const stage = mkdtempSync(join(tmpdir(), 'dlway-claurst-'));
try {
    const source = stageSource(stage);
    if (completeOut) {
        const config = execFileSync('cargo', ['vendor', '--locked', '--versioned-dirs', 'vendor'], { cwd: source, maxBuffer: 1 << 24 });
        mkdirSync(join(source, '.cargo'), { recursive: true });
        // Makes the build use the libraries in vendor/ instead of downloading them.
        appendFileSync(join(source, '.cargo', 'config.toml'), config);
        pack(stage, completeOut);
        console.log(`claurst complete source -> ${completeOut}`);
    } else {
        const legal = join(root, 'src-tauri', 'binaries', 'claurst-legal');
        rmSync(legal, { recursive: true, force: true });
        mkdirSync(legal, { recursive: true });
        copyFileSync(join(claurst, 'COPYING'), join(legal, 'COPYING.txt'));
        pack(stage, join(legal, 'claurst-source.tar.gz'));
        writeFileSync(join(legal, 'SOURCE.txt'), `claurst.exe, installed with DLWAY, is claurst: free software under the GNU General Public
License, version 3 or later (COPYING.txt in this folder). You may use, change and share it under
those terms; DLWAY's own licences do not limit them.

claurst's source, as built, is ${basename('claurst-source.tar.gz')} in this folder.
The complete source, with every library compiled into claurst.exe, is the file
${completeName}, published with the DLWAY ${version} release that carries the installer:
https://github.com/Overproness/DLWAY-IDE/releases
If you cannot get it there, write to info@dlway.org.
`);
        console.log(`claurst licence and source -> ${legal}`);
    }
} finally {
    rmSync(stage, { recursive: true, force: true });
}
