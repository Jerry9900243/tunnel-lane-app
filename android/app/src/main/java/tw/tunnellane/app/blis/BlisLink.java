package tw.tunnellane.app.blis;

import android.Manifest;
import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothManager;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanFilter;
import android.bluetooth.le.ScanRecord;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;

import java.util.Collections;
import java.util.HashSet;
import java.util.Set;

import tw.tunnellane.app.LaneEngine;

/**
 * 盲點感應器（ESP32 廣播，程式在 esp32/BlisSensor）：只收廣播，不連線。
 * 收過一次才會在開車機畫面時自動聽，沒裝的人不會多耗電。所有狀態都在主執行緒上改。
 */
public final class BlisLink {
    public interface Listener { void on(int mode, int left, int right, int rssi, String error); }

    static final int COMPANY = 0xFFFF, NOT_MINE = 0xFF;
    static final long HEARTBEAT = 1000, RESCAN = 20 * 60_000L, QUIET_RESCAN = 30_000L;
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static final Set<String> users = new HashSet<>();
    private static final int[] last = {-1, -1};
    private static final long[] sentAt = {0, 0};
    private static Context app;
    private static BluetoothLeScanner scanner;
    private static long scanAt, heardAt;
    private static volatile Listener listener;

    public static boolean allowed(Context c) {
        String p = Build.VERSION.SDK_INT >= 31 ? Manifest.permission.BLUETOOTH_SCAN : Manifest.permission.ACCESS_FINE_LOCATION;
        return c.checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED;
    }

    /** 車機畫面用：以前收過這個感應器才聽 */
    public static void startCar(Context c) {
        if (prefs(c).getBoolean("seen", false)) start(c, "car", null);
    }

    public static void start(Context c, String who, Listener l) {
        Context a = c.getApplicationContext();
        MAIN.post(() -> {
            app = a;
            if (l != null) listener = l;
            users.add(who);
            if (scanner == null) scan();
            MAIN.removeCallbacks(tick);
            MAIN.postDelayed(tick, 5000);
        });
    }

    public static void stop(String who) {
        MAIN.post(() -> {
            users.remove(who);
            if (who.equals("test")) listener = null;
            if (users.isEmpty()) { MAIN.removeCallbacks(tick); halt(); }
        });
    }

    private static android.content.SharedPreferences prefs(Context c) { return c.getSharedPreferences("blis", Context.MODE_PRIVATE); }

    // Android 會把連續掃描 30 分鐘以上的降速，所以定時重開；藍牙被關掉再打開也靠這裡接回來
    private static final Runnable tick = new Runnable() {
        @Override public void run() {
            long now = SystemClock.elapsedRealtime();
            if (scanner == null || now - scanAt > RESCAN || (now - heardAt > 5000 && now - scanAt > QUIET_RESCAN)) { halt(); scan(); }
            MAIN.postDelayed(this, 5000);
        }
    };

    private static void fail(String e) { Listener l = listener; if (l != null) l.on(-1, NOT_MINE, NOT_MINE, 0, e); }

    @SuppressLint("MissingPermission")
    private static void scan() {
        scanAt = SystemClock.elapsedRealtime();
        if (!allowed(app)) { fail("需要「附近的裝置」權限"); return; }
        try {
            BluetoothManager m = (BluetoothManager) app.getSystemService(Context.BLUETOOTH_SERVICE);
            BluetoothAdapter ad = m == null ? null : m.getAdapter();
            BluetoothLeScanner s = ad == null || !ad.isEnabled() ? null : ad.getBluetoothLeScanner();
            if (s == null) { fail("手機藍牙沒開"); return; }
            ScanFilter f = new ScanFilter.Builder().setManufacturerData(COMPANY, new byte[]{'T', 'M', 'B', 1}, new byte[]{-1, -1, -1, -1}).build();
            s.startScan(Collections.singletonList(f), new ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build(), CB);
            scanner = s;
        } catch (Exception e) { fail("藍牙掃描失敗：" + e.getMessage()); }
    }

    @SuppressLint("MissingPermission")
    private static void halt() {
        BluetoothLeScanner s = scanner;
        scanner = null;
        if (s != null) try { s.stopScan(CB); } catch (Exception ignored) { }
    }

    private static final ScanCallback CB = new ScanCallback() {
        @Override public void onScanResult(int type, ScanResult r) { MAIN.post(() -> got(r)); }
        @Override public void onScanFailed(int code) { MAIN.post(() -> { scanner = null; scanAt = SystemClock.elapsedRealtime(); fail("藍牙掃描失敗（代碼 " + code + "）"); }); }
    };

    private static void got(ScanResult r) {
        ScanRecord rec = r.getScanRecord();
        byte[] d = rec == null ? null : rec.getManufacturerSpecificData(COMPANY);
        if (d == null || d.length < 7 || users.isEmpty()) return;
        heardAt = SystemClock.elapsedRealtime();
        if (!prefs(app).getBoolean("seen", false)) prefs(app).edit().putBoolean("seen", true).apply();
        int[] v = {d[5] & 0xFF, d[6] & 0xFF};
        push(0, "l", v[0]);
        push(1, "r", v[1]);
        Listener l = listener;
        if (l != null) l.on(d[4] & 0xFF, v[0], v[1], r.getRssi(), null);
    }

    /** 有變化馬上送，沒變化每秒送一次讓畫面知道還活著（4 秒沒收到會變灰） */
    private static void push(int i, String k, int v) {
        if (v > 2) return;
        long now = SystemClock.elapsedRealtime();
        if (v == last[i] && now - sentAt[i] < HEARTBEAT) return;
        last[i] = v; sentAt[i] = now;
        LaneEngine.obd("{\"blis\":{\"" + k + "\":" + v + "}}");
    }

    private BlisLink() { }
}
