@echo off
setlocal
cd /d "%~dp0"

echo ==================================================
echo   UPDATER EKSTENSI: TNT WA Follow-Up & Tagging
echo ==================================================
echo.
echo Mengunduh file terbaru dari server...

(
  powershell -NoProfile -ExecutionPolicy Bypass -Command ^
    "$ErrorActionPreference = 'Stop';" ^
    "$root = (Get-Location).Path;" ^
    "$base = 'https://raw.githubusercontent.com/novacore25/tnt-project-tracking/main/wa-extension';" ^
    "$ts = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds();" ^
    "$files = @('manifest.json','background.js','content.js','sidepanel.html','sidepanel.css','sidepanel.js','icons/tnt-wa-icon-16.png','icons/tnt-wa-icon-48.png','icons/tnt-wa-icon-128.png','UPDATE-EXT.bat');" ^
    "foreach ($f in $files) {" ^
    "  Write-Host ('  -> ' + $f);" ^
    "  $dest = Join-Path $root ($f -replace '/', '\');" ^
    "  $parent = Split-Path -Parent $dest;" ^
    "  if ($parent -and -not (Test-Path $parent)) { New-Item -ItemType Directory -Force -Path $parent | Out-Null };" ^
    "  Invoke-WebRequest -Uri ($base + '/' + $f + '?t=' + $ts) -OutFile ($dest + '.tmp') -UseBasicParsing;" ^
    "  Move-Item -Force ($dest + '.tmp') $dest;" ^
    "}"

  if %errorlevel% neq 0 (
    echo.
    echo [GAGAL] Tidak dapat mengunduh update. Cek koneksi internet Anda.
    pause
    exit /b 1
  )

  echo.
  echo [BERHASIL] Semua file ekstensi sudah diperbarui!
  echo.
  echo LANGKAH SELANJUTNYA:
  echo 1. Buka chrome://extensions di Google Chrome
  echo 2. Klik tombol Reload (ikon panah melingkar) di "TNT WA Follow-Up & Tagging"
  echo 3. Refresh tab web.whatsapp.com
  echo.
  pause
  exit /b 0
)
