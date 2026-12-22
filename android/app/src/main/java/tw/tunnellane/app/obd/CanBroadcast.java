package tw.tunnellane.app.obd;

import java.io.IOException;
import java.util.Locale;

/**
 * 收車上電腦彼此廣播的 CAN 訊息（盲點、煞車、ACC、胎壓…），只聽不改任何東西。
 * 便宜接收器不支援整條監聽（ATMA），改用：只放行指定編號的訊息（ATCRA），再送一個普通的讀取要求，
 * 等回應的那段時間裡，廣播訊息就會被接收器印出來。
 * 訊息格式出自 opendbc 的 ford_lincoln_base_pt（支援台灣販售的 Focus Mk4）。不依賴 Android，方便單獨測試。
 * 福特的閘道可能不把這些廣播送到 OBD 孔，要實車測過才知道。
 */
final class CanBroadcast {
    /** {編號, 名稱} */
    static final String[][] MSGS = {
        { "3A6", "盲點 左" }, { "3A7", "盲點 右" }, { "083", "方向燈" }, { "165", "煞車踏板・定速狀態" },
        { "18A", "ACC・車道置中" }, { "3CA", "車道維持" }, { "3B5", "四輪胎壓" }, { "43C", "電瓶電量" },
    };
    private final FordModules.Io io;
    CanBroadcast(FordModules.Io io) { this.io = io; }

    void begin() throws IOException { io.cmd("ATSH7E0", 1500); io.cmd("ATH1", 1500); io.cmd("ATCAF0", 1500); }
    /** 換回一般讀取 */
    void end() throws IOException { io.cmd("ATCAF1", 1500); io.cmd("ATCRA7E8", 1500); io.cmd("ATH0", 1500); }

    /** 收一筆；收不到回 null。lastRaw＝接收器原始回應 */
    String lastRaw = "";
    int[] read(String id) throws IOException {
        String a = io.cmd("ATCRA" + id, 1000);
        // 最後的 1＝收到一筆就停（廣播一直來，不然會停不下來）
        String r = io.cmd("0201001", 1200);
        lastRaw = (a.contains("OK") ? "" : "ATCRA＝" + FordModules.one(a) + "；") + FordModules.one(r);
        int[] d = parse(r, id);
        if (r.length() > 60) io.cmd("ATI", 500);   // 沒有乖乖停在一筆：送個字元打斷它
        return d;
    }

    static int[] parse(String r, String id) {
        for (String line : (r == null ? "" : r).split("[\\r\\n]+")) {
            String l = line.replace(" ", "").trim().toUpperCase(Locale.US);
            if (l.length() != id.length() + 16 || !l.startsWith(id) || !l.matches("[0-9A-F]+")) continue;
            int[] d = new int[8];
            for (int i = 0; i < 8; i++) d[i] = Integer.parseInt(l.substring(id.length() + i * 2, id.length() + i * 2 + 2), 16);
            return d;
        }
        return null;
    }

    /** DBC 的 Motorola 位元序（start|len@0）：start 是最高位元 */
    static int bits(int[] d, int start, int len) {
        int v = 0, by = start / 8, bi = start % 8;
        for (int i = 0; i < len; i++) { v = v << 1 | (d[by] >> bi & 1); if (--bi < 0) { bi = 7; by++; } }
        return v;
    }

    static String describe(String id, int[] d) {
        switch (id) {
            case "3A6": case "3A7": {
                String[] s = { "沒車", "有車（燈亮）", "有車（燈閃）", "感測器故障", "感測器被遮住" };
                int v = bits(d, 23, 3);
                return v < s.length ? s[v] : "未知 " + v;
            }
            case "083": return new String[]{ "沒打", "左", "右", "沒打" }[bits(d, 5, 2)];
            case "165": return "煞車" + (bits(d, 5, 2) == 2 ? "踩著" : "沒踩") + "，定速" + new String[]{ "關", "拒絕", "待命被拒", "待命", "作動中（跟車）", "作動中", "?", "?" }[bits(d, 10, 3)];
            case "18A": return "車道置中" + new String[]{ "關", "待命", "作動中", "介入（左）", "介入（右）", "警告（左）", "警告（右）", "?" }[bits(d, 44, 3)] + "，跟車" + (bits(d, 17, 1) == 1 ? "中" : "否");
            case "3CA": return bits(d, 7, 3) == 0 ? "沒介入" : "介入代碼 " + bits(d, 7, 3);
            case "3B5": {
                StringBuilder b = new StringBuilder();
                String[] n = { "左前", "右前", "右後", "左後" };
                for (int i = 0; i < 4; i++) { int k = d[i * 2] << 8 | d[i * 2 + 1]; b.append(n[i]).append(k >= 65533 ? " –" : String.format(Locale.US, " %d kPa（%.0f psi）", k, k / 6.895)).append(i < 3 ? "、" : ""); }
                return b.toString();
            }
            case "43C": return bits(d, 22, 7) + "%";
            default: return "";
        }
    }
}
