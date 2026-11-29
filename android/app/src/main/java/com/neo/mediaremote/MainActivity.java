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
import android.net.wifi.WifiManager;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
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

        /** SSDP M-SEARCH (p. ej. ST "roku:ecp"). Devuelve JSON con las URLs Location encontradas. */
        @JavascriptInterface
        public void ssdp(String id, String st, int timeoutMs) {
            pool.execute(() -> {
                WifiManager wifi = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                WifiManager.MulticastLock lock = null;
                Set<String> found = new LinkedHashSet<>();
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
                            for (String line : resp.split("\r?\n")) {
                                if (line.toLowerCase(Locale.ROOT).startsWith("location:")) found.add(line.substring(9).trim());
                            }
                        } catch (SocketTimeoutException ignored) { }
                    }
                    sock.close();
                } catch (Exception ignored) {
                } finally {
                    if (lock != null) lock.release();
                }
                deliver(id, 200, new JSONArray(found).toString());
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

    @Override
    protected void onDestroy() { pool.shutdownNow(); super.onDestroy(); }

    @Override
    protected void onResume() { super.onResume(); web.onResume(); }

    @Override
    protected void onPause() { web.onPause(); super.onPause(); }
}
