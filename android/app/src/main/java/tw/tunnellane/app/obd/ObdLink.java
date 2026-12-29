package tw.tunnellane.app.obd;

import android.content.Context;
import android.os.SystemClock;
import android.util.Log;

import org.json.JSONObject;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.Locale;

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
    private static final String PREF = "obd";
    private static ObdLink cur;

    public static void saveAddress(Context c, String addr) { if (!ObdPort.USB.equals(addr)) c.getApplicationContext().getSharedPreferences(PREF, Context.MODE_PRIVATE).edit().putString("addr", addr).apply(); }
    public static String address(Context c) { return c.getApplicationContext().getSharedPreferences(PREF, Context.MODE_PRIVATE).getString("addr", null); }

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
        if (a == null && !ObdPort.usbReady(appCtx)) return;   // 還沒在手機設定選過接收器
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
    private volatile ObdPort port;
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
                diag("OBD 開始讀取（只問引擎）");
                fails = 0;
                poll();
            } catch (Exception e) {
                if (stopped) break;
                Log.w(TAG, "OBD 中斷：" + e.getMessage());
                status("error:" + e.getMessage());
                diag("OBD 中斷：" + e.getMessage());
            } finally { close(); }
            fails++;
            SystemClock.sleep(fails < 3 ? 2000 : fails < 20 ? 4000 : 15000);   // 拔掉重插：很快就重試
        }
    }

    private static volatile String gearNow = "";
    private static volatile long gearAt = -100_000;
    /** 現在是不是 R 檔（接著 OBD、而且 3 秒內讀到過才算） */
    public static boolean inReverse() { return "R".equals(gearNow) && SystemClock.elapsedRealtime() - gearAt < 3000; }

    private final String[] slow = { "0105", "220415", "012F", "0142", "0146", "221E1C", "220415", "0133", "0134", "010F", "0111", "220415", "015E", "0104" };   // 機油壓力變化快：一輪讀 3 次

    private void poll() throws IOException, org.json.JSONException {
        int i = 0;
        long lastVerySlow = 0, lastBcm = SystemClock.elapsedRealtime() - 50_000;
        int bad = 0;
        modules = new FordModules(this::cmd, l -> { });       // 可能換了接收器：切換方式重新找
        bcmFails = appCtx.getSharedPreferences(PREF, Context.MODE_PRIVATE).getBoolean("modules:" + port.id, false) ? 0 : 3;   // 預設不問：背景只問引擎電腦；手動測試確認這顆接收器真的能切換，才問車身電腦
        long badAt = 0;
        boolean first = true;
        while (!stopped) {
            // 轉速連續讀不到（接收器拔掉、CAN 卡住）→ 這輪其他的不用問，5 次就重新連線、重置
            if (!read("010C")) {
                long t = SystemClock.elapsedRealtime();
                if (bad++ == 0) badAt = t;
                if (bad >= 5 && t - badAt > 4000) throw new IOException("車子沒有回應（接收器可能卡住）");
                SystemClock.sleep(200);
                continue;
            }
            bad = 0;
            read("221E12"); read("010B");
            if (first) {
                // 剛接上：所有數值先連續讀一遍，讀到一個就顯示一個（約 3 秒全部出來），之後才開始加讀車速
                first = false;
                push();
                java.util.Set<String> done = new java.util.HashSet<>();
                for (String c : slow) if (!stopped && done.add(c)) { read(c); push(); }
            } else {
                readSpeed();
                read(slow[i++ % slow.length]);
            }
            long now = SystemClock.elapsedRealtime();
            if (now - lastVerySlow > 30_000) { read("22DD01"); read("22054B"); lastVerySlow = now; }
            // 電瓶電量在車身電腦：每 60 秒過去問一次（約 2 秒），連續 3 次連不到就不再試，免得白白打斷轉速、檔位
            if (bcmFails < 3 && now - lastBcm > 60_000) { readBcm(); lastBcm = SystemClock.elapsedRealtime(); }
            push();
        }
    }

    private int speedNo;
    /** 車速單獨送一次給時速錶（只用接收器一直都正常的單項指令，不合併） */
    private void readSpeed() throws IOException, org.json.JSONException {
        if (!read("010D")) return;
        JSONObject o = new JSONObject();
        o.put("speed", data.get("speed")); o.put("sn", ++speedNo);
        LaneEngine.obd(o.toString());
    }
    private void push() throws org.json.JSONException { data.put("t", System.currentTimeMillis()); LaneEngine.obd(data.toString()); }

    private int bcmFails;
    private FordModules modules = new FordModules(this::cmd, l -> { });
    private void readBcm() throws IOException, org.json.JSONException {
        boolean got = false;
        try {
            if (modules.open("726", "72E", "4028")) {
                FordModules.Reply r = modules.read("4028", "72E");
                if (r.hex != null && r.u8() <= 100) { data.put("soc", r.u8()); got = true; }
            }
        } finally { modules.close(); }   // 一定換回引擎電腦，不然後面全部讀不到
        if (modules.fakeSwitch && modules.style < 0) { saveModules(appCtx, port.id, false); bcmFails = 3; return; }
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
            case "221E12": { String g = gear(b(h, 0)); data.put("gear", g); gearNow = g; gearAt = SystemClock.elapsedRealtime(); break; }
            case "0134": data.put("lambda", Math.round((b(h, 0) * 256 + b(h, 1)) * 2000.0 / 65536) / 1000.0); break; // 寬頻含氧：λ（×14.7＝空燃比）
            case "010D": data.put("speed", b(h, 0)); break;
            case "221E1C": data.put("trans", Math.round((b(h, 0) * 256 + b(h, 1)) / 1.6f) / 10.0); break;
            case "22DD01": data.put("odo", ((long) b(h, 0) << 16) | (b(h, 1) << 8) | b(h, 2)); break;
            case "220415": data.put("oilP", b(h, 0) * 256 + b(h, 1)); break;   // 機油壓力 kPa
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

    // 寫進「車機畫面紀錄」（同一句不重複寫）：車子跳警告時可以對照時間
    private String lastDiag;
    private void diag(String m) { if (!m.equals(lastDiag)) { lastDiag = m; tw.tunnellane.app.car.CarDiag.log(appCtx, m); } }

    private void status(String s) {
        try { JSONObject o = new JSONObject(); o.put("status", s); LaneEngine.obd(o.toString()); } catch (Exception ignored) { }
    }

    /** USB 線接著（而且允許過）就優先用，不然用選過的藍牙接收器 */
    private void connect() throws IOException {
        boolean usb = ObdPort.usbReady(appCtx);
        if (!usb && addr == null) throw new IOException("沒有接收器");
        ObdPort p = ObdPort.open(appCtx, usb ? ObdPort.USB : addr, false);
        if (stopped) { p.close(); throw new IOException("已停止"); }
        port = p; in = p.in; os = p.out;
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

    private void close() { ObdPort p = port; if (p != null) p.close(); }

    private String cmd(String c, long timeoutMs) throws IOException {
        if (in == null) throw new IOException("沒有連線");
        while (in.available() > 0) in.read();
        SystemClock.sleep(60);   // 指令間留空檔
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
