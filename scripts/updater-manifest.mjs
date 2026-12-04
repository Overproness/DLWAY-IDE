#!/usr/bin/env node
// Writes latest.json, the file installed copies of DLWAY read to learn that there is a newer version
// (tauri.conf.json, plugins.updater.endpoints). The release workflow attaches it to the GitHub release next to the
// installer and its signature.
//
//   node scripts/updater-manifest.mjs <owner/repository> <tag> [bundle folder]
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [repository, tag, bundle = 'src-tauri/target/release/bundle'] = process.argv.slice(2);
if (!repository || !tag) throw new Error('usage: node scripts/updater-manifest.mjs <owner/repository> <tag> [bundle folder]');

const version = tag.replace(/^v/, '');
const folder = join(bundle, 'nsis');
const installers = readdirSync(folder).filter((name) => name.includes(`_${version}_`) && name.endsWith('-setup.exe'));
if (installers.length !== 1) throw new Error(`Expected one installer of version ${version} in ${folder}, found ${installers.length}.`);

const [installer] = installers;
// The signature is the text of the .sig file the build writes when it has the private key.
const signature = readFileSync(join(folder, `${installer}.sig`), 'utf8').trim();

const manifest = {
    version,
    pub_date: new Date().toISOString(),
    platforms: {
        'windows-x86_64': { signature, url: `https://github.com/${repository}/releases/download/${tag}/${installer}` },
    },
};
const out = join(bundle, 'latest.json');
writeFileSync(out, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`${out}: version ${version}, ${manifest.platforms['windows-x86_64'].url}`);
