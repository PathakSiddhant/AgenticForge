<#
Starts MediForge on this computer: the backend and the website each open in their
own window, then the dashboard opens in your browser. Close both windows to stop.

    .\start-demo.ps1             normal start
    .\start-demo.ps1 -Check      run the health check first
    .\start-demo.ps1 -NoEmail    keep the Gmail listener off
    .\start-demo.ps1 -Dev        website in development mode (slower, uses more memory)

Double clicking start-demo.cmd does the same with the health check.
#>
param(
    [switch]$Check,
    [switch]$NoEmail,
    [switch]$Dev,
    [switch]$Quiet,          # hidden windows and no browser, for automated checks
    [int]$WebPort = 3000
)

$ErrorActionPreference = "Stop"
$engine = Join-Path $PSScriptRoot "ai-engine"
$web = Join-Path $PSScriptRoot "web-app"
$python = Join-Path $engine "venv\Scripts\python.exe"
$webSettings = Join-Path $web ".env.local"
$shell = (Get-Process -Id $PID).Path

function Test-PortBusy([int]$Port) {
    [bool](Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
}

function Wait-ForUrl([string]$Url, [int]$Seconds) {
    $deadline = (Get-Date).AddSeconds($Seconds)
    while ((Get-Date) -lt $deadline) {
        try {
            Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 10 | Out-Null
            return $true
        } catch {
            Start-Sleep -Milliseconds 800
        }
    }
    return $false
}

function Start-InWindow([string]$Title, [string]$Folder, [string]$Command) {
    $script = "`$Host.UI.RawUI.WindowTitle = '$Title'; $Command"
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($script))
    if ($Quiet) {
        Start-Process $shell -WorkingDirectory $Folder -WindowStyle Hidden -ArgumentList "-NoProfile", "-EncodedCommand", $encoded
    } else {
        Start-Process $shell -WorkingDirectory $Folder -ArgumentList "-NoExit", "-EncodedCommand", $encoded
    }
}

foreach ($needed in @((Join-Path $engine ".env"), $webSettings)) {
    if (-not (Test-Path $needed)) { throw "Missing $needed. See Getting Started in the README." }
}

# The website calls whatever NEXT_PUBLIC_API_URL says, so the backend uses that port.
$setting = Select-String -Path $webSettings -Pattern '^\s*NEXT_PUBLIC_API_URL\s*=\s*(.+)$' | Select-Object -First 1
if (-not $setting) { throw "Add NEXT_PUBLIC_API_URL=http://localhost:8001 to web-app\.env.local" }
$api = [uri]$setting.Matches[0].Groups[1].Value.Trim().Trim('"', "'")
$apiIsLocal = $api.Host -in @("localhost", "127.0.0.1")

# 1. Install anything missing
if (-not (Test-Path $python)) {
    Write-Host "Creating the Python environment..."
    py -3 -m venv (Join-Path $engine "venv")
}
$ErrorActionPreference = "Continue"
& $python -c "import fastapi, uvicorn, google.genai, twilio, fpdf, pinecone, pandas, psycopg2" *> $null
$packagesReady = $LASTEXITCODE -eq 0
$ErrorActionPreference = "Stop"
if (-not $packagesReady) {
    Write-Host "Installing Python packages..."
    & $python -m pip install -r (Join-Path $engine "requirements.txt")
    if ($LASTEXITCODE -ne 0) { throw "Python packages could not be installed." }
}
if (-not (Test-Path (Join-Path $web "node_modules\next"))) {
    Write-Host "Installing website packages..."
    Push-Location $web
    npm install
    Pop-Location
}

if ($Check) {
    & $python (Join-Path $engine "scripts\preflight.py")
    Write-Host ""
}

# 2. Build the website first, while memory is still free
if (-not $Dev) {
    # Rebuild only when the code or the settings changed since the last build made here.
    $inputs = @(Get-ChildItem (Join-Path $web "src"), (Join-Path $web "public") -Recurse -File) +
              @(Get-Item (Join-Path $web "package.json"), (Join-Path $web "next.config.ts"), $webSettings)
    $newest = ($inputs | Sort-Object LastWriteTimeUtc | Select-Object -Last 1).LastWriteTimeUtc.Ticks
    $stamp = "$($inputs.Count) $newest"
    $stampFile = Join-Path $web ".next\demo-build.stamp"
    $current = (Test-Path (Join-Path $web ".next\BUILD_ID")) -and (Test-Path $stampFile) -and
               ((Get-Content $stampFile -Raw).Trim() -eq $stamp)
    if (-not $current) {
        Write-Host "Building the website (about a minute, only after changes)..."
        Push-Location $web
        $ErrorActionPreference = "Continue"
        npm run build
        $built = $LASTEXITCODE -eq 0
        $ErrorActionPreference = "Stop"
        Pop-Location
        if ($built) {
            Set-Content -Path $stampFile -Value $stamp
        } else {
            Write-Warning "The build failed, usually because memory is low. Close other apps to fix that. Starting in development mode instead."
            $Dev = $true
        }
    }
}

# 3. Backend
if (-not $apiIsLocal) {
    Write-Warning "web-app\.env.local points at $api, so the website will use that server instead of a local one."
} elseif (Test-PortBusy $api.Port) {
    Write-Warning "Port $($api.Port) is already in use. If it is an older backend, close its window and run this again."
} else {
    $command = "`$env:PORT = '$($api.Port)'; "
    if ($NoEmail) { $command += "`$env:ENABLE_EMAIL_LISTENER = 'false'; " }
    $command += "& '$python' -m uvicorn main:app --port $($api.Port)"
    Start-InWindow "MediForge backend" $engine $command
}

# 4. Website
while (Test-PortBusy $WebPort) { $WebPort++ }
$serve = if ($Dev) { "npm run dev -- -p $WebPort" } else { "npx next start -p $WebPort" }
Start-InWindow "MediForge website" $web $serve

# 5. Wait, then open
Write-Host "Waiting for both to start..."
if ($apiIsLocal -and -not (Wait-ForUrl "http://localhost:$($api.Port)/api/health" 90)) {
    Write-Warning "The backend has not answered yet. Look at its window for the error."
}
$page = "http://localhost:$WebPort/workflows/mediforge"
if (-not (Wait-ForUrl "http://localhost:$WebPort" 150)) {
    Write-Warning "The website has not answered yet. Look at its window for the error."
}
Write-Host ""
Write-Host "MediForge dashboard : $page"
Write-Host "Backend API docs    : $($api.AbsoluteUri.TrimEnd('/'))/docs"
Write-Host "WhatsApp messages go to the deployed server, because the Twilio sandbox points there."
if (-not $Quiet) { Start-Process $page }
