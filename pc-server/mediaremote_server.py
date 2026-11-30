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
Incluye trackpad (mover ratón, clic, arrastrar, rueda), escritura de texto en vivo y
detección del cuadro de búsqueda/texto enfocado (UI Automation) para abrir el teclado
del celular automáticamente.
"""
import ctypes
import json
import os
import queue
import random
import socket
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

PORT = int(os.environ.get("MEDIAREMOTE_PORT", "8765"))
VERSION = "1.2"
IS_WIN = sys.platform == "win32"

if IS_WIN:  # coordenadas en píxeles reales (pantallas con escala 125 %, 150 %…)
    try:
        ctypes.windll.shcore.SetProcessDpiAwareness(2)
    except Exception:  # noqa: BLE001
        try:
            ctypes.windll.user32.SetProcessDPIAware()
        except Exception:  # noqa: BLE001
            pass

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
    "backspace": 0x08, "enter": 0x0D, "tab": 0x09, "delete": 0x2E,
}
EXTENDED = {0x25, 0x26, 0x27, 0x28, 0x2E, 0xAD, 0xAE, 0xAF, 0xB0, 0xB1, 0xB2, 0xB3}


def press(vk):
    if not IS_WIN:
        print(f"[simulado] tecla 0x{vk:02X}")
        return
    user32 = ctypes.windll.user32
    flag = 0x1 if vk in EXTENDED else 0
    user32.keybd_event(vk, 0, flag, 0)
    user32.keybd_event(vk, 0, flag | 0x2, 0)


# ---------------------------------------------------------------- ratón y texto
if IS_WIN:
    from ctypes import wintypes

    ULONG_PTR = ctypes.c_size_t

    class KEYBDINPUT(ctypes.Structure):
        _fields_ = [("wVk", wintypes.WORD), ("wScan", wintypes.WORD), ("dwFlags", wintypes.DWORD),
                    ("time", wintypes.DWORD), ("dwExtraInfo", ULONG_PTR)]

    class MOUSEINPUT(ctypes.Structure):
        _fields_ = [("dx", wintypes.LONG), ("dy", wintypes.LONG), ("mouseData", wintypes.DWORD),
                    ("dwFlags", wintypes.DWORD), ("time", wintypes.DWORD), ("dwExtraInfo", ULONG_PTR)]

    class _UNION(ctypes.Union):
        _fields_ = [("ki", KEYBDINPUT), ("mi", MOUSEINPUT), ("pad", ctypes.c_byte * 32)]

    class INPUT(ctypes.Structure):
        _fields_ = [("type", wintypes.DWORD), ("u", _UNION)]

    def _send(inputs):
        arr = (INPUT * len(inputs))(*inputs)
        ctypes.windll.user32.SendInput(len(inputs), arr, ctypes.sizeof(INPUT))


def type_text(text):
    """Escribe texto Unicode (acentos, ñ, emojis) en la ventana activa."""
    text = text.replace("\r\n", "\n")
    if not IS_WIN:
        print(f"[simulado] escribir {text!r}")
        return
    ins = []
    for ch in text:
        if ch == "\n":
            for up in (0, 2):
                i = INPUT(type=1); i.u.ki = KEYBDINPUT(0x0D, 0, up, 0, 0); ins.append(i)
            continue
        data = ch.encode("utf-16-le")
        for k in range(0, len(data), 2):
            code = int.from_bytes(data[k:k + 2], "little")
            for up in (0, 2):
                i = INPUT(type=1); i.u.ki = KEYBDINPUT(0, code, 0x4 | up, 0, 0); ins.append(i)
    if ins:
        _send(ins)


def mouse_move(dx, dy):
    if not IS_WIN:
        return
    pt = wintypes.POINT()
    ctypes.windll.user32.GetCursorPos(ctypes.byref(pt))
    ctypes.windll.user32.SetCursorPos(pt.x + int(dx), pt.y + int(dy))


def screen_size():
    if not IS_WIN:
        return 1920, 1080
    u = ctypes.windll.user32
    return u.GetSystemMetrics(0), u.GetSystemMetrics(1)


def mouse_abs(ax, ay):
    """Mueve el cursor a una posición relativa (0-1) de la pantalla principal."""
    w, h = screen_size()
    x, y = int(max(0.0, min(1.0, ax)) * (w - 1)), int(max(0.0, min(1.0, ay)) * (h - 1))
    if IS_WIN:
        ctypes.windll.user32.SetCursorPos(x, y)
    else:
        print(f"[simulado] cursor -> {x},{y}")


def cursor_pos():
    if not IS_WIN:
        return None
    pt = wintypes.POINT()
    ctypes.windll.user32.GetCursorPos(ctypes.byref(pt))
    return pt.x, pt.y


# ---------------------------------------------------------------- vista previa de pantalla (Pillow)
_grab_lock = threading.Lock()


def frame_jpeg(width=960, quality=60):
    """Captura la pantalla principal, dibuja el cursor y la devuelve como JPEG."""
    try:
        from PIL import Image, ImageDraw
    except ImportError:
        return None
    width = max(160, min(3840, int(width)))
    quality = max(20, min(90, int(quality)))
    with _grab_lock:
        if IS_WIN:
            from PIL import ImageGrab
            img = ImageGrab.grab()
        else:  # imagen de prueba fuera de Windows
            img = Image.new("RGB", (1920, 1080), (24, 32, 52))
            d = ImageDraw.Draw(img)
            d.rectangle([80, 80, 1840, 1000], outline=(69, 224, 184), width=6)
            d.text((120, 120), time.strftime("MediaRemote %H:%M:%S"), fill=(255, 255, 255))
        sw, sh = img.size
        cur = cursor_pos()
        if cur:
            d = ImageDraw.Draw(img)
            x, y = cur
            r = max(6, sw // 160)
            d.ellipse([x - r, y - r, x + r, y + r], outline=(255, 255, 255), width=max(2, r // 3))
            d.ellipse([x - r // 3, y - r // 3, x + r // 3, y + r // 3], fill=(69, 224, 184))
        if sw > width:
            img = img.resize((width, max(1, round(sh * width / sw))), Image.BILINEAR)
        import io
        buf = io.BytesIO()
        img.convert("RGB").save(buf, "JPEG", quality=quality, optimize=False)
        return buf.getvalue(), sw, sh


_MOUSE = {"ldown": 0x2, "lup": 0x4, "rdown": 0x8, "rup": 0x10, "mdown": 0x20, "mup": 0x40}


def mouse_button(action):
    if not IS_WIN:
        print(f"[simulado] ratón {action}")
        return
    seq = {"lclick": ["ldown", "lup"], "rclick": ["rdown", "rup"], "mclick": ["mdown", "mup"],
           "dblclick": ["ldown", "lup", "ldown", "lup"]}.get(action, [action])
    for a in seq:
        ctypes.windll.user32.mouse_event(_MOUSE[a], 0, 0, 0, 0)


def scroll(dy=0, dx=0):
    if not IS_WIN:
        return
    if dy:
        ctypes.windll.user32.mouse_event(0x0800, 0, 0, ctypes.c_uint32(int(dy)).value, 0)
    if dx:
        ctypes.windll.user32.mouse_event(0x01000, 0, 0, ctypes.c_uint32(int(dx)).value, 0)


# ---------------------------------------------------------------- hilo COM
# pycaw, winsdk y UI Automation viven en un único hilo para no mezclar apartamentos COM.
_jobs = queue.Queue()


def _com_worker():
    if IS_WIN:
        try:
            import comtypes
            comtypes.CoInitialize()
        except Exception:  # noqa: BLE001
            pass
    while True:
        fn, box, ev = _jobs.get()
        try:
            box["r"] = fn()
        except Exception as e:  # noqa: BLE001
            box["e"] = e
        ev.set()


def on_com(fn, timeout=3.0, default=None):
    box, ev = {}, threading.Event()
    _jobs.put((fn, box, ev))
    if not ev.wait(timeout):
        return default
    return box.get("r", default)


threading.Thread(target=_com_worker, daemon=True, name="com").start()


# ---------------------------------------------------------------- campo de texto enfocado (UIA)
_uia = None
_TEXT_TYPES = {50004: "edit", 50003: "combo", 50030: "document"}


def _uia_client():
    global _uia
    if _uia is not None:
        return _uia
    _uia = False
    if not IS_WIN:
        return _uia
    try:
        import comtypes.client
        try:
            from comtypes.gen import UIAutomationClient as UIA  # pre-generado en el .exe
        except ImportError:
            comtypes.client.GetModule("UIAutomationCore.dll")
            from comtypes.gen import UIAutomationClient as UIA
        _uia = (comtypes.client.CreateObject(UIA.CUIAutomation, interface=UIA.IUIAutomation), UIA)
    except Exception as e:  # noqa: BLE001
        print("UI Automation no disponible (sin detección de búsqueda):", e)
    return _uia


def focused_text():
    """¿Hay un cuadro de texto/búsqueda con el foco? Devuelve dict o {}."""
    cl = _uia_client()
    if not cl:
        return {}
    auto, UIA = cl
    try:
        el = auto.GetFocusedElement()
        if not el:
            return {"textFocus": False}
        ct = el.CurrentControlType
        kind = _TEXT_TYPES.get(ct)
        editable = False
        if kind in ("edit", "combo"):
            editable = True
            try:
                vp = el.GetCurrentPattern(10002)  # ValuePattern
                if vp:
                    vp = vp.QueryInterface(UIA.IUIAutomationValuePattern)
                    editable = not vp.CurrentIsReadOnly
            except Exception:  # noqa: BLE001
                pass
        if not editable:
            return {"textFocus": False}
        name = (el.CurrentName or "").strip()
        value = ""
        try:
            vp = el.GetCurrentPattern(10002)
            if vp:
                value = vp.QueryInterface(UIA.IUIAutomationValuePattern).CurrentValue or ""
        except Exception:  # noqa: BLE001
            pass
        isSearch = any(w in (name + " " + (el.CurrentAutomationId or "")).lower()
                       for w in ("search", "buscar", "busca", "query", "suche", "recherche"))
        return {"textFocus": True, "textName": name[:60], "textValue": value[:200], "isSearch": isSearch,
                "focusId": f"{el.CurrentProcessId}:{name}:{el.CurrentAutomationId}"}
    except Exception:  # noqa: BLE001
        return {"textFocus": False}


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
def _state():
    vol, muted = get_volume()
    st = {"volume": vol, "muted": muted, "exactVolume": vol is not None}
    st.update(now_playing())
    st.update(focused_text())
    return st


def state():
    return on_com(_state, timeout=3.0, default={"busy": True}) or {}


class Handler(BaseHTTPRequestHandler):
    server_version = "MediaRemote/" + VERSION
    protocol_version = "HTTP/1.1"  # keep-alive: el trackpad reutiliza la conexión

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
        self.send_header("Content-Length", "0")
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
        if u.path == "/m":  # trackpad
            try:
                dx, dy = float(q.get("dx", 0)), float(q.get("dy", 0))
                sx, sy = float(q.get("sx", 0)), float(q.get("sy", 0))
            except ValueError:
                return self._send(400, {"error": "valores"})
            if "ax" in q and "ay" in q:
                try:
                    mouse_abs(float(q["ax"]), float(q["ay"]))
                except ValueError:
                    return self._send(400, {"error": "valores"})
            if dx or dy:
                mouse_move(dx, dy)
            if sx or sy:
                scroll(dy=sy, dx=sx)
            if q.get("b"):
                if q["b"] not in ("lclick", "rclick", "mclick", "dblclick", *_MOUSE):
                    return self._send(400, {"error": "botón"})
                mouse_button(q["b"])
            return self._send(200, {"ok": True})
        if u.path == "/frame":
            res = frame_jpeg(q.get("w", "960"), q.get("q", "60"))
            if not res:
                return self._send(501, {"error": "Instala Pillow en el PC para la vista previa"})
            data, sw, sh = res
            self.send_response(200)
            self.send_header("Content-Type", "image/jpeg")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Expose-Headers", "X-Screen")
            self.send_header("X-Screen", f"{sw}x{sh}")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        if u.path == "/type":
            t = q.get("t", "")[:2000]
            back = min(200, int(q.get("back", "0") or 0))
            for _ in range(back):
                press(VK["backspace"])
            type_text(t)
            if q.get("enter") == "1":
                press(VK["enter"])
            return self._send(200, {"ok": True})
        if u.path == "/cmd":
            a = q.get("a", "")
            if a in ("seekfwd", "seekback"):
                d = 10 if a == "seekfwd" else -10
                on_com(lambda: seek(d))
            elif a == "volset":
                v = q.get("v", "50")
                if not on_com(lambda: set_volume(v), default=False):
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
        os.system("title MediaRemote")
    on_com(endpoint, timeout=8)
    on_com(_smtc_module, timeout=8)
    on_com(_uia_client, timeout=15)
    ThreadingHTTPServer.daemon_threads = True
    srv = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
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
