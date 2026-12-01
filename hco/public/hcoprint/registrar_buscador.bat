@echo off
rem =====================================================================
rem  HCO - REGISTRAR BUSCADOR E IMPRESOR DE PDFs (una sola vez por PC)
rem =====================================================================
rem  Requisitos previos: Python 3.8+ y SumatraPDF instalados.
rem  Debe estar en la MISMA carpeta que busqueda_OC.py (vienen juntos en
rem  el .zip que se descarga desde la web HCO).
rem
rem  Que hace:
rem    1. Busca Python (pythonw.exe) y verifica la version.
rem    2. Verifica SumatraPDF (solo avisa si falta).
rem    3. Instala las librerias Flask + pypdf.
rem    4. Copia busqueda_OC.py a %LOCALAPPDATA%\BuscadorPDF
rem    5. Registra el protocolo hcoprint:// para el usuario actual
rem       (HKCU, no requiere permisos de administrador).
rem    6. Abre el buscador para probar.
rem
rem  Para desinstalar:
rem    reg delete "HKCU\Software\Classes\hcoprint" /f
rem    rmdir /s /q "%LOCALAPPDATA%\BuscadorPDF"
rem =====================================================================

setlocal EnableExtensions EnableDelayedExpansion
title HCO - Registrar Buscador PDF
color 0B
cd /d "%~dp0"

set "APPDIR=%LOCALAPPDATA%\BuscadorPDF"
set "SRC=%~dp0busqueda_OC.py"

echo.
echo  =================================================================
echo    HCO - REGISTRAR BUSCADOR E IMPRESOR DE PDFs
echo  =================================================================
echo.

if not exist "%SRC%" goto :error_src

rem ============================ [1/5] PYTHON ==========================
call :detect_python
if not defined PYEXE goto :error_python
"%PYEXE%" -c "import sys; sys.exit(0 if sys.version_info>=(3,8) else 1)" >nul 2>&1
if errorlevel 1 goto :error_python
set "PYWEXE=!PYEXE:python.exe=pythonw.exe!"
if not exist "!PYWEXE!" goto :error_pythonw
echo  [1/5] Python OK: !PYEXE!

rem ========================== [2/5] SUMATRAPDF ========================
set "SUMATRA="
if exist "%LOCALAPPDATA%\SumatraPDF\SumatraPDF.exe" set "SUMATRA=%LOCALAPPDATA%\SumatraPDF\SumatraPDF.exe"
if not defined SUMATRA if exist "%ProgramFiles%\SumatraPDF\SumatraPDF.exe" set "SUMATRA=%ProgramFiles%\SumatraPDF\SumatraPDF.exe"
if not defined SUMATRA if exist "%ProgramFiles(x86)%\SumatraPDF\SumatraPDF.exe" set "SUMATRA=%ProgramFiles(x86)%\SumatraPDF\SumatraPDF.exe"
if defined SUMATRA (
    echo  [2/5] SumatraPDF OK: !SUMATRA!
) else (
    color 0E
    echo  [2/5] AVISO: SumatraPDF NO encontrado.
    echo        El buscador abrira, pero NO podra imprimir hasta instalarlo:
    echo        https://www.sumatrapdfreader.org/download-free-pdf-viewer
)

rem =========================== [3/5] LIBRERIAS ========================
echo  [3/5] Instalando librerias Flask + pypdf...
"%PYEXE%" -m pip install --disable-pip-version-check --no-warn-script-location --quiet flask pypdf
if errorlevel 1 goto :error_libs
echo        Librerias listas.

rem =========================== [4/5] COPIAR ===========================
if not exist "%APPDIR%" mkdir "%APPDIR%"
copy /y "%SRC%" "%APPDIR%\busqueda_OC.py" >nul
if errorlevel 1 goto :error_copy
echo  [4/5] Aplicacion copiada a %APPDIR%

rem ======================== [5/5] PROTOCOLO ===========================
reg add "HKCU\Software\Classes\hcoprint" /ve /d "URL:Buscador PDF HCO" /f >nul
reg add "HKCU\Software\Classes\hcoprint" /v "URL Protocol" /d "" /f >nul
reg add "HKCU\Software\Classes\hcoprint\DefaultIcon" /ve /d "\"!PYWEXE!\",0" /f >nul
reg add "HKCU\Software\Classes\hcoprint\shell\open\command" /ve /d "\"!PYWEXE!\" \"%APPDIR%\busqueda_OC.py\" \"%%1\"" /f >nul
if errorlevel 1 goto :error_reg
echo  [5/5] Protocolo hcoprint:// registrado.

echo.
echo  =================================================================
echo    LISTO. Ya puedes usar el boton "Abrir Buscador PDF" en HCO.
echo    Abriendo el buscador para probar...
echo  =================================================================
start "" "!PYWEXE!" "%APPDIR%\busqueda_OC.py"
timeout /t 6 >nul
exit /b 0

rem ======================= SUBRUTINAS =================================

:detect_python
set "PYEXE="
rem 1) Lanzador "py" (el mas fiable si Python se instalo de python.org)
for /f "delims=" %%P in ('py -3 -c "import sys;print(sys.executable)" 2^>nul') do (
    if not defined PYEXE set "PYEXE=%%P"
)
rem 2) Instalaciones conocidas (la mas reciente primero)
for /f "delims=" %%F in ('dir /b /o-d "%LOCALAPPDATA%\Programs\Python\Python3*" 2^>nul') do (
    if not defined PYEXE if exist "%LOCALAPPDATA%\Programs\Python\%%F\python.exe" set "PYEXE=%LOCALAPPDATA%\Programs\Python\%%F\python.exe"
)
for /f "delims=" %%F in ('dir /b /o-d "%ProgramFiles%\Python3*" 2^>nul') do (
    if not defined PYEXE if exist "%ProgramFiles%\%%F\python.exe" set "PYEXE=%ProgramFiles%\%%F\python.exe"
)
rem 3) python.exe en el PATH, ignorando el acceso falso de Microsoft Store
if not defined PYEXE (
    for /f "delims=" %%P in ('where python.exe 2^>nul ^| find /i /v "WindowsApps"') do (
        if not defined PYEXE set "PYEXE=%%P"
    )
)
goto :eof

rem ======================= ERRORES ====================================

:error_src
color 0C
echo  ERROR: no se encontro busqueda_OC.py junto a este archivo.
echo  Descomprime el .zip completo y ejecuta el .bat desde esa carpeta.
echo.
pause
exit /b 1

:error_python
color 0C
echo  ERROR: Python 3.8 o superior no esta instalado.
echo  Instalalo desde https://www.python.org/downloads/
echo  (marca "Add python.exe to PATH") y vuelve a ejecutar este archivo.
echo.
pause
exit /b 1

:error_pythonw
color 0C
echo  ERROR: se encontro Python pero no pythonw.exe junto a:
echo    !PYEXE!
echo  Reinstala Python desde https://www.python.org/downloads/
echo.
pause
exit /b 1

:error_libs
color 0C
echo  ERROR: no se pudieron instalar Flask + pypdf.
echo  Revisa la conexion a internet y vuelve a intentarlo.
echo.
pause
exit /b 1

:error_copy
color 0C
echo  ERROR: no se pudo copiar la aplicacion a %APPDIR%
echo.
pause
exit /b 1

:error_reg
color 0C
echo  ERROR: no se pudo registrar el protocolo hcoprint://
echo.
pause
exit /b 1
