@echo off
cd /d "%~dp0"
echo.
echo   Merry Tree  -  Christmas Tree Post Office
echo   Open http://127.0.0.1:8787 after the server starts.
echo.
python server.py
if errorlevel 1 (
  echo.
  echo Python was not found. Try: py -3 server.py
)
pause
