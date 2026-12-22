package tw.tunnellane.app.obd;

import java.io.IOException;
import java.util.Locale;
import java.util.function.Consumer;

/**
 * 接收器切換測試：有些仿製 ELM327 對 ATSH 回 OK，卻要換個順序才真的套用。
 * 每種順序都重置後從頭做一次，只問車身電腦（726）一個讀取項目：電瓶電量 22 4028（跟 LUFI 用的一樣）。
 * 全程只用車子的正確速率（CAN 500k），第一個成功就停。不依賴 Android，方便單獨測試。
 */
final class SwitchProbe {
    /** 名稱、依序送的設定指令 */
    static final String[][] ORDERS = {
        { "先設位址、再開通訊", "ATSH726", "ATSP6" },
        { "開通訊後設位址、再重開通訊", "ATSP6", "0100", "ATSH726", "ATSP6" },
        { "設位址後關閉通訊、讓它重開", "ATSP6", "0100", "ATSH726", "ATPC" },
        { "臨時通訊協定（ATTP6）", "ATTP6", "ATSH726" },
        { "不先問引擎、直接設位址", "ATSP6", "ATSH726", "ATCRA72E" },
        { "手動格式（ATCAF0）", "ATSP6", "ATSH726", "ATCRA72E", "ATCAF0" },
    };
    private final FordModules.Io io;
    private final Consumer<String> out;
    /** 至少一次是引擎電腦搶著回答＝確定沒切過去 */
    boolean engineAnswered;

    SwitchProbe(FordModules.Io io, Consumer<String> out) { this.io = io; this.out = out; }

    /** 回傳成功的順序編號（0 起算），都不行回 -1 */
    int run() throws IOException {
        for (int i = 0; i < ORDERS.length; i++) {
            String[] o = ORDERS[i];
            io.cmd("ATZ", 4000);
            for (String c : new String[]{ "ATE0", "ATL0", "ATS0", "ATH1", "ATAT1" }) io.cmd(c, 1500);
            StringBuilder bad = new StringBuilder();
            boolean raw = false;
            for (int k = 1; k < o.length; k++) {
                String r = io.cmd(o[k], o[k].startsWith("AT") ? 1500 : 6000);
                if (o[k].startsWith("AT") && !r.contains("OK")) bad.append(o[k]).append("＝").append(FordModules.one(r)).append(' ');
                if (o[k].equals("ATCAF0")) raw = true;
            }
            String r = io.cmd(raw ? "0322402800000000" : "224028", 3000);
            int soc = soc(r);
            String who = "";
            if (soc < 0 && !raw) {              // 沒回應：問一個每台電腦都有的項目，看到底是誰在回答
                String f = io.cmd("22F188", 3000).replace(" ", "").trim();
                boolean eng = f.startsWith("7E8"), bcm = f.startsWith("72E");
                engineAnswered |= eng;
                who = eng ? "（回答的還是引擎電腦）" : bcm ? "（車身電腦有回答，但沒有這一項）" : "（沒人回答）";
            }
            out.accept((i + 1) + ". " + o[0] + "：" + (soc >= 0 ? "✅ 車身電腦回答了，SOC " + soc + "%" : "✗ " + FordModules.one(r) + who) + (bad.length() > 0 ? "　[" + bad.toString().trim() + "]" : ""));
            if (soc >= 0) return i;
        }
        return -1;
    }

    /** 只認車身電腦（72E）回的 62 4028；其他一律 -1 */
    static int soc(String r) {
        for (String line : (r == null ? "" : r).split("[\\r\\n]+")) {
            String l = line.replace(" ", "").trim().toUpperCase(Locale.US);
            if (l.matches("72E04624028[0-9A-F]{2,}")) { int v = Integer.parseInt(l.substring(11, 13), 16); return v <= 100 ? v : -1; }
        }
        return -1;
    }
}
