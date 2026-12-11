@echo off
setlocal
cd /d "%~dp0"

echo ==================================================
echo   UPDATER EKSTENSI: TNT WA Follow-Up & Tagging
echo ==================================================
echo.
echo Mengunduh file terbaru dari server...

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ErrorActionPreference = 'Stop';" ^
  "$base = 'https://raw.githubusercontent.com/novacore25/tnt-project-tracking/main/wa-extension';" ^
  "$ts = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds();" ^
  "$files = @('manifest.json','background.js','content.js','sidepanel.html','sidepanel.css','sidepanel.js');" ^
  "foreach ($f in $files) {" ^
  "  Write-Host ('  -> ' + $f);" ^
  "  Invoke-WebRequest -Uri ($base + '/' + $f + '?t=' + $ts) -OutFile (Join-Path '%~dp0' ($f + '.tmp')) -UseBasicParsing;" ^
  "  Move-Item -Force (Join-Path '%~dp0' ($f + '.tmp')) (Join-Path '%~dp0' $f);" ^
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
