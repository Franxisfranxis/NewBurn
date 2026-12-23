@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo.
echo   初燃 - 本地预览
echo   这个窗口是本地服务器，关掉它就停了。
echo.

py -3 -c "import http.server; assert hasattr(http.server, 'ThreadingHTTPServer')" >nul 2>nul
if not errorlevel 1 (
    py -3 tools\serve.py
    goto :done
)

python -c "import http.server; assert hasattr(http.server, 'ThreadingHTTPServer')" >nul 2>nul
if not errorlevel 1 (
    python tools\serve.py
    goto :done
)

echo 没有找到 Python 3.7 或以上版本。
echo 请改用 VS Code：右键 index.html - Open with Live Server
pause
exit /b 1
:done
if errorlevel 1 (
    pause
    exit /b 1
)
