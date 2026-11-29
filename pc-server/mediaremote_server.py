"""
MediaRemote — servidor para Windows.

Recibe órdenes del celular (misma red Wi-Fi) y pulsa las teclas multimedia de Windows,
así funciona con cualquier reproductor: Spotify, YouTube en el navegador, VLC,
Windows Media Player, etc.

Uso:  python mediaremote_server.py        (o el .exe compilado)
Opcional (mejor experiencia):
      pip install pycaw winsdk
  - pycaw  -> volumen exacto (0-100) y estado de silencio
  - winsdk -> título / artista / app que suena, estado play/pausa y saltar ±10 s
"""
import ctypes
import json
import os
import random
import socket
import sys
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import parse_qs, urlparse

PORT = int(os.environ.get("MEDIAREMOTE_PORT", "8765"))
VERSION = "1.0"
IS_WIN = sys.platform == "win32"

# ---------------------------------------------------------------- PIN
PIN_FILE = os.path.join(os.path.expanduser("~"), ".mediaremote_pin")


def load_pin():
    try:
        with open(PIN_FILE, encoding="utf-8") as f:
            pin = f.read().strip()
            if len(pin) == 4 and pin.isdigit():
                return pin
    except OSError:
        pass
    pin = f"{random.randint(0, 9999):04d}"
    try:
        with open(PIN_FILE, "w", encoding="utf-8") as f:
            f.write(pin)
    except OSError:
        pass
    return pin


PIN = load_pin()

# ---------------------------------------------------------------- teclas
VK = {
    "playpause": 0xB3, "next": 0xB0, "prev": 0xB1, "stop": 0xB2,
    "mute": 0xAD, "voldown": 0xAE, "volup": 0xAF,
    # atajos de teclado (van a la ventana activa)
    "space": 0x20, "f": 0x46, "esc": 0x1B, "f11": 0x7A,
    "left": 0x25, "up": 0x26, "right": 0x27, "down": 0x28,
    "j": 0x4A, "k": 0x4B, "l": 0x4C, "m": 0x4D,
}
EXTENDED = {0x25, 0x26, 0x27, 0x28, 0xAD, 0xAE, 0xAF, 0xB0, 0xB1, 0xB2, 0xB3}


def press(vk):
    if not IS_WIN:
        print(f"[simulado] tecla 0x{vk:02X}")
        return
    user32 = ctypes.windll.user32
    flag = 0x1 if vk in EXTENDED else 0
    user32.keybd_event(vk, 0, flag, 0)
    user32.keybd_event(vk, 0, flag | 0x2, 0)


# ---------------------------------------------------------------- volumen (pycaw opcional)
_endpoint = None


def endpoint():
    global _endpoint
    if _endpoint is not None or not IS_WIN:
        return _endpoint
    try:
        from pycaw.pycaw import AudioUtilities, IAudioEndpointVolume
        spk = AudioUtilities.GetSpeakers()
        ev = getattr(spk, "EndpointVolume", None)
        if ev is None:  # pycaw antiguo
            from comtypes import CLSCTX_ALL
            from ctypes import POINTER, cast
            iface = spk.Activate(IAudioEndpointVolume._iid_, CLSCTX_ALL, None)
            ev = cast(iface, POINTER(IAudioEndpointVolume))
        _endpoint = ev
    except Exception as e:  # noqa: BLE001
        print("pycaw no disponible (volumen exacto desactivado):", e)
        _endpoint = False
    return _endpoint


def get_volume():
    ev = endpoint()
    if not ev:
        return None, None
    try:
        return round(ev.GetMasterVolumeLevelScalar() * 100), bool(ev.GetMute())
    except Exception:  # noqa: BLE001
        return None, None


def set_volume(v):
    v = max(0, min(100, int(v)))
    ev = endpoint()
    if ev:
        try:
            ev.SetMasterVolumeLevelScalar(v / 100, None)
            if v > 0 and ev.GetMute():
                ev.SetMute(0, None)
            return True
        except Exception:  # noqa: BLE001
            pass
    return False


# ---------------------------------------------------------------- now playing (winsdk opcional)
_smtc_ok = None


def _smtc_module():
    global _smtc_ok
    if _smtc_ok is False:
        return None
    mod = None
    try:  # imports explícitos para que PyInstaller los empaquete
        import winsdk.windows.media.control as mod  # type: ignore
    except Exception:  # noqa: BLE001
        try:
            import winrt.windows.media.control as mod  # type: ignore
        except Exception:  # noqa: BLE001
            mod = None
    if mod is not None:
        _smtc_ok = True
        return mod
    if _smtc_ok is None:
        print("winsdk no disponible (sin título/artista).")
    _smtc_ok = False
    return None


def _run(coro):
    import asyncio
    return asyncio.run(coro)


async def _session():
    mod = _smtc_module()
    mgr = await mod.GlobalSystemMediaTransportControlsSessionManager.request_async()
    return mgr.get_current_session()


def now_playing():
    if not IS_WIN or not _smtc_module():
        return {}

    async def go():
        s = await _session()
        if not s:
            return {}
        props = await s.try_get_media_properties_async()
        info = s.get_playback_info()
        tl = s.get_timeline_properties()
        status = int(info.playback_status) if info else 0  # 4 = playing, 5 = paused
        pos = tl.position.total_seconds() if hasattr(tl.position, "total_seconds") else tl.position.duration / 1e7
        end = tl.end_time.total_seconds() if hasattr(tl.end_time, "total_seconds") else tl.end_time.duration / 1e7
        upd = tl.last_updated_time
        try:
            if status == 4 and upd is not None:
                ts = upd.timestamp() if hasattr(upd, "timestamp") else None
                if ts:
                    pos += max(0.0, time.time() - ts)
        except Exception:  # noqa: BLE001
            pass
        app = (s.source_app_user_model_id or "").split("!")[0].split("\\")[-1]
        app = app.replace(".exe", "").split("_")[0]
        return {
            "title": props.title or "", "artist": props.artist or "",
            "album": props.album_title or "", "app": app,
            "playing": status == 4, "status": status,
            "position": round(min(pos, end) if end else pos, 1), "duration": round(end, 1),
        }

    try:
        return _run(go())
    except Exception as e:  # noqa: BLE001
        return {"error": str(e)}


def seek(delta):
    if not IS_WIN or not _smtc_module():
        press(VK["right"] if delta > 0 else VK["left"])
        return

    async def go():
        s = await _session()
        if not s:
            return False
        tl = s.get_timeline_properties()
        pos = tl.position.total_seconds() if hasattr(tl.position, "total_seconds") else tl.position.duration / 1e7
        target = max(0, pos + delta)
        return await s.try_change_playback_position_async(int(target * 1e7))

    try:
        if not _run(go()):
            press(VK["right"] if delta > 0 else VK["left"])
    except Exception:  # noqa: BLE001
        press(VK["right"] if delta > 0 else VK["left"])


# ---------------------------------------------------------------- HTTP
def state():
    vol, muted = get_volume()
    st = {"volume": vol, "muted": muted, "exactVolume": vol is not None}
    st.update(now_playing())
    return st


class Handler(BaseHTTPRequestHandler):
    server_version = "MediaRemote/" + VERSION

    def log_message(self, fmt, *args):  # silencioso salvo comandos
        pass

    def _send(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET")
        self.end_headers()

    def do_GET(self):
        u = urlparse(self.path)
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        if u.path == "/ping":
            return self._send(200, {"app": "mediaremote", "name": socket.gethostname(),
                                    "version": VERSION, "auth": q.get("k") == PIN})
        if q.get("k") != PIN:
            return self._send(401, {"error": "PIN incorrecto"})
        if u.path == "/state":
            return self._send(200, state())
        if u.path == "/cmd":
            a = q.get("a", "")
            if a in ("seekfwd", "seekback"):
                seek(10 if a == "seekfwd" else -10)
            elif a == "volset":
                if not set_volume(q.get("v", "50")):
                    return self._send(409, {"error": "Instala pycaw para volumen exacto"})
            elif a in VK:
                press(VK[a])
            else:
                return self._send(400, {"error": "acción desconocida"})
            print(time.strftime("%H:%M:%S"), "→", a, q.get("v", ""))
            return self._send(200, {"ok": True})
        self._send(404, {"error": "no encontrado"})


def local_ips():
    ips = set()
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ips.add(s.getsockname()[0])
        s.close()
    except OSError:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            if not info[4][0].startswith("127."):
                ips.add(info[4][0])
    except OSError:
        pass
    return sorted(ips)


def main():
    if IS_WIN:
        try:
            import comtypes
            comtypes.CoInitialize()
        except Exception:  # noqa: BLE001
            pass
        os.system("title MediaRemote")
    endpoint()
    _smtc_module()
    srv = HTTPServer(("0.0.0.0", PORT), Handler)
    print("=" * 46)
    print("  MediaRemote", VERSION, "— listo")
    print("  PC:   ", socket.gethostname())
    for ip in local_ips():
        print("  IP:   ", f"{ip}:{PORT}")
    print("  PIN:  ", PIN, "  (escríbelo en el celular)")
    print("=" * 46)
    print("Si Windows pregunta por el firewall, permite 'Redes privadas'.")
    print("Ctrl+C para salir.\n")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
