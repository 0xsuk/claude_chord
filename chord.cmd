@echo off
rem Entry point on Windows. Same as ./chord on Linux and macOS.
node "%~dp0node_modules\tsx\dist\cli.mjs" "%~dp0src\cli\chord.ts" %*
