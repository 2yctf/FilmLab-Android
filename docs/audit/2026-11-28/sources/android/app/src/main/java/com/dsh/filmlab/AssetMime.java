package com.dsh.filmlab;

import java.util.Locale;

/**
 * Pure-Java asset MIME map. No AndroidX, no third-party dependency.
 * Kept Android-free so it can be compiled and checked by a plain JDK.
 */
public final class AssetMime {
    private AssetMime() {
    }

    public static String mimeFor(String path) {
        String ext = extension(path);
        switch (ext) {
            case "html":
            case "htm":
                return "text/html";
            case "js":
            case "mjs":
                return "text/javascript";
            case "css":
                return "text/css";
            case "json":
            case "map":
                return "application/json";
            case "txt":
                return "text/plain";
            case "xml":
                return "application/xml";
            case "svg":
                return "image/svg+xml";
            case "png":
                return "image/png";
            case "jpg":
            case "jpeg":
                return "image/jpeg";
            case "webp":
                return "image/webp";
            case "gif":
                return "image/gif";
            case "ico":
                return "image/x-icon";
            case "bmp":
                return "image/bmp";
            case "avif":
                return "image/avif";
            case "woff2":
                return "font/woff2";
            case "woff":
                return "font/woff";
            case "ttf":
                return "font/ttf";
            case "otf":
                return "font/otf";
            case "wasm":
                return "application/wasm";
            case "mp4":
                return "video/mp4";
            case "webm":
                return "video/webm";
            case "ogg":
            case "ogv":
                return "video/ogg";
            case "mp3":
                return "audio/mpeg";
            case "wav":
                return "audio/wav";
            case "m4a":
            case "aac":
                return "audio/aac";
            default:
                return "application/octet-stream";
        }
    }

    public static String encodingFor(String mime) {
        if (mime == null) {
            return null;
        }
        if (mime.startsWith("text/")
                || "application/json".equals(mime)
                || "application/xml".equals(mime)
                || "image/svg+xml".equals(mime)) {
            return "utf-8";
        }
        return null;
    }

    private static String extension(String path) {
        if (path == null) {
            return "";
        }
        String clean = path;
        int query = clean.indexOf('?');
        if (query >= 0) {
            clean = clean.substring(0, query);
        }
        int hash = clean.indexOf('#');
        if (hash >= 0) {
            clean = clean.substring(0, hash);
        }
        int slash = clean.lastIndexOf('/');
        if (slash >= 0) {
            clean = clean.substring(slash + 1);
        }
        int dot = clean.lastIndexOf('.');
        if (dot < 0 || dot == clean.length() - 1) {
            return "";
        }
        return clean.substring(dot + 1).toLowerCase(Locale.US);
    }
}
