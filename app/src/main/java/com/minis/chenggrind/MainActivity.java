package com.minis.chenggrind;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

public class MainActivity extends Activity {

    private static final int REQ_FILE = 1001;
    private WebView web;
    private ValueCallback<Uri[]> fileCallback;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        requestWindowFeature(android.view.Window.FEATURE_NO_TITLE);
        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#0E1526"));
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(true);
        s.setTextZoom(100);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setUseWideViewPort(false);
        s.setLoadWithOverviewMode(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        web.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageFinished(WebView view, String url) {
                int top = 0, bottom = 0;
                try {
                    android.view.WindowInsets ins = view.getRootWindowInsets();
                    if (ins != null) {
                        if (android.os.Build.VERSION.SDK_INT >= 30) {
                            android.graphics.Insets bars = ins.getInsets(
                                    android.view.WindowInsets.Type.systemBars());
                            top = bars.top;
                            bottom = bars.bottom;
                        } else {
                            top = ins.getSystemWindowInsetTop();
                            bottom = ins.getSystemWindowInsetBottom();
                        }
                    }
                } catch (Throwable ignored) {
                }
                if (top <= 0) {
                    int id = getResources().getIdentifier("status_bar_height", "dimen", "android");
                    if (id > 0) top = getResources().getDimensionPixelSize(id);
                }
                view.evaluateJavascript(
                        "window.__SAFE_TOP='" + top + "px';window.__SAFE_BOTTOM='" + bottom + "px';", null);
            }
        });
        // 关键：没有 WebChromeClient 时，alert/confirm 和 <input type=file> 全部无效
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb,
                                             FileChooserParams params) {
                fileCallback = cb;
                try {
                    Intent i = params.createIntent();
                    i.addCategory(Intent.CATEGORY_OPENABLE);
                    startActivityForResult(i, REQ_FILE);
                    return true;
                } catch (Exception e) {
                    fileCallback = null;
                    return false;
                }
            }
        });
        web.addJavascriptInterface(new Store(this), "NativeStore");
        web.addJavascriptInterface(new Bars(this), "NativeUI");
        if (android.os.Build.VERSION.SDK_INT >= 19) {
            WebView.setWebContentsDebuggingEnabled(true);
        }
        try {
            web.clearCache(true);
        } catch (Throwable ignored) {
        }
        web.loadUrl("file:///android_asset/index.html?v=1.0.11");
        probeIcon();
        setContentView(web, new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        hideSystemBars();
    }

    /** 自检：确认自定义图标资源能被解析 */
    private void probeIcon() {
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    android.graphics.drawable.Drawable d =
                            getPackageManager().getApplicationIcon(getPackageName());
                    int w = d.getIntrinsicWidth(), h = d.getIntrinsicHeight();
                    android.graphics.Bitmap bmp = android.graphics.Bitmap.createBitmap(
                            Math.max(w, 1), Math.max(h, 1), android.graphics.Bitmap.Config.ARGB_8888);
                    android.graphics.Canvas c = new android.graphics.Canvas(bmp);
                    d.setBounds(0, 0, bmp.getWidth(), bmp.getHeight());
                    d.draw(c);
                    java.io.FileOutputStream out = new java.io.FileOutputStream(
                            new java.io.File(getFilesDir(), "icon_check.png"));
                    bmp.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, out);
                    out.close();
                    android.util.Log.i("ChengGrind", "icon ok " + w + "x" + h + " cls=" + d.getClass().getName());
                } catch (Throwable t) {
                    android.util.Log.i("ChengGrind", "icon fail: " + t);
                }
            }
        }).start();
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        if (req == REQ_FILE) {
            if (fileCallback != null) {
                Uri[] out = null;
                if (res == RESULT_OK && data != null && data.getData() != null) {
                    out = new Uri[]{data.getData()};
                }
                fileCallback.onReceiveValue(out);
                fileCallback = null;
            }
            return;
        }
        super.onActivityResult(req, res, data);
    }

    private void hideSystemBars() {
        View decor = getWindow().getDecorView();
        decor.setSystemUiVisibility(View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN);
        getWindow().setStatusBarColor(Color.parseColor("#0E1526"));
        getWindow().setNavigationBarColor(Color.parseColor("#0B1220"));
    }

    @Override
    public void onBackPressed() {
        if (web != null && web.canGoBack()) {
            web.goBack();
            return;
        }
        super.onBackPressed();
    }

    /** 主题切换时同步状态栏/导航栏颜色 */
    public static class Bars {
        private final android.app.Activity act;

        Bars(android.app.Activity a) { this.act = a; }

        @android.webkit.JavascriptInterface
        public void setBars(final String statusHex, final String navHex) {
            act.runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        act.getWindow().setStatusBarColor(android.graphics.Color.parseColor(statusHex));
                        act.getWindow().setNavigationBarColor(android.graphics.Color.parseColor(navHex));
                    } catch (Throwable ignored) {
                    }
                }
            });
        }

        /** 退出 App（深夜弹窗「睡了」） */
        @android.webkit.JavascriptInterface
        public void exitApp() {
            act.runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        act.finish();
                    } catch (Throwable ignored) {
                    }
                }
            });
        }
    }

    /** 原生文件存储：WebView 的 localStorage 在部分机型上不可靠 */
    public static class Store {
        private final android.content.Context ctx;

        Store(android.content.Context c) { this.ctx = c; }

        @android.webkit.JavascriptInterface
        public String load(String key) {
            java.io.File f = new java.io.File(ctx.getFilesDir(), "store_" + key + ".json");
            if (!f.exists()) return "";
            try {
                java.io.FileInputStream in = new java.io.FileInputStream(f);
                byte[] buf = new byte[(int) f.length()];
                int n = in.read(buf);
                in.close();
                return new String(buf, 0, Math.max(n, 0), "UTF-8");
            } catch (Exception e) {
                return "";
            }
        }

        @android.webkit.JavascriptInterface
        public boolean save(String key, String data) {
            java.io.File f = new java.io.File(ctx.getFilesDir(), "store_" + key + ".json");
            java.io.File tmp = new java.io.File(ctx.getFilesDir(), "store_" + key + ".tmp");
            try {
                java.io.FileOutputStream out = new java.io.FileOutputStream(tmp);
                out.write(data.getBytes("UTF-8"));
                out.flush();
                out.getFD().sync();
                out.close();
                if (f.exists()) f.delete();
                boolean ok = tmp.renameTo(f);
                return ok;
            } catch (Exception e) {
                return false;
            }
        }
    }
}
