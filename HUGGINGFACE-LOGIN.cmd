@echo off
call "%~dp0scripts\huggingface-login.cmd"
exit /b %errorlevel%
