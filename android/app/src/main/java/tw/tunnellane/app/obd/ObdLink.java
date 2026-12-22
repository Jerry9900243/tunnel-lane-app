package tw.tunnellane.app.obd;

import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothSocket;
import android.content.Context;
import android.os.SystemClock;
import android.util.Log;

import org.json.JSONObject;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.Locale;
import java.util.UUID;

import tw.tunnellane.app.LaneEngine;

/**
 * 車機畫面開著時，在背景持續讀 OBD（ELM327 藍牙接收器）：
 *  - 快的（每輪）：轉速、檔位、進氣壓力（算增壓）
 *  - 慢的（每輪輪流一項）：水溫、油量、電壓、外氣溫度、變速箱油溫、大氣壓力、進氣溫度、節氣門、油耗、負載
 *  - 很慢（每 30 秒）：總里程、機油壽命
 * 全部只送「讀取」指令。斷線自動重連。讀到的值用 window.__obd({...}) 送給畫面。
 */
public final class ObdLink {
    private static final String TAG = "ObdLink";
    private static final UUID SPP = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB");
    private static final String PREF = "obd";
    private static ObdLink cur;

    public static void saveAddress(Context c, String addr) { c.getApplicationContext().getSharedPreferences(PREF, Context.MODE_PRIVATE).edit().putString("addr", addr).apply(); }
    public static String address(Context c) { return c.getApplicationContext().getSharedPreferences(PREF, Context.MODE_PRIVATE).getString("addr", null); }

    /** 「盲點訊號」測試確認 OBD 孔收得到盲點才會打開；沒測過或收不到就不花時間去聽 */
    public static void saveBlis(Context c, boolean on) { c.getApplicationContext().getSharedPreferences(PREF, Context.MODE_PRIVATE).edit().putBoolean("blis", on).apply(); }
    private static boolean blisOn(Context c) { return c.getSharedPreferences(PREF, Context.MODE_PRIVATE).getBoolean("blis", false); }

    /** 這顆接收器能不能問引擎以外的電腦（照接收器分開記，換一顆會重新試） */
    public static void saveModules(Context c, String addr, boolean ok) { c.getApplicationContext().getSharedPreferences(PREF, Context.MODE_PRIVATE).edit().putBoolean("modules:" + addr, ok).apply(); }

    private static Context appCtx;
    private static boolean wanted;      // 車機畫面開著＝要讀

    /** 車機畫面開啟時呼叫 */
    public static synchronized void start(Context c) {
        appCtx = c.getApplicationContext();
        wanted = true;
        if (cur != null) return;
        String a = address(c);
        if (a == null) return;           // 還沒在手機設定選過接收器
        cur = new ObdLink(a);
        cur.t.start();
    }
    /** 車機畫面關閉時呼叫 */
    public static synchronized void stop() { wanted = false; halt(); }
    /** 手機上跑 OBD 測試時先讓出接收器（測試完呼叫 resume 接回來） */
    public static synchronized void pause() { halt(); }
    public static synchronized void resume() { if (wanted && appCtx != null) start(appCtx); }
    private static void halt() {
        if (cur == null) return;
        cur.stopped = true;
        cur.close();
        cur = null;
    }

    private final String addr;
    private final Thread t = new Thread(this::loop, "obd-link");
    private volatile boolean stopped;
    private BluetoothSocket sock;
    private InputStream in;
    private OutputStream os;
    private final JSONObject data = new JSONObject();

    private ObdLink(String addr) { this.addr = addr; }

    private void loop() {
        int fails = 0;
        while (!stopped) {
            try {
                status("connecting");
                connect();
                if (!init()) throw new IOException("讀不到車子（引擎沒發動？）");
                status("ok");
                fails = 0;
                poll();
            } catch (Exception e) {
                if (stopped) break;
                Log.w(TAG, "OBD 中斷：" + e.getMessage());
                status("error:" + e.getMessage());
            } finally { close(); }
            fails++;
            SystemClock.sleep(fails < 3 ? 4000 : 15000);
        }
    }

    private final String[] slow = { "0105", "012F", "0142", "0146", "221E1C", "0133", "0134", "010F", "0111", "015E", "0104", "010D" };

    private void poll() throws IOException, org.json.JSONException {
        int i = 0;
        long lastVerySlow = 0, lastBcm = SystemClock.elapsedRealtime() - 50_000;
        int bad = 0;
        if (!appCtx.getSharedPreferences(PREF, Context.MODE_PRIVATE).getBoolean("modules:" + addr, true)) bcmFails = 3;   // 已知不會切換：不去白問
        final boolean blis = blisOn(appCtx);
        while (!stopped) {
            // 連續 5 輪轉速都讀不到（接收器的 CAN 卡住）→ 拋出去重新連線、重置
            if (!read("010C")) { if (++bad >= 5) throw new IOException("車子沒有回應（接收器可能卡住）"); } else bad = 0;
            if (blis) readBlis();
            read("221E12"); read("010B");
            if (blis) readBlis();
            read(slow[i++ % slow.length]);
            long now = SystemClock.elapsedRealtime();
            if (now - lastVerySlow > 30_000) { read("22DD01"); read("22054B"); lastVerySlow = now; }
            // 電瓶電量在車身電腦：每 60 秒過去問一次（約 2 秒），連續 3 次連不到就不再試，免得白白打斷轉速、檔位
            if (bcmFails < 3 && now - lastBcm > 60_000) { readBcm(); lastBcm = SystemClock.elapsedRealtime(); }
            data.put("t", System.currentTimeMillis());
            LaneEngine.obd(data.toString());
        }
    }

    // 盲點：兩側各聽一次就馬上送給畫面（不等整輪讀完）；沒聽到就不送，畫面 4 秒沒更新會自己變灰
    private final CanBroadcast bus = new CanBroadcast(this::cmd);
    private void readBlis() throws IOException {
        int[] l, r;
        try { bus.begin(); l = bus.read("3A6"); r = bus.read("3A7"); } finally { bus.end(); }
        sendBlis(l, r);
    }
    /** 送左右盲點狀態給車機畫面：0 沒車、1 燈亮、2 燈閃、3 故障、4 被遮住；null＝這次沒聽到 */
    static void sendBlis(int[] l, int[] r) {
        if (l == null && r == null) return;
        LaneEngine.obd("{\"blis\":{" + (l == null ? "" : "\"l\":" + CanBroadcast.bits(l, 23, 3)) + (l != null && r != null ? "," : "") + (r == null ? "" : "\"r\":" + CanBroadcast.bits(r, 23, 3)) + "}}");
    }

    private int bcmFails;
    private final FordModules modules = new FordModules(this::cmd, l -> { });
    private void readBcm() throws IOException, org.json.JSONException {
        boolean got = false;
        try {
            if (modules.open("726", "72E", "4028")) {
                FordModules.Reply r = modules.read("4028", "72E");
                if (r.hex != null && r.u8() <= 100) { data.put("soc", r.u8()); got = true; }
            }
        } finally { modules.close(); }   // 一定換回引擎電腦，不然後面全部讀不到
        if (modules.fakeSwitch && modules.style < 0) { saveModules(appCtx, addr, false); bcmFails = 3; return; }
        bcmFails = got ? 0 : bcmFails + 1;
        if (bcmFails >= 3) data.put("soc", JSONObject.NULL);   // 送 null：畫面退回手機電量，不留舊數字
    }

    // 送一個讀取指令並解碼存進 data
    private boolean read(String c) throws IOException, org.json.JSONException {
        String r = cmd(c, 1500);
        String pre = c.startsWith("01") ? "41" + c.substring(2) : "62" + c.substring(2);
        String h = payload(r, pre);
        if (h == null || h.length() < 2) return false;
        switch (c) {
            case "010C": data.put("rpm", (b(h, 0) * 256 + b(h, 1)) / 4); break;
            case "010B": data.put("map", b(h, 0)); break;
            case "0133": data.put("baro", b(h, 0)); break;
            case "0105": data.put("coolant", b(h, 0) - 40); break;
            case "010F": data.put("iat", b(h, 0) - 40); break;
            case "0146": data.put("ambient", b(h, 0) - 40); break;
            case "012F": data.put("fuel", Math.round(b(h, 0) * 100 / 255f)); break;
            case "0111": data.put("throttle", Math.round(b(h, 0) * 100 / 255f)); break;
            case "0104": data.put("load", Math.round(b(h, 0) * 100 / 255f)); break;
            case "0142": data.put("volt", Math.round((b(h, 0) * 256 + b(h, 1)) / 10f) / 100.0); break;
            case "015E": data.put("fuelRate", Math.round((b(h, 0) * 256 + b(h, 1)) / 2f) / 10.0); break;
            case "221E12": data.put("gear", gear(b(h, 0))); break;
            case "0134": data.put("lambda", Math.round((b(h, 0) * 256 + b(h, 1)) * 2000.0 / 65536) / 1000.0); break; // 寬頻含氧：λ（×14.7＝空燃比）
            case "010D": data.put("speed", b(h, 0)); break;
            case "221E1C": data.put("trans", Math.round((b(h, 0) * 256 + b(h, 1)) / 1.6f) / 10.0); break;
            case "22DD01": data.put("odo", ((long) b(h, 0) << 16) | (b(h, 1) << 8) | b(h, 2)); break;
            case "22054B": data.put("oilLife", b(h, 0)); break;
            default: break;
        }
        return true;
    }

    // 福特檔位碼（實車對照）：0x46=P、0x3C=R、0x32=N、1～10＝D 檔的第幾檔
    private static String gear(int v) {
        if (v == 0x46) return "P";
        if (v == 0x3C) return "R";
        if (v == 0x32) return "N";
        if (v >= 1 && v <= 10) return "D" + v;
        return "?" + Integer.toHexString(v);
    }

    private void status(String s) {
        try { JSONObject o = new JSONObject(); o.put("status", s); LaneEngine.obd(o.toString()); } catch (Exception ignored) { }
    }

    @SuppressLint("MissingPermission")
    private void connect() throws IOException {
        BluetoothAdapter ad = BluetoothAdapter.getDefaultAdapter();
        if (ad == null || !ad.isEnabled()) throw new IOException("藍牙沒開");
        BluetoothDevice dev = ad.getRemoteDevice(addr);
        IOException last = null;
        for (int i = 0; i < 2 && !stopped; i++) {
            try {
                sock = i == 0 ? dev.createInsecureRfcommSocketToServiceRecord(SPP) : dev.createRfcommSocketToServiceRecord(SPP);
                sock.connect();
                in = sock.getInputStream(); os = sock.getOutputStream();
                SystemClock.sleep(300);
                return;
            } catch (IOException e) { last = e; try { sock.close(); } catch (IOException ignored) { } SystemClock.sleep(500); }
        }
        throw last != null ? last : new IOException("已停止");
    }

    private boolean init() throws IOException {
        cmd("ATZ", 4000); SystemClock.sleep(1500);
        for (String c : new String[]{ "ATE0", "ATL0", "ATS0", "ATH0", "ATAT1", "ATSP6" }) cmd(c, 1500);
        // 福特：標準資料和福特專屬資料都直接問引擎電腦（7E0），不用切換標頭
        cmd("ATSH7E0", 1500);
        if (payload(cmd("0100", 6000), "4100") != null) return true;
        // 讀不到：關閉通訊協定、暖開機再試一次（救回卡住的 CAN）
        cmd("ATPC", 1500); cmd("ATWS", 3000); SystemClock.sleep(1000);
        for (String c : new String[]{ "ATE0", "ATL0", "ATS0", "ATH0", "ATAT1", "ATSP6", "ATSH7E0" }) cmd(c, 1500);
        return payload(cmd("0100", 6000), "4100") != null;
    }

    private void close() { try { if (sock != null) sock.close(); } catch (IOException ignored) { } sock = null; }

    private String cmd(String c, long timeoutMs) throws IOException {
        if (in == null) throw new IOException("沒有連線");
        while (in.available() > 0) in.read();
        SystemClock.sleep(c.startsWith("AT") ? 10 : 60);   // 向車子要資料之間留空檔；AT 是接收器自己的設定，不用等
        os.write((c + "\r").getBytes()); os.flush();
        StringBuilder sb = new StringBuilder();
        long end = SystemClock.elapsedRealtime() + timeoutMs;
        while (SystemClock.elapsedRealtime() < end && !stopped) {
            if (in.available() > 0) { int x = in.read(); if (x == '>') break; sb.append((char) x); }
            else SystemClock.sleep(3);
        }
        return sb.toString();
    }

    private static String payload(String r, String prefix) {
        if (r == null) return null;
        for (String line : r.split("[\\r\\n]+")) {
            String l = line.replace(" ", "").trim().toUpperCase(Locale.US);
            int i = l.indexOf(prefix);
            if (i >= 0 && l.matches("[0-9A-F:]+")) return l.substring(i + prefix.length());
        }
        return null;
    }
    private static int b(String h, int i) { return Integer.parseInt(h.substring(i * 2, i * 2 + 2), 16); }
}
