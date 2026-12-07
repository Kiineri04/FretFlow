# FretFlow Studio — One-Click Launcher (Backend AI + Frontend Next.js)
$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$BackendDir = Join-Path $Root "backend"
$FrontendDir = Join-Path $Root "frontend"
$VenvPython = Join-Path $BackendDir ".venv\Scripts\python.exe"

if (-not (Test-Path $VenvPython)) {
    Write-Error "Virtual environment tidak ditemukan di $VenvPython. Pastikan instalasi backend selesai."
    exit 1
}

Write-Host "=========================================" -ForegroundColor Cyan
Write-Host "  FretFlow Guitar Studio Launcher" -ForegroundColor Yellow
Write-Host "=========================================" -ForegroundColor Cyan
Write-Host "Starting Python AI Backend (http://127.0.0.1:8000)..." -ForegroundColor Green

$BackendProc = Start-Process -FilePath $VenvPython `
    -ArgumentList "-m", "uvicorn", "main:app", "--host", "127.0.0.1", "--port", "8000" `
    -WorkingDirectory $BackendDir `
    -PassThru

Write-Host "Starting Next.js Frontend (http://localhost:3000)..." -ForegroundColor Green
$NpmCmd = "npm.cmd"
if (Test-Path "C:\Program Files\nodejs\npm.cmd") {
    $NpmCmd = "C:\Program Files\nodejs\npm.cmd"
}

$FrontendProc = Start-Process -FilePath $NpmCmd `
    -ArgumentList "run", "dev" `
    -WorkingDirectory $FrontendDir `
    -PassThru

Write-Host ""
Write-Host "FretFlow berjalan!" -ForegroundColor Cyan
Write-Host "  Buka browser: http://localhost:3000" -ForegroundColor Yellow
Write-Host "  Tekan CTRL+C atau tutup jendela ini untuk menghentikan." -ForegroundColor DarkGray

try {
    Wait-Process -Id $BackendProc.Id, $FrontendProc.Id
} finally {
    if (-not $BackendProc.HasExited) { Stop-Process -Id $BackendProc.Id -Force -ErrorAction SilentlyContinue }
    if (-not $FrontendProc.HasExited) { Stop-Process -Id $FrontendProc.Id -Force -ErrorAction SilentlyContinue }
}
