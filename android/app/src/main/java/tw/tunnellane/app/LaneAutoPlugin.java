package tw.tunnellane.app;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;

import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import tw.tunnellane.app.auto.AutoPrefs;
import tw.tunnellane.app.auto.DriveService;

/** 手機設定頁用：Android Auto 自動啟動開關、權限檢查與申請、測試播報 */
@CapacitorPlugin(name = "LaneAuto")
public class LaneAutoPlugin extends Plugin {
    static final String CAR_SPEED = "com.google.android.gms.permission.CAR_SPEED";
    static final String[] CAR_PERMS = { CAR_SPEED };
    private boolean permDefined(String p) {
        try { getContext().getPackageManager().getPermissionInfo(p, 0); return true; } catch (Exception e) { return false; }
    }

    private boolean granted(String p) {
        return ContextCompat.checkSelfPermission(getContext(), p) == PackageManager.PERMISSION_GRANTED;
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        Context c = getContext();
        JSObject r = new JSObject();
        r.put("autoStart", AutoPrefs.autoStart(c));
        r.put("stayHome", AutoPrefs.stayHome(c));
        r.put("bluetooth", Build.VERSION.SDK_INT < 31 || granted(Manifest.permission.BLUETOOTH_CONNECT));
        r.put("location", granted(Manifest.permission.ACCESS_FINE_LOCATION));
        r.put("bgLocation", Build.VERSION.SDK_INT < 29 || granted(Manifest.permission.ACCESS_BACKGROUND_LOCATION));
        r.put("notify", Build.VERSION.SDK_INT < 33 || granted(Manifest.permission.POST_NOTIFICATIONS));
        PowerManager pm = (PowerManager) c.getSystemService(Context.POWER_SERVICE);
        r.put("battery", pm != null && pm.isIgnoringBatteryOptimizations(c.getPackageName()));
        r.put("running", DriveService.running);
        // Android Auto 讀車速要「車輛資訊」權限（由 Google Play 服務定義；手機上沒有這個權限時視為不需要）
        boolean car = true;
        for (String p : CAR_PERMS) if (permDefined(p) && !granted(p)) car = false;
        r.put("carSpeed", car);
        call.resolve(r);
    }

    @PluginMethod
    public void setStayHome(PluginCall call) {
        AutoPrefs.setStayHome(getContext(), Boolean.TRUE.equals(call.getBoolean("enabled", true)));
        call.resolve();
    }

    @PluginMethod
    public void setAutoStart(PluginCall call) {
        AutoPrefs.setAutoStart(getContext(), Boolean.TRUE.equals(call.getBoolean("enabled", false)));
        call.resolve();
    }

    @PluginMethod
    public void request(PluginCall call) {
        String name = call.getString("name", "");
        String[] perms;
        switch (name) {
            case "bluetooth":
                perms = Build.VERSION.SDK_INT >= 31 ? new String[]{Manifest.permission.BLUETOOTH_CONNECT} : new String[0];
                break;
            case "location":
                perms = new String[]{Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION};
                break;
            case "bgLocation":
                perms = Build.VERSION.SDK_INT >= 29 ? new String[]{Manifest.permission.ACCESS_BACKGROUND_LOCATION} : new String[0];
                break;
            case "notify":
                perms = Build.VERSION.SDK_INT >= 33 ? new String[]{Manifest.permission.POST_NOTIFICATIONS} : new String[0];
                break;
            case "carSpeed":
                perms = CAR_PERMS;
                break;
            case "battery":
                Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getContext().getPackageName()));
                try { getActivity().startActivity(i); } catch (Exception e) { openSettings(); }
                call.resolve();
                return;
            default:
                openSettings();
                call.resolve();
                return;
        }
        if (perms.length > 0) ActivityCompat.requestPermissions(getActivity(), perms, 7341);
        call.resolve();
    }

    /** 車載模式：螢幕保持常亮 */
    @PluginMethod
    public void keepScreenOn(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("on", true));
        getActivity().runOnUiThread(() -> {
            if (on) getActivity().getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            else getActivity().getWindow().clearFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        });
        call.resolve();
    }

    @PluginMethod
    public void openAppSettings(PluginCall call) {
        openSettings();
        call.resolve();
    }

    private void openSettings() {
        Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getContext().getPackageName()));
        getActivity().startActivity(i);
    }

    @PluginMethod
    public void test(PluginCall call) {
        try {
            ContextCompat.startForegroundService(getContext(), new Intent(getContext(), DriveService.class).setAction(DriveService.ACTION_TEST));
            call.resolve();
        } catch (Exception e) {
            call.reject(String.valueOf(e.getMessage()));
        }
    }

    @PluginMethod
    public void youtubeLogin(PluginCall call) {
        getActivity().startActivity(new Intent(getContext(), YouTubeLoginActivity.class));
        call.resolve();
    }

    @PluginMethod
    public void youtubeStatus(PluginCall call) {
        JSObject r = new JSObject();
        r.put("loggedIn", YtWeb.loggedIn());
        call.resolve(r);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        if (DriveService.running) {
            getContext().startService(new Intent(getContext(), DriveService.class).setAction(DriveService.ACTION_STOP));
        }
        call.resolve();
    }

    /** 停車太久自動關閉：把 App 從背景（最近使用清單）整個關掉，不再占用資源 */
    @PluginMethod
    public void exit(PluginCall call) {
        call.resolve();
        android.app.Activity a = getActivity();
        if (a != null) a.runOnUiThread(a::finishAndRemoveTask);
    }

    /** 車機畫面紀錄（開啟／畫布／黑屏檢查），給手機 ⚙ 設定複製 */
    @PluginMethod
    public void carDiag(PluginCall call) {
        JSObject r = new JSObject();
        r.put("log", tw.tunnellane.app.car.CarDiag.read(getContext()));
        call.resolve(r);
    }

    @PluginMethod
    public void clearCarDiag(PluginCall call) {
        tw.tunnellane.app.car.CarDiag.clear(getContext());
        call.resolve();
    }

    // ── OBD 測試（藍牙 ELM327 接收器）──
    private boolean btOk() { return Build.VERSION.SDK_INT < 31 || granted(Manifest.permission.BLUETOOTH_CONNECT); }

    /** 手機已配對的藍牙裝置（給使用者選 OBD 接收器） */
    @PluginMethod
    public void obdDevices(PluginCall call) {
        java.util.List<String[]> list = tw.tunnellane.app.obd.ObdTester.paired(getContext(), btOk());
        if (list.isEmpty() && !btOk()) { call.reject("需要「附近的裝置」權限"); return; }
        com.getcapacitor.JSArray arr = new com.getcapacitor.JSArray();
        for (String[] d : list) {
            JSObject o = new JSObject(); o.put("name", d[0]); o.put("address", d[1]); arr.put(o);
        }
        JSObject r = new JSObject(); r.put("devices", arr);
        call.resolve(r);
    }

    /** 行車記錄器探測：連記錄器 Wi-Fi（只在本機用），試常見的畫面傳輸方式 */
    @PluginMethod
    public void dashcamProbe(PluginCall call) {
        String ssid = call.getString("ssid", ""), pass = call.getString("pass", "");
        new Thread(() -> {
            new tw.tunnellane.app.cam.DashcamProbe(getContext(), line -> { JSObject ev = new JSObject(); ev.put("line", line); notifyListeners("camLine", ev); }).run(ssid, pass);
            call.resolve();
        }, "dashcam-probe").start();
    }

    /** 低速自動顯示後鏡頭的開關；帶 low 就設定，回傳目前狀態 */
    @PluginMethod
    public void rearLow(PluginCall call) {
        Boolean v = call.getBoolean("low");
        if (v != null) tw.tunnellane.app.cam.RearCam.setLowAuto(getContext(), v);
        JSObject r = new JSObject(); r.put("low", tw.tunnellane.app.cam.RearCam.lowAuto(getContext())); call.resolve(r);
    }

    /** 模擬急煞：讓車機跳出後鏡頭 8 秒 */
    @PluginMethod
    public void rearTest(PluginCall call) {
        String why = tw.tunnellane.app.car.LaneCarScreen.testRear(Boolean.TRUE.equals(call.getBoolean("low", false)));
        if (why == null) call.resolve(); else call.reject(why);
    }

    /** 記錄器即時畫面預覽（手機上看，停車測試） */
    @PluginMethod
    public void dashcamPreview(PluginCall call) {
        getActivity().startActivity(new android.content.Intent(getContext(), tw.tunnellane.app.cam.CamPreviewActivity.class).putExtra("pass", call.getString("pass", "")));
        call.resolve();
    }

    /** 胎壓・電瓶・煞車測試（約 1 分鐘，最後 25 秒請使用者踩／放煞車） */
    @PluginMethod
    public void obdBrake(PluginCall call) {
        String addr = call.getString("address", "");
        if (!addr.equals("usb") && !btOk()) { call.reject("需要「附近的裝置」權限"); return; }
        if (addr.isEmpty()) { call.reject("沒有選接收器"); return; }
        tw.tunnellane.app.obd.ObdLink.pause();
        new Thread(() -> {
            tw.tunnellane.app.obd.ObdTester mt = new tw.tunnellane.app.obd.ObdTester(getContext(), line -> { JSObject ev = new JSObject(); ev.put("line", line); notifyListeners("obdLine", ev); });
            tw.tunnellane.app.car.CarDiag.log(getContext(), "OBD 測試開始：胎壓・電瓶・煞車");
            mt.runModules(addr);
            tw.tunnellane.app.car.CarDiag.log(getContext(), "OBD 測試結束：胎壓・電瓶・煞車");
            if (mt.modulesOk != null) tw.tunnellane.app.obd.ObdLink.saveModules(getContext(), addr, mt.modulesOk);
            tw.tunnellane.app.obd.ObdLink.resume();
            call.resolve();
        }, "obd-brake").start();
    }

    /** 盲點・廣播訊號測試（約 30 秒；收得到盲點就再記錄 5 分鐘） */
    @PluginMethod
    public void obdBroadcast(PluginCall call) {
        String addr = call.getString("address", "");
        if (!addr.equals("usb") && !btOk()) { call.reject("需要「附近的裝置」權限"); return; }
        if (addr.isEmpty()) { call.reject("沒有選接收器"); return; }
        tw.tunnellane.app.obd.ObdLink.pause();
        new Thread(() -> {
            tw.tunnellane.app.obd.ObdTester bt = new tw.tunnellane.app.obd.ObdTester(getContext(), line -> { JSObject ev = new JSObject(); ev.put("line", line); notifyListeners("obdLine", ev); });
            tw.tunnellane.app.car.CarDiag.log(getContext(), "OBD 測試開始：盲點訊號");
            bt.runBroadcast(addr);
            tw.tunnellane.app.car.CarDiag.log(getContext(), "OBD 測試結束：盲點訊號");
            if (bt.blisFound != null) tw.tunnellane.app.obd.ObdLink.saveBlis(getContext(), addr, bt.blisFound);
            tw.tunnellane.app.obd.ObdLink.resume();
            call.resolve();
        }, "obd-broadcast").start();
    }

    /** 接收器切換測試（停車 P 檔，約 1 分鐘） */
    @PluginMethod
    public void obdSwitch(PluginCall call) {
        String addr = call.getString("address", "");
        if (!addr.equals("usb") && !btOk()) { call.reject("需要「附近的裝置」權限"); return; }
        if (addr.isEmpty()) { call.reject("沒有選接收器"); return; }
        tw.tunnellane.app.obd.ObdLink.pause();
        new Thread(() -> {
            tw.tunnellane.app.car.CarDiag.log(getContext(), "OBD 測試開始：接收器切換");
            new tw.tunnellane.app.obd.ObdTester(getContext(), line -> { JSObject ev = new JSObject(); ev.put("line", line); notifyListeners("obdLine", ev); }).runSwitch(addr);
            tw.tunnellane.app.car.CarDiag.log(getContext(), "OBD 測試結束：接收器切換");
            tw.tunnellane.app.obd.ObdLink.resume();
            call.resolve();
        }, "obd-switch").start();
    }

    /** 檔位對照測試（45 秒） */
    @PluginMethod
    public void obdGear(PluginCall call) {
        String addr = call.getString("address", "");
        if (!addr.equals("usb") && !btOk()) { call.reject("需要「附近的裝置」權限"); return; }
        if (addr.isEmpty()) { call.reject("沒有選接收器"); return; }
        tw.tunnellane.app.obd.ObdLink.pause();
        new Thread(() -> {
            new tw.tunnellane.app.obd.ObdTester(getContext(), line -> { JSObject ev = new JSObject(); ev.put("line", line); notifyListeners("obdLine", ev); }).runGear(addr);
            tw.tunnellane.app.obd.ObdLink.resume();
            call.resolve();
        }, "obd-gear").start();
    }

    /** 跑一次 OBD 測試：每一行結果用 obdLine 事件即時送出，跑完回傳全部文字 */
    @PluginMethod
    public void obdTest(PluginCall call) {
        String addr = call.getString("address", "");
        if (!addr.equals("usb") && !btOk()) { call.reject("需要「附近的裝置」權限"); return; }
        if (addr.isEmpty()) { call.reject("沒有選接收器"); return; }
        tw.tunnellane.app.obd.ObdLink.saveAddress(getContext(), addr); // 測試過的藍牙接收器 = 車機畫面要用的接收器（USB 線不用記：接著就優先用）
        tw.tunnellane.app.obd.ObdLink.pause();                          // 接收器同時只能給一個連：測試時先讓出，測完接回來
        new Thread(() -> {
            StringBuilder all = new StringBuilder();
            new tw.tunnellane.app.obd.ObdTester(getContext(), line -> {
                all.append(line).append('\n');
                JSObject ev = new JSObject(); ev.put("line", line);
                notifyListeners("obdLine", ev);
            }).run(addr);
            tw.tunnellane.app.obd.ObdLink.resume();                     // 車機畫面還開著就接回背景讀取
            JSObject r = new JSObject(); r.put("text", all.toString());
            call.resolve(r);
        }, "obd-test").start();
    }
}
