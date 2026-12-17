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
                screen = new LaneCarScreen(getCarContext());
                return screen;
            }

            // 車機切換白天／夜間模式（開大燈、進隧道…）→ 車道動畫跟著換
            @Override
            public void onCarConfigurationChanged(@NonNull Configuration newConfiguration) {
                if (screen != null) screen.pushDark();
            }
        };
    }
}
