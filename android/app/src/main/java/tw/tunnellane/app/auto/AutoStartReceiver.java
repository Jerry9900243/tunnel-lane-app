package tw.tunnellane.app.auto;

import android.app.UiModeManager;
import android.bluetooth.BluetoothClass;
import android.bluetooth.BluetoothDevice;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.util.Log;

import androidx.core.content.ContextCompat;

/**
 * 手機連上車子（藍牙）或進入車用模式時，在背景啟動 DriveService；
 * DriveService 再確認是否真的接上 Android Auto，是的話才開始語音播報。
 */
public class AutoStartReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context ctx, Intent intent) {
        if (!AutoPrefs.autoStart(ctx)) return;
        String a = intent.getAction();
        if (BluetoothDevice.ACTION_ACL_CONNECTED.equals(a)) {
            BluetoothDevice d = intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE);
            if (!looksLikeCar(d)) return;
        } else if (!UiModeManager.ACTION_ENTER_CAR_MODE.equals(a)) {
            return;
        }
        try {
            ContextCompat.startForegroundService(ctx, new Intent(ctx, DriveService.class).setAction(DriveService.ACTION_PROBE));
        } catch (Exception e) {
            Log.w("AutoStart", "無法在背景啟動", e);
        }
    }

    private static boolean looksLikeCar(BluetoothDevice d) {
        if (d == null) return true;
        try {
            BluetoothClass c = d.getBluetoothClass();
            if (c == null) return true;
            int dc = c.getDeviceClass();
            int major = c.getMajorDeviceClass();
            if (dc == BluetoothClass.Device.AUDIO_VIDEO_CAR_AUDIO || dc == BluetoothClass.Device.AUDIO_VIDEO_HANDSFREE) return true;
            if (major == BluetoothClass.Device.Major.UNCATEGORIZED) return true;
            // 耳機、喇叭、手錶、電腦等不啟動
            return false;
        } catch (SecurityException e) {
            return true;
        }
    }
}
