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
import androidx.car.app.hardware.info.EnergyLevel;
import androidx.car.app.hardware.info.EnergyProfile;
import androidx.car.app.hardware.info.Mileage;
import androidx.car.app.hardware.info.Model;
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
            main.postDelayed(this, 500);
        }
    };

    public LaneCarScreen(@NonNull CarContext ctx) {
        super(ctx);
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
        ActionStrip strip = new ActionStrip.Builder()
                .addAction(new Action.Builder()
                        .setIcon(icon(voiceOn ? R.drawable.ic_car_voice_on : R.drawable.ic_car_voice_off))
                        .setOnClickListener(() -> cmd("voice"))
                        .build())
                .addAction(new Action.Builder()
                        .setIcon(icon(R.drawable.ic_car_my_location))
                        .setOnClickListener(() -> cmd("recenter"))
                        .build())
                .build();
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
        if (surface == null) return;
        int w = sc.getWidth(), h = sc.getHeight();
        int dpi = sc.getDpi() > 0 ? sc.getDpi() : 160;
        // 倒車顯影 / 切到別的畫面再回來：沿用原本的網頁，只把新的畫布接上去（不重新載入 → 不黑屏、音樂不斷）
        if (display != null && engine != null && presentation != null) {
            try {
                if (w != width || h != height || dpi != this.dpi) {
                    width = w; height = h; this.dpi = dpi; density = dpi / 160f;
                    display.resize(w, h, dpi);
                }
                display.setSurface(surface);
                if (root != null) { root.requestLayout(); root.invalidate(); }
                engine.getView().invalidate();
                engine.eval("window.dispatchEvent(new Event('resize'));window.__map&&window.__map.invalidateSize(false)");
                return;
            } catch (Exception e) {
                Log.w(TAG, "重接畫布失敗，改為重建", e);
            }
        }
        build(surface, w, h, dpi);
    }

    private void build(Surface surface, int w, int h, int dpi) {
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
            engine = new LaneEngine(presentation.getContext(), "car");
            engine.setAlerts((title, body) -> CarToast.makeText(getCarContext(), title, CarToast.LENGTH_LONG).show());
            engine.setOnReady(() -> {
                applyArea();
                cmdQueryVoice();
                startCarSpeed();
                main.postDelayed(this::runCarInfoTest, 3000);
            });
            // 網頁繪圖程序被回收 → 用目前的畫布整個重建
            engine.setOnGone(() -> {
                Surface s = surfaceNow;
                if (s != null && s.isValid()) build(s, width, height, this.dpi);
                else release();
            });
            engine.setYouTubeOpener(this::showYouTube);
            root = new FrameLayout(presentation.getContext());
            root.addView(engine.getView(), new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            presentation.setContentView(root);
            presentation.show();
            main.postDelayed(speedTick, 1000);
            DriveService.setCarScreenActive(getCarContext(), true);
        } catch (Exception e) {
            Log.e(TAG, "車機畫面啟動失敗", e);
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
        if (!ytShown && engine != null) engine.eval("window.__car&&window.__car.tapAt&&window.__car.tapAt(" + x / density + "," + y / density + ")");
        final long t = SystemClock.uptimeMillis();
        touch(t, t, MotionEvent.ACTION_DOWN, x, y);
        pendingUp = () -> { pendingUp = null; touch(t, SystemClock.uptimeMillis(), MotionEvent.ACTION_UP, x, y); };
        main.postDelayed(pendingUp, 30);
    }

    private void touch(long down, long time, int action, float x, float y) {
        if (root == null) return;
        MotionEvent e = MotionEvent.obtain(down, time, action, x, y, 0);
        e.setSource(InputDevice.SOURCE_TOUCHSCREEN);
        root.dispatchTouchEvent(e);
        e.recycle();
    }

    @Override
    public void onScroll(float distanceX, float distanceY) {
        if (ytShown && yt != null) { yt.scroll(distanceX / density, distanceY / density); return; }
        if (engine != null) engine.eval("window.__car&&window.__car.scroll(" + distanceX / density + "," + distanceY / density + ")");
    }

    @Override
    public void onFling(float velocityX, float velocityY) { }

    @Override
    public void onScale(float focusX, float focusY, float scaleFactor) {
        if (engine != null) engine.eval("window.__car&&window.__car.scale(" + focusX / density + "," + focusY / density + "," + scaleFactor + ")");
    }

    @Override
    public void onSurfaceDestroyed(@NonNull SurfaceContainer sc) {
        // 畫布暫時被拿走（倒車顯影、切換畫面）：網頁繼續在背景跑，等畫布回來再接上
        surfaceNow = null;
        if (display != null) { try { display.setSurface(null); } catch (Exception ignored) { } }
    }

    @Override
    public void onDestroy(@NonNull LifecycleOwner owner) {
        release();
    }

    // ── 車輛車速（Android Auto 車機提供；不是每台車都有）──
    // 結果傳給網頁：window.__carSpeed(公尺/秒, 狀態, 說明)
    //   狀態 1 = 成功；2 = 車子沒實作；3 = 暫時沒有；0 = 未知；-1 = 車機版本太舊；-2 = 沒有權限；-3 = 錯誤；-4 = 車子沒回應
    private static final String CAR_SPEED_PERM = "com.google.android.gms.permission.CAR_SPEED";
    private CarInfo carInfo;
    private OnCarDataAvailableListener<Speed> speedListener;
    private boolean carSpeedGot, carSpeedAsked;
    private long carSpeedLastSent;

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
                    if (now - carSpeedLastSent < 250) return; // 最多每秒 4 次
                    carSpeedLastSent = now;
                    sendCarSpeed(val, 1, "");
                } else if (now - carSpeedLastSent > 3000) {
                    carSpeedLastSent = now;
                    sendCarSpeed(-1f, st, st == CarValue.STATUS_UNIMPLEMENTED ? "這台車沒有提供車速" : st == CarValue.STATUS_UNAVAILABLE ? "車速暫時無法取得" : "車速狀態未知");
                }
            };
            carInfo.addSpeedListener(ContextCompat.getMainExecutor(getCarContext()), speedListener);
            startFuel();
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
    private static String fuelName(int t) {
        switch (t) {
            case 1: return "無鉛汽油"; case 2: return "含鉛汽油"; case 3: case 4: return "柴油"; case 5: return "生質柴油";
            case 6: return "E85"; case 7: return "LPG"; case 8: return "CNG"; case 9: return "LNG"; case 10: return "電";
            case 11: return "氫"; default: return "其他(" + t + ")";
        }
    }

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
            ci.fetchEnergyProfile(ex, p -> {
                CarValue<List<Integer>> f = p.getFuelTypes();
                if (ok(f)) { StringBuilder sb = new StringBuilder("✓ "); for (Integer t : f.getValue()) sb.append(fuelName(t)).append(' '); put(r, "fuel_type", sb.toString().trim()); }
                else put(r, "fuel_type", cv(f));
            });
        } catch (Exception e) { putErr(r, "fuel_type", e); }

        try {
            final OnCarDataAvailableListener<EnergyLevel>[] h = new OnCarDataAvailableListener[1];
            h[0] = lv -> {
                put(r, "fuel", ok(lv.getFuelPercent()) ? "✓ " + Math.round(lv.getFuelPercent().getValue()) + "%" : cv(lv.getFuelPercent()));
                put(r, "range", ok(lv.getRangeRemainingMeters()) ? "✓ " + Math.round(lv.getRangeRemainingMeters().getValue() / 1000) + " 公里" : cv(lv.getRangeRemainingMeters()));
                put(r, "low_fuel", ok(lv.getEnergyIsLow()) ? "✓ " + (lv.getEnergyIsLow().getValue() ? "油量低" : "油量正常") : cv(lv.getEnergyIsLow()));
                try { ci.removeEnergyLevelListener(h[0]); } catch (Exception ignored) { }
            };
            ci.addEnergyLevelListener(ex, h[0]);
        } catch (Exception e) { putErr(r, "fuel", e); }

        try {
            final OnCarDataAvailableListener<Mileage>[] h = new OnCarDataAvailableListener[1];
            h[0] = mi -> {
                put(r, "odometer", ok(mi.getOdometerMeters()) ? "✓ " + Math.round(mi.getOdometerMeters().getValue() / 1000) + " 公里" : cv(mi.getOdometerMeters()));
                try { ci.removeMileageListener(h[0]); } catch (Exception ignored) { }
            };
            ci.addMileageListener(ex, h[0]);
        } catch (Exception e) { putErr(r, "odometer", e); }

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

        // 12 秒後整理結果（沒回應的項目標「沒有回應」）
        main.postDelayed(() -> {
            for (String k : new String[]{"model", "fuel_type", "fuel", "range", "low_fuel", "odometer", "compass", "car_gps"}) put(r, k, "✗ 車子沒有回應");
            put(r, "speed", carSpeedGot ? "✓ 車速（已在使用）" : "✗ 沒有車速");
            infoTestRunning = false;
            sendInfoTest(r);
        }, 12_000);
    }

    private void sendInfoTest(JSONObject r) {
        if (engine == null) return;
        engine.eval("window.__carInfoTest&&window.__carInfoTest(" + r.toString() + ")");
    }

    // ── 油量／續航（有提供的車才有）：變動或每 30 秒送一次 → window.__carFuel(百分比, 續航公里, 是否低油量)；-1 = 沒有
    private OnCarDataAvailableListener<EnergyLevel> fuelListener;
    private String fuelLast = "";
    private long fuelSentAt;

    private void startFuel() {
        if (carInfo == null || fuelListener != null) return;
        fuelListener = lv -> {
            float pct = ok(lv.getFuelPercent()) ? lv.getFuelPercent().getValue() : -1f;
            float km = ok(lv.getRangeRemainingMeters()) ? lv.getRangeRemainingMeters().getValue() / 1000f : -1f;
            boolean low = ok(lv.getEnergyIsLow()) && Boolean.TRUE.equals(lv.getEnergyIsLow().getValue());
            String key = Math.round(pct) + "|" + Math.round(km) + "|" + low;
            long now = SystemClock.elapsedRealtime();
            if (key.equals(fuelLast) && now - fuelSentAt < 30_000) return;
            fuelLast = key; fuelSentAt = now;
            if (engine != null) engine.eval("window.__carFuel&&window.__carFuel(" + pct + "," + km + "," + low + ")");
        };
        try { carInfo.addEnergyLevelListener(ContextCompat.getMainExecutor(getCarContext()), fuelListener); }
        catch (Exception e) { fuelListener = null; Log.w(TAG, "油量讀不到", e); }
        startOdometer();
    }

    // ── 總里程（有提供的車才有）：每多 0.1 公里送一次 → window.__carOdo(公里)
    private OnCarDataAvailableListener<Mileage> odoListener;
    private long odoLast = -1;

    private void startOdometer() {
        if (carInfo == null || odoListener != null) return;
        odoListener = mi -> {
            if (!ok(mi.getOdometerMeters())) return;
            long hm = Math.round(mi.getOdometerMeters().getValue() / 100f); // 0.1 公里為單位
            if (hm == odoLast) return;
            odoLast = hm;
            if (engine != null) engine.eval("window.__carOdo&&window.__carOdo(" + (hm / 10.0) + ")");
        };
        try { carInfo.addMileageListener(ContextCompat.getMainExecutor(getCarContext()), odoListener); }
        catch (Exception e) { odoListener = null; Log.w(TAG, "里程讀不到", e); }
    }

    private void stopCarSpeed() {
        try { if (carInfo != null && fuelListener != null) carInfo.removeEnergyLevelListener(fuelListener); } catch (Exception ignored) { }
        fuelListener = null; fuelLast = "";
        try { if (carInfo != null && odoListener != null) carInfo.removeMileageListener(odoListener); } catch (Exception ignored) { }
        odoListener = null; odoLast = -1;
        try { if (carInfo != null && speedListener != null) carInfo.removeSpeedListener(speedListener); } catch (Exception ignored) { }
        carInfo = null; speedListener = null; carSpeedLastSent = 0;
    }

    private void release() {
        stopCarSpeed();
        boolean wasActive = engine != null;
        main.removeCallbacks(speedTick);
        if (pendingUp != null) { main.removeCallbacks(pendingUp); pendingUp = null; }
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
