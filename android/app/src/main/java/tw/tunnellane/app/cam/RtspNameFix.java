package tw.tunnellane.app.cam;

import java.io.ByteArrayOutputStream;
import java.io.FilterInputStream;
import java.io.FilterOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import javax.net.SocketFactory;

/**
 * 記錄器（聯詠＋LIVE555）的串流實際名稱跟網址不同：DESCRIBE /xxx.mov 會成功，回應的 Content-Base 才是真名（/0000000C/）。
 * 播放器的 PLAY／TEARDOWN 卻固定用原網址，記錄器就回 404。這裡把這些指令的網址換成記錄器給的真名，其他內容原封不動。
 */
final class RtspNameFix extends SocketFactory {
    private final SocketFactory real;
    RtspNameFix(SocketFactory real) { this.real = real; }

    @Override public Socket createSocket(String h, int p) throws IOException { return new Wrapped(real.createSocket(h, p)); }
    @Override public Socket createSocket(String h, int p, InetAddress l, int lp) throws IOException { return new Wrapped(real.createSocket(h, p, l, lp)); }
    @Override public Socket createSocket(InetAddress h, int p) throws IOException { return new Wrapped(real.createSocket(h, p)); }
    @Override public Socket createSocket(InetAddress h, int p, InetAddress l, int lp) throws IOException { return new Wrapped(real.createSocket(h, p, l, lp)); }

    private static final Pattern BASE = Pattern.compile("(?im)^Content-Base:\\s*(rtsp://\\S+?)/?\\s*\\r?\\n");
    private static final Pattern REQ = Pattern.compile("^(PLAY|PAUSE|TEARDOWN|GET_PARAMETER|SET_PARAMETER) (\\S+) RTSP/1\\.0\\r\\n");

    private static final class Wrapped extends Socket {
        private final Socket s;
        private volatile String base;
        private final InputStream in;
        private final OutputStream out;

        Wrapped(Socket s) throws IOException {
            this.s = s;
            in = new FilterInputStream(s.getInputStream()) {
                private ByteArrayOutputStream seen = new ByteArrayOutputStream();
                private void look(byte[] b, int off, int n) {
                    if (seen == null || n <= 0) return;
                    seen.write(b, off, n);
                    Matcher m = BASE.matcher(new String(seen.toByteArray(), StandardCharsets.ISO_8859_1));
                    if (m.find()) base = m.group(1);
                    if (base != null || seen.size() > 16384) seen = null;     // 找到就不再看，影像資料不受影響
                }
                @Override public int read() throws IOException { int c = super.read(); if (c >= 0) look(new byte[]{ (byte) c }, 0, 1); return c; }
                @Override public int read(byte[] b, int off, int len) throws IOException { int n = super.read(b, off, len); look(b, off, n); return n; }
            };
            out = new FilterOutputStream(s.getOutputStream()) {
                @Override public void write(byte[] b) throws IOException { write(b, 0, b.length); }
                @Override public void write(byte[] b, int off, int len) throws IOException {
                    String to = base;
                    if (to != null) {
                        String t = new String(b, off, len, StandardCharsets.UTF_8);
                        Matcher m = REQ.matcher(t);
                        if (m.find()) { byte[] x = (m.group(1) + " " + to + " RTSP/1.0\r\n" + t.substring(m.end())).getBytes(StandardCharsets.UTF_8); super.out.write(x, 0, x.length); return; }
                    }
                    super.out.write(b, off, len);
                }
            };
        }
        @Override public InputStream getInputStream() { return in; }
        @Override public OutputStream getOutputStream() { return out; }
        @Override public void close() throws IOException { s.close(); }
        @Override public boolean isClosed() { return s.isClosed(); }
        @Override public boolean isConnected() { return s.isConnected(); }
        @Override public void setSoTimeout(int t) throws java.net.SocketException { s.setSoTimeout(t); }
    }
}
