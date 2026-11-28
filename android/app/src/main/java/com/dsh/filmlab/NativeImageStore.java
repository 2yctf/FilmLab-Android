package com.dsh.filmlab;

import android.content.Context;
import android.net.Uri;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.TimeUnit;

/**
 * Temporary image hand-off between native picker/camera and WebView.
 * Files live in files/native and are only exposed through AssetServer's
 * __native/ HTTPS route; no file:// URL reaches JavaScript.
 */
public final class NativeImageStore {
    private static final long MAX_AGE_MS = TimeUnit.HOURS.toMillis(24);

    private NativeImageStore() {
    }

    public static String expose(Context context, Uri uri, String kind) throws IOException {
        if (uri == null) {
            throw new IOException("null uri");
        }
        String name = "pick.jpg";
        try {
            String last = uri.getLastPathSegment();
            if (last != null && last.length() > 0) {
                name = last;
            }
        } catch (Throwable ignored) {
        }
        InputStream in = context.getContentResolver().openInputStream(uri);
        if (in == null) {
            throw new IOException("openInputStream returned null");
        }
        String mime = null;
        try {
            mime = context.getContentResolver().getType(uri);
        } catch (Throwable ignored) {
        }
        String ext = ".jpg";
        if (mime != null && mime.toLowerCase(Locale.US).contains("png")) {
            ext = ".png";
        } else if (mime != null && mime.toLowerCase(Locale.US).contains("webp")) {
            ext = ".webp";
        }
        File temp = new File(context.getCacheDir(), "native-pick-" + UUID.randomUUID() + ext);
        try (OutputStream out = new FileOutputStream(temp)) {
            copy(in, out);
        } finally {
            try {
                in.close();
            } catch (Throwable ignored) {
            }
        }
        String exposed = exposeFile(context, temp, kind + "-import" + ext);
        try {
            temp.delete();
        } catch (Throwable ignored) {
        }
        return exposed;
    }

    public static String exposeFile(Context context, File src, String displayName) throws IOException {
        File dir = nativeDir(context);
        String safe = sanitize(displayName == null ? "native.jpg" : displayName);
        File dst = new File(dir, UUID.randomUUID().toString().substring(0, 8) + "-" + safe);
        try (InputStream in = new FileInputStream(src);
             OutputStream out = new FileOutputStream(dst)) {
            copy(in, out);
        }
        cleanup(context);
        return AssetServer.publicNativeUrl(dst.getName());
    }

    public static File resolve(Context context, String name) {
        if (name == null || name.length() == 0 || name.indexOf('/') >= 0 || name.indexOf('\\') >= 0
                || name.contains("..") || name.indexOf('\0') >= 0) {
            return null;
        }
        File dir = nativeDir(context);
        File f = new File(dir, name);
        try {
            String dirPath = dir.getCanonicalPath();
            String filePath = f.getCanonicalPath();
            if (!filePath.startsWith(dirPath + File.separator)) {
                return null;
            }
        } catch (IOException e) {
            return null;
        }
        return f;
    }

    static File nativeDir(Context context) {
        File dir = new File(context.getFilesDir(), "native");
        if (!dir.exists() && !dir.mkdirs()) {
            // Caller will fail on the file open; keep the path deterministic.
            return dir;
        }
        return dir;
    }

    private static void cleanup(Context context) {
        try {
            File[] files = nativeDir(context).listFiles();
            if (files == null) {
                return;
            }
            long now = System.currentTimeMillis();
            for (File f : files) {
                if (now - f.lastModified() > MAX_AGE_MS) {
                    f.delete();
                }
            }
        } catch (Throwable ignored) {
        }
    }

    private static void copy(InputStream in, OutputStream out) throws IOException {
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) > 0) {
            out.write(buf, 0, n);
        }
    }

    private static String sanitize(String s) {
        String n = s.replaceAll("[\\\\/:*?\"<>|\\s]+", "_");
        if (n.length() == 0) {
            n = "native.jpg";
        }
        return n.length() > 64 ? n.substring(n.length() - 64) : n;
    }
}
