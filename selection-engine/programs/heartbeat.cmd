@echo off
rem heartbeat.cmd - launcher for Windows Task Scheduler (see "heartbeat.mjs --help" for the schtasks command).
rem Runs the daily heartbeat with snapshot collection and appends its output to out\heartbeat\task.log.
rem Keep this file ASCII-only: cmd reads batch files in the system code page, non-ASCII comments can garble commands.
setlocal
cd /d "%~dp0..\.."
if errorlevel 1 exit /b 1
if not exist out\heartbeat mkdir out\heartbeat
node selection-engine\programs\heartbeat.mjs --collect %* >> out\heartbeat\task.log 2>&1
exit /b %ERRORLEVEL%
