@echo off
cd /d "%~dp0"
python -m pip install --quiet pycaw winsdk pillow numpy simplejpeg opencv-python-headless mss dxcam soundcard
python mediaremote_server.py
pause
