package tw.tunnellane.app.cam;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.pm.ActivityInfo;
import android.graphics.Color;
import android.net.Network;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.Gravity;
import android.view.SurfaceView;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.annotation.OptIn;
import androidx.media3.common.C;
import androidx.media3.common.Format;
import androidx.media3.common.MediaItem;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.VideoSize;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.rtsp.RtspMediaSource;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 記錄器即時畫面預覽（停車測試用）。
 * 只送「切換即時畫面要看哪個鏡頭」（3028）這一種指令，離開時還原；不碰錄影、模式或任何其他設定。
 */
@OptIn(markerClass = UnstableApi.class)
public class CamPreviewActivity extends Activity {
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private final StringBuilder log = new StringBuilder();
    private FrameLayout box;
    private SurfaceView surface;
    private TextView status;
    private ExoPlayer player;
    private volatile Network net;
    private volatile String host = "192.168.1.254";
    private volatile String original = null;    // 進來之前的鏡頭設定
    private volatile boolean changed, closed, waiting;   // waiting：系統的選 Wi-Fi 視窗正開著
    private volatile Runnable leave;
    private boolean udp, first;
    private long t0;
    private int retries;

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        box = new FrameLayout(this);
        box.setBackgroundColor(Color.BLACK);
        surface = new SurfaceView(this);
        box.addView(surface, new FrameLayout.LayoutParams(-1, -1, Gravity.CENTER));
        status = new TextView(this);
        status.setTextColor(Color.WHITE); status.setTextSize(12); status.setBackgroundColor(0x99000000);
        status.setPadding(20, 12, 20, 12); status.setMaxLines(9);
        box.addView(status, new FrameLayout.LayoutParams(-2, -2, Gravity.TOP | Gravity.START));
        LinearLayout bar = new LinearLayout(this);
        for (int i = 0; i < 4; i++) { final int n = i; bar.addView(button("鏡頭 " + (i + 1), v -> view(n))); }
        bar.addView(button("複製結果", v -> copy()));
        bar.addView(button("關閉", v -> finish()));
        box.addView(bar, new FrameLayout.LayoutParams(-2, -2, Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL));
        setContentView(box);
        note("找記錄器中…");
        io.execute(this::prepare);
    }

    private Button button(String t, View.OnClickListener l) {
        Button x = new Button(this); x.setText(t); x.setAllCaps(false); x.setOnClickListener(l); return x;
    }

    private void note(String s) {
        ui.post(() -> {
            log.append(s).append('\n');
            String[] all = log.toString().split("\n");
            StringBuilder last = new StringBuilder();
            for (int i = Math.max(0, all.length - 6); i < all.length; i++) last.append(all[i].length() > 110 ? all[i].substring(0, 110) + "…" : all[i]).append('\n');
            status.setText(last.toString().trim());
        });
    }

    private void prepare() {
        DashcamProbe p = new DashcamProbe(this, this::note);
        String[] at = new String[1];
        Network n = p.connected(at);
        if (n != null) note("（手機整支連著記錄器，可能會沒網路；建議關掉它的「自動重新連線」，改由 App 自己連）");
        else {
            waiting = true;
            n = p.join(getIntent().getStringExtra("pass"), at);
            waiting = false;
            leave = p::leave;
            if (n == null) { note("❌ 沒有連上記錄器 Wi-Fi：確認記錄器 Wi-Fi 有開、設定頁的密碼有填對、手機定位有開"); return; }
            note("✅ App 自己連上記錄器了，手機其他功能照走行動網路");
        }
        net = n; host = at[0];
        String set = http("/?custom=1&cmd=3014");
        original = value(set, "3028");
        note("錄影狀態（播放前）：" + rec(set) + "；鏡頭設定：" + (original == null ? "讀不到" : original));
        note("影像格式：" + describe());
        ui.post(() -> { if (!closed) play(); });
    }

    private static String rec(String xml) {
        String v = value(xml, "2001");
        return v == null ? "讀不到" : v.equals("1") ? "開（1）" : "關（" + v + "）";
    }

    /** 從設定清單找某個指令目前的值 */
    static String value(String xml, String cmd) {
        Matcher m = Pattern.compile("<Cmd>" + cmd + "</Cmd>\\s*<Status>(-?\\d+)</Status>").matcher(xml == null ? "" : xml);
        return m.find() ? m.group(1) : null;
    }

    private void play() {
        release();
        first = false; t0 = SystemClock.elapsedRealtime();
        player = new ExoPlayer.Builder(this)
            .setLoadControl(new DefaultLoadControl.Builder().setBufferDurationsMs(300, 1500, 50, 100).setPrioritizeTimeOverSizeThresholds(true).build()).build();
        player.setTrackSelectionParameters(player.getTrackSelectionParameters().buildUpon().setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, true).build()); // 不要聲音，也不搶音樂
        player.setVideoSurfaceView(surface);
        final ExoPlayer me = player;
        player.addListener(new Player.Listener() {
            @Override public void onVideoSizeChanged(VideoSize v) { fit(v.width, v.height); }
            @Override public void onRenderedFirstFrame() {
                if (first) return;
                first = true; retries = 0;
                Format f = me.getVideoFormat();
                note("✅ 有畫面了：" + (f == null ? "" : f.sampleMimeType + " " + f.width + "×" + f.height) + "，花 " + (SystemClock.elapsedRealtime() - t0) + " 毫秒（" + (udp ? "UDP" : "TCP") + "）");
                ui.postDelayed(() -> io.execute(() -> { if (!closed) note("錄影狀態（播放中）：" + rec(http("/?custom=1&cmd=3014"))); }), 5000);
            }
            @Override public void onPlayerError(PlaybackException e) {
                Throwable c = e; while (c.getCause() != null) c = c.getCause();
                note("❌ " + (udp ? "UDP" : "TCP") + "：" + e.getErrorCodeName() + " " + c.getClass().getSimpleName() + " " + c.getMessage());
                if (closed || ++retries > 3) return;
                if (!first) udp = !udp;         // 沒成功過就換另一種傳法
                ui.postDelayed(() -> { if (!closed) play(); }, 1000);
            }
        });
        player.setMediaSource(new RtspMediaSource.Factory().setSocketFactory(new RtspNameFix(net.getSocketFactory())).setForceUseRtpTcp(!udp).setTimeoutMs(6000)
            .createMediaSource(MediaItem.fromUri("rtsp://" + host + "/xxx.mov")));
        player.setPlayWhenReady(true);
        player.prepare();
        ui.removeCallbacks(catchUp); ui.postDelayed(catchUp, 1000);
    }

    /** 累積太多就稍微加快，避免越播越慢 */
    private final Runnable catchUp = new Runnable() {
        @Override public void run() {
            if (player == null) return;
            float want = player.getTotalBufferedDuration() > 500 ? 1.15f : 1f;
            if (player.getPlaybackParameters().speed != want) player.setPlaybackSpeed(want);
            ui.postDelayed(this, 500);
        }
    };

    private void fit(int w, int h) {
        if (w <= 0 || h <= 0 || box.getWidth() == 0) return;
        float s = Math.min(box.getWidth() / (float) w, box.getHeight() / (float) h);
        surface.setLayoutParams(new FrameLayout.LayoutParams(Math.round(w * s), Math.round(h * s), Gravity.CENTER));
    }

    private void view(int n) {
        if (net == null) return;
        if (original == null) note("（讀不到原本的鏡頭設定，離開時會還原成鏡頭 1）");
        io.execute(() -> {
            changed = true;
            String r = http("/?custom=1&cmd=3028&par=" + n);
            String v = value(r, "3028");
            note("切到鏡頭 " + (n + 1) + "：" + ("0".equals(v) ? "記錄器說好" : "記錄器回 " + (v == null ? r : v)));
        });
    }

    private void copy() {
        getSystemService(ClipboardManager.class).setPrimaryClip(ClipData.newPlainText("cam", "記錄器畫面測試結果\n" + log));
        note("✅ 已複製");
    }

    private String http(String path) {
        try {
            HttpURLConnection c = (HttpURLConnection) net.openConnection(new URL("http://" + host + path));
            c.setConnectTimeout(2500); c.setReadTimeout(4000);
            try (InputStream is = c.getInputStream()) {
                ByteArrayOutputStream o = new ByteArrayOutputStream(); byte[] b = new byte[4096]; int n;
                while ((n = is.read(b)) > 0 && o.size() < 200000) o.write(b, 0, n);
                return o.toString("UTF-8");
            } finally { c.disconnect(); }
        } catch (Exception e) { return "失敗（" + e.getClass().getSimpleName() + " " + e.getMessage() + "）"; }
    }

    /** 記錄器自己說的影像格式，播不出來時用來找原因 */
    private String describe() {
        try (Socket s = new Socket()) {
            net.bindSocket(s); s.connect(new InetSocketAddress(host, 554), 2500); s.setSoTimeout(1200);
            s.getOutputStream().write(("DESCRIBE rtsp://" + host + "/xxx.mov RTSP/1.0\r\nCSeq: 1\r\nAccept: application/sdp\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
            ByteArrayOutputStream o = new ByteArrayOutputStream(); byte[] b = new byte[2048]; int n;
            try { while (o.size() < 8000 && (n = s.getInputStream().read(b)) > 0) o.write(b, 0, n); } catch (java.net.SocketTimeoutException ignored) { }
            return o.toString("US-ASCII").replaceAll("[\\r\\n]+", " | ");
        } catch (Exception e) { return "失敗（" + e + "）"; }
    }

    private void release() { if (player != null) { player.release(); player = null; } }

    @Override protected void onStop() { super.onStop(); if (!isFinishing() && !waiting) finish(); }   // 離開畫面就停，不在背景佔著記錄器

    @Override protected void onDestroy() {
        closed = true; ui.removeCallbacksAndMessages(null); release();
        if (changed && net != null) io.execute(() -> http("/?custom=1&cmd=3028&par=" + (original == null ? "0" : original)));
        io.execute(() -> { if (leave != null) leave.run(); });   // 還原鏡頭後才斷開 App 自己的連線
        io.shutdown();
        super.onDestroy();
    }
}
