package tw.tunnellane.app.cam;

import java.util.ArrayDeque;

/** 急煞判斷：時速 30 以上，約 1 秒內每秒掉 12 km/h 以上。不依賴 Android，方便單獨測試 */
public final class BrakeDetector {
    private final ArrayDeque<double[]> buf = new ArrayDeque<>();

    /** 每次有新車速就呼叫；回傳現在是不是急煞。gps＝車速來自 GPS（比較粗，門檻拉高一點避免誤判） */
    public boolean feed(double kmh, long ms, boolean gps) {
        if (kmh < 0) { buf.clear(); return false; }
        if (!buf.isEmpty() && (ms - (long) buf.peekLast()[0] > 1600 || ms < buf.peekLast()[0])) buf.clear();   // 中斷過就重新開始
        buf.addLast(new double[]{ ms, kmh });
        while (ms - buf.peekFirst()[0] > 1500) buf.removeFirst();
        double need = gps ? 16 : 12;
        for (double[] s : buf) {
            double dt = (ms - s[0]) / 1000.0;
            if (dt < 0.7) break;
            double rate = (s[1] - kmh) / dt;
            if (rate > 45) return false;                    // 比輪胎極限還快＝訊號跳掉（例如進隧道），不是真的煞車
            if (s[1] >= 30 && rate >= need) return true;
        }
        return false;
    }
}
