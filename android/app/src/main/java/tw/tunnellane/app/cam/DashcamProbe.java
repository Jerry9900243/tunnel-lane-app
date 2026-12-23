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
        // 手機平常就會自動連上記錄器：先找現成的連線，找到就直接用，不用再選一次、也不會動到連線
        Network have = findConnected(cm);
        if (have != null) {
            net = have;
            probeNet(cm);
            out.accept("✅ 記錄器探測完成（沿用手機原本的連線，沒有斷開）");
            return;
        }
        out.accept("手機目前沒有連著記錄器 Wi-Fi，改用手動選擇");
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
            probeNet(cm);
        } finally {
            try { cm.unregisterNetworkCallback(cb); } catch (Exception ignored) { }
            out.accept("✅ 記錄器探測完成（已中斷記錄器 Wi-Fi）");
        }
    }

    private ConnectivityManager.NetworkCallback held;
    volatile String signal = "";      // 目前訊號，斷訊時寫進紀錄用來判斷原因

    /**
     * App 自己連記錄器（只有這個 App 用，手機其他功能照走行動網路）。
     * 連線會一直保持到 leave()。第一次系統會跳視窗請使用者確認。
     */
    Network join(String pass, String[] at) { return join(pass, at, false, null); }

    /** saved＝用上次連成功的那一台（系統記得使用者同意過，就不會再跳視窗）；lost＝連上之後斷線時通知 */
    Network join(String pass, String[] at, boolean saved, Runnable lost) {
        if (Build.VERSION.SDK_INT < 29) return null;
        try {
            ConnectivityManager cm = ctx.getSystemService(ConnectivityManager.class);
            android.content.SharedPreferences pf = CamIo.prefs(ctx);
            String ssid = pf.getString("ssid", ""), bssid = pf.getString("bssid", "");
            WifiNetworkSpecifier.Builder sb = new WifiNetworkSpecifier.Builder();
            if (saved && !ssid.isEmpty()) { sb.setSsid(ssid); if (!bssid.isEmpty()) sb.setBssid(android.net.MacAddress.fromString(bssid)); }
            else sb.setSsidPattern(new PatternMatcher("5G-PERNIS", PatternMatcher.PATTERN_PREFIX));
            if (pass != null && pass.length() >= 8) sb.setWpa2Passphrase(pass);
            final java.util.concurrent.CountDownLatch done = new java.util.concurrent.CountDownLatch(1);
            final Network[] got = new Network[1];
            held = Build.VERSION.SDK_INT >= 31 ? new Held(ConnectivityManager.NetworkCallback.FLAG_INCLUDE_LOCATION_INFO, got, done, lost) : new Held(got, done, lost);
            out.accept("App 自己連記錄器中，請在跳出的視窗選 5G-PERNIS…");
            cm.requestNetwork(new NetworkRequest.Builder().addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
                .removeCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET).setNetworkSpecifier(sb.build()).build(), held, 60_000);
            done.await(65, java.util.concurrent.TimeUnit.SECONDS);
            if (got[0] == null) { leave(); return null; }
            Thread.sleep(500);          // 等位址資料到齊
            net = got[0]; at[0] = addr(cm, net)[1];
            String w = why(at[0], 80);
            if (!w.contains("連得上")) out.accept("連線狀況：" + w);
            return net;
        } catch (Throwable e) { out.accept("❌ " + e); leave(); return null; }
    }

    private final class Held extends ConnectivityManager.NetworkCallback {
        final Network[] got; final java.util.concurrent.CountDownLatch done; final Runnable lost;
        Held(Network[] g, java.util.concurrent.CountDownLatch d, Runnable l) { got = g; done = d; lost = l; }
        @androidx.annotation.RequiresApi(31) Held(int flags, Network[] g, java.util.concurrent.CountDownLatch d, Runnable l) { super(flags); got = g; done = d; lost = l; }
        @Override public void onAvailable(Network n) { got[0] = n; done.countDown(); }
        @Override public void onUnavailable() { done.countDown(); }
        @Override public void onLost(Network n) { if (lost != null) lost.run(); }
        @Override public void onCapabilitiesChanged(Network n, NetworkCapabilities c) {     // 記住是哪一台（只存名稱，不存密碼）
            if (Build.VERSION.SDK_INT < 29 || !(c.getTransportInfo() instanceof android.net.wifi.WifiInfo)) return;
            android.net.wifi.WifiInfo w = (android.net.wifi.WifiInfo) c.getTransportInfo();
            signal = "訊號 " + w.getRssi() + " dBm、" + w.getFrequency() + " MHz、" + w.getLinkSpeed() + " Mbps";
            String s = w.getSSID() == null ? "" : w.getSSID().replace("\"", ""), b = w.getBSSID();
            if (s.startsWith("5G-PERNIS") && b != null && !b.startsWith("02:00:00")) CamIo.prefs(ctx).edit().putString("ssid", s).putString("bssid", b).apply();
        }
    }

    void leave() {
        ConnectivityManager.NetworkCallback cb = held; held = null;
        if (cb != null) try { ctx.getSystemService(ConnectivityManager.class).unregisterNetworkCallback(cb); } catch (Exception ignored) { }
    }

    /** 車機用：手機正連著別的 Wi-Fi（例如無線 Android Auto）→ 不能去連記錄器，會害車機斷線 */
    boolean otherWifi;
    Network camOnly(String[] at) {
        ConnectivityManager cm = ctx.getSystemService(ConnectivityManager.class);
        Network n = findConnected(cm);
        otherWifi = wifis > 0 && (n == null || !sureCam);
        if (n == null || !sureCam) return null;
        net = n; at[0] = addr(cm, n)[1];
        return n;
    }

    /** 給預覽用：找手機已連著的記錄器，位址放進 at[0]；沒有就回 null */
    Network connected(String[] at) {
        try {
            ConnectivityManager cm = ctx.getSystemService(ConnectivityManager.class);
            Network n = findConnected(cm);
            if (n == null) return null;
            net = n; at[0] = addr(cm, n)[1];
            String w = why(at[0], 80);
            if (!w.contains("連得上")) out.accept("連線狀況：" + w + (vpn() ? "　⚠️ 請先關掉 VPN" : ""));
            return n;
        } catch (Throwable e) { out.accept("❌ " + e); return null; }
    }

    private static String[] addr(ConnectivityManager cm, Network n) {
        LinkProperties lp = cm.getLinkProperties(n);
        String me = "", gw = "";
        if (lp != null) {
            for (LinkAddress la : lp.getLinkAddresses()) if (la.getAddress() instanceof Inet4Address) me = la.getAddress().getHostAddress();
            for (android.net.RouteInfo r : lp.getRoutes()) { InetAddress g = r.getGateway(); if (g instanceof Inet4Address && !g.isAnyLocalAddress()) gw = g.getHostAddress(); }
            // 記錄器沒給閘道時，用 DHCP 伺服器的位址
            if (gw.isEmpty() && Build.VERSION.SDK_INT >= 30 && lp.getDhcpServerAddress() != null) gw = lp.getDhcpServerAddress().getHostAddress();
        }
        return new String[]{ me, gw.isEmpty() ? "192.168.1.254" : gw };
    }

    private void probeNet(ConnectivityManager cm) {
        String[] a = addr(cm, net);
        out.accept("✅ 記錄器 Wi-Fi：手機 " + a[0] + "，記錄器 " + a[1]);
        String[] hosts = a[1].equals("192.168.1.254") ? new String[]{ a[1] } : new String[]{ a[1], "192.168.1.254" };
        for (String h : hosts) probeHost(h);
    }

    /**
     * 列出手機現在連著的 Wi-Fi，找出記錄器那一個。
     * 車機的無線盒（smartBox）和能上網的 Wi-Fi 都不是記錄器，跳過不去碰。
     */
    private int wifis;
    private boolean sureCam;
    private Network findConnected(ConnectivityManager cm) {
        final java.util.Map<Network, NetworkCapabilities> nets = new java.util.concurrent.ConcurrentHashMap<>();
        ConnectivityManager.NetworkCallback cb = Build.VERSION.SDK_INT >= 31
            ? new ConnectivityManager.NetworkCallback(ConnectivityManager.NetworkCallback.FLAG_INCLUDE_LOCATION_INFO) { // 要這個旗標才看得到 Wi-Fi 名稱
                @Override public void onCapabilitiesChanged(Network n, NetworkCapabilities c) { nets.put(n, c); } }
            : new ConnectivityManager.NetworkCallback() {
                @Override public void onCapabilitiesChanged(Network n, NetworkCapabilities c) { nets.put(n, c); } };
        // 記錄器的 Wi-Fi 沒有網際網路：不要求「能上網」才找得到
        cm.registerNetworkCallback(new NetworkRequest.Builder().addTransportType(NetworkCapabilities.TRANSPORT_WIFI).removeCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET).build(), cb);
        try { Thread.sleep(1500); } catch (InterruptedException ignored) { }
        try { cm.unregisterNetworkCallback(cb); } catch (Exception ignored) { }
        wifis = nets.size();
        if (nets.isEmpty()) out.accept("手機現在沒有連任何 Wi-Fi");
        Network cam = null;
        boolean sure = false;
        for (java.util.Map.Entry<Network, NetworkCapabilities> e : nets.entrySet()) {
            NetworkCapabilities c = e.getValue();
            String name = Build.VERSION.SDK_INT >= 29 && c.getTransportInfo() instanceof android.net.wifi.WifiInfo ? ((android.net.wifi.WifiInfo) c.getTransportInfo()).getSSID() : "";
            name = name == null || name.contains("unknown ssid") ? "" : name.replace("\"", "");
            String[] a = addr(cm, e.getKey());
            boolean online = c.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED);
            boolean box = name.toLowerCase(java.util.Locale.US).matches(".*(smartbox|carplay|android ?auto|aawireless|carlinkit|ottocast).*");
            String kind = box ? "車機無線盒，跳過" : online ? "可以上網，不是記錄器，跳過" : null;
            if (kind == null) {
                net = e.getKey();
                boolean ok = isCam(a[1]);
                if (ok && !sure) { cam = e.getKey(); sure = true; }
                else if (cam == null) cam = e.getKey();
                kind = ok ? "✅ 是記錄器" : "不能上網，可能是記錄器，照樣測";
            }
            out.accept("手機連著的 Wi-Fi：" + (name.isEmpty() ? "（看不到名稱，請確認手機定位有開）" : name) + "，" + a[1] + " → " + kind);
        }
        net = null;
        sureCam = sure;
        return cam;
    }

    /** 記錄器的特徵：有聯詠的指令回應，或開著影像用的埠 */
    private boolean isCam(String h) {
        if (get("http://" + h + "/?custom=1&cmd=3016").contains("<Cmd>")) return true;
        return tcp(h, 554) || tcp(h, 8192) || tcp(h, 7878) || tcp(h, 6666);
    }

    private void probeHost(String h) {
        out.accept("── 記錄器 " + h + " ──");
        out.accept("連線狀況：" + why(h, 80) + (vpn() ? "　⚠️ 手機開著 VPN，可能會擋住，關掉 VPN 再測一次" : ""));
        int[] ports = { 21, 80, 443, 554, 1935, 3333, 3334, 3335, 5000, 5555, 6666, 7777, 7878, 8000, 8080, 8081, 8082, 8192, 8193, 8554, 8787, 8888, 9000, 9090, 15555 };
        java.util.List<Integer> open = scan(h, ports, 1200);
        if (open.isEmpty()) {       // 常見的都沒有：把 1～10000 找一遍，一次就知道它用哪個
            out.accept("常見的埠都沒開，改找全部（最多約 1 分鐘）…");
            int[] all = new int[10000]; for (int k = 0; k < all.length; k++) all[k] = k + 1;
            open = scan(h, all, 250);
        }
        out.accept("開著的埠：" + (open.isEmpty() ? "（都沒有）" : open.toString()));
        if (open.isEmpty()) return;
        for (int p : open) if (p != 80 && p != 554 && p != 8192) out.accept(p + " 埠：" + get("http://" + h + ":" + p + "/"));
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

    /** 同時試多個埠，回傳有開的 */
    private java.util.List<Integer> scan(String h, int[] ports, int timeout) {
        java.util.List<Integer> open = java.util.Collections.synchronizedList(new java.util.ArrayList<>());
        java.util.concurrent.ExecutorService ex = java.util.concurrent.Executors.newFixedThreadPool(ports.length > 100 ? 48 : 8);
        for (int p : ports) ex.execute(() -> {
            try (Socket s = new Socket()) { net.bindSocket(s); s.connect(new InetSocketAddress(h, p), timeout); open.add(p); } catch (Exception ignored) { }
        });
        ex.shutdown();
        try { if (!ex.awaitTermination(75, java.util.concurrent.TimeUnit.SECONDS)) { ex.shutdownNow(); out.accept("（時間到，沒有全部找完）"); } } catch (InterruptedException ignored) { }
        java.util.List<Integer> r; synchronized (open) { r = new java.util.ArrayList<>(open); }
        java.util.Collections.sort(r);
        return r;
    }

    /** 連不上的真正原因：被拒絕＝有連到機器；逾時＝沒回應；EPERM＝被手機（VPN）擋住 */
    private String why(String h, int port) {
        try (Socket s = new Socket()) { net.bindSocket(s); s.connect(new InetSocketAddress(h, port), 2500); return port + " 埠連得上"; }
        catch (Exception e) {
            String m = String.valueOf(e.getMessage()) + (e.getCause() == null ? "" : " " + e.getCause().getMessage());
            return port + " 埠" + (m.contains("REFUSED") || m.contains("refused") ? "沒開，但機器有回應" : m.contains("EPERM") ? "被手機系統擋住（多半是 VPN）" : "連不上") + "（" + m + "）";
        }
    }

    private boolean vpn() {
        try {
            ConnectivityManager cm = ctx.getSystemService(ConnectivityManager.class);
            NetworkCapabilities c = cm.getNetworkCapabilities(cm.getActiveNetwork());
            return c != null && c.hasTransport(NetworkCapabilities.TRANSPORT_VPN);
        } catch (Exception e) { return false; }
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
