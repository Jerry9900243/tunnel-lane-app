package tw.tunnellane.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.Context;
import android.content.pm.PackageManager;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioFormat;
import android.media.AudioTrack;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.util.Log;
import android.view.InputDevice;
import android.view.MotionEvent;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.core.content.ContextCompat;
import androidx.webkit.WebViewAssetLoader;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 執行 car.html 的 WebView 引擎（車機畫面與背景語音共用）。
 * 提供：本機網頁檔、原生 HTTP（無 CORS）、語音（走導航語音音訊，車上喇叭播放並壓低音樂）、GPS 定位推送。
 */
public class LaneEngine {
    private static final String TAG = "LaneEngine";

    public interface Alerts { void show(String title, String body); }

    private final Context app;
    private final String mode;
    private final WebView web;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newCachedThreadPool();
    private Alerts alerts;
    private Runnable onReady;
    private boolean ready, destroyed;

    private TextToSpeech tts;
    private boolean ttsReady;
    private final List<String> pendingSpeech = new ArrayList<>();
    private AudioManager audio;
    private Object focusRequest;
    private int utterance;

    private LocationManager lm;
    private LocationListener listener;
    private long lastGpsAt;
    private int fixes;
    private volatile float speedMs = -1f;
    private volatile long speedAt;
    private Location prevLoc;
    private Runnable youtubeOpener, rearOpener;
    private java.util.function.Consumer<String> navTripListener;
    private String locError = "";
    private final Runnable diagTick = new Runnable() {
        @Override public void run() {
            if (destroyed) return;
            pushDiag();
            main.postDelayed(this, 3000);
        }
    };

    @SuppressLint("SetJavaScriptEnabled")
    public LaneEngine(Context viewContext, String mode) {
        this.app = viewContext.getApplicationContext();
        this.mode = mode;
        synchronized (ALL) { ALL.add(this); }
        web = new WebView(viewContext);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        web.setBackgroundColor(0xFF0B1220);

        final WebViewAssetLoader loader = new WebViewAssetLoader.Builder()
                .setDomain("localhost") // 與手機 App 同源 https://localhost → 共用 localStorage（TDX 金鑰、設定）
                .addPathHandler("/", this::asset)
                .build();
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (!"localhost".equals(u.getHost())) return null;
                if ("/__proxy".equals(u.getPath())) return proxy(u);
                return loader.shouldInterceptRequest(u);
            }

            // 網頁繪圖程序被系統回收（例如倒車顯影時記憶體吃緊）：不要讓整個 App 當掉，交給外面重建
            @Override
            public boolean onRenderProcessGone(WebView view, android.webkit.RenderProcessGoneDetail detail) {
                Log.w("LaneEngine", "WebView renderer gone; crashed=" + (detail != null && detail.didCrash()));
                if (onGone != null) main.post(onGone);
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                ready = true;
                if (onReady != null) onReady.run();
            }
        });
        web.addJavascriptInterface(new Bridge(), "LaneNative");
        web.loadUrl("https://localhost/car.html?mode=" + mode);
        audio = (AudioManager) app.getSystemService(Context.AUDIO_SERVICE);
        initTts();
        startLocation();
        startBaro();
        main.postDelayed(diagTick, 2000);
    }

    public WebView getView() { return web; }
    public void setYouTubeOpener(Runnable r) { youtubeOpener = r; }
    private java.util.function.IntConsumer shownSpeedListener;
    /** 左邊儀表顯示的時速（-1＝沒有） */
    public void setShownSpeedListener(java.util.function.IntConsumer l) { shownSpeedListener = l; }
    public void setRearOpener(Runnable r) { rearOpener = r; }
    /** 車機畫面：收到導航狀態（JSON）→ 送到儀表板／抬頭顯示器 */
    public void setNavTripListener(java.util.function.Consumer<String> l) { navTripListener = l; }

    /** 目前車速 km/h；沒有資料（或超過 10 秒沒更新）回傳 -1 */
    public float speedKmh() {
        if (speedMs < 0 || SystemClock.elapsedRealtime() - speedAt > 10000) return -1f;
        return speedMs * 3.6f;
    }
    public boolean isReady() { return ready; }
    public void setAlerts(Alerts a) { alerts = a; }
    private Runnable onGone;
    public void setOnGone(Runnable r) { onGone = r; }
    public void setOnReady(Runnable r) { onReady = r; if (ready && r != null) r.run(); }

    public void eval(String js) {
        main.post(() -> { if (!destroyed) web.evaluateJavascript(js, null); });
    }

    public void eval(String js, android.webkit.ValueCallback<String> cb) {
        main.post(() -> { if (!destroyed) web.evaluateJavascript(js, cb); });
    }

    /** 車機觸控點擊 → 轉成 WebView 的觸控事件 */
    public void tap(float x, float y) {
        if (destroyed) return;
        final long t = SystemClock.uptimeMillis();
        dispatch(t, t, MotionEvent.ACTION_DOWN, x, y);
        main.postDelayed(() -> dispatch(t, SystemClock.uptimeMillis(), MotionEvent.ACTION_UP, x, y), 40);
    }

    private void dispatch(long down, long time, int action, float x, float y) {
        if (destroyed) return;
        MotionEvent e = MotionEvent.obtain(down, time, action, x, y, 0);
        e.setSource(InputDevice.SOURCE_TOUCHSCREEN);
        web.dispatchTouchEvent(e);
        e.recycle();
    }

    // ── 氣壓計（判斷是否爬上高架）：換算成相對高度，每 2 秒傳給網頁 ──
    private android.hardware.SensorManager sm;
    private android.hardware.SensorEventListener baroListener;
    private volatile float baroAlt = Float.NaN;
    private final Runnable baroTick = new Runnable() {
        @Override public void run() {
            if (destroyed) return;
            if (!Float.isNaN(baroAlt)) eval("window.__nativeBaro&&window.__nativeBaro(" + baroAlt + ")");
            main.postDelayed(this, 2000);
        }
    };

    private void startBaro() {
        try {
            sm = (android.hardware.SensorManager) app.getSystemService(Context.SENSOR_SERVICE);
            android.hardware.Sensor p = sm == null ? null : sm.getDefaultSensor(android.hardware.Sensor.TYPE_PRESSURE);
            if (p == null) return; // 沒有氣壓計的手機就不用
            baroListener = new android.hardware.SensorEventListener() {
                @Override public void onSensorChanged(android.hardware.SensorEvent e) {
                    float alt = android.hardware.SensorManager.getAltitude(android.hardware.SensorManager.PRESSURE_STANDARD_ATMOSPHERE, e.values[0]);
                    baroAlt = Float.isNaN(baroAlt) ? alt : baroAlt * 0.8f + alt * 0.2f; // 平滑
                }
                @Override public void onAccuracyChanged(android.hardware.Sensor s, int a) { }
            };
            sm.registerListener(baroListener, p, android.hardware.SensorManager.SENSOR_DELAY_NORMAL);
            main.postDelayed(baroTick, 2000);
        } catch (Exception e) {
            Log.w(TAG, "氣壓計啟動失敗", e);
        }
    }

    public void destroy() {
        synchronized (ALL) { ALL.remove(this); }
        destroyed = true;
        releaseBootFocus();
        if (sm != null && baroListener != null) { try { sm.unregisterListener(baroListener); } catch (Exception ignored) { } }
        if (lm != null && listener != null) {
            try { lm.removeUpdates(listener); } catch (Exception ignored) { }
        }
        if (tts != null) { tts.stop(); tts.shutdown(); }
        abandonFocus();
        io.shutdownNow();
        main.removeCallbacksAndMessages(null);
        try {
            web.stopLoading();
            web.removeJavascriptInterface("LaneNative");
            if (web.getParent() instanceof android.view.ViewGroup) ((android.view.ViewGroup) web.getParent()).removeView(web);
            web.destroy();
        } catch (Exception ignored) { }
    }

    // ── 本機網頁檔（dist → assets/public）──
    private WebResourceResponse asset(String path) {
        if (path == null || path.isEmpty()) path = "index.html";
        try {
            InputStream is = app.getAssets().open("public/" + path);
            String mime = mime(path);
            boolean text = mime.startsWith("text/") || mime.contains("javascript") || mime.contains("json") || mime.contains("svg");
            return new WebResourceResponse(mime, text ? "utf-8" : null, is);
        } catch (IOException e) {
            return null;
        }
    }

    private static String mime(String p) {
        p = p.toLowerCase(Locale.ROOT);
        if (p.endsWith(".html")) return "text/html";
        if (p.endsWith(".js") || p.endsWith(".mjs")) return "text/javascript";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".json")) return "application/json";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".jpg") || p.endsWith(".jpeg")) return "image/jpeg";
        if (p.endsWith(".webp")) return "image/webp";
        if (p.endsWith(".woff2")) return "font/woff2";
        return "application/octet-stream";
    }

    // ── GET 代理：/__proxy?u=網址&h=標頭JSON（串流回傳，大檔也不吃記憶體）──
    private WebResourceResponse proxy(Uri u) {
        Map<String, String> hdr = new HashMap<>();
        hdr.put("Cache-Control", "no-store");
        try {
            String target = u.getQueryParameter("u");
            if (target == null || !(target.startsWith("https://") || target.startsWith("http://"))) throw new IOException("bad url");
            HttpURLConnection c = (HttpURLConnection) new URL(target).openConnection();
            c.setConnectTimeout(20000);
            c.setReadTimeout(40000);
            c.setInstanceFollowRedirects(true);
            applyHeaders(c, u.getQueryParameter("h"));
            int code = c.getResponseCode();
            InputStream is = code >= 400 ? c.getErrorStream() : c.getInputStream();
            if (is == null) is = new ByteArrayInputStream(new byte[0]);
            String ct = c.getContentType();
            String mime = "application/octet-stream", charset = null;
            if (ct != null) {
                String[] parts = ct.split(";");
                mime = parts[0].trim();
                for (String p : parts) {
                    p = p.trim();
                    if (p.toLowerCase(Locale.ROOT).startsWith("charset=")) charset = p.substring(8).replace("\"", "");
                }
            }
            if (code >= 300 && code < 400) code = 502;
            String reason = c.getResponseMessage();
            if (reason == null || reason.isEmpty()) reason = code < 400 ? "OK" : "Error";
            return new WebResourceResponse(mime, charset, code, reason, hdr, is);
        } catch (Exception e) {
            Log.w(TAG, "proxy failed", e);
            byte[] msg = String.valueOf(e.getMessage()).getBytes(StandardCharsets.UTF_8);
            return new WebResourceResponse("text/plain", "utf-8", 502, "Bad Gateway", hdr, new ByteArrayInputStream(msg));
        }
    }

    private static void applyHeaders(HttpURLConnection c, String json) {
        // 清楚標示是這個 App 發出的請求（OpenStreetMap 等公開服務要求；Android 預設的 Dalvik 識別常被拒絕）
        c.setRequestProperty("User-Agent", "TunnelLaneApp/1.0 (Android; github.com/Jerry9900243/tunnel-lane-app)");
        if (json == null || json.isEmpty()) return;
        try {
            JSONObject o = new JSONObject(json);
            Iterator<String> it = o.keys();
            while (it.hasNext()) {
                String k = it.next();
                c.setRequestProperty(k, o.optString(k));
            }
        } catch (Exception ignored) { }
    }

    private static byte[] readAll(InputStream is) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        int n;
        while ((n = is.read(buf)) > 0) out.write(buf, 0, n);
        return out.toByteArray();
    }

    // ── JS 介面 ──
    private class Bridge {
        /** 開機音（跟載入動畫同步，約 4 秒）：用媒體音訊播（立體聲、低音完整），經 Android Auto 從車上音響出來 */
        @JavascriptInterface
        public void playBootSound() { main.post(LaneEngine.this::playBootSound); }

        /** 提示音（叮咚）＋接著唸一句（例如測速照相提醒） */
        @JavascriptInterface
        public void chimeSay(String text) { chimeThenSay(false, text == null || text.isEmpty() ? null : text); }

        /** 手機電量（0～100；讀不到回 -1），給車機儀表右下顯示 */
        @JavascriptInterface
        public int battery() {
            try {
                android.os.BatteryManager bm = (android.os.BatteryManager) app.getSystemService(Context.BATTERY_SERVICE);
                int v = bm != null ? bm.getIntProperty(android.os.BatteryManager.BATTERY_PROPERTY_CAPACITY) : -1;
                return v >= 0 && v <= 100 ? v : -1;
            } catch (Exception e) { return -1; }
        }

        @JavascriptInterface
        public void httpPost(String id, String url, String headersJson, String body) {
            io.execute(() -> {
                int code = 0;
                String ct = "text/plain", text;
                try {
                    HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
                    c.setConnectTimeout(20000);
                    c.setReadTimeout(30000);
                    c.setRequestMethod("POST");
                    c.setDoOutput(true);
                    applyHeaders(c, headersJson);
                    try (OutputStream os = c.getOutputStream()) { os.write(body.getBytes(StandardCharsets.UTF_8)); }
                    code = c.getResponseCode();
                    InputStream is = code >= 400 ? c.getErrorStream() : c.getInputStream();
                    text = is == null ? "" : new String(readAll(is), StandardCharsets.UTF_8);
                    if (c.getContentType() != null) ct = c.getContentType();
                } catch (Exception e) {
                    code = 0;
                    text = String.valueOf(e.getMessage());
                }
                eval("window.__nativeHttpDone&&window.__nativeHttpDone(" + JSONObject.quote(id) + "," + code + ","
                        + JSONObject.quote(ct) + "," + JSONObject.quote(text) + ")");
            });
        }

        /**
         * 監視器截圖：連上監視器（單張 JPEG 或 MJPEG 串流都可），讀到第一張完整 JPEG 就斷線，
         * 以 data URL 回傳（window.__nativeSnapDone(id, dataUrl)；失敗回傳空字串）。最多 5 秒、3MB。
         */
        @JavascriptInterface
        public void snapshot(String id, String url) {
            io.execute(() -> {
                String out = "";
                HttpURLConnection c = null;
                try {
                    c = (HttpURLConnection) new URL(url).openConnection();
                    c.setConnectTimeout(4000);
                    c.setReadTimeout(5000);
                    c.setInstanceFollowRedirects(true);
                    c.setRequestProperty("User-Agent", "TunnelLaneApp/1.0 (Android; github.com/Jerry9900243/tunnel-lane-app)");
                    c.setUseCaches(false);
                    c.setRequestProperty("Cache-Control", "no-cache");
                    if (c.getResponseCode() < 400) {
                        InputStream is = c.getInputStream();
                        ByteArrayOutputStream buf = new ByteArrayOutputStream();
                        byte[] b = new byte[16384];
                        long deadline = SystemClock.elapsedRealtime() + 5000;
                        int start = -1, prev = -1, total = 0, n;
                        byte[] jpg = null;
                        outer:
                        while ((n = is.read(b)) > 0 && SystemClock.elapsedRealtime() < deadline && total < 3_000_000) {
                            int base = buf.size();
                            buf.write(b, 0, n);
                            total += n;
                            for (int i = 0; i < n; i++) {
                                int v = b[i] & 0xFF;
                                if (start < 0 && prev == 0xFF && v == 0xD8) start = base + i - 1;
                                else if (start >= 0 && prev == 0xFF && v == 0xD9) {
                                    byte[] all = buf.toByteArray();
                                    int end = base + i + 1;
                                    jpg = java.util.Arrays.copyOfRange(all, start, end);
                                    break outer;
                                }
                                prev = v;
                            }
                        }
                        if (jpg != null && jpg.length > 2000) {
                            out = "data:image/jpeg;base64," + android.util.Base64.encodeToString(jpg, android.util.Base64.NO_WRAP);
                        }
                    }
                } catch (Exception e) {
                    Log.w(TAG, "snapshot failed: " + e.getMessage());
                } finally {
                    if (c != null) { try { c.disconnect(); } catch (Exception ignored) { } }
                }
                eval("window.__nativeSnapDone&&window.__nativeSnapDone(" + JSONObject.quote(id) + "," + JSONObject.quote(out) + ")");
            });
        }

        @JavascriptInterface
        public void speak(String text) { main.post(() -> LaneEngine.this.speak(text)); }

        @JavascriptInterface
        public void notify(String title, String body) {
            main.post(() -> { if (alerts != null && !destroyed) alerts.show(title, body); });
        }

        @JavascriptInterface
        public String mode() { return mode; }

        @JavascriptInterface
        public void navTrip(String json) { main.post(() -> { if (navTripListener != null && !destroyed) navTripListener.accept(json); }); }

        @JavascriptInterface
        public void shownSpeed(int kmh) { main.post(() -> { if (shownSpeedListener != null && !destroyed) shownSpeedListener.accept(kmh); }); }

        @JavascriptInterface
        public void rearCam() { main.post(() -> { if (rearOpener != null && !destroyed) rearOpener.run(); }); }

        @JavascriptInterface
        public void openYouTube() { main.post(() -> { if (youtubeOpener != null && !destroyed) youtubeOpener.run(); }); }
    }

    // ── 語音：導航語音音訊類型，連著 Android Auto 時從車上喇叭播放，並暫時壓低音樂 ──
    private void initTts() {
        tts = new TextToSpeech(app, status -> {
            if (status != TextToSpeech.SUCCESS) return;
            int r = tts.setLanguage(Locale.TAIWAN);
            if (r == TextToSpeech.LANG_MISSING_DATA || r == TextToSpeech.LANG_NOT_SUPPORTED) tts.setLanguage(Locale.CHINESE);
            tts.setAudioAttributes(new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build());
            tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                @Override public void onStart(String id) { }
                @Override public void onDone(String id) { if (!tts.isSpeaking()) abandonFocus(); }
                @Override public void onError(String id) { abandonFocus(); }
            });
            main.post(() -> {
                ttsReady = true;
                for (String t : pendingSpeech) speak(t);
                pendingSpeech.clear();
            });
        });
    }

    /** 給車機畫面用：直接唸一句（例如「GPS已啟動」） */
    public void say(String text) { main.post(() -> speak(text)); }

    // ── 提示音＋語音：連上 Android Auto 的開機音、取得車上 GPS 的提示音（App 自己合成的音，不是錄音檔）──
    private long chimeBusyUntil;
    /** boot = true：開機音（上升掃頻＋三個鐘聲）；false：短提示音（叮咚）。播完接著唸 text */
    public void chimeThenSay(boolean boot, String text) {
        main.post(() -> {
            if (destroyed) return;
            long now = SystemClock.uptimeMillis();
            long wait = Math.max(0, chimeBusyUntil - now);       // 前一段還在播：排在後面，不會疊在一起
            short[] pcm = boot ? bootChime() : promptChime();
            int ms = pcm.length * 1000 / CHIME_SR;
            chimeBusyUntil = now + wait + ms + 150 + (text == null ? 0 : text.length() * 280L);
            main.postDelayed(() -> {
                if (destroyed) return;
                playPcm(pcm, ms);
                if (text != null) main.postDelayed(() -> speak(text), ms + 120);
            }, wait);
        });
    }

    private static final int CHIME_SR = 44100;

    public void playBootSound() {
        if (destroyed) return;
        try {
            android.media.MediaPlayer mp = new android.media.MediaPlayer();
            mp.setAudioAttributes(new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build());
            try (android.content.res.AssetFileDescriptor fd = app.getAssets().openFd("public/boot.mp3")) {
                mp.setDataSource(fd.getFileDescriptor(), fd.getStartOffset(), fd.getLength());
            } catch (IOException e) {
                // 檔案被壓縮、無法直接開：先複製到暫存再播
                java.io.File f = new java.io.File(app.getCacheDir(), "boot.mp3");
                try (InputStream in = app.getAssets().open("public/boot.mp3"); OutputStream out = new java.io.FileOutputStream(f)) {
                    byte[] b = new byte[8192]; int k; while ((k = in.read(b)) > 0) out.write(b, 0, k);
                }
                mp.setDataSource(f.getAbsolutePath());
            }
            mp.setOnCompletionListener(p -> { try { p.release(); } catch (Exception ignored) { } releaseBootFocus(); if (!tts.isSpeaking()) abandonFocus(); });
            mp.setOnErrorListener((p, w, x) -> { try { p.release(); } catch (Exception ignored) { } releaseBootFocus(); return true; });
            // 音樂正在播（例如 Android Auto 重新連上、音樂自動續播）：請音樂暫停幾秒讓開機音完整播完，播完自動繼續；沒音樂就照舊
            mp.setOnPreparedListener(p -> { requestBootFocus(); p.start(); if (!destroyed) web.evaluateJavascript("window.__bootGo&&window.__bootGo()", null); }); // 聲音開始響的同一刻叫動畫開始
            mp.prepareAsync();
        } catch (Exception e) { Log.w(TAG, "開機音播放失敗", e); }
    }

    private void playPcm(short[] pcm, int ms) {
        try {
            requestFocus();
            AudioTrack t = new AudioTrack.Builder()
                    .setAudioAttributes(new AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
                    .setAudioFormat(new AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                            .setSampleRate(CHIME_SR).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
                    .setTransferMode(AudioTrack.MODE_STATIC)
                    .setBufferSizeInBytes(pcm.length * 2).build();
            t.write(pcm, 0, pcm.length);
            t.play();
            main.postDelayed(() -> { try { t.release(); } catch (Exception ignored) { } if (!tts.isSpeaking()) abandonFocus(); }, ms + 400);
        } catch (Exception e) { Log.w(TAG, "提示音播放失敗", e); }
    }

    /** 鐘聲：基音＋泛音，快速起音、指數衰減 */
    private static void bell(float[] buf, double start, double f, double dur, double amp) {
        int s0 = (int) (start * CHIME_SR), n = (int) (dur * CHIME_SR);
        for (int i = 0; i < n && s0 + i < buf.length; i++) {
            double t = i / (double) CHIME_SR;
            double env = Math.min(1, t / 0.008) * Math.exp(-t * 4.2 / dur);
            double v = Math.sin(2 * Math.PI * f * t) + 0.35 * Math.sin(2 * Math.PI * f * 2 * t) * Math.exp(-t * 6) + 0.12 * Math.sin(2 * Math.PI * f * 3.01 * t) * Math.exp(-t * 9);
            buf[s0 + i] += (float) (amp * env * v);
        }
    }

    private static short[] toPcm(float[] buf) {
        float peak = 0.0001f;
        for (float v : buf) peak = Math.max(peak, Math.abs(v));
        short[] out = new short[buf.length];
        float k = 0.8f / peak * 32767f;
        for (int i = 0; i < buf.length; i++) out[i] = (short) Math.max(-32767, Math.min(32767, buf[i] * k));
        return out;
    }

    /** 開機音：0.3 秒上升掃頻（像雷達開機），接著三個上升鐘聲與最後的和弦，約 1.9 秒 */
    private static short[] bootChime() {
        float[] b = new float[(int) (1.95 * CHIME_SR)];
        double ph = 0;
        int sweepN = (int) (0.32 * CHIME_SR);
        for (int i = 0; i < sweepN; i++) {
            double t = i / (double) CHIME_SR, x = t / 0.32;
            double f = 520 * Math.pow(3, x);                       // 520 → 1560 Hz
            ph += 2 * Math.PI * f / CHIME_SR;
            double env = Math.min(1, t / 0.02) * (1 - 0.6 * x);
            b[i] += (float) (0.32 * env * (Math.sin(ph) + 0.25 * Math.sin(2 * ph)));
        }
        bell(b, 0.34, 659.3, 0.55, 0.55);    // E5
        bell(b, 0.50, 987.8, 0.55, 0.55);    // B5
        bell(b, 0.66, 1318.5, 1.0, 0.6);     // E6
        bell(b, 0.86, 1975.5, 1.05, 0.28);   // B6（和弦）
        bell(b, 0.86, 1661.2, 1.05, 0.22);   // G#6
        return toPcm(b);
    }

    /** 短提示音：叮咚（G5 → C6），約 0.6 秒 */
    private static short[] promptChime() {
        float[] b = new float[(int) (0.62 * CHIME_SR)];
        bell(b, 0.0, 784.0, 0.3, 0.6);
        bell(b, 0.14, 1046.5, 0.48, 0.6);
        return toPcm(b);
    }

    private void speak(String text) {
        if (destroyed || text == null || text.isEmpty()) return;
        if (!ttsReady) { pendingSpeech.add(text); return; }
        requestFocus();
        tts.speak(text, TextToSpeech.QUEUE_ADD, null, "lane" + (++utterance));
    }

    private void requestFocus() {
        if (audio == null) return;
        if (Build.VERSION.SDK_INT >= 26) {
            AudioFocusRequest req = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                    .setAudioAttributes(new AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
                    .build();
            focusRequest = req;
            audio.requestAudioFocus(req);
        } else {
            audio.requestAudioFocus(null, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK);
        }
    }

    private void requestBootFocus() {
        if (audio == null) return;
        boolean music = false;
        try { music = audio.isMusicActive(); } catch (Exception ignored) { }
        if (!music) { requestFocus(); return; }
        if (Build.VERSION.SDK_INT >= 26) {
            AudioFocusRequest req = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                    .setAudioAttributes(new AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_MEDIA)
                            .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build())
                    .build();
            bootFocus = req;
            audio.requestAudioFocus(req);
        } else {
            audio.requestAudioFocus(null, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT);
        }
    }
    private Object bootFocus;
    /** 開機音播完：把「暫停音樂」還回去（跟語音的焦點分開，避免音樂一直停著） */
    private void releaseBootFocus() {
        if (audio == null) return;
        if (Build.VERSION.SDK_INT >= 26) { if (bootFocus != null) { audio.abandonAudioFocusRequest((AudioFocusRequest) bootFocus); bootFocus = null; } }
    }

    private void abandonFocus() {
        if (audio == null) return;
        if (Build.VERSION.SDK_INT >= 26) {
            if (focusRequest != null) audio.abandonAudioFocusRequest((AudioFocusRequest) focusRequest);
        } else {
            audio.abandonAudioFocus(null);
        }
    }

    // ── GPS → JS ──
    /** 取得權限後重新開始定位 */
    public void restartLocation() {
        main.post(() -> {
            if (lm != null && listener != null) { try { lm.removeUpdates(listener); } catch (Exception ignored) { } }
            startLocation();
            pushDiag();
        });
    }

    private void pushDiag() {
        boolean fine = ContextCompat.checkSelfPermission(app, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        boolean coarse = ContextCompat.checkSelfPermission(app, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        boolean bg = Build.VERSION.SDK_INT < 29 || ContextCompat.checkSelfPermission(app, Manifest.permission.ACCESS_BACKGROUND_LOCATION) == PackageManager.PERMISSION_GRANTED;
        LocationManager m = (LocationManager) app.getSystemService(Context.LOCATION_SERVICE);
        boolean gpsOn = false, netOn = false;
        try { gpsOn = m.isProviderEnabled(LocationManager.GPS_PROVIDER); netOn = m.isProviderEnabled(LocationManager.NETWORK_PROVIDER); } catch (Exception ignored) { }
        try {
            JSONObject o = new JSONObject();
            o.put("perm", fine ? (bg ? "always" : "whileInUse") : coarse ? "coarse" : "none");
            o.put("gps", gpsOn);
            o.put("net", netOn);
            o.put("fixes", fixes);
            o.put("fg", tw.tunnellane.app.auto.DriveService.fgStatus);
            o.put("err", locError);
            eval("window.__nativeDiag&&window.__nativeDiag(" + o + ")");
        } catch (Exception ignored) { }
    }

    private void startLocation() {
        boolean fine = ContextCompat.checkSelfPermission(app, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        boolean coarse = ContextCompat.checkSelfPermission(app, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        if (!fine && !coarse) { Log.w(TAG, "沒有定位權限"); locError = "沒有定位權限"; return; }
        locError = "";
        lm = (LocationManager) app.getSystemService(Context.LOCATION_SERVICE);
        listener = new LocationListener() {
            @Override public void onLocationChanged(Location l) { push(l); }
            @Override public void onStatusChanged(String p, int s, Bundle b) { }
            @Override public void onProviderEnabled(String p) { }
            @Override public void onProviderDisabled(String p) { }
        };
        try {
            if (fine && lm.getAllProviders().contains(LocationManager.GPS_PROVIDER))
                lm.requestLocationUpdates(LocationManager.GPS_PROVIDER, 1000, 0, listener, Looper.getMainLooper());
            if (lm.getAllProviders().contains(LocationManager.NETWORK_PROVIDER))
                lm.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, 5000, 0, listener, Looper.getMainLooper());
            Location last = fine ? lm.getLastKnownLocation(LocationManager.GPS_PROVIDER) : null;
            if (last == null) last = lm.getLastKnownLocation(LocationManager.NETWORK_PROVIDER);
            final Location first = last;
            if (first != null) main.postDelayed(() -> push(first), 3000);
        } catch (SecurityException | IllegalArgumentException e) {
            Log.w(TAG, "定位啟動失敗", e);
            locError = e.getClass().getSimpleName();
        }
    }

    // 停車偵測：最後一次「移動」的時間（離上次位置超過 150 公尺，或時速超過 7 km/h）
    private final long createdAt = SystemClock.elapsedRealtime();
    private volatile long lastMoveAt = createdAt;
    private Location moveAnchor;

    /** 已經多久沒移動（毫秒）；一直沒收到定位也算沒移動 */
    public long idleMs() { return SystemClock.elapsedRealtime() - lastMoveAt; }

    // ── 車子的 GPS（Android Auto 車機提供）──
    // 所有引擎（車機畫面＋背景語音）都收得到。車上 GPS 優先：
    //   原廠導航的定位會結合車速與方向感測器（隧道、高架下、高樓間也穩），只要 2 秒內有更新就一律用車上的；
    //   車上 GPS 超過 2 秒沒來，才改用手機 GPS
    private static final java.util.Set<LaneEngine> ALL = new java.util.HashSet<>();
    private volatile long lastCarAt;
    private volatile float carAcc = 999f, phoneAcc = 999f;

    /** OBD 讀值（JSON）送給所有畫面：window.__obd({...}) */
    public static void obd(String json) {
        java.util.List<LaneEngine> list;
        synchronized (ALL) { list = new java.util.ArrayList<>(ALL); }
        for (LaneEngine e : list) e.eval("window.__obd&&window.__obd(" + json + ")");
    }

    public static void carLocation(Location l) {
        java.util.List<LaneEngine> list;
        synchronized (ALL) { list = new java.util.ArrayList<>(ALL); }
        for (LaneEngine e : list) e.main.post(() -> e.pushCar(l));
    }

    private void pushCar(Location l) {
        if (destroyed || l == null) return;
        long now = SystemClock.elapsedRealtime();
        carAcc = l.hasAccuracy() ? l.getAccuracy() : 10f;
        // 車上 GPS 誤差大（例如剛發動、地下室，實測曾到 285 公尺）而手機 GPS 比較準：這筆不用，改用手機的
        boolean phoneBetter = now - lastGpsAt < 3000 && phoneAcc + 5 < carAcc;
        if (carAcc > 30 && phoneBetter) return;
        lastCarAt = now;
        deliver(l, now);
    }

    private void push(Location l) {
        if (destroyed || l == null) return;
        fixes++;
        if (moveAnchor == null) moveAnchor = l;
        if ((l.hasSpeed() && l.getSpeed() > 2.0f) || l.distanceTo(moveAnchor) > 150f) {
            moveAnchor = l;
            lastMoveAt = SystemClock.elapsedRealtime();
        }
        boolean gps = LocationManager.GPS_PROVIDER.equals(l.getProvider());
        long now = SystemClock.elapsedRealtime();
        if (gps) { lastGpsAt = now; phoneAcc = l.hasAccuracy() ? l.getAccuracy() : 999f; }
        else if (now - lastGpsAt < 15000 || now - lastCarAt < 3000) return; // 有 GPS（手機或車上）時忽略網路定位
        // 車上 GPS 正常更新中：手機這筆不用（車上優先）
        if (now - lastCarAt < 2000) return;
        deliver(l, now);
    }

    private void deliver(Location l, long now) {
        if (l.hasSpeed()) speedMs = l.getSpeed();
        else if (prevLoc != null && l.getTime() > prevLoc.getTime()) speedMs = prevLoc.distanceTo(l) / ((l.getTime() - prevLoc.getTime()) / 1000f);
        speedAt = now;
        prevLoc = l;
        String speed = l.hasSpeed() ? String.valueOf(l.getSpeed()) : "null";
        String brg = l.hasBearing() ? String.valueOf(l.getBearing()) : "null";
        eval("window.__nativeLoc&&window.__nativeLoc(" + l.getLatitude() + "," + l.getLongitude() + "," + speed + "," + brg + "," + l.getAccuracy() + ")");
    }
}
