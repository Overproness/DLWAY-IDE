# Fetch the Hermes skills and ripgrep bundles for the IDE installer (Windows).
# Git is not bundled: DLWAY downloads it on first start (see ide_shell.rs).
# Output:
#   src-tauri/bundles/ripgrep/          - bundled rg (agent + terminal PATH)
#   src-tauri/bundles/hermes-skills/    - vendored SKILL.md trees for offline install
#
# Skips download when present unless -Force or FORCE_BUNDLE_FETCH=1

param(
    [switch]$Force
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$Bundles = Join-Path $Root "src-tauri\bundles"
$SkillsOut = Join-Path $Bundles "hermes-skills"
$HermesSrc = Join-Path $Root "hermes-agent"

# Hermes skills snapshot (copy from submodule - no network)
if (-not (Test-Path $HermesSrc)) {
    Write-Warning "[fetch-bundles] hermes-agent/ missing - bundled skills skipped."
    exit 0
}

if ($Force -or -not (Test-Path (Join-Path $SkillsOut "skills"))) {
    if (Test-Path $SkillsOut) { Remove-Item -Recurse -Force $SkillsOut }
    New-Item -ItemType Directory -Path $SkillsOut -Force | Out-Null

    $skillsSrc = Join-Path $HermesSrc "skills"
    $optSrc = Join-Path $HermesSrc "optional-skills"
    if (Test-Path $skillsSrc) {
        Write-Host "[fetch-bundles] Copying hermes-agent/skills ..."
        Copy-Item -Recurse -Force $skillsSrc (Join-Path $SkillsOut "skills")
    }
    if (Test-Path $optSrc) {
        Write-Host "[fetch-bundles] Copying hermes-agent/optional-skills ..."
        Copy-Item -Recurse -Force $optSrc (Join-Path $SkillsOut "optional-skills")
    }
    Write-Host "[fetch-bundles] OK - hermes-skills bundle ready."
} else {
    Write-Host "[fetch-bundles] hermes-skills present - skip."
}

Write-Host "[fetch-bundles] Bundles ready for tauri build."

# Ripgrep (rg) — agent grep tool + Git Bash PATH
Write-Host "[fetch-bundles] Fetching ripgrep bundle …"
$fetchRg = Join-Path $Root "scripts\fetch-ripgrep.ts"
if (Test-Path $fetchRg) {
    node $fetchRg
    if ($LASTEXITCODE -ne 0) { throw "fetch-ripgrep.ts failed" }
} else {
    Write-Warning "[fetch-bundles] fetch-ripgrep.ts missing"
}
