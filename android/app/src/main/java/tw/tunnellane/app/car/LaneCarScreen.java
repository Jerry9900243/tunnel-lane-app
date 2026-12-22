package tw.tunnellane.app.car;

import android.app.Presentation;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Rect;
import android.graphics.drawable.ColorDrawable;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.InputDevice;
import android.view.MotionEvent;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.util.Log;
import android.view.Surface;

import androidx.annotation.NonNull;
import androidx.car.app.AppManager;
import androidx.car.app.CarContext;
import androidx.car.app.CarToast;
import androidx.car.app.Screen;
import androidx.car.app.SurfaceCallback;
import androidx.car.app.SurfaceContainer;
import androidx.car.app.model.Action;
import androidx.car.app.model.ActionStrip;
import androidx.car.app.model.CarIcon;
import androidx.car.app.model.Template;
import androidx.car.app.navigation.model.NavigationTemplate;
import androidx.car.app.navigation.NavigationManager;
import androidx.car.app.navigation.NavigationManagerCallback;
import androidx.car.app.navigation.model.Destination;
import androidx.car.app.navigation.model.Maneuver;
import androidx.car.app.navigation.model.Step;
import androidx.car.app.navigation.model.TravelEstimate;
import androidx.car.app.navigation.model.Trip;
import androidx.car.app.model.DateTimeWithZone;
import androidx.car.app.model.Distance;
import androidx.core.graphics.drawable.IconCompat;
import androidx.lifecycle.DefaultLifecycleObserver;
import androidx.lifecycle.LifecycleOwner;

import androidx.car.app.hardware.CarHardwareManager;
import androidx.car.app.hardware.common.CarValue;
import androidx.car.app.hardware.common.OnCarDataAvailableListener;
import androidx.car.app.hardware.info.CarInfo;
import androidx.car.app.hardware.info.Speed;
import androidx.car.app.hardware.info.CarSensors;
import androidx.car.app.hardware.info.Compass;
import androidx.car.app.hardware.info.CarHardwareLocation;
import androidx.car.app.hardware.info.Model;
import androidx.car.app.hardware.info.Accelerometer;
import androidx.car.app.hardware.info.Gyroscope;
import org.json.JSONObject;
import java.util.List;
import java.util.concurrent.Executor;
import androidx.core.content.ContextCompat;

import tw.tunnellane.app.LaneEngine;
import tw.tunnellane.app.R;
import tw.tunnellane.app.auto.DriveService;

/**
 * 車機畫面：把 car.html（WebView）透過 VirtualDisplay 投到 Android Auto 的地圖畫布上，
 * 車機觸控（點擊、拖曳、縮放）轉給網頁；右側用系統按鈕放語音開關、回到目前位置、縮放。
 */
public class LaneCarScreen extends Screen implements SurfaceCallback, DefaultLifecycleObserver {
    private static final String TAG = "LaneCarScreen";

    private VirtualDisplay display;
    private Presentation presentation;
    private LaneEngine engine;
    private int width, height, dpi;
    private Surface surfaceNow;
    private Runnable pendingUp;
    private float density = 1f;
    private Rect visible;
    private boolean voiceOn = true;
    private FrameLayout root;
    private YouTubePanel yt;
    private boolean ytShown, moving;
    private long stillSince;
    private final Handler main = new Handler(Looper.getMainLooper());

    // ── 後鏡頭：手動開關＋急煞自動跳出 8 秒 ──
    private tw.tunnellane.app.cam.RearCam rear;
    private final tw.tunnellane.app.cam.BrakeDetector brake = new tw.tunnellane.app.cam.BrakeDetector();
    private long carSpeedFedAt, simUntil;
    private float carKmh = -1f;
    private final tw.tunnellane.app.cam.LowSpeedRule lowRule = new tw.tunnellane.app.cam.LowSpeedRule();
    private void feedLow(float kmh) {
        if (rear == null) return;
        boolean want = lowRule.feed(kmh, SystemClock.elapsedRealtime());
        rear.setLow(want && tw.tunnellane.app.cam.RearCam.lowAuto(getCarContext()));
    }
    /** 手機 ⚙ 的「模擬低速」：20 → 5（10 秒）→ 20 km/h */
    private void simLow() {
        long t0 = SystemClock.elapsedRealtime();
        simUntil = t0 + 15_000;
        main.post(new Runnable() { @Override public void run() {
            long t = SystemClock.elapsedRealtime() - t0;
            if (t > 14_500) { simUntil = 0; return; }
            feedLow(t < 1500 || t > 11_500 ? 20 : 5);
            main.postDelayed(this, 200);
        } });
    }
    private void feedBrake(float kmh, boolean gps) {
        if (brake.feed(kmh, SystemClock.elapsedRealtime(), gps) && rear != null) rear.pop(8000);
    }
    /** 手機 ⚙ 的「模擬急煞」：成功回 null，不行回原因 */
    public static String testRear(boolean lowSpeed) {
        LaneCarScreen[] list;
        synchronized (OPEN) { list = OPEN.toArray(new LaneCarScreen[0]); }
        String why = "車機畫面沒有開著";
        for (LaneCarScreen sc : list) if (sc.rear != null) {
            if (lowSpeed && !tw.tunnellane.app.cam.RearCam.lowAuto(sc.getCarContext())) { why = "先把「低速自動顯示」打開"; continue; }
            if (!sc.rear.ready()) { why = "車機還沒連上記錄器：先在車機按一次攝影機按鈕，也要先設定後鏡頭"; continue; }
            why = null; sc.main.post(() -> { if (sc.rear == null) return; if (lowSpeed) sc.simLow(); else sc.rear.pop(8000); }); }
        return why;
    }
    private void onRear(boolean shown) {
        invalidate();
        // 地圖被蓋住時先暫停動畫，把效能讓給影像；音樂畫面本來就暫停著，不動它
        if (engine != null && !ytShown) engine.eval("window.__car&&window.__car.hidden&&window.__car.hidden(" + shown + ")");
    }
    /** 記錄器密碼跟手機設定共用同一份，需要時才讀 */
    private void camPass(java.util.function.Consumer<String> got) {
        if (engine == null) { got.accept(""); return; }
        engine.eval("localStorage.getItem('cam-pass')||''", v -> {
            String p = "";
            try { p = new org.json.JSONArray("[" + v + "]").optString(0, "").trim(); } catch (Exception ignored) { }
            got.accept(p);
        });
    }
    private final Runnable speedTick = new Runnable() {
        @Override public void run() {
            if (engine == null) return;
            float kmh = engine.speedKmh();
            long now = SystemClock.elapsedRealtime();
            if (kmh > 8) { moving = true; stillSince = 0; }
            else if (kmh >= 0 && kmh < 3) {
                if (stillSince == 0) stillSince = now;
                if (now - stillSince > 1000) moving = false;
            }
            if (yt != null) yt.setMoving(moving);
            if (now - carSpeedFedAt > 3000) feedBrake(kmh, true);   // 車子沒給車速才用 GPS
            if (now >= simUntil) feedLow(now - carSpeedFedAt < 3000 || kmh < 0 ? carKmh : kmh);
            main.postDelayed(this, 500);
        }
    };

    // 手機上把 App 滑掉（從最近使用的 App 關閉）時，車機上的畫面也一起關掉（跟 Google 地圖一樣），方便黑屏時強制重開
    private static final java.util.Set<LaneCarScreen> OPEN = java.util.Collections.newSetFromMap(new java.util.WeakHashMap<>());
    public static void closeAll() {
        LaneCarScreen[] list;
        synchronized (OPEN) { list = OPEN.toArray(new LaneCarScreen[0]); }
        for (LaneCarScreen sc : list) {
            try { CarDiag.log(sc.getCarContext(), "手機上關閉 App → 關閉車機畫面"); sc.getCarContext().finishCarApp(); } catch (Exception ignored) { }
        }
    }

    public LaneCarScreen(@NonNull CarContext ctx) {
        super(ctx);
        synchronized (OPEN) { OPEN.add(this); }
        CarDiag.log(ctx, "車機畫面建立（App 已開 " + CarDiag.uptimeSec() + " 秒）");
        getLifecycle().addObserver(this);
        ctx.getCarService(AppManager.class).setSurfaceCallback(this);
        // 車機畫面開啟時就啟動前景服務（背景也能持續拿到 GPS）
        DriveService.setCarScreenActive(ctx, true);
        askLocationPermission();
    }

    /** 沒有定位權限時，直接在車機上詢問（手機上會跳出允許視窗） */
    private void askLocationPermission() {
        String fine = android.Manifest.permission.ACCESS_FINE_LOCATION;
        if (androidx.core.content.ContextCompat.checkSelfPermission(getCarContext(), fine) == android.content.pm.PackageManager.PERMISSION_GRANTED) return;
        try {
            getCarContext().requestPermissions(java.util.Arrays.asList(fine, android.Manifest.permission.ACCESS_COARSE_LOCATION), (granted, rejected) -> {
                if (!granted.isEmpty()) {
                    DriveService.setCarScreenActive(getCarContext(), true);
                    if (engine != null) engine.restartLocation();
                } else {
                    CarToast.makeText(getCarContext(), "需要定位權限才能顯示前方路況", CarToast.LENGTH_LONG).show();
                }
            });
        } catch (Exception e) {
            Log.w(TAG, "無法詢問定位權限", e);
        }
    }

    @NonNull
    @Override
    public Template onGetTemplate() {
        // 看後鏡頭時只留一顆關閉鈕，畫面不被按鈕擋住（按鈕是 Android Auto 畫在最上層的，App 只能決定放幾顆）
        if (rearShown()) return new NavigationTemplate.Builder().setActionStrip(new ActionStrip.Builder().addAction(new Action.Builder()
                .setIcon(icon(R.drawable.ic_car_close)).setOnClickListener(() -> { if (rear != null) rear.userHide(); }).build()).build()).build();
        ActionStrip strip = new ActionStrip.Builder()
                .addAction(new Action.Builder()
                        .setIcon(icon(voiceOn ? R.drawable.ic_car_voice_on : R.drawable.ic_car_voice_off))
                        .setOnClickListener(() -> cmd("voice"))
                        .build())
                .addAction(new Action.Builder()
                        .setIcon(icon(R.drawable.ic_car_my_location))
                        .setOnClickListener(() -> cmd("recenter"))
                        .build())
                .addAction(new Action.Builder()
                        .setIcon(icon(R.drawable.ic_car_rear_cam))
                        .setOnClickListener(() -> { if (rear != null) rear.toggle(); })
                        .build())
                .build();
        // （行駛中只會顯示使用者指定的後鏡頭）
        ActionStrip mapStrip = new ActionStrip.Builder()
                .addAction(Action.PAN)
                .addAction(new Action.Builder().setIcon(icon(R.drawable.ic_car_zoom_in)).setOnClickListener(() -> cmd("zoomIn")).build())
                .addAction(new Action.Builder().setIcon(icon(R.drawable.ic_car_zoom_out)).setOnClickListener(() -> cmd("zoomOut")).build())
                .build();
        return new NavigationTemplate.Builder().setActionStrip(strip).setMapActionStrip(mapStrip).build();
    }

    private CarIcon icon(int res) {
        return new CarIcon.Builder(IconCompat.createWithResource(getCarContext(), res)).build();
    }

    private void cmd(String name) {
        if (engine == null) return;
        engine.eval("window.__car&&window.__car.cmd('" + name + "')", v -> {
            boolean on = v == null || !v.contains("off");
            if (on != voiceOn) { voiceOn = on; invalidate(); }
        });
    }

    // ── 車機畫布 ──
    @Override
    public void onSurfaceAvailable(@NonNull SurfaceContainer sc) {
        Surface surface = sc.getSurface();
        int w = sc.getWidth(), h = sc.getHeight();
        int dpi = sc.getDpi() > 0 ? sc.getDpi() : 160;
        CarDiag.log(getCarContext(), "畫布可用 " + w + "x" + h + " dpi" + dpi + (surface == null ? "（沒有畫布）" : "") + (display != null ? "・已有畫面" : ""));
        if (surface == null) return;
        // 畫布被拿走很久（停車下車、Android Auto 斷線又連回來）：網頁可能已經停止繪圖 → 整個重建，不要接回去變黑屏
        long gone = surfaceGoneAt > 0 ? SystemClock.elapsedRealtime() - surfaceGoneAt : 0;
        surfaceGoneAt = 0;
        // 畫布離開再久（倒車顯影、停車）都先接回原本畫面；真的沒在畫，下面的黑屏檢查會先重接、再不行才重建
        if (gone > 0) CarDiag.log(getCarContext(), "畫布離開 " + gone / 1000 + " 秒");
        // 倒車顯影 / 切到別的畫面再回來：沿用原本的網頁，只把新的畫布接上去（不重新載入 → 不黑屏、音樂不斷）
        if (display != null && engine != null && presentation != null) {
            try {
                if (w != width || h != height || dpi != this.dpi) {
                    width = w; height = h; this.dpi = dpi; density = dpi / 160f;
                    display.resize(w, h, dpi);
                }
                display.setSurface(surface);
                CarDiag.log(getCarContext(), "畫布接回原本畫面");
                if (root != null) { root.requestLayout(); root.invalidate(); }
                engine.getView().invalidate();
                engine.eval("window.dispatchEvent(new Event('resize'));window.__map&&window.__map.invalidateSize(false)");
                surfaceNow = surface;
                watchFrames(2500);
                return;
            } catch (Exception e) {
                Log.w(TAG, "重接畫布失敗，改為重建", e);
            }
        }
        build(surface, w, h, dpi);
    }

    private void build(Surface surface, int w, int h, int dpi) {
        CarDiag.log(getCarContext(), "建立畫面 " + w + "x" + h);
        release();
        surfaceNow = surface;
        width = w;
        height = h;
        this.dpi = dpi;
        density = dpi / 160f;
        try {
            DisplayManager dm = getCarContext().getSystemService(DisplayManager.class);
            display = dm.createVirtualDisplay("lane-car", width, height, dpi, surface, 0);
            presentation = new Presentation(getCarContext(), display.getDisplay(), android.R.style.Theme_DeviceDefault_NoActionBar);
            if (presentation.getWindow() != null) presentation.getWindow().setBackgroundDrawable(new ColorDrawable(0xFF0B1220));
            bootAt = SystemClock.elapsedRealtime();
            // 同一次車機畫面裡的重建（黑屏修復等）不再播開機動畫和開機音
            engine = new LaneEngine(presentation.getContext(), builtOnce ? "car&noboot=1" : "car");
            builtOnce = true;
            // 路況提醒只用語音唸，不在車機下方跳白色提示框（擋畫面、跟左邊電子看板重複）
            engine.setAlerts((title, body) -> { });
            engine.setOnReady(() -> {
                // 開機音、載入動畫與「車載模式已啟動」改由畫面（car.js）控制，三者同步
                CarDiag.log(getCarContext(), "網頁載入完成");
                // 新建的畫面有時要「畫布重接一次」車機才開始顯示（紀錄：按拼接模式後才出現）→ 載入完主動重接一次
                main.postDelayed(() -> kickSurface("載入後"), 300);
                applyArea();
                cmdQueryVoice();
                pushDark();
                startCarSpeed();
                startCarMotion();
                tw.tunnellane.app.obd.ObdLink.start(getCarContext());   // 手機設定選過 OBD 接收器才會啟動
                main.postDelayed(() -> { if (rear != null) rear.warmUp(); }, 8000);     // 開場結束後先把記錄器連好
                main.postDelayed(this::runCarInfoTest, 12000); // 等開機動畫、地圖都載入完才測，不跟開頭搶效能
            });
            // 網頁繪圖程序被回收 → 用目前的畫布整個重建
            engine.setOnGone(() -> {
                Surface s = surfaceNow;
                if (s != null && s.isValid()) build(s, width, height, this.dpi);
                else release();
            });
            engine.setYouTubeOpener(this::showYouTube);
            engine.setNavTripListener(this::onNavTrip);
            root = new FrameLayout(presentation.getContext());
            root.addView(engine.getView(), new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            presentation.setContentView(root);
            if (rear == null) rear = new tw.tunnellane.app.cam.RearCam(getCarContext(), this::camPass, s -> CarDiag.log(getCarContext(), s), new tw.tunnellane.app.cam.RearCam.Host() {
                @Override public void onShown(boolean shown) { onRear(shown); }
                @Override public void onUserClose() { lowRule.dismissed(); }
            });
            rear.attach(root);
            presentation.show();
            engine.getView().onResume();
            engine.getView().resumeTimers();
            CarDiag.log(getCarContext(), "畫面已顯示（presentation " + presentation.isShowing() + "）");
            main.postDelayed(speedTick, 1000);
            DriveService.setCarScreenActive(getCarContext(), true);
            watchFrames(3000);
        } catch (Exception e) {
            Log.e(TAG, "車機畫面啟動失敗", e);
            CarDiag.log(getCarContext(), "建立失敗：" + e);
            release();
            drawError(surface, e);
        }
    }

    private void cmdQueryVoice() {
        engine.eval("window.__car&&window.__car.voiceOn()", v -> {
            boolean on = !"false".equals(v);
            if (on != voiceOn) { voiceOn = on; invalidate(); }
        });
    }

    @Override
    public void onVisibleAreaChanged(@NonNull Rect visibleArea) {
        visible = new Rect(visibleArea);
        applyArea();
    }

    @Override
    public void onStableAreaChanged(@NonNull Rect stableArea) {
        if (visible == null) { visible = new Rect(stableArea); applyArea(); }
    }

    private void applyArea() {
        if (engine == null || visible == null || width == 0) return;
        float l = visible.left / density, t = visible.top / density;
        float r = Math.max(0, width - visible.right) / density, b = Math.max(0, height - visible.bottom) / density;
        engine.eval("window.__car&&window.__car.area(" + l + "," + t + "," + r + "," + b + ")");
    }

    // ── YouTube（路況畫面「前方」連點 5 下開啟）──
    private void showYouTube() {
        if (root == null) return;
        if (yt == null) {
            yt = new YouTubePanel(root.getContext(), this::hideYouTube);
            // 放在路況畫面下面，用 bringToFront 切換：兩個畫面都保持「可見」，切回路況時音樂繼續播
            root.addView(yt, 0, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            yt.setMoving(moving);
        }
        yt.bringToFront();
        root.requestLayout();
        root.invalidate();
        ytShown = true;
        // 路況畫面被蓋住：暫停車道動畫，把效能讓給 YouTube
        if (engine != null) engine.eval("window.__car&&window.__car.hidden&&window.__car.hidden(true)");
    }

    private void hideYouTube() {
        if (root == null || engine == null) return;
        engine.getView().bringToFront();
        root.requestLayout();
        root.invalidate();
        ytShown = false;
        engine.eval("window.__car&&window.__car.hidden&&window.__car.hidden(false)");
    }

    @Override
    public void onClick(float x, float y) {
        if (root == null) return;
        // 上一下的「放開」還沒送出就先送掉，避免快速連點時按下／放開交錯而被網頁丟掉
        if (pendingUp != null) { main.removeCallbacks(pendingUp); pendingUp.run(); }
        if (!ytShown && !rearShown() && engine != null) engine.eval("window.__car&&window.__car.tapAt&&window.__car.tapAt(" + x / density + "," + y / density + ")");
        final long t = SystemClock.uptimeMillis();
        touch(t, t, MotionEvent.ACTION_DOWN, x, y);
        pendingUp = () -> { pendingUp = null; touch(t, SystemClock.uptimeMillis(), MotionEvent.ACTION_UP, x, y); };
        main.postDelayed(pendingUp, 30);
    }

    private boolean rearShown() { return rear != null && rear.isShown(); }

    private void touch(long down, long time, int action, float x, float y) {
        if (root == null) return;
        MotionEvent e = MotionEvent.obtain(down, time, action, x, y, 0);
        e.setSource(InputDevice.SOURCE_TOUCHSCREEN);
        root.dispatchTouchEvent(e);
        e.recycle();
    }

    @Override
    public void onScroll(float distanceX, float distanceY) {
        if (rearShown()) return;
        if (ytShown && yt != null) { yt.scroll(distanceX / density, distanceY / density); return; }
        if (engine != null) engine.eval("window.__car&&window.__car.scroll(" + distanceX / density + "," + distanceY / density + ")");
    }

    @Override
    public void onFling(float velocityX, float velocityY) { }

    @Override
    public void onScale(float focusX, float focusY, float scaleFactor) {
        if (rearShown()) return;
        if (engine != null) engine.eval("window.__car&&window.__car.scale(" + focusX / density + "," + focusY / density + "," + scaleFactor + ")");
    }

    // 黑屏防護：確認網頁真的有在畫（下一個畫面有跑到）；沒有就用目前的畫布整個重建（最多連續 2 次）
    private long surfaceGoneAt;
    private boolean builtOnce;
    private int frameRebuilds;
    private void watchFrames(long delayMs) {
        final LaneEngine e0 = engine;
        if (e0 == null) return;
        main.postDelayed(() -> checkFrames(e0, false), delayMs);
    }

    /** 把畫布從虛擬螢幕拔掉再接回去（等同按拼接模式再切回來），讓車機重新開始顯示 */
    private void kickSurface(String why) {
        Surface sf = surfaceNow;
        if (display == null || sf == null || !sf.isValid()) return;
        try {
            display.setSurface(null);
            display.setSurface(sf);
            if (root != null) { root.requestLayout(); root.invalidate(); }
            if (engine != null) engine.getView().invalidate();
            CarDiag.log(getCarContext(), "畫布重接（" + why + "）");
        } catch (Exception e) { CarDiag.log(getCarContext(), "畫布重接失敗：" + e); }
    }

    private void checkFrames(LaneEngine e0, boolean retried) {
        if (engine != e0 || surfaceNow == null) return;
        e0.eval("window.__fr=0;requestAnimationFrame(function(){window.__fr=1});1");
        main.postDelayed(() -> {
            if (engine != e0 || surfaceNow == null) return;
            e0.eval("JSON.stringify({fr:window.__fr,vis:document.visibilityState,boot:!!document.querySelector('canvas[style*=\"99999\"]')})", v -> {
                android.webkit.WebView wv = e0.getView();
                String nat = "shown=" + wv.isShown() + " winVis=" + wv.getWindowVisibility() + " pres=" + (presentation != null && presentation.isShowing())
                        + " disp=" + (display != null ? display.getDisplay().getState() : -1) + " surf=" + (surfaceNow != null && surfaceNow.isValid());
                boolean ok = v != null && v.contains("\\\"fr\\\":1");
                CarDiag.log(getCarContext(), (ok ? "畫面正常 " : "畫面沒在畫 ") + v + " " + nat);
                if (ok) { frameRebuilds = 0; return; }
                if (engine != e0) return;
                if (!retried) {
                    // 第一步：畫布重接一次、叫醒網頁、重新顯示，再檢查一次
                    kickSurface("沒在畫");
                    try { wv.onResume(); wv.resumeTimers(); wv.setVisibility(android.view.View.VISIBLE); } catch (Exception ignored) { }
                    if (presentation != null && !presentation.isShowing()) { try { presentation.show(); } catch (Exception ex) { CarDiag.log(getCarContext(), "重新顯示失敗：" + ex); } }
                    if (root != null) { root.requestLayout(); root.invalidate(); }
                    main.postDelayed(() -> checkFrames(e0, true), 1500);
                    return;
                }
                // 第二步：整個重建（最多連續 2 次）
                Surface sf = surfaceNow;
                if (sf == null || !sf.isValid() || frameRebuilds >= 2) return;
                frameRebuilds++;
                CarDiag.log(getCarContext(), "重建畫面（第 " + frameRebuilds + " 次）");
                build(sf, width, height, this.dpi);
            });
        }, 1500);
    }

    @Override
    public void onSurfaceDestroyed(@NonNull SurfaceContainer sc) {
        // 畫布暫時被拿走（倒車顯影、切換畫面）：網頁繼續在背景跑，等畫布回來再接上
        surfaceNow = null;
        surfaceGoneAt = SystemClock.elapsedRealtime();
        CarDiag.log(getCarContext(), "畫布被收走");
        if (display != null) { try { display.setSurface(null); } catch (Exception ignored) { } }
    }

    @Override
    public void onDestroy(@NonNull LifecycleOwner owner) {
        synchronized (OPEN) { OPEN.remove(this); }
        tw.tunnellane.app.obd.ObdLink.stop();
        CarDiag.log(getCarContext(), "車機畫面關閉");
        if (rear != null) { rear.release(); rear = null; }
        release();
    }

    // ── 車輛車速（Android Auto 車機提供；不是每台車都有）──
    // 結果傳給網頁：window.__carSpeed(公尺/秒, 狀態, 說明)
    //   狀態 1 = 成功；2 = 車子沒實作；3 = 暫時沒有；0 = 未知；-1 = 車機版本太舊；-2 = 沒有權限；-3 = 錯誤；-4 = 車子沒回應
    private static final String CAR_SPEED_PERM = "com.google.android.gms.permission.CAR_SPEED";
    private CarInfo carInfo;
    private OnCarDataAvailableListener<Speed> speedListener;
    private boolean carSpeedGot, carSpeedAsked, carSpeedFlushQueued;
    private long carSpeedLastSent, carSpeedRateAt;
    private int carSpeedCount;
    private float carSpeedHz;
    private String carSpeedSrc = "";
    private Float carSpeedPending;

    private void flushCarSpeed() {
        carSpeedFlushQueued = false;
        Float v = carSpeedPending;
        if (v == null) return;
        carSpeedPending = null;
        carSpeedLastSent = SystemClock.elapsedRealtime();
        sendCarSpeed(v, 1, carSpeedSrc + "|" + String.format(java.util.Locale.US, "%.1f", carSpeedHz));
    }

    private void startCarSpeed() {
        if (carInfo != null) return;
        int api = getCarContext().getCarAppApiLevel();
        if (api < 3) { sendCarSpeed(-1f, -1, "車機的 Android Auto 版本太舊（API " + api + "）"); return; }
        if (ContextCompat.checkSelfPermission(getCarContext(), CAR_SPEED_PERM) != android.content.pm.PackageManager.PERMISSION_GRANTED && !carSpeedAsked) {
            carSpeedAsked = true;
            try {
                // 不管允不允許都試一次（有些車機不需要這個權限；真的不行會在下面回報「沒有權限」）
                getCarContext().requestPermissions(java.util.Collections.singletonList(CAR_SPEED_PERM), (granted, rejected) -> startCarSpeed());
                return;
            } catch (Exception e) { Log.w(TAG, "無法詢問車速權限", e); }
        }
        try {
            CarHardwareManager hw = getCarContext().getCarService(CarHardwareManager.class);
            carInfo = hw.getCarInfo();
            speedListener = sp -> {
                CarValue<Float> raw = sp.getRawSpeedMetersPerSecond();
                CarValue<Float> disp = sp.getDisplaySpeedMetersPerSecond();
                // 優先用「儀表顯示車速」（跟儀表板一致），沒有再用原始車速
                CarValue<Float> v = disp != null && disp.getStatus() == CarValue.STATUS_SUCCESS ? disp : raw;
                int st = v == null ? 0 : v.getStatus();
                Float val = v == null ? null : v.getValue();
                long now = SystemClock.elapsedRealtime();
                if (st == CarValue.STATUS_SUCCESS && val != null) {
                    carSpeedGot = true;
                    carSpeedFedAt = now;
                    carKmh = val * 3.6f;
                    feedBrake(carKmh, false);
                    // 統計車子每秒送幾次（給手機 ⚙ 設定顯示）
                    carSpeedCount++;
                    if (carSpeedRateAt == 0) carSpeedRateAt = now;
                    if (now - carSpeedRateAt >= 5000) { carSpeedHz = carSpeedCount * 1000f / (now - carSpeedRateAt); carSpeedCount = 0; carSpeedRateAt = now; }
                    carSpeedSrc = v == disp ? "disp" : "raw";
                    carSpeedPending = val;
                    // 最多每秒 10 次；被擋下來的「最後一筆」0.1 秒後補送（之前直接丟掉 → 停下來時可能卡在舊數字）
                    long wait = 100 - (now - carSpeedLastSent);
                    if (wait > 0) {
                        if (!carSpeedFlushQueued) { carSpeedFlushQueued = true; main.postDelayed(this::flushCarSpeed, wait); }
                        return;
                    }
                    carSpeedLastSent = now;
                    carSpeedPending = null;
                    sendCarSpeed(val, 1, carSpeedSrc + "|" + String.format(java.util.Locale.US, "%.1f", carSpeedHz));
                } else if (now - carSpeedLastSent > 3000) {
                    carSpeedLastSent = now;
                    sendCarSpeed(-1f, st, st == CarValue.STATUS_UNIMPLEMENTED ? "這台車沒有提供車速" : st == CarValue.STATUS_UNAVAILABLE ? "車速暫時無法取得" : "車速狀態未知");
                }
            };
            carInfo.addSpeedListener(ContextCompat.getMainExecutor(getCarContext()), speedListener);
            startCarGps();
            main.postDelayed(() -> { if (!carSpeedGot && carSpeedLastSent == 0) sendCarSpeed(-1f, -4, "車子沒有回應車速"); }, 10_000);
        } catch (SecurityException e) {
            carInfo = null;
            boolean has = ContextCompat.checkSelfPermission(getCarContext(), CAR_SPEED_PERM) == android.content.pm.PackageManager.PERMISSION_GRANTED;
            // 已經允許卻還是被拒絕 → 車機／Android Auto 不開放給這類 App
            if (has) sendCarSpeed(-1f, -3, "已允許權限，但 Android Auto 拒絕提供車速（" + e.getMessage() + "）");
            else sendCarSpeed(-1f, -2, "");
        } catch (Exception e) {
            carInfo = null;
            Log.w(TAG, "讀取車速失敗", e);
            sendCarSpeed(-1f, -3, "讀取車速失敗：" + e.getClass().getSimpleName());
        }
    }

    private void sendCarSpeed(float v, int status, String note) {
        if (engine == null) return;
        String n = note.replace("\\", "").replace("'", "").replace("\n", " ").replace("\r", " ");
        engine.eval("window.__carSpeed&&window.__carSpeed(" + v + "," + status + ",'" + n + "')");
    }

    // ── 車輛資訊測試：Android Auto 開放的每一項都試一次，看這台車給哪些（結果顯示在手機 ⚙ 設定）──
    private boolean infoTestRunning;

    private static String cv(CarValue<?> v) {
        if (v == null) return "✗ 沒有資料";
        switch (v.getStatus()) {
            case CarValue.STATUS_SUCCESS: return v.getValue() == null ? "✗ 沒有資料" : "✓";
            case CarValue.STATUS_UNIMPLEMENTED: return "✗ 車子沒提供";
            case CarValue.STATUS_UNAVAILABLE: return "✗ 暫時沒有";
            default: return "✗ 狀態未知";
        }
    }
    private static boolean ok(CarValue<?> v) { return v != null && v.getStatus() == CarValue.STATUS_SUCCESS && v.getValue() != null; }

    private void put(JSONObject r, String key, String val) {
        try { if (!r.has(key)) r.put(key, val); } catch (Exception ignored) { }
    }
    private void putErr(JSONObject r, String key, Exception e) {
        put(r, key, e instanceof SecurityException ? "✗ 沒有權限（手機 ⚙ 設定允許「車輛資訊」）" : "✗ 錯誤：" + e.getClass().getSimpleName());
    }

    private void runCarInfoTest() {
        if (infoTestRunning || engine == null) return;
        int api = getCarContext().getCarAppApiLevel();
        JSONObject r = new JSONObject();
        put(r, "api", "車機 Android Auto API " + api);
        if (api < 3) { sendInfoTest(r); return; }
        infoTestRunning = true;
        Executor ex = ContextCompat.getMainExecutor(getCarContext());
        CarInfo ci; CarSensors cs;
        try {
            CarHardwareManager hw = getCarContext().getCarService(CarHardwareManager.class);
            ci = hw.getCarInfo(); cs = hw.getCarSensors();
        } catch (Exception e) { putErr(r, "error", e); infoTestRunning = false; sendInfoTest(r); return; }

        try {
            ci.fetchModel(ex, m -> {
                String v = ok(m.getManufacturer()) || ok(m.getName()) || ok(m.getYear())
                        ? "✓ " + (ok(m.getManufacturer()) ? m.getManufacturer().getValue() : "") + " " + (ok(m.getName()) ? m.getName().getValue() : "") + " " + (ok(m.getYear()) ? m.getYear().getValue() : "")
                        : cv(m.getName());
                put(r, "model", v.trim());
            });
        } catch (Exception e) { putErr(r, "model", e); }

        try {
            final OnCarDataAvailableListener<Compass>[] h = new OnCarDataAvailableListener[1];
            h[0] = c -> {
                CarValue<List<Float>> o = c.getOrientations();
                put(r, "compass", ok(o) && !o.getValue().isEmpty() ? "✓ 方位 " + Math.round(o.getValue().get(0)) + "°" : cv(o));
                try { cs.removeCompassListener(h[0]); } catch (Exception ignored) { }
            };
            cs.addCompassListener(CarSensors.UPDATE_RATE_NORMAL, ex, h[0]);
        } catch (Exception e) { putErr(r, "compass", e); }

        try {
            final OnCarDataAvailableListener<CarHardwareLocation>[] h = new OnCarDataAvailableListener[1];
            h[0] = l -> {
                CarValue<android.location.Location> v = l.getLocation();
                put(r, "car_gps", ok(v) ? "✓ 誤差 " + Math.round(v.getValue().getAccuracy()) + " 公尺" : cv(v));
                try { cs.removeCarHardwareLocationListener(h[0]); } catch (Exception ignored) { }
            };
            cs.addCarHardwareLocationListener(CarSensors.UPDATE_RATE_NORMAL, ex, h[0]);
        } catch (Exception e) { putErr(r, "car_gps", e); }

        try {
            final OnCarDataAvailableListener<Accelerometer>[] h = new OnCarDataAvailableListener[1];
            h[0] = a -> {
                CarValue<List<Float>> f = a.getForces();
                put(r, "accel", ok(f) && f.getValue().size() >= 3 ? "✓ 加速度 " + fmt3(f.getValue()) : cv(f));
                try { cs.removeAccelerometerListener(h[0]); } catch (Exception ignored) { }
            };
            cs.addAccelerometerListener(CarSensors.UPDATE_RATE_NORMAL, ex, h[0]);
        } catch (Exception e) { putErr(r, "accel", e); }

        try {
            final OnCarDataAvailableListener<Gyroscope>[] h = new OnCarDataAvailableListener[1];
            h[0] = g -> {
                CarValue<List<Float>> f = g.getRotations();
                put(r, "gyro", ok(f) && f.getValue().size() >= 3 ? "✓ 陀螺儀 " + fmt3(f.getValue()) : cv(f));
                try { cs.removeGyroscopeListener(h[0]); } catch (Exception ignored) { }
            };
            cs.addGyroscopeListener(CarSensors.UPDATE_RATE_NORMAL, ex, h[0]);
        } catch (Exception e) { putErr(r, "gyro", e); }

        try { put(r, "dark", "✓ 日夜模式（目前" + (getCarContext().isDarkMode() ? "夜間" : "白天") + "）"); } catch (Exception e) { putErr(r, "dark", e); }

        // 12 秒後整理結果（沒回應的項目標「沒有回應」）
        main.postDelayed(() -> {
            for (String k : new String[]{"model", "compass", "car_gps", "accel", "gyro"}) put(r, k, "✗ 車子沒有回應");
            put(r, "speed", carSpeedGot ? "✓ 車速（已在使用）" : "✗ 沒有車速");
            infoTestRunning = false;
            sendInfoTest(r);
        }, 12_000);
    }

    private static String fmt3(List<Float> v) {
        return String.format(java.util.Locale.US, "%.1f / %.1f / %.1f", v.get(0), v.get(1), v.get(2));
    }

    // ── 車機日夜模式（跟大燈／車內亮度連動）→ 車道動畫白天／夜景 ──
    public void pushDark() {
        if (engine == null) return;
        boolean dark;
        try { dark = getCarContext().isDarkMode(); } catch (Exception e) { return; }
        engine.eval("window.__carDark=" + dark + ";");
    }

    // ── 車上的加速度計／陀螺儀（有提供才用；每秒最多 10 次送給畫面）──
    private OnCarDataAvailableListener<Accelerometer> accListener;
    private OnCarDataAvailableListener<Gyroscope> gyroListener;
    private long accSent, gyroSent;

    private void startCarMotion() {
        if (accListener != null || getCarContext().getCarAppApiLevel() < 3) return;
        try {
            CarSensors cs = getCarContext().getCarService(CarHardwareManager.class).getCarSensors();
            Executor ex = ContextCompat.getMainExecutor(getCarContext());
            accListener = a -> {
                CarValue<List<Float>> f = a.getForces();
                long now = SystemClock.elapsedRealtime();
                if (!ok(f) || f.getValue().size() < 3 || engine == null || now - accSent < 100) return;
                accSent = now;
                List<Float> v = f.getValue();
                engine.eval("window.__carAccel&&window.__carAccel(" + v.get(0) + "," + v.get(1) + "," + v.get(2) + ")");
            };
            cs.addAccelerometerListener(CarSensors.UPDATE_RATE_FASTEST, ex, accListener);
            gyroListener = g -> {
                CarValue<List<Float>> f = g.getRotations();
                long now = SystemClock.elapsedRealtime();
                if (!ok(f) || f.getValue().size() < 3 || engine == null || now - gyroSent < 100) return;
                gyroSent = now;
                List<Float> v = f.getValue();
                engine.eval("window.__carGyro&&window.__carGyro(" + v.get(0) + "," + v.get(1) + "," + v.get(2) + ")");
            };
            cs.addGyroscopeListener(CarSensors.UPDATE_RATE_FASTEST, ex, gyroListener);
        } catch (Exception e) { Log.w(TAG, "車上加速度計／陀螺儀讀不到", e); }
    }

    // ── 導航資訊送到儀表板／抬頭顯示器（車子支援的話，跟 Google 地圖一樣顯示轉彎箭頭與距離）──
    private NavigationManager navManager;
    private boolean navStarted;

    private void onNavTrip(String json) {
        try {
            if (navManager == null) {
                navManager = getCarContext().getCarService(NavigationManager.class);
                navManager.setNavigationManagerCallback(new NavigationManagerCallback() {
                    @Override public void onStopNavigation() {
                        navStarted = false;
                        if (engine != null) engine.eval("window.__car&&window.__car.stopNav&&window.__car.stopNav()");
                    }
                });
            }
            JSONObject o = new JSONObject(json);
            if (!o.optBoolean("active")) {
                if (navStarted) { navManager.navigationEnded(); navStarted = false; }
                return;
            }
            if (!navStarted) { navManager.navigationStarted(); navStarted = true; }
            String type = o.optString("type"), mod = o.optString("mod");
            int mt = maneuverType(type, mod);
            Maneuver.Builder mb = new Maneuver.Builder(mt).setIcon(new CarIcon.Builder(IconCompat.createWithBitmap(arrowBitmap(mt))).build());
            if (mt == Maneuver.TYPE_ROUNDABOUT_ENTER_AND_EXIT_CCW) mb.setRoundaboutExitNumber(Math.max(1, o.optInt("exit", 1)));
            Step.Builder sb = new Step.Builder(o.optString("text", "")).setManeuver(mb.build());
            String road = o.optString("road", "");
            if (!road.isEmpty()) sb.setRoad(road);
            long now = System.currentTimeMillis();
            double dist = o.optDouble("dist", 0), remain = o.optDouble("remain", 0);
            long remainSec = Math.max(0, Math.round(o.optDouble("remainDur", 0)));
            java.util.TimeZone tz = java.util.TimeZone.getDefault();
            TravelEstimate stepEst = new TravelEstimate.Builder(dist(dist), DateTimeWithZone.create(now + remainSec * 1000, tz)).setRemainingTimeSeconds(remainSec).build();
            TravelEstimate destEst = new TravelEstimate.Builder(dist(remain), DateTimeWithZone.create(now + remainSec * 1000, tz)).setRemainingTimeSeconds(remainSec).build();
            Trip trip = new Trip.Builder()
                    .addStep(sb.build(), stepEst)
                    .addDestination(new Destination.Builder().setName(o.optString("dest", "目的地")).build(), destEst)
                    .setLoading(false).build();
            navManager.updateTrip(trip);
        } catch (Exception e) { Log.w(TAG, "導航資訊送不到儀表板", e); }
    }

    private static Distance dist(double m) {
        if (m >= 1000) return Distance.create(Math.round(m / 100) / 10.0, Distance.UNIT_KILOMETERS);
        return Distance.create(Math.max(0, Math.round(m / 10) * 10), Distance.UNIT_METERS);
    }

    private static int maneuverType(String type, String mod) {
        boolean left = mod.contains("left"), right = mod.contains("right");
        switch (type) {
            case "arrive": return Maneuver.TYPE_DESTINATION;
            case "depart": return Maneuver.TYPE_DEPART;
            case "off ramp": return left ? Maneuver.TYPE_OFF_RAMP_NORMAL_LEFT : Maneuver.TYPE_OFF_RAMP_NORMAL_RIGHT;
            case "on ramp": return left ? Maneuver.TYPE_ON_RAMP_NORMAL_LEFT : Maneuver.TYPE_ON_RAMP_NORMAL_RIGHT;
            case "fork": return left ? Maneuver.TYPE_FORK_LEFT : right ? Maneuver.TYPE_FORK_RIGHT : Maneuver.TYPE_STRAIGHT;
            case "merge": return left ? Maneuver.TYPE_MERGE_LEFT : right ? Maneuver.TYPE_MERGE_RIGHT : Maneuver.TYPE_MERGE_SIDE_UNSPECIFIED;
            case "roundabout": case "rotary": return Maneuver.TYPE_ROUNDABOUT_ENTER_AND_EXIT_CCW;
            default:
                if (mod.equals("uturn")) return Maneuver.TYPE_U_TURN_LEFT;
                if (mod.equals("sharp left")) return Maneuver.TYPE_TURN_SHARP_LEFT;
                if (mod.equals("sharp right")) return Maneuver.TYPE_TURN_SHARP_RIGHT;
                if (mod.equals("slight left")) return Maneuver.TYPE_TURN_SLIGHT_LEFT;
                if (mod.equals("slight right")) return Maneuver.TYPE_TURN_SLIGHT_RIGHT;
                if (left) return Maneuver.TYPE_TURN_NORMAL_LEFT;
                if (right) return Maneuver.TYPE_TURN_NORMAL_RIGHT;
                return Maneuver.TYPE_STRAIGHT;
        }
    }

    /** 轉彎箭頭圖示（白色，128×128）：直行、左右轉、微彎、迴轉、目的地 */
    private static android.graphics.Bitmap arrowBitmap(int t) {
        android.graphics.Bitmap b = android.graphics.Bitmap.createBitmap(128, 128, android.graphics.Bitmap.Config.ARGB_8888);
        Canvas c = new Canvas(b);
        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        p.setColor(Color.WHITE); p.setStyle(Paint.Style.STROKE); p.setStrokeWidth(14); p.setStrokeCap(Paint.Cap.ROUND); p.setStrokeJoin(Paint.Join.ROUND);
        Paint f = new Paint(Paint.ANTI_ALIAS_FLAG); f.setColor(Color.WHITE); f.setStyle(Paint.Style.FILL);
        android.graphics.Path path = new android.graphics.Path();
        if (t == Maneuver.TYPE_DESTINATION) { c.drawCircle(64, 52, 26, p); path.moveTo(64, 78); path.lineTo(64, 118); c.drawPath(path, p); return b; }
        float ang;   // 箭頭最後指的角度（0＝往上，負＝往左）
        switch (t) {
            case Maneuver.TYPE_TURN_NORMAL_LEFT: case Maneuver.TYPE_OFF_RAMP_NORMAL_LEFT: case Maneuver.TYPE_ON_RAMP_NORMAL_LEFT: ang = -90; break;
            case Maneuver.TYPE_TURN_NORMAL_RIGHT: case Maneuver.TYPE_OFF_RAMP_NORMAL_RIGHT: case Maneuver.TYPE_ON_RAMP_NORMAL_RIGHT: ang = 90; break;
            case Maneuver.TYPE_TURN_SLIGHT_LEFT: case Maneuver.TYPE_FORK_LEFT: case Maneuver.TYPE_MERGE_LEFT: ang = -45; break;
            case Maneuver.TYPE_TURN_SLIGHT_RIGHT: case Maneuver.TYPE_FORK_RIGHT: case Maneuver.TYPE_MERGE_RIGHT: ang = 45; break;
            case Maneuver.TYPE_TURN_SHARP_LEFT: ang = -135; break;
            case Maneuver.TYPE_TURN_SHARP_RIGHT: ang = 135; break;
            case Maneuver.TYPE_U_TURN_LEFT: ang = 180; break;
            default: ang = 0;
        }
        if (ang == 180) {
            path.moveTo(84, 118); path.lineTo(84, 50); path.arcTo(new android.graphics.RectF(44, 30, 84, 70), 0, -180, false); path.lineTo(44, 80);
            c.drawPath(path, p);
            android.graphics.Path h = new android.graphics.Path(); h.moveTo(24, 74); h.lineTo(64, 74); h.lineTo(44, 102); h.close(); c.drawPath(h, f);
            return b;
        }
        // 從下方中間往上，到中心後轉向 ang
        double r = Math.toRadians(ang);
        float ex = (float) (64 + Math.sin(r) * 44), ey = (float) (60 - Math.cos(r) * 44);
        path.moveTo(64, 120); path.lineTo(64, 60); path.lineTo(ex, ey);
        c.drawPath(path, p);
        float hx = (float) Math.sin(r), hy = (float) -Math.cos(r), px = -hy, py = hx;
        android.graphics.Path h = new android.graphics.Path();
        h.moveTo(ex + hx * 18, ey + hy * 18); h.lineTo(ex + px * 18, ey + py * 18); h.lineTo(ex - px * 18, ey - py * 18); h.close();
        c.drawPath(h, f);
        return b;
    }

    private void sendInfoTest(JSONObject r) {
        if (engine == null) return;
        engine.eval("window.__carInfoTest&&window.__carInfoTest(" + r.toString() + ")");
    }

    // ── 車子的 GPS（Android Auto 車機提供）：持續送給所有引擎；第一次拿到時語音「GPS已啟動」──
    private OnCarDataAvailableListener<CarHardwareLocation> carLocListener;
    private CarSensors carSensors;
    private boolean carGpsAnnounced;
    private long bootAt;

    private void startCarGps() {
        if (carLocListener != null || getCarContext().getCarAppApiLevel() < 3) return;
        try {
            carSensors = getCarContext().getCarService(CarHardwareManager.class).getCarSensors();
            carLocListener = l -> {
                CarValue<android.location.Location> v = l.getLocation();
                if (!ok(v)) return;
                LaneEngine.carLocation(v.getValue());
                if (!carGpsAnnounced && engine != null) {
                    carGpsAnnounced = true;
                    // 開機音＋載入動畫＋「車載模式已啟動」約 5 秒：GPS 太早接上就排在後面，不疊在一起
                    long wait = Math.max(0, bootAt + 7000 - SystemClock.elapsedRealtime());
                    // 開場動畫（地圖從地球飛進來）會自己在落地時唸「GPS已啟動」：先問畫面，畫面要唸就不重複
                    final LaneEngine e0 = engine;
                    e0.eval("!!(window.__gpsIntro&&window.__gpsIntro())", res -> {
                        if ("true".equals(res)) return;
                        main.postDelayed(() -> { if (engine != null) engine.chimeThenSay(false, "GPS已啟動"); }, wait);
                    });
                }
            };
            carSensors.addCarHardwareLocationListener(CarSensors.UPDATE_RATE_FASTEST, ContextCompat.getMainExecutor(getCarContext()), carLocListener);
        } catch (Exception e) { carLocListener = null; Log.w(TAG, "車上 GPS 讀不到", e); }
    }

    private void stopCarSpeed() {
        try { if (carSensors != null && carLocListener != null) carSensors.removeCarHardwareLocationListener(carLocListener); } catch (Exception ignored) { }
        carLocListener = null;
        try { if (carInfo != null && speedListener != null) carInfo.removeSpeedListener(speedListener); } catch (Exception ignored) { }
        carInfo = null; speedListener = null; carSpeedLastSent = 0;
        try {
            CarSensors cs = getCarContext().getCarService(CarHardwareManager.class).getCarSensors();
            if (accListener != null) cs.removeAccelerometerListener(accListener);
            if (gyroListener != null) cs.removeGyroscopeListener(gyroListener);
        } catch (Exception ignored) { }
        accListener = null; gyroListener = null;
    }

    private void release() {
        try { if (navManager != null && navStarted) navManager.navigationEnded(); } catch (Exception ignored) { }
        navStarted = false;
        stopCarSpeed();
        boolean wasActive = engine != null;
        main.removeCallbacks(speedTick);
        if (pendingUp != null) { main.removeCallbacks(pendingUp); pendingUp = null; }
        if (rear != null) rear.detach();
        if (yt != null) { yt.destroy(); yt = null; }
        ytShown = false;
        root = null;
        if (presentation != null) { try { presentation.dismiss(); } catch (Exception ignored) { } presentation = null; }
        if (engine != null) { engine.destroy(); engine = null; }
        if (display != null) { display.release(); display = null; }
        if (wasActive) DriveService.setCarScreenActive(getCarContext(), false);
    }

    private void drawError(Surface surface, Exception e) {
        try {
            Canvas c = surface.lockCanvas(null);
            c.drawColor(0xFF0B1220);
            Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
            p.setColor(Color.WHITE);
            p.setTextSize(28 * density);
            c.drawText("車機畫面無法啟動", 40 * density, 80 * density, p);
            p.setTextSize(16 * density);
            p.setColor(0xFF94A3B8);
            c.drawText(String.valueOf(e.getMessage()), 40 * density, 120 * density, p);
            surface.unlockCanvasAndPost(c);
        } catch (Exception ignored) { }
    }
}
