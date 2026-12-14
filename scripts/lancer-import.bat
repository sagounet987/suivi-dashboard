@echo off
REM Lance import-acte.ps1 (doit etre dans le meme dossier que ce fichier)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0import-acte.ps1"
if errorlevel 1 pause
