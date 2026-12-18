package tw.tunnellane.app.car;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.SystemClock;
import android.util.Log;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/** 車機畫面紀錄：開啟、畫布、重建、黑屏檢查的過程（最近 80 筆），手機 ⚙ 設定可以複製出來查問題 */
public final class CarDiag {
    private static final String PREF = "car-diag", KEY = "log";
    private static final int MAX = 80;
    private CarDiag() { }

    public static synchronized void log(Context c, String msg) {
        Log.i("CarDiag", msg);
        try {
            SharedPreferences p = c.getApplicationContext().getSharedPreferences(PREF, Context.MODE_PRIVATE);
            String t = new SimpleDateFormat("MM-dd HH:mm:ss", Locale.TAIWAN).format(new Date());
            String all = p.getString(KEY, "") + t + "｜" + msg + "\n";
            String[] lines = all.split("\n");
            if (lines.length > MAX) {
                StringBuilder b = new StringBuilder();
                for (int i = lines.length - MAX; i < lines.length; i++) b.append(lines[i]).append('\n');
                all = b.toString();
            }
            p.edit().putString(KEY, all).apply();
        } catch (Exception ignored) { }
    }

    public static String read(Context c) {
        return c.getApplicationContext().getSharedPreferences(PREF, Context.MODE_PRIVATE).getString(KEY, "");
    }

    public static void clear(Context c) {
        c.getApplicationContext().getSharedPreferences(PREF, Context.MODE_PRIVATE).edit().remove(KEY).apply();
    }

    /** App 程序開了多久（判斷是不是冷啟動） */
    public static long uptimeSec() {
        return (SystemClock.elapsedRealtime() - android.os.Process.getStartElapsedRealtime()) / 1000;
    }
}
