# FretFlow Studio — Online HTTPS Launcher (Backend AI + Frontend + Cloudflare Tunnel)
$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$BackendDir = Join-Path $Root "backend"
$FrontendDir = Join-Path $Root "frontend"
$VenvPython = Join-Path $BackendDir ".venv\Scripts\python.exe"

if (-not (Test-Path $VenvPython)) {
    Write-Error "Virtual environment tidak ditemukan di $VenvPython."
    exit 1
}

$Cloudflared = (Get-Command cloudflared -ErrorAction SilentlyContinue).Source
if (-not $Cloudflared -and (Test-Path "C:\Program Files (x86)\cloudflared\cloudflared.exe")) {
    $Cloudflared = "C:\Program Files (x86)\cloudflared\cloudflared.exe"
}
if (-not $Cloudflared) {
    Write-Error "cloudflared tidak ditemukan! Pasang dengan: winget install Cloudflare.cloudflared"
    exit 1
}

Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "  FretFlow Guitar Studio — ONLINE HTTPS (HP & Internet)" -ForegroundColor Yellow
Write-Host "==========================================================" -ForegroundColor Cyan

Write-Host "[1/3] Menyalakan Backend AI Python (127.0.0.1:8000)..." -ForegroundColor Green
$BackendProc = Start-Process -FilePath $VenvPython `
    -ArgumentList "-m", "uvicorn", "main:app", "--host", "127.0.0.1", "--port", "8000" `
    -WorkingDirectory $BackendDir `
    -PassThru

Write-Host "[2/3] Menyalakan Frontend Next.js (port 3000)..." -ForegroundColor Green
$NpmCmd = "npm.cmd"
if (Test-Path "C:\Program Files\nodejs\npm.cmd") {
    $NpmCmd = "C:\Program Files\nodejs\npm.cmd"
}
$FrontendProc = Start-Process -FilePath $NpmCmd `
    -ArgumentList "run", "start" `
    -WorkingDirectory $FrontendDir `
    -PassThru

Start-Sleep -Seconds 2
Write-Host "[3/3] Membuka Cloudflare HTTPS Tunnel..." -ForegroundColor Green
Write-Host "      Tunggu link https://xxxx.trycloudflare.com muncul di bawah lalu buka di HP!" -ForegroundColor Yellow
Write-Host "      Tekan CTRL+C untuk menghentikan semua layanan." -ForegroundColor DarkGray
Write-Host ""

try {
    & $Cloudflared tunnel --url http://127.0.0.1:3000
} finally {
    if (-not $BackendProc.HasExited) { Stop-Process -Id $BackendProc.Id -Force -ErrorAction SilentlyContinue }
    if (-not $FrontendProc.HasExited) { Stop-Process -Id $FrontendProc.Id -Force -ErrorAction SilentlyContinue }
}
