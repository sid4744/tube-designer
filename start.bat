@echo off
title Tube Designer
cd /d "%~dp0"
python server.py %*
if errorlevel 1 pause
