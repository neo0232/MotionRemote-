@echo off
cd /d "%~dp0"
python -m pip install --quiet pycaw winsdk
python mediaremote_server.py
pause
