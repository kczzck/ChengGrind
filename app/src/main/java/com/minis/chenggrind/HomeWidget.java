package com.minis.chenggrind;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.widget.RemoteViews;

import java.util.Calendar;

/**
 * 桌面小组件（4x2）的数据与渲染。
 *
 * 数据只有一份快照，存在 SharedPreferences("cg_widget")：
 *   day  yyyy-MM-dd（前端本地日期） / done 今日已做 / goal 每日目标 / due 待复习 / ts 写入时间
 *
 * 由两处驱动：
 *   1) 前端 NativeUI.widget(day, done, goal, due) —— 每次作答/回前台推一次；
 *   2) 小组件自身（零点广播、日期变化、点击刷新）—— 只重画快照，不猜数据。
 *
 * 渲染必须只用 RemoteViews 支持的控件（LinearLayout / TextView / ProgressBar），
 * 布局 res/layout/cg_widget.xml 已被 aapt2 编译成二进制 XML。
 */
public final class HomeWidget {

    static final String PREFS = "cg_widget";
    static final String K_DAY = "day";
    static final String K_DONE = "done";
    static final String K_GOAL = "goal";
    static final String K_DUE = "due";
    static final String K_TS = "ts";

    /** 点小组件后交给前端的路由（home / due），由 MainActivity 转 window.__widgetRoute() */
    static final String EXTRA_ROUTE = "cg_route";
    /** 零点/日期变化的自我刷新广播 */
    static final String ACTION_TICK = "com.minis.chenggrind.WIDGET_TICK";

    private HomeWidget() {}

    /* ---------------- 数据 ---------------- */

    static SharedPreferences sp(Context c) {
        return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /** 前端推数据：写快照 + 立刻重画所有实例。返回一句话状态，方便前端 toast/日志。 */
    static String push(Context c, String day, int done, int goal, int due) {
        String d = (day == null) ? "" : day.trim();
        if (d.length() > 10) d = d.substring(0, 10);
        if (d.length() == 0) d = today();
        if (goal < 0) goal = 0;
        if (goal > 9999) goal = 9999;
        if (done < 0) done = 0;
        if (done > 99999) done = 99999;
        if (due < 0) due = 0;
        if (due > 99999) due = 99999;
        try {
            sp(c).edit()
                    .putString(K_DAY, d)
                    .putInt(K_DONE, done)
                    .putInt(K_GOAL, goal)
                    .putInt(K_DUE, due)
                    .putLong(K_TS, System.currentTimeMillis())
                    .apply();
        } catch (Throwable t) {
            return "save_failed";
        }
        int n = renderAll(c);
        return "ok:" + d + ":" + done + "/" + goal + ":" + due + ":w" + n;
    }

    /** 返回当前快照的 JSON（前端可用来判断是否需要重推） */
    static String stateJson(Context c) {
        SharedPreferences p = sp(c);
        String day = p.getString(K_DAY, "");
        int done = p.getInt(K_DONE, 0);
        int goal = p.getInt(K_GOAL, 50);
        int due = p.getInt(K_DUE, 0);
        int n = 0;
        try {
            n = AppWidgetManager.getInstance(c)
                    .getAppWidgetIds(new ComponentName(c, WidgetProvider.class)).length;
        } catch (Throwable ignored) {
        }
        return "{\"supported\":" + (pinSupported(c) ? "true" : "false")
                + ",\"instances\":" + n
                + ",\"day\":\"" + esc(day) + "\""
                + ",\"done\":" + done + ",\"goal\":" + goal + ",\"due\":" + due
                + ",\"ts\":" + p.getLong(K_TS, 0) + "}";
    }

    private static String esc(String s) {
        if (s == null) return "";
        StringBuilder b = new StringBuilder();
        for (int i = 0; i < s.length(); i++) {
            char ch = s.charAt(i);
            if (ch == '"' || ch == '\\') b.append('\\').append(ch);
            else if (ch < 0x20) b.append(' ');
            else b.append(ch);
        }
        return b.toString();
    }

    /* ---------------- 渲染 ---------------- */

    /** 重画所有实例，返回实例数量 */
    static int renderAll(Context c) {
        int n = 0;
        try {
            AppWidgetManager mgr = AppWidgetManager.getInstance(c);
            ComponentName cn = new ComponentName(c, WidgetProvider.class);
            int[] ids = mgr.getAppWidgetIds(cn);
            if (ids == null || ids.length == 0) return 0;
            for (int id : ids) {
                try {
                    mgr.updateAppWidget(id, build(c, id));
                    n++;
                } catch (Throwable ignored) {
                }
            }
        } catch (Throwable ignored) {
        }
        return n;
    }

    static RemoteViews build(Context c, int appWidgetId) {
        SharedPreferences p = sp(c);
        String today = today();
        String day = p.getString(K_DAY, "");
        boolean fresh = !today.equals("") && today.equals(day);
        int done = p.getInt(K_DONE, 0);
        int goal = p.getInt(K_GOAL, 50);
        int due = p.getInt(K_DUE, 0);
        if (goal <= 0) goal = 1;

        int pct = fresh ? (int) Math.round(done * 100.0 / goal) : 0;
        if (pct < 0) pct = 0;
        if (pct > 100) pct = 100;

        RemoteViews v = new RemoteViews(c.getPackageName(), R.layout.cg_widget);
        v.setTextViewText(R.id.cg_title, "ChengGrind");
        v.setTextViewText(R.id.cg_day, dayLabel(fresh ? today : day, fresh));
        v.setTextViewText(R.id.cg_done, String.valueOf(done));
        v.setTextViewText(R.id.cg_goal, "/ " + goal + " 题");
        if (fresh && done >= goal) {
            v.setTextViewText(R.id.cg_pct, "达标 ✓");
        } else {
            v.setTextViewText(R.id.cg_pct, pct + "%");
        }
        v.setProgressBar(R.id.cg_bar, 100, pct, false);

        String line;
        if (fresh) {
            line = due > 0 ? ("待复习 " + due + " 题 · 点一下开练")
                           : "没有待复习 · 点一下继续刷";
        } else {
            line = "待更新 · 点一下打开 ChengGrind";
            if (due > 0) line = "待复习 " + due + " 题 · 点一下开练";
        }
        v.setTextViewText(R.id.cg_due, line);

        Intent i = new Intent(c, MainActivity.class);
        i.setAction(Intent.ACTION_MAIN);
        i.addCategory(Intent.CATEGORY_LAUNCHER);
        i.putExtra(EXTRA_ROUTE, (fresh && due > 0) ? "due" : "home");
        i.putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId);
        i.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        try {
            PendingIntent pi = PendingIntent.getActivity(c, 2000 + appWidgetId, i, flags);
            v.setOnClickPendingIntent(R.id.cg_root, pi);
        } catch (Throwable ignored) {
        }
        return v;
    }

    /* ---------------- 固定到桌面 ---------------- */

    static boolean pinSupported(Context c) {
        try {
            if (Build.VERSION.SDK_INT < 26) return false;
            return AppWidgetManager.getInstance(c).isRequestPinAppWidgetSupported();
        } catch (Throwable t) {
            return false;
        }
    }

    /** 拉系统「添加到桌面」确认框。返回 requested / unsupported / denied / error:* */
    static String pin(final Context c) {
        try {
            if (Build.VERSION.SDK_INT < 26) return "unsupported";
            if (!pinSupported(c)) return "unsupported";
            renderAll(c);
            final ComponentName cn = new ComponentName(c, WidgetProvider.class);
            if (android.os.Looper.myLooper() == android.os.Looper.getMainLooper()) {
                boolean ok = AppWidgetManager.getInstance(c).requestPinAppWidget(cn, null, null);
                return ok ? "requested" : "denied";
            }
            // JS 桥线程：确认框必须在主线程拉起，乐观返回 requested
            new android.os.Handler(android.os.Looper.getMainLooper()).post(new Runnable() {
                @Override
                public void run() {
                    try {
                        AppWidgetManager.getInstance(c).requestPinAppWidget(cn, null, null);
                    } catch (Throwable ignored) {
                    }
                }
            });
            return "requested";
        } catch (Throwable t) {
            return "error:" + t.getClass().getSimpleName();
        }
    }

    /* ---------------- 零点自刷新 ---------------- */

    /** 约每天 0:03 自画一次（次日快照会显示「待更新」，不会假装数据是今天的） */
    static void scheduleTick(Context c) {
        try {
            AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
            if (am == null) return;
            Intent i = new Intent(c, WidgetProvider.class);
            i.setAction(ACTION_TICK);
            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
            PendingIntent pi = PendingIntent.getBroadcast(c, 3001, i, flags);
            if (Build.VERSION.SDK_INT >= 23) {
                am.setInexactRepeating(AlarmManager.RTC, nextMidnight(), AlarmManager.INTERVAL_DAY, pi);
            } else {
                am.setRepeating(AlarmManager.RTC, nextMidnight(), AlarmManager.INTERVAL_DAY, pi);
            }
        } catch (Throwable ignored) {
        }
    }

    static void cancelTick(Context c) {
        try {
            AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
            if (am == null) return;
            Intent i = new Intent(c, WidgetProvider.class);
            i.setAction(ACTION_TICK);
            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
            PendingIntent pi = PendingIntent.getBroadcast(c, 3001, i, flags);
            am.cancel(pi);
            pi.cancel();
        } catch (Throwable ignored) {
        }
    }

    private static long nextMidnight() {
        Calendar cal = Calendar.getInstance();
        cal.add(Calendar.DAY_OF_YEAR, 1);
        cal.set(Calendar.HOUR_OF_DAY, 0);
        cal.set(Calendar.MINUTE, 3);
        cal.set(Calendar.SECOND, 0);
        cal.set(Calendar.MILLISECOND, 0);
        long t = cal.getTimeInMillis();
        long now = System.currentTimeMillis();
        return t > now ? t : now + 60000L;
    }

    /* ---------------- 日期 ---------------- */

    static String today() {
        Calendar cal = Calendar.getInstance();
        return ymd(cal);
    }

    private static String ymd(Calendar cal) {
        int m = cal.get(Calendar.MONTH) + 1;
        int d = cal.get(Calendar.DAY_OF_MONTH);
        return cal.get(Calendar.YEAR) + "-" + (m < 10 ? "0" : "") + m + "-" + (d < 10 ? "0" : "") + d;
    }

    private static final String[] WEEK = {"周日", "周一", "周二", "周三", "周四", "周五", "周六"};

    /** "2026-12-15" -> "12/15 周二"；今天则 "今天 · 周二"；解析失败退化成今天 */
    static String dayLabel(String day, boolean fresh) {
        Calendar cal = Calendar.getInstance();
        int mo = cal.get(Calendar.MONTH) + 1, dd = cal.get(Calendar.DAY_OF_MONTH);
        int wd = cal.get(Calendar.DAY_OF_WEEK) - 1;
        if (day != null && day.length() >= 10) {
            try {
                String[] p = day.substring(0, 10).split("-");
                int y = Integer.parseInt(p[0]), m = Integer.parseInt(p[1]), d = Integer.parseInt(p[2]);
                Calendar c2 = Calendar.getInstance();
                c2.set(Calendar.YEAR, y);
                c2.set(Calendar.MONTH, m - 1);
                c2.set(Calendar.DAY_OF_MONTH, d);
                mo = m;
                dd = d;
                wd = c2.get(Calendar.DAY_OF_WEEK) - 1;
            } catch (Throwable ignored) {
            }
        }
        String date = (mo < 10 ? "" : "") + mo + "/" + dd;
        return (fresh ? "今天 · " : "") + date + " " + WEEK[Math.max(0, Math.min(6, wd))];
    }
}