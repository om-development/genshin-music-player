@echo off
setlocal
cd /d "%~dp0"

echo Genshin Music Player v27.3.1 - Windows Release Builder
echo.
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0BUILD-WINDOWS-RELEASE.ps1"
set "RC=%ERRORLEVEL%"
echo.
if "%RC%"=="0" (
  echo Build finished successfully.
  echo Open: "%~dp0release"
) else (
  echo Build failed. Do NOT use an empty release folder.
  echo Open build-release.log in this folder and send it for diagnosis.
)
echo.
pause
exit /b %RC%
