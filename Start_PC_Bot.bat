@echo off
chcp 65001 >nul
cd /d "%~dp0"
title AeroClash AI — Запуск бота (RoyaleFish 12.67M)

:menu
cls
echo ============================================================
echo   AeroClash AI  ^|  RoyaleFish 12.67M (ONNX INT8)
echo ============================================================
echo.
echo   [1] Авто-игра на ПК (Google Play Games / окно Clash Royale)
echo   [2] Подсказчик на ПК (оверлей без авто-кликов)
echo   [3] Телефон по проводу / Wi-Fi (ADB авто-игра)
echo   [4] Классический режим на ПК (старая эвристика)
echo   [5] Быстрый тест нейросети (self-test)
echo   [0] Выход
echo.
set /p choice="Выбери режим [1-5]: "

if "%choice%"=="1" goto mode_auto
if "%choice%"=="2" goto mode_advisor
if "%choice%"=="3" goto mode_adb
if "%choice%"=="4" goto mode_heur
if "%choice%"=="5" goto mode_test
if "%choice%"=="0" exit /b 0
goto menu

:mode_auto
"clashroyale-ai\.venv\Scripts\python.exe" "clashroyale-ai\launch_aero.py" --mode auto --policy royalefish
pause
goto menu

:mode_advisor
"clashroyale-ai\.venv\Scripts\python.exe" "clashroyale-ai\launch_aero.py" --mode advisor --policy royalefish
pause
goto menu

:mode_adb
"clashroyale-ai\.venv\Scripts\python.exe" "clashroyale-ai\launch_aero.py" --mode adb --policy royalefish
pause
goto menu

:mode_heur
"clashroyale-ai\.venv\Scripts\python.exe" "clashroyale-ai\launch_aero.py" --mode auto --policy heuristic
pause
goto menu

:mode_test
"clashroyale-ai\.venv\Scripts\python.exe" "clashroyale-ai\launch_aero.py" --self-test
pause
goto menu
