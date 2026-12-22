package tw.tunnellane.app.cam;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.net.wifi.WifiManager;
import android.net.wifi.WifiNetworkSpecifier;
import android.os.Build;
import android.os.PatternMatcher;

import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import android.net.LinkAddress;
import java.net.Socket;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.function.Consumer;

/**
 * 行車記錄器探測：用 Android「只在本機用」的 Wi-Fi 連線連記錄器（不影響無線 Android Auto，前提是手機支援同時兩個 Wi-Fi），
 * 再試常見的記錄器畫面傳輸方式（HTTP 指令、RTSP、MJPEG 埠），把回應記下來給開發者判斷。只讀取，不改記錄器設定。
 */
public final class DashcamProbe {
    private final Context ctx;
    private final Consumer<String> out;
    private Network net;

    public DashcamProbe(Context c, Consumer<String> out) { this.ctx = c.getApplicationContext(); this.out = out; }

    /** 任何錯誤都寫進結果，不讓 App 閃退 */
    public void run(String ssid, String pass) {
        try { probe(ssid, pass); }
        catch (Throwable e) { out.accept("❌ 錯誤：" + e.getClass().getSimpleName() + " " + e.getMessage()); }
    }

    private void probe(String ssid, String pass) {
        if (Build.VERSION.SDK_INT < 29) { out.accept("❌ 手機系統太舊（需要 Android 10 以上）"); return; }
        WifiManager wm = ctx.getSystemService(WifiManager.class);
        boolean dual = Build.VERSION.SDK_INT >= 31 && wm != null && wm.isStaConcurrencyForLocalOnlyConnectionsSupported();
        out.accept("手機支援同時連兩個 Wi-Fi：" + (dual ? "✅ 是（連記錄器時無線 Android Auto 不會斷）" : "❌ 否（連記錄器會斷開 smartBox）"));
        ConnectivityManager cm = ctx.getSystemService(ConnectivityManager.class);
        WifiNetworkSpecifier.Builder sb = new WifiNetworkSpecifier.Builder();
        if (ssid != null && !ssid.isEmpty()) sb.setSsidPattern(new PatternMatcher(ssid, PatternMatcher.PATTERN_PREFIX));
        else sb.setSsidPattern(new PatternMatcher(".+", PatternMatcher.PATTERN_ADVANCED_GLOB)); // 任何「有名稱」的；Android 不准用「全部都可以」，會直接丟例外
        // 有密碼的 Wi-Fi 要先給密碼，系統的選單才會列出來
        if (pass != null && pass.length() >= 8) sb.setWpa2Passphrase(pass);
        NetworkRequest req = new NetworkRequest.Builder()
                .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
                .removeCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                .setNetworkSpecifier(sb.build()).build();
        final Object lock = new Object();
        ConnectivityManager.NetworkCallback cb = new ConnectivityManager.NetworkCallback() {
            @Override public void onAvailable(Network n) { synchronized (lock) { net = n; lock.notifyAll(); } }
            @Override public void onUnavailable() { synchronized (lock) { lock.notifyAll(); } }
        };
        out.accept("請在跳出的視窗選記錄器的 Wi-Fi（一直沒出現：確認記錄器 Wi-Fi 有開、密碼正確、手機定位有開）…");
        cm.requestNetwork(req, cb, 120_000);
        synchronized (lock) { try { if (net == null) lock.wait(125_000); } catch (InterruptedException ignored) { } }
        if (net == null) { out.accept("❌ 沒有連上記錄器 Wi-Fi（取消或逾時）"); try { cm.unregisterNetworkCallback(cb); } catch (Exception ignored) { } return; }
        try {
            LinkProperties lp = cm.getLinkProperties(net);
            String me = "", gw = "192.168.1.254";
            if (lp != null) {
                for (LinkAddress la : lp.getLinkAddresses()) if (la.getAddress() instanceof Inet4Address) me = la.getAddress().getHostAddress();
                for (android.net.RouteInfo r : lp.getRoutes()) { InetAddress g = r.getGateway(); if (g instanceof Inet4Address && !g.isAnyLocalAddress()) gw = g.getHostAddress(); }
            }
            out.accept("✅ 已連上記錄器 Wi-Fi：手機 " + me + "，記錄器 " + gw);
            String[] hosts = gw.equals("192.168.1.254") ? new String[]{ gw } : new String[]{ gw, "192.168.1.254" };
            for (String h : hosts) probeHost(h);
        } finally {
            try { cm.unregisterNetworkCallback(cb); } catch (Exception ignored) { }
            out.accept("✅ 記錄器探測完成（已中斷記錄器 Wi-Fi）");
        }
    }

    private void probeHost(String h) {
        out.accept("── 記錄器 " + h + " ──");
        int[] ports = { 80, 554, 8192, 8080, 8081, 7878, 6666, 3333, 8554 };
        StringBuilder open = new StringBuilder();
        for (int p : ports) if (tcp(h, p)) open.append(p).append(' ');
        out.accept("開著的埠：" + (open.length() == 0 ? "（都沒有）" : open.toString().trim()));
        // 常見晶片（聯詠 Novatek）的 HTTP 指令：心跳、型號、即時畫面網址、切換前後鏡頭
        String[][] http = {
            { "/?custom=1&cmd=3016", "心跳（聯詠）" }, { "/?custom=1&cmd=3012", "韌體版本（聯詠）" },
            { "/?custom=1&cmd=2019", "即時畫面網址（聯詠）" }, { "/?custom=1&cmd=3014", "設定清單（聯詠）" },
            { "/", "首頁" }, { "/cgi-bin/hisnet/getdevattr.cgi", "裝置資訊（海思）" }, { "/vb.htm?getmodel", "型號（其他）" },
        };
        for (String[] q : http) out.accept(q[1] + " " + q[0] + "：" + get("http://" + h + q[0]));
        if (tcp(h, 8192)) out.accept("8192 埠（常見 MJPEG 即時畫面）：" + head("http://" + h + ":8192/"));
        if (tcp(h, 554)) for (String path : new String[]{ "/xxx.mov", "/live", "/stream0", "/" }) out.accept("RTSP " + path + "：" + rtsp(h, path));
    }

    private boolean tcp(String h, int port) {
        try (Socket s = new Socket()) { net.bindSocket(s); s.connect(new InetSocketAddress(h, port), 1200); return true; }
        catch (Exception e) { return false; }
    }

    private String get(String url) {
        try {
            HttpURLConnection c = (HttpURLConnection) net.openConnection(new URL(url));
            c.setConnectTimeout(2500); c.setReadTimeout(3000);
            int code = c.getResponseCode();
            InputStream is = code >= 400 ? c.getErrorStream() : c.getInputStream();
            byte[] buf = new byte[400]; int n = is == null ? 0 : is.read(buf);
            String body = n > 0 ? new String(buf, 0, n, StandardCharsets.UTF_8).replaceAll("\\s+", " ") : "";
            return code + " " + c.getContentType() + " " + body;
        } catch (Exception e) { return "失敗（" + e.getClass().getSimpleName() + "）"; }
    }

    private String head(String url) {
        try {
            HttpURLConnection c = (HttpURLConnection) net.openConnection(new URL(url));
            c.setConnectTimeout(2500); c.setReadTimeout(3000);
            return c.getResponseCode() + " " + c.getContentType();
        } catch (Exception e) { return "失敗（" + e.getClass().getSimpleName() + "）"; }
    }

    private String rtsp(String h, String path) {
        try (Socket s = new Socket()) {
            net.bindSocket(s); s.connect(new InetSocketAddress(h, 554), 2000); s.setSoTimeout(3000);
            OutputStream o = s.getOutputStream();
            o.write(("DESCRIBE rtsp://" + h + path + " RTSP/1.0\r\nCSeq: 1\r\nAccept: application/sdp\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
            byte[] buf = new byte[300]; int n = s.getInputStream().read(buf);
            return n > 0 ? new String(buf, 0, n, StandardCharsets.US_ASCII).split("\r\n")[0] + (new String(buf, 0, n).contains("m=video") ? "（有影像）" : "") : "沒回應";
        } catch (Exception e) { return "失敗（" + e.getClass().getSimpleName() + "）"; }
    }
}
