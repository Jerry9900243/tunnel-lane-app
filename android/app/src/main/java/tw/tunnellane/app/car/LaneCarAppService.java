package tw.tunnellane.app.car;

import android.content.Intent;
import android.content.res.Configuration;

import androidx.annotation.NonNull;
import androidx.car.app.CarAppService;
import androidx.car.app.Screen;
import androidx.car.app.Session;
import androidx.car.app.validation.HostValidator;

/** Android Auto 車機 App 進入點（導航類：可在車機螢幕自由繪圖） */
public class LaneCarAppService extends CarAppService {
    @NonNull
    @Override
    public HostValidator createHostValidator() {
        // 個人自用、非 Play 商店安裝：允許所有主機（含 Android Auto 開發者測試主機 DHU）
        return HostValidator.ALLOW_ALL_HOSTS_VALIDATOR;
    }

    @NonNull
    @Override
    public Session onCreateSession() {
        return new Session() {
            private LaneCarScreen screen;

            @NonNull
            @Override
            public Screen onCreateScreen(@NonNull Intent intent) {
                // 紀錄是怎麼被打開的（自動恢復 vs 從車機選單點開），用來判斷之後要不要「連上先停在主畫面」
                CarDiag.log(getCarContext(), "開啟方式：" + describe(intent));
                // 連上 Android Auto 時被「自動恢復」打開（不是自己從車機選單點的）：先停在車機主畫面，馬上關掉自己
                if (isAutoResume(intent) && tw.tunnellane.app.auto.AutoPrefs.stayHome(getCarContext())) {
                    CarDiag.log(getCarContext(), "自動打開 → 停在主畫面");
                    new android.os.Handler(android.os.Looper.getMainLooper()).postDelayed(() -> {
                        try { getCarContext().finishCarApp(); } catch (Exception e) { CarDiag.log(getCarContext(), "關閉失敗：" + e); }
                    }, 300);
                    return new HomeScreen(getCarContext());
                }
                screen = new LaneCarScreen(getCarContext());
                return screen;
            }

            @Override
            public void onNewIntent(@NonNull Intent intent) {
                CarDiag.log(getCarContext(), "再次開啟：" + describe(intent));
                // 還停在佔位畫面時自己點開：換成真正的車機畫面
                if (screen == null && !isAutoResume(intent)) {
                    screen = new LaneCarScreen(getCarContext());
                    getCarContext().getCarService(androidx.car.app.ScreenManager.class).push(screen);
                }
            }

            // 車機切換白天／夜間模式（開大燈、進隧道…）→ 車道動畫跟著換
            @Override
            public void onCarConfigurationChanged(@NonNull Configuration newConfiguration) {
                if (screen != null) screen.pushDark();
            }
        };
    }

    private static String describe(Intent i) {
        StringBuilder b = new StringBuilder();
        b.append("action=").append(i.getAction()).append(" flags=0x").append(Integer.toHexString(i.getFlags()));
        if (i.getData() != null) b.append(" data=").append(i.getData());
        if (i.getCategories() != null) b.append(" cat=").append(i.getCategories());
        if (i.getExtras() != null) for (String k : i.getExtras().keySet()) b.append(" ").append(k).append("=").append(i.getExtras().get(k));
        b.append(" app已開").append(CarDiag.uptimeSec()).append("秒");
        return b.toString();
    }

    /** Android Auto 連上時自動恢復上次的 App（自己從選單點開會帶 ANDROID_AUTO_APP_LAUNCHER_INTENT） */
    private static boolean isAutoResume(Intent i) {
        if (i == null || i.getExtras() == null) return false;
        if (i.getBooleanExtra("ANDROID_AUTO_APP_LAUNCHER_INTENT", false)) return false;
        return i.getBooleanExtra("com.google.android.projection.gearhead.system.projectiontrampoline.EXTRA_FOR_STARTUP", false);
    }

    /** 自動打開時的佔位畫面（馬上就關掉） */
    static final class HomeScreen extends Screen {
        HomeScreen(@NonNull androidx.car.app.CarContext c) { super(c); }
        @NonNull
        @Override
        public androidx.car.app.model.Template onGetTemplate() {
            return new androidx.car.app.model.MessageTemplate.Builder("Time Master").setTitle("Time Master").build();
        }
    }
}
