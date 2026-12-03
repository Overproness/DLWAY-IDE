# 🚀 Ollama + Qwen 3.6 Automated Setup for Windows
# Optimized for: AMD RX 580 8GB | Ryzen 9 3900 | 40GB RAM

Write-Host "========================================" -ForegroundColor Cyan
Write-Host "  Ollama + Qwen 3.6 Setup Script" -ForegroundColor Cyan
Write-Host "  For DLWAY" -ForegroundColor Cyan
Write-Host "========================================" -ForegroundColor Cyan
Write-Host ""

# Check if running as Administrator
$isAdmin = ([Security.Principal.WindowsPrincipal] [Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
    Write-Host "⚠️  Please run as Administrator (Right-click → Run as Administrator)" -ForegroundColor Yellow
    Write-Host "Press any key to exit..."
    $null = $Host.UI.RawUI.ReadKey("NoEcho,IncludeKeyDown")
    exit 1
}

Write-Host "✅ Running as Administrator" -ForegroundColor Green
Write-Host ""

# Step 1: Check if Ollama is installed
Write-Host "📦 Step 1: Checking Ollama installation..." -ForegroundColor Cyan
try {
    $ollamaVersion = ollama --version 2>&1
    Write-Host "✅ Ollama already installed: $ollamaVersion" -ForegroundColor Green
} catch {
    Write-Host "⬇️  Installing Ollama..." -ForegroundColor Yellow
    
    # Download Ollama using winget
    try {
        winget install --id Ollama.Ollama --silent --accept-package-agreements --accept-source-agreements
        Write-Host "✅ Ollama installed successfully" -ForegroundColor Green
    } catch {
        Write-Host "❌ Failed to install Ollama via winget" -ForegroundColor Red
        Write-Host "📥 Please download manually from: https://ollama.com/download/windows" -ForegroundColor Yellow
        Write-Host "Press any key to continue after manual installation..."
        $null = $Host.UI.RawUI.ReadKey("NoEcho,IncludeKeyDown")
    }
}

Write-Host ""

# Step 2: Configure Environment Variables
Write-Host "⚙️  Step 2: Configuring environment variables..." -ForegroundColor Cyan

$ollamaConfig = @{
    "OLLAMA_GPU_LAYER" = "35"
    "OLLAMA_CONTEXT_LENGTH" = "8192"
    "OLLAMA_NUM_THREAD" = "12"
    "OLLAMA_KEEP_ALIVE" = "-1"
    "OLLAMA_GPU_BACKEND" = "vulkan"
    "OLLAMA_NUM_PARALLEL" = "2"
}

foreach ($key in $ollamaConfig.Keys) {
    [Environment]::SetEnvironmentVariable($key, $ollamaConfig[$key], "User")
    Write-Host "  ✓ $key = $($ollamaConfig[$key])" -ForegroundColor Gray
}

Write-Host "✅ Environment variables configured" -ForegroundColor Green
Write-Host "⚠️  You may need to restart your terminal for changes to take effect" -ForegroundColor Yellow
Write-Host ""

# Step 3: Pull Qwen Models
Write-Host "📥 Step 3: Downloading Qwen models..." -ForegroundColor Cyan
Write-Host ""

$models = @(
    @{ Name = "qwen3.6:8b-q4_K_M"; Description = "Primary model for agent conversations (Fast)" },
    @{ Name = "qwen3.6:14b-q4_K_M"; Description = "Secondary model for complex tasks (Balanced)" },
    @{ Name = "qwen3.6:32b-q4_K_M"; Description = "Advanced model for deep reasoning (Quality)" }
)

foreach ($model in $models) {
    Write-Host "📦 Model: $($model.Name)" -ForegroundColor Cyan
    Write-Host "   Purpose: $($model.Description)" -ForegroundColor Gray
    
    $choice = Read-Host "   Download this model? (y/n/skip-all)"
    
    if ($choice -eq "y") {
        Write-Host "   Downloading... (This may take several minutes)" -ForegroundColor Yellow
        ollama pull $model.Name
        if ($LASTEXITCODE -eq 0) {
            Write-Host "   ✅ Downloaded successfully" -ForegroundColor Green
        } else {
            Write-Host "   ❌ Download failed" -ForegroundColor Red
        }
    } elseif ($choice -eq "skip-all") {
        break
    }
    Write-Host ""
}

Write-Host ""

# Step 4: Configure DLWAY Integration
Write-Host "🔗 Step 4: Configuring DLWAY integration..." -ForegroundColor Cyan

$qwenSettingsPath = "$PSScriptRoot\.qwen\settings.json"
if (Test-Path $qwenSettingsPath) {
    $settings = Get-Content $qwenSettingsPath -Raw | ConvertFrom-Json
    
    # Add Ollama configuration
    $settings.ollama = @{
        endpoint = "http://localhost:11434"
        model = "qwen3.6:8b-q4_K_M"
        context_length = 8192
        gpu_layers = 35
        timeout = 120000
    }
    
    # Update permissions
    $ollamaPermissions = @(
        "Bash(ollama *)",
        "Bash(curl http://localhost:11434 *)"
    )
    
    $existingPermissions = $settings.permissions.allow
    foreach ($perm in $ollamaPermissions) {
        if ($perm -notin $existingPermissions) {
            $existingPermissions += $perm
        }
    }
    $settings.permissions.allow = $existingPermissions
    
    # Save updated settings
    $settings | ConvertTo-Json -Depth 10 | Out-File -FilePath $qwenSettingsPath -Encoding UTF8
    Write-Host "✅ Updated .qwen/settings.json" -ForegroundColor Green
} else {
    Write-Host "⚠️  .qwen/settings.json not found, skipping..." -ForegroundColor Yellow
}

Write-Host ""

# Step 5: Create Ollama Service Manager Script
Write-Host "🛠️  Step 5: Creating Ollama service management script..." -ForegroundColor Cyan

$serviceScript = @"
# Ollama Service Manager for DLWAY
# Usage: .\ollama-service.ps1 [start|stop|restart|status]

param(
    [Parameter(Mandatory=`$true)]
    [ValidateSet("start","stop","restart","status")]
    [string]`$Action
)

`$serviceName = "Ollama"

switch (`$Action) {
    "start" {
        Write-Host "🚀 Starting Ollama service..."
        Start-Service `$serviceName -ErrorAction SilentlyContinue
        Start-Sleep -Seconds 2
        Get-Service `$serviceName
    }
    "stop" {
        Write-Host "🛑 Stopping Ollama service..."
        Stop-Service `$serviceName -ErrorAction SilentlyContinue
        Get-Service `$serviceName
    }
    "restart" {
        Write-Host "🔄 Restarting Ollama service..."
        Restart-Service `$serviceName -ErrorAction SilentlyContinue
        Start-Sleep -Seconds 2
        Get-Service `$serviceName
    }
    "status" {
        Get-Service `$serviceName
        Write-Host ""
        Write-Host "📊 Active Models:"
        ollama ps
    }
}
"@

$serviceScriptPath = "$PSScriptRoot\ollama-service.ps1"
$serviceScript | Out-File -FilePath $serviceScriptPath -Encoding UTF8
Write-Host "✅ Created Ollama service manager: $serviceScriptPath" -ForegroundColor Green

Write-Host ""

# Final Summary
Write-Host "========================================" -ForegroundColor Cyan
Write-Host "  ✅ Setup Complete!" -ForegroundColor Green
Write-Host "========================================" -ForegroundColor Cyan
Write-Host ""
Write-Host "📋 Quick Reference:" -ForegroundColor Cyan
Write-Host ""
Write-Host "  Start Ollama:" -ForegroundColor Yellow
Write-Host "    .\ollama-service.ps1 start" -ForegroundColor Gray
Write-Host ""
Write-Host "  Check status:" -ForegroundColor Yellow
Write-Host "    .\ollama-service.ps1 status" -ForegroundColor Gray
Write-Host ""
Write-Host "  Run Qwen 8b (fast):" -ForegroundColor Yellow
Write-Host "    ollama run qwen3.6:8b-q4_K_M" -ForegroundColor Gray
Write-Host ""
Write-Host "  Run Qwen 32b (quality):" -ForegroundColor Yellow
Write-Host "    ollama run qwen3.6:32b-q4_K_M" -ForegroundColor Gray
Write-Host ""
Write-Host "========================================" -ForegroundColor Cyan
Write-Host "  🎉 Ollama is ready for DLWAY" -ForegroundColor Green
Write-Host "========================================" -ForegroundColor Cyan
Write-Host ""

Write-Host "⚠️  IMPORTANT: Restart your computer or log out/in for environment variables to fully apply" -ForegroundColor Yellow
Write-Host ""
Write-Host "Press any key to exit..."
$null = $Host.UI.RawUI.ReadKey("NoEcho,IncludeKeyDown")
