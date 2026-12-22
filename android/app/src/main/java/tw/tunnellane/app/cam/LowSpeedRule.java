package tw.tunnellane.app.cam;

/**
 * 低速自動顯示後鏡頭：降到 10 km/h 以下顯示，超過 14 滿 1 秒收起（中間留緩衝，不會一直開開關關）。
 * - 要先開到 15 以上才開始作用：剛上車、停在車位時不會跳出來。
 * - 使用者自己關掉後，要再開到 15 以上，下次低速才會再顯示。
 */
public final class LowSpeedRule {
    private boolean armed, on;
    private long since = -1;

    public boolean feed(double kmh, long ms) {
        if (kmh < 0) return on;                 // 不知道車速：維持現狀
        if (kmh > 15) armed = true;
        boolean change = on ? kmh > 14 : armed && kmh < 10;
        if (!change) { since = -1; return on; }
        if (since < 0) since = ms;
        if (ms - since >= (on ? 1000 : 400)) { on = !on; since = -1; }
        return on;
    }
    public void dismissed() { on = false; armed = false; since = -1; }
}
