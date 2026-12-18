package tw.tunnellane.app.auto;

import android.content.Context;
import android.content.SharedPreferences;

public final class AutoPrefs {
    private AutoPrefs() { }
    private static SharedPreferences p(Context c) { return c.getSharedPreferences("lane_auto", Context.MODE_PRIVATE); }
    public static boolean autoStart(Context c) { return p(c).getBoolean("autoStart", false); }
    public static void setAutoStart(Context c, boolean on) { p(c).edit().putBoolean("autoStart", on).apply(); }
    /** 連上 Android Auto 時先停在車機主畫面（Android Auto 自動打開時馬上關掉，自己點才開） */
    public static boolean stayHome(Context c) { return p(c).getBoolean("stayHome", true); }
    public static void setStayHome(Context c, boolean on) { p(c).edit().putBoolean("stayHome", on).apply(); }
}
