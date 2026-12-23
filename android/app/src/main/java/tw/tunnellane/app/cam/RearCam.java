package tw.tunnellane.app.cam;

import android.content.Context;
import android.graphics.Color;
import android.net.Network;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.Gravity;
import android.view.TextureView;
import android.view.View;
import android.widget.FrameLayout;
import android.widget.TextView;

import androidx.annotation.OptIn;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.VideoSize;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.exoplayer.ExoPlayer;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.Consumer;

/**
 * 車機上的後鏡頭：手動開關，或急煞時跳出 8 秒。
 * - 只會顯示使用者在手機上指定的「後鏡頭」；沒指定過就不顯示（行駛中不能誤放前鏡頭）。
 * - 開車期間 Wi-Fi 先連好，畫面要看時才播，省電又來得及。
 * - 畫面超過 1.5 秒沒更新就整個蓋掉，不讓人把卡住的畫面當成即時的。
 */
@OptIn(markerClass = UnstableApi.class)
public final class RearCam {
    public interface Host { void onShown(boolean shown); void onUserClose(); }
    private static RearCam active;
    private static boolean paused;      // 手機預覽正在用記錄器

    private final Context ctx;
    private final Host cb;
    private final Consumer<String> log;
    private final Consumer<Consumer<String>> password;   // 要用時才跟網頁設定拿，不另外存
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private FrameLayout root, panel;
    private TextureView video;
    private TextView cover, tag;
    private ExoPlayer player;
    private DashcamProbe link;
    private volatile Network net;
    private volatile String host, original;
    private boolean shown, connecting, udp, dead;
    private int fails;
    private volatile long lastFrame;
    private long playAt, lastGood;      // lastGood＝最後一次真的有畫面；重連時不歸零，短暫斷訊才不會馬上蓋字
    private boolean worked;             // 這次連線成功播過：不再換別的傳輸方式亂試
    private long popMs;                 // 急煞跳出要顯示多久；0＝手動開的，一直顯示
    private long until, shownAt;        // 急煞：從看到畫面那一刻起算的結束時間
    private boolean auto, low;          // auto＝自動跳出的（出問題就安靜收掉，不用黑畫面擋地圖）；low＝低速顯示中
    private long lowRetryAt, revealedAt;
    private boolean visible, rendered;  // shown＝要顯示（可能還在載入，地圖照常）；visible＝真的蓋上去了

    public RearCam(Context c, Consumer<Consumer<String>> password, Consumer<String> log, Host cb) {
        ctx = c.getApplicationContext(); this.password = password; this.log = log; this.cb = cb;
        active = this;
    }

    public boolean isShown() { return visible; }
    public boolean ready() { return net != null && rear() >= 0; }
    private int rear() { return CamIo.prefs(ctx).getInt("rear", -1); }

    /** 車機畫面（重）建立時接上去 */
    public void attach(FrameLayout r) {
        detach();
        root = r;
        Context c = r.getContext();
        panel = new FrameLayout(c);
        panel.setBackgroundColor(Color.BLACK);
        panel.setOnClickListener(v -> { if (SystemClock.elapsedRealtime() - revealedAt > 800) userHide(); });   // 剛出現時的連點不算
        panel.setClickable(false);
        video = new TextureView(c);
        panel.addView(video, new FrameLayout.LayoutParams(-1, -1, Gravity.CENTER));
        cover = new TextView(c);
        cover.setTextColor(Color.WHITE); cover.setTextSize(20); cover.setGravity(Gravity.CENTER); cover.setBackgroundColor(Color.BLACK);
        panel.addView(cover, new FrameLayout.LayoutParams(-1, -1));
        tag = new TextView(c);
        tag.setTextColor(Color.WHITE); tag.setTextSize(14); tag.setBackgroundColor(0x99000000); tag.setPadding(16, 8, 16, 8);
        panel.addView(tag, new FrameLayout.LayoutParams(-2, -2, Gravity.TOP | Gravity.START));
        panel.setVisibility(View.GONE);
        r.addView(panel, new FrameLayout.LayoutParams(-1, -1));
    }

    public void detach() {
        stopPlayer();
        main.removeCallbacks(tick);
        shown = false; low = false; auto = false; hold = false;
        if (visible) { visible = false; cb.onShown(false); }
        if (root != null && panel != null) root.removeView(panel);
        root = null; panel = null;
    }

    /**
     * 主動偵測：還沒連上時，每 15 秒看一次附近有沒有記錄器的 Wi-Fi，看到才去連（沒開就不會跳視窗）。
     * 只有指定過後鏡頭才做；自動連失敗 3 次就停，等使用者自己按，避免手機一直跳視窗。
     */
    public void warmUp() { autoFails = 0; main.removeCallbacks(seek); main.post(seek); }

    private int autoFails;
    private long lastPassive = -60_000;
    private boolean seen;
    private final Runnable seek = new Runnable() {
        @Override public void run() {
            if (dead || paused || net != null || rear() < 0 || autoFails >= 3) return;
            main.postDelayed(this, 15_000);
            if (connecting) return;
            try { if (found()) connect(false); } catch (Exception e) { log.accept("偵測記錄器失敗：" + e); }
        }
    };

    @SuppressWarnings({ "deprecation", "MissingPermission" })
    private boolean found() {
        android.net.wifi.WifiManager wm = ctx.getSystemService(android.net.wifi.WifiManager.class);
        if (wm == null) return false;
        long now = SystemClock.elapsedRealtime();
        android.net.wifi.WifiInfo wi = wm.getConnectionInfo();
        if (wi != null && wi.getSupplicantState() == android.net.wifi.SupplicantState.COMPLETED) {
            // 手機已連著某個 Wi-Fi：可能就是記錄器，也可能是無線 Android Auto → 不掃描（會干擾車機），每分鐘確認一次就好
            if (now - lastPassive < 60_000) return false;
            lastPassive = now;
            return true;
        }
        String ssid = CamIo.prefs(ctx).getString("ssid", "");
        android.net.wifi.ScanResult hit = null;
        for (android.net.wifi.ScanResult r : wm.getScanResults()) {
            if (now - r.timestamp / 1000 > 40_000) continue;                 // 太舊的結果不算
            if (r.SSID == null || !(ssid.isEmpty() ? r.SSID.startsWith("5G-PERNIS") : r.SSID.equals(ssid))) continue;
            if (hit == null || r.level > hit.level) hit = r;
        }
        if (hit == null) { seen = false; wm.startScan(); return false; }
        if (!seen) { seen = true; log.accept("偵測到記錄器 Wi-Fi，自動連線"); }
        CamIo.prefs(ctx).edit().putString("ssid", hit.SSID).putString("bssid", hit.BSSID).apply();
        return true;
    }

    /** 手動打開（一直顯示到按 ✕）。連按不會關掉；正在自動載入中就改成手動 */
    public void open() {
        if (!shown) { auto = false; low = false; hold = false; show(0); }
        else if (hold) { auto = false; low = false; popMs = 0; showHeld(); }
        else if (!visible) { auto = false; low = false; popMs = 0; }
    }
    public void userHide() { hide(); cb.onUserClose(); }

    /** 低速自動顯示的開關（手機 ⚙） */
    public static boolean lowAuto(Context c) { return CamIo.prefs(c).getBoolean("low", false); }
    public static void setLowAuto(Context c, boolean on) { CamIo.prefs(c).edit().putBoolean("low", on).apply(); }

    /** 左右翻轉（跟後照鏡一樣）。車機正在顯示就馬上套用 */
    public static boolean flipped(Context c) { return CamIo.prefs(c).getBoolean("flip", true); }
    public static void setFlip(Context c, boolean on) {
        CamIo.prefs(c).edit().putBoolean("flip", on).apply();
        new Handler(Looper.getMainLooper()).post(() -> { if (active != null) active.applyFlip(); });
    }
    private void applyFlip() { if (video != null) video.setScaleX(flipped(ctx) ? -1f : 1f); }

    // ── 連線品質：連著記錄器時不讓手機 Wi-Fi 省電，並定時打招呼 ──
    private final java.util.List<android.net.wifi.WifiManager.WifiLock> locks = new java.util.ArrayList<>();
    private int beatFails, stalls;
    private long stallAt;

    @SuppressWarnings("deprecation")
    private void awake(boolean on) {
        try {
            if (on && locks.isEmpty()) {
                android.net.wifi.WifiManager wm = ctx.getSystemService(android.net.wifi.WifiManager.class);
                // 低延遲模式要 App 在前景才有效，手機螢幕關著時靠高效能模式，所以兩種都拿
                int[] modes = android.os.Build.VERSION.SDK_INT >= 29
                    ? new int[]{ android.net.wifi.WifiManager.WIFI_MODE_FULL_LOW_LATENCY, android.net.wifi.WifiManager.WIFI_MODE_FULL_HIGH_PERF }
                    : new int[]{ android.net.wifi.WifiManager.WIFI_MODE_FULL_HIGH_PERF };
                for (int m : modes) { android.net.wifi.WifiManager.WifiLock l = wm.createWifiLock(m, "tm:rearcam"); l.setReferenceCounted(false); l.acquire(); locks.add(l); }
            } else if (!on) { for (android.net.wifi.WifiManager.WifiLock l : locks) if (l.isHeld()) l.release(); locks.clear(); }
        } catch (Exception e) { log.accept("Wi-Fi 省電設定失敗：" + e); }
        main.removeCallbacks(beat);
        beatFails = 0;
        if (on) main.postDelayed(beat, 15_000);
    }

    /** 每 15 秒打一次招呼：記錄器不會以為沒人用；沒回應就先重連，不要等到要看時才發現 */
    private final Runnable beat = new Runnable() {
        @Override public void run() {
            final Network n = net; final String h = host;
            if (n == null || dead) return;
            main.postDelayed(this, 15_000);
            if (lastGood > 0 && SystemClock.elapsedRealtime() - lastGood < 3000) { beatFails = 0; return; }   // 影像正在來就不用打擾它
            io.execute(() -> {
                boolean ok = !CamIo.http(n, h, "/?custom=1&cmd=3016").startsWith("失敗");
                main.post(() -> {
                    if (net != n || dead) return;
                    if (ok) { beatFails = 0; return; }
                    if (++beatFails >= 2 && !shown) { log.accept("記錄器沒有回應，重新連線"); forget(); }
                });
            });
        }
    };
    private String signal() { DashcamProbe p = link; return p == null || p.signal.isEmpty() ? "" : "（" + p.signal + "）"; }

    /** 低速狀態：車速判斷每次更新都會呼叫。near＝快要低速了，先在背景載好（看不見）。手動開的不去動它 */
    public void setLow(boolean want, boolean near) {
        long now = SystemClock.elapsedRealtime();
        if (want) {
            if (shown) {
                if (hold) { auto = true; low = true; popMs = 0; showHeld(); }
                else if (auto && !low && visible) { low = true; popMs = 0; until = 0; }   // 急煞跳出後車速已經很低：接著顯示，不要收掉又跳出來
                return;
            }
            if (rear() < 0 || net == null || paused || now < lowRetryAt) return;
            lowRetryAt = now + 6_000;                  // 沒畫面時不要一直重試
            auto = true; low = true; hold = false; show(0);
            return;
        }
        lowRetryAt = 0;
        if (shown && low) { if (near && visible) conceal(); else hide(); return; }
        if (near) {
            if (shown || rear() < 0 || net == null || paused || now < preRetryAt) return;
            preRetryAt = now + 10_000;
            auto = true; low = false; hold = true; show(0);
        } else { preRetryAt = 0; if (shown && hold) hide(); }
    }
    private boolean hold;               // 已經在背景播、還沒讓人看到
    private long preRetryAt;

    /** 背景載好的畫面拿出來：有新鮮的畫面就立刻顯示，沒有就等下一格 */
    private void showHeld() {
        hold = false; until = 0; shownAt = SystemClock.elapsedRealtime();
        if (rendered && shownAt - lastFrame <= 1500) reveal();
    }
    /** 收起來但繼續在背景播，馬上又低速時可以立刻再顯示 */
    private void conceal() {
        visible = false; low = false; auto = true; hold = true; popMs = 0; until = 0;
        cover.setVisibility(View.GONE);
        panel.animate().cancel(); panel.setClickable(false); panel.setAlpha(0.004f);
        cb.onShown(false);
    }

    /** 急煞：跳出 ms 毫秒；已經手動開著就不動，還在急煞就延長 */
    public void pop(long ms) {
        if (shown && hold) { log.accept("急煞 → 顯示後鏡頭"); auto = true; low = false; popMs = ms; showHeld(); return; }
        if (shown) { if (popMs > 0 && visible) until = SystemClock.elapsedRealtime() + ms; return; }
        if (rear() < 0 || net == null) { log.accept("急煞：後鏡頭還沒連上，不跳出"); return; }  // 沒畫面就不要擋住地圖
        log.accept("急煞 → 顯示後鏡頭");
        auto = true; low = false; hold = false; show(ms);
    }

    private void show(long ms) {
        if (panel == null || dead) return;
        popMs = ms; until = 0; stallAt = 0; lastGood = 0; shown = true; visible = false; rendered = false; udp = false; fails = 0;
        shownAt = SystemClock.elapsedRealtime();
        cover.setVisibility(View.GONE);
        // 先透明地疊著讓影像載入（完全隱藏就收不到畫面），地圖照常看得到、也點得到；第一格到了才蓋上去
        panel.animate().cancel(); panel.setAlpha(0.004f); panel.setClickable(false);
        panel.setVisibility(View.VISIBLE); panel.bringToFront();
        root.requestLayout(); root.invalidate();
        main.removeCallbacks(tick); main.post(tick);
        if (rear() < 0) { cover("還沒指定後鏡頭\n停車時在手機 ⚙ → 看即時畫面 → 設為後鏡頭"); return; }
        if (paused) { cover("手機正在看記錄器畫面"); return; }
        if (net == null) { cover("連接記錄器中…"); connect(true); } else play();
    }

    private void reveal() {
        if (visible || !shown || hold || panel == null) return;
        visible = true; revealedAt = SystemClock.elapsedRealtime();
        if (popMs > 0) until = SystemClock.elapsedRealtime() + popMs;
        panel.setClickable(true);
        panel.animate().alpha(1f).setDuration(120).start();
        tag.setText(popMs > 0 ? "急煞・後鏡頭" : low ? "低速・後鏡頭" : "後鏡頭");
        tag.animate().cancel(); tag.setAlpha(1f);
        tag.animate().alpha(0f).setStartDelay(2500).setDuration(400).start();     // 提示字看一下就淡出，不擋畫面
        cb.onShown(true);
    }

    public void hide() {
        main.removeCallbacks(tick);
        stopPlayer();
        if (!shown) return;
        shown = false; until = 0; low = false; auto = false; hold = false;
        if (panel != null) { panel.animate().cancel(); panel.setClickable(false); panel.setVisibility(View.GONE); root.requestLayout(); root.invalidate(); }
        if (visible) { visible = false; cb.onShown(false); }
    }

    /** 有話要說時才蓋黑底文字。急煞還沒出畫面就出問題：直接收掉，不拿黑畫面擋地圖 */
    private void cover(String s) {
        if (cover == null || !shown) return;
        if (auto && !visible) { log.accept("後鏡頭沒有顯示：" + s.replace('\n', ' ')); main.post(this::hide); return; }
        cover.setText(s); cover.setVisibility(View.VISIBLE);
        reveal();
    }

    private final Runnable tick = new Runnable() {
        @Override public void run() {
            if (!shown) return;
            long now = SystemClock.elapsedRealtime();
            if (until > 0 && now >= until) { hide(); return; }
            if (hold && !rendered && now - Math.max(shownAt, playAt) > 8000) { log.accept("後鏡頭預先載入沒有畫面，晚點再試"); hide(); return; }
            if (auto && !hold && !visible && now - shownAt > 4000) { log.accept("後鏡頭：4 秒內沒有畫面，不顯示"); hide(); return; }
            if (!auto && !visible && now - shownAt > 3000) cover("連接記錄器中…");
            long gap = lastGood > 0 ? now - lastGood : 0;
            if (gap > 1500 && !hold) {                                    // 畫面超過 1.5 秒沒更新：一定要蓋掉，不能讓人以為是即時的
                if (stallAt == 0) { stallAt = lastGood; stalls++; log.accept("後鏡頭第 " + stalls + " 次卡住，這次播了 " + (lastGood - playAt) / 1000 + " 秒" + signal()); }
                if (cover.getVisibility() != View.VISIBLE) cover("後鏡頭畫面中斷，重新連接中…");
                if (!shown) return;
            }
            if (player != null) {
                CamIo.catchUp(player);
                if (rendered && lastFrame > 0) {
                    if (now - lastFrame <= 1500) {
                        if (stallAt > 0) { log.accept("後鏡頭恢復，停了 " + (lastFrame - stallAt) / 100 / 10.0 + " 秒"); stallAt = 0; }
                        cover.setVisibility(View.GONE); reveal();
                    }
                    if (now - lastFrame > 2500) { log.accept("後鏡頭畫面停住，重播"); play(); }
                }
            }
            main.postDelayed(this, 200);
        }
    };

    private void play() {
        stopPlayer();
        if (net == null || video == null) return;
        lastFrame = 0; rendered = false; playAt = SystemClock.elapsedRealtime();
        final ExoPlayer me = player = CamIo.player(ctx, net, host, udp);
        me.setVideoFrameMetadataListener((pts, release, format, mediaFormat) -> {
            final long wait = Math.max(0, (release - System.nanoTime()) / 1_000_000);      // 這一格真正上螢幕的時間
            main.postDelayed(() -> { if (player == me) { lastFrame = lastGood = SystemClock.elapsedRealtime(); CamIo.frame(me); } }, Math.min(wait, 100));
        });
        me.setVideoTextureView(video);
        me.addListener(new Player.Listener() {
            @Override public void onVideoSizeChanged(VideoSize v) { fit(v.width, v.height); }
            @Override public void onRenderedFirstFrame() { if (player != me) return; fails = 0; rendered = worked = true; log.accept("後鏡頭載入花 " + (SystemClock.elapsedRealtime() - playAt) + " 毫秒" + (hold ? "（背景先載好）" : "")); if (cover != null) cover.setVisibility(View.GONE); reveal(); }
            @Override public void onPlayerError(PlaybackException e) {
                if (player != me) return;
                log.accept("後鏡頭播放錯誤：" + e.getErrorCodeName() + "，這次播了 " + (SystemClock.elapsedRealtime() - playAt) / 1000 + " 秒" + signal());
                stopPlayer();
                if (!shown) return;
                if (++fails > 4) { cover("後鏡頭目前沒有畫面\n（點一下關閉）"); forget(); return; }
                if (lastGood == 0) cover("後鏡頭畫面中斷，重新連接中…");       // 剛剛還有畫面：先快速重連，超過 1.5 秒才由 tick 蓋字
                if (!shown) return;
                if (!worked) udp = !udp;
                main.postDelayed(() -> { if (shown && player == null && net != null) play(); }, fails == 1 ? 100 : 800);
            }
        });
        me.prepare();
    }

    /** 連線看起來已經沒用了：放掉，下次打開時重新連 */
    private void forget() {
        final DashcamProbe p = link; net = null; link = null; awake(false);
        if (p != null) io.execute(p::leave);
        main.postDelayed(this::warmUp, 5000);
    }

    private void fit(int w, int h) {
        if (panel == null || w <= 0 || h <= 0 || panel.getWidth() == 0) return;
        // 填滿整個畫面、對齊上緣，多的只從下緣裁掉：記錄器印在最下面的時間和型號（約占 6%）至少要裁掉 8%。錄影檔不受影響
        float s = Math.max(panel.getWidth() / (float) w, panel.getHeight() / (h * 0.92f));
        video.setLayoutParams(new FrameLayout.LayoutParams(Math.round(w * s), Math.round(h * s), Gravity.TOP | Gravity.CENTER_HORIZONTAL));
        applyFlip();     // 跟後照鏡一樣左右相反
    }

    private void stopPlayer() { if (player != null) { ExoPlayer p = player; player = null; if (rendered) log.accept("後鏡頭這段：" + CamIo.pace(p)); p.release(); } }

    private void connect(boolean byUser) {
        if (connecting || dead || paused || net != null) return;
        connecting = true;
        final boolean[] answered = { false };
        main.postDelayed(() -> { if (!answered[0]) { answered[0] = true; connecting = false; } }, 4000);   // 網頁剛好在重建、沒回答：下次再試
        password.accept(pass -> {
            if (dead || answered[0]) return;
            answered[0] = true;
            io.execute(() -> join(pass, byUser));
        });
    }

    private void join(String pass, boolean byUser) {
        StringBuilder why = new StringBuilder();
        DashcamProbe p = new DashcamProbe(ctx, s -> { why.append(s).append('\n'); log.accept("後鏡頭：" + s); });
        String[] at = new String[1];
        Network n = null; String msg = null;
        try {
            n = p.camOnly(at);
            if (n == null && p.otherWifi) msg = "手機正連著別的 Wi-Fi（例如無線 Android Auto）\n後鏡頭要改用實體線接車";
            else if (n == null) n = p.join(pass, at, true, () -> main.post(() -> lost(p)));
            if (n != null) {
                String set = CamIo.http(n, at[0], "/?custom=1&cmd=3014");
                if (set.startsWith("失敗")) { p.leave(); n = null; msg = set.contains("EPERM") ? "手機的 VPN 擋住記錄器\n請先關掉 VPN" : "記錄器沒有回應"; }
                else { original = CamIo.value(set, "3028"); CamIo.http(n, at[0], "/?custom=1&cmd=3028&par=" + rear()); }
            }
        } catch (Throwable e) { log.accept("後鏡頭連線錯誤：" + e); n = null; }
        final Network got = n; final String m = msg;
        main.post(() -> {
            connecting = false;
            if (dead || paused) { if (got != null) io.execute(() -> { restore(got, at[0]); p.leave(); }); return; }
            if (got == null) { if (!byUser && !p.otherWifi) autoFails++; if (shown) cover(m != null ? m : "連不上記錄器\n確認記錄器 Wi-Fi 有開、手機上有填密碼"); return; }
            net = got; host = at[0]; link = p; worked = false; udp = false; autoFails = 0; main.removeCallbacks(seek);
            log.accept("後鏡頭已連上" + signal()); awake(true);
            if (shown) play();
        });
    }

    /** 記錄器斷線（關機、訊號不好）：正在看就重連；沒在看就等一下悄悄重連一次 */
    private void lost(DashcamProbe p) {
        if (link != p) return;
        log.accept("記錄器 Wi-Fi 斷線" + signal());
        p.leave(); link = null; net = null; awake(false); stopPlayer();
        if (dead || paused) return;
        if (shown) { cover("記錄器斷線，重新連接中…"); connect(true); }
        main.postDelayed(this::warmUp, 4_000);
    }

    private void restore(Network n, String h) { CamIo.http(n, h, "/?custom=1&cmd=3028&par=" + (original == null ? "0" : original)); }

    private void drop() {
        hide();
        final Network n = net; final DashcamProbe p = link; final String h = host;
        net = null; link = null; awake(false);
        if (n != null && !io.isShutdown()) io.execute(() -> { restore(n, h); p.leave(); });
    }

    public void release() {
        dead = true; detach(); drop();
        main.removeCallbacksAndMessages(null);
        io.shutdown();
        if (active == this) active = null;
    }

    /** 手機要看預覽：車機先放掉記錄器（同一個 App 一次只能有一條這種連線），看完再接回來 */
    static boolean busy() { RearCam r = active; return r != null && (r.net != null || r.connecting); }
    static void pauseForPhone(boolean on) {
        new Handler(Looper.getMainLooper()).post(() -> {
            paused = on;
            RearCam r = active;
            if (r == null || r.dead) return;
            if (on) r.drop(); else r.warmUp();
        });
    }
}
