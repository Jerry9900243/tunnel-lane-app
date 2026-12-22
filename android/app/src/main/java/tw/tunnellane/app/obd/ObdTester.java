package tw.tunnellane.app.obd;

import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothSocket;
import android.os.SystemClock;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import java.util.function.Consumer;

/**
 * OBD 測試（ELM327 藍牙接收器）：連線 → 初始化 → 列出車子支援的標準資料（PID）並各讀一次 →
 * 試讀福特專屬資料（模式 22：檔位、變速箱油溫、機油溫、里程、胎壓、電瓶電量…）→ 量讀取速度。
 * 只送「讀取」指令，不會寫入或清除任何東西。每一行結果都即時回報給畫面。
 */
public final class ObdTester {
    private static final UUID SPP = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB");
    private final Consumer<String> out;
    private BluetoothSocket sock;
    private InputStream in;
    private OutputStream os;

    public ObdTester(Consumer<String> out) { this.out = out; }

    @SuppressLint("MissingPermission")
    public static List<String[]> paired() {
        List<String[]> list = new ArrayList<>();
        BluetoothAdapter ad = BluetoothAdapter.getDefaultAdapter();
        if (ad == null) return list;
        for (BluetoothDevice d : ad.getBondedDevices()) list.add(new String[]{ d.getName() == null ? "(沒有名稱)" : d.getName(), d.getAddress() });
        return list;
    }

    @SuppressLint("MissingPermission")
    public void run(String address) {
        long t0 = SystemClock.elapsedRealtime();
        try {
            BluetoothAdapter ad = BluetoothAdapter.getDefaultAdapter();
            if (ad == null || !ad.isEnabled()) { out.accept("❌ 手機藍牙沒開"); return; }
            dev = ad.getRemoteDevice(address);
            out.accept("連線到 " + dev.getName() + "（" + address + "）…");
            try { ad.cancelDiscovery(); } catch (SecurityException ignored) { /* 沒有掃描權限就略過（只是加速連線用） */ }
            connect();
            out.accept("✅ 藍牙已連線");

            // ── 初始化：跟 Torque 一樣先 ATZ 完整重置（仿製晶片沒重置時 CAN 常常起不來）──
            String z = cmd("ATZ", 4000); SystemClock.sleep(1500);
            out.accept("重置：" + clean(z));
            out.accept("接收器：" + clean(cmd("ATI", 2000)));
            init();
            out.accept("電瓶電壓（接收器量）：" + clean(cmd("ATRV", 2000)));
            // 2008 年後的車幾乎都是 CAN（11 位元 500k＝代號 6）：直接指定，不讓接收器自己試（便宜晶片自動搜尋時容易當掉斷線）
            // 先直接用 CAN 11 位元 500k（福特都是這個；這顆接收器自動搜尋會失敗），不行再自動搜尋、再逐一試
            cmd("ATSP6", 1500);
            String first = cmd("0100", 6000);
            out.accept("第一次讀車子（CAN 11位元 500k）：" + clean(first));
            if (!ok(first, "4100")) { cmd("ATSP0", 1500); first = cmd("0100", 15000); out.accept("自動搜尋：" + clean(first)); }
            String[][] protos = { { "6", "CAN 11位元 500k" }, { "8", "CAN 11位元 250k" }, { "7", "CAN 29位元 500k" }, { "9", "CAN 29位元 250k" } };
            for (String[] pr : protos) {
                if (ok(first, "4100")) break;
                cmd("ATSP" + pr[0], 1500);
                first = cmd("0100", 6000);
                out.accept("試 " + pr[1] + "：" + clean(first));
            }
            if (!ok(first, "4100")) {
                out.accept("試著救回接收器（關閉通訊協定＋暖開機）…");
                cmd("ATPC", 1500); cmd("ATWS", 3000); SystemClock.sleep(1000);
                cmd("ATE0", 1500); cmd("ATL0", 1500); cmd("ATS0", 1500); cmd("ATH0", 1500); cmd("ATSP6", 1500);
                first = cmd("0100", 6000);
                out.accept("暖開機後：" + clean(first));
            }
            if (!ok(first, "4100")) {
                // ── 診斷：Torque 讀得到、我們讀不到 → 逐一試常見差異 ──
                out.accept("── 診斷 ──");
                out.accept("CAN 狀態：" + clean(cmd("ATCS", 2000)));
                cmd("ATSP6", 1500);
                for (int i = 1; i <= 3; i++) { String r = cmd("0100", 5000); out.accept("CAN 500k 再試第 " + i + " 次：" + clean(r)); if (ok(r, "4100")) { first = r; break; } SystemClock.sleep(400); }
                if (!ok(first, "4100")) { cmd("ATH1", 1500); String r = cmd("0100", 5000); out.accept("開啟標頭（ATH1）：" + clean(r)); if (ok(r, "4100")) first = r; }
                if (!ok(first, "4100")) { cmd("ATSTFF", 1500); String r = cmd("0100", 8000); out.accept("等待時間拉到最長（ATSTFF）：" + clean(r)); if (ok(r, "4100")) first = r; }
                if (!ok(first, "4100")) { cmd("ATSH7E0", 1500); String r = cmd("0100", 5000); out.accept("直接問引擎電腦（7E0）：" + clean(r)); if (ok(r, "4100")) first = r; cmd("ATSH7DF", 1500); }
                if (!ok(first, "4100")) { cmd("ATCAF0", 1500); String r = cmd("020100", 5000); out.accept("手動格式（ATCAF0）：" + clean(r)); cmd("ATCAF1", 1500); }
                if (!ok(first, "4100")) { cmd("ATH1", 1500); String r = monitor(2500); cmd("ATH0", 1500); out.accept("監聽匯流排 2.5 秒：" + (r.isEmpty() ? "（完全沒有訊號）" : r.substring(0, Math.min(400, r.length())))); }
                out.accept("CAN 狀態：" + clean(cmd("ATCS", 2000)));
                cmd("ATH0", 1500);
                if (ok(first, "4100")) out.accept("✅ 診斷中找到可用方式，繼續");
            }
            out.accept("通訊協定：" + clean(cmd("ATDPN", 2000)) + "／" + clean(cmd("ATDP", 2000)));
            if (!ok(first, "4100")) { out.accept("❌ 讀不到車子（請確認車子已發動或電門在 ON）：" + clean(first)); return; }

            // ── 標準資料：先問車子支援哪些 ──
            List<Integer> sup = new ArrayList<>();
            for (int base = 0x00; base <= 0xC0; base += 0x20) {
                String r = base == 0 ? first : cmd(String.format(Locale.US, "01%02X", base), 4000);
                String hex = payload(r, String.format(Locale.US, "41%02X", base));
                if (hex == null || hex.length() < 8) break;
                long bits = Long.parseLong(hex.substring(0, 8), 16);
                for (int i = 0; i < 32; i++) if ((bits & (1L << (31 - i))) != 0) sup.add(base + i + 1);
                if ((bits & 1) == 0) break;
            }
            StringBuilder sb = new StringBuilder();
            for (int p : sup) sb.append(String.format(Locale.US, "%02X ", p));
            out.accept("支援的標準資料（" + sup.size() + " 項）：" + sb.toString().trim());

            out.accept("── 標準資料讀值 ──");
            int[] want = { 0x04, 0x05, 0x0B, 0x0C, 0x0D, 0x0F, 0x10, 0x11, 0x1F, 0x21, 0x2F, 0x31, 0x33, 0x42, 0x46, 0x5C, 0x5E, 0x62, 0x70, 0x84, 0xA4, 0xA6 };
            for (int p : want) {
                if (!sup.contains(p)) { out.accept(name(p) + "：車子不支援"); continue; }
                String pid = String.format(Locale.US, "01%02X", p);
                String r = cmd(pid, 3000);
                String hex = payload(r, String.format(Locale.US, "41%02X", p));
                out.accept(name(p) + "：" + (hex == null ? "讀不到（" + clean(r) + "）" : decode(p, hex) + "　[" + hex + "]"));
            }

            // ── 福特專屬資料（模式 22）：試讀各模組，回應什麼就記什麼 ──
            out.accept("── 福特專屬資料（試讀）──");
            String[][] ford = {
                { "7E0", "1E12", "PCM 目前檔位" },
                { "7E0", "1E1C", "PCM 變速箱油溫" },
                { "7E0", "1310", "PCM 機油溫度" },
                { "7E0", "DD01", "PCM 總里程" },
                { "7E0", "F40C", "PCM 轉速（對照）" },
                { "7E0", "0461", "PCM 增壓（候選1）" },
                { "7E0", "0462", "PCM 增壓（候選2）" },
                { "7E0", "054B", "PCM 機油壽命（候選）" },
            };
            String hdr = "";
            for (String[] f : ford) {
                if (!f[0].equals(hdr)) { cmd("ATSH" + f[0], 1500); hdr = f[0]; }
                String r = cmd("22" + f[1], 3000);
                String hex = payload(r, "62" + f[1]);
                String txt;
                if (hex != null) txt = "✅ " + hex;
                else if (clean(r).contains("7F22")) txt = "模組回絕（" + nrc(clean(r)) + "）";
                else txt = "沒有回應（" + clean(r) + "）";
                out.accept(f[2] + "（" + f[0] + " 22" + f[1] + "）：" + txt);
            }
            // ── 讀取速度：連續讀轉速 20 次 ──
            long s = SystemClock.elapsedRealtime();
            int n = 0;
            for (int i = 0; i < 20; i++) if (ok(cmd("010C", 2000), "410C")) n++;
            long ms = SystemClock.elapsedRealtime() - s;
            out.accept(String.format(Locale.US, "讀取速度：20 次成功 %d 次，平均每次 %d 毫秒（每秒約 %.1f 筆）", n, ms / 20, 20000f / Math.max(1, ms)));
            out.accept(String.format(Locale.US, "✅ 測試完成（共 %d 秒）", (SystemClock.elapsedRealtime() - t0) / 1000));
        } catch (Exception e) {
            out.accept("❌ 錯誤：" + e.getMessage());
        } finally {
            try { if (sock != null) sock.close(); } catch (IOException ignored) { }
        }
    }

    private BluetoothDevice dev;
    private int reconnects;

    @SuppressLint("MissingPermission")
    private void connect() throws IOException {
        try { if (sock != null) sock.close(); } catch (IOException ignored) { }
        IOException last = null;
        // 便宜接收器：有的只接受「不安全」連線，有的相反；兩種都試
        for (int i = 0; i < 2; i++) {
            try {
                sock = i == 0 ? dev.createInsecureRfcommSocketToServiceRecord(SPP) : dev.createRfcommSocketToServiceRecord(SPP);
                sock.connect();
                in = sock.getInputStream(); os = sock.getOutputStream();
                SystemClock.sleep(300);
                return;
            } catch (IOException e) { last = e; try { sock.close(); } catch (IOException ignored) { } SystemClock.sleep(500); }
        }
        throw last;
    }

    /** 檔位對照測試：每 0.4 秒讀一次福特檔位、車速、轉速，數值有變就記一行（約 45 秒，期間請依序換 P→R→N→D） */
    @SuppressLint("MissingPermission")
    public void runGear(String address) {
        try {
            BluetoothAdapter ad = BluetoothAdapter.getDefaultAdapter();
            dev = ad.getRemoteDevice(address);
            out.accept("連線中…");
            connect();
            cmd("ATZ", 4000); SystemClock.sleep(1500);
            cmd("ATE0", 1500); cmd("ATL0", 1500); cmd("ATS0", 1500); cmd("ATH0", 1500); cmd("ATSP6", 1500);
            if (!ok(cmd("0100", 6000), "4100")) { out.accept("❌ 讀不到車子"); return; }
            out.accept("✅ 開始記錄（45 秒）：踩住煞車，每一檔停 3 秒：P → R → N → D → N → P");
            String last = "";
            long end = SystemClock.elapsedRealtime() + 45_000, t0 = SystemClock.elapsedRealtime();
            while (SystemClock.elapsedRealtime() < end) {
                cmd("ATSH7E0", 1500);
                String g = payload(cmd("221E12", 2000), "621E12");
                String g2 = payload(cmd("221E1F", 2000), "621E1F");
                cmd("ATSH7DF", 1500);
                String v = payload(cmd("010D", 2000), "410D"), r = payload(cmd("010C", 2000), "410C");
                String now = "檔位=" + g + " 候選=" + g2;
                if (!now.equals(last)) {
                    out.accept(String.format(Locale.US, "%4.1f 秒｜%s｜車速 %s｜轉速 %s", (SystemClock.elapsedRealtime() - t0) / 1000f, now,
                        v == null ? "?" : String.valueOf(b(v, 0)), r == null ? "?" : String.valueOf((b(r, 0) * 256 + b(r, 1)) / 4)));
                    last = now;
                }
                SystemClock.sleep(250);
            }
            out.accept("✅ 記錄完成");
        } catch (Exception e) {
            out.accept("❌ 錯誤：" + e.getMessage());
        } finally {
            try { if (sock != null) sock.close(); } catch (IOException ignored) { }
        }
    }

    /**
     * 胎壓・電瓶・煞車測試：直接讀公開資料庫（OBDb）裡福特同平台車款實測過的代碼，不盲掃。
     * 每一筆都核對是哪台電腦回的（見 FordModules）。只送讀取指令。
     */
    @SuppressLint("MissingPermission")
    public void runModules(String address) {
        FordModules m = null;
        try {
            BluetoothAdapter ad = BluetoothAdapter.getDefaultAdapter();
            dev = ad.getRemoteDevice(address);
            out.accept("連線中…");
            connect();
            cmd("ATZ", 4000); SystemClock.sleep(1500);
            cmd("ATE0", 1500); cmd("ATL0", 1500); cmd("ATS0", 1500); cmd("ATH0", 1500); cmd("ATSP6", 1500);
            if (!ok(cmd("0100", 6000), "4100")) { out.accept("❌ 讀不到車子（引擎要發動；拔插接收器再試）"); return; }
            cmd("ATSTFF", 1500);

            // 先確認舊做法到底是誰在回答（驗證「切換沒生效」的推測）
            out.accept("── 舊做法是誰回的（7E8＝引擎、72E＝車身）──");
            String sh = cmd("ATSH726", 1500); cmd("ATH1", 1500);
            out.accept("　ATSH726＝" + FordModules.one(sh) + "，22DD01 → " + FordModules.one(cmd("22DD01", 2500)));
            cmd("ATH0", 1500);

            m = new FordModules(this::cmd, out);
            out.accept("── 車身電腦（BCM）──");
            boolean bcm = m.open("726", "72E", "4028", "2813", "F188");
            if (!bcm) out.accept(m.fakeSwitch ? "❌ 這顆接收器不會切換到別台電腦（回 OK 但永遠是引擎電腦在回答），讀不到胎壓、電瓶電量、煞車" : "❌ 四種寫法都連不到車身電腦");
            modulesOk = bcm ? Boolean.TRUE : m.fakeSwitch ? Boolean.FALSE : null;
            else {
                show(m, "72E", "4028", "電瓶電量", r -> r.u8() + "%");
                show(m, "72E", "402A", "電瓶電壓（電瓶感測器）", r -> String.format(Locale.US, "%.2f V", r.u8() / 20f + 6));
                show(m, "72E", "402B", "電瓶電流", r -> (r.u8() - 127) + " A");
                show(m, "72E", "4029", "電瓶溫度", r -> (r.u8() - 40) + "°C");
                String[][] t = { { "2813", "左前" }, { "2814", "右前" }, { "2816", "左後" }, { "2815", "右後" } };
                for (String[] x : t) show(m, "72E", x[0], "胎壓 " + x[1], r -> String.format(Locale.US, "%.1f psi", r.u16() / 20f));
                show(m, "72E", "280B", "胎溫", r -> r.hex.length() >= 14 ? (Integer.parseInt(r.hex.substring(12, 14), 16) - 40) + "°C" : "?");
            }
            out.accept("── 引擎電腦：機油 ──");
            m.close();
            for (String[] x : new String[][]{ { "0415", "機油壓力" }, { "F45C", "機油溫度" }, { "03F3", "機油溫度（油底殼）" } }) {
                String h = payload(cmd("22" + x[0], 2500), "62" + x[0]);
                out.accept(x[1] + "（22" + x[0] + "）：" + (h == null ? "沒有" : "✅ " + h + (x[0].equals("0415") ? "（" + (short) Integer.parseInt(h.substring(0, 4), 16) + " kPa）" : "（" + (b(h, 0) - 40) + "°C）")));
            }

            out.accept("── ABS 電腦：煞車 ──");
            if (m.open("760", "768", "2B0D", "F188", "DD01")) {
                List<String> live = new ArrayList<>();
                for (String[] x : new String[][]{ { "2B0D", "煞車油壓" }, { "2034", "煞車管路油壓" }, { "2823", "煞車踏板位置" } })
                    if (show(m, "768", x[0], x[1], r -> "原始值")) live.add(x[0]);
                if (live.isEmpty()) out.accept("ABS 沒有提供煞車資料");
                else {
                    out.accept("🦶 接下來 25 秒：慢慢「踩到底 → 放開」重複幾次（P 檔、停好）");
                    String last = "";
                    long end = SystemClock.elapsedRealtime() + 25_000, t0 = SystemClock.elapsedRealtime();
                    while (SystemClock.elapsedRealtime() < end) {
                        StringBuilder now = new StringBuilder();
                        for (String d : live) { FordModules.Reply r = m.read(d, "768"); now.append(d).append('=').append(r.hex == null ? "–" : r.hex).append("　"); }
                        if (!now.toString().equals(last)) { last = now.toString(); out.accept(String.format(Locale.US, "　%4.1f 秒｜%s", (SystemClock.elapsedRealtime() - t0) / 1000f, last)); }
                    }
                }
            } else out.accept("❌ 連不到 ABS 電腦");
            out.accept("✅ 測試完成");
        } catch (Exception e) {
            out.accept("❌ 錯誤：" + e.getMessage());
        } finally {
            try { if (m != null) m.close(); } catch (Exception ignored) { }
            try { if (sock != null) sock.close(); } catch (IOException ignored) { }
        }
    }

    /** 盲點・廣播訊號測試：先看哪些廣播收得到，收得到盲點就連續記錄 5 分鐘的變化（開車前按下、停好車再看結果） */
    /** 接收器能不能切換到車身電腦：true／false；null＝沒測出來 */
    public Boolean modulesOk;
    /** 測試結果：true＝收得到盲點、false＝車子有回應但收不到、null＝沒測成 */
    public Boolean blisFound;
    @SuppressLint("MissingPermission")
    public void runBroadcast(String address) {
        CanBroadcast cb = null;
        try {
            BluetoothAdapter ad = BluetoothAdapter.getDefaultAdapter();
            dev = ad.getRemoteDevice(address);
            out.accept("連線中…");
            connect();
            cmd("ATZ", 4000); SystemClock.sleep(1500);
            cmd("ATE0", 1500); cmd("ATL0", 1500); cmd("ATS0", 1500); cmd("ATH0", 1500); cmd("ATSP6", 1500);
            if (!ok(cmd("0100", 6000), "4100")) { out.accept("❌ 讀不到車子（引擎要發動；拔插接收器再試）"); return; }
            // 先確認接收器真的會「只聽指定編號」：設成只聽 3A6 後，引擎電腦（7E8）的回應應該要被擋掉
            cmd("ATCRA3A6", 1500);
            boolean fake = ok(cmd("0100", 3000), "4100");
            cmd("ATCRA7E8", 1500);
            if (fake) { out.accept("❌ 這顆接收器不會過濾訊息（回 OK 但沒作用），無法用它判斷車子有沒有送盲點訊號"); return; }
            cb = new CanBroadcast(this::cmd);
            cb.begin();
            out.accept("── OBD 孔收得到哪些廣播 ──");
            List<String> live = new ArrayList<>();
            for (String[] m : CanBroadcast.MSGS) {
                int[] d = cb.read(m[0]);
                if (d == null) d = cb.read(m[0]);           // 有的一秒才送一次，再聽一次
                if (d != null) live.add(m[0]);
                out.accept(m[1] + "（" + m[0] + "）：" + (d == null ? "收不到（" + cb.lastRaw + "）" : "✅ " + CanBroadcast.describe(m[0], d) + "　[" + cb.lastRaw + "]"));
            }
            blisFound = live.contains("3A6") || live.contains("3A7");
            if (live.isEmpty()) { out.accept("❌ 都收不到：車上的閘道沒有把廣播送到 OBD 孔（或接收器不支援這種收法）"); return; }
            if (!live.contains("3A6") && !live.contains("3A7")) { out.accept("❌ 有收到其他廣播，但沒有盲點的"); return; }
            out.accept("✅ 收得到盲點！車機畫面兩側的紅光已啟用，之後自動顯示");
            out.accept("🚗 開始記錄盲點 5 分鐘，只記有變化的。可以上路了，開車時不要看手機，停好車再複製結果");
            live.retainAll(java.util.Arrays.asList("3A6", "3A7", "083"));
            java.util.Map<String, String> last = new java.util.HashMap<>();
            long t0 = SystemClock.elapsedRealtime();
            int n = 0;
            while (SystemClock.elapsedRealtime() - t0 < 300_000) for (String id : live) {
                int[] d = cb.read(id); n++;
                if (d == null) continue;
                if (id.equals("3A6")) ObdLink.sendBlis(d, null); else if (id.equals("3A7")) ObdLink.sendBlis(null, d);   // 車機畫面同步亮
                String v = CanBroadcast.describe(id, d);
                if (v.equals(last.put(id, v))) continue;
                out.accept(String.format(Locale.US, "　%5.1f 秒｜%s：%s", (SystemClock.elapsedRealtime() - t0) / 1000f, id.equals("3A6") ? "左盲點" : id.equals("3A7") ? "右盲點" : "方向燈", v));
            }
            out.accept(String.format(Locale.US, "✅ 記錄完成（每秒聽 %.1f 次）", n / 300f));
        } catch (Exception e) {
            out.accept("❌ 錯誤：" + e.getMessage());
        } finally {
            try { if (cb != null) cb.end(); } catch (Exception ignored) { }
            try { if (sock != null) sock.close(); } catch (IOException ignored) { }
        }
    }

    private interface Fmt { String of(FordModules.Reply r); }
    private boolean show(FordModules m, String rax, String did, String name, Fmt f) throws IOException {
        FordModules.Reply r = m.read(did, rax);
        String txt;
        if (r.hex != null) { try { txt = "✅ " + f.of(r) + "　[" + r.hex + "]"; } catch (Exception e) { txt = "✅ [" + r.hex + "]"; } }
        else if (r.nrc != null) txt = "車子明確拒絕（代碼 " + r.nrc + (r.nrc.equals("31") ? "＝這台車沒有這項" : "") + "）";
        else txt = "沒有回應（" + r.raw + "）";
        out.accept(name + "（22" + did + "）：" + txt);
        return r.hex != null;
    }

    // 監聽 CAN 匯流排上的所有訊號一段時間（看接收器到底有沒有接到車上的匯流排）
    private String monitor(long ms) throws IOException {
        while (in.available() > 0) in.read();
        os.write("ATMA\r".getBytes()); os.flush();
        StringBuilder sb = new StringBuilder();
        long end = SystemClock.elapsedRealtime() + ms;
        while (SystemClock.elapsedRealtime() < end) { if (in.available() > 0) sb.append((char) in.read()); else SystemClock.sleep(5); }
        os.write("\r".getBytes()); os.flush();              // 任意字元停止監聽
        long e2 = SystemClock.elapsedRealtime() + 1500;
        while (SystemClock.elapsedRealtime() < e2) { if (in.available() > 0) { int b = in.read(); if (b == '>') break; sb.append((char) b); } else SystemClock.sleep(5); }
        return clean(sb.toString());
    }

    private void init() throws IOException {
        cmd("ATE0", 1500); cmd("ATL0", 1500); cmd("ATS0", 1500); cmd("ATH0", 1500); cmd("ATAT1", 1500);
        cmd("ATSP0", 1500);
    }

    // 送一個指令；連線斷掉就自動重連（最多 3 次）再送一次
    private String cmd(String c, long timeoutMs) throws IOException {
        try { return cmd0(c, timeoutMs); }
        catch (IOException e) {
            if (reconnects >= 3) throw new IOException(e.getMessage() + "（送 " + c + " 時）");
            reconnects++;
            out.accept("⚠️ 連線中斷（送 " + c + " 時：" + e.getMessage() + "），重新連線第 " + reconnects + " 次…");
            SystemClock.sleep(3000); // 接收器斷線多半是晶片重開，等它開好
            connect();
            init0();
            return cmd0(c, timeoutMs);
        }
    }
    private void init0() throws IOException {
        for (String c : new String[]{ "ATE0", "ATL0", "ATS0", "ATH0", "ATAT1", "ATSP0" }) cmd0(c, 1500);
    }

    // 送一個指令，讀到提示字元 '>' 為止（指令之間留一點空檔，便宜接收器送太快會斷線）
    private String cmd0(String c, long timeoutMs) throws IOException {
        SystemClock.sleep(60);
        while (in.available() > 0) in.read();
        os.write((c + "\r").getBytes());
        os.flush();
        StringBuilder sb = new StringBuilder();
        long end = SystemClock.elapsedRealtime() + timeoutMs;
        while (SystemClock.elapsedRealtime() < end) {
            if (in.available() > 0) {
                int b = in.read();
                if (b == '>') break;
                sb.append((char) b);
            } else SystemClock.sleep(5);
        }
        return sb.toString();
    }

    private static String clean(String r) { return r == null ? "" : r.replace("\r", " ").replace("\n", " ").replace("SEARCHING...", "").trim().replaceAll("\\s+", " "); }
    private static boolean ok(String r, String prefix) { return payload(r, prefix) != null; }
    // 找出回應裡 prefix 後面的資料（十六進位，去空白）
    private static String payload(String r, String prefix) {
        if (r == null) return null;
        for (String line : r.split("[\\r\\n]+")) {
            String l = line.replace(" ", "").trim().toUpperCase(Locale.US);
            int i = l.indexOf(prefix);
            if (i >= 0 && l.matches("[0-9A-F:]+")) return l.substring(i + prefix.length());
        }
        return null;
    }
    private static String nrc(String r) {
        if (r.contains("7F2231")) return "沒有這項資料";
        if (r.contains("7F2211") || r.contains("7F2212")) return "不支援";
        if (r.contains("7F2222")) return "目前條件不允許";
        if (r.contains("7F2233")) return "需要安全解鎖";
        return r;
    }
    private static int b(String h, int i) { return Integer.parseInt(h.substring(i * 2, i * 2 + 2), 16); }
    private static String name(int p) {
        switch (p) {
            case 0x04: return "引擎負載"; case 0x05: return "水溫"; case 0x0B: return "進氣壓力"; case 0x0C: return "轉速";
            case 0x0D: return "車速"; case 0x0F: return "進氣溫度"; case 0x10: return "空氣流量"; case 0x11: return "節氣門";
            case 0x1F: return "這次發動時間"; case 0x21: return "故障燈亮後里程"; case 0x2F: return "油量"; case 0x31: return "清除故障碼後里程";
            case 0x33: return "大氣壓力"; case 0x42: return "控制模組電壓"; case 0x46: return "外氣溫度"; case 0x5C: return "機油溫度";
            case 0x5E: return "瞬間油耗"; case 0x62: return "實際扭力%"; case 0x70: return "增壓控制"; case 0x84: return "增壓器入口";
            case 0xA4: return "變速箱檔位"; case 0xA6: return "總里程";
            default: return String.format(Locale.US, "PID %02X", p);
        }
    }
    private static String decode(int p, String h) {
        try {
            switch (p) {
                case 0x04: case 0x11: case 0x2F: return String.format(Locale.US, "%.0f%%", b(h, 0) * 100 / 255f);
                case 0x05: case 0x0F: case 0x46: case 0x5C: return (b(h, 0) - 40) + "°C";
                case 0x0B: case 0x33: return b(h, 0) + " kPa";
                case 0x0C: return ((b(h, 0) * 256 + b(h, 1)) / 4) + " rpm";
                case 0x0D: return b(h, 0) + " km/h";
                case 0x10: return String.format(Locale.US, "%.1f g/s", (b(h, 0) * 256 + b(h, 1)) / 100f);
                case 0x1F: return (b(h, 0) * 256 + b(h, 1)) + " 秒";
                case 0x21: case 0x31: return (b(h, 0) * 256 + b(h, 1)) + " km";
                case 0x42: return String.format(Locale.US, "%.2f V", (b(h, 0) * 256 + b(h, 1)) / 1000f);
                case 0x5E: return String.format(Locale.US, "%.1f L/h", (b(h, 0) * 256 + b(h, 1)) / 20f);
                case 0x62: return (b(h, 0) - 125) + "%";
                case 0xA6: return String.format(Locale.US, "%.1f km", ((long) b(h, 0) << 24 | (long) b(h, 1) << 16 | (long) b(h, 2) << 8 | b(h, 3)) / 10f);
                default: return h;
            }
        } catch (Exception e) { return h; }
    }
}
