package com.dsh.filmlab;

import android.Manifest;
import android.app.Activity;
import android.content.ClipData;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Base64;
import android.util.Log;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;

/**
 * Zero-dependency native WebView shell. The appassets HTTPS origin is served by
 * AssetServer (AssetManager + explicit MIME map), not androidx.webkit.
 */
public class MainActivity extends Activity {
    private static final String TAG = "FilmLab";
    private static final String APP_ORIGIN = "https://appassets.androidplatform.net";
    private static final String START_URL = APP_ORIGIN + "/standalone.html";
    private static final int REQ_PICK_IMAGE = 1001;
    private static final int REQ_WRITE_LEGACY = 1002;
    private static final int REQ_PICK_NATIVE = 1003;
    private static final int REQ_CAMERA = 1004;
    private static final int REQ_CAMERA_PERMISSION = 1005;

    private FrameLayout root;
    private WebView webView;
    private ValueCallback<Uri[]> filePathCallback;
    private String pendingCameraPayload = "{}";
    private String pendingNativeUrl, pendingNativeKind, pendingNativeMeta;
    private boolean webReady;
    private int nativeRetry;
    private final Map<String, SaveSession> saves = new HashMap<>();
    private long lastBackPress = 0L;
    private boolean showingError = false;
    private long lastRenderGoneAt = -100000L;
    private boolean rebuildingWebView = false;
    private int lastInsetLeft = -1;
    private int lastInsetTop = -1;
    private int lastInsetRight = -1;
    private int lastInsetBottom = -1;

    private static final String BACK_JS = """
        (function () {
          try {
            var r = document.getElementById('flmResult');
            if (r && r.classList.contains('on')) { var rc = document.getElementById('flmResultClose'); if (rc) rc.click(); return 'panel'; }
            var d = document.getElementById('flmDetail');
            if (d && d.classList.contains('on')) { var dc = document.getElementById('flmDetailClose'); if (dc) dc.click(); return 'panel'; }
            var s = document.getElementById('flmSettings');
            if (s && s.classList.contains('on')) { var sc = document.getElementById('flmSetClose'); if (sc) sc.click(); return 'panel'; }
            var open = document.querySelector('.flm-sheet details[open]');
            if (open) { open.open = false; return 'panel'; }
            if (window.FLMobileUI && FLMobileUI.getState && FLMobileUI.goStep) {
              var st = FLMobileUI.getState();
              if (st && st.tab) { FLMobileUI.goStep(st.step); return 'step'; }
              if (st && st.step > 0) { FLMobileUI.goStep(st.step - 1); return 'step'; }
            }
            return 'home';
          } catch (e) { return 'home'; }
        })()
        """;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Install before super: even a crash in Activity/window setup reaches the :crash page.
        CrashReporter.install(this);
        super.onCreate(savedInstanceState);
        if (savedInstanceState != null) {
            pendingCameraPayload = savedInstanceState.getString("flm.cameraPayload", pendingCameraPayload);
            pendingNativeUrl = savedInstanceState.getString("flm.nativeUrl");
            pendingNativeKind = savedInstanceState.getString("flm.nativeKind");
            pendingNativeMeta = savedInstanceState.getString("flm.nativeMeta");
        }
        try {
            root = new FrameLayout(this);
            root.setBackgroundColor(Color.BLACK);
            setContentView(root, new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT));
            // Must be after setContentView: Android 15/16 applies edge-to-edge during attach.
            setupEdgeToEdge(root);
            createWebView();
            requestLegacyWriteIfNeeded();
            try {
                NativeImageStore.nativeDir(this);
            } catch (Throwable ignored) {
            }
        } catch (Throwable t) {
            showFatalScreen("ON_CREATE", t);
        }
    }

    private void createWebView() {
        createWebView(START_URL);
    }

    private void createWebView(String startUrl) {
        try {
            webReady = false;
            webView = new WebView(this);
            webView.setBackgroundColor(Color.BLACK);
            configureWebView(webView);
            WebViewClient client = Build.VERSION.SDK_INT >= 26
                    ? new Api26WebViewClient()
                    : new BaseWebViewClient();
            webView.setWebViewClient(client);
            webView.setWebChromeClient(new SafeChromeClient());
            webView.addJavascriptInterface(new MobileBridge(), "FLMobileBridge");
            root.addView(webView, new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT));
            webView.loadUrl(startUrl);
        } catch (Throwable t) {
            showFatalScreen("WEBVIEW_CREATE", t);
        }
    }

    private void configureWebView(WebView view) {
        WebSettings settings = view.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setUserAgentString(settings.getUserAgentString() + " FilmLabAndroid/1.1");
        boolean debuggable = (getApplicationInfo().flags
                & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        try {
            WebView.setWebContentsDebuggingEnabled(debuggable);
        } catch (Throwable ignored) {
        }
    }

    private class BaseWebViewClient extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            try {
                return AssetServer.open(MainActivity.this, request);
            } catch (Throwable t) {
                Log.e(TAG, "asset intercept failed", t);
                return null;
            }
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            try {
                Uri uri = request.getUrl();
                if (AssetServer.isAssetUrl(uri)) {
                    return false;
                }
                if ("http".equalsIgnoreCase(uri.getScheme())
                        || "https".equalsIgnoreCase(uri.getScheme())) {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                    return true;
                }
                return true;
            } catch (Throwable ignored) {
                return true;
            }
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            super.onPageFinished(view, url);
            webReady = true;
            flushPendingNative();
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            try {
                if (request != null && request.isForMainFrame()) {
                    String desc = error == null ? "" : String.valueOf(error.getDescription());
                    showFatalScreen("PAGE_LOAD_ERROR",
                            new RuntimeException("url=" + request.getUrl() + " desc=" + desc));
                }
            } catch (Throwable ignored) {
            }
        }

        @Override
        public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse errorResponse) {
            try {
                if (request != null && request.isForMainFrame() && errorResponse != null) {
                    showFatalScreen("PAGE_HTTP_ERROR",
                            new RuntimeException("url=" + request.getUrl()
                                    + " status=" + errorResponse.getStatusCode()
                                    + " reason=" + errorResponse.getReasonPhrase()));
                }
            } catch (Throwable ignored) {
            }
        }

    }

    // API 26 only. Keeping this class separate prevents the API 26
    // RenderProcessGoneDetail type from being resolved on API 24/25.
    private final class Api26WebViewClient extends BaseWebViewClient {
        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            boolean didCrash = detail != null && detail.didCrash();
            long now = android.os.SystemClock.uptimeMillis();
            boolean repeat = now - lastRenderGoneAt < 10000L;
            lastRenderGoneAt = now;
            if (!didCrash && !repeat) {
                // LMK / 系统内存回收杀掉渲染进程：应用本身还活着。
                // 先拆掉死 WebView，再重建一个并带 ?restore=1 重新载入，让 JS 从
                // localStorage 里的工作快照恢复照片；只有连续 10 秒内二次崩溃才进错误页。
                Log.w(TAG, "renderer gone (didCrash=false), rebuilding WebView with restore");
                rebuildAfterRenderGone(view);
                return true;
            }
            showFatalScreen("RENDER_PROCESS_GONE",
                    new RuntimeException("renderer gone, didCrash=" + didCrash + ", repeat=" + repeat));
            // true = app stays alive; the native error page replaces the dead WebView.
            return true;
        }
    }

    private void rebuildAfterRenderGone(final WebView dead) {
        if (rebuildingWebView) { return; }
        rebuildingWebView = true;
        final Runnable task = () -> {
            try {
                if (root != null) {
                    try { root.removeView(dead); } catch (Throwable ignored) { }
                }
                if (webView == dead) { webView = null; }
                try { dead.destroy(); } catch (Throwable ignored) { }
                if (root == null) { return; }
                root.removeAllViews();
                createWebView(START_URL + "?restore=1");
            } catch (Throwable t) {
                showFatalScreen("RENDER_REBUILD", t);
            } finally {
                rebuildingWebView = false;
            }
        };
        try {
            if (root == null) { runOnUiThread(task); }
            else { root.post(task); }
        } catch (Throwable t) {
            rebuildingWebView = false;
            showFatalScreen("RENDER_REBUILD_POST", t);
        }
    }

    private final class SafeChromeClient extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                         FileChooserParams params) {
            if (filePathCallback != null) {
                filePathCallback.onReceiveValue(null);
            }
            filePathCallback = callback;
            Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            String[] accepts = params == null ? null : params.getAcceptTypes();
            boolean imageOnly = accepts != null && accepts.length > 0;
            if (accepts != null) {
                for (String a : accepts) {
                    if (a == null) { continue; }
                    String low = a.toLowerCase();
                    if (!low.contains("image")) { imageOnly = false; break; }
                }
            }
            if (imageOnly) {
                intent.setType("image/*");
                intent.putExtra(Intent.EXTRA_MIME_TYPES,
                        new String[]{"image/jpeg", "image/png", "image/webp"});
            } else {
                // R12-M6：.cube/.3dl/.flpack/.json 必须走通用文件选择器，不能锁成图片。
                intent.setType("*/*");
                intent.putExtra(Intent.EXTRA_MIME_TYPES,
                        new String[]{"application/octet-stream", "text/plain", "application/json", "image/*"});
            }
            try {
                if (params != null && params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) {
                    intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                }
                startActivityForResult(Intent.createChooser(intent, "选择照片"), REQ_PICK_IMAGE);
            } catch (Throwable t) {
                filePathCallback = null;
                showFatalScreen("FILE_CHOOSER", t);
                return false;
            }
            return true;
        }
    }

    private void launchNativePicker() {
        Intent intent;
        try {
            if (Build.VERSION.SDK_INT >= 33) {
                intent = new Intent(MediaStore.ACTION_PICK_IMAGES);
                intent.putExtra(MediaStore.EXTRA_PICK_IMAGES_MAX, 24);
            } else {
                intent = new Intent(Intent.ACTION_GET_CONTENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            }
            intent.setType("image/*");
            startActivityForResult(intent, REQ_PICK_NATIVE);
            return;
        } catch (Throwable ignored) {
        }
        try {
            Intent fallback = new Intent(Intent.ACTION_PICK,
                    MediaStore.Images.Media.EXTERNAL_CONTENT_URI);
            fallback.setType("image/*");
            startActivityForResult(fallback, REQ_PICK_NATIVE);
        } catch (Throwable t) {
            Toast.makeText(this, "系统没有可用的相册选择器", Toast.LENGTH_LONG).show();
        }
    }

    private void launchCamera(String payload) {
        String path = null;
        try {
            File cache = new File(getCacheDir(), "camera_payload.json");
            String body = payload == null ? "{}" : payload;
            try (FileOutputStream out = new FileOutputStream(cache)) {
                out.write(body.getBytes("UTF-8"));
            }
            path = cache.getAbsolutePath();
        } catch (Throwable ignored) {
            path = null;
        }
        try {
            Intent intent = new Intent(this, CameraActivity.class);
            if (path != null) {
                intent.putExtra(CameraActivity.EXTRA_PAYLOAD_PATH, path);
            } else {
                intent.putExtra(CameraActivity.EXTRA_PAYLOAD, payload == null ? "{}" : payload);
            }
            startActivityForResult(intent, REQ_CAMERA);
        } catch (Throwable t) {
            Toast.makeText(this, "相机启动失败：" + t.getClass().getSimpleName(), Toast.LENGTH_LONG).show();
        }
    }

    private void requestCameraAndLaunch() {
        if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            launchCamera(pendingCameraPayload);
            return;
        }
        requestPermissions(new String[]{Manifest.permission.CAMERA}, REQ_CAMERA_PERMISSION);
    }

    private void deliverNativeImage(String url, String kind, String metaJson) {
        if (url == null || url.length() == 0) {
            Toast.makeText(this, "没有拿到照片", Toast.LENGTH_SHORT).show();
            return;
        }
        pendingNativeUrl = url;
        pendingNativeKind = kind == null ? "import" : kind;
        pendingNativeMeta = (metaJson == null || metaJson.length() == 0) ? "{}" : metaJson;
        nativeRetry = 0;
        flushPendingNative();
        Toast.makeText(this, "camera".equals(kind) ? "已带回暗房" : "已导入底片", Toast.LENGTH_SHORT).show();
    }

    private void deliverNativeImages(java.util.List<String> urls, String kind, String metaJson) {
        if (urls == null || urls.isEmpty()) {
            Toast.makeText(this, "没有拿到照片", Toast.LENGTH_SHORT).show();
            return;
        }
        JSONArray arr = new JSONArray();
        for (String u : urls) { if (u != null && u.length() > 0) { arr.put(u); } }
        if (arr.length() == 0) { return; }
        if (arr.length() == 1) {
            try { deliverNativeImage(arr.getString(0), kind, metaJson); }
            catch (Throwable t) { showFatalScreen("NATIVE_IMAGE", t); }
            return;
        }
        pendingNativeUrl = arr.toString();
        pendingNativeKind = kind == null ? "import" : kind;
        pendingNativeMeta = (metaJson == null || metaJson.length() == 0) ? "{}" : metaJson;
        nativeRetry = 0;
        flushPendingNative();
        Toast.makeText(this, "已导入 " + arr.length() + " 张底片", Toast.LENGTH_SHORT).show();
    }

    private void flushPendingNative() {
        if (pendingNativeUrl == null) { return; }
        if (!webReady || webView == null) {
            if (nativeRetry < 8) {
                nativeRetry++;
                runOnUiThread(() -> {
                    if (webView != null) { webView.postDelayed(this::flushPendingNative, 400); }
                });
            }
            return;
        }
        final String url = pendingNativeUrl;
        final String kind = pendingNativeKind;
        final String meta = pendingNativeMeta;
        String js;
        if (url.startsWith("[")) {
            js = "(function(){try{var f=window.FLMobileNativeImages;if(!f)return 'NOFN';"
                    + "f(" + JSONObject.quote(url) + "," + JSONObject.quote(kind) + "," + meta + ");return 'OK';}catch(e){return 'ERR';}})()";
        } else {
            js = "(function(){try{var f=window.FLMobileNativeImage;if(!f)return 'NOFN';"
                    + "f(" + JSONObject.quote(url) + "," + JSONObject.quote(kind) + "," + meta + ");return 'OK';}catch(e){return 'ERR';}})()";
        }
        try {
            webView.evaluateJavascript(js, value -> runOnUiThread(() -> {
                String v = value == null ? "" : value;
                if (v.contains("OK")) {
                    if (pendingNativeUrl != null && pendingNativeUrl.equals(url)) { pendingNativeUrl = null; }
                    nativeRetry = 0;
                } else if (nativeRetry < 8) {
                    nativeRetry++;
                    if (webView != null) { webView.postDelayed(this::flushPendingNative, 400); }
                } else {
                    Toast.makeText(this, "暗房还没就绪；照片已保存在 App 内，可稍后重试", Toast.LENGTH_LONG).show();
                }
            }));
        } catch (Throwable ignored) {
            if (nativeRetry < 8) {
                nativeRetry++;
                if (webView != null) { webView.postDelayed(this::flushPendingNative, 400); }
            }
        }
    }

    private void shareSaved(String uriString, String filename, String mime) {
        try {
            Uri uri = Uri.parse(uriString);
            String name = sanitize(filename == null ? "Filmlab.jpg" : filename);
            File dir = new File(getCacheDir(), "share");
            if (!dir.exists() && !dir.mkdirs()) {
                throw new IOException("share dir");
            }
            File outFile = new File(dir, name);
            InputStream in = getContentResolver().openInputStream(uri);
            if (in == null) {
                throw new IOException("open uri");
            }
            try (OutputStream out = new FileOutputStream(outFile)) {
                byte[] buf = new byte[8192];
                int n;
                while ((n = in.read(buf)) > 0) {
                    out.write(buf, 0, n);
                }
            } finally {
                try {
                    in.close();
                } catch (Throwable ignored) {
                }
            }
            Uri shareUri = FilmLabFileProvider.getUriForFile(this, outFile);
            Intent send = new Intent(Intent.ACTION_SEND);
            send.setType(mime == null || mime.length() == 0 ? "image/jpeg" : mime);
            send.putExtra(Intent.EXTRA_STREAM, shareUri);
            send.putExtra(Intent.EXTRA_SUBJECT, "FilmLab 成片");
            send.putExtra(Intent.EXTRA_TEXT, "用 FilmLab 冲洗的底片");
            send.setClipData(ClipData.newRawUri("FilmLab", shareUri));
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivity(Intent.createChooser(send, "分享成片"));
        } catch (Throwable t) {
            runOnUiThread(() -> Toast.makeText(this,
                    "分享失败：" + t.getClass().getSimpleName(), Toast.LENGTH_LONG).show());
        }
    }

    private void setupEdgeToEdge(View contentRoot) {
        // Listener first, then flags; every ROM call is isolated. Android 16/vivo may
        // throw from one of these and must never take down the whole app.
        try {
            applyInsets(contentRoot);
        } catch (Throwable ignored) {
        }
        try {
            Window window = getWindow();
            window.setBackgroundDrawable(new ColorDrawable(Color.BLACK));
            window.setStatusBarColor(Color.TRANSPARENT);
            window.setNavigationBarColor(Color.TRANSPARENT);
            if (Build.VERSION.SDK_INT >= 29) {
                window.setNavigationBarContrastEnforced(false);
            }
        } catch (Throwable ignored) {
        }
        try {
            Window window = getWindow();
            if (Build.VERSION.SDK_INT >= 28) {
                WindowManager.LayoutParams lp = window.getAttributes();
                lp.layoutInDisplayCutoutMode =
                        WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
                window.setAttributes(lp);
            }
        } catch (Throwable ignored) {
        }
        try {
            Window window = getWindow();
            if (Build.VERSION.SDK_INT >= 30) {
                window.setDecorFitsSystemWindows(false);
                WindowInsetsController controller = window.getInsetsController();
                if (controller != null) {
                    controller.setSystemBarsAppearance(
                            0,
                            WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                                    | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS);
                }
            } else {
                window.getDecorView().setSystemUiVisibility(
                        View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                                | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
            }
        } catch (Throwable ignored) {
        }
        try {
            contentRoot.requestApplyInsets();
        } catch (Throwable ignored) {
        }
    }

    private void applyInsets(View contentRoot) {
        contentRoot.setOnApplyWindowInsetsListener((view, insets) -> {
            try {
                int left;
                int top;
                int right;
                int bottom;
                if (Build.VERSION.SDK_INT >= 30) {
                    android.graphics.Insets bars = insets.getInsets(
                            WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                    android.graphics.Insets ime = insets.getInsets(WindowInsets.Type.ime());
                    left = bars.left;
                    top = bars.top;
                    right = bars.right;
                    bottom = Math.max(bars.bottom, ime.bottom);
                } else {
                    left = insets.getSystemWindowInsetLeft();
                    top = insets.getSystemWindowInsetTop();
                    right = insets.getSystemWindowInsetRight();
                    bottom = insets.getSystemWindowInsetBottom();
                }
                // Only re-pad when values change; avoids an inset -> layout -> inset loop.
                if (left != lastInsetLeft || top != lastInsetTop
                        || right != lastInsetRight || bottom != lastInsetBottom) {
                    lastInsetLeft = left;
                    lastInsetTop = top;
                    lastInsetRight = right;
                    lastInsetBottom = bottom;
                    view.setPadding(left, top, right, bottom);
                }
            } catch (Throwable ignored) {
            }
            return insets;
        });
    }

    private void showFatalScreen(String phase, Throwable throwable) {
        if (showingError) {
            return;
        }
        showingError = true;
        String report = CrashReporter.buildReport(phase, throwable);
        Log.e(TAG, report);
        try {
            if (root == null) {
                root = new FrameLayout(this);
                root.setBackgroundColor(Color.BLACK);
                setContentView(root, new FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT));
            }
            if (webView != null) {
                try {
                    root.removeView(webView);
                } catch (Throwable ignored) {
                }
                try {
                    webView.destroy();
                } catch (Throwable ignored) {
                }
                webView = null;
            }
            root.removeAllViews();
            View page = ErrorScreen.create(this, "FilmLab 运行异常", report,
                    this::recreate, this::finish);
            root.addView(page, new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT));
        } catch (Throwable fatalUiFailure) {
            try {
                Intent intent = new Intent(this, CrashActivity.class);
                intent.putExtra(CrashActivity.EXTRA_REPORT,
                        report + "\n\nERROR_SCREEN_FAILURE\n"
                                + Log.getStackTraceString(fatalUiFailure));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK
                        | Intent.FLAG_ACTIVITY_CLEAR_TOP);
                startActivity(intent);
            } catch (Throwable ignored) {
            }
            finish();
        }
    }

    private void requestLegacyWriteIfNeeded() {
        try {
            if (Build.VERSION.SDK_INT <= 28
                    && checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE)
                    != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(new String[]{Manifest.permission.WRITE_EXTERNAL_STORAGE},
                        REQ_WRITE_LEGACY);
            }
        } catch (Throwable ignored) {
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        outState.putString("flm.cameraPayload", pendingCameraPayload);
        outState.putString("flm.nativeUrl", pendingNativeUrl);
        outState.putString("flm.nativeKind", pendingNativeKind);
        outState.putString("flm.nativeMeta", pendingNativeMeta);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_PICK_IMAGE) {
            Uri[] results = null;
            try {
                if (resultCode == RESULT_OK && data != null) {
                    results = WebChromeClient.FileChooserParams.parseResult(resultCode, data);
                }
            } catch (Throwable t) {
                Log.e(TAG, "file chooser result", t);
            }
            if (filePathCallback != null) {
                try {
                    filePathCallback.onReceiveValue(results);
                } catch (Throwable ignored) {
                }
                filePathCallback = null;
            }
            return;
        }
        if (requestCode == REQ_PICK_NATIVE) {
            if (resultCode == RESULT_OK && data != null) {
                try {
                    java.util.ArrayList<String> urls = new java.util.ArrayList<>();
                    ClipData clip = data.getClipData();
                    if (clip != null && clip.getItemCount() > 0) {
                        int max = Math.min(24, clip.getItemCount());
                        for (int i = 0; i < max; i++) {
                            Uri u = clip.getItemAt(i).getUri();
                            if (u != null) { urls.add(NativeImageStore.expose(this, u, "album")); }
                        }
                    } else if (data.getData() != null) {
                        urls.add(NativeImageStore.expose(this, data.getData(), "album"));
                    }
                    if (!urls.isEmpty()) { deliverNativeImages(urls, "import", "{}"); }
                } catch (Throwable t) {
                    Toast.makeText(this, "相册读取失败：" + t.getMessage(), Toast.LENGTH_LONG).show();
                }
            }
            return;
        }
        if (requestCode == REQ_CAMERA) {
            if (resultCode == RESULT_OK && data != null) {
                String meta;
                try {
                    JSONObject m = new JSONObject();
                    m.put("cropAspect", data.getStringExtra(CameraActivity.EXTRA_CROP_ASPECT));
                    m.put("dateStamp", data.getBooleanExtra(CameraActivity.EXTRA_DATE_STAMP, false));
                    m.put("dngUrl", data.getStringExtra(CameraActivity.EXTRA_DNG_URL));
                    m.put("lutName", data.getStringExtra(CameraActivity.EXTRA_LUT_NAME));
                    m.put("lutIntensity", data.getFloatExtra(CameraActivity.EXTRA_LUT_INTENSITY, 1f));
                    m.put("zoom", data.getFloatExtra(CameraActivity.EXTRA_ZOOM, 1f));
                    m.put("dngDeveloped", false); // Android 端没有本地 DNG 解码器，只保留原件
                    meta = m.toString();
                } catch (Throwable t) {
                    meta = "{}";
                }
                deliverNativeImage(data.getStringExtra(CameraActivity.EXTRA_IMAGE_URL),
                        data.getStringExtra(CameraActivity.EXTRA_KIND) == null ? "camera"
                                : data.getStringExtra(CameraActivity.EXTRA_KIND), meta);
            }
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_CAMERA_PERMISSION) {
            if (grantResults != null && grantResults.length > 0
                    && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
                launchCamera(pendingCameraPayload);
            } else {
                Toast.makeText(this, "相机权限被拒绝；可在系统设置里允许「相机」后重试",
                        Toast.LENGTH_LONG).show();
            }
        }
    }

    @Override
    public void onBackPressed() {
        if (webView == null) {
            finish();
            return;
        }
        try {
            webView.evaluateJavascript(BACK_JS, value -> runOnUiThread(() -> {
                String state = value == null ? "home" : value.replace("\"", "");
                if ("panel".equals(state) || "step".equals(state)) {
                    return;
                }
                long now = System.currentTimeMillis();
                if (now - lastBackPress <= 2000L) {
                    finish();
                } else {
                    lastBackPress = now;
                    Toast.makeText(MainActivity.this, "再按一次退出 FilmLab", Toast.LENGTH_SHORT).show();
                }
            }));
        } catch (Throwable t) {
            long now = System.currentTimeMillis();
            if (now - lastBackPress <= 2000L) {
                finish();
            } else {
                lastBackPress = now;
                Toast.makeText(this, "再按一次退出 FilmLab", Toast.LENGTH_SHORT).show();
            }
        }
    }

    @Override
    protected void onDestroy() {
        synchronized (saves) {
            for (SaveSession s : saves.values()) {
                try {
                    s.out.close();
                } catch (Throwable ignored) {
                }
                try {
                    s.temp.delete();
                } catch (Throwable ignored) {
                }
            }
            saves.clear();
        }
        if (webView != null) {
            try {
                webView.removeJavascriptInterface("FLMobileBridge");
                webView.stopLoading();
                webView.loadUrl("about:blank");
                webView.destroy();
            } catch (Throwable ignored) {
            }
            webView = null;
        }
        super.onDestroy();
    }

    private final class MobileBridge {
        @JavascriptInterface
        public String pickImage() {
            try {
                runOnUiThread(MainActivity.this::launchNativePicker);
                return ok("picker");
            } catch (Throwable t) {
                return error("PICK_FAILED:" + t.getMessage());
            }
        }

        @JavascriptInterface
        public String openCamera(String payload) {
            try {
                pendingCameraPayload = payload == null ? "{}" : payload;
                runOnUiThread(MainActivity.this::requestCameraAndLaunch);
                return ok("camera");
            } catch (Throwable t) {
                return error("CAMERA_FAILED:" + t.getMessage());
            }
        }

        @JavascriptInterface
        public String beginSave(String filename, String mime, String meta) {
            try {
                String id = UUID.randomUUID().toString();
                String safeName = sanitize(filename);
                if (safeName.length() == 0) {
                    safeName = "Filmlab_" + new SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US)
                            .format(new Date()) + ".jpg";
                }
                File temp = new File(getCacheDir(), "save_" + id + ".tmp");
                SaveSession session = new SaveSession();
                session.temp = temp;
                session.out = new FileOutputStream(temp);
                session.name = safeName;
                session.mime = mime == null || mime.length() == 0 ? "image/jpeg" : mime;
                session.meta = meta == null ? "{}" : meta;
                synchronized (saves) {
                    saves.put(id, session);
                }
                return id;
            } catch (Throwable t) {
                return error("BEGIN_SAVE:" + t.getClass().getSimpleName() + ":" + t.getMessage());
            }
        }

        @JavascriptInterface
        public String appendSaveChunk(String id, String base64Chunk) {
            SaveSession session;
            synchronized (saves) {
                session = saves.get(id);
            }
            if (session == null || base64Chunk == null) {
                return error("SAVE_SESSION_NOT_FOUND");
            }
            try {
                byte[] bytes = Base64.decode(base64Chunk, Base64.DEFAULT);
                synchronized (session) {
                    session.out.write(bytes);
                    session.bytes += bytes.length;
                }
                return ok("chunk");
            } catch (Throwable t) {
                return error("APPEND_SAVE:" + t.getClass().getSimpleName() + ":" + t.getMessage());
            }
        }

        @JavascriptInterface
        public String abortSave(String id) {
            SaveSession session;
            synchronized (saves) {
                session = saves.remove(id);
            }
            if (session == null) { return ok("abort-none"); }
            try {
                synchronized (session) {
                    try { session.out.flush(); } catch (Throwable ignored) { }
                    try { session.out.close(); } catch (Throwable ignored) { }
                }
                session.temp.delete();
                return ok("abort");
            } catch (Throwable t) {
                return error("ABORT_SAVE:" + t.getClass().getSimpleName() + ":" + t.getMessage());
            }
        }

        @JavascriptInterface
        public String commitSave(String id) {
            SaveSession session;
            synchronized (saves) {
                session = saves.remove(id);
            }
            if (session == null) {
                return error("SAVE_SESSION_NOT_FOUND");
            }
            try {
                synchronized (session) {
                    session.out.flush();
                    session.out.close();
                }
                if (session.bytes < 200) {
                    session.temp.delete();
                    return error("EMPTY_IMAGE");
                }
                Uri uri = Build.VERSION.SDK_INT >= 29
                        ? saveScopedFile(session.temp, session.name, session.mime)
                        : saveLegacyFile(session.temp, session.name, session.mime);
                JSONObject result = new JSONObject();
                result.put("ok", true);
                result.put("uri", uri.toString());
                result.put("name", session.name);
                result.put("mime", session.mime);
                result.put("path", "Pictures/FilmLab/" + session.name);
                result.put("bytes", session.bytes);
                runOnUiThread(() -> Toast.makeText(MainActivity.this,
                        "已存至系统相册 Pictures/FilmLab", Toast.LENGTH_SHORT).show());
                return result.toString();
            } catch (Throwable t) {
                return error("COMMIT_SAVE:" + t.getClass().getSimpleName() + ":" + t.getMessage());
            } finally {
                session.temp.delete();
            }
        }

        @JavascriptInterface
        public String shareImage(String uri, String filename, String mime) {
            try {
                runOnUiThread(() -> shareSaved(uri, filename, mime));
                return ok("share");
            } catch (Throwable t) {
                return error("SHARE_FAILED:" + t.getMessage());
            }
        }

        @JavascriptInterface
        public String saveImage(String dataUrl, String filename, String mimeOrMeta) {
            try {
                if (dataUrl == null || dataUrl.length() < 80) {
                    return error("EMPTY_DATA");
                }
                String mime = "image/jpeg";
                String payload = dataUrl.trim();
                if (payload.startsWith("data:")) {
                    int comma = payload.indexOf(',');
                    if (comma < 0 || payload.indexOf(";base64") < 0) {
                        return error("UNSUPPORTED_DATA_URL");
                    }
                    String header = payload.substring(5, comma);
                    int semi = header.indexOf(';');
                    if (semi > 0) {
                        mime = header.substring(0, semi);
                    }
                    payload = payload.substring(comma + 1);
                } else if (payload.startsWith("blob:") || payload.startsWith("http")) {
                    return error("UNSUPPORTED_DATA_URL");
                } else if (mimeOrMeta != null && mimeOrMeta.startsWith("{")) {
                    try {
                        String parsed = new JSONObject(mimeOrMeta).optString("mime", "");
                        if (parsed.contains("/")) {
                            mime = parsed;
                        }
                    } catch (Throwable ignored) {
                    }
                }
                String safeName = sanitize(filename);
                if (safeName.length() == 0) {
                    safeName = "Filmlab_" + new SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(new Date()) + ".jpg";
                }
                byte[] bytes = Base64.decode(payload, Base64.DEFAULT);
                if (bytes.length < 200) {
                    return error("EMPTY_IMAGE");
                }
                Uri uri = Build.VERSION.SDK_INT >= 29
                        ? saveScoped(bytes, safeName, mime)
                        : saveLegacy(bytes, safeName, mime);
                JSONObject result = new JSONObject();
                result.put("ok", true);
                result.put("uri", uri.toString());
                result.put("name", safeName);
                result.put("mime", mime);
                result.put("path", "Pictures/FilmLab/" + safeName);
                result.put("bytes", bytes.length);
                runOnUiThread(() -> Toast.makeText(MainActivity.this,
                        "已保存至系统相册", Toast.LENGTH_SHORT).show());
                return result.toString();
            } catch (Throwable e) {
                return error(e.getClass().getSimpleName() + ":" + e.getMessage());
            }
        }
    }

    private Uri saveScopedFile(File src, String name, String mime) throws Exception {
        ContentValues values = new ContentValues();
        values.put(MediaStore.Images.Media.DISPLAY_NAME, name);
        values.put(MediaStore.Images.Media.MIME_TYPE, mime);
        values.put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/FilmLab");
        values.put(MediaStore.Images.Media.IS_PENDING, 1);
        Uri uri = getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
        if (uri == null) {
            throw new IllegalStateException("MediaStore insert returned null");
        }
        try {
            try (InputStream in = new FileInputStream(src);
                 OutputStream out = getContentResolver().openOutputStream(uri)) {
                if (out == null) {
                    throw new IllegalStateException("MediaStore openOutputStream returned null");
                }
                copyStream(in, out);
                out.flush();
            }
            values.clear();
            values.put(MediaStore.Images.Media.IS_PENDING, 0);
            int updated = getContentResolver().update(uri, values, null, null);
            if (updated <= 0) {
                throw new IllegalStateException("MediaStore IS_PENDING clear failed");
            }
            return uri;
        } catch (Throwable t) {
            // 任何写入/update 失败都必须删除 pending 项，不能留孤儿。
            try { getContentResolver().delete(uri, null, null); } catch (Throwable ignored) { }
            throw t;
        }
    }

    private Uri saveLegacyFile(File src, String name, String mime) throws Exception {
        if (checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE)
                != PackageManager.PERMISSION_GRANTED) {
            runOnUiThread(() -> requestPermissions(
                    new String[]{Manifest.permission.WRITE_EXTERNAL_STORAGE}, REQ_WRITE_LEGACY));
            throw new SecurityException("WRITE_EXTERNAL_STORAGE permission required");
        }
        File dir = new File(Environment.getExternalStoragePublicDirectory(
                Environment.DIRECTORY_PICTURES), "FilmLab");
        if (!dir.exists() && !dir.mkdirs()) {
            throw new IllegalStateException("Cannot create " + dir.getAbsolutePath());
        }
        File file = new File(dir, name);
        int index = 1;
        while (file.exists()) {
            String base = name;
            String ext = "";
            int dot = name.lastIndexOf('.');
            if (dot > 0) {
                base = name.substring(0, dot);
                ext = name.substring(dot);
            }
            file = new File(dir, base + "_" + index + ext);
            index++;
        }
        try (InputStream in = new FileInputStream(src);
             FileOutputStream out = new FileOutputStream(file)) {
            copyStream(in, out);
            out.flush();
        }
        android.media.MediaScannerConnection.scanFile(this,
                new String[]{file.getAbsolutePath()}, new String[]{mime}, null);
        return Uri.fromFile(file);
    }

    private static void copyStream(InputStream in, OutputStream out) throws IOException {
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) > 0) {
            out.write(buf, 0, n);
        }
    }

    private static final class SaveSession {
        File temp;
        FileOutputStream out;
        String name;
        String mime;
        String meta;
        long bytes;
    }

    private static String ok(String action) {
        try {
            JSONObject o = new JSONObject();
            o.put("ok", true);
            o.put("action", action == null ? "" : action);
            return o.toString();
        } catch (Throwable e) {
            return "{\"ok\":true}";
        }
    }

    private Uri saveScoped(byte[] bytes, String name, String mime) throws Exception {
        ContentValues values = new ContentValues();
        values.put(MediaStore.Images.Media.DISPLAY_NAME, name);
        values.put(MediaStore.Images.Media.MIME_TYPE, mime);
        values.put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/FilmLab");
        values.put(MediaStore.Images.Media.IS_PENDING, 1);
        Uri uri = getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
        if (uri == null) {
            throw new IllegalStateException("MediaStore insert returned null");
        }
        try {
            try (OutputStream out = getContentResolver().openOutputStream(uri)) {
                if (out == null) {
                    throw new IllegalStateException("MediaStore openOutputStream returned null");
                }
                out.write(bytes);
                out.flush();
            }
            values.clear();
            values.put(MediaStore.Images.Media.IS_PENDING, 0);
            int updated = getContentResolver().update(uri, values, null, null);
            if (updated <= 0) {
                throw new IllegalStateException("MediaStore IS_PENDING clear failed");
            }
            return uri;
        } catch (Throwable t) {
            try { getContentResolver().delete(uri, null, null); } catch (Throwable ignored) { }
            throw t;
        }
    }

    private Uri saveLegacy(byte[] bytes, String name, String mime) throws Exception {
        if (checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE)
                != PackageManager.PERMISSION_GRANTED) {
            runOnUiThread(() -> requestPermissions(
                    new String[]{Manifest.permission.WRITE_EXTERNAL_STORAGE}, REQ_WRITE_LEGACY));
            throw new SecurityException("WRITE_EXTERNAL_STORAGE permission required");
        }
        File dir = new File(Environment.getExternalStoragePublicDirectory(
                Environment.DIRECTORY_PICTURES), "FilmLab");
        if (!dir.exists() && !dir.mkdirs()) {
            throw new IllegalStateException("Cannot create " + dir.getAbsolutePath());
        }
        File file = new File(dir, name);
        int index = 1;
        while (file.exists()) {
            String base = name;
            String ext = "";
            int dot = name.lastIndexOf('.');
            if (dot > 0) {
                base = name.substring(0, dot);
                ext = name.substring(dot);
            }
            file = new File(dir, base + "_" + index + ext);
            index++;
        }
        try (FileOutputStream out = new FileOutputStream(file)) {
            out.write(bytes);
            out.flush();
        }
        android.media.MediaScannerConnection.scanFile(this,
                new String[]{file.getAbsolutePath()}, new String[]{mime}, null);
        return Uri.fromFile(file);
    }

    private static String sanitize(String name) {
        if (name == null) {
            return "";
        }
        String n = name.replaceAll("[\\\\/:*?\"<>|\\s]+", "_");
        if (!n.toLowerCase(Locale.US).endsWith(".jpg")
                && !n.toLowerCase(Locale.US).endsWith(".jpeg")
                && !n.toLowerCase(Locale.US).endsWith(".png")
                && !n.toLowerCase(Locale.US).endsWith(".webp")) {
            n = n + ".jpg";
        }
        return n.length() > 120 ? n.substring(n.length() - 120) : n;
    }

    private static String error(String message) {
        try {
            JSONObject o = new JSONObject();
            o.put("ok", false);
            o.put("error", message == null ? "UNKNOWN" : message);
            return o.toString();
        } catch (Throwable e) {
            return "{\"ok\":false,\"error\":\"UNKNOWN\"}";
        }
    }
}
