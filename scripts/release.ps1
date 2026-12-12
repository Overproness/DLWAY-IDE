# Releases DLWAY from this PC, without GitHub Actions: builds the Windows installer, signs it for the updater and puts
# it on a GitHub release with latest.json. Installed copies then find it under Help > Check for Updates.
#
#   npm run release -- -Check                     only checks that a release could start; builds and changes nothing
#   npm run release -- -Version 0.1.2             sets the version, commits it, builds, uploads a DRAFT release
#                                                 (without GitHub CLI: pushes the tag and opens the website to attach
#                                                 the files by hand)
#   npm run release -- -Version 0.1.2 -Publish    the same, and publishes the release straight away
#   npm run release -- -NoUpload                  trial build of the current version: nothing is committed or uploaded
#   npm run release -- -Version 0.1.2 -Cloud      has GitHub Actions build it instead (release.yml; uses Actions minutes)
#   -SkipTests                                    leaves out the type check, the tests and studio:check
#   -LowMemory                                    for "The paging file is too small" (os error 1455): no link-time
#                                                 optimisation and one compile job at a time (CARGO_BUILD_JOBS, if not
#                                                 set already). The first build after switching recompiles everything,
#                                                 slowly; after that a release takes about as long as without it.
#
# Step by step, and releasing with GitHub Actions instead: docs/releasing.md.
#
# Without -Version, the version already in package.json is released. -Version writes it to package.json,
# package-lock.json and src-tauri/Cargo.toml/.lock (scripts/set-version.mjs) and commits those four files.
#
# The release goes to the GitHub repository named in src-tauri/tauri.conf.json (plugins.updater.endpoints), because that
# is where installed copies look, and that repository must be public for them to download it. They do not see a draft:
# publish it on GitHub (not as a pre-release) once the files are there.
#
# Needs, once:
#   - Optional, GitHub CLI signed in (winget install --id GitHub.cli, then in a new terminal: gh auth login): it creates
#     the release and uploads the files. Without it you do that part on github.com; the script says how. Neither way
#     uses GitHub Actions minutes.
#   - The updater's private key at %USERPROFILE%\.tauri\dlway.key, or TAURI_SIGNING_PRIVATE_KEY set to its path or text
#     (and TAURI_SIGNING_PRIVATE_KEY_PASSWORD if the key has a password).
#   - The web repository next to this one (..\DLWAY) with its packages installed: the Studio's runtime files come from it.
#   - Rust and Node, as for development.
#
# Written for Windows PowerShell 5.1: plain ASCII, no && or ??.
param(
    [string]$Version = '',
    [switch]$Publish,
    [switch]$Check,
    [switch]$NoUpload,
    [switch]$Cloud,
    [switch]$SkipTests,
    [switch]$LowMemory
)

# Native tools write progress to stderr; their exit codes are checked instead.
$ErrorActionPreference = 'Continue'
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

$script:Problems = @()
function Step([string]$Text) { Write-Host ''; Write-Host "==> $Text" -ForegroundColor Cyan }
function Ok([string]$Text) { Write-Host "  ok   $Text" -ForegroundColor Green }
function Warn([string]$Text) { Write-Host "  note $Text" -ForegroundColor Yellow }
function Fail([string]$Text) { Write-Host ''; Write-Host "Stopped: $Text" -ForegroundColor Red; exit 1 }
# With -Check every problem is listed; otherwise the first one stops the release.
function Problem([string]$Text) {
    if ($Check) { $script:Problems += $Text; Write-Host "  FIX  $Text" -ForegroundColor Red } else { Fail $Text }
}
function Exec([string]$What, [scriptblock]$Command) {
    & $Command
    if ($LASTEXITCODE -ne 0) { Fail "$What failed (exit code $LASTEXITCODE)." }
}

$Uploads = $Cloud -or -not $NoUpload
$BuildsHere = -not $Cloud

# ---------------------------------------------------------------------------------------------------------------------
Step 'Checking tools, repositories, version, signing key'

foreach ($tool in @('git', 'node', 'npm', 'cargo')) {
    if (Get-Command $tool -ErrorAction SilentlyContinue) { Ok "$tool found" } else { Problem "$tool is not installed or not on PATH." }
}
$HaveGh = $false
if ($Uploads) {
    if (Get-Command gh -ErrorAction SilentlyContinue) {
        gh auth status *> $null
        if ($LASTEXITCODE -eq 0) { $HaveGh = $true }
    }
    if ($HaveGh) {
        Ok 'GitHub CLI signed in: it will create the release'
    } elseif ($Cloud) {
        Problem 'Starting the workflow from here needs GitHub CLI (winget install --id GitHub.cli, then gh auth login). Or use the Actions tab: Release > Run workflow.'
    } else {
        Warn 'No signed-in GitHub CLI: at the end you attach the files to the release on github.com (the script opens the page).'
    }
}

# Where installed copies look for updates, and so where the release goes.
$conf = Get-Content (Join-Path $Root 'src-tauri\tauri.conf.json') -Raw | ConvertFrom-Json
$endpoint = @($conf.plugins.updater.endpoints) | Where-Object { $_ -match '^https://github\.com/[^/]+/[^/]+/releases/latest/download/latest\.json$' } | Select-Object -First 1
if (-not $endpoint) { Fail 'src-tauri/tauri.conf.json, plugins.updater.endpoints must hold https://github.com/<owner>/<repository>/releases/latest/download/latest.json' }
$ReleaseRepo = ($endpoint -replace '^https://github\.com/', '') -replace '/releases/latest/download/latest\.json$', ''
$SourceRepo = ((git remote get-url origin) -replace '^(git@github\.com:|https://github\.com/)', '') -replace '\.git$', ''
Ok "Source repository $SourceRepo; releases go to $ReleaseRepo (from tauri.conf.json)"
# Asked without signing in, as installed copies ask: a private repository looks missing.
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$GitHubApi = @{ 'User-Agent' = 'dlway-release'; 'Accept' = 'application/vnd.github+json' }
if (-not $Cloud) {
    try {
        $null = Invoke-RestMethod -Uri "https://api.github.com/repos/$ReleaseRepo" -Headers $GitHubApi -TimeoutSec 30
        Ok "$ReleaseRepo is public"
    } catch {
        Warn "$ReleaseRepo cannot be seen without signing in to GitHub: it is private or does not exist. Installed copies cannot download updates from it: make it public, or point plugins.updater.endpoints at a public one, before people install DLWAY."
    }
}

# Git: what is released must be committed and pushed, so the tag names exactly the code in the installer.
$Branch = git rev-parse --abbrev-ref HEAD
$dirty = @(git status --porcelain)
if ($dirty.Count -gt 0) {
    if ($Uploads) {
        Problem "$($dirty.Count) uncommitted change(s) (git status). Commit them first (git add -A, git commit), or use -NoUpload for a trial build."
    } else {
        Warn "$($dirty.Count) uncommitted change(s): fine for a trial build, but they will be in the installer."
    }
} else {
    Ok "Working tree clean on $Branch"
}
git fetch origin --quiet 2>$null
$behind = git rev-list --count "HEAD..origin/$Branch" 2>$null
if ($LASTEXITCODE -eq 0 -and [int]$behind -gt 0) { Problem "$Branch is $behind commit(s) behind origin/$Branch. Run: git pull" }

# Version: package.json, Cargo.toml and the tag must agree (the installer's name and the updater use them).
$pkgVersion = (Get-Content (Join-Path $Root 'package.json') -Raw | ConvertFrom-Json).version
$cargoVersion = (Select-String -Path (Join-Path $Root 'src-tauri\Cargo.toml') -Pattern '^version\s*=\s*"([^"]+)"' | Select-Object -First 1).Matches[0].Groups[1].Value
if ($Version) { $Version = $Version.TrimStart('v') } else { $Version = $pkgVersion }
if ($Version -notmatch '^\d+\.\d+\.\d+$') { Fail "Version '$Version' is not of the form 1.2.3." }
$Tag = "v$Version"
$NeedsBump = ($pkgVersion -ne $Version) -or ($cargoVersion -ne $Version)
if ($NeedsBump) {
    Ok "Version will be set to $Version everywhere (now: package.json $pkgVersion, Cargo.toml $cargoVersion)"
} else {
    Ok "Version $Version in package.json and Cargo.toml"
}
if ($Uploads) {
    $remoteTag = git ls-remote --tags origin "refs/tags/$Tag"
    if ($remoteTag) {
        Problem "Tag $Tag already exists on GitHub. Release a newer version (-Version x.y.z), or, if nothing was released from it, delete it: git push origin :refs/tags/$Tag  and  git tag -d $Tag"
    }
    # A local tag left by an earlier run is fine if it names this commit and nothing is to be committed first.
    if ((git tag --list $Tag) -and -not $remoteTag) {
        if ($NeedsBump -or (git rev-list -n 1 $Tag) -ne (git rev-parse HEAD)) { Problem "A local tag $Tag points at another commit. Delete it: git tag -d $Tag" }
    }
    if ($HaveGh -and -not $Cloud) {
        gh release view $Tag -R $ReleaseRepo *> $null
        if ($LASTEXITCODE -eq 0) { Problem "$ReleaseRepo already has a release $Tag (maybe a draft). Delete it on GitHub, or release a newer version." }
    } elseif (-not $Cloud) {
        # Without signing in only published releases can be seen, not drafts.
        $published = $true
        try { $null = Invoke-RestMethod -Uri "https://api.github.com/repos/$ReleaseRepo/releases/tags/$Tag" -Headers $GitHubApi -TimeoutSec 30 } catch { $published = $false }
        if ($published) { Problem "$ReleaseRepo already has a release $Tag. Release a newer version." }
    }
}

if ($BuildsHere) {
    # The updater key: tried on a small file, and its signature checked against the public key in tauri.conf.json.
    if (-not $env:TAURI_SIGNING_PRIVATE_KEY) {
        $defaultKey = Join-Path $HOME '.tauri\dlway.key'
        if (Test-Path $defaultKey) { $env:TAURI_SIGNING_PRIVATE_KEY = $defaultKey }
    }
    if (-not $env:TAURI_SIGNING_PRIVATE_KEY) {
        Problem 'No updater key: put it at %USERPROFILE%\.tauri\dlway.key, or set TAURI_SIGNING_PRIVATE_KEY to its path.'
    } else {
        node scripts/sign-installers.mjs --probe
        if ($LASTEXITCODE -ne 0) { Problem 'The updater key did not sign (see above).' } else { Ok 'Updater key works and matches tauri.conf.json' }
    }

    # The Studio's runtime files (DuckDB, pdf.js, chart libraries...) are copied from the web repository's install.
    $web = Join-Path (Split-Path -Parent $Root) 'DLWAY'
    if (-not (Test-Path (Join-Path $web 'node_modules'))) {
        Problem "The web repository is not at $web with its packages installed. Clone it there and run npm install in it."
    } else {
        Ok "Web repository at $web"
    }
}

if ($Check) {
    Write-Host ''
    if ($script:Problems.Count -gt 0) {
        Write-Host "Not ready: $($script:Problems.Count) thing(s) to fix (FIX above)." -ForegroundColor Red
        exit 1
    }
    if ($NoUpload -and -not $Cloud) { Write-Host "Ready for a trial build of $Tag." -ForegroundColor Green } else { Write-Host "Ready to release $Tag." -ForegroundColor Green }
    exit 0
}

# ---------------------------------------------------------------------------------------------------------------------
if ($NeedsBump) {
    Step "Setting the version to $Version"
    Exec 'Setting the version' { node scripts/set-version.mjs $Version }
    if ($Uploads) {
        Exec 'Committing the version' { git commit -m "Release $Tag" -- package.json package-lock.json src-tauri/Cargo.toml src-tauri/Cargo.lock }
    } else {
        Warn 'Not committed (trial build). Commit package.json, package-lock.json and src-tauri/Cargo.toml/.lock when you release.'
    }
}

if ($Cloud) {
    Step 'Starting the Release workflow on GitHub Actions'
    Exec 'Pushing' { git push origin $Branch }
    $inputVersion = ''
    if (-not $NoUpload) { $inputVersion = $Version }
    Exec 'Starting the workflow' { gh workflow run release.yml -R $SourceRepo --ref $Branch -f "version=$inputVersion" }
    Write-Host ''
    Write-Host 'Started. Follow it with:  gh run watch -R' $SourceRepo '  or on the Actions tab.' -ForegroundColor Green
    if ($NoUpload) {
        Write-Host 'Trial build: the installer will be under the run''s Artifacts; nothing is released.'
    } else {
        Write-Host "When it finishes, a draft release $Tag is in $ReleaseRepo. Publish it there (not as a pre-release)."
    }
    exit 0
}

# ---------------------------------------------------------------------------------------------------------------------
$Target = Join-Path $Root 'src-tauri\target'
if ($env:CARGO_TARGET_DIR) { $Target = $env:CARGO_TARGET_DIR }
$Bundle = Join-Path $Target 'release\bundle'

Step 'Studio runtime files (from ..\DLWAY)'
$env:DLWAY_RELEASE = '1'
Exec 'Copying the Studio runtime files' { node scripts/studio-assets.mjs }
# Some of those files are committed (src/public/deploy-runtime): if the web repository had newer ones, the tag would not
# match what goes into the installer.
if ($Uploads -and @(git status --porcelain).Count -gt 0) {
    git status --short
    Fail 'Copying the Studio runtime files from ..\DLWAY changed committed files (above). Commit them, then run this again.'
}

if (-not $SkipTests) {
    Step 'Type check, tests, vendored Studio check'
    Exec 'npm run typecheck' { npm run typecheck }
    Exec 'npm test' { npm test }
    Exec 'npm run studio:check' { npm run studio:check }
}

Step 'Bundled tools (claurst, language servers, ripgrep) and licence texts'
Exec 'npm run prebuild:sidecar' { npm run prebuild:sidecar }
# The same list as release.yml: the fetch step only warns when a download fails.
$missing = @(
    'src-tauri/binaries/claurst.exe'
    'src-tauri/binaries/claurst-legal/COPYING.txt'
    'src-tauri/binaries/claurst-legal/claurst-source.tar.gz'
    'src-tauri/bundles/licenses/LICENSE.md'
    'src-tauri/binaries/lsp/rust-analyzer/rust-analyzer.exe'
    'src-tauri/binaries/lsp/typescript-language-server/typescript-language-server.cmd'
    'src-tauri/bundles/ripgrep/rg.exe'
    'src/public/duckdb/duckdb-eh.wasm'
    'src/public/duckdb/duckdb-browser-eh.worker.js'
    'src/public/pdfjs'
    'src/public/runtime-assets/own-copies.json'
    'src/public/deploy-runtime/latest.json'
    'src/public/deploy-runtime/vendor/tf-*.min.js'
    'src/public/deploy-runtime/vendor/ort-*.wasm.min.js'
) | Where-Object { -not (Test-Path $_) }
if ($missing) { Fail "Missing from the installer: $($missing -join ', ')" }

Step 'Front end'
Exec 'npm run build' { npm run build }

Step 'App, command line and installer (the first build on a PC takes a long time)'
# src-tauri/tauri.release.conf.json: the front end is built above; the `dlway` command line is compiled in the same cargo
# run and copied into the installer (scripts/bundle-cli.mjs); signing happens below (scripts/sign-installers.mjs says
# why). The Tauri CLI does not read TAURI_CONFIG, so the overrides go in with --config. It builds every program in
# Cargo.toml (cargo --bins; the installer takes them all) and compiles them side by side, which can need more memory
# than a busy PC has: hence -LowMemory.
if ($LowMemory) {
    $env:CARGO_PROFILE_RELEASE_LTO = 'false'
    if (-not $env:CARGO_BUILD_JOBS) { $env:CARGO_BUILD_JOBS = '1' }
    Warn "Low-memory build: no link-time optimisation, $($env:CARGO_BUILD_JOBS) compile job(s) at a time."
}
$keyForLater = $env:TAURI_SIGNING_PRIVATE_KEY
$passwordForLater = $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD
Remove-Item Env:TAURI_SIGNING_PRIVATE_KEY -ErrorAction SilentlyContinue
Remove-Item Env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD -ErrorAction SilentlyContinue
$releaseConfig = Join-Path $Root 'src-tauri\tauri.release.conf.json'
npx tauri build --bundles nsis --config $releaseConfig
if ($LASTEXITCODE -ne 0) {
    Write-Host 'If the error above says "The paging file is too small": close other programs (browsers, other VS Code windows), or run again with -LowMemory.' -ForegroundColor Yellow
    Fail "tauri build failed (exit code $LASTEXITCODE)."
}
$env:TAURI_SIGNING_PRIVATE_KEY = $keyForLater
if ($passwordForLater) { $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = $passwordForLater }

Step 'Signature, latest.json and claurst''s complete source'
Exec 'Signing the installer' { node scripts/sign-installers.mjs $Version $Bundle }
Exec 'Writing latest.json' { node scripts/updater-manifest.mjs $ReleaseRepo $Tag $Bundle }
# GPL-3.0: claurst's complete source is published next to the installer that contains it.
$claurstSource = Join-Path $Bundle "claurst-complete-source-$Version.tar.gz"
Exec 'Packaging claurst''s source' { node scripts/package-claurst-source.mjs --complete $claurstSource }

$installer = Get-ChildItem (Join-Path $Bundle 'nsis') -Filter "*_${Version}_*-setup.exe" | Select-Object -First 1
if (-not $installer) { Fail "No installer for $Version in $Bundle\nsis." }
$files = @($installer.FullName, "$($installer.FullName).sig", (Join-Path $Bundle 'latest.json'), $claurstSource)

$NewRelease = "https://github.com/$ReleaseRepo/releases/new?tag=$Tag&title=DLWAY%20$Version"
function Show-ManualSteps {
    Write-Host "  1. Open $NewRelease"
    Write-Host "     (tag $Tag, title DLWAY $Version; if the tag is not pushed yet, pick target commit $(git rev-parse --short HEAD))"
    Write-Host '  2. Drag these four files into "Attach binaries", and wait until all four finish uploading:'
    $files | ForEach-Object { Write-Host "       $_" }
    Write-Host '  3. Leave "Set as a pre-release" unticked, tick "Set as the latest release", and press "Publish release".'
    Write-Host '     Installed copies then get it from Help > Check for Updates.'
}

if ($NoUpload) {
    Write-Host ''
    Write-Host 'Built (nothing uploaded):' -ForegroundColor Green
    $files | ForEach-Object { Write-Host "  $_" }
    if (-not $dirty) {
        Write-Host ''
        Write-Host 'Built from a clean, committed tree, so it can be released by hand:'
        Show-ManualSteps
    }
    exit 0
}

# ---------------------------------------------------------------------------------------------------------------------
Step "Uploading $Tag to $ReleaseRepo"
Exec 'Pushing the branch' { git push origin $Branch }
if (-not (git tag --list $Tag)) { Exec 'Tagging' { git tag $Tag } }
Exec 'Pushing the tag' { git push origin $Tag }

if (-not $HaveGh) {
    Write-Host ''
    Write-Host "Pushed $Tag. Now make the release on github.com (the page opens):" -ForegroundColor Green
    Show-ManualSteps
    Start-Process $NewRelease
    Start-Process explorer.exe "/select,`"$($installer.FullName)`""
    exit 0
}

$ghArgs = @('release', 'create', $Tag) + $files + @('-R', $ReleaseRepo, '--title', "DLWAY $Version")
if ($ReleaseRepo -eq $SourceRepo) {
    $ghArgs += @('--verify-tag', '--generate-notes')
} else {
    $ghArgs += @('--notes', "DLWAY $Version for Windows. Already installed? Help > Check for Updates.")
}
if (-not $Publish) { $ghArgs += '--draft' }
gh @ghArgs
if ($LASTEXITCODE -ne 0) {
    Write-Host ''
    Write-Host "Stopped: the tag $Tag is pushed, but the release was not created (see above). Make it by hand:" -ForegroundColor Red
    Show-ManualSteps
    exit 1
}

Write-Host ''
if ($Publish) {
    Write-Host "Published $Tag. Installed copies of DLWAY get it from Help > Check for Updates." -ForegroundColor Green
} else {
    Write-Host "Draft release $Tag created: https://github.com/$ReleaseRepo/releases" -ForegroundColor Green
    Write-Host 'Check its files (installer, .sig, latest.json, claurst source), edit the notes, then press "Publish release"'
    Write-Host '(leave "Set as a pre-release" unticked). Installed copies see it only once it is published.'
}
