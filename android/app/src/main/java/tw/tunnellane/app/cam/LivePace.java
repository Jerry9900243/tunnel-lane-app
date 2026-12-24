package tw.tunnellane.app.cam;

/**
 * 即時畫面的緩衝控制：量「影像到達的抖動」，只留剛好夠用的緩衝。訊號穩就貼近即時，開始抖就自動多留，才不會頓。
 * 抖動＝最近 1 秒內緩衝的最多減最少；取最近 HOLD 毫秒裡的最大值，所以變差馬上加、變好慢慢減。不依賴 Android，方便單獨測試。
 */
final class LivePace {
    static int MIN = 100, MAX = 700, MARGIN = 80, SLACK = 45, HOLD = 90_000, START = 300, STEP = 120, PROVE = 15_000;
    private final java.util.ArrayDeque<long[]> seen = new java.util.ArrayDeque<>();     // {時間, 緩衝}
    private final java.util.ArrayDeque<long[]> swings = new java.util.ArrayDeque<>();   // {時間, 抖動}，由大到小
    String decoder = "?";
    private int dips;
    private long sum, n, from = -1;
    private float speed = 1f;

    /** 播到沒東西可播（畫面頓了一下）：接下來多留一點 */
    void dip(long now) {
        dips++; note(now, Math.min(MAX, Math.max(START, target(now)) + STEP)); seen.clear(); speed = 1f;
    }
    private int late;
    /** 解碼來不及、丟格的累計數：正常速度下還在增加，表示留太少，多留一點 */
    void dropped(int total, long now) {
        if (total > late && speed == 1f && from >= 0) note(now, Math.min(MAX, target(now)));
        late = total;
    }
    private void note(long now, long swing) {
        while (!swings.isEmpty() && swings.peekLast()[1] <= swing) swings.removeLast();
        swings.addLast(new long[]{ now, swing });
    }

    long target(long now) {
        while (!swings.isEmpty() && now - swings.peekFirst()[0] > HOLD) swings.removeFirst();
        long t = (swings.isEmpty() ? 200 : swings.peekFirst()[1]) + MARGIN;
        if (from >= 0 && now - from < PROVE) t = Math.max(t, START);       // 剛開始還不知道訊號好不好：先多留，證明穩定才縮
        return Math.max(MIN, Math.min(MAX, t));
    }

    float feed(long buffered, long now) {
        if (from < 0) from = now;
        seen.addLast(new long[]{ now, buffered });
        while (now - seen.peekFirst()[0] > 1000) seen.removeFirst();
        sum += buffered; n++;
        long least = Long.MAX_VALUE, most = 0;
        for (long[] s : seen) { least = Math.min(least, s[1]); most = Math.max(most, s[1]); }
        long swing = speed == 1f ? most - least : 0;            // 正在追的時候緩衝本來就在變，不算抖動
        if (now - seen.peekFirst()[0] > 700 && speed == 1f) {
            note(now, swing);
        }
        long top = target(now), extra = most - top;             // 高點超過目標的部分就是多餘的
        if (buffered < top * 0.25) return speed = 0.85f;
        if (buffered < top * 0.45) return speed = 0.93f;    // 快沒了：放慢撐過去，比停住好看
        if (extra > 1200) speed = 2f;
        else if (extra > 500) speed = 1.5f;
        else if (extra > 220) speed = 1.25f;
        else if (extra > SLACK) speed = 1.1f;
        else if (extra <= 10 || speed < 1f) speed = 1f;
        return speed;
    }
    private long firstFrame = -1, prevFrame, frames, gaps, worst;
    /** 每顯示一格呼叫一次：用來看是不是張數本來就少，或兩格之間隔太久 */
    void frame(long now) {
        if (firstFrame < 0) firstFrame = now;
        else { long g = now - prevFrame; if (g > 150) gaps++; worst = Math.max(worst, g); }
        prevFrame = now; frames++;
    }
    String summary() {
        long ms = prevFrame - firstFrame;
        return "平均緩衝 " + (n == 0 ? 0 : sum / n) + " 毫秒、緩衝用完 " + dips + " 次、每秒 " + (ms < 1000 ? 0 : (frames - 1) * 1000 / ms) + " 格、間隔超過 0.15 秒 " + gaps + " 次、最長 " + worst + " 毫秒、播了 " + ms / 1000 + " 秒";
    }
}
