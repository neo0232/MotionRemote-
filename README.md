# MediaRemote

Controla los reproductores de tu PC con Windows desde el celular: play/pausa, anterior/siguiente, ±10 s, volumen exacto, silencio y atajos (espacio, flechas, pantalla completa, Esc…). Funciona con Spotify, YouTube en el navegador, VLC y cualquier app que responda a las teclas multimedia.

- `android/` — app Android (WebView + interfaz Motion Kit: cristal, tab bar *wave*, slider con resorte, PIN con OTP líquido).
- `pc-server/` — servidor Python para Windows (teclas multimedia; `pycaw` para volumen exacto y `winsdk` para título/artista).
- `.github/workflows/build.yml` — compila el APK y el `.exe` y los publica en *Releases* en cada push.

## Uso
1. Descarga `MediaRemote.apk` y `MediaRemote-PC.exe` de la última Release.
2. Abre el `.exe` en el PC (permite *Redes privadas* en el firewall). Muestra IP y PIN.
3. En el celular: **Conexión → Buscar en mi red**, toca tu PC y escribe el PIN.
