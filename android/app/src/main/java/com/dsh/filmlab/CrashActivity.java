package com.dsh.filmlab;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.os.Bundle;
import android.view.View;
import android.widget.FrameLayout;
import android.widget.TextView;

/**
 * Separate :crash process page. It has no WebView and no AndroidX classes, so it
 * can render even when the main process is being torn down.
 */
public class CrashActivity extends Activity {
    public static final String EXTRA_REPORT = "report";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        String report = getIntent() == null ? null : getIntent().getStringExtra(EXTRA_REPORT);
        if (report == null || report.length() == 0) {
            report = CrashReporter.buildReport("CRASH_ACTIVITY_NO_REPORT", new RuntimeException("No crash report supplied"));
        }
        try {
            View page = ErrorScreen.create(this, "FilmLab 启动失败", report,
                    this::restartApp, this::finish);
            setContentView(page, new FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT,
                    FrameLayout.LayoutParams.MATCH_PARENT));
            getWindow().setStatusBarColor(Color.BLACK);
            getWindow().setNavigationBarColor(Color.BLACK);
        } catch (Throwable t) {
            TextView fallback = new TextView(this);
            fallback.setText("FilmLab crash\n\n" + report + "\n\n" + android.util.Log.getStackTraceString(t));
            fallback.setTextColor(Color.WHITE);
            fallback.setTextSize(11);
            fallback.setBackgroundColor(Color.BLACK);
            fallback.setTextIsSelectable(true);
            setContentView(fallback);
        }
    }

    private void restartApp() {
        try {
            Intent intent = new Intent(this, MainActivity.class);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK);
            startActivity(intent);
        } catch (Throwable ignored) {
        }
        finish();
    }

    @Override
    public void onBackPressed() {
        finish();
    }
}
