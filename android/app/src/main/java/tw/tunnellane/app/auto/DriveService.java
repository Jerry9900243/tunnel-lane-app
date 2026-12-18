package tw.tunnellane.app.auto;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.util.Log;

import androidx.annotation.Nullable;
import androidx.car.app.connection.CarConnection;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;
import androidx.lifecycle.Observer;

import tw.tunnellane.app.LaneEngine;
import tw.tunnellane.app.MainActivity;
import tw.tunnellane.app.R;

/**
 * 行車背景服務：
 * - 接上 Android Auto（且開啟自動啟動）→ 在背景跑 car.html 引擎：定位比對、前方壅塞時語音＋通知建議車道
 * - 車機畫面開著時，由車機畫面自己播報，這裡只維持前景服務（保持定位）
 * - Android Auto 斷線 → 自動結束
 */
public class DriveService extends Service {
    private static final String TAG = "DriveService";
    public static final String ACTION_PROBE = "tw.tunnellane.app.PROBE";
    public static final String ACTION_CAR_ON = "tw.tunnellane.app.CAR_ON";
    public static final String ACTION_CAR_OFF = "tw.tunnellane.app.CAR_OFF";
    public static final String ACTION_TEST = "tw.tunnellane.app.TEST";
    public static final String ACTION_STOP = "tw.tunnellane.app.STOP";
    private static final String CH_SERVICE = "drive";
    private static final String CH_ALERT = "lane";
    private static final int NOTIF_ID = 4101;
    private static final long PROBE_TIMEOUT_MS = 120_000;
    private static final long TEST_MS = 10 * 60_000;

    public static volatile boolean running;
    /** 給車機畫面顯示的診斷資訊 */
    public static volatile String fgStatus = "未啟動";
    private static volatile boolean carScreenActive;

    private final Handler main = new Handler(Looper.getMainLooper());
    private LaneEngine engine;
    private CarConnection connection;
    private Observer<Integer> observer;
    private boolean connected, everConnected, testMode, foreground;
    // 停車省電：10 分鐘沒移動 → 關掉引擎（WebView、高精度 GPS、語音）；Android Auto 還連著時只留每分鐘一次的輕量定位，移動就恢復
    private static final long IDLE_MS = 10 * 60_000;
    private boolean idle;
    private android.location.LocationManager liteLm;
    private android.location.LocationListener liteListener;
    private android.location.Location liteAnchor;
    private final Runnable idleTick = new Runnable() {
        @Override public void run() {
            if (engine != null && !carScreenActive && engine.idleMs() > IDLE_MS) {
                Log.i(TAG, "停車超過 10 分鐘，進入省電");
                if (testMode || !connected) { stopSelf(); return; }
                idle = true;
                update();
                startLite();
            }
            main.postDelayed(this, 30_000);
        }
    };
    private int alertId = 5000;

    public static void setCarScreenActive(Context ctx, boolean active) {
        carScreenActive = active;
        if (!active && !running) return;
        try {
            ContextCompat.startForegroundService(ctx, new Intent(ctx, DriveService.class).setAction(active ? ACTION_CAR_ON : ACTION_CAR_OFF));
        } catch (Exception e) {
            Log.w(TAG, "無法啟動前景服務", e);
            fgStatus = "啟動失敗：" + e.getClass().getSimpleName();
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        running = true;
        channels();
        main.postDelayed(idleTick, 30_000);
    }

    @Override
    public int onStartCommand(@Nullable Intent intent, int flags, int startId) {
        String a = intent != null && intent.getAction() != null ? intent.getAction() : ACTION_PROBE;
        if (!startFg()) { stopSelf(); return START_NOT_STICKY; }
        observe();
        switch (a) {
            case ACTION_STOP:
                stopSelf();
                return START_NOT_STICKY;
            case ACTION_TEST:
                testMode = true;
                main.postDelayed(() -> { testMode = false; update(); }, TEST_MS);
                break;
            case ACTION_PROBE:
                main.postDelayed(() -> { if (!everConnected && !testMode && !carScreenActive) stopSelf(); }, PROBE_TIMEOUT_MS);
                break;
            default:
                break;
        }
        update();
        return START_NOT_STICKY;
    }

    private void observe() {
        if (connection != null) return;
        connection = new CarConnection(this);
        observer = type -> {
            boolean was = connected;
            connected = type != null && type != CarConnection.CONNECTION_TYPE_NOT_CONNECTED;
            if (connected) everConnected = true;
            if (connected && !was) { idle = false; stopLite(); } // 重新連上車子：重新開始
            update();
        };
        connection.getType().observeForever(observer);
    }

    private void update() {
        boolean want = !carScreenActive && !idle && (testMode || (connected && AutoPrefs.autoStart(this)));
        if (want && engine == null) {
            engine = new LaneEngine(this, "bg");
            engine.setAlerts(this::postAlert);
        } else if (!want && engine != null) {
            engine.destroy();
            engine = null;
        }
        if (!carScreenActive && !testMode && !want && (everConnected && !connected || !AutoPrefs.autoStart(this))) {
            stopSelf();
            return;
        }
        refreshNotification();
    }

    @android.annotation.SuppressLint("MissingPermission")
    private void startLite() {
        if (liteListener != null) return;
        try {
            liteLm = (android.location.LocationManager) getSystemService(LOCATION_SERVICE);
            liteAnchor = null;
            liteListener = new android.location.LocationListener() {
                @Override public void onLocationChanged(android.location.Location loc) {
                    if (liteAnchor == null) { liteAnchor = loc; return; }
                    if (loc.distanceTo(liteAnchor) > 300f || (loc.hasSpeed() && loc.getSpeed() > 4f)) {
                        Log.i(TAG, "偵測到移動，恢復行車播報");
                        stopLite();
                        idle = false;
                        update();
                    }
                }
                @Override public void onStatusChanged(String p, int st, android.os.Bundle b) { }
                @Override public void onProviderEnabled(String p) { }
                @Override public void onProviderDisabled(String p) { }
            };
            String p = liteLm.getAllProviders().contains(android.location.LocationManager.NETWORK_PROVIDER)
                    ? android.location.LocationManager.NETWORK_PROVIDER : android.location.LocationManager.GPS_PROVIDER;
            liteLm.requestLocationUpdates(p, 60_000, 100f, liteListener, Looper.getMainLooper());
        } catch (Exception e) {
            Log.w(TAG, "輕量定位啟動失敗", e);
        }
    }

    private void stopLite() {
        if (liteLm != null && liteListener != null) { try { liteLm.removeUpdates(liteListener); } catch (Exception ignored) { } }
        liteListener = null;
    }

    private String statusText() {
        if (carScreenActive) return "車機畫面使用中";
        if (idle) return "停車中・已暫停省電（開車移動會自動恢復）";
        if (engine != null) return testMode ? "測試中：行車車道語音播報（10 分鐘）" : "Android Auto 已連線：前方壅塞時語音播報建議車道";
        return "等待 Android Auto 連線…";
    }

    private Notification buildNotification() {
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        PendingIntent stop = PendingIntent.getService(this, 1, new Intent(this, DriveService.class).setAction(ACTION_STOP),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        return new NotificationCompat.Builder(this, CH_SERVICE)
                .setSmallIcon(R.drawable.ic_stat_lane)
                .setContentTitle("行車車道偵測")
                .setContentText(statusText())
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setContentIntent(open)
                .addAction(0, "停止", stop)
                .setCategory("navigation")
                .build();
    }

    private boolean startFg() {
        if (foreground) return true;
        try {
            int type = Build.VERSION.SDK_INT >= 29 ? ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION : 0;
            ServiceCompat.startForeground(this, NOTIF_ID, buildNotification(), type);
            foreground = true;
            fgStatus = "運作中";
            return true;
        } catch (Exception e) {
            Log.w(TAG, "前景服務被系統拒絕（缺定位權限？）", e);
            fgStatus = "被系統拒絕：" + e.getClass().getSimpleName();
            return false;
        }
    }

    private void refreshNotification() {
        if (!foreground || !canNotify()) return;
        try { NotificationManagerCompat.from(this).notify(NOTIF_ID, buildNotification()); } catch (SecurityException ignored) { }
    }

    private void postAlert(String title, String body) {
        if (!canNotify()) return;
        PendingIntent open = PendingIntent.getActivity(this, 2, new Intent(this, MainActivity.class),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification n = new NotificationCompat.Builder(this, CH_ALERT)
                .setSmallIcon(R.drawable.ic_stat_lane)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setAutoCancel(true)
                .setContentIntent(open)
                .build();
        try { NotificationManagerCompat.from(this).notify(++alertId, n); } catch (SecurityException ignored) { }
    }

    private boolean canNotify() {
        return Build.VERSION.SDK_INT < 33
                || ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
    }

    private void channels() {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm.getNotificationChannel(CH_SERVICE) == null) {
            nm.createNotificationChannel(new NotificationChannel(CH_SERVICE, "行車偵測（常駐）", NotificationManager.IMPORTANCE_LOW));
        }
        if (nm.getNotificationChannel(CH_ALERT) == null) {
            nm.createNotificationChannel(new NotificationChannel(CH_ALERT, "車道建議", NotificationManager.IMPORTANCE_HIGH));
        }
    }

    /** 手機上把 App 從「最近使用」滑掉：車機畫面一起關掉、背景服務停止，整個 App 結束（下次點開是全新啟動） */
    @Override
    public void onTaskRemoved(Intent rootIntent) {
        super.onTaskRemoved(rootIntent);
        tw.tunnellane.app.car.LaneCarScreen.closeAll();
        // 用另一個 Handler：stopSelf → onDestroy 會清掉 main 上排好的工作
        Handler h = new Handler(Looper.getMainLooper());
        h.postDelayed(() -> {
            try { stopForeground(true); } catch (Exception ignored) { }
            stopSelf();
            h.postDelayed(() -> android.os.Process.killProcess(android.os.Process.myPid()), 800);
        }, 700);
    }

    @Override
    public void onDestroy() {
        running = false;
        if (foreground) fgStatus = "已停止";
        main.removeCallbacksAndMessages(null);
        if (connection != null && observer != null) connection.getType().removeObserver(observer);
        main.removeCallbacks(idleTick);
        stopLite();
        if (engine != null) { engine.destroy(); engine = null; }
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) { return null; }
}
