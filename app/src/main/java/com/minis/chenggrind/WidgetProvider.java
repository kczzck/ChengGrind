package com.minis.chenggrind;

import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.Context;
import android.content.Intent;

/**
 * 桌面小组件接收器。
 * 只做三件事：拿实例列表重画、零点自刷新、首个实例创建时排零点闹钟。
 * 真正的数值全部来自前端推来的快照（见 HomeWidget）。
 */
public class WidgetProvider extends AppWidgetProvider {

    @Override
    public void onUpdate(Context c, AppWidgetManager mgr, int[] ids) {
        super.onUpdate(c, mgr, ids);
        HomeWidget.renderAll(c);
        HomeWidget.scheduleTick(c);
    }

    @Override
    public void onReceive(Context c, Intent i) {
        try {
            String a = i == null ? null : i.getAction();
            if (HomeWidget.ACTION_TICK.equals(a)
                    || Intent.ACTION_DATE_CHANGED.equals(a)
                    || Intent.ACTION_TIME_CHANGED.equals(a)
                    || Intent.ACTION_TIMEZONE_CHANGED.equals(a)
                    || Intent.ACTION_MY_PACKAGE_REPLACED.equals(a)
                    || Intent.ACTION_BOOT_COMPLETED.equals(a)) {
                HomeWidget.renderAll(c);
            }
        } catch (Throwable ignored) {
        }
        super.onReceive(c, i);
    }

    @Override
    public void onEnabled(Context c) {
        HomeWidget.renderAll(c);
        HomeWidget.scheduleTick(c);
    }

    @Override
    public void onDisabled(Context c) {
        HomeWidget.cancelTick(c);
    }
}