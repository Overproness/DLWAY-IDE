#!/usr/bin/env node
// Signs the installers that installed copies of DLWAY download to update themselves, writing <installer>.sig next to
// each, and checks every signature against the public key in src-tauri/tauri.conf.json (plugins.updater.pubkey). An
// update signed with any other key is refused by the app, so a release whose signature does not check out stops here.
//
//   node scripts/sign-installers.mjs [version] [bundle folder]   the NSIS installer (Windows); the AppImage, .deb, .rpm (Linux)
//   node scripts/sign-installers.mjs --probe                    signs a small test file: is the key right, is the password?
//   node scripts/sign-installers.mjs --verify <file>            checks <file>.sig only, e.g. of a downloaded installer
//
// The version defaults to package.json's; the bundle folder to src-tauri/target/release/bundle.
// The key comes from TAURI_SIGNING_PRIVATE_KEY (the key's text or the path of the key file), its password from
// TAURI_SIGNING_PRIVATE_KEY_PASSWORD (unset when the key has none).
//
// Why not let `tauri build` sign ("createUpdaterArtifacts")? Given a key without a password and no password variable it
// stops and waits for one to be typed, and Windows cannot hold an empty environment variable. So the release builds
// turn createUpdaterArtifacts off (src-tauri/tauri.release.conf.json, used by scripts/release.ps1 and
// .github/workflows/release.yml) and sign here, where an empty password can be passed. The result is the same .sig file.
import { execFileSync } from 'node:child_process';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const tauriCli = join(root, 'node_modules', '@tauri-apps', 'cli', 'tauri.js');
const conf = JSON.parse(readFileSync(join(root, 'src-tauri', 'tauri.conf.json'), 'utf8'));
const pubkey = conf.plugins?.updater?.pubkey;
if (!pubkey) throw new Error('src-tauri/tauri.conf.json has no plugins.updater.pubkey.');

const key = process.env.TAURI_SIGNING_PRIVATE_KEY;
const password = process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ?? '';

/** Writes `${file}.sig` with the Tauri CLI. The key and password go as arguments, never read from the environment. */
function sign(file) {
    if (!key) {
        console.error('Set TAURI_SIGNING_PRIVATE_KEY to the path of the updater key file (or its text), e.g. %USERPROFILE%\\.tauri\\dlway.key.');
        process.exit(1);
    }
    const env = { ...process.env };
    delete env.TAURI_SIGNING_PRIVATE_KEY;
    delete env.TAURI_SIGNING_PRIVATE_KEY_PATH;
    delete env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD;
    const keyArgs = existsSync(key) ? ['--private-key-path', key] : ['--private-key', key];
    rmSync(`${file}.sig`, { force: true });
    try {
        execFileSync(process.execPath, [tauriCli, 'signer', 'sign', ...keyArgs, `--password=${password}`, file], {
            env,
            stdio: ['ignore', 'ignore', 'pipe'],
        });
    } catch (error) {
        const detail = String(error.stderr ?? error.message).trim();
        throw new Error(
            `Signing ${file} failed: ${detail}\n` +
                'If the key has a password, set TAURI_SIGNING_PRIVATE_KEY_PASSWORD to it; if it has none, leave that variable unset.',
        );
    }
    if (!existsSync(`${file}.sig`)) throw new Error(`Signing ${file} wrote no ${file}.sig.`);
}

/** Lines of a base64-encoded minisign text (the pubkey in tauri.conf.json, a .sig file). */
const decodeLines = (base64) => Buffer.from(base64.trim(), 'base64').toString('utf8').trim().split(/\r?\n/);

/** Checks `${file}.sig` the way the updater does (minisign, Ed25519): right key, file unchanged, comment untouched. */
function check(file) {
    const publicKey = Buffer.from(decodeLines(pubkey)[1], 'base64'); // "Ed", key id (8), key (32)
    const [, sigLine, trustedLine, globalLine] = decodeLines(readFileSync(`${file}.sig`, 'utf8'));
    const signature = Buffer.from(sigLine, 'base64'); // "ED" or "Ed", key id (8), signature (64)
    if (!signature.subarray(2, 10).equals(publicKey.subarray(2, 10))) {
        // minisign prints key ids as a little-endian number (the comment line of dlway.key.pub).
        const id = (bytes) => Buffer.from(bytes.subarray(2, 10)).reverse().toString('hex').toUpperCase();
        throw new Error(
            `${file} was signed with key ${id(signature)}, but tauri.conf.json holds the public half of key ${id(publicKey)}. ` +
                'Installed copies would refuse this update.',
        );
    }
    const ed25519 = createPublicKey({
        key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), publicKey.subarray(10, 42)]),
        format: 'der',
        type: 'spki',
    });
    const contents = readFileSync(file);
    // "ED": the signature is over the file's BLAKE2b-512 hash (what the Tauri CLI writes); "Ed": over the file itself.
    const message = signature.subarray(0, 2).toString() === 'ED' ? createHash('blake2b512').update(contents).digest() : contents;
    const trusted = Buffer.from(trustedLine.replace(/^trusted comment: /, ''), 'utf8');
    if (!verify(null, message, ed25519, signature.subarray(10, 74)) || !verify(null, Buffer.concat([signature.subarray(10, 74), trusted]), ed25519, Buffer.from(globalLine, 'base64'))) {
        throw new Error(`The signature of ${file} does not check out against the public key in tauri.conf.json.`);
    }
}

const verifyAt = process.argv.indexOf('--verify');
if (verifyAt > -1) {
    const file = process.argv[verifyAt + 1];
    check(file);
    console.log(`${file}.sig checks out against the public key in tauri.conf.json.`);
    process.exit(0);
}

if (process.argv.includes('--probe')) {
    const folder = mkdtempSync(join(tmpdir(), 'dlway-sign-'));
    try {
        const file = join(folder, 'probe.txt');
        writeFileSync(file, `DLWAY signing probe ${new Date().toISOString()}\n`);
        sign(file);
        check(file);
        console.log('The updater key signs, and its signatures match the public key in tauri.conf.json.');
    } finally {
        rmSync(folder, { recursive: true, force: true });
    }
    process.exit(0);
}

const [versionArg, bundleArg] = process.argv.slice(2);
const version = (versionArg ?? JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version).replace(/^v/, '');
const bundle = bundleArg ?? join(root, 'src-tauri', 'target', 'release', 'bundle');
const KINDS = [
    { folder: 'nsis', matches: (name) => name.includes(`_${version}_`) && name.endsWith('-setup.exe') },
    { folder: 'appimage', matches: (name) => name.includes(`_${version}_`) && name.endsWith('.AppImage') },
    { folder: 'deb', matches: (name) => name.includes(`_${version}_`) && name.endsWith('.deb') },
    // The .rpm is named DLWAY-<version>-<release>.<arch>.rpm.
    { folder: 'rpm', matches: (name) => (name.includes(`-${version}-`) || name.includes(`_${version}_`)) && name.endsWith('.rpm') },
];

let signed = 0;
for (const kind of KINDS) {
    const folder = join(bundle, kind.folder);
    if (!existsSync(folder)) continue;
    for (const name of readdirSync(folder).filter(kind.matches)) {
        const file = join(folder, name);
        sign(file);
        check(file);
        console.log(`Signed ${file}`);
        signed += 1;
    }
}
if (signed === 0) throw new Error(`No installer of version ${version} in ${bundle} (nsis/*_${version}_*-setup.exe, appimage/*.AppImage, deb/*.deb, rpm/*.rpm).`);
