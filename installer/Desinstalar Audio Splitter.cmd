@echo off
chcp 65001 >nul
title Audio Splitter - Desinstalar
setlocal
set "EXT=%APPDATA%\Adobe\CEP\extensions\com.layonstudio.audiosplitter"
set "ENG=%LOCALAPPDATA%\Programs\AudioSplitter"
echo.
echo    Desinstalar Audio Splitter
echo    --------------------------
echo    Cierra Premiere Pro antes de continuar.
echo.
choice /C SN /M "   Quitar el panel de Premiere"
if errorlevel 2 goto motor
if exist "%EXT%" rmdir /S /Q "%EXT%"
echo    Panel quitado.
:motor
echo.
choice /C SN /M "   Borrar tambien el motor de IA y los modelos (libera 4-6 GB)"
if errorlevel 2 goto fin
if exist "%ENG%" rmdir /S /Q "%ENG%"
echo    Motor borrado.
:fin
echo.
echo    Tus audios separados NO se borraron.
echo.
pause
