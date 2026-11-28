import com.dsh.filmlab.AssetMime;

/**
 * JVM-only contract check for AssetMime. Does not require Android or a device.
 */
public final class MimeSelfCheck {
    public static void main(String[] args) {
        int failed = 0;
        failed += check("standalone.html", "text/html", "utf-8");
        failed += check("js/core/app-main.js", "text/javascript", "utf-8");
        failed += check("js/core/loader.mjs", "text/javascript", "utf-8");
        failed += check("css/mobile.css", "text/css", "utf-8");
        failed += check("js/core/luts_bundle.js", "text/javascript", "utf-8");
        failed += check("js/core/grain-worker.js", "text/javascript", "utf-8");
        failed += check("js/core/mask-worker.js", "text/javascript", "utf-8");
        failed += check("assets/font.woff2", "font/woff2", null);
        failed += check("asset-manifest.json", "application/json", "utf-8");
        failed += check("icon.png", "image/png", null);
        failed += check("upload.webp", "image/webp", null);
        failed += check("unknown.bin", "application/octet-stream", null);
        failed += check("a.js?v=1", "text/javascript", "utf-8");
        if (failed != 0) {
            throw new RuntimeException("MIME_SELF_CHECK_FAILED=" + failed);
        }
        System.out.println("MIME_SELF_CHECK_OK cases=13");
    }

    private static int check(String path, String mime, String encoding) {
        String actualMime = AssetMime.mimeFor(path);
        String actualEncoding = AssetMime.encodingFor(actualMime);
        boolean ok = mime.equals(actualMime)
                && (encoding == null ? actualEncoding == null : encoding.equals(actualEncoding));
        System.out.println((ok ? "OK\t" : "BAD\t") + path + "\t" + actualMime
                + "\t" + String.valueOf(actualEncoding));
        return ok ? 0 : 1;
    }
}
