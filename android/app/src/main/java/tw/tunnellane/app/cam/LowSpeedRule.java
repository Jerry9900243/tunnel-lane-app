package tw.tunnellane.app.cam;

/**
 * 低速自動顯示後鏡頭：降到 10 km/h 以下顯示，超過 15 滿 1 秒收起（中間留緩衝，不會一直開開關關）。
 * - 要先開到 15 以上才開始作用：剛上車、停在車位時不會跳出來。
 * - 使用者自己關掉後，要再開到 15 以上，下次低速才會再顯示。
 * - 車速約 1 秒才更新一次：減速中用趨勢推算「現在」的車速，不然等到新數字來時車已經快停了。
 * - near()：30 以下就先在背景把畫面載好，真的低速時才能馬上出現。
 */
public final class LowSpeedRule {
    private boolean armed, on, near;
    private long since = -1, farSince = -1, at = -1;
    private double v = -1, slope;

    /** 儀表上顯示的時速（已經補過延遲、一次只走 1）：照數字判斷就好，不用再推算 */
    public boolean feedShown(int kmh, long ms) {
        if (kmh < 0) return on;
        v = -1; slope = 0; at = -1;
        return judge(kmh, kmh, 35, 0, ms);
    }

    public boolean feed(double kmh, long ms) {
        if (kmh < 0) return on;                 // 不知道車速：維持現狀
        if (kmh != v) {
            double dt = (ms - at) / 1000.0;
            slope = v < 0 || at < 0 || dt > 3 ? 0 : (kmh - v) / Math.max(0.3, dt);
            v = kmh; at = ms;
        } else if (ms - at > 1600) slope = 0;    // 很久沒變：不是在減速
        double now = kmh < 16 && slope < 0 ? kmh + Math.max(slope, -15) * Math.min(1.4, 0.3 + (ms - at) / 1000.0) : kmh;   // 0.3＝車速傳過來本身的延遲
        return judge(kmh, now, kmh + slope * 1.5 < 30 ? 45 : 30, 150, ms);
    }

    private boolean judge(double kmh, double now, double nearBelow, long confirm, long ms) {
        if (kmh > 15) armed = true;

        if (!armed) near = false;
        else if (kmh < nearBelow) { near = true; farSince = -1; }
        else if (kmh > 45) { if (farSince < 0) farSince = ms; if (ms - farSince > 5000) near = false; }
        else farSince = -1;

        boolean change = on ? kmh > 15 : armed && now < 10;
        if (!change) { since = -1; return on; }
        if (since < 0) since = ms;
        if (ms - since >= (on ? 1000 : confirm)) { on = !on; since = -1; }
        return on;
    }
    /** 快要低速了：先把畫面載好 */
    public boolean near() { return near; }
    public void dismissed() { on = false; armed = false; near = false; since = -1; }
}
