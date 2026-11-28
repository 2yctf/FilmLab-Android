package com.dsh.filmlab;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

/**
 * Native dark crash page: scrollable full stack + always-visible copy button.
 * No WebView, no AndroidX, no network; safe even when the renderer is dead.
 */
public final class ErrorScreen {
    private ErrorScreen() {
    }

    public static View create(Context context, String title, String report,
                              Runnable retry, Runnable close) {
        int bg = Color.rgb(11, 10, 9);
        int gold = Color.rgb(200, 164, 106);
        int text = Color.rgb(232, 225, 213);
        int muted = Color.rgb(154, 146, 133);

        FrameLayout page = new FrameLayout(context);
        page.setBackgroundColor(bg);

        ScrollView scroll = new ScrollView(context);
        scroll.setFillViewport(true);
        scroll.setVerticalScrollBarEnabled(true);
        scroll.setBackgroundColor(bg);

        LinearLayout col = new LinearLayout(context);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setPadding(dp(context, 18), dp(context, 22), dp(context, 18), dp(context, 110));

        TextView titleView = new TextView(context);
        titleView.setText(title);
        titleView.setTextColor(gold);
        titleView.setTextSize(20);
        titleView.setTypeface(Typeface.DEFAULT_BOLD);
        titleView.setGravity(Gravity.START);
        col.addView(titleView, matchWrap());

        TextView hint = new TextView(context);
        hint.setText("FilmLab 没有黑屏退出。请截图或点下方“复制报错信息”发给开发者。");
        hint.setTextColor(muted);
        hint.setTextSize(12);
        hint.setPadding(0, dp(context, 8), 0, dp(context, 12));
        col.addView(hint, matchWrap());

        TextView body = new TextView(context);
        body.setText(report);
        body.setTextColor(text);
        body.setTextSize(11);
        body.setTypeface(Typeface.MONOSPACE);
        body.setTextIsSelectable(true);
        body.setHorizontallyScrolling(false);
        body.setLineSpacing(dp(context, 2), 1.0f);
        col.addView(body, matchWrap());

        scroll.addView(col, new ScrollView.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT));
        page.addView(scroll, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));

        LinearLayout bar = new LinearLayout(context);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setPadding(dp(context, 12), dp(context, 10), dp(context, 12), dp(context, 12));
        GradientDrawable barBg = new GradientDrawable();
        barBg.setColor(Color.argb(238, 11, 10, 9));
        barBg.setStroke(dp(context, 1), Color.rgb(54, 47, 37));
        bar.setBackground(barBg);

        Button copy = button(context, "复制报错信息", gold, Color.rgb(28, 24, 19));
        copy.setOnClickListener(v -> {
            try {
                ClipboardManager cm = (ClipboardManager) context.getSystemService(Context.CLIPBOARD_SERVICE);
                if (cm != null) {
                    cm.setPrimaryClip(ClipData.newPlainText("FilmLab crash report", report));
                    Toast.makeText(context, "报错信息已复制", Toast.LENGTH_SHORT).show();
                }
            } catch (Throwable t) {
                Toast.makeText(context, "复制失败: " + t.getClass().getSimpleName(), Toast.LENGTH_SHORT).show();
            }
        });
        bar.addView(copy, weightWrap(1));

        if (retry != null) {
            Button retryButton = button(context, "重试", text, Color.rgb(34, 30, 24));
            retryButton.setOnClickListener(v -> {
                try {
                    retry.run();
                } catch (Throwable ignored) {
                }
            });
            bar.addView(retryButton, weightWrap(1));
        }

        if (close != null) {
            Button closeButton = button(context, "关闭", text, Color.rgb(34, 30, 24));
            closeButton.setOnClickListener(v -> {
                try {
                    close.run();
                } catch (Throwable ignored) {
                }
            });
            bar.addView(closeButton, weightWrap(1));
        }

        FrameLayout.LayoutParams barParams = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM);
        page.addView(bar, barParams);
        return page;
    }

    private static Button button(Context context, String label, int textColor, int fillColor) {
        Button b = new Button(context);
        b.setText(label);
        b.setTextColor(textColor);
        b.setTextSize(13);
        b.setAllCaps(false);
        b.setMinHeight(0);
        b.setMinWidth(0);
        b.setPadding(dp(context, 10), dp(context, 10), dp(context, 10), dp(context, 10));
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(fillColor);
        bg.setCornerRadius(dp(context, 8));
        bg.setStroke(dp(context, 1), Color.rgb(92, 77, 55));
        b.setBackground(bg);
        return b;
    }

    private static LinearLayout.LayoutParams weightWrap(float weight) {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(0,
                ViewGroup.LayoutParams.WRAP_CONTENT, weight);
        p.setMargins(4, 0, 4, 0);
        return p;
    }

    private static LinearLayout.LayoutParams matchWrap() {
        return new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT);
    }

    private static int dp(Context context, int value) {
        return Math.round(value * context.getResources().getDisplayMetrics().density);
    }
}
