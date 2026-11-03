@echo off
setlocal EnableExtensions
cd /d "%~dp0\.."
set "UVX="
if exist "%CD%\tools\uv\uvx.exe" set "UVX=%CD%\tools\uv\uvx.exe"
if not defined UVX for /f "delims=" %%I in ('where uvx 2^>nul') do if not defined UVX set "UVX=%%I"
if not defined UVX (
  echo uvx not found
  exit /b 1
)
"%UVX%" hf auth whoami
exit /b %errorlevel%
