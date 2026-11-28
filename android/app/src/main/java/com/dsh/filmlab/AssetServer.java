package com.dsh.filmlab;

import android.content.Context;
import android.net.Uri;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;

import java.io.ByteArrayInputStream;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.io.InputStream;
import java.util.HashMap;
import java.util.Map;

/**
 * Pure Android framework implementation of the appassets HTTPS origin.
 * Replaces androidx.webkit.WebViewAssetLoader; no third-party classes.
 */
public final class AssetServer {
    public static final String HOST = "appassets.androidplatform.net";
    private static final String DEFAULT_PAGE = "standalone.html";
    static final String NATIVE_PREFIX = "__native/";

    private AssetServer() {
    }

    public static String publicNativeUrl(String name) {
        return "https://" + HOST + "/" + NATIVE_PREFIX + Uri.encode(name);
    }

    public static boolean isAssetUrl(Uri uri) {
        return uri != null && HOST.equals(uri.getHost());
    }

    public static WebResourceResponse open(Context context, WebResourceRequest request) {
        if (request == null) {
            return null;
        }
        Uri uri = request.getUrl();
        if (!isAssetUrl(uri)) {
            return null;
        }
        String method = request.getMethod();
        if (method != null && !"GET".equalsIgnoreCase(method) && !"HEAD".equalsIgnoreCase(method)) {
            return response("text/plain", "utf-8", 405, "Method Not Allowed",
                    "GET, HEAD, OPTIONS", new ByteArrayInputStream("Method Not Allowed".getBytes()));
        }

        String path = safePath(uri.getPath());
        if (path == null) {
            return response("text/plain", "utf-8", 400, "Bad Request",
                    null, new ByteArrayInputStream("Bad asset path".getBytes()));
        }

        String mime = AssetMime.mimeFor(path);
        String encoding = AssetMime.encodingFor(mime);
        try {
            InputStream in;
            if (path.startsWith(NATIVE_PREFIX)) {
                java.io.File file = NativeImageStore.resolve(context,
                        path.substring(NATIVE_PREFIX.length()));
                if (file == null || !file.isFile()) {
                    return response("text/plain", "utf-8", 404, "Not Found",
                            null, new ByteArrayInputStream(("Native image not found: " + path).getBytes()));
                }
                in = new java.io.FileInputStream(file);
            } else {
                in = context.getAssets().open(path);
            }
            if ("HEAD".equalsIgnoreCase(method)) {
                in.close();
                in = new ByteArrayInputStream(new byte[0]);
            }
            return response(mime, encoding, 200, "OK", "GET, HEAD, OPTIONS", in);
        } catch (FileNotFoundException e) {
            return response("text/plain", "utf-8", 404, "Not Found",
                    null, new ByteArrayInputStream(("Asset not found: " + path).getBytes()));
        } catch (IOException e) {
            return response("text/plain", "utf-8", 500, "Internal Server Error",
                    null, new ByteArrayInputStream(("Asset read failed: " + e.getClass().getSimpleName()).getBytes()));
        } catch (Throwable t) {
            return response("text/plain", "utf-8", 500, "Internal Server Error",
                    null, new ByteArrayInputStream(("Asset failure: " + t.getClass().getSimpleName()).getBytes()));
        }
    }

    private static WebResourceResponse response(String mime, String encoding,
                                                int status, String reason,
                                                String allow, InputStream body) {
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-cache");
        headers.put("X-Content-Type-Options", "nosniff");
        headers.put("Access-Control-Allow-Origin", "*");
        if (allow != null) {
            headers.put("Access-Control-Allow-Methods", allow);
        }
        return new WebResourceResponse(mime, encoding, status, reason, headers, body);
    }

    /**
     * Returns a safe asset path, or null for traversal / malformed paths.
     */
    static String safePath(String raw) {
        if (raw == null || raw.length() == 0 || "/".equals(raw)) {
            return DEFAULT_PAGE;
        }
        String path = raw;
        while (path.startsWith("/")) {
            path = path.substring(1);
        }
        if (path.length() == 0) {
            return DEFAULT_PAGE;
        }
        String lower = path.toLowerCase(java.util.Locale.US);
        if (path.indexOf('\0') >= 0
                || path.indexOf('\\') >= 0
                || path.contains("..")
                || lower.contains("%2e")
                || lower.contains("%2f")
                || lower.contains("%5c")) {
            return null;
        }
        if (path.endsWith("/")) {
            return null;
        }
        return path;
    }
}
