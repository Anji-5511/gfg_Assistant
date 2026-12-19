@echo off
title GFG Practice Quiz Assistant
cd /d "%~dp0"
if not exist venv\Scripts\activate.bat (
    echo First time on this PC? Run setup.bat once, then start this again.
    pause
    exit /b
)
call venv\Scripts\activate.bat

echo ============================================
echo   GFG Practice Quiz Assistant (learning only)
echo ============================================
echo.

rem --- 1. make sure Chrome is open with the debug port ---
curl -s -o nul http://127.0.0.1:9222/json/version
if errorlevel 1 (
    echo Opening Chrome for the assistant...
    start "" chrome --remote-debugging-port=9222 --user-data-dir="%~dp0chrome-profile"
    echo.
    echo In that Chrome window: open your GFG practice quiz and sign in if needed.
    pause
)

rem --- 2. AI choice: Gemini key (optional) ---
rem   a) key saved earlier with setx? read it straight from Windows settings
if "%GEMINI_API_KEY%"=="" (
    for /f "tokens=2,*" %%a in ('reg query HKCU\Environment /v GEMINI_API_KEY 2^>nul') do set "GEMINI_API_KEY=%%b"
)
rem   b) still nothing? ask once, and offer to save it
set ASKED=
if "%GEMINI_API_KEY%"=="" (
    echo.
    echo No saved Gemini key found.
    echo Paste your Gemini key and press Enter.
    echo Or just press Enter to use the slower offline Qwen model.
    set /p GEMINI_API_KEY=Key:
    set ASKED=1
)
if defined ASKED if not "%GEMINI_API_KEY%"=="" set /p SAVEKEY=Save this key on this PC so you are not asked again? (y/n):
if /i "%SAVEKEY%"=="y" (
    setx GEMINI_API_KEY "%GEMINI_API_KEY%" >nul
    echo Saved.
)
if defined ASKED cls

rem --- 3. what to do ---
echo.
echo   1 = help with the ONE question on screen
echo   2 = analyse the WHOLE quiz
echo   3 = HANDS-FREE: selects answers as you scroll (never submits)
echo.
set /p MODE=Type 1, 2 or 3 and press Enter:
echo.
if "%MODE%"=="3" (
    python watch.py
) else if "%MODE%"=="2" (
    python quiz_all.py
) else (
    python assistant.py
)
echo.
pause
