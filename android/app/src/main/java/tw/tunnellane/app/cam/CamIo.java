package tw.tunnellane.app.cam;

import android.content.Context;
import android.content.SharedPreferences;
import android.media.MediaCodecInfo;
import android.media.MediaFormat;
import android.net.Network;
import android.os.Build;
import android.os.SystemClock;

import androidx.annotation.OptIn;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.Player;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.mediacodec.MediaCodecAdapter;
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
        ExoPlayer p = new ExoPlayer.Builder(ctx, fastDecode(ctx))
            .setLoadControl(new DefaultLoadControl.Builder().setBufferDurationsMs(1000, 5000, 200, 250).setPrioritizeTimeOverSizeThresholds(true).build()).build();
        p.setTrackSelectionParameters(p.getTrackSelectionParameters().buildUpon().setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, true).build()); // 不要聲音，也不搶音樂
        p.setMediaSource(new RtspMediaSource.Factory().setSocketFactory(new RtspNameFix(net.getSocketFactory())).setForceUseRtpTcp(!udp).setTimeoutMs(4000)
            .createMediaSource(MediaItem.fromUri("rtsp://" + host + "/xxx.mov")));
        final LivePace pace = new LivePace();
        PACE.put(p, pace);
        p.addListener(new Player.Listener() {
            private boolean was;
            @Override public void onPlaybackStateChanged(int s) {
                if (s == Player.STATE_BUFFERING && was) pace.dip(SystemClock.elapsedRealtime());
                was = s == Player.STATE_READY;
            }
        });
        p.setPlayWhenReady(true);
        return p;
    }

    private static final java.util.WeakHashMap<ExoPlayer, LivePace> PACE = new java.util.WeakHashMap<>();   // 只在主執行緒用
    /** 每 0.2 秒呼叫一次：多出來的緩衝用稍快的速度追掉，保持貼近即時 */
    static void catchUp(ExoPlayer p) {
        LivePace c = PACE.get(p);
        if (c == null || p.getPlaybackState() != Player.STATE_READY) return;
        float want = c.feed(p.getTotalBufferedDuration(), SystemClock.elapsedRealtime());
        if (p.getPlaybackParameters().speed != want) p.setPlaybackSpeed(want);
    }
    static void frame(ExoPlayer p) { LivePace c = PACE.get(p); if (c != null) c.frame(SystemClock.elapsedRealtime()); }
    static String pace(ExoPlayer p) { LivePace c = PACE.get(p); if (c == null) return "";
        androidx.media3.exoplayer.DecoderCounters d = p.getVideoDecoderCounters();
        androidx.media3.common.Format f = p.getVideoFormat();
        return c.summary() + (d == null ? "" : "、丟掉 " + d.droppedBufferCount + " 格") + (f == null ? "" : "、" + f.width + "×" + f.height);
    }

    /** 解碼器支援的話用低延遲模式：解完一格就馬上給，不先囤幾格 */
    private static DefaultRenderersFactory fastDecode(Context ctx) {
        return new DefaultRenderersFactory(ctx) {
            @Override protected MediaCodecAdapter.Factory getCodecAdapterFactory() {
                MediaCodecAdapter.Factory f = super.getCodecAdapterFactory();
                return conf -> {
                    try {
                        if (Build.VERSION.SDK_INT >= 30 && conf.codecInfo.capabilities != null
                            && conf.codecInfo.capabilities.isFeatureSupported(MediaCodecInfo.CodecCapabilities.FEATURE_LowLatency)) conf.mediaFormat.setInteger(MediaFormat.KEY_LOW_LATENCY, 1);
                    } catch (Exception ignored) { }
                    return f.createAdapter(conf);
                };
            }
        };
    }
}
