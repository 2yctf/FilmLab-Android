package com.dsh.filmlab;

import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.util.Log;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/**
 * Last-resort native crash reporter. The crash page runs in :crash, a separate
 * process, so it can still be shown after the main process main-thread dies.
 */
public final class CrashReporter {
    private static final String TAG = "FilmLabCrash";
    private static volatile boolean installed = false;
    private static volatile boolean reporting = false;

    private CrashReporter() {
    }

    public static void install(Context context) {
        if (installed || context == null) {
            return;
        }
        installed = true;
        final Context app = context.getApplicationContext();
        Thread.setDefaultUncaughtExceptionHandler((thread, throwable) -> {
            if (reporting) {
                return;
            }
            reporting = true;
            String report = buildReport("JAVA_UNCAUGHT", thread, throwable);
            Log.e(TAG, report);
            saveLastCrash(app, report);
            try {
                Intent intent = new Intent(app, CrashActivity.class);
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK
                        | Intent.FLAG_ACTIVITY_CLEAR_TOP
                        | Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS);
                intent.putExtra(CrashActivity.EXTRA_REPORT, report);
                app.startActivity(intent);
            } catch (Throwable launchFailure) {
                Log.e(TAG, "Cannot launch CrashActivity", launchFailure);
            }
        });
    }

    public static String buildReport(String phase, Throwable throwable) {
        return buildReport(phase, Thread.currentThread(), throwable);
    }

    private static String buildReport(String phase, Thread thread, Throwable throwable) {
        StringBuilder b = new StringBuilder(8192);
        b.append("FilmLab Android crash report\n");
        b.append("time: ").append(new SimpleDateFormat("yyyy-MM-dd HH:mm:ss.SSS", Locale.US).format(new Date())).append('\n');
        b.append("phase: ").append(phase == null ? "UNKNOWN" : phase).append('\n');
        b.append("device: ").append(Build.MANUFACTURER).append(' ').append(Build.MODEL).append('\n');
        b.append("brand/product: ").append(Build.BRAND).append(" / ").append(Build.PRODUCT).append('\n');
        b.append("android: API ").append(Build.VERSION.SDK_INT)
                .append(" / ").append(Build.VERSION.RELEASE).append('\n');
        b.append("build: ").append(Build.DISPLAY).append('\n');
        b.append("fingerprint: ").append(Build.FINGERPRINT).append('\n');
        b.append("thread: ").append(thread == null ? "null" : thread.getName())
                .append(" (id=").append(thread == null ? "?" : thread.getId()).append(")\n");
        b.append("process pid: ").append(android.os.Process.myPid()).append('\n');
        b.append('\n');
        if (throwable == null) {
            b.append("no Throwable supplied\n");
        } else {
            b.append(Log.getStackTraceString(throwable));
        }
        return b.toString();
    }

    private static void saveLastCrash(Context context, String report) {
        try {
            File f = new File(context.getFilesDir(), "last_crash.txt");
            try (FileOutputStream out = new FileOutputStream(f)) {
                out.write(report.getBytes(StandardCharsets.UTF_8));
                out.flush();
            }
        } catch (Throwable ignored) {
        }
    }
}
