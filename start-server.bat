@echo off
setlocal
cd /d "%~dp0server"
if not exist node_modules (
  echo Installing CustomScreen server dependencies...
  call npm install
  if errorlevel 1 exit /b 1
)
echo Starting CustomScreen at http://localhost:3000
call npm start
