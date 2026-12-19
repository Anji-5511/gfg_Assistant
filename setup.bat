@echo off
title GFG Quiz Assistant - first-time setup
cd /d "%~dp0"

python --version >nul 2>&1
if errorlevel 1 (
    echo Python is not installed. Install Python 3.10 or newer from python.org
    echo ^(tick "Add python.exe to PATH"^), then run this again.
    pause
    exit /b
)

if not exist venv\Scripts\activate.bat (
    echo Creating the virtual environment...
    python -m venv venv
)

call venv\Scripts\activate.bat
echo Installing the required packages (playwright, requests)...
pip install -r requirements.txt

echo.
echo Setup finished. Now double-click start.bat.
echo Needs Google Chrome. Ollama + Qwen is optional (offline backup only).
pause
