package tw.tunnellane.app.obd;

import java.io.IOException;
import java.util.Locale;
import java.util.function.Consumer;

/**
 * 跟引擎電腦以外的電腦（BCM、ABS、儀表）說話。
 *  - 一律打開標頭（ATH1）並核對「是誰回的」：只有指定的那台電腦回的才算數
 *    （之前沒核對，便宜接收器切換沒生效時，引擎電腦的回答會被誤當成 BCM 的）
 *  - 切換位址有幾種寫法，仿製晶片支援的不一樣 → 逐一試，哪個真的有那台電腦回應就記住用哪個
 * 只送讀取指令（模式 22）。不依賴 Android，方便單獨測試。
 */
final class FordModules {
    interface Io { String cmd(String c, long timeoutMs) throws IOException; }

    /** 一次讀取的結果 */
    static final class Reply {
        final String hex;   // 資料（去掉 62＋代碼）；沒有就是 null
        final String nrc;   // 那台電腦明確拒絕的代碼（例如 31＝沒有這項）；沒有就是 null
        final String raw;   // 原始回應（給測試結果看）
        Reply(String hex, String nrc, String raw) { this.hex = hex; this.nrc = nrc; this.raw = raw; }
        boolean answered() { return hex != null || nrc != null; }
        int u8() { return Integer.parseInt(hex.substring(0, 2), 16); }
        int u16() { return Integer.parseInt(hex.substring(0, 4), 16); }
    }

    static final String[] HEADER_STYLES = { "ATSH%s", "ATSH %s", "ATSH000%s", "ATSH 00 0%s" };

    private final Io io;
    private final Consumer<String> log;
    int style = -1;                       // 有效的切換寫法；-1＝還沒找到
    /** 接收器回「OK」但沒真的切換：指定問別台，回答的卻是引擎電腦（7E8） */
    boolean fakeSwitch;

    FordModules(Io io, Consumer<String> log) { this.io = io; this.log = log; }

    /** 找出能真的連到這台電腦的寫法；probes＝拿來試的代碼（有回答或明確拒絕都算連上） */
    boolean open(String hdr, String rax, String... probes) throws IOException {
        if (style >= 0) { select(hdr, rax, style); return true; }
        for (int i = 0; i < HEADER_STYLES.length; i++) {
            String how = select(hdr, rax, i);
            for (String probe : probes) {
                Reply r = read(probe, rax);
                log.accept("　寫法 " + (i + 1) + "（" + how + "）22" + probe + " → " + r.raw);
                if (r.answered()) { style = i; return true; }
                if (!rax.equals("7E8") && r.raw.replace(" ", "").startsWith("7E8")) fakeSwitch = true;
            }
        }
        return false;
    }

    private String select(String hdr, String rax, int i) throws IOException {
        String h = String.format(Locale.US, HEADER_STYLES[i], i == 3 ? hdr.charAt(0) + " " + hdr.substring(1) : hdr);
        String a = one(io.cmd(h, 1500));
        String b = filter(rax);
        io.cmd("ATH1", 1500);
        return h + "＝" + a + "，" + b;
    }

    // 只收這台電腦的回應：先用 ATCRA，不支援就用 ATCF＋ATCM
    private String filter(String rax) throws IOException {
        String a = one(io.cmd("ATCRA" + rax, 1500));
        if (a.contains("OK")) return "ATCRA＝OK";
        String b = one(io.cmd("ATCF" + rax, 1500)), c = one(io.cmd("ATCM7FF", 1500));
        return "ATCRA＝" + a + "，ATCF＝" + b + "／" + c;
    }

    /** 換回引擎電腦（用同一種指令明確指定回來，不靠「恢復預設」） */
    void close() throws IOException {
        String s = HEADER_STYLES[Math.max(0, style)];
        io.cmd(String.format(Locale.US, s, style == 3 ? "7 E0" : "7E0"), 1500);
        filter("7E8");
        io.cmd("ATH0", 1500);
    }

    Reply read(String did, String rax) throws IOException { return parse(io.cmd("22" + did, 2500), did, rax); }

    /** 解析有標頭的回應（含多框）；不是 rax 回的一律不算 */
    static Reply parse(String r, String did, String rax) {
        String raw = one(r), nrc = null;
        StringBuilder multi = null;
        int need = 0;
        for (String line : (r == null ? "" : r).split("[\\r\\n]+")) {
            String l = line.replace(" ", "").trim().toUpperCase(Locale.US);
            if (!l.startsWith(rax) || !l.matches("[0-9A-F]+") || l.length() < rax.length() + 4) continue;
            String d = l.substring(rax.length());
            char type = d.charAt(0);
            if (type == '0') {
                int len = Integer.parseInt(d.substring(1, 2), 16) * 2;
                if (d.length() < 2 + len) continue;
                String p = d.substring(2, 2 + len);
                if (p.startsWith("62" + did)) return new Reply(p.substring(2 + did.length()), null, raw);
                if (p.startsWith("7F22") && p.length() >= 6 && !p.startsWith("7F2278")) nrc = p.substring(4, 6);
            } else if (type == '1' && d.length() > 4) {
                need = Integer.parseInt(d.substring(1, 4), 16) * 2;
                multi = new StringBuilder(d.substring(4));
            } else if (type == '2' && multi != null) multi.append(d.substring(2));
        }
        if (multi != null && multi.length() >= need && multi.indexOf("62" + did) == 0) return new Reply(multi.substring(2 + did.length(), need), null, raw);
        return new Reply(null, nrc, raw);
    }

    static String one(String r) { return r == null || r.trim().isEmpty() ? "（空白）" : r.replaceAll("[\\r\\n]+", " ").trim().replaceAll("\\s+", " "); }
}
