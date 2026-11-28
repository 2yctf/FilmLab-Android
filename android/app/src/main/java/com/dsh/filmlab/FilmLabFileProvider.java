package com.dsh.filmlab;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.IOException;

/**
 * Minimal framework-only FileProvider equivalent. It deliberately avoids
 * androidx.core.content.FileProvider so the APK keeps zero AndroidX classes.
 * Only cache/share/<name> is readable; the provider is not exported and grants
 * URI permission per ACTION_SEND intent.
 */
public class FilmLabFileProvider extends ContentProvider {
    public static final String AUTHORITY_SUFFIX = ".fileprovider";
    private static final String SHARE_DIR = "share";

    public static Uri getUriForFile(Context context, File file) {
        if (context == null || file == null) {
            throw new IllegalArgumentException("context/file == null");
        }
        return new Uri.Builder()
                .scheme("content")
                .authority(context.getPackageName() + AUTHORITY_SUFFIX)
                .appendPath(SHARE_DIR)
                .appendPath(file.getName())
                .build();
    }

    private File resolve(Uri uri) throws FileNotFoundException {
        if (uri == null || !SHARE_DIR.equals(uri.getPathSegments().isEmpty() ? null : uri.getPathSegments().get(0))) {
            throw new FileNotFoundException("unsupported uri " + uri);
        }
        if (uri.getPathSegments().size() != 2) {
            throw new FileNotFoundException("bad share path " + uri);
        }
        String name = uri.getPathSegments().get(1);
        if (name == null || name.length() == 0 || name.indexOf('/') >= 0 || name.indexOf('\\') >= 0
                || name.contains("..")) {
            throw new FileNotFoundException("bad name");
        }
        File dir = new File(getContext().getCacheDir(), SHARE_DIR);
        File f = new File(dir, name);
        try {
            String dirPath = dir.getCanonicalPath();
            String filePath = f.getCanonicalPath();
            if (!filePath.startsWith(dirPath + File.separator)) {
                throw new FileNotFoundException("path escape");
            }
        } catch (IOException e) {
            throw new FileNotFoundException("canonical failed");
        }
        if (!f.isFile()) {
            throw new FileNotFoundException("missing " + name);
        }
        return f;
    }

    @Override
    public boolean onCreate() {
        return true;
    }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        if (mode != null && mode.contains("w")) {
            throw new FileNotFoundException("read-only provider");
        }
        return ParcelFileDescriptor.open(resolve(uri), ParcelFileDescriptor.MODE_READ_ONLY);
    }

    @Override
    public String getType(Uri uri) {
        try {
            String n = resolve(uri).getName().toLowerCase(java.util.Locale.US);
            if (n.endsWith(".png")) {
                return "image/png";
            }
            if (n.endsWith(".webp")) {
                return "image/webp";
            }
            if (n.endsWith(".dng")) {
                return "image/x-adobe-dng";
            }
        } catch (Throwable ignored) {
        }
        return "image/jpeg";
    }

    @Override
    public Cursor query(Uri uri, String[] projection, String selection, String[] selectionArgs, String sortOrder) {
        try {
            File f = resolve(uri);
            String[] cols = projection != null ? projection
                    : new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE};
            MatrixCursor c = new MatrixCursor(cols, 1);
            Object[] row = new Object[cols.length];
            for (int i = 0; i < cols.length; i++) {
                if (OpenableColumns.DISPLAY_NAME.equals(cols[i])) {
                    row[i] = f.getName();
                } else if (OpenableColumns.SIZE.equals(cols[i])) {
                    row[i] = f.length();
                } else {
                    row[i] = null;
                }
            }
            c.addRow(row);
            return c;
        } catch (Throwable ignored) {
            return null;
        }
    }

    @Override
    public Uri insert(Uri uri, ContentValues values) {
        return null;
    }

    @Override
    public int delete(Uri uri, String selection, String[] selectionArgs) {
        return 0;
    }

    @Override
    public int update(Uri uri, ContentValues values, String selection, String[] selectionArgs) {
        return 0;
    }
}
