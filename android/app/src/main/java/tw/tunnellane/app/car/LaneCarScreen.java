package tw.tunnellane.app.car;

import android.app.Presentation;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Rect;
import android.graphics.drawable.ColorDrawable;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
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
    private int width, height;
    private float density = 1f;
    private Rect visible;
    private boolean voiceOn = true;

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
        release();
        width = sc.getWidth();
        height = sc.getHeight();
        int dpi = sc.getDpi() > 0 ? sc.getDpi() : 160;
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
            });
            presentation.setContentView(engine.getView());
            presentation.show();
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

    @Override
    public void onClick(float x, float y) {
        if (engine != null) engine.tap(x, y);
    }

    @Override
    public void onScroll(float distanceX, float distanceY) {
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
        release();
    }

    @Override
    public void onDestroy(@NonNull LifecycleOwner owner) {
        release();
    }

    private void release() {
        boolean wasActive = engine != null;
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
