@echo off
chcp 65001 >nul
title Audio Splitter - Instalador
setlocal
set "EXT=%APPDATA%\Adobe\CEP\extensions\com.layonstudio.audiosplitter"
set "SRC=%~dp0com.layonstudio.audiosplitter"
cls
echo.
echo    ============================================
echo      AUDIO SPLITTER  para Adobe Premiere Pro
echo      VibeCoded by Chus - with Claude Opus 5.5
echo    ============================================
echo.
if exist "%SRC%\CSXS\manifest.xml" goto copiar

echo    No encontre la carpeta del panel junto a este archivo
echo    (quizas lo abriste sin descomprimir el zip).
echo    Descargando la ultima version desde internet...
echo.
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; [Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; $t=Join-Path $env:TEMP 'audiosplitter_inst'; if (Test-Path $t) { Remove-Item $t -Recurse -Force }; New-Item -ItemType Directory $t | Out-Null; Invoke-WebRequest -UseBasicParsing -Uri 'https://codeload.github.com/Chusjesus/AudioSplitterPlugin/zip/refs/heads/main' -OutFile (Join-Path $t 'as.zip'); Expand-Archive -LiteralPath (Join-Path $t 'as.zip') -DestinationPath $t -Force"
if errorlevel 1 goto fallo
for /d %%D in ("%TEMP%\audiosplitter_inst\AudioSplitterPlugin-*") do set "SRC=%%D"
if not exist "%SRC%\CSXS\manifest.xml" goto fallo

:copiar
echo    [1/2] Copiando el panel a Premiere...
if not exist "%APPDATA%\Adobe\CEP\extensions" mkdir "%APPDATA%\Adobe\CEP\extensions"
robocopy "%SRC%" "%EXT%" /E /XD .git installer /XF .gitignore /NFL /NDL /NJH /NJS /NP >nul
if errorlevel 8 goto fallo

echo    [2/2] Permitiendo paneles propios en Premiere...
for %%V in (9 10 11 12 13 14) do reg add "HKCU\Software\Adobe\CSXS.%%V" /v PlayerDebugMode /t REG_SZ /d 1 /f >nul 2>nul

echo.
echo    LISTO! Audio Splitter quedo instalado.
echo.
echo    Ahora:
echo      1. Cierra Premiere Pro (si esta abierto) y vuelve a abrirlo.
echo      2. Ve a  Ventana ^> Extensiones ^> Audio Splitter
echo      3. Contesta las 3 preguntas y dale "Instalar motor".
echo         (La primera vez descarga unos 4-5 GB, tarda de 5 a 15 min.)
echo.
pause
exit /b 0

:fallo
echo.
echo    Algo salio mal durante la instalacion.
echo    Toma una captura de esta ventana y mandasela a Chus.
echo.
pause
exit /b 1
