package tw.tunnellane.app.obd;

import android.annotation.SuppressLint;
import android.app.PendingIntent;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothSocket;
import android.content.Context;
import android.content.Intent;
import android.hardware.usb.UsbDevice;
import android.hardware.usb.UsbManager;
import android.os.Build;
import android.os.SystemClock;

import java.io.Closeable;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.UUID;

/** 跟 OBD 接收器的連線：藍牙（KROWN ST-6…）或 USB 線（ELS27，FTDI FT232RL 晶片，手機要接 OTG 轉接頭） */
final class ObdPort implements Closeable {
    /** USB 線在清單裡的「位址」 */
    static final String USB = "usb";
    private static final UUID SPP = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB");

    final String id;            // 藍牙位址或 "usb"
    final InputStream in;
    final OutputStream out;
    private final Closeable link;

    private ObdPort(String id, InputStream in, OutputStream out, Closeable link) { this.id = id; this.in = in; this.out = out; this.link = link; }

    @Override public void close() { try { link.close(); } catch (IOException ignored) { } }

    /** 手機上接著的 FTDI 傳輸線；沒有回 null */
    static UsbDevice findUsb(Context c) {
        UsbManager m = (UsbManager) c.getSystemService(Context.USB_SERVICE);
        if (m == null) return null;
        for (UsbDevice d : m.getDeviceList().values()) if (d.getVendorId() == 0x0403) return d;
        return null;
    }
    /** 線接著而且使用者已允許 App 使用 */
    static boolean usbReady(Context c) {
        UsbDevice d = findUsb(c);
        return d != null && ((UsbManager) c.getSystemService(Context.USB_SERVICE)).hasPermission(d);
    }

    /** ask：沒有 USB 權限時跳出系統視窗詢問（只有使用者在手機上按測試時才問） */
    static ObdPort open(Context c, String addr, boolean ask) throws IOException {
        return USB.equals(addr) ? openUsb(c, ask) : openBt(addr);
    }

    private static ObdPort openUsb(Context c, boolean ask) throws IOException {
        UsbManager m = (UsbManager) c.getSystemService(Context.USB_SERVICE);
        UsbDevice d = findUsb(c);
        if (d == null) throw new IOException("手機沒有偵測到 USB 線（確認 OTG 轉接頭有插好）");
        if (!m.hasPermission(d)) {
            if (!ask) throw new IOException("USB 線還沒允許使用");
            Intent i = new Intent("tw.tunnellane.app.USB_PERMISSION").setPackage(c.getPackageName());
            m.requestPermission(d, PendingIntent.getBroadcast(c, 0, i, Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0));
            long end = SystemClock.elapsedRealtime() + 25_000;
            while (!m.hasPermission(d) && SystemClock.elapsedRealtime() < end) SystemClock.sleep(200);
            if (!m.hasPermission(d)) throw new IOException("沒有允許使用 USB 線（請再按一次測試，在跳出的視窗按「確定」）");
        }
        UsbFtdi f = new UsbFtdi(m, d);
        try { f.detectBaud(); } catch (IOException | RuntimeException e) { f.close(); throw e; }
        return new ObdPort(USB, f.in, f.out, f);
    }

    @SuppressLint("MissingPermission")
    private static ObdPort openBt(String addr) throws IOException {
        BluetoothAdapter ad = BluetoothAdapter.getDefaultAdapter();
        if (ad == null || !ad.isEnabled()) throw new IOException("藍牙沒開");
        BluetoothDevice dev = ad.getRemoteDevice(addr);
        IOException last = null;
        // 便宜接收器：有的只接受「不安全」連線，有的相反；兩種都試
        for (int i = 0; i < 2; i++) {
            BluetoothSocket s = null;
            try {
                s = i == 0 ? dev.createInsecureRfcommSocketToServiceRecord(SPP) : dev.createRfcommSocketToServiceRecord(SPP);
                s.connect();
                ObdPort p = new ObdPort(addr, s.getInputStream(), s.getOutputStream(), s);
                SystemClock.sleep(300);
                return p;
            } catch (IOException e) { last = e; try { if (s != null) s.close(); } catch (IOException ignored) { } SystemClock.sleep(500); }
        }
        throw last;
    }
}
