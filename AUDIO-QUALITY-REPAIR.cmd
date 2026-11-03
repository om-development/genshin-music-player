@echo off
setlocal
cd /d "%~dp0"
echo === Genshin Music Suite - Audio Quality Runtime Repair ===
echo.

where uvx >nul 2>nul
if errorlevel 1 (
  echo [ERROR] uvx is missing. Install/bundle uv first, then run this file again.
  pause
  exit /b 1
)

echo [1/4] Hugging Face authentication
uvx hf auth whoami
if errorlevel 1 (
  echo.
  echo [ACTION] Hugging Face login is required.
  call HUGGINGFACE-LOGIN.cmd
  if errorlevel 1 exit /b 1
)

echo.
echo [2/4] FFmpeg for Transkun
where ffmpeg >nul 2>nul
if errorlevel 1 (
  echo [MISSING] FFmpeg was not found in PATH.
  where winget >nul 2>nul
  if errorlevel 1 (
    echo [ACTION] Install FFmpeg and ensure ffmpeg.exe is in PATH, then restart the app.
  ) else (
    echo Installing the official WinGet package Gyan.FFmpeg...
    winget install --id Gyan.FFmpeg --exact --accept-package-agreements --accept-source-agreements
    if errorlevel 1 (
      echo [ERROR] FFmpeg installation did not complete. Review the WinGet output above.
    ) else (
      echo [OK] FFmpeg installed. Open a NEW PowerShell/app process so PATH aliases refresh.
    )
  )
) else (
  ffmpeg -version | findstr /b /c:"ffmpeg version"
  echo [OK] FFmpeg is available.
)

echo.
echo [3/4] Transkun V2 runtime compatibility
echo Verifying Transkun with the pkg_resources-compatible Setuptools runtime...
uvx --with "setuptools==80.9.0" --from "transkun==2.0.1" transkun --help >nul
if errorlevel 1 (
  echo [ERROR] Transkun bootstrap failed. Review the output with:
  echo uvx -vv --with "setuptools==80.9.0" --from "transkun==2.0.1" transkun --help
) else (
  echo [OK] Transkun bootstrap is ready.
)

echo.
echo [4/4] MuScriptor Large model access
echo MuScriptor requires accepting the CC BY-NC 4.0 model terms once.
echo Opening the official model page. If an Agree/Access button is shown, accept it while logged in.
start "" "https://huggingface.co/MuScriptor/muscriptor-large"

echo.
echo After accepting model access and after FFmpeg is available, restart Genshin Music Suite.
echo If a model still fails, the patched app will now show the actual captured model output instead of only exit code 1.
echo.
pause
endlocal
