package tw.tunnellane.app.cam;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Network;

import androidx.annotation.OptIn;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.rtsp.RtspMediaSource;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** 記錄器共用：指令、播放器、設定（手機預覽和車機後鏡頭都用這裡） */
@OptIn(markerClass = UnstableApi.class)
final class CamIo {
    private CamIo() { }

    /** 設定：rear＝哪個鏡頭編號是後鏡頭（-1 未設定）、flip＝左右翻轉、ssid／bssid＝上次連成功的記錄器。不存密碼 */
    static SharedPreferences prefs(Context c) { return c.getApplicationContext().getSharedPreferences("cam", Context.MODE_PRIVATE); }

    static String http(Network net, String host, String path) {
        try {
            HttpURLConnection c = (HttpURLConnection) net.openConnection(new URL("http://" + host + path));
            c.setConnectTimeout(2500); c.setReadTimeout(4000);
            try (InputStream is = c.getInputStream()) {
                ByteArrayOutputStream o = new ByteArrayOutputStream(); byte[] b = new byte[4096]; int n;
                while ((n = is.read(b)) > 0 && o.size() < 200000) o.write(b, 0, n);
                return o.toString("UTF-8");
            } finally { c.disconnect(); }
        } catch (Exception e) { return "失敗（" + e.getClass().getSimpleName() + " " + e.getMessage() + "）"; }
    }

    /** 從回應裡找某個指令的值 */
    static String value(String xml, String cmd) {
        Matcher m = Pattern.compile("<Cmd>" + cmd + "</Cmd>\\s*<Status>(-?\\d+)</Status>").matcher(xml == null ? "" : xml);
        return m.find() ? m.group(1) : null;
    }

    /** 低延遲、不出聲的即時畫面播放器（還沒開始播，畫面輸出和監聽由呼叫的人接） */
    static ExoPlayer player(Context ctx, Network net, String host, boolean udp) {
        ExoPlayer p = new ExoPlayer.Builder(ctx)
            .setLoadControl(new DefaultLoadControl.Builder().setBufferDurationsMs(500, 5000, 120, 200).setPrioritizeTimeOverSizeThresholds(true).build()).build();
        p.setTrackSelectionParameters(p.getTrackSelectionParameters().buildUpon().setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, true).build()); // 不要聲音，也不搶音樂
        p.setMediaSource(new RtspMediaSource.Factory().setSocketFactory(new RtspNameFix(net.getSocketFactory())).setForceUseRtpTcp(!udp).setTimeoutMs(6000)
            .createMediaSource(MediaItem.fromUri("rtsp://" + host + "/xxx.mov")));
        p.setPlayWhenReady(true);
        return p;
    }

    /** 訊號卡過之後會積一段舊畫面：積越多追越快，幾秒內回到即時 */
    static float speedFor(long buffered) { return buffered > 1500 ? 2f : buffered > 900 ? 1.5f : buffered > 500 ? 1.15f : 1f; }
    static void catchUp(ExoPlayer p) {
        float want = speedFor(p.getTotalBufferedDuration());
        if (p.getPlaybackParameters().speed != want) p.setPlaybackSpeed(want);
    }
}
