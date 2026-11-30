package com.neo.mediaremote;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.graphics.Color;
import android.os.Bundle;
import android.view.View;
import android.view.WindowManager;
import android.view.inputmethod.InputMethodManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import android.content.Context;
import android.hardware.input.InputManager;
import android.net.DhcpInfo;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.view.InputDevice;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.net.wifi.WifiManager;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.channels.SelectionKey;
import java.nio.channels.Selector;
import java.nio.channels.SocketChannel;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashSet;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.util.Collections;

public class MainActivity extends Activity {
    private WebView web;
    private final ExecutorService pool = Executors.newFixedThreadPool(48);
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final float[] axes = new float[8];
    private boolean axesPending = false;
    private int axesDev = -1;
    private InputManager inputManager;
    private WifiManager.WifiLock wifiLock;
    private final InputManager.InputDeviceListener padListener = new InputManager.InputDeviceListener() {
        @Override public void onInputDeviceAdded(int id) { notifyPads(); }
        @Override public void onInputDeviceRemoved(int id) { notifyPads(); }
        @Override public void onInputDeviceChanged(int id) { notifyPads(); }
    };

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
        getWindow().setStatusBarColor(Color.parseColor("#0A0D16"));
        getWindow().setNavigationBarColor(Color.parseColor("#0A0D16"));

        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#0A0D16"));
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        web.setWebViewClient(new WebViewClient());
        web.setWebChromeClient(new WebChromeClient());
        web.addJavascriptInterface(new Bridge(), "Android");
        setContentView(web);
        web.loadUrl("file:///android_asset/index.html");

        inputManager = (InputManager) getSystemService(Context.INPUT_SERVICE);
        if (inputManager != null) inputManager.registerInputDeviceListener(padListener, ui);
    }

    // ------------------------------------------------------------ mandos (DualShock 4, DualSense, Xbox…)
    private static boolean isPad(InputDevice d) {
        if (d == null || d.isVirtual()) return false;
        int s = d.getSources();
        return (s & InputDevice.SOURCE_GAMEPAD) == InputDevice.SOURCE_GAMEPAD
                || (s & InputDevice.SOURCE_JOYSTICK) == InputDevice.SOURCE_JOYSTICK;
    }

    private static String buttonName(int code) {
        switch (code) {
            case KeyEvent.KEYCODE_BUTTON_A: return "A";
            case KeyEvent.KEYCODE_BUTTON_B: return "B";
            case KeyEvent.KEYCODE_BUTTON_X: return "X";
            case KeyEvent.KEYCODE_BUTTON_Y: return "Y";
            case KeyEvent.KEYCODE_BUTTON_L1: return "LB";
            case KeyEvent.KEYCODE_BUTTON_R1: return "RB";
            case KeyEvent.KEYCODE_BUTTON_L2: return "LT";
            case KeyEvent.KEYCODE_BUTTON_R2: return "RT";
            case KeyEvent.KEYCODE_BUTTON_THUMBL: return "LS";
            case KeyEvent.KEYCODE_BUTTON_THUMBR: return "RS";
            case KeyEvent.KEYCODE_BUTTON_START: return "START";
            case KeyEvent.KEYCODE_BUTTON_SELECT: return "BACK";
            case KeyEvent.KEYCODE_BUTTON_MODE: return "HOME";
            case KeyEvent.KEYCODE_DPAD_UP: return "UP";
            case KeyEvent.KEYCODE_DPAD_DOWN: return "DOWN";
            case KeyEvent.KEYCODE_DPAD_LEFT: return "LEFT";
            case KeyEvent.KEYCODE_DPAD_RIGHT: return "RIGHT";
            default: return null;
        }
    }

    private void js(String code) { ui.post(() -> web.evaluateJavascript(code, null)); }

    private void notifyPads() { js("window.__padDevices && window.__padDevices()"); }

    @Override
    public boolean dispatchKeyEvent(KeyEvent e) {
        InputDevice d = e.getDevice();
        if (isPad(d)) {
            int code = e.getKeyCode();
            if (code == KeyEvent.KEYCODE_BACK) code = KeyEvent.KEYCODE_BUTTON_B;
            String b = buttonName(code);
            if (b != null) {
                int act = e.getAction();
                if (e.getRepeatCount() == 0 && (act == KeyEvent.ACTION_DOWN || act == KeyEvent.ACTION_UP)) {
                    js("window.__pad && window.__pad({t:'btn',b:'" + b + "',down:" + (act == KeyEvent.ACTION_DOWN) + ",dev:" + d.getId() + "})");
                }
                return true;
            }
        }
        return super.dispatchKeyEvent(e);
    }

    private static boolean has(InputDevice d, int axis) { return d != null && d.getMotionRange(axis) != null; }

    private final Runnable flushAxes = () -> {
        axesPending = false;
        StringBuilder sb = new StringBuilder("window.__pad && window.__pad({t:'axes',dev:" + axesDev + ",a:[");
        for (int i = 0; i < axes.length; i++) { if (i > 0) sb.append(','); sb.append(Math.round(axes[i] * 1000) / 1000f); }
        js(sb.append("]})").toString());
    };

    @Override
    public boolean dispatchGenericMotionEvent(MotionEvent e) {
        InputDevice d = e.getDevice();
        if ((e.getSource() & InputDevice.SOURCE_JOYSTICK) == InputDevice.SOURCE_JOYSTICK
                && e.getAction() == MotionEvent.ACTION_MOVE && isPad(d)) {
            boolean modern = has(d, MotionEvent.AXIS_RZ) && (has(d, MotionEvent.AXIS_LTRIGGER) || has(d, MotionEvent.AXIS_BRAKE));
            axes[0] = e.getAxisValue(MotionEvent.AXIS_X);
            axes[1] = e.getAxisValue(MotionEvent.AXIS_Y);
            if (modern || !has(d, MotionEvent.AXIS_RX)) {
                axes[2] = e.getAxisValue(MotionEvent.AXIS_Z);
                axes[3] = e.getAxisValue(MotionEvent.AXIS_RZ);
                axes[4] = Math.max(e.getAxisValue(MotionEvent.AXIS_LTRIGGER), e.getAxisValue(MotionEvent.AXIS_BRAKE));
                axes[5] = Math.max(e.getAxisValue(MotionEvent.AXIS_RTRIGGER), e.getAxisValue(MotionEvent.AXIS_GAS));
            } else { // mapeo antiguo de DualShock 4: gatillos en RX/RY (-1..1)
                axes[2] = e.getAxisValue(MotionEvent.AXIS_Z);
                axes[3] = e.getAxisValue(MotionEvent.AXIS_RZ);
                axes[4] = (e.getAxisValue(MotionEvent.AXIS_RX) + 1f) / 2f;
                axes[5] = (e.getAxisValue(MotionEvent.AXIS_RY) + 1f) / 2f;
            }
            axes[6] = e.getAxisValue(MotionEvent.AXIS_HAT_X);
            axes[7] = e.getAxisValue(MotionEvent.AXIS_HAT_Y);
            axesDev = d.getId();
            if (!axesPending) { axesPending = true; ui.postDelayed(flushAxes, 16); }
            return true;
        }
        return super.dispatchGenericMotionEvent(e);
    }

    /** Entrega un resultado asíncrono a JS: window.__nativeCb(id, status, body). */
    private void deliver(String id, int status, String body) {
        String js = "window.__nativeCb && window.__nativeCb(" + JSONObject.quote(id) + "," + status + "," + JSONObject.quote(body == null ? "" : body) + ")";
        runOnUiThread(() -> web.evaluateJavascript(js, null));
    }

    private static String readAll(InputStream in) throws Exception {
        if (in == null) return "";
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        in.close();
        return out.toString("UTF-8");
    }

    /** Puente JS → nativo: HTTP sin CORS, descubrimiento SSDP, IP local y teclado en pantalla. */
    public class Bridge {
        /** HTTP asíncrono (para la TV Roku, que no envía cabeceras CORS). */
        @JavascriptInterface
        public void request(String id, String method, String url, String body, int timeoutMs) {
            pool.execute(() -> {
                HttpURLConnection c = null;
                try {
                    c = (HttpURLConnection) new URL(url).openConnection();
                    c.setRequestMethod(method);
                    c.setConnectTimeout(timeoutMs);
                    c.setReadTimeout(timeoutMs);
                    c.setUseCaches(false);
                    if ("POST".equals(method)) {
                        byte[] data = (body == null ? "" : body).getBytes(StandardCharsets.UTF_8);
                        c.setDoOutput(true);
                        c.setFixedLengthStreamingMode(data.length);
                        OutputStream os = c.getOutputStream();
                        os.write(data);
                        os.close();
                    }
                    int code = c.getResponseCode();
                    String text = readAll(code >= 400 ? c.getErrorStream() : c.getInputStream());
                    deliver(id, code, text);
                } catch (Exception e) {
                    deliver(id, 0, e.getClass().getSimpleName());
                } finally {
                    if (c != null) c.disconnect();
                }
            });
        }

        /** Audio del PC en el celular (servicio nativo en primer plano). */
        @JavascriptInterface
        public void audioStart(String host, String pin) { audioStartFmt(host, pin, "f32"); }

        @JavascriptInterface
        public void audioStartFmt(String host, String pin, String fmt) {
            runOnUiThread(() -> {
                if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)
                        != android.content.pm.PackageManager.PERMISSION_GRANTED) {
                    requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS}, 11);
                }
                android.content.Intent i = new android.content.Intent(MainActivity.this, AudioService.class)
                        .putExtra("host", host).putExtra("pin", pin).putExtra("fmt", fmt);
                if (Build.VERSION.SDK_INT >= 26) startForegroundService(i); else startService(i);
            });
        }

        @JavascriptInterface
        public void audioStop() {
            runOnUiThread(() -> stopService(new android.content.Intent(MainActivity.this, AudioService.class)));
        }

        @JavascriptInterface
        public String audioStatus() {
            JSONObject o = new JSONObject();
            try {
                o.put("status", AudioService.status);
                o.put("latency", AudioService.latencyMs);
                o.put("level", AudioService.level);
                o.put("host", AudioService.host);
            } catch (Exception ignored) { }
            return o.toString();
        }

        /** Streaming de pantalla: Wi-Fi en modo baja latencia y pantalla siempre encendida. */
        @JavascriptInterface
        public void streaming(boolean on) {
            runOnUiThread(() -> {
                if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            });
            try {
                if (wifiLock == null) {
                    WifiManager w = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                    if (w == null) return;
                    int mode = Build.VERSION.SDK_INT >= 29 ? WifiManager.WIFI_MODE_FULL_LOW_LATENCY : WifiManager.WIFI_MODE_FULL_HIGH_PERF;
                    wifiLock = w.createWifiLock(mode, "mediaremote-stream");
                    wifiLock.setReferenceCounted(false);
                }
                if (on) wifiLock.acquire();
                else if (wifiLock.isHeld()) wifiLock.release();
            } catch (Exception ignored) { }
        }

        /** Pantalla completa sin barras del sistema (vista previa ampliada). */
        @JavascriptInterface
        public void immersive(boolean on) {
            immersiveLandscape(on, true);
        }

        /** Igual que immersive, eligiendo si se fuerza la orientación horizontal. */
        @JavascriptInterface
        public void immersiveLandscape(boolean on, boolean landscape) {
            runOnUiThread(() -> {
                setRequestedOrientation(on && landscape ? android.content.pm.ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                        : android.content.pm.ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
                if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                View d = getWindow().getDecorView();
                if (on) d.setSystemUiVisibility(View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                        | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN);
                else d.setSystemUiVisibility(0);
            });
        }

        /** Abre un enlace en el navegador o en Play Store. */
        @JavascriptInterface
        public void openUrl(String url) {
            runOnUiThread(() -> {
                try { startActivity(new android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse(url))); }
                catch (Exception ignored) { }
            });
        }

        /** Mandos conectados al celular. */
        @JavascriptInterface
        public String gamepads() {
            JSONArray a = new JSONArray();
            for (int id : InputDevice.getDeviceIds()) {
                InputDevice d = InputDevice.getDevice(id);
                if (!isPad(d)) continue;
                try {
                    JSONObject o = new JSONObject();
                    o.put("id", id);
                    o.put("name", d.getName());
                    o.put("vendor", d.getVendorId());
                    o.put("product", d.getProductId());
                    a.put(o);
                } catch (Exception ignored) { }
            }
            return a.toString();
        }

        /** Vibración del mando (si lo soporta). */
        @JavascriptInterface
        public void rumble(int deviceId, int ms) {
            try {
                InputDevice d = InputDevice.getDevice(deviceId);
                if (d == null) return;
                android.os.Vibrator v = d.getVibrator();
                if (v != null && v.hasVibrator()) v.vibrate(Math.max(10, Math.min(ms, 400)));
            } catch (Exception ignored) { }
        }

        /** Red Wi-Fi actual: IP del celular, puerta de enlace y modelo. */
        @JavascriptInterface
        public String netInfo() {
            JSONObject o = new JSONObject();
            try {
                o.put("ip", getLocalIp());
                o.put("model", Build.MANUFACTURER + " " + Build.MODEL);
                android.net.ConnectivityManager cm = (android.net.ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
                if (cm != null) {
                    boolean wifiOn = false, cell = false, vpn = false;
                    for (android.net.Network n : cm.getAllNetworks()) {
                        android.net.NetworkCapabilities c = cm.getNetworkCapabilities(n);
                        if (c == null) continue;
                        if (c.hasTransport(android.net.NetworkCapabilities.TRANSPORT_WIFI) || c.hasTransport(android.net.NetworkCapabilities.TRANSPORT_ETHERNET)) wifiOn = true;
                        if (c.hasTransport(android.net.NetworkCapabilities.TRANSPORT_CELLULAR)) cell = true;
                        if (c.hasTransport(android.net.NetworkCapabilities.TRANSPORT_VPN)) vpn = true;
                    }
                    o.put("wifi", wifiOn);
                    o.put("cellular", cell);
                    o.put("vpn", vpn);
                    o.put("metered", cm.isActiveNetworkMetered());
                }
                WifiManager w = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                if (w != null) {
                    DhcpInfo di = w.getDhcpInfo();
                    if (di != null && di.gateway != 0) {
                        int g = di.gateway;
                        o.put("gateway", (g & 0xff) + "." + ((g >> 8) & 0xff) + "." + ((g >> 16) & 0xff) + "." + ((g >> 24) & 0xff));
                    }
                }
            } catch (Exception ignored) { }
            return o.toString();
        }

        /** Sondea varios puertos TCP de una IP a la vez (NIO). Un "rechazado" también prueba que el equipo existe. */
        @JavascriptInterface
        public void probeHost(String id, String ip, String portsCsv, int timeoutMs) {
            pool.execute(() -> {
                JSONArray open = new JSONArray();
                boolean alive = false;
                Selector sel = null;
                List<SocketChannel> chans = new ArrayList<>();
                try {
                    sel = Selector.open();
                    for (String p : portsCsv.split(",")) {
                        int port = Integer.parseInt(p.trim());
                        SocketChannel ch = SocketChannel.open();
                        chans.add(ch);
                        ch.configureBlocking(false);
                        try {
                            if (ch.connect(new InetSocketAddress(ip, port))) { open.put(port); alive = true; }
                            else ch.register(sel, SelectionKey.OP_CONNECT, port);
                        } catch (IOException ex) { if (refused(ex)) alive = true; }
                    }
                    long end = System.currentTimeMillis() + timeoutMs;
                    while (!sel.keys().isEmpty()) {
                        long left = end - System.currentTimeMillis();
                        if (left <= 0) break;
                        if (sel.select(left) == 0) continue;
                        Iterator<SelectionKey> it = sel.selectedKeys().iterator();
                        while (it.hasNext()) {
                            SelectionKey k = it.next();
                            it.remove();
                            SocketChannel ch = (SocketChannel) k.channel();
                            try { if (ch.finishConnect()) { open.put((int) (Integer) k.attachment()); alive = true; } }
                            catch (IOException ex) { if (refused(ex)) alive = true; }
                            k.cancel();
                        }
                    }
                } catch (Exception ignored) {
                } finally {
                    for (SocketChannel ch : chans) { try { ch.close(); } catch (Exception ignored) { } }
                    if (sel != null) { try { sel.close(); } catch (Exception ignored) { } }
                }
                JSONObject out = new JSONObject();
                try { out.put("ip", ip); out.put("alive", alive); out.put("open", open); } catch (Exception ignored) { }
                deliver(id, 200, out.toString());
            });
        }

        /** Nombre del equipo por DNS inverso (lo que el router conoce). */
        @JavascriptInterface
        public void resolveName(String id, String ip) {
            pool.execute(() -> {
                String n = "";
                try { String h = InetAddress.getByName(ip).getCanonicalHostName(); if (h != null && !h.equals(ip)) n = h; }
                catch (Exception ignored) { }
                deliver(id, 200, n);
            });
        }

        /** SSDP M-SEARCH (p. ej. "roku:ecp" o "ssdp:all"). Devuelve [{loc, server, st, ip}]. */
        @JavascriptInterface
        public void ssdp(String id, String st, int timeoutMs) {
            pool.execute(() -> {
                WifiManager wifi = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                WifiManager.MulticastLock lock = null;
                Set<String> found = new LinkedHashSet<>();
                JSONArray result = new JSONArray();
                try {
                    if (wifi != null) { lock = wifi.createMulticastLock("mediaremote-ssdp"); lock.setReferenceCounted(false); lock.acquire(); }
                    String msg = "M-SEARCH * HTTP/1.1\r\nHost: 239.255.255.250:1900\r\nMan: \"ssdp:discover\"\r\nST: " + st + "\r\nMX: 2\r\n\r\n";
                    byte[] data = msg.getBytes(StandardCharsets.US_ASCII);
                    DatagramSocket sock = new DatagramSocket();
                    sock.setSoTimeout(400);
                    InetAddress group = InetAddress.getByName("239.255.255.250");
                    long end = System.currentTimeMillis() + timeoutMs;
                    int sent = 0;
                    byte[] buf = new byte[2048];
                    while (System.currentTimeMillis() < end) {
                        if (sent < 3) { sock.send(new DatagramPacket(data, data.length, group, 1900)); sent++; }
                        try {
                            DatagramPacket p = new DatagramPacket(buf, buf.length);
                            sock.receive(p);
                            String resp = new String(p.getData(), 0, p.getLength(), StandardCharsets.US_ASCII);
                            String loc = "", server = "", stv = "";
                            for (String line : resp.split("\r?\n")) {
                                String low = line.toLowerCase(Locale.ROOT);
                                if (low.startsWith("location:")) loc = line.substring(9).trim();
                                else if (low.startsWith("server:")) server = line.substring(7).trim();
                                else if (low.startsWith("st:")) stv = line.substring(3).trim();
                            }
                            String key = p.getAddress().getHostAddress() + "|" + loc;
                            if (found.add(key)) {
                                JSONObject o = new JSONObject();
                                o.put("loc", loc); o.put("server", server); o.put("st", stv); o.put("ip", p.getAddress().getHostAddress());
                                result.put(o);
                            }
                        } catch (SocketTimeoutException ignored) { }
                    }
                    sock.close();
                } catch (Exception ignored) {
                } finally {
                    if (lock != null) lock.release();
                }
                deliver(id, 200, result.toString());
            });
        }

        @JavascriptInterface
        public void showKeyboard() {
            runOnUiThread(() -> {
                web.requestFocus();
                InputMethodManager imm = (InputMethodManager) getSystemService(INPUT_METHOD_SERVICE);
                if (imm != null) imm.showSoftInput(web, InputMethodManager.SHOW_IMPLICIT);
                // segundo intento: el foco del <input> llega un frame después
                web.postDelayed(() -> {
                    if (imm != null) imm.showSoftInput(web, InputMethodManager.SHOW_IMPLICIT);
                }, 150);
            });
        }

        @JavascriptInterface
        public void hideKeyboard() {
            runOnUiThread(() -> {
                InputMethodManager imm = (InputMethodManager) getSystemService(INPUT_METHOD_SERVICE);
                if (imm != null) imm.hideSoftInputFromWindow(web.getWindowToken(), 0);
            });
        }

        @JavascriptInterface
        public String getLocalIp() {
            String fallback = "";
            try {
                for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                    if (!ni.isUp() || ni.isLoopback()) continue;
                    String name = ni.getName().toLowerCase();
                    for (InetAddress a : Collections.list(ni.getInetAddresses())) {
                        if (!(a instanceof Inet4Address) || a.isLoopbackAddress()) continue;
                        String ip = a.getHostAddress();
                        if (name.startsWith("wlan") || name.startsWith("eth")) return ip;
                        if (a.isSiteLocalAddress() && fallback.isEmpty()) fallback = ip;
                    }
                }
            } catch (Exception ignored) { }
            return fallback;
        }
    }

    @Override
    public void onBackPressed() {
        web.evaluateJavascript("window.onBack && window.onBack()", value -> {
            if (!"true".equals(value)) MainActivity.super.onBackPressed();
        });
    }

    private static boolean refused(IOException e) {
        String m = String.valueOf(e.getMessage()).toLowerCase(Locale.ROOT);
        return m.contains("refused") || m.contains("econnrefused") || m.contains("reset");
    }

    @Override
    protected void onDestroy() {
        if (inputManager != null) inputManager.unregisterInputDeviceListener(padListener);
        pool.shutdownNow();
        super.onDestroy();
    }

    @Override
    protected void onResume() { super.onResume(); web.onResume(); }

    @Override
    protected void onPause() {
        try { if (wifiLock != null && wifiLock.isHeld()) wifiLock.release(); } catch (Exception ignored) { }
        web.onPause();
        super.onPause();
    }
}
