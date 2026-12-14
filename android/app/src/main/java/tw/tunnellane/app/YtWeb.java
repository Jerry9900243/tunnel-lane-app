package tw.tunnellane.app;

import android.annotation.SuppressLint;
import android.net.Uri;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.webkit.WebSettingsCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import java.util.Collections;

/** YouTube 用 WebView 共用設定（手機登入頁與車機播放共用同一份 Cookie，登入一次即可） */
public final class YtWeb {
    private YtWeb() { }

    public static final String HOME = "https://m.youtube.com/";
    public static final String LOGIN = "https://accounts.google.com/ServiceLogin?service=youtube&uilel=3&passive=true&continue=https%3A%2F%2Fm.youtube.com%2F";

    // 讓 YouTube 以為頁面一直在前景（切回路況畫面時音樂繼續播）
    private static final String KEEP_VISIBLE_JS =
            "try{Object.defineProperty(document,'hidden',{get:function(){return false}});"
            + "Object.defineProperty(document,'visibilityState',{get:function(){return 'visible'}});"
            + "document.addEventListener('visibilitychange',function(e){e.stopImmediatePropagation()},true);}catch(e){}";

    // 畫質：YouTube 依播放器大小自動選畫質，車機畫面小常被選到 360p 而糊。
    // 1) 記住的畫質偏好設成 720p  2) 播放時每幾秒檢查，有 720p 就切到 720p（沒有就選 480p）
    private static final String QUALITY_JS =
            "(function(){try{var n=Date.now();localStorage.setItem('yt-player-quality',JSON.stringify({data:JSON.stringify({quality:720,previousQuality:480}),expiration:n+31536000000,creation:n}));}catch(e){}"
            + "setInterval(function(){try{var p=document.getElementById('movie_player');if(!p||!p.getAvailableQualityLevels)return;"
            + "var l=p.getAvailableQualityLevels()||[];var w=['hd720','large','medium'].filter(function(x){return l.indexOf(x)>=0})[0];"
            + "if(!w||(p.getPlaybackQuality&&p.getPlaybackQuality()===w))return;"
            + "if(p.setPlaybackQualityRange)p.setPlaybackQualityRange(w,w);if(p.setPlaybackQuality)p.setPlaybackQuality(w);}catch(e){}},2500);})();";

    @SuppressLint("SetJavaScriptEnabled")
    public static void configure(WebView w) {
        WebSettings s = w.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        // 用一般 Chrome 的 User-Agent（移除 WebView 標記），Google 登入比較不會被擋
        String ua = WebSettings.getDefaultUserAgent(w.getContext()).replace("; wv", "").replaceAll("Version/\\d+\\.\\d+ ", "");
        s.setUserAgentString(ua);
        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        cm.setAcceptThirdPartyCookies(w, true);
        try {
            if (WebViewFeature.isFeatureSupported(WebViewFeature.REQUESTED_WITH_HEADER_ALLOW_LIST)) {
                WebSettingsCompat.setRequestedWithHeaderOriginAllowList(s, Collections.emptySet());
            }
            if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
                WebViewCompat.addDocumentStartJavaScript(w, KEEP_VISIBLE_JS, Collections.singleton("*"));
                java.util.Set<String> yt = new java.util.HashSet<>(java.util.Arrays.asList("https://m.youtube.com", "https://www.youtube.com"));
                WebViewCompat.addDocumentStartJavaScript(w, QUALITY_JS, yt);
            }
        } catch (Exception ignored) { }
        w.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                String scheme = req.getUrl().getScheme();
                // 擋掉 intent:// 、vnd.youtube:// 等會跳去開 YouTube App 的連結
                return scheme == null || !(scheme.equals("http") || scheme.equals("https"));
            }
        });
    }

    /** 是否已登入 YouTube（看 Cookie） */
    public static boolean loggedIn() {
        String c = CookieManager.getInstance().getCookie("https://m.youtube.com");
        return c != null && (c.contains("SAPISID") || c.contains("LOGIN_INFO") || c.contains("__Secure-3PSID"));
    }

    public static boolean isHttp(Uri u) {
        return u != null && ("http".equals(u.getScheme()) || "https".equals(u.getScheme()));
    }
}
