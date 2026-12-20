# Releasing DLWAY

How to publish a new version of the DLWAY desktop app so that people who already have it can update from inside the app. There are two ways to build a release:

- **On your own PC** ([below](#release-from-your-pc)). Costs no GitHub Actions minutes. Builds the Windows installer, and the Linux packages from WSL on the same PC ([below](#linux-packages-from-windows)).
- **On GitHub Actions** ([below](#release-with-github-actions)). Builds the Windows installer and the Linux AppImage, .deb and .rpm. Free while this repository is public; on a private repository it uses Actions minutes.

Nothing runs on GitHub when you push: every workflow here starts only when you start it, and Dependabot is switched off.

## How updates reach people

1. In the app, **Help > Check for Updates** downloads `latest.json` from `https://github.com/Overproness/DLWAY-IDE/releases/latest/download/latest.json`, the address in `plugins.updater.endpoints` of [tauri.conf.json](../src-tauri/tauri.conf.json).
2. If `latest.json` names a higher version, the app asks, downloads the installer it points to, and checks the installer's signature against the public key in `tauri.conf.json`.
3. It saves open files, installs over itself and restarts. Nobody reinstalls by hand. On Linux, a copy installed from the `.deb` or `.rpm` asks for the password first ([how Linux copies update](#how-linux-copies-update)).

So a release only reaches people when all of these hold:

| Rule | Why |
|---|---|
| The release is **published**: not a draft, not a pre-release, and marked **Latest** | `releases/latest` skips drafts and pre-releases |
| The repository is **public** | The app downloads without signing in to GitHub |
| The version is **higher** than the last one | The app only offers newer versions |
| The installer is signed with **the same key** as before | The app refuses any other signature |
| The files keep the names the build gave them | `latest.json` points at the installer by its exact name |
| `latest.json` lists the system the copy runs on | A release without the Linux files has no update for Linux copies |

The app checks only when someone clicks Check for Updates; it does not check on its own.

## The signing key

The updater's private key is `%USERPROFILE%\.tauri\dlway.key` on the release PC. It has no password, so the file itself is the secret.

- **Back it up** (password manager, USB stick). If it is lost, installed copies can never update again: everyone has to download and install the next version by hand, and you need a new key.
- **Never commit it** or paste it anywhere public. Anyone who has it can sign an "update" that every installed copy will accept.
- **To change keys** (lost or leaked): make a new one with `npx tauri signer generate -w %USERPROFILE%\.tauri\dlway-new.key`, put its public half (the `.pub` file's text) in `plugins.updater.pubkey`, and sign that one release with the **old** key. Installed copies accept it and from then on expect the new key. If the old key is lost, this is not possible.

`node scripts/sign-installers.mjs --probe` checks that the key on this PC matches `tauri.conf.json`.

## Version numbers

Versions are `major.minor.patch` (0.1.2, 0.2.0, 1.0.0). Each release must be higher than the one before, and a version is used once: never move or reuse a tag that has been published. The release script writes the version into `package.json`, `package-lock.json`, `src-tauri/Cargo.toml` and `src-tauri/Cargo.lock` and commits them (`node scripts/set-version.mjs 0.1.2` does the same by hand).

## Release from your PC

### Once

- Node and Rust, as for development.
- This repository and the web repository side by side (`DLWAY-IDE` and `DLWAY` in the same folder), with `npm install` done in both: the Studio's runtime files are copied from the web repository.
- The signing key at `%USERPROFILE%\.tauri\dlway.key`.
- Optional: GitHub CLI (`winget install --id GitHub.cli`, then in a new terminal `gh auth login`). With it the script also creates the release and uploads the files; without it you do that on github.com.

### Each release

1. Commit and push everything that should be in the release. The script refuses to release uncommitted changes, so the tag always matches the code in the installer.
2. Close what you can (browsers, other VS Code windows): the build needs a lot of memory.
3. Check that a release could start:

   ```
   npm run release -- -Check
   ```

   It should end with "Ready to release". Anything marked **FIX** says what to do.

4. Build it, choosing the new version:

   ```
   npm run release -- -Version 0.1.3 -LowMemory
   ```

   This takes 25–45 minutes. It sets and commits the version; runs the type check, the tests and `studio:check`; builds the installer; signs it and checks the signature; writes `latest.json` and packs claurst's source. Only once all of that has worked does it push the commit and the tag `v0.1.3`. If anything fails, nothing has been pushed: fix it and run the same command again.

   `-LowMemory` turns off link-time optimisation and compiles one thing at a time. Without it this PC has run out of memory ("The paging file is too small"). The first build after turning it on or off recompiles everything, which takes longer.

5. Publish the release.

   **Without GitHub CLI**, the script opens `https://github.com/Overproness/DLWAY-IDE/releases/new?tag=v0.1.3…` and the folder with the files. On that page:

   1. Check that the tag is `v0.1.3` and the title is `DLWAY 0.1.3`. Write the notes, or press "Generate release notes". Say that Windows shows a SmartScreen warning on first install (More info > Run anyway), because the installer is not code-signed.
   2. Drag in the four files from `src-tauri\target\release\bundle\`, and wait until all four have finished uploading:
      - `nsis\DLWAY_0.1.3_x64-setup.exe`, the installer
      - `nsis\DLWAY_0.1.3_x64-setup.exe.sig`, its signature
      - `latest.json`, what installed copies read
      - `claurst-complete-source-0.1.3.tar.gz`, claurst's source, which its GPL licence requires next to the installer
   3. Leave "Set as a pre-release" unticked, tick "Set as the latest release", and press **Publish release**.

   **With GitHub CLI**, the script creates a draft release with the four files. Open it (the script prints the link), check it, and press Publish. Add `-Publish` to the command to skip the draft.

6. Check that it worked:
   - Open `https://github.com/Overproness/DLWAY-IDE/releases/latest/download/latest.json` in a private browser window. It should show the new version.
   - In an installed older version, Help > Check for Updates should offer it, install it and restart.

### Other ways to run the script

| Command | What it does |
|---|---|
| `npm run release -- -Check` | Only checks: tools, key, versions, tag, git state. Builds nothing |
| `npm run release -- -NoUpload -LowMemory` | Trial build of the current version. Commits, pushes and uploads nothing; uncommitted changes are allowed |
| `npm run release -- -Version 0.1.3 -LowMemory -SkipTests` | Leaves out the type check and tests (only when they have just passed on the same commit) |
| `npm run release -- -Version 0.1.3 -Publish` | With GitHub CLI: publishes straight away instead of making a draft |
| `npm run release -- -Version 0.1.3 -Cloud` | Has GitHub Actions build it instead ([below](#release-with-github-actions); needs GitHub CLI) |

### When something goes wrong

| Message | What to do |
|---|---|
| `N uncommitted change(s)` | Commit (or stash) them and push, then run again |
| `Tag v0.1.3 already exists on GitHub` | Use the next version. Only if nothing was ever published from that tag: `git push origin :refs/tags/v0.1.3` and `git tag -d v0.1.3` |
| `already has a release v0.1.3` | Use the next version, or delete that release on GitHub if it was never meant to be published |
| `The paging file is too small` (os error 1455) | Close other programs, and run with `-LowMemory` |
| `Copying the Studio runtime files from ..\DLWAY changed committed files` | The web repository has newer runtime files. Commit them (`git add -A`, `git commit`), push, run again |
| `The updater key did not sign` / `signed with key …, but tauri.conf.json holds …` | The key on this PC is not the one installed copies trust. Find the right `dlway.key` (see [the signing key](#the-signing-key)) |
| The script stopped after pushing the tag (upload failed) | Make the release by hand as in step 5: the files are all in `src-tauri\target\release\bundle\` |
| People see "The update did not work" | Check the `latest.json` link in step 6, and that the release is published, marked Latest and its files are not renamed |

## Linux packages from Windows

The Linux AppImage, `.deb` and `.rpm` can be built on a Windows PC, inside WSL. The easier way is [GitHub Actions](#release-with-github-actions), which builds them along with the Windows installer and costs nothing while this repository is public. Use WSL when Actions is not an option.

None of the Linux steps have been run yet, here or on GitHub. Expect the first build to need fixes. The open Linux work is in [06-linux.md](mvs/06-linux.md).

### Why WSL

Tauri builds Linux packages only on Linux, because it links the app against Linux's own libraries (GTK, WebKitGTK). Plain Windows cannot do this. WSL 2 runs a real Ubuntu inside Windows, which is enough. A Linux virtual machine or a spare Linux PC would also work.

### Which Linux systems one build reaches

You do not need Fedora to build for Fedora, or Mint to build for Mint. One build on Ubuntu makes all three packages, and the Tauri bundler writes the `.rpm` on Ubuntu itself. Linux distributions differ in two ways that matter here:

- **The package format.** `.deb` is for Ubuntu, Linux Mint, Pop!_OS, Debian, Zorin and elementary OS. `.rpm` is for Fedora. The **AppImage** runs on almost any distribution without installing, including Arch, Manjaro and openSUSE, because it carries its own copy of the libraries except one: glibc, the C library.
- **The glibc version.** The app runs only where glibc is **the same version as on the build machine, or newer**. So build on the oldest Ubuntu you want to support:

| Build on | glibc | The packages run on (64-bit PCs) |
|---|---|---|
| **Ubuntu 22.04** (recommended, and what the GitHub job uses) | 2.35 | Ubuntu 22.04 and newer, Linux Mint 21+, Pop!_OS 22.04+, Debian 12+, Fedora 36+, and rolling distributions (Arch, Manjaro, openSUSE Tumbleweed) |
| Ubuntu 24.04 (the WSL on the release PC today) | 2.39 | Ubuntu 24.04 and newer, Linux Mint 22+, Debian 13+, Fedora 40+, and rolling distributions. **Not** Ubuntu 22.04, Mint 21 or Debian 12 |

Not covered by these builds:

- **ARM Linux** (Raspberry Pi, ARM laptops): needs a build on an ARM64 Linux machine. GitHub's ARM runners (`ubuntu-22.04-arm`) are free on public repositories.
- **32-bit PCs**: Tauri does not support them.
- **macOS**: needs a Mac.

### Once: set up WSL for releases

1. In PowerShell, install Ubuntu 22.04 next to the Ubuntu you already have. They do not affect each other:

   ```
   wsl --install -d Ubuntu-22.04
   ```

   Choose a user name and password when it asks. Open it from the Start menu (**Ubuntu 22.04**) or with `wsl -d Ubuntu-22.04`. All the commands below run in that Ubuntu window.

2. Install Tauri's build dependencies, the same list the GitHub job uses, plus FUSE for the AppImage tools:

   ```
   sudo apt-get update
   sudo apt-get install -y libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev libssl-dev patchelf build-essential curl wget file libxdo-dev libfuse2 git
   ```

   On Ubuntu 24.04, the FUSE package is called `libfuse2t64` instead of `libfuse2`.

3. Install Rust and Node 24:

   ```
   curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
   curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash
   ```

   Close the window and open a new one, then:

   ```
   nvm install 24
   ```

4. Make a copy of this repository **inside** Linux. Clone it from the Windows copy, so no GitHub sign-in is needed:

   ```
   mkdir -p ~/dlway
   git clone /mnt/d/GitHub/DLWAY/DLWAY-IDE ~/dlway/DLWAY-IDE
   ```

   Do not build in `/mnt/d/...` itself:
   - The `node_modules` there are Windows programs. A Linux `npm ci` in that folder would break the Windows build.
   - Building across `/mnt/d` is several times slower.

The web repository does not need a copy. The build only copies the Studio's runtime files from its `public/` folder, and the Windows copy at `/mnt/d/GitHub/DLWAY/DLWAY` already has them (`DLWAY_WEB_DIR` below points there). The signing key does not need a copy either: Linux reads it from `/mnt/c/Users/<you>/.tauri/dlway.key`.

### Each release

Build the Windows release first ([above](#each-release)): it makes the tag and `latest.json`. Then, in the Ubuntu 22.04 window, replacing `0.1.3` with the version you just built and `<you>` with your Windows user name:

```
cd ~/dlway/DLWAY-IDE
git fetch --tags origin
git checkout v0.1.3
export DLWAY_WEB_DIR=/mnt/d/GitHub/DLWAY/DLWAY
DLWAY_RELEASE=1 npm ci
npm run fetch:lsp
npm run fetch:ripgrep
npm run prebuild:sidecar
npm run build
CARGO_PROFILE_RELEASE_LTO=false CARGO_BUILD_JOBS=1 npx tauri build --bundles appimage,deb,rpm --config "$PWD/src-tauri/tauri.release.conf.json"
TAURI_SIGNING_PRIVATE_KEY=/mnt/c/Users/<you>/.tauri/dlway.key node scripts/sign-installers.mjs
node scripts/updater-manifest.mjs Overproness/DLWAY-IDE v0.1.3 src-tauri/target/release/bundle --merge /mnt/d/GitHub/DLWAY/DLWAY-IDE/src-tauri/target/release/bundle/latest.json
cd src-tauri/target/release/bundle && explorer.exe .
```

What these commands do:

- `origin` here is the Windows copy, so `git fetch` gets the tag the Windows release just made. `git checkout v0.1.3` builds exactly the code that is in the Windows installer.
- `fetch:lsp` and `fetch:ripgrep` download the Linux versions of the language servers and ripgrep that the IDE ships with.
- `CARGO_PROFILE_RELEASE_LTO=false CARGO_BUILD_JOBS=1` is the same low-memory setting as `-LowMemory` on Windows. Expect the first build to take an hour or more; later builds reuse what is already compiled.
- `sign-installers.mjs` signs the AppImage, `.deb` and `.rpm`, and checks each signature against `tauri.conf.json`.
- `updater-manifest.mjs --merge` writes a new `latest.json` that lists both the Windows installer and the three Linux packages. It refuses if the Windows `latest.json` is for another version.
- The last line opens the folder in Windows Explorer.

Then add to the GitHub release (the same release as the Windows installer, on its edit page):

- `appimage/DLWAY_0.1.3_amd64.AppImage`
- `deb/DLWAY_0.1.3_amd64.deb`
- `rpm/DLWAY-0.1.3-1.x86_64.rpm`
- `latest.json` from **this** folder, in place of the Windows-only one. If the Windows `latest.json` is already attached, delete it there first (the bin icon next to it).

The `.sig` files next to the packages are not needed on the release, because their signatures are inside `latest.json`.

The timing is easiest when Linux is ready before you publish. On the new-release page, attach the Windows files and press **Save draft**. Build Linux, add its files to the draft, then publish. You can also publish the Windows release first and add the Linux files later: Windows users are not affected.

Once people use DLWAY on Linux, every release should include the Linux files. Without them, Help > Check for Updates on Linux reports "The update did not work", because `latest.json` has no Linux entry.

### How Linux copies update

- An **AppImage** replaces itself, as on Windows.
- A copy installed from the **`.deb`** or **`.rpm`** downloads the next `.deb` or `.rpm` and installs it. Linux asks for the user's password for that.
- `latest.json` names each package separately (`linux-x86_64-appimage`, `linux-x86_64-deb`, `linux-x86_64-rpm`), so each copy gets the same kind of package it was installed from.

### Trying the packages before publishing

Windows 11 can run Linux apps from WSL. In the bundle folder:

```
./appimage/DLWAY_0.1.3_amd64.AppImage --appimage-extract-and-run
```

This only shows that the app starts. Check a real Linux desktop too, when you can.

To install on a Linux PC:

| Distribution | How to install |
|---|---|
| Ubuntu, Mint, Debian | `sudo apt install ./DLWAY_0.1.3_amd64.deb` |
| Fedora | `sudo dnf install ./DLWAY-0.1.3-1.x86_64.rpm` |
| Anything else | `chmod +x DLWAY_0.1.3_amd64.AppImage`, then run it. Ubuntu 22.04 and newer need FUSE 2 first: `sudo apt install libfuse2` (on 24.04: `libfuse2t64`) |

### When the Linux build goes wrong

| Message | What to do |
|---|---|
| `Killed`, or `signal: 9, SIGKILL` | WSL ran out of memory. Close programs. If it happens again, give WSL more swap: in `%USERPROFILE%\.wslconfig` put `[wsl2]` on one line and `swap=16GB` on the next, then run `wsl --shutdown` in PowerShell and start Ubuntu again |
| `failed to run linuxdeploy` | Check that FUSE is installed (step 2 of "Once"), or run the `tauri build` line again with `APPIMAGE_EXTRACT_AND_RUN=1` in front of it |
| `[studio-assets] a release build needs the web repository` | `DLWAY_WEB_DIR` is not set in this window, or the Windows web repository has not had `npm install`. Run the `export` line again |
| `glob pattern ... didn't match any files` | A file the installer lists is missing. Check that `npm run fetch:lsp`, `npm run fetch:ripgrep` and `npm run prebuild:sidecar` all finished without errors |
| `... is for version 0.1.2, not 0.1.3` from `updater-manifest.mjs` | The Windows `latest.json` is from another version: build Windows first, or check the version in `git checkout` |
| Linux users see "The update did not work" | Check that the release has the Linux files and that its `latest.json` lists `linux-x86_64` |

## Release with GitHub Actions

The [Release workflow](../.github/workflows/release.yml) does what the script does, on GitHub's machines, for every platform: Windows, macOS (Apple silicon and Intel) and Linux (AppImage, .deb and .rpm on Ubuntu 22.04, and an Arch package). It starts when a version tag is pushed. This is the usual way to release. It is free on a public repository using GitHub's standard runners; Actions minutes only apply to private repositories. After the first run, check your GitHub account's **Billing** settings to confirm no minutes were used.

### Once: the secrets

In this repository: **Settings > Secrets and variables > Actions > New repository secret**:

| Secret | Value |
|---|---|
| `TAURI_SIGNING_PRIVATE_KEY` | The text of `dlway.key`. This copies it: `Get-Content "$HOME\.tauri\dlway.key" -Raw \| Set-Clipboard` |
| `WEB_REPO_TOKEN` | A fine-grained token (GitHub > Settings > Developer settings > Personal access tokens) with **Contents: read** on `Overproness/DLWAY`: the workflow needs the web repository for the Studio's files |
| `RELEASE_REPO_TOKEN` | Only if the updater address ever points at another repository: a token with **Contents: read and write** on that one |

`TAURI_SIGNING_PRIVATE_KEY_PASSWORD` is not needed: the key has no password.

### Each release

1. Push the web repository first: the workflow checks it out at the commit in `src/studio/VENDOR.json` (run `npm run studio:sync` from a clean web checkout, and commit the result).
2. Set the version: `node scripts/set-version.mjs 0.2.2`, add `docs/releases/v0.2.2.md` (the release notes the draft gets), commit and push `master`.
3. Run the checks locally before tagging, since a run takes about two hours: `npm run typecheck`, `npm run studio:typecheck`, `npm run studio:check`, `npm test`, `npm run build` and `cargo check --manifest-path src-tauri/Cargo.toml`.
4. Tag and push the tag: `git tag v0.2.2 && git push origin v0.2.2`. (Or **Actions > Release > Run workflow** with the version `0.2.2`, without the `v`; with GitHub CLI, `npm run release -- -Version 0.2.2 -Cloud`.)
5. Wait. The workflow checks the version and runs the tests, builds Windows, macOS (Apple silicon and Intel) and Linux (`.deb`, `.rpm`, AppImage and an Arch package), installs and starts each Linux package in a clean Debian, Ubuntu, Fedora and Arch container, and attaches everything, with `latest.json`, to a **draft** release. Every build and install/start check must pass before the draft is created or replaced. A failure is printed as an annotation on the run; successful builds remain available as run artifacts.
6. Open **Releases**, check the draft, and publish it as a normal release (not a pre-release). Installed copies and the website's download page read the latest published release.

Leave the version empty for a trial build: nothing is tagged or released, and the installer is under the run's **Artifacts** for 3 days.

**Why a release can take twice as long.** Each build restores a cache of compiled Rust dependencies. GitHub lets a run use only the caches saved on its own branch or tag and on `master`. A new tag (`v0.2.3`) has none of its own, and nothing builds on `master`, so a tag-started release compiles everything from scratch: about 70 minutes for Windows and over two hours for the Intel Mac, against 28 and 64 minutes with a warm cache. Starting the release from **Actions > Release > Run workflow** on `master` (with the version) saves the cache on `master`, so every later release starts warm; the workflow makes the tag itself.

### Retrying a failed, unpublished version

Check the failed run's annotations first. If its commit needs no changes, use **Re-run failed jobs**. If code needs fixing,
commit and push the fixes before starting another run: rerunning the old run builds the old commit again.

The same version can be retried only while its release is absent or still a **draft**. Never move a tag for a published
release, including a pre-release. An older workflow could create a partial draft even when some platforms failed;
the current workflow replaces that draft only after every platform passes, and refuses to replace a published release.

When the unpublished version already has a tag, record its current remote commit, then move it to the tested fix using
an explicit lease. For example, for a failed `0.2.6`:

```bash
git fetch origin master
git merge --ff-only origin/master
old_tag=$(git ls-remote --tags origin refs/tags/v0.2.6 | cut -f1)
test -n "$old_tag"
git tag -f v0.2.6 HEAD
git push --force-with-lease="refs/tags/v0.2.6:$old_tag" origin refs/tags/v0.2.6
```

Pushing the updated tag starts the release again. A manual run with an existing tag must build exactly that tag's commit;
the version check rejects a mismatch so the installers cannot silently differ from their source tag.

### On a private repository

If the repository is private again, each run takes minutes from the monthly allowance, and Windows runners use it up faster than Linux ones. One release run takes about an hour on Windows plus the Linux job, so it can use a large share of a month's free minutes. Build on your PC when the allowance is low. The allowance resets at the start of each billing cycle (your account's **Billing** settings show when).

### Turning automatic checks back on

The other workflows ([Agent Core CI](../.github/workflows/agent-core-ci.yml), [MVS](../.github/workflows/mvs.yml)) also run only when started from the Actions tab. To run them on every push again, add `push:` and `pull_request:` triggers back under `on:`. On a public repository that is free; on a private one every push costs minutes. Do not bring back `.github/dependabot.yml` without a low `open-pull-requests-limit`: its pull requests each start every workflow that runs on pull requests.

## The files involved

| File | Role |
|---|---|
| [scripts/release.ps1](../scripts/release.ps1) | The local release (`npm run release`) |
| [scripts/set-version.mjs](../scripts/set-version.mjs) | Writes the version into the four files |
| [src-tauri/tauri.release.conf.json](../src-tauri/tauri.release.conf.json) | Release-only settings passed to `tauri build --config`: no second front-end build, no signing during the build, the command line copied in before bundling |
| [scripts/bundle-cli.mjs](../scripts/bundle-cli.mjs) | Copies the `dlway` command line into the installer |
| [scripts/sign-installers.mjs](../scripts/sign-installers.mjs) | Signs the Windows installer and the Linux packages and checks the signatures (`--probe`, `--verify <file>`) |
| [scripts/updater-manifest.mjs](../scripts/updater-manifest.mjs) | Writes `latest.json`; `--merge` adds the Linux packages to the Windows one |
| [scripts/package-claurst-source.mjs](../scripts/package-claurst-source.mjs) | Packs claurst's complete source |
| [.github/workflows/release.yml](../.github/workflows/release.yml) | The same release on GitHub Actions |
| [src/application/updater/checkForUpdates.ts](../src/application/updater/checkForUpdates.ts) | Help > Check for Updates in the app |
