#!/usr/bin/env node
// Writes latest.json, the file installed copies of DLWAY read to learn that there is a newer version
// (tauri.conf.json, plugins.updater.endpoints). The release workflow attaches it to the GitHub release next to the
// installers and their signatures.
//
//   node scripts/updater-manifest.mjs <owner/repository> <tag> [bundle folder] [--merge <latest.json>]
//
// It lists every platform whose installer the bundle folder holds: the NSIS installer (windows-x86_64) and, for Linux,
// the AppImage, .deb and .rpm. An installed copy looks for "<os>-<arch>-<its package type>" first and then for
// "<os>-<arch>" (tauri-plugin-updater), so a copy installed from the .deb gets the next .deb (installed with pkexec or
// sudo, which asks for the password), and the plain linux-x86_64 names the AppImage, which replaces itself. With --merge,
// the platforms of an existing latest.json of the same version are kept, so the Linux build adds itself to what the
// Windows build wrote.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const mergeAt = args.indexOf('--merge');
const merge = mergeAt >= 0 ? args[mergeAt + 1] : null;
const positional = mergeAt >= 0 ? args.filter((_, i) => i !== mergeAt && i !== mergeAt + 1) : args;
const [repository, tag, bundle = 'src-tauri/target/release/bundle'] = positional;
if (!repository || !tag) throw new Error('usage: node scripts/updater-manifest.mjs <owner/repository> <tag> [bundle folder] [--merge <latest.json>]');

const version = tag.replace(/^v/, '');
const KINDS = [
    { platforms: ['windows-x86_64'], folder: 'nsis', matches: (name) => name.includes(`_${version}_`) && name.endsWith('-setup.exe') },
    { platforms: ['linux-x86_64-appimage', 'linux-x86_64'], folder: 'appimage', matches: (name) => name.includes(`_${version}_`) && name.endsWith('.AppImage') },
    { platforms: ['linux-x86_64-deb'], folder: 'deb', matches: (name) => name.includes(`_${version}_`) && name.endsWith('.deb') },
    // The .rpm is named DLWAY-<version>-<release>.<arch>.rpm.
    { platforms: ['linux-x86_64-rpm'], folder: 'rpm', matches: (name) => (name.includes(`-${version}-`) || name.includes(`_${version}_`)) && name.endsWith('.rpm') },
];

const platforms = {};
if (merge) {
    const existing = JSON.parse(readFileSync(merge, 'utf8'));
    if (existing.version !== version) throw new Error(`${merge} is for version ${existing.version}, not ${version}.`);
    Object.assign(platforms, existing.platforms ?? {});
}
for (const kind of KINDS) {
    const folder = join(bundle, kind.folder);
    if (!existsSync(folder)) continue;
    const found = readdirSync(folder).filter(kind.matches);
    if (found.length === 0) continue;
    if (found.length > 1) throw new Error(`Expected one ${kind.folder} package of version ${version} in ${folder}, found ${found.length}.`);
    const [installer] = found;
    // The signature is the text of the .sig file the build writes when it has the private key.
    const signature = readFileSync(join(folder, `${installer}.sig`), 'utf8').trim();
    for (const platform of kind.platforms) {
        platforms[platform] = { signature, url: `https://github.com/${repository}/releases/download/${tag}/${encodeURIComponent(installer)}` };
    }
}
if (Object.keys(platforms).length === 0) throw new Error(`No installer of version ${version} in ${bundle}.`);

const manifest = { version, pub_date: new Date().toISOString(), platforms };
const out = join(bundle, 'latest.json');
writeFileSync(out, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`${out}: version ${version}, ${Object.keys(platforms).join(', ')}`);
