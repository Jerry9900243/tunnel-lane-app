package tw.tunnellane.app.cam;

/**
 * 即時畫面的緩衝控制，以「順」為主：平常留約 0.4 秒，快用完就稍微放慢，真的頓到就再多留一些，穩定一陣子才慢慢縮回來。
 * 影像是一陣一陣到的，所以看「最近 1 秒內最少剩多少」，那才是真正多餘、可以追掉的部分。不依賴 Android，方便單獨測試。
 */
final class LivePace {
    static final int BASE = 380, STEP = 120, MAX = 740;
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
        if (buffered < target * 0.3) return speed = 0.85f;      // 快沒了：放慢撐過去，比停住好看
        if (buffered < target * 0.6) return speed = 0.93f;
        if (extra > 1200) speed = 2f;
        else if (extra > 600) speed = 1.5f;
        else if (extra > 250) speed = 1.25f;
        else if (extra > 80) speed = 1.08f;
        else if (extra <= 0 || speed < 1f) speed = 1f;     // 0～80 之間維持原速度，不要一直變來變去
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
