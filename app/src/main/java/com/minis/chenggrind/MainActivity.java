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
    private long lastBack = 0;
    /** 桌面小组件点进来的路由（home / due），等页面加载完交给前端 window.__widgetRoute() */
    private String pendingRoute = "";

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        requestWindowFeature(android.view.Window.FEATURE_NO_TITLE);
        // 键盘弹出时不缩放、不平移窗口（ADJUST_NOTHING），键盘高度由 inset 回调告诉前端，只抬输入栏
        getWindow().setSoftInputMode(android.view.WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING);
        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#0E1526"));
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(true);
        s.setAllowFileAccessFromFileURLs(true);
        s.setAllowUniversalAccessFromFileURLs(true);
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
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                if (url != null && (url.startsWith("http://") || url.startsWith("https://"))) {
                    try {
                        Intent i = new Intent(Intent.ACTION_VIEW, android.net.Uri.parse(url));
                        view.getContext().startActivity(i);
                        return true;
                    } catch (Throwable ignored) {
                    }
                }
                return false;
            }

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
                float density = getResources().getDisplayMetrics().density;
                int topCss = Math.round(top / density);
                int bottomCss = Math.round(bottom / density);
                view.evaluateJavascript(
                        "window.__SAFE_TOP='" + topCss + "px';window.__SAFE_BOTTOM='" + bottomCss + "px';if(window.applyInsets)applyInsets();", null);
                flushRoute();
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
        // 把输入法高度（CSS px）推给前端：只抬输入栏，底栏留在原位被键盘盖住
        if (android.os.Build.VERSION.SDK_INT >= 20) {
            web.setOnApplyWindowInsetsListener(new android.view.View.OnApplyWindowInsetsListener() {
                @Override
                public android.view.WindowInsets onApplyWindowInsets(android.view.View v, android.view.WindowInsets ins) {
                    int ime = 0;
                    try {
                        if (android.os.Build.VERSION.SDK_INT >= 30) {
                            ime = ins.getInsets(android.view.WindowInsets.Type.ime()).bottom;
                        } else {
                            ime = ins.getSystemWindowInsetBottom();
                        }
                    } catch (Throwable ignored) {
                    }
                    float d = getResources().getDisplayMetrics().density;
                    int css = Math.round(ime / d);
                    int top = 0;
                    try {
                        if (android.os.Build.VERSION.SDK_INT >= 30) {
                            top = ins.getInsets(android.view.WindowInsets.Type.systemBars()).top;
                        } else {
                            top = ins.getSystemWindowInsetTop();
                        }
                    } catch (Throwable ignored) {
                    }
                    int topCss = Math.round(top / d);
                    int bottom = 0;
                    try {
                        if (android.os.Build.VERSION.SDK_INT >= 30) {
                            bottom = ins.getInsets(android.view.WindowInsets.Type.systemBars()).bottom;
                        } else {
                            bottom = ins.getSystemWindowInsetBottom();
                            if (ime > 0 && bottom > ime) bottom -= ime;
                        }
                    } catch (Throwable ignored) {
                    }
                    int bottomCss = Math.round(bottom / d);
                    web.evaluateJavascript("window.__SAFE_TOP='" + topCss + "px';window.__SAFE_BOTTOM='" + bottomCss + "px';window.__KB=" + css +
                        ";if(window.applyInsets)applyInsets();if(window.syncKbd)syncKbd();", null);
                    return ins;
                }
            });
        }
        web.addJavascriptInterface(new Store(this), "NativeStore");
        web.addJavascriptInterface(new Bars(this), "NativeUI");
        pendingRoute = routeOf(getIntent());
        if (android.os.Build.VERSION.SDK_INT >= 19
                && (getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
            WebView.setWebContentsDebuggingEnabled(true);
        }
        try {
            web.clearCache(true);
        } catch (Throwable ignored) {
        }
        web.loadUrl("file:///android_asset/index.html?v=2.4.9");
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
                    if (new java.io.File(getFilesDir(), "icon_check.png").exists()) return;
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
        if (web == null) { super.onBackPressed(); return; }
        // 交回前端：先关弹层 → 回上一级页面 → 首页双击退出（前端返回 "true" 表示已处理）
        try {
            web.evaluateJavascript(
                    "(function(){try{return window.__onBack?String(window.__onBack()):'nojs';}catch(e){return 'err';}})()",
                    new ValueCallback<String>() {
                        @Override public void onReceiveValue(String v) {
                            if (v != null && v.indexOf("true") >= 0) return;
                            long now = System.currentTimeMillis();
                            if (now - lastBack < 2000) { finish(); return; }
                            lastBack = now;
                            web.evaluateJavascript("window.__toast?window.__toast('再按一次退出'):null", null);
                        }
                    });
        } catch (Throwable t) {
            super.onBackPressed();
        }
    }

    @Override
    protected void onPause() {
        // 退到后台前把防抖中的作答记录落盘
        try { if (web != null) web.evaluateJavascript("window.flushSave&&window.flushSave()", null); } catch (Throwable ignored) {}
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        // 回到前台时用已有快照重画一次小组件（真数据由前端 NativeUI.widget() 推）
        try { HomeWidget.renderAll(this); } catch (Throwable ignored) {}
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        pendingRoute = routeOf(intent);
        if (pendingRoute.length() > 0) flushRoute();
    }

    /** 从启动 Intent 里取桌面小组件的路由 */
    private String routeOf(Intent i) {
        try {
            if (i == null) return "";
            String r = i.getStringExtra(HomeWidget.EXTRA_ROUTE);
            if (r == null) return "";
            r = r.trim();
            if (r.length() == 0 || r.length() > 24) return "";
            for (int k = 0; k < r.length(); k++) {
                char ch = r.charAt(k);
                if (!((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9'))) return "";
            }
            return r;
        } catch (Throwable t) {
            return "";
        }
    }

    /** 把待处理路由推给前端；前端没实现 window.__widgetRoute 就静默丢弃 */
    private void flushRoute() {
        if (web == null || pendingRoute.length() == 0) return;
        try {
            web.evaluateJavascript("(function(){try{if(window.__widgetRoute)return String(window.__widgetRoute('"
                    + pendingRoute + "'));return 'nojs';}catch(e){return 'err';}})()", null);
        } catch (Throwable ignored) {
        }
    }

    /** 给 NativeUI.takeRoute() 用：取一次就消费掉 */
    String takeRoute() {
        String r = pendingRoute;
        pendingRoute = "";
        return r;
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

        /** 打开外部链接（关于页的 GitHub） */
        @android.webkit.JavascriptInterface
        public void openUrl(final String url) {
            act.runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        Intent i = new Intent(Intent.ACTION_VIEW, android.net.Uri.parse(url));
                        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        act.startActivity(i);
                    } catch (Throwable ignored) {
                    }
                }
            });
        }

        /** AI 导入后把标准 JSON 备份到「下载/ChengGrind/」，返回落盘位置描述 */
        @android.webkit.JavascriptInterface
        public String saveToDownload(String fileName, String content) {
            try {
                byte[] bytes = content.getBytes("UTF-8");
                if (android.os.Build.VERSION.SDK_INT >= 29) {
                    android.content.ContentValues cv = new android.content.ContentValues();
                    cv.put(android.provider.MediaStore.MediaColumns.DISPLAY_NAME, fileName);
                    cv.put(android.provider.MediaStore.MediaColumns.MIME_TYPE, "application/json");
                    cv.put(android.provider.MediaStore.MediaColumns.RELATIVE_PATH,
                            android.os.Environment.DIRECTORY_DOWNLOADS + "/ChengGrind");
                    android.net.Uri uri = act.getContentResolver()
                            .insert(android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
                    if (uri == null) return "";
                    java.io.OutputStream os = act.getContentResolver().openOutputStream(uri);
                    if (os == null) return "";
                    os.write(bytes);
                    os.flush();
                    os.close();
                    return "下载/ChengGrind/" + fileName;
                }
                java.io.File dir = new java.io.File(
                        android.os.Environment.getExternalStoragePublicDirectory(
                                android.os.Environment.DIRECTORY_DOWNLOADS), "ChengGrind");
                if (!dir.exists() && !dir.mkdirs()) return "";
                java.io.File f = new java.io.File(dir, fileName);
                java.io.FileOutputStream out = new java.io.FileOutputStream(f);
                out.write(bytes);
                out.flush();
                out.close();
                return f.getAbsolutePath();
            } catch (Throwable t) {
                return "";
            }
        }

        /**
         * 桌面小组件数据推送（前端每次作答/回前台调一次）。
         * day 用前端本地日期 yyyy-MM-dd（todayStr()），done 今日已做，goal 每日目标，due 待复习数。
         * 返回 "ok:<day>:<done>/<goal>:<due>:w<实例数>"，没装小组件时 w0 也是正常结果。
         */
        @android.webkit.JavascriptInterface
        public String widget(final String day, final int done, final int goal, final int due) {
            try {
                return HomeWidget.push(act, day, done, goal, due);
            } catch (Throwable t) {
                return "error:" + t.getClass().getSimpleName();
            }
        }

        /** 一键固定到桌面：拉系统确认框。返回 pinned / unsupported / denied */
        @android.webkit.JavascriptInterface
        public String pinWidget() {
            try {
                return HomeWidget.pin(act);
            } catch (Throwable t) {
                return "error:" + t.getClass().getSimpleName();
            }
        }

        /** 当前小组件快照（JSON），前端可用来判断是否需要重推 */
        @android.webkit.JavascriptInterface
        public String widgetState() {
            try {
                return HomeWidget.stateJson(act);
            } catch (Throwable t) {
                return "{}";
            }
        }

        /** 桌面小组件点进来时带的路由："due"（有到期题）/ "home"；取一次就清空 */
        @android.webkit.JavascriptInterface
        public String takeRoute() {
            try {
                if (act instanceof MainActivity) return ((MainActivity) act).takeRoute();
                return "";
            } catch (Throwable t) {
                return "";
            }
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

        /** 删除某个存储文件（清理旧快照用） */
        @android.webkit.JavascriptInterface
        public boolean remove(String key) {
            java.io.File f = new java.io.File(ctx.getFilesDir(), "store_" + key + ".json");
            java.io.File tmp = new java.io.File(ctx.getFilesDir(), "store_" + key + ".tmp");
            boolean ok = true;
            try { if (f.exists()) ok = f.delete(); } catch (Throwable t) { ok = false; }
            try { if (tmp.exists()) tmp.delete(); } catch (Throwable ignored) {}
            return ok;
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
