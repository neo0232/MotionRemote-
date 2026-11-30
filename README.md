# MediaRemote

Controla los reproductores de tu PC con Windows desde el celular: play/pausa, anterior/siguiente, ±10 s, volumen exacto, silencio, atajos (espacio, flechas, pantalla completa, Esc…), **trackpad** (mover, clic, clic derecho con 2 dedos, desplazar con 2 dedos, mantener para arrastrar) y **teclado en vivo** que se abre solo cuando el PC detecta un cuadro de búsqueda o texto enfocado (UI Automation). Funciona con Spotify, YouTube en el navegador, VLC y cualquier app que responda a las teclas multimedia.

- `android/` — app Android (WebView + interfaz Motion Kit: cristal, tab bar *wave*, slider con resorte, PIN con OTP líquido).
- `pc-server/` — servidor Python para Windows (teclas multimedia; `pycaw` para volumen exacto y `winsdk` para título/artista).
- `.github/workflows/build.yml` — compila el APK y el `.exe` y los publica en *Releases* en cada push.

## Vista previa, mandos y escáner
- **Vista previa de la pantalla del PC a 60 fps** (captura DXGI por GPU + JPEG turbo + stream continuo) en 540p/720p/1080p/nativa, con pantalla completa (Control › Pantalla); tocar la imagen hace clic en ese punto, mantener = clic derecho, 2 dedos = desplazar.
- **Audio del PC en el celular, sin pérdida** (WASAPI loopback, PCM 48 kHz estéreo 32-bit, ~80 ms): salida PC / Celular / Ambos; en el celular sigue sonando con la pantalla apagada.
- **Mandos DualShock 4, DualSense y Xbox** conectados por Bluetooth al celular: botones y sticks configurables, perfiles (Multimedia, Ratón y teclado, Roku TV y los tuyos) y un perfil distinto para PC y para TV.
- **Escáner del Wi-Fi**: lista todos los equipos de la red (router, PCs, TVs, Chromecast, iPhone, impresoras, cámaras…) y marca los compatibles.

## Fuera de casa (datos móviles)
Instala **Tailscale** (gratis) en el PC y en el celular con la misma cuenta. MediaRemote en el PC muestra la IP remota `100.x.y.z`: escríbela en Dispositivos › “IP o nombre”. Funciona con datos móviles sin abrir puertos. El **ahorro de datos** baja la vista previa a 540p/30 fps y el audio a 16-bit cuando no hay Wi-Fi. Las TV Roku solo se controlan en la red de casa.

## TV Roku (HKPro, TCL, onn, Hisense Roku…)
La app habla directo con la TV por el protocolo oficial de Roku (ECP, puerto 8060), sin programa extra: descubrimiento automático (SSDP), play/pausa, retroceder/adelantar, volumen, encendido, control por gestos (deslizar = flechas, tocar = OK, 2 dedos = Atrás), teclado para los buscadores, apps instaladas y entradas HDMI.
En la TV activa: *Configuración › Sistema › Configuración avanzada del sistema › Control por aplicaciones móviles › Habilitado*.

## Uso
1. Descarga `MediaRemote.apk` y `MediaRemote-PC.exe` de la última Release.
2. Abre el `.exe` en el PC (permite *Redes privadas* en el firewall). Muestra IP y PIN.
3. En el celular: **Conexión → Buscar en mi red**, toca tu PC y escribe el PIN.
