package tw.tunnellane.app.auto;

import android.content.Context;
import android.content.SharedPreferences;

public final class AutoPrefs {
    private AutoPrefs() { }
    private static SharedPreferences p(Context c) { return c.getSharedPreferences("lane_auto", Context.MODE_PRIVATE); }
    public static boolean autoStart(Context c) { return p(c).getBoolean("autoStart", false); }
    public static void setAutoStart(Context c, boolean on) { p(c).edit().putBoolean("autoStart", on).apply(); }
}
