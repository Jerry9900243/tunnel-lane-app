package tw.tunnellane.app.car;

import android.content.Context;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebChromeClient;
import android.webkit.WebView;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import tw.tunnellane.app.YtWeb;

/**
 * 車機上的 YouTube：上方工具列（← 路況 / 首頁 / 上一頁），中間 m.youtube.com，支援影片全螢幕。
 * 行駛中自動切成「音樂模式」：聲音照播，畫面蓋上大按鈕播放控制；停車後恢復完整畫面。
 */
public class YouTubePanel extends FrameLayout {
    public interface Listener { void onBack(); }

    private static final int BG = 0xFF0F0F0F;
    private final float d;
    private final WebView web;
    private final FrameLayout fullscreen;
    private final LinearLayout overlay;
    private final TextView title, ovTitle;
    private WebChromeClient.CustomViewCallback customCb;
    private boolean moving;

    public YouTubePanel(Context ctx, Listener listener) {
        super(ctx);
        d = getResources().getDisplayMetrics().density;
        setBackgroundColor(BG);

        web = new WebView(ctx);
        YtWeb.configure(web);
        web.setBackgroundColor(BG);
        LinearLayout col = new LinearLayout(ctx);
        col.setOrientation(LinearLayout.VERTICAL);
        LinearLayout bar = new LinearLayout(ctx);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setBackgroundColor(0xFF0B1220);
        bar.setPadding(px(6), px(4), px(6), px(4));
        bar.addView(button("← 路況", 0xFF2563EB, v -> listener.onBack()));
        bar.addView(button("⌂ 首頁", 0xFF1E293B, v -> web.loadUrl(YtWeb.HOME)));
        bar.addView(button("‹ 上一頁", 0xFF1E293B, v -> { if (web.canGoBack()) web.goBack(); }));
        title = new TextView(ctx);
        title.setTextColor(0xFFCBD5E1);
        title.setTextSize(14);
        title.setSingleLine(true);
        title.setPadding(px(8), 0, 0, 0);
        bar.addView(title, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        col.addView(bar, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, px(52)));

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onShowCustomView(View view, CustomViewCallback cb) {
                customCb = cb;
                fullscreen.removeAllViews();
                fullscreen.addView(view, new LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
                TextView exit = button("✕ 縮小", 0xCC1E293B, v -> exitFullscreen());
                LayoutParams lp = new LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, px(48), Gravity.TOP | Gravity.START);
                lp.setMargins(px(8), px(8), 0, 0);
                fullscreen.addView(exit, lp);
                fullscreen.setVisibility(VISIBLE);
            }

            @Override
            public void onHideCustomView() {
                fullscreen.removeAllViews();
                fullscreen.setVisibility(GONE);
                if (customCb != null) customCb.onCustomViewHidden();
                customCb = null;
            }

            @Override
            public void onReceivedTitle(WebView view, String t) {
                String s = t == null ? "" : t.replace(" - YouTube", "");
                title.setText(s);
                ovTitle.setText(s.isEmpty() ? "YouTube" : s);
            }
        });
        col.addView(web, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        addView(col, new LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        fullscreen = new FrameLayout(ctx);
        fullscreen.setBackgroundColor(Color.BLACK);
        fullscreen.setVisibility(GONE);
        addView(fullscreen, new LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        // 行駛中：音樂模式
        overlay = new LinearLayout(ctx);
        overlay.setOrientation(LinearLayout.VERTICAL);
        overlay.setGravity(Gravity.CENTER);
        overlay.setBackgroundColor(0xF20B1220);
        overlay.setPadding(px(20), px(12), px(20), px(12));
        overlay.setClickable(true);
        TextView note = new TextView(ctx);
        note.setText("🎵 行駛中・音樂模式（停下來就會顯示畫面）");
        note.setTextColor(0xFF94A3B8);
        note.setTextSize(14);
        note.setGravity(Gravity.CENTER);
        overlay.addView(note);
        ovTitle = new TextView(ctx);
        ovTitle.setTextColor(Color.WHITE);
        ovTitle.setTextSize(22);
        ovTitle.setGravity(Gravity.CENTER);
        ovTitle.setMaxLines(2);
        ovTitle.setPadding(0, px(10), 0, px(16));
        overlay.addView(ovTitle);
        LinearLayout ctl = new LinearLayout(ctx);
        ctl.setGravity(Gravity.CENTER);
        ctl.addView(bigButton("⏪ 10秒", v -> js("var v=document.querySelector('video');if(v)v.currentTime=Math.max(0,v.currentTime-10)")));
        ctl.addView(bigButton("⏯", v -> js("var v=document.querySelector('video');if(v){v.paused?v.play():v.pause()}")));
        ctl.addView(bigButton("⏩ 10秒", v -> js("var v=document.querySelector('video');if(v)v.currentTime=v.currentTime+10")));
        ctl.addView(bigButton("⏭", v -> js(
                "var b=document.querySelector('button[aria-label*=\"下一部\"],button[aria-label*=\"Next\"],.player-controls-next-button');"
                + "if(b){b.click()}else{var v=document.querySelector('video');if(v)v.currentTime=v.duration-0.5}")));
        overlay.addView(ctl);
        TextView back = button("← 回到路況", 0xFF2563EB, v -> listener.onBack());
        LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, px(52));
        blp.topMargin = px(18);
        overlay.addView(back, blp);
        overlay.setVisibility(GONE);
        addView(overlay, new LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        web.loadUrl(YtWeb.HOME);
    }

    public void setMoving(boolean m) {
        if (m == moving) return;
        moving = m;
        overlay.setVisibility(m ? VISIBLE : GONE);
    }

    /** 車機拖曳 → 捲動 YouTube 頁面（CSS px） */
    public void scroll(float dx, float dy) {
        if (fullscreen.getVisibility() == VISIBLE || moving) return;
        js("window.scrollBy(" + dx + "," + dy + ")");
    }

    private void exitFullscreen() {
        js("if(document.fullscreenElement&&document.exitFullscreen)document.exitFullscreen()");
        postDelayed(() -> {
            if (fullscreen.getVisibility() == VISIBLE && customCb != null) customCb.onCustomViewHidden();
        }, 300);
    }

    private void js(String code) { web.evaluateJavascript("(function(){" + code + "})()", null); }

    public void destroy() {
        try {
            web.stopLoading();
            web.loadUrl("about:blank");
            web.destroy();
        } catch (Exception ignored) { }
    }

    private int px(float dp) { return Math.round(dp * d); }

    private TextView button(String text, int color, OnClickListener l) {
        TextView b = new TextView(getContext());
        b.setText(text);
        b.setTextColor(Color.WHITE);
        b.setTextSize(15);
        b.setGravity(Gravity.CENTER);
        b.setPadding(px(14), 0, px(14), 0);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(color);
        bg.setCornerRadius(px(10));
        b.setBackground(bg);
        b.setOnClickListener(l);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, px(44));
        lp.setMargins(px(3), 0, px(3), 0);
        b.setLayoutParams(lp);
        return b;
    }

    private TextView bigButton(String text, OnClickListener l) {
        TextView b = button(text, 0xFF1E293B, l);
        b.setTextSize(22);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(px(110), px(72));
        lp.setMargins(px(6), 0, px(6), 0);
        b.setLayoutParams(lp);
        return b;
    }
}
