@echo off
setlocal EnableExtensions
cd /d "%~dp0\.."

echo ============================================================
echo Genshin Music Suite - Hugging Face login helper
echo ============================================================
echo.

set "UVX="
if exist "%CD%\tools\uv\uvx.exe" set "UVX=%CD%\tools\uv\uvx.exe"
if not defined UVX for /f "delims=" %%I in ('where uvx 2^>nul') do if not defined UVX set "UVX=%%I"

if not defined UVX (
  echo [ERROR] uvx was not found.
  echo Future release ZIPs may include a portable tools\uv runtime.
  echo For this source tree, install uv first and run this helper again.
  echo.
  pause
  exit /b 1
)

echo Using: %UVX%
echo.
echo Checking current Hugging Face login...
"%UVX%" hf auth whoami > "%TEMP%\gms-hf-whoami.txt" 2>&1
if not errorlevel 1 (
  type "%TEMP%\gms-hf-whoami.txt"
  del "%TEMP%\gms-hf-whoami.txt" >nul 2>nul
  echo.
  echo [OK] Hugging Face authentication is already working.
  echo Restart Genshin Music Suite or reopen Audio to MIDI to refresh Diagnostics.
  echo.
  pause
  exit /b 0
)
del "%TEMP%\gms-hf-whoami.txt" >nul 2>nul

echo Not logged in yet.
echo.
echo Two browser pages will open:
echo   1. MuScriptor Large model page - accept the model terms once.
echo   2. Hugging Face access-token page - create a READ token if needed.
echo.
start "" "https://huggingface.co/MuScriptor/muscriptor-large"
start "" "https://huggingface.co/settings/tokens"

echo After accepting the model terms and creating/copying a token,
echo continue in the Hugging Face prompt below.
echo.
"%UVX%" hf auth login
if errorlevel 1 (
  echo.
  echo [ERROR] Login did not complete successfully.
  echo You can rerun HUGGINGFACE-LOGIN.cmd at any time.
  pause
  exit /b 1
)

echo.
echo Verifying account...
"%UVX%" hf auth whoami
if errorlevel 1 (
  echo.
  echo [ERROR] Login finished but whoami verification failed.
  pause
  exit /b 1
)

echo.
echo [OK] Hugging Face login verified.
echo Restart Genshin Music Suite or reopen Audio to MIDI to refresh Diagnostics.
echo.
pause
exit /b 0
