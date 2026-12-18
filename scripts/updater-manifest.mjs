#!/usr/bin/env node
// Writes latest.json, the file installed copies of DLWAY read to learn that there is a newer version
// (tauri.conf.json, plugins.updater.endpoints). The release workflow attaches it to the GitHub release next to the
// installers and their signatures.
//
//   node scripts/updater-manifest.mjs <owner/repository> <tag> [bundle folder] [--merge <latest.json>]
//
// It lists every platform whose installer the bundle folder holds: the NSIS installer (windows-x86_64), the packed .app
// for each kind of Mac (darwin-aarch64, darwin-x86_64) and, for Linux, one entry per kind of package. The updater looks
// for "<os>-<arch>-<how this copy was installed>" first and "<os>-<arch>" after it, so a copy installed from the .rpm
// must find linux-x86_64-rpm: given only linux-x86_64 (the AppImage) it downloaded the AppImage and refused to install
// it ("invalid updater binary format"). linux-x86_64 stays the AppImage, for copies too old to say how they were
// installed. Only files of this version count, so an old installer left in the folder cannot be named. With --merge, the platforms of an existing latest.json of the same version are
// kept, so the Linux build adds itself to what the Windows build wrote.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const mergeAt = args.indexOf("--merge");
const merge = mergeAt >= 0 ? args[mergeAt + 1] : null;
const positional =
  mergeAt >= 0
    ? args.filter((_, i) => i !== mergeAt && i !== mergeAt + 1)
    : args;
const [repository, tag, bundle = "src-tauri/target/release/bundle"] =
  positional;
if (!repository || !tag)
  throw new Error(
    "usage: node scripts/updater-manifest.mjs <owner/repository> <tag> [bundle folder] [--merge <latest.json>]",
  );

const version = tag.replace(/^v/, "");
const KINDS = [
  {
    platform: "windows-x86_64",
    folder: "nsis",
    matches: (name) => name.endsWith("-setup.exe"),
  },
  {
    platform: "linux-x86_64",
    folder: "appimage",
    matches: (name) => name.endsWith(".AppImage"),
  },
  {
    platform: "linux-x86_64-appimage",
    folder: "appimage",
    matches: (name) => name.endsWith(".AppImage"),
  },
  {
    platform: "linux-x86_64-deb",
    folder: "deb",
    matches: (name) => name.endsWith("_amd64.deb"),
  },
  {
    platform: "linux-x86_64-rpm",
    folder: "rpm",
    matches: (name) => name.endsWith(".x86_64.rpm"),
  },
  // macOS updates itself from the packed .app, not the .dmg.
  {
    platform: "darwin-aarch64",
    folder: "macos",
    matches: (name) => name.endsWith("_aarch64.app.tar.gz"),
  },
  {
    platform: "darwin-x86_64",
    folder: "macos",
    matches: (name) => name.endsWith("_x64.app.tar.gz"),
  },
];

const platforms = {};
if (merge) {
  const existing = JSON.parse(readFileSync(merge, "utf8"));
  if (existing.version !== version)
    throw new Error(
      `${merge} is for version ${existing.version}, not ${version}.`,
    );
  Object.assign(platforms, existing.platforms ?? {});
}
for (const kind of KINDS) {
  const folder = join(bundle, kind.folder);
  if (!existsSync(folder)) continue;
  const found = readdirSync(folder).filter(
    // DLWAY_1.2.3_amd64.deb, DLWAY_1.2.3_x64-setup.exe …; the .rpm is DLWAY-1.2.3-1.x86_64.rpm.
    (name) => (name.includes(`_${version}_`) || name.includes(`-${version}-`)) && kind.matches(name),
  );
  if (found.length === 0) continue;
  if (found.length > 1)
    throw new Error(
      `Expected one ${kind.platform} installer of version ${version} in ${folder}, found ${found.length}.`,
    );
  const [installer] = found;
  // The signature is the text of the .sig file the build writes when it has the private key.
  const signature = readFileSync(
    join(folder, `${installer}.sig`),
    "utf8",
  ).trim();
  platforms[kind.platform] = {
    signature,
    url: `https://github.com/${repository}/releases/download/${tag}/${encodeURIComponent(installer)}`,
  };
}
if (Object.keys(platforms).length === 0)
  throw new Error(`No installer of version ${version} in ${bundle}.`);

const manifest = { version, pub_date: new Date().toISOString(), platforms };
const out = join(bundle, "latest.json");
writeFileSync(out, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`${out}: version ${version}, ${Object.keys(platforms).join(", ")}`);
