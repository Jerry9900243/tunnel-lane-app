package tw.tunnellane.app.obd;

import android.hardware.usb.UsbConstants;
import android.hardware.usb.UsbDevice;
import android.hardware.usb.UsbDeviceConnection;
import android.hardware.usb.UsbEndpoint;
import android.hardware.usb.UsbInterface;
import android.hardware.usb.UsbManager;
import android.os.SystemClock;

import java.io.Closeable;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;

/** FTDI FT232R 的 USB 序列埠（8N1、無流量控制），只做 OBD 線需要的部分 */
final class UsbFtdi implements Closeable {
    private static final int OUT = 0x40;                 // vendor request, host → device
    private static final int[] BAUDS = { 38400, 115200, 500000, 9600, 230400, 1000000, 2000000, 57600 };
    private static volatile int goodBaud;                // 上次成功的速率：下次先試

    private final UsbDeviceConnection con;
    private final UsbInterface itf;
    private UsbEndpoint epIn, epOut;
    private volatile boolean closed;
    int baud;

    // 收到的資料（環形緩衝）
    private final byte[] ring = new byte[16384];
    private int head, count;

    UsbFtdi(UsbManager m, UsbDevice d) throws IOException {
        con = m.openDevice(d);
        if (con == null) throw new IOException("USB 線打不開（拔插一次再試）");
        itf = d.getInterface(0);
        if (!con.claimInterface(itf, true)) { con.close(); throw new IOException("USB 線被其他 App 占用"); }
        for (int i = 0; i < itf.getEndpointCount(); i++) {
            UsbEndpoint e = itf.getEndpoint(i);
            if (e.getType() != UsbConstants.USB_ENDPOINT_XFER_BULK) continue;
            if (e.getDirection() == UsbConstants.USB_DIR_IN) epIn = e; else epOut = e;
        }
        if (epIn == null || epOut == null) { close(); throw new IOException("這條 USB 線不是序列埠"); }
        try {
            ctl(0, 0, 0);            // 重置
            ctl(1, 0x0303, 0);       // DTR、RTS 打開（跟電腦軟體一樣）
            ctl(2, 0, 0);            // 不用流量控制
            ctl(4, 8, 0);            // 8N1
            ctl(9, 4, 0);            // 延遲計時器 4ms：小資料馬上送上來
        } catch (IOException e) { close(); throw e; }
        Thread t = new Thread(this::readLoop, "obd-usb");
        t.setDaemon(true); t.start();
    }

    private void ctl(int req, int value, int index) throws IOException {
        if (con.controlTransfer(OUT, req, value, index, null, 0, 1000) < 0) throw new IOException("USB 線設定失敗");
    }

    /** FT232R 的除數：3 MHz ÷ 速率，小數部分以 1/8 為單位編碼。回傳 {value, index} */
    static int[] divisor(int baud) {
        if (baud >= 2_500_000) return new int[]{ 0, 0 };
        if (baud >= 1_750_000) return new int[]{ 1, 0 };
        int d8 = (int) Math.round(24_000_000.0 / baud);
        int[] frac = { 0, 3, 2, 4, 1, 5, 6, 7 };
        int f = frac[d8 & 7];
        return new int[]{ (d8 >> 3) & 0x3FFF | (f & 3) << 14, f >> 2 };
    }

    private void setBaud(int b) throws IOException { int[] d = divisor(b); ctl(3, d[0], d[1]); baud = b; }

    /** 每種速率都問一次「你是誰」，看得懂回答的就是對的 */
    void detectBaud() throws IOException {
        int g = goodBaud;
        if (g != 0 && tryBaud(g)) return;
        for (int b : BAUDS) if (b != g && tryBaud(b)) { goodBaud = b; return; }
        throw new IOException("USB 線接上了，但接收器沒有回應（OBD 那頭要插在車上，電源要開）");
    }
    private boolean tryBaud(int b) throws IOException {
        setBaud(b);
        ask("\r", 250);                     // 清掉前一次試錯留下的半截指令
        String r = ask("ATI\r", 700).toUpperCase(java.util.Locale.US);
        return r.contains("ELM") || r.contains("ELS") || r.contains("OBD");
    }
    private String ask(String s, long ms) throws IOException {
        clear();
        out.write(s.getBytes());
        StringBuilder sb = new StringBuilder();
        long end = SystemClock.elapsedRealtime() + ms;
        while (SystemClock.elapsedRealtime() < end) {
            if (in.available() > 0) { int c = in.read(); if (c == '>') break; sb.append((char) c); } else SystemClock.sleep(5);
        }
        return sb.toString();
    }

    /** FTDI 每個 USB 封包前 2 個位元組是狀態，不是資料：就地拿掉，回傳剩幾個 */
    static int strip(byte[] b, int n, int pkt) {
        int o = 0;
        for (int p = 0; p < n; p += pkt) { int len = Math.min(p + pkt, n) - p - 2; if (len > 0) { System.arraycopy(b, p + 2, b, o, len); o += len; } }
        return o;
    }

    private void readLoop() {
        byte[] b = new byte[epIn.getMaxPacketSize() * 8];
        int bad = 0;
        while (!closed) {
            int n = con.bulkTransfer(epIn, b, b.length, 1000);   // 沒資料時晶片也會每 4ms 回一次狀態
            if (n < 0) { if (++bad >= 5) { closed = true; break; } SystemClock.sleep(20); continue; }
            bad = 0;
            n = strip(b, n, epIn.getMaxPacketSize());
            synchronized (ring) { for (int i = 0; i < n && count < ring.length; i++) ring[(head + count++) % ring.length] = b[i]; }
        }
    }
    private void clear() { synchronized (ring) { head = count = 0; } }

    final InputStream in = new InputStream() {
        @Override public int available() throws IOException {
            synchronized (ring) { if (count > 0) return count; }
            if (closed) throw new IOException("USB 線斷開了");
            return 0;
        }
        @Override public int read() throws IOException {
            while (available() == 0) SystemClock.sleep(2);
            synchronized (ring) { int v = ring[head] & 0xFF; head = (head + 1) % ring.length; count--; return v; }
        }
    };
    final OutputStream out = new OutputStream() {
        @Override public void write(int v) throws IOException { write(new byte[]{ (byte) v }, 0, 1); }
        @Override public void write(byte[] b, int off, int len) throws IOException {
            if (closed) throw new IOException("USB 線斷開了");
            byte[] d = off == 0 && len == b.length ? b : java.util.Arrays.copyOfRange(b, off, off + len);
            if (con.bulkTransfer(epOut, d, d.length, 1000) != d.length) throw new IOException("USB 線送不出資料");
        }
    };

    @Override public void close() {
        closed = true;
        try { con.releaseInterface(itf); } catch (RuntimeException ignored) { }
        con.close();
    }
}
