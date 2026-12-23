package tw.tunnellane.app.cam;

/**
 * 即時畫面的緩衝控制：訊號穩時只留一點點（貼近即時），頓一次就多留一些，穩定一陣子再慢慢縮回來。
 * 影像是一陣一陣到的，所以看「最近 1 秒內最少剩多少」，那才是真正多餘、可以追掉的部分。不依賴 Android，方便單獨測試。
 */
final class LivePace {
    static final int BASE = 160, STEP = 80, MAX = 440;
    private final java.util.ArrayDeque<long[]> seen = new java.util.ArrayDeque<>();
    private int target = BASE, dips;
    private long calmFrom = -1, sum, n;
    private float speed = 1f;

    /** 播到沒東西可播（畫面頓了一下） */
    void dip(long now) { dips++; target = Math.min(MAX, target + STEP); calmFrom = now; seen.clear(); speed = 1f; }

    float feed(long buffered, long now) {
        if (calmFrom < 0) calmFrom = now;
        if (now - calmFrom > 60_000 && target > BASE) { target = Math.max(BASE, target - STEP / 2); calmFrom = now; }
        seen.addLast(new long[]{ now, buffered });
        while (now - seen.peekFirst()[0] > 1000) seen.removeFirst();
        sum += buffered; n++;
        long least = Long.MAX_VALUE;
        for (long[] s : seen) least = Math.min(least, s[1]);
        long extra = least - target;
        if (extra > 1200) speed = 2f;
        else if (extra > 600) speed = 1.5f;
        else if (extra > 250) speed = 1.25f;
        else if (extra > 60) speed = 1.1f;
        else if (extra <= 0) speed = 1f;            // 0～60 之間維持原速度，不要一直變來變去
        return speed;
    }
    String summary() { return "平均緩衝 " + (n == 0 ? 0 : sum / n) + " 毫秒、小頓 " + dips + " 次"; }
}
