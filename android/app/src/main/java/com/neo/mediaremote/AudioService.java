package com.neo.mediaremote;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioTrack;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

import java.io.BufferedInputStream;
import java.io.DataInputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.URLEncoder;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;

/**
 * Reproduce el audio del PC (PCM float32 estéreo 48 kHz, sin pérdida) en el celular.
 * Corre como servicio en primer plano para seguir sonando con la pantalla apagada.
 */
public class AudioService extends Service {
    public static volatile String status = "stopped";   // stopped | connecting | playing | error:<motivo>
    public static volatile int latencyMs = 0;
    public static volatile float level = 0f;
    public static volatile String host = "";

    private static final String CHANNEL = "audio";
    private static final int RATE = 48000;
    private volatile boolean running = false;
    private volatile boolean s16 = false;
    private volatile Socket sock;
    private Thread thread;
    private PowerManager.WakeLock wake;
    private WifiManager.WifiLock wifi;

    @Override
    public IBinder onBind(Intent intent) { return null; }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null || "stop".equals(intent.getAction())) {
            stopSelf();
            return START_NOT_STICKY;
        }
        String h = intent.getStringExtra("host");
        String pin = intent.getStringExtra("pin");
        String fmt = intent.getStringExtra("fmt");
        s16 = "s16".equals(fmt);
        if (h == null || pin == null) { stopSelf(); return START_NOT_STICKY; }
        goForeground(h);
        acquireLocks();
        restart(h, pin);
        return START_NOT_STICKY;
    }

    private void goForeground(String h) {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26 && nm != null) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, "Audio del PC", NotificationManager.IMPORTANCE_LOW);
            ch.setShowBadge(false);
            nm.createNotificationChannel(ch);
        }
        int imm = Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0;
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), imm);
        PendingIntent stop = PendingIntent.getService(this, 1, new Intent(this, AudioService.class).setAction("stop"), imm);
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, CHANNEL) : new Notification.Builder(this);
        Notification n = b.setSmallIcon(R.drawable.ic_stat_audio)
                .setContentTitle("Audio del PC en el celular")
                .setContentText((s16 ? "48 kHz 16-bit (ahorro de datos) · " : "Hi-Fi 48 kHz · ") + h)
                .setContentIntent(open)
                .setOngoing(true)
                .addAction(new Notification.Action.Builder(null, "Detener", stop).build())
                .build();
        if (Build.VERSION.SDK_INT >= 29) startForeground(7, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
        else startForeground(7, n);
    }

    private void acquireLocks() {
        try {
            if (wake == null) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                wake = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "mediaremote:audio");
                wake.setReferenceCounted(false);
            }
            wake.acquire(6 * 60 * 60 * 1000L);
            if (wifi == null) {
                WifiManager w = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                int mode = Build.VERSION.SDK_INT >= 29 ? WifiManager.WIFI_MODE_FULL_LOW_LATENCY : WifiManager.WIFI_MODE_FULL_HIGH_PERF;
                wifi = w.createWifiLock(mode, "mediaremote-audio");
                wifi.setReferenceCounted(false);
            }
            wifi.acquire();
        } catch (Exception ignored) { }
    }

    private void restart(String h, String pin) {
        stopThread();
        host = h;
        running = true;
        thread = new Thread(() -> loop(h, pin), "audio-pc");
        thread.setPriority(Thread.MAX_PRIORITY);
        thread.start();
    }

    private void stopThread() {
        running = false;
        Socket s = sock;
        if (s != null) { try { s.close(); } catch (Exception ignored) { } }
        if (thread != null) { try { thread.join(800); } catch (InterruptedException ignored) { } }
        thread = null;
    }

    private AudioTrack buildTrack() {
        int enc = s16 ? AudioFormat.ENCODING_PCM_16BIT : AudioFormat.ENCODING_PCM_FLOAT;
        int bps = s16 ? 2 : 4;
        int min = AudioTrack.getMinBufferSize(RATE, AudioFormat.CHANNEL_OUT_STEREO, enc);
        int target = Math.max(min * 2, RATE * 2 * bps * (s16 ? 120 : 60) / 1000);   // ~60 ms (más colchón con datos móviles)
        AudioTrack.Builder b = new AudioTrack.Builder()
                .setAudioAttributes(new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build())
                .setAudioFormat(new AudioFormat.Builder()
                        .setEncoding(enc)
                        .setSampleRate(RATE)
                        .setChannelMask(AudioFormat.CHANNEL_OUT_STEREO).build())
                .setBufferSizeInBytes(target)
                .setTransferMode(AudioTrack.MODE_STREAM);
        if (Build.VERSION.SDK_INT >= 26) b.setPerformanceMode(AudioTrack.PERFORMANCE_MODE_LOW_LATENCY);
        return b.build();
    }

    private void loop(String h, String pin) {
        while (running) {
            AudioTrack track = null;
            try {
                status = "connecting";
                String[] hp = h.split(":");
                Socket s = new Socket();
                s.setTcpNoDelay(true);
                s.setReceiveBufferSize(96 * 1024);
                s.connect(new InetSocketAddress(hp[0], Integer.parseInt(hp[1])), 3000);
                s.setSoTimeout(6000);
                sock = s;
                OutputStream o = s.getOutputStream();
                o.write(("GET /audio?fmt=" + (s16 ? "s16" : "f32") + "&k=" + URLEncoder.encode(pin, "UTF-8") + " HTTP/1.1\r\nHost: " + h
                        + "\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
                o.flush();
                DataInputStream in = new DataInputStream(new BufferedInputStream(s.getInputStream(), 65536));
                String first = readLine(in);
                if (!first.contains(" 200")) throw new Exception(first.contains("401") ? "PIN" : "HTTP");
                while (!readLine(in).isEmpty()) { /* cabeceras */ }

                track = buildTrack();
                track.play();
                status = "playing";
                int bufMs = track.getBufferSizeInFrames() * 1000 / RATE;
                byte[] b = new byte[16384];
                float[] f = new float[4096];
                short[] sh = new short[4096];
                int bps = s16 ? 2 : 4;
                while (running) {
                    int len = in.readInt();
                    if (len <= 0 || len > (1 << 20)) throw new Exception("trama");
                    if (b.length < len) b = new byte[len];
                    in.readFully(b, 0, len);
                    int n = len / bps;
                    // Si se acumuló retraso en la red, saltamos bloques para volver a ~tiempo real.
                    int backlog = in.available();
                    latencyMs = bufMs + backlog * 1000 / (RATE * 2 * bps) + 20;
                    if (backlog > (s16 ? 8 : 5) * (len + 4)) continue;
                    float peak = 0f;
                    if (s16) {
                        if (sh.length < n) sh = new short[n];
                        ByteBuffer.wrap(b, 0, len).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer().get(sh, 0, n);
                        for (int i = 0; i < n; i += 16) { float v = Math.abs(sh[i]) / 32768f; if (v > peak) peak = v; }
                        level = peak;
                        track.write(sh, 0, n, AudioTrack.WRITE_BLOCKING);
                    } else {
                        if (f.length < n) f = new float[n];
                        ByteBuffer.wrap(b, 0, len).order(ByteOrder.LITTLE_ENDIAN).asFloatBuffer().get(f, 0, n);
                        for (int i = 0; i < n; i += 16) { float v = Math.abs(f[i]); if (v > peak) peak = v; }
                        level = peak;
                        track.write(f, 0, n, AudioTrack.WRITE_BLOCKING);
                    }
                }
            } catch (Exception e) {
                if (running) status = "error:" + (e.getMessage() != null && e.getMessage().equals("PIN") ? "PIN" : e.getClass().getSimpleName());
            } finally {
                if (track != null) { try { track.pause(); track.flush(); track.release(); } catch (Exception ignored) { } }
                Socket s = sock;
                if (s != null) { try { s.close(); } catch (Exception ignored) { } }
                sock = null;
                level = 0f;
            }
            if (running) { try { Thread.sleep(1000); } catch (InterruptedException ignored) { } }
        }
        status = "stopped";
    }

    private static String readLine(DataInputStream in) throws Exception {
        StringBuilder sb = new StringBuilder();
        int c;
        while ((c = in.read()) != -1) {
            if (c == '\n') break;
            if (c != '\r') sb.append((char) c);
            if (sb.length() > 4096) throw new Exception("cabecera");
        }
        if (c == -1 && sb.length() == 0) throw new Exception("cerrado");
        return sb.toString();
    }

    @Override
    public void onDestroy() {
        stopThread();
        status = "stopped";
        latencyMs = 0;
        try { if (wake != null && wake.isHeld()) wake.release(); } catch (Exception ignored) { }
        try { if (wifi != null && wifi.isHeld()) wifi.release(); } catch (Exception ignored) { }
        if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE); else stopForeground(true);
        super.onDestroy();
    }
}
