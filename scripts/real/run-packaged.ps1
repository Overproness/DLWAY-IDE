# Runs a packaged test build of DLWAY with its own profile and the DevTools port open (docs/native-port/11 section 3).
#   powershell -File scripts/real/run-packaged.ps1 -Exe D:\dlway-test-run\dlway.exe -DlwayHome C:\Temp\dlway-test-home
param(
    [Parameter(Mandatory = $true)][string]$Exe,
    [Parameter(Mandatory = $true)][string]$DlwayHome,
    [int]$Port = 9333,
    [string]$Log = "$env:TEMP\dlway-test-app.log"
)
$env:DLWAY_TEST_INSTANCE = '1'
$env:DLWAY_HOME = $DlwayHome
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=$Port --remote-allow-origins=*"
Set-Location (Split-Path $Exe)
& $Exe *> $Log
