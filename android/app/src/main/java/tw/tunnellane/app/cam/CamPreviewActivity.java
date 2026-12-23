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
import android.view.TextureView;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.annotation.OptIn;
import androidx.media3.common.Format;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.VideoSize;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.exoplayer.ExoPlayer;

import java.io.ByteArrayOutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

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
    private TextureView surface;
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
        surface = new TextureView(this);
        box.addView(surface, new FrameLayout.LayoutParams(-1, -1, Gravity.CENTER));
        status = new TextView(this);
        status.setTextColor(Color.WHITE); status.setTextSize(12); status.setBackgroundColor(0x99000000);
        status.setPadding(20, 12, 20, 12); status.setMaxLines(9);
        box.addView(status, new FrameLayout.LayoutParams(-2, -2, Gravity.TOP | Gravity.START));
        LinearLayout bar = new LinearLayout(this);
        for (int i = 0; i < 4; i++) { final int n = i; bar.addView(button("鏡頭 " + (i + 1), v -> view(n))); }
        bar.addView(button("設為後鏡頭", v -> {
            if (lens < 0) { note("先按鏡頭 1～4，看到後鏡頭的畫面再按這個"); return; }
            CamIo.prefs(this).edit().putInt("rear", lens).apply();
            note("✅ 已把鏡頭 " + (lens + 1) + " 設為後鏡頭，車機會顯示這個"); flip();
        }));
        bar.addView(button("左右翻轉", v -> {
            int rear = CamIo.prefs(this).getInt("rear", -1);
            if (rear < 0) { note("先按鏡頭 1～4 找到後鏡頭，再按「設為後鏡頭」"); return; }
            boolean f = !CamIo.prefs(this).getBoolean("flip", true);
            RearCam.setFlip(this, f);
            if (lens != rear) view(rear); else flip();      // 不是在看後鏡頭就切過去，才看得到翻轉的樣子
            note("車機後鏡頭左右翻轉：" + (f ? "開（跟後照鏡一樣）" : "關"));
        }));
        bar.addView(button("複製結果", v -> copy()));
        bar.addView(button("關閉", v -> finish()));
        box.addView(bar, new FrameLayout.LayoutParams(-2, -2, Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL));
        setContentView(box);
        note("找記錄器中…");
        final boolean wait = RearCam.busy();
        RearCam.pauseForPhone(true);
        if (wait) io.execute(() -> SystemClock.sleep(3000));       // 等車機放掉記錄器
        io.execute(this::prepare);
    }

    private Button button(String t, View.OnClickListener l) {
        Button x = new Button(this); x.setText(t); x.setAllCaps(false); x.setTextSize(12); x.setMinWidth(0); x.setMinimumWidth(0); x.setOnClickListener(l); return x;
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
        original = CamIo.value(set, "3028");
        note("錄影狀態（播放前）：" + rec(set) + "；鏡頭設定：" + (original == null ? "讀不到" : original));
        note("影像格式：" + describe());
        ui.post(() -> {
            if (closed) return;
            if (lens < 0 && original != null) try { lens = Integer.parseInt(original); flip(); } catch (NumberFormatException ignored) { }   // 一進來就知道在看哪一顆
            play();
        });
    }

    private static String rec(String xml) {
        String v = CamIo.value(xml, "2001");
        return v == null ? "讀不到" : v.equals("1") ? "開（1）" : "關（" + v + "）";
    }

    private void play() {
        release();
        first = false; t0 = SystemClock.elapsedRealtime();
        player = CamIo.player(this, net, host, udp);
        player.setVideoTextureView(surface);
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
        player.prepare();
        ui.removeCallbacks(catchUp); ui.postDelayed(catchUp, 1000);
    }

    /** 累積太多就稍微加快，避免越播越慢 */
    private final Runnable catchUp = new Runnable() {
        @Override public void run() {
            if (player == null) return;
            CamIo.catchUp(player);
            ui.postDelayed(this, 200);
        }
    };

    private void fit(int w, int h) {
        if (w <= 0 || h <= 0 || box.getWidth() == 0) return;
        float s = Math.min(box.getWidth() / (float) w, box.getHeight() / (float) h);
        surface.setLayoutParams(new FrameLayout.LayoutParams(Math.round(w * s), Math.round(h * s), Gravity.CENTER));
    }

    private int lens = -1;
    /** 只有看後鏡頭時才翻轉，跟車機上看到的一樣 */
    private void flip() { surface.setScaleX(lens >= 0 && lens == CamIo.prefs(this).getInt("rear", -1) && CamIo.prefs(this).getBoolean("flip", true) ? -1f : 1f); }

    private void view(int n) {
        if (net == null) return;
        lens = n; flip();
        if (original == null) note("（讀不到原本的鏡頭設定，離開時會還原成鏡頭 1）");
        io.execute(() -> {
            changed = true;
            String r = http("/?custom=1&cmd=3028&par=" + n);
            String v = CamIo.value(r, "3028");
            note("切到鏡頭 " + (n + 1) + "：" + ("0".equals(v) ? "記錄器說好" : "記錄器回 " + (v == null ? r : v)));
        });
    }

    private void copy() {
        getSystemService(ClipboardManager.class).setPrimaryClip(ClipData.newPlainText("cam", "記錄器畫面測試結果\n" + log));
        note("✅ 已複製");
    }

    private String http(String path) { return CamIo.http(net, host, path); }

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
        io.execute(() -> { if (leave != null) leave.run(); RearCam.pauseForPhone(false); });   // 還原鏡頭後才斷開 App 自己的連線
        io.shutdown();
        super.onDestroy();
    }
}
