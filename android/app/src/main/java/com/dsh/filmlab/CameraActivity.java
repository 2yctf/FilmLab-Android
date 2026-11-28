package com.dsh.filmlab;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.Rect;
import android.graphics.RectF;
import android.graphics.Shader;
import android.graphics.SurfaceTexture;
import android.graphics.drawable.GradientDrawable;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.net.Uri;
import android.opengl.GLSurfaceView;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.util.Base64;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.HapticFeedbackConstants;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.widget.HorizontalScrollView;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.Switch;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;

/**
 * R12-M5 native film camera. Pure Android framework + Canvas/Drawable/Sensor.
 * No AndroidX, no CameraX, no mediapipe.
 */
public class CameraActivity extends Activity implements CameraController.Callback {
    public static final String EXTRA_PAYLOAD = "com.dsh.filmlab.extra.CAMERA_PAYLOAD";
    public static final String EXTRA_PAYLOAD_PATH = "com.dsh.filmlab.extra.CAMERA_PAYLOAD_PATH";
    public static final String EXTRA_IMAGE_URL = "com.dsh.filmlab.extra.IMAGE_URL";
    public static final String EXTRA_DNG_URL = "com.dsh.filmlab.extra.DNG_URL";
    public static final String EXTRA_KIND = "com.dsh.filmlab.extra.KIND";
    public static final String EXTRA_CROP_ASPECT = "com.dsh.filmlab.extra.CROP_ASPECT";
    public static final String EXTRA_DATE_STAMP = "com.dsh.filmlab.extra.DATE_STAMP";
    public static final String EXTRA_LUT_NAME = "com.dsh.filmlab.extra.LUT_NAME";
    public static final String EXTRA_LUT_INTENSITY = "com.dsh.filmlab.extra.LUT_INTENSITY";
    public static final String EXTRA_ZOOM = "com.dsh.filmlab.extra.ZOOM";

    private static final int REQ_CAMERA = 2101;
    private static final int REQ_GALLERY = 2102;

    private FrameLayout root;
    private GLSurfaceView glView;
    private CameraGlRenderer renderer;
    private CameraController controller;
    private SurfaceTexture surfaceTexture;
    private boolean surfaceReady, permissionAsked, cameraReady, useFront, flashAvailable = true, activityResumed;
    private Runnable captureTimeout;
    private String payload = "{}", lutName = "";
    private float lutIntensity = 1f;
    private int flashMode, timerMode, aspectIndex, gridMode;
    private int ev, evMin, evMax, sensorOrientation = 90;
    private float evStep = 1f;
    private boolean rawSupported, rawMode, dateStamp, haptic = true, burstMode;
    private boolean countdownActive;
    private int countdownValue;
    private float zoom = 1f, minZoom = 1f;
    private long lastHaptic;

    private LinearLayout topBar, bottomRow, controlBand, zoomBar, zoomStrip, chipsRow;
    private TextView closeBtn, flashBtn, timerBtn, aspectBtn, gridBtn, gearBtn, switchBtn, recentBtn;
    private TextView rawChip, dateChip, foldChip, filmNameView;
    private ImageView recentThumb;
    private FrameLayout leftSlotBox;
    private int leftSlot, rightSlot; // 0 recent / 1 gallery / 2 film fold / 3 blank; 0 flip / 1 timer / 2 flash / 3 blank
    private Switch settingsRawSwitch;
    private final java.util.Map<String, Switch> styleSwitches = new java.util.HashMap<>();
    private ShutterView shutterView;
    private OverlayView overlay;
    private View flashOverlay;
    private HorizontalScrollView filmScroll;
    private LinearLayout filmList;
    private SettingsPanel settingsPanel;
    private View permissionGate;
    private MiniSlider intensitySlider;
    private TextView intensityLabel;

    private final List<Film> films = new ArrayList<>();
    private int filmIndex = -1;
    private float lastEvY = -1;

    private String lastJpgUrl, lastDngUrl;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private Runnable evHide;
    private Runnable longPress;
    private SensorManager sensorManager;
    private Sensor sensor;
    private float tilt;
    private SharedPreferences prefs;

    private static class Film {
        String name;
        int size;
        byte[] bytes;
        Film(String n, int s, byte[] b) { name = n; size = s; bytes = b; }
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        prefs = getSharedPreferences("filmlab_camera", MODE_PRIVATE);
        loadPrefs();
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        setupFullscreen();
        buildUi();
        readPayload();
        applyPayload();
        ensureCameraPermission();
        sensorManager = (SensorManager) getSystemService(SENSOR_SERVICE);
        if (sensorManager != null) {
            sensor = sensorManager.getDefaultSensor(Sensor.TYPE_ACCELEROMETER);
        }
    }

    private void loadPrefs() {
        flashMode = prefs.getInt("flash", 0);
        timerMode = prefs.getInt("timer", 0);
        aspectIndex = prefs.getInt("aspect", 0);
        gridMode = prefs.getInt("grid", 0);
        rawMode = prefs.getBoolean("raw", false);
        dateStamp = prefs.getBoolean("date", false);
        haptic = prefs.getBoolean("haptic", true);
        burstMode = prefs.getBoolean("burst", false);
        zoom = prefs.getFloat("zoom", 1f);
        leftSlot = clampSlot(prefs.getInt("uiLeftSlot", 0), 3);
        rightSlot = clampSlot(prefs.getInt("uiRightSlot", 0), 3);
    }

    private int clampSlot(int v, int max) { return Math.max(0, Math.min(max, v)); }

    private void savePrefs() {
        prefs.edit().putInt("flash", flashMode).putInt("timer", timerMode)
                .putInt("aspect", aspectIndex).putInt("grid", gridMode)
                .putBoolean("raw", rawMode).putBoolean("date", dateStamp)
                .putBoolean("haptic", haptic).putBoolean("burst", burstMode)
                .putFloat("zoom", zoom).apply();
    }

    private void saveUiPrefs() {
        if (settingsPanel == null) { return; }
        prefs.edit().putInt("uiStyle", settingsPanel.style)
                .putInt("uiHand", settingsPanel.hand)
                .putBoolean("uiStrip", settingsPanel.showFilmStrip)
                .putBoolean("uiZoom", settingsPanel.showZoom)
                .putBoolean("uiIntensity", settingsPanel.showIntensity)
                .putBoolean("uiLevel", settingsPanel.showLevel)
                .putBoolean("uiGrid", settingsPanel.showGrid)
                .apply();
    }

    private void setupFullscreen() {
        try {
            Window w = getWindow();
            w.setStatusBarColor(Color.TRANSPARENT);
            w.setNavigationBarColor(Color.TRANSPARENT);
            if (Build.VERSION.SDK_INT >= 30) {
                w.setDecorFitsSystemWindows(false);
                if (w.getInsetsController() != null) {
                    w.getInsetsController().setSystemBarsAppearance(0,
                            android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                                    | android.view.WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS);
                }
            } else {
                w.getDecorView().setSystemUiVisibility(
                        View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                                | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
            }
        } catch (Throwable ignored) { }
    }

    private void buildUi() {
        root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);
        setContentView(root, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        glView = new GLSurfaceView(this);
        glView.setEGLContextClientVersion(2);
        glView.setEGLConfigChooser(8, 8, 8, 8, 16, 0);
        renderer = new CameraGlRenderer(texture -> runOnUiThread(() -> {
            surfaceTexture = texture;
            surfaceReady = true;
            startCameraIfAllowed();
        }));
        glView.setRenderer(renderer);
        glView.setRenderMode(GLSurfaceView.RENDERMODE_CONTINUOUSLY);
        root.addView(glView, match());

        overlay = new OverlayView(this);
        overlay.setClickable(true);
        overlay.setFocusable(true);
        root.addView(overlay, match());
        overlay.setOnTouchListener(new FocusTouch());

        flashOverlay = new View(this);
        flashOverlay.setBackgroundColor(Color.WHITE);
        flashOverlay.setAlpha(0f);
        flashOverlay.setClickable(false);
        root.addView(flashOverlay, match());

        buildTopBar();
        buildFilmStrip();
        buildBottomBar();
        buildZoomBar();
        buildSettingsPanel();

        root.setOnApplyWindowInsetsListener((v, insets) -> {
            try {
                int top, bottom;
                if (Build.VERSION.SDK_INT >= 30) {
                    android.graphics.Insets bars = insets.getInsets(
                            WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                    top = bars.top;
                    bottom = bars.bottom;
                } else {
                    top = insets.getSystemWindowInsetTop();
                    bottom = insets.getSystemWindowInsetBottom();
                }
                topBar.setPadding(dp(8), top + dp(8), dp(8), dp(6));
                bottomRow.setPadding(dp(12), dp(6), dp(12), dp(10));
                bottomRow.setPadding(dp(12), dp(6), dp(12), bottom + dp(10));
            } catch (Throwable ignored) { }
            return insets;
        });
        root.requestApplyInsets();
        applyVisibility();
    }

    private FrameLayout.LayoutParams match() {
        return new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT);
    }

    private void buildTopBar() {
        topBar = new LinearLayout(this);
        topBar.setOrientation(LinearLayout.HORIZONTAL);
        topBar.setGravity(Gravity.CENTER_VERTICAL);
        topBar.setMinimumHeight(dp(48));
        GradientDrawable bg = new GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM,
                new int[]{0xAA000000, 0x55000000, 0x00000000});
        topBar.setBackground(bg);
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.TOP);
        root.addView(topBar, lp);

        closeBtn = icon("✕");
        closeBtn.setOnClickListener(v -> finishCamera());
        topBar.addView(closeBtn, iconLp());

        View spacer = new View(this);
        topBar.addView(spacer, new LinearLayout.LayoutParams(0, 1, 1f));

        flashBtn = icon("⚡ 关");
        flashBtn.setOnClickListener(v -> cycleFlash());
        timerBtn = icon("⏱ 关");
        timerBtn.setOnClickListener(v -> cycleTimer());
        aspectBtn = icon("3:4");
        aspectBtn.setOnClickListener(v -> cycleAspect());
        gridBtn = icon("▦ 无");
        gridBtn.setOnClickListener(v -> cycleGrid());
        gearBtn = icon("⚙");
        gearBtn.setOnClickListener(v -> settingsPanel.show());
        for (TextView b : new TextView[]{flashBtn, timerBtn, aspectBtn, gridBtn, gearBtn}) {
            topBar.addView(b, iconLp());
        }
        refreshTopLabels();
    }

    private void buildBottomBar() {
        bottomRow = new LinearLayout(this);
        bottomRow.setOrientation(LinearLayout.HORIZONTAL);
        bottomRow.setGravity(Gravity.CENTER_VERTICAL);
        GradientDrawable bg = new GradientDrawable(GradientDrawable.Orientation.BOTTOM_TOP,
                new int[]{0xDD000000, 0x66000000, 0x00000000});
        bottomRow.setBackground(bg);
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(132), Gravity.BOTTOM);
        root.addView(bottomRow, lp);

        FrameLayout leftBox = new FrameLayout(this);
        leftSlotBox = leftBox;
        recentBtn = new TextView(this);
        recentBtn.setGravity(Gravity.CENTER);
        recentBtn.setText("▣");
        recentBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 22);
        recentBtn.setTextColor(0xFFE8D9BE);
        recentBtn.setBackground(round(0x55201A14, 0x66FFFFFF, 12));
        recentBtn.setOnClickListener(v -> openRecentOrGallery());
        leftBox.addView(recentBtn, new FrameLayout.LayoutParams(dp(52), dp(52), Gravity.CENTER));
        recentThumb = new ImageView(this);
        recentThumb.setScaleType(ImageView.ScaleType.CENTER_CROP);
        recentThumb.setAlpha(0f);
        recentThumb.setOnClickListener(v -> openRecentOrGallery());
        leftBox.addView(recentThumb, new FrameLayout.LayoutParams(dp(52), dp(52), Gravity.CENTER));
        LinearLayout.LayoutParams leftLp = new LinearLayout.LayoutParams(dp(64), dp(84));
        bottomRow.addView(leftBox, leftLp);

        View s1 = new View(this);
        bottomRow.addView(s1, new LinearLayout.LayoutParams(0, 1, 1f));

        shutterView = new ShutterView(this);
        shutterView.setOnClickListener(v -> takePhoto());
        bottomRow.addView(shutterView, new LinearLayout.LayoutParams(dp(86), dp(86)));

        View s2 = new View(this);
        bottomRow.addView(s2, new LinearLayout.LayoutParams(0, 1, 1f));

        switchBtn = new TextView(this);
        switchBtn.setGravity(Gravity.CENTER);
        switchBtn.setText("⟲");
        switchBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 24);
        switchBtn.setTextColor(Color.WHITE);
        switchBtn.setBackground(round(0x55201A14, 0x55FFFFFF, 26));
        switchBtn.setOnClickListener(v -> switchCamera());
        bottomRow.addView(switchBtn, new LinearLayout.LayoutParams(dp(52), dp(52)));
        applySlots();
    }

    /** 左/右副槽是真实动作，不是 Toast 占位；选完立即重排底栏并写 prefs。 */
    private void applySlots() {
        if (leftSlotBox != null) {
            leftSlotBox.setVisibility(leftSlot == 3 ? View.GONE : View.VISIBLE);
            if (leftSlot == 0) {
                recentBtn.setText("▣");
                recentBtn.setOnClickListener(v -> finishWithLast());
                if (recentThumb != null) { recentThumb.setOnClickListener(v -> finishWithLast()); }
            } else if (leftSlot == 1) {
                recentBtn.setText("▤");
                recentBtn.setOnClickListener(v -> openGalleryOnly());
                if (recentThumb != null) { recentThumb.setOnClickListener(v -> openGalleryOnly()); }
            } else if (leftSlot == 2) {
                recentBtn.setText("▾");
                recentBtn.setOnClickListener(v -> toggleFilmStrip());
            }
        }
        if (switchBtn != null) {
            switchBtn.setVisibility(rightSlot == 3 ? View.GONE : View.VISIBLE);
            if (rightSlot == 0) {
                switchBtn.setText("⟲");
                switchBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 24);
                switchBtn.setOnClickListener(v -> switchCamera());
            } else if (rightSlot == 1) {
                switchBtn.setText("⏱");
                switchBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 18);
                switchBtn.setOnClickListener(v -> cycleTimer());
            } else if (rightSlot == 2) {
                switchBtn.setText("⚡");
                switchBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 18);
                switchBtn.setOnClickListener(v -> cycleFlash());
            }
        }
        refreshTopLabels();
    }

    private void openGalleryOnly() {
        try {
            Intent i = new Intent(Intent.ACTION_GET_CONTENT);
            i.setType("image/*");
            startActivityForResult(i, REQ_GALLERY);
        } catch (Throwable t) {
            Toast.makeText(this, "系统没有相册选择器", Toast.LENGTH_SHORT).show();
        }
    }

    private void setLeftSlot(int v) {
        leftSlot = clampSlot(v, 3);
        prefs.edit().putInt("uiLeftSlot", leftSlot).apply();
        applySlots();
    }

    private void setRightSlot(int v) {
        rightSlot = clampSlot(v, 3);
        prefs.edit().putInt("uiRightSlot", rightSlot).apply();
        applySlots();
    }

    private void buildFilmStrip() {
        chipsRow = new LinearLayout(this);
        chipsRow.setOrientation(LinearLayout.HORIZONTAL);
        chipsRow.setGravity(Gravity.CENTER_VERTICAL);
        chipsRow.setPadding(0, 0, 0, 0);
        // 不再单独压在取景器上；由 buildZoomBar() 统一放进半透深色控制带。
        chipsRow.setBackground(null);

        filmNameView = new TextView(this);
        filmNameView.setTextColor(0xFFF4D3A9);
        filmNameView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10);
        filmNameView.setSingleLine(true);
        filmNameView.setEllipsize(android.text.TextUtils.TruncateAt.END);
        chipsRow.addView(filmNameView, new LinearLayout.LayoutParams(0, dp(30), 1f));

        rawChip = chip("RAW");
        rawChip.setOnClickListener(v -> {
            if (!rawSupported) {
                Toast.makeText(this, "此镜头不支持 RAW，已保留 JPG", Toast.LENGTH_SHORT).show();
                return;
            }
            rawMode = !rawMode;
            refreshChips();
            savePrefs();
        });
        dateChip = chip("DATE");
        dateChip.setOnClickListener(v -> { dateStamp = !dateStamp; refreshChips(); overlay.invalidate(); savePrefs(); });
        foldChip = chip("⚡");
        foldChip.setOnClickListener(v -> toggleFilmStrip());
        filmNameView.setBackground(round(0xAA201A14, 0x44FFFFFF, 10));
        filmNameView.setPadding(dp(7), 0, dp(7), 0);
        chipsRow.addView(rawChip, chipLp(52));
        chipsRow.addView(dateChip, chipLp(52));
        chipsRow.addView(foldChip, chipLp(38));

        filmScroll = new HorizontalScrollView(this);
        filmScroll.setHorizontalScrollBarEnabled(false);
        filmScroll.setFillViewport(false);
        GradientDrawable g = new GradientDrawable(GradientDrawable.Orientation.BOTTOM_TOP,
                new int[]{0xAA000000, 0x33000000, 0x00000000});
        filmScroll.setBackground(g);
        FrameLayout.LayoutParams filmLp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(92), Gravity.BOTTOM);
        filmLp.bottomMargin = dp(132);
        root.addView(filmScroll, filmLp);

        filmList = new LinearLayout(this);
        filmList.setOrientation(LinearLayout.HORIZONTAL);
        filmList.setPadding(dp(8), dp(4), dp(8), dp(4));
        filmList.setGravity(Gravity.CENTER_VERTICAL);
        filmScroll.addView(filmList, new HorizontalScrollView.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.MATCH_PARENT));
        refreshChips();
    }

    private void buildZoomBar() {
        // 一条半透深色控制带：变焦胶囊居中、浓度滑条、胶片名/RAW/DATE/⚡ 三层收在一起。
        controlBand = new LinearLayout(this);
        controlBand.setOrientation(LinearLayout.VERTICAL);
        controlBand.setGravity(Gravity.CENTER_HORIZONTAL);
        controlBand.setPadding(dp(8), dp(6), dp(8), dp(6));
        controlBand.setBackground(round(0xC214100C, 0x3DFFFFFF, 18));
        controlBand.setElevation(dp(4));
        FrameLayout.LayoutParams bandLp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(116), Gravity.BOTTOM);
        bandLp.leftMargin = dp(10);
        bandLp.rightMargin = dp(10);
        bandLp.bottomMargin = dp(226);
        root.addView(controlBand, bandLp);

        zoomStrip = new LinearLayout(this);
        zoomStrip.setOrientation(LinearLayout.HORIZONTAL);
        zoomStrip.setGravity(Gravity.CENTER_HORIZONTAL | Gravity.CENTER_VERTICAL);
        zoomStrip.setPadding(0, 0, 0, 0);
        controlBand.addView(zoomStrip, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, dp(30)));
        rebuildZoomChips();

        zoomBar = new LinearLayout(this);
        zoomBar.setOrientation(LinearLayout.HORIZONTAL);
        zoomBar.setGravity(Gravity.CENTER_VERTICAL);
        zoomBar.setPadding(0, 0, 0, 0);

        intensityLabel = chip("浓度 100%");
        intensityLabel.setTextSize(TypedValue.COMPLEX_UNIT_SP, 9);
        intensityLabel.setBackground(round(0x66201A14, 0x33FFFFFF, 12));
        zoomBar.addView(intensityLabel, chipLp(74));
        intensitySlider = new MiniSlider(this);
        intensitySlider.setValue(100);
        intensitySlider.setOnChange(v -> {
            float f = v / 100f;
            lutIntensity = f;
            if (renderer != null) { renderer.setLutIntensity(f); }
            intensityLabel.setText("浓度 " + Math.round(v) + "%");
        });
        zoomBar.addView(intensitySlider, new LinearLayout.LayoutParams(0, dp(34), 1f));
        controlBand.addView(zoomBar, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(38)));

        if (chipsRow != null) {
            chipsRow.setPadding(dp(2), 0, dp(2), 0);
            controlBand.addView(chipsRow, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, dp(32)));
        }
    }

    private void rebuildZoomChips() {
        if (zoomStrip == null) { return; }
        zoomStrip.removeAllViews();
        String[] labels = (controller != null && controller.hasUltraWide())
                ? new String[]{"0.6x", "1x", "2x", "4x"}
                : new String[]{"1x", "2x", "4x"};
        for (String s : labels) {
            TextView t = chip(s);
            t.setTextSize(TypedValue.COMPLEX_UNIT_SP, 9);
            t.setBackground(round(0xCC201A14, 0x66FFFFFF, 14));
            float z = Float.parseFloat(s.substring(0, s.length() - 1));
            t.setOnClickListener(v -> setZoom(z));
            zoomStrip.addView(t, chipLp(44));
        }
    }

    private void buildSettingsPanel() {
        settingsPanel = new SettingsPanel(this);
        root.addView(settingsPanel, match());
        settingsPanel.hide();
    }

    private void readPayload() {
        try {
            File f = new File(getCacheDir(), "camera_payload.json");
            if (getIntent() != null && getIntent().getStringExtra(EXTRA_PAYLOAD_PATH) != null) {
                f = new File(getIntent().getStringExtra(EXTRA_PAYLOAD_PATH));
            }
            if (f.exists() && f.length() > 0) {
                byte[] b = new byte[(int) f.length()];
                try (FileInputStream in = new FileInputStream(f)) { in.read(b); }
                payload = new String(b, "UTF-8");
            } else if (getIntent() != null && getIntent().getStringExtra(EXTRA_PAYLOAD) != null) {
                payload = getIntent().getStringExtra(EXTRA_PAYLOAD);
            }
        } catch (Throwable t) {
            payload = "{}";
        }
    }

    private void applyPayload() {
        try {
            JSONObject o = new JSONObject(payload == null ? "{}" : payload);
            lutName = o.optString("lutName", "");
            lutIntensity = (float) Math.max(0.0, Math.min(1.0, o.optDouble("uLutIntensity", 1.0)));
            if (renderer != null) { renderer.setLutIntensity(lutIntensity); }
            films.clear();
            JSONArray arr = o.optJSONArray("strips");
            if (arr != null) {
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject e = arr.optJSONObject(i);
                    if (e == null) { continue; }
                    int n = e.optInt("size", 0);
                    String b64 = e.optString("b64", "");
                    if (n < 2 || b64.length() == 0) { continue; }
                    byte[] bytes = Base64.decode(b64, Base64.DEFAULT);
                    if (bytes.length >= n * n * n * 3) {
                        films.add(new Film(e.optString("name", "Film"), n, bytes));
                    }
                }
            }
            if (films.isEmpty()) {
                int n = o.optInt("lutSize", 0);
                String b64 = o.optString("lutB64", "");
                if (n >= 2 && b64.length() > 0) {
                    byte[] bytes = Base64.decode(b64, Base64.DEFAULT);
                    if (bytes.length >= n * n * n * 3) {
                        films.add(new Film(lutName.length() == 0 ? "Portra 400" : lutName, n, bytes));
                    }
                }
            }
            String def = o.optString("defaultFilm", "Portra 400");
            int idx = 0;
            for (int i = 0; i < films.size(); i++) {
                if (films.get(i).name.equals(def)) { idx = i; break; }
            }
            if (!films.isEmpty()) { selectFilm(idx, false); }
            renderer.setTone((float) o.optDouble("exposure", 0.0),
                    (float) o.optDouble("contrast", 0.0),
                    (float) o.optDouble("saturation", 0.0),
                    (float) o.optDouble("vignette", 0.0));
        } catch (Throwable ignored) {
            lutName = "Portra 400";
        }
        rebuildFilmCards();
        refreshTopLabels();
    }

    private void rebuildFilmCards() {
        if (filmList == null) { return; }
        filmList.removeAllViews();
        TextView original = new TextView(this);
        original.setText("原图");
        original.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10);
        original.setTextColor(Color.WHITE);
        original.setGravity(Gravity.CENTER);
        original.setBackground(round(0x33111111, 0x44FFFFFF, 10));
        original.setOnClickListener(v -> selectFilm(-1, true));
        filmList.addView(original, new LinearLayout.LayoutParams(dp(54), dp(74)));
        for (int i = 0; i < films.size(); i++) {
            Film f = films.get(i);
            FilmCard card = new FilmCard(this, f.name, i);
            final int index = i;
            card.setOnClickListener(v -> selectFilm(index, true));
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(dp(60), dp(76));
            lp.setMargins(dp(3), 0, dp(3), 0);
            filmList.addView(card, lp);
        }
        updateFilmSelection();
    }

    private void selectFilm(int index, boolean haptic) {
        filmIndex = index;
        if (index >= 0 && index < films.size()) {
            Film f = films.get(index);
            renderer.setLut(f.bytes, f.size);
            lutName = f.name;
        } else {
            renderer.setLut(null, 0);
            lutName = "原图";
        }
        updateFilmSelection();
        refreshTopLabels();
        if (haptic) { tapFeedback(); }
    }

    private void updateFilmSelection() {
        if (filmList == null) { return; }
        for (int i = 0; i < filmList.getChildCount(); i++) {
            View v = filmList.getChildAt(i);
            if (v instanceof FilmCard) {
                ((FilmCard) v).setPicked(((FilmCard) v).index == filmIndex);
            } else {
                v.setSelected(filmIndex < 0);
            }
        }
    }

    private void cycleFlash() {
        flashMode = (flashMode + 1) % 4;
        if (controller != null) { controller.setFlashMode(flashMode); }
        refreshTopLabels();
        savePrefs();
        tapFeedback();
    }

    private void cycleTimer() {
        timerMode = (timerMode + 1) % 3;
        refreshTopLabels();
        savePrefs();
        tapFeedback();
    }

    private void cycleAspect() {
        aspectIndex = (aspectIndex + 1) % 4;
        applyAspect();
        refreshTopLabels();
        savePrefs();
        tapFeedback();
    }

    private void cycleGrid() {
        gridMode = (gridMode + 1) % 3;
        overlay.setGrid(gridMode);
        refreshTopLabels();
        savePrefs();
        tapFeedback();
    }

    private void applyAspect() {
        float r = aspectRatio();
        if (renderer != null) { renderer.setTargetAspect(r); }
        if (controller != null) { controller.setPreviewAspect(r); }
        overlay.setAspect(r, aspectIndex == 3);
    }

    private float aspectRatio() {
        if (aspectIndex == 0) { return 3f / 4f; }
        if (aspectIndex == 1) { return 1f; }
        if (aspectIndex == 2) { return 16f / 9f; }
        int w = overlay.getWidth() > 0 ? overlay.getWidth() : getResources().getDisplayMetrics().widthPixels;
        int h = overlay.getHeight() > 0 ? overlay.getHeight() : getResources().getDisplayMetrics().heightPixels;
        return (float) w / Math.max(1, h);
    }

    private void refreshTopLabels() {
        if (flashBtn != null) {
            String[] f = {"⚡ 关", "⚡ 自动", "⚡ 开", "手电"};
            flashBtn.setText(f[Math.max(0, Math.min(3, flashMode))]);
            flashBtn.setEnabled(flashAvailable);
            flashBtn.setAlpha(!flashAvailable ? 0.25f : (flashMode == 0 ? 0.72f : 1f));
        }
        if (timerBtn != null) {
            timerBtn.setText(timerMode == 0 ? "⏱ 关" : timerMode == 1 ? "⏱ 3s" : "⏱ 10s");
            timerBtn.setAlpha(timerMode == 0 ? 0.72f : 1f);
        }
        if (aspectBtn != null) {
            aspectBtn.setText(aspectIndex == 0 ? "3:4" : aspectIndex == 1 ? "1:1"
                    : aspectIndex == 2 ? "16:9" : "全屏");
        }
        if (gridBtn != null) {
            gridBtn.setText(gridMode == 0 ? "▦ 无" : gridMode == 1 ? "▦ 九宫" : "▦ 水平");
        }
        if (filmNameView != null) {
            filmNameView.setText(lutName == null || lutName.length() == 0 ? "精选胶片 · 原图" : lutName);
        }
    }

    private void refreshChips() {
        if (rawChip != null) {
            rawChip.setText(rawSupported ? (rawMode ? "RAW" : "JPG") : "JPG");
            rawChip.setEnabled(rawSupported);
            rawChip.setAlpha(rawSupported ? (rawMode ? 1f : 0.72f) : 0.30f);
        }
        if (settingsRawSwitch != null) {
            settingsRawSwitch.setEnabled(rawSupported);
            settingsRawSwitch.setChecked(rawSupported && rawMode);
            settingsRawSwitch.setAlpha(rawSupported ? 1f : 0.35f);
        }
        if (dateChip != null) { dateChip.setAlpha(dateStamp ? 1f : 0.55f); }
        if (intensitySlider != null && films.isEmpty()) { intensitySlider.setAlpha(0.3f); }
    }

    private void toggleFilmStrip() {
        if (filmScroll == null) { return; }
        boolean show = filmScroll.getVisibility() != View.VISIBLE;
        filmScroll.setVisibility(show ? View.VISIBLE : View.GONE);
        chipsRow.setVisibility(show ? View.VISIBLE : View.GONE);
        foldChip.setText(show ? "⚡" : "▾");
    }

    private void setZoom(float z) {
        zoom = Math.max(minZoom, Math.min(8f, z));
        if (controller != null) { controller.setZoom(zoom); }
        savePrefs();
        tapFeedback();
    }

    private void takePhoto() {
        if (!cameraReady || controller == null) {
            Toast.makeText(this, "取景器还在准备", Toast.LENGTH_SHORT).show();
            return;
        }
        if (countdownActive) { cancelCountdown(); return; }
        if (timerMode > 0) {
            startCountdown(timerMode == 1 ? 3 : 10);
        } else {
            doCapture();
        }
    }

    private void startCountdown(int seconds) {
        countdownActive = true;
        countdownValue = seconds;
        overlay.setCountdown(seconds);
        tapFeedback();
        tickCountdown();
    }

    private void tickCountdown() {
        if (!countdownActive) { return; }
        if (countdownValue <= 0) {
            countdownActive = false;
            overlay.setCountdown(-1);
            doCapture();
            return;
        }
        overlay.setCountdown(countdownValue);
        countdownValue--;
        ui.postDelayed(this::tickCountdown, 1000);
    }

    private void cancelCountdown() {
        countdownActive = false;
        countdownValue = 0;
        overlay.setCountdown(-1);
        Toast.makeText(this, "倒计时已取消", Toast.LENGTH_SHORT).show();
    }

    private void doCapture() {
        if (controller == null) { return; }
        cameraReady = false;
        if (captureTimeout != null) { ui.removeCallbacks(captureTimeout); }
        captureTimeout = () -> {
            if (!isFinishing() && controller != null) {
                cameraReady = true;
                refreshChips();
                Toast.makeText(this, "拍摄超时，快门已恢复，请重试", Toast.LENGTH_LONG).show();
            }
        };
        ui.postDelayed(captureTimeout, 18000);
        tapFeedback();
        animateShutter();
        flashOverlay.animate().cancel();
        flashOverlay.setAlpha(0.42f);
        flashOverlay.animate().alpha(0f).setDuration(220).start();
        controller.capture(rawMode && rawSupported);
    }

    private void animateShutter() {
        shutterView.animate().scaleX(0.90f).scaleY(0.90f).setDuration(80)
                .withEndAction(() -> shutterView.animate().scaleX(1f).scaleY(1f).setDuration(120).start())
                .start();
    }

    private void tapFeedback() {
        long now = System.currentTimeMillis();
        if (haptic && now - lastHaptic > 120) {
            try { root.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP); } catch (Throwable ignored) { }
            lastHaptic = now;
        }
    }

    private void switchCamera() {
        if (!cameraReady || controller == null) { return; }
        useFront = !useFront;
        controller.close();
        controller = null;
        cameraReady = false;
        overlay.setLocked(false);
        ui.postDelayed(this::startCameraIfAllowed, 220);
        tapFeedback();
        Toast.makeText(this, useFront ? "前置镜头" : "后置镜头", Toast.LENGTH_SHORT).show();
    }

    @Override
    public void onReady(int previewW, int previewH, int orientation,
                        boolean flashAvailable, boolean rawOk, int min, int max, float step) {
        // Camera2 的 onConfigured 回调跑在后台 Handler 线程；这里所有 View 操作
        // （rebuildZoomChips / refreshChips / refreshTopLabels）必须切回 UI 线程，
        // 否则 CalledFromWrongThreadException 会让变焦胶囊整排消失且 cameraReady
        // 永远停在 false。
        runOnUiThread(() -> {
            sensorOrientation = orientation;
            rawSupported = rawOk;
            this.flashAvailable = flashAvailable;
            evMin = min;
            evMax = max;
            evStep = step > 0f ? step : 1f;
            renderer.setPreviewSize(previewW, previewH);
            applyAspect();
            int display = 0;
            try {
                int r = getWindowManager().getDefaultDisplay().getRotation();
                display = r == android.view.Surface.ROTATION_90 ? 90
                        : r == android.view.Surface.ROTATION_180 ? 180
                        : r == android.view.Surface.ROTATION_270 ? 270 : 0;
            } catch (Throwable ignored) { }
            int rot = useFront ? (sensorOrientation + display) % 360
                    : (sensorOrientation - display + 360) % 360;
            renderer.setRotation(rot, useFront);
            if (controller != null) {
                minZoom = controller.getMinZoom();
                controller.setPreviewAspect(aspectRatio());
                controller.setEv(ev);
                controller.setFlashMode(flashMode);
                controller.setZoom(zoom);
            }
            zoom = Math.max(minZoom, zoom);
            rebuildZoomChips();
            cameraReady = controller != null;
            refreshChips();
            refreshTopLabels();
            overlay.invalidate();
        });
    }

    @Override
    public void onCaptureDone(File jpeg, File dng) {
        String jpgUrl = null, dngUrl = null;
        try {
            if (jpeg != null) {
                jpgUrl = NativeImageStore.exposeFile(this, jpeg, "camera.jpg");
                jpeg.delete();
            }
            if (dng != null) {
                dngUrl = NativeImageStore.exposeFile(this, dng, "camera.dng");
                dng.delete();
            }
        } catch (Throwable t) {
            runOnUiThread(() -> Toast.makeText(this, "回传失败：" + t.getMessage(), Toast.LENGTH_LONG).show());
            return;
        }
        lastJpgUrl = jpgUrl;
        lastDngUrl = dngUrl;
        if (burstMode) {
            final String thumbUrl = jpgUrl;
            runOnUiThread(() -> {
                recentThumb.setAlpha(1f);
                if (thumbUrl != null && thumbUrl.startsWith("file://")) {
                    try { recentThumb.setImageURI(Uri.parse(thumbUrl)); } catch (Throwable ignored) { }
                }
                recentBtn.setText("▣");
                Toast.makeText(this, "已存入胶片带 · 可继续拍", Toast.LENGTH_SHORT).show();
            });
        } else {
            runOnUiThread(this::finishWithLast);
        }
    }

    private void finishWithLast() {
        if (lastJpgUrl == null) {
            Toast.makeText(this, "还没有拍到照片", Toast.LENGTH_SHORT).show();
            return;
        }
        Intent out = new Intent();
        out.putExtra(EXTRA_IMAGE_URL, lastJpgUrl);
        out.putExtra(EXTRA_DNG_URL, lastDngUrl);
        out.putExtra(EXTRA_KIND, "camera");
        out.putExtra(EXTRA_CROP_ASPECT, aspectIndex == 0 ? "3:4" : aspectIndex == 1 ? "1:1"
                : aspectIndex == 2 ? "16:9" : "full");
        out.putExtra(EXTRA_DATE_STAMP, dateStamp);
        out.putExtra(EXTRA_LUT_NAME, lutName);
        out.putExtra(EXTRA_LUT_INTENSITY, lutIntensity);
        out.putExtra(EXTRA_ZOOM, zoom);
        setResult(RESULT_OK, out);
        finish();
    }

    @Override
    public void onDngUnavailable() {
        rawSupported = false;
        rawMode = false;
        runOnUiThread(() -> {
            refreshChips();
            Toast.makeText(this, "当前取景组合不支持 RAW，已切回 JPG", Toast.LENGTH_SHORT).show();
        });
    }

    @Override
    public void onError(String message) {
        runOnUiThread(() -> {
            Toast.makeText(this, message == null ? "相机错误" : message, Toast.LENGTH_LONG).show();
            refreshTopLabels();
        });
    }

    @Override
    public void onCaptureFailed(String reason) {
        // 失败终态释放：只有会话仍存在、且没有正在关闭时才恢复快门。
        runOnUiThread(() -> {
            if (captureTimeout != null) { ui.removeCallbacks(captureTimeout); captureTimeout = null; }
            if (controller != null && !isFinishing()) {
                cameraReady = true;
            }
            refreshChips();
            refreshTopLabels();
            Toast.makeText(this, reason == null ? "拍摄失败，请重试" : reason,
                    Toast.LENGTH_LONG).show();
        });
    }

    private void ensureCameraPermission() {
        if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            startCameraIfAllowed();
            return;
        }
        if (permissionAsked) { showPermissionGate(); return; }
        permissionAsked = true;
        requestPermissions(new String[]{Manifest.permission.CAMERA}, REQ_CAMERA);
    }

    private void startCameraIfAllowed() {
        if (!surfaceReady || !activityResumed || checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) return;
        if (controller != null) return;
        cameraReady = false; // 打开前先清零；只有 Controller 真正 onConfigured 回 onReady 才置 true
        controller = new CameraController(this, this);
        controller.setPreviewTexture(surfaceTexture);
        controller.open(useFront);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_CAMERA) {
            if (grantResults != null && grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
                hidePermissionGate();
                startCameraIfAllowed();
            } else {
                showPermissionGate();
            }
        }
    }

    private void showPermissionGate() {
        if (permissionGate != null) return;
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);
        box.setPadding(dp(24), dp(24), dp(24), dp(24));
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(0xEE1A1714);
        bg.setCornerRadius(dp(16));
        bg.setStroke(dp(1), 0xFFD89B52);
        box.setBackground(bg);
        TextView t = new TextView(this);
        t.setText("需要相机权限\n\nFilmLab 用相机拍底片，不会上传照片。");
        t.setTextColor(Color.WHITE);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        t.setGravity(Gravity.CENTER);
        box.addView(t, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT));
        TextView settingsBtn = new TextView(this);
        settingsBtn.setText("去系统设置");
        settingsBtn.setTextColor(0xFFF4D3A9);
        settingsBtn.setGravity(Gravity.CENTER);
        settingsBtn.setBackground(round(0x55D89B52, 0x88D89B52, 10));
        settingsBtn.setOnClickListener(v -> {
            try {
                startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                        Uri.parse("package:" + getPackageName())));
            } catch (Throwable ignored) { }
        });
        LinearLayout.LayoutParams bp = new LinearLayout.LayoutParams(dp(180), dp(46));
        bp.topMargin = dp(14);
        box.addView(settingsBtn, bp);
        permissionGate = box;
        root.addView(box, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER));
    }

    private void hidePermissionGate() {
        if (permissionGate != null) {
            try { root.removeView(permissionGate); } catch (Throwable ignored) { }
            permissionGate = null;
        }
    }

    private void openRecentOrGallery() {
        if (lastJpgUrl != null) { finishWithLast(); return; }
        try {
            Intent i = new Intent(Intent.ACTION_GET_CONTENT);
            i.setType("image/*");
            startActivityForResult(i, REQ_GALLERY);
        } catch (Throwable t) {
            Toast.makeText(this, "系统没有相册选择器", Toast.LENGTH_SHORT).show();
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_GALLERY && resultCode == RESULT_OK && data != null && data.getData() != null) {
            try {
                Uri uri = data.getData();
                File f = new File(getCacheDir(), "gallery-" + System.currentTimeMillis() + ".jpg");
                try (InputStream in = getContentResolver().openInputStream(uri);
                     OutputStream out = new FileOutputStream(f)) {
                    if (in == null) { throw new Exception("open"); }
                    byte[] buf = new byte[8192];
                    int n;
                    while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                }
                String url = NativeImageStore.exposeFile(this, f, "gallery.jpg");
                f.delete();
                Intent out = new Intent();
                out.putExtra(EXTRA_IMAGE_URL, url);
                out.putExtra(EXTRA_KIND, "import");
                setResult(RESULT_OK, out);
                finish();
            } catch (Throwable t) {
                Toast.makeText(this, "相册图片读取失败", Toast.LENGTH_SHORT).show();
            }
        }
    }

    private void finishCamera() {
        if (burstMode && lastJpgUrl != null) { finishWithLast(); }
        else { setResult(RESULT_CANCELED); finish(); }
    }

    @Override
    public void onBackPressed() {
        if (settingsPanel != null && settingsPanel.visible()) { settingsPanel.hide(); return; }
        if (countdownActive) { cancelCountdown(); return; }
        finishCamera();
    }

    @Override
    protected void onResume() {
        super.onResume();
        activityResumed = true;
        if (glView != null) glView.onResume();
        if (surfaceTexture != null && glView != null && glView.getHolder().getSurface().isValid()) {
            surfaceReady = true; // 旧上下文仍有效就复用；上下文丢了则由 onSurfaceCreated 重新置 true
        }
        if (sensorManager != null && sensor != null) {
            sensorManager.registerListener(sensorListener, sensor, SensorManager.SENSOR_DELAY_GAME);
        }
        if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            hidePermissionGate();
            startCameraIfAllowed();
        }
    }

    @Override
    protected void onPause() {
        activityResumed = false;
        if (controller != null) { controller.close(); controller = null; }
        cameraReady = false;
        surfaceReady = false; // 旧 SurfaceTexture 已失效，必须等下一轮 onSurfaceCreated 重传 LUT 再开
        if (sensorManager != null) { sensorManager.unregisterListener(sensorListener); }
        if (glView != null) glView.onPause();
        super.onPause();
    }

    private final SensorEventListener sensorListener = new SensorEventListener() {
        @Override public void onSensorChanged(SensorEvent e) {
            float roll = (float) Math.toDegrees(Math.atan2(e.values[0], e.values[1]));
            if (roll > 90) roll -= 180;
            if (roll < -90) roll += 180;
            tilt = Math.max(-18f, Math.min(18f, roll));
            overlay.setTilt(tilt);
        }
        @Override public void onAccuracyChanged(Sensor s, int accuracy) { }
    };

    private class FocusTouch implements View.OnTouchListener {
        float downX, downY, startDist, startZoom;
        boolean moved, draggingEv, cancelLong;
        long downAt;
        int pointers;

        @Override public boolean onTouch(View v, MotionEvent e) {
            switch (e.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    if (countdownActive) { cancelCountdown(); return true; }
                    pointers = 1;
                    downX = e.getX(); downY = e.getY();
                    downAt = System.currentTimeMillis();
                    moved = false; draggingEv = false; cancelLong = false;
                    overlay.focus(downX, downY);
                    requestFocus(downX, downY);
                    showEv(downX, downY);
                    overlay.setEvLabel(ev);
                    longPress = () -> {
                        if (moved || cancelLong || pointers != 1) return;
                        if (controller != null) controller.setFocusLock(true);
                        overlay.setLocked(true);
                        tapFeedback();
                    };
                    ui.postDelayed(longPress, 460);
                    return true;
                case MotionEvent.ACTION_POINTER_DOWN:
                    pointers = e.getPointerCount();
                    startDist = span(e);
                    startZoom = zoom;
                    cancelLong = true;
                    overlay.hideEv();
                    return true;
                case MotionEvent.ACTION_MOVE:
                    if (e.getPointerCount() >= 2) {
                        pointers = e.getPointerCount();
                        float d = span(e);
                        if (startDist > 10) setZoom(startZoom * d / startDist);
                        return true;
                    }
                    if (Math.abs(e.getX() - downX) > dp(12) || Math.abs(e.getY() - downY) > dp(12)) {
                        moved = true; cancelLong = true;
                    }
                    if (overlay.inEvBar(e.getX(), e.getY())) {
                        draggingEv = true;
                        overlay.hideLongPress();
                        overlay.setEvFromY(e.getY());
                        applyEv(overlay.evValue());
                    } else if (draggingEv) {
                        overlay.setEvFromY(e.getY());
                        applyEv(overlay.evValue());
                    }
                    return true;
                case MotionEvent.ACTION_UP:
                case MotionEvent.ACTION_CANCEL:
                    pointers = 0;
                    cancelLong = true;
                    if (longPress != null) { ui.removeCallbacks(longPress); longPress = null; }
                    overlay.hideLongPress();
                    if (System.currentTimeMillis() - downAt < 320 && !moved) {
                        overlay.focus(downX, downY);
                    }
                    return true;
            }
            return false;
        }

        float span(MotionEvent e) {
            if (e.getPointerCount() < 2) return 0;
            float dx = e.getX(0) - e.getX(1), dy = e.getY(0) - e.getY(1);
            return (float) Math.hypot(dx, dy);
        }
    }

    private void requestFocus(float x, float y) {
        if (controller == null) return;
        RectF r = overlay.targetRect();
        if (!r.contains(x, y)) return;
        float nx = (x - r.left) / Math.max(1f, r.width());
        float ny = (y - r.top) / Math.max(1f, r.height());
        controller.focusAt(nx, ny);
        overlay.setLocked(false);
    }

    private void showEv(float x, float y) {
        overlay.showEv(x, y, evMin, evMax, evStep);
        if (evHide != null) ui.removeCallbacks(evHide);
        evHide = () -> overlay.hideEv();
        ui.postDelayed(evHide, 2000);
    }

    private void applyEv(int value) {
        ev = Math.max(evMin, Math.min(evMax, value));
        if (controller != null) controller.setEv(ev);
        overlay.setEvLabel(ev);
        refreshTopLabels();
    }

    private int dp(int value) {
        return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value,
                getResources().getDisplayMetrics());
    }

    /** 1/3 EV 步长显示成 +1/3、+2/3，而不是被四舍五入成 +0.3、+0.7。 */
    private static String evText(float ev, float step) {
        if (Math.abs(ev) < Math.max(0.0001f, step / 2f)) { return "0"; }
        int den = (int) Math.max(1, Math.round(1f / Math.max(0.0001f, step)));
        int num = Math.round(ev / Math.max(0.0001f, step));
        if (den > 1) {
            int a = Math.abs(num), b = den;
            while (b != 0) { int t = a % b; a = b; b = t; }
            int g = Math.max(1, a);
            num /= g; den /= g;
        }
        String sign = num > 0 ? "+" : "-";
        int absNum = Math.abs(num);
        if (den <= 1) { return sign + absNum; }
        return sign + absNum + "/" + den;
    }

    private TextView icon(String text) {
        TextView t = new TextView(this);
        t.setText(text);
        t.setTextColor(Color.WHITE);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10);
        t.setGravity(Gravity.CENTER);
        t.setSingleLine(true);
        t.setBackground(round(0x55201A14, 0x44FFFFFF, 18));
        t.setPadding(dp(7), 0, dp(7), 0);
        return t;
    }

    private LinearLayout.LayoutParams iconLp() {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(dp(40), dp(36));
        lp.setMargins(dp(2), 0, dp(2), 0);
        return lp;
    }

    private TextView chip(String text) {
        TextView t = new TextView(this);
        t.setText(text);
        t.setTextColor(0xFFF1E9DC);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10);
        t.setGravity(Gravity.CENTER);
        t.setSingleLine(true);
        t.setBackground(round(0x55201A14, 0x44FFFFFF, 12));
        return t;
    }

    private LinearLayout.LayoutParams chipLp(int width) {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(dp(width), dp(30));
        lp.setMargins(dp(2), 0, dp(2), 0);
        return lp;
    }

    private GradientDrawable round(int fill, int stroke, int radius) {
        GradientDrawable g = new GradientDrawable();
        g.setColor(fill);
        g.setCornerRadius(dp(radius));
        g.setStroke(dp(1), stroke);
        return g;
    }

    private void applyVisibility() {
        if (settingsPanel == null) return;
        boolean minimal = settingsPanel.style == 0;
        boolean pro = settingsPanel.style == 2;
        topBar.setVisibility(View.VISIBLE);
        flashBtn.setVisibility(minimal ? View.GONE : View.VISIBLE);
        timerBtn.setVisibility(minimal ? View.GONE : View.VISIBLE);
        aspectBtn.setVisibility(minimal ? View.GONE : View.VISIBLE);
        gridBtn.setVisibility(minimal ? View.GONE : View.VISIBLE);
        boolean strip = !minimal && settingsPanel.showFilmStrip;
        filmScroll.setVisibility(strip ? View.VISIBLE : View.GONE);
        chipsRow.setVisibility(strip ? View.VISIBLE : View.GONE);
        boolean zoomShow = !minimal && settingsPanel.showZoom;
        boolean intensityShow = !minimal && settingsPanel.showIntensity;
        if (zoomStrip != null) { zoomStrip.setVisibility(zoomShow ? View.VISIBLE : View.GONE); }
        if (zoomBar != null) { zoomBar.setVisibility(intensityShow ? View.VISIBLE : View.GONE); }
        intensityLabel.setVisibility(intensityShow ? View.VISIBLE : View.GONE);
        intensitySlider.setVisibility(intensityShow ? View.VISIBLE : View.GONE);
        if (controlBand != null) {
            controlBand.setVisibility((strip || zoomShow || intensityShow) ? View.VISIBLE : View.GONE);
        }
        recentBtn.setVisibility(minimal ? View.GONE : View.VISIBLE);
        recentThumb.setVisibility(minimal ? View.GONE : View.VISIBLE);
        switchBtn.setVisibility(minimal ? View.GONE : View.VISIBLE);
        if (!minimal) { applySlots(); }
        if (settingsPanel.style == 0) {
            gridMode = 0;
        }
        overlay.setGrid(gridMode);
        overlay.setLevel(settingsPanel.showLevel || gridMode == 2);
        applyHand(settingsPanel.hand);
    }

    private void applyHand(int hand) {
        if (topBar == null) return;
        List<View> children = new ArrayList<>();
        for (int i = 0; i < topBar.getChildCount(); i++) children.add(topBar.getChildAt(i));
        topBar.removeAllViews();
        if (hand == 1) {
            for (int i = children.size() - 1; i >= 0; i--) {
                View c = children.get(i);
                topBar.addView(c, i == 1 ? new LinearLayout.LayoutParams(0, 1, 1f) : iconLp());
            }
        } else {
            for (int i = 0; i < children.size(); i++) {
                View c = children.get(i);
                topBar.addView(c, i == 1 ? new LinearLayout.LayoutParams(0, 1, 1f) : iconLp());
            }
        }
        // Mirror the left/right bottom slots without moving the central shutter.
        if (hand == 1) {
            bottomRow.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        } else {
            bottomRow.setLayoutDirection(View.LAYOUT_DIRECTION_LTR);
        }
    }

    @Override
    protected void onDestroy() {
        if (ui != null) ui.removeCallbacksAndMessages(null);
        if (controller != null) { controller.close(); controller = null; }
        super.onDestroy();
    }

    // ---------------- custom views ----------------

    static class OverlayView extends View {
        private final Paint line = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint mask = new Paint();
        private final Paint focus = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint text = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint datePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final RectF target = new RectF();
        private float aspect = 3f / 4f;
        private boolean full;
        private int grid, countdown = -1;
        private float fx = -1, fy = -1, tilt;
        private boolean locked, showLevel;
        private long focusAt;
        private boolean evShow;
        private float evX, evY, evTop, evBottom;
        private int evMin, evMax, evVal;
        private float evStep = 1f;

        OverlayView(Context c) {
            super(c);
            line.setColor(0x44FFFFFF); line.setStrokeWidth(1f);
            mask.setColor(0xB0000000);
            focus.setColor(0xFFF4D3A9); focus.setStyle(Paint.Style.STROKE);
            focus.setStrokeWidth(2.5f);
            text.setColor(Color.WHITE); text.setTextAlign(Paint.Align.CENTER);
            datePaint.setColor(0xFFFF7A1A); datePaint.setTextAlign(Paint.Align.RIGHT);
            datePaint.setTypeface(android.graphics.Typeface.MONOSPACE);
        }

        void setAspect(float a, boolean isFull) { aspect = a; full = isFull; requestLayout(); invalidate(); }
        void setGrid(int g) { grid = g; invalidate(); }
        void setLevel(boolean b) { showLevel = b; invalidate(); }
        void setTilt(float t) { tilt = t; if (showLevel || grid == 2) invalidate(); }
        void setCountdown(int n) { countdown = n; invalidate(); }
        void setLocked(boolean b) { locked = b; invalidate(); }
        void focus(float x, float y) { fx = x; fy = y; focusAt = System.currentTimeMillis(); invalidate(); }
        void hideLongPress() { }
        void showEv(float x, float y, int min, int max, float step) {
            evShow = true; evX = Math.min(getWidth() - 54, x + 54); evY = y; evMin = min; evMax = max;
            evStep = step > 0f ? step : 1f;
            evTop = Math.max(80, y - 110); evBottom = Math.min(getHeight() - 120, y + 110);
            invalidate();
            postDelayed(this::hideEv, 2000);
        }
        void hideEv() { evShow = false; invalidate(); }
        void setEvFromY(float y) {
            float t = (evBottom - y) / Math.max(1f, evBottom - evTop);
            evVal = evMin + Math.round(Math.max(0f, Math.min(1f, t)) * (evMax - evMin));
            invalidate();
        }
        int evValue() { return evVal; }
        void setEvLabel(int v) { evVal = v; invalidate(); }
        boolean inEvBar(float x, float y) {
            return evShow && x > evX - 30 && x < evX + 30 && y > evTop - 50 && y < evBottom + 50;
        }
        RectF targetRect() { return target; }

        @Override protected void onSizeChanged(int w, int h, int ow, int oh) {
            super.onSizeChanged(w, h, ow, oh);
            layoutTarget();
        }

        private void layoutTarget() {
            int w = getWidth(), h = getHeight();
            if (w <= 0 || h <= 0) return;
            if (full) { target.set(0, 0, w, h); return; }
            float th = w / Math.max(0.2f, aspect);
            if (th > h) { th = h; }
            float top = (h - th) / 2f;
            target.set(0, top, w, top + th);
        }

        @Override protected void onDraw(Canvas c) {
            super.onDraw(c);
            layoutTarget();
            c.drawRect(0, 0, getWidth(), target.top, mask);
            c.drawRect(0, target.bottom, getWidth(), getHeight(), mask);
            c.save();
            c.clipRect(target);
            if (grid > 0) {
                float w = target.width(), h = target.height();
                for (int i = 1; i < 3; i++) {
                    c.drawLine(target.left + w * i / 3, target.top, target.left + w * i / 3, target.bottom, line);
                    c.drawLine(target.left, target.top + h * i / 3, target.right, target.top + h * i / 3, line);
                }
            }
            if (showLevel || grid == 2) {
                Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
                boolean ok = Math.abs(tilt) < 1.4f;
                p.setColor(ok ? 0xFFD7B56D : 0x55FFFFFF);
                p.setStrokeWidth(ok ? 2f : 1f);
                float cy = target.centerY(), half = target.width() * 0.28f;
                c.save();
                c.rotate(tilt, target.centerX(), cy);
                c.drawLine(target.centerX() - half, cy, target.centerX() + half, cy, p);
                c.restore();
                p.setStyle(Paint.Style.STROKE);
                p.setStrokeWidth(1f);
                c.drawCircle(target.centerX(), cy, 5f, p);
            }
            if (fx >= 0 && System.currentTimeMillis() - focusAt < 1400) {
                float r = Math.min(target.width(), target.height()) * 0.10f;
                focus.setAlpha(255);
                c.drawRect(fx - r, fy - r, fx + r, fy + r, focus);
                c.drawLine(fx - r - 6, fy, fx - r + 6, fy, focus);
                c.drawLine(fx + r - 6, fy, fx + r + 6, fy, focus);
            }
            if (locked) {
                text.setTextSize(11); text.setColor(0xFFF4D3A9);
                c.drawText("AE/AF LOCK", target.centerX(), target.top + 26, text);
            }
            if (evShow) {
                Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
                p.setColor(0xAA000000);
                c.drawRoundRect(evX - 16, evTop - 28, evX + 16, evBottom + 28, 12, 12, p);
                p.setColor(0x66FFFFFF);
                c.drawLine(evX, evTop, evX, evBottom, p);
                p.setColor(0xFFF4D3A9);
                float ty = evBottom - (evVal - evMin) / Math.max(1f, evMax - evMin) * (evBottom - evTop);
                c.drawCircle(evX, ty, 10, p);
                text.setTextSize(10); text.setColor(0xFFFFE7C7);
                c.drawText(evText(evVal * evStep, evStep), evX, evTop - 34, text);
            }
            if (countdown >= 0) {
                text.setTextSize(64); text.setColor(0xFFFFE7C7);
                c.drawText(String.valueOf(countdown), target.centerX(), target.centerY() + 24, text);
            }
            if (getContext() instanceof CameraActivity) {
                CameraActivity a = (CameraActivity) getContext();
                if (a.dateStamp) {
                    datePaint.setTextSize(Math.max(18, target.width() * 0.048f));
                    String d = new SimpleDateFormat("'\"'yy MM dd'\"'", Locale.US).format(new Date());
                    c.drawText(d, target.right - 14, target.bottom - 16, datePaint);
                }
            }
            c.restore();
        }
    }

    static class ShutterView extends View {
        private final Paint ring = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint inner = new Paint(Paint.ANTI_ALIAS_FLAG);
        ShutterView(Context c) {
            super(c);
            ring.setColor(0xFFD89B52); ring.setStyle(Paint.Style.STROKE);
            fill.setColor(0xFFF1E9DC);
            inner.setColor(0x33FFFFFF); inner.setStyle(Paint.Style.STROKE);
            setClickable(true);
        }
        @Override protected void onDraw(Canvas c) {
            float cx = getWidth() / 2f, cy = getHeight() / 2f;
            float r = Math.min(cx, cy) - 3;
            c.drawCircle(cx, cy, r, ring);
            ring.setStrokeWidth(2f); c.drawCircle(cx, cy, r - 4, ring);
            c.drawCircle(cx, cy, r - 8, fill);
            inner.setStrokeWidth(2f); c.drawCircle(cx, cy, r * 0.46f, inner);
        }
    }

    static class MiniSlider extends View {
        interface OnChange { void onChanged(float v); }
        private float value = 100;
        private final Paint track = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint thumb = new Paint(Paint.ANTI_ALIAS_FLAG);
        private OnChange cb;
        MiniSlider(Context c) {
            super(c);
            track.setColor(0x55FFFFFF);
            thumb.setColor(0xFFF4D3A9);
            setClickable(true);
        }
        void setValue(float v) { value = Math.max(0, Math.min(100, v)); invalidate(); }
        void setOnChange(OnChange c) { cb = c; }
        @Override protected void onDraw(Canvas c) {
            float y = getHeight() / 2f, x = getPaddingLeft() + 8, w = getWidth() - getPaddingLeft() - getPaddingRight() - 16;
            c.drawRoundRect(x, y - 2, x + w, y + 2, 3, 3, track);
            float tx = x + w * value / 100f;
            c.drawRoundRect(x, y - 2, tx, y + 2, 3, 3, thumb);
            c.drawCircle(tx, y, 8, thumb);
        }
        @Override public boolean onTouchEvent(MotionEvent e) {
            float x = getPaddingLeft() + 8, w = getWidth() - getPaddingLeft() - getPaddingRight() - 16;
            float v = (e.getX() - x) / Math.max(1f, w) * 100f;
            value = Math.max(0, Math.min(100, v));
            if (cb != null) cb.onChanged(value);
            invalidate();
            return true;
        }
    }

    static class FilmCard extends View {
        final int index;
        final String name;
        private final Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint txt = new Paint(Paint.ANTI_ALIAS_FLAG);
        private boolean selected;
        FilmCard(Context c, String n, int i) {
            super(c);
            index = i; name = n;
            setClickable(true);
            p.setStyle(Paint.Style.FILL);
            txt.setColor(0xFFF5ECDE); txt.setTextSize(9);
            txt.setTextAlign(Paint.Align.CENTER);
        }
        void setPicked(boolean s) { selected = s; invalidate(); }
        @Override protected void onDraw(Canvas c) {
            int w = getWidth(), h = getHeight();
            p.setColor(selected ? 0xFF35281B : 0x5517110D);
            c.drawRoundRect(2, 2, w - 2, h - 2, 8, 8, p);
            p.setStyle(Paint.Style.STROKE); p.setStrokeWidth(selected ? 2f : 1f);
            p.setColor(selected ? 0xFFD89B52 : 0x44FFFFFF);
            c.drawRoundRect(2, 2, w - 2, h - 2, 8, 8, p);
            p.setStyle(Paint.Style.FILL);
            p.setColor(0xFFE6D3B5);
            for (int i = 0; i < 6; i++) c.drawRect(4 + i * 9, 4, 9 + i * 9, 7, p);
            for (int i = 0; i < 6; i++) c.drawRect(4 + i * 9, h - 7, 9 + i * 9, h - 4, p);
            p.setColor(0xFF231B14);
            c.drawRoundRect(w * 0.22f, 15, w * 0.78f, h * 0.62f, 4, 4, p);
            p.setColor(0xFFD89B52);
            c.drawCircle(w / 2f, h * 0.36f, w * 0.12f, p);
            txt.setColor(0xFF231B14);
            c.drawText("35", w / 2f, h * 0.59f, txt);
            txt.setColor(selected ? 0xFFFFE7C7 : 0xFFEDE3D3);
            String s = name.length() > 9 ? name.substring(0, 8) + "…" : name;
            c.drawText(s, w / 2f, h - 11, txt);
        }
    }

    class SettingsPanel extends FrameLayout {
        final LinearLayout sheet;
        LinearLayout styleRow;
        int style = 1, hand;
        boolean showFilmStrip = true, showZoom = true, showIntensity = true, showLevel, showGrid = true;
        SettingsPanel(Context c) {
            super(c);
            style = prefs.getInt("uiStyle", 1);
            hand = prefs.getInt("uiHand", 0);
            showFilmStrip = prefs.getBoolean("uiStrip", true);
            showZoom = prefs.getBoolean("uiZoom", true);
            showIntensity = prefs.getBoolean("uiIntensity", true);
            showLevel = prefs.getBoolean("uiLevel", false);
            showGrid = prefs.getBoolean("uiGrid", true);
            setBackgroundColor(0x99000000);
            setClickable(true);
            setOnClickListener(v -> hide());
            sheet = new LinearLayout(c);
            sheet.setOrientation(LinearLayout.VERTICAL);
            sheet.setPadding(dp(16), dp(12), dp(16), dp(18));
            GradientDrawable bg = new GradientDrawable();
            bg.setColor(0xFF16120E);
            bg.setCornerRadius(dp(18));
            bg.setStroke(dp(1), 0x55D89B52);
            sheet.setBackground(bg);
            sheet.setClickable(true);
            sheet.setOnClickListener(v -> { });
            LayoutParams lp = new LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM);
            lp.setMargins(dp(8), 0, dp(8), dp(8));
            addView(sheet, lp);
            buildSheet();
        }
        void buildSheet() {
            LinearLayout head = new LinearLayout(getContext());
            head.setGravity(Gravity.CENTER_VERTICAL);
            TextView t = new TextView(getContext());
            t.setText("相机布局");
            t.setTextColor(0xFFF1E9DC);
            t.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
            head.addView(t, new LinearLayout.LayoutParams(0, dp(36), 1f));
            TextView close = icon("✕");
            close.setOnClickListener(v -> hide());
            head.addView(close, new LinearLayout.LayoutParams(dp(40), dp(34)));
            sheet.addView(head);

            TextView stylesLabel = new TextView(getContext());
            stylesLabel.setText("一键相机风格");
            stylesLabel.setTextColor(0xFFA99A87);
            stylesLabel.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10);
            sheet.addView(stylesLabel);
            LinearLayout styles = new LinearLayout(getContext());
            styleRow = styles;
            String[] sn = {"极简徕卡", "经典胶片", "专业全功能"};
            for (int i = 0; i < 3; i++) {
                final int idx = i;
                TextView b = chip(sn[i]);
                b.setOnClickListener(v -> applyStyle(idx));
                styles.addView(b, new LinearLayout.LayoutParams(0, dp(36), 1f));
            }
            sheet.addView(styles);

            LinearLayout handRow = new LinearLayout(getContext());
            TextView hl = new TextView(getContext()); hl.setText("单手握持");
            hl.setTextColor(0xFFA99A87); hl.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10);
            handRow.addView(hl, new LinearLayout.LayoutParams(0, dp(34), 1f));
            TextView left = chip("左手"); TextView right = chip("右手");
            left.setOnClickListener(v -> { hand = 1; applyVisibility(); saveUiPrefs(); });
            right.setOnClickListener(v -> { hand = 0; applyVisibility(); saveUiPrefs(); });
            handRow.addView(left, new LinearLayout.LayoutParams(dp(48), dp(32)));
            handRow.addView(right, new LinearLayout.LayoutParams(dp(48), dp(32)));
            sheet.addView(handRow);

            addSwitch("九宫格", showGrid, v -> { showGrid = v; gridMode = v ? 1 : 0;
                if (v && showLevel) gridMode = 2; applyVisibility(); saveUiPrefs(); });
            addSwitch("实时水平仪", showLevel, v -> { showLevel = v; if (v) gridMode = 2; applyVisibility(); saveUiPrefs(); });
            addSwitch("焦段胶囊", showZoom, v -> { showZoom = v; applyVisibility(); saveUiPrefs(); });
            addSwitch("胶卷暗盒条", showFilmStrip, v -> { showFilmStrip = v; applyVisibility(); saveUiPrefs(); });
            addSwitch("滤镜浓度", showIntensity, v -> { showIntensity = v; applyVisibility(); saveUiPrefs(); });
            addSwitch("RAW 拍摄", rawMode, v -> { rawMode = v; refreshChips(); savePrefs(); });
            addSwitch("日期戳", dateStamp, v -> { dateStamp = v; refreshChips(); overlay.invalidate(); savePrefs(); });
            addSwitch("震动反馈", haptic, v -> { haptic = v; savePrefs(); });
            addSwitch("连续抓拍", burstMode, v -> { burstMode = v; savePrefs(); });

            LinearLayout slots = new LinearLayout(getContext());
            TextView sl = new TextView(getContext()); sl.setText("副槽位");
            sl.setTextColor(0xFFA99A87); sl.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10);
            slots.addView(sl, new LinearLayout.LayoutParams(0, dp(34), 1f));
            TextView slotLeft = chip("左：");
            TextView slotRight = chip("右：");
            slotLeft.setOnClickListener(v -> pickSlot(true));
            slotRight.setOnClickListener(v -> pickSlot(false));
            slots.addView(slotLeft, new LinearLayout.LayoutParams(dp(94), dp(32)));
            slots.addView(slotRight, new LinearLayout.LayoutParams(dp(94), dp(32)));
            sheet.addView(slots);
            refreshSlotLabels(slotLeft, slotRight);
            refreshChips();
        }

        void refreshSlotLabels(TextView l, TextView r) {
            String[] leftNames = {"最近成片", "相册", "胶卷收起", "留空"};
            String[] rightNames = {"翻转镜头", "倒计时", "闪光", "留空"};
            l.setText("左：" + leftNames[clampSlot(leftSlot, 3)]);
            r.setText("右：" + rightNames[clampSlot(rightSlot, 3)]);
        }

        void pickSlot(boolean isLeft) {
            String[] names = isLeft
                    ? new String[]{"最近成片", "相册", "胶卷收起", "留空"}
                    : new String[]{"翻转镜头", "倒计时", "闪光", "留空"};
            int current = isLeft ? leftSlot : rightSlot;
            new AlertDialog.Builder(getContext())
                    .setTitle(isLeft ? "左副槽功能" : "右副槽功能")
                    .setSingleChoiceItems(names, current, (d, which) -> {
                        if (isLeft) setLeftSlot(which); else setRightSlot(which);
                        d.dismiss();
                        View slotRow = sheet.getChildAt(sheet.getChildCount() - 1);
                        refreshSlotLabels((TextView) ((LinearLayout) slotRow).getChildAt(1),
                                (TextView) ((LinearLayout) slotRow).getChildAt(2));
                    })
                    .show();
        }
        void addSwitch(String label, boolean checked, SwitchCallback cb) {
            LinearLayout row = new LinearLayout(getContext());
            row.setGravity(Gravity.CENTER_VERTICAL);
            TextView t = new TextView(getContext());
            t.setText(label); t.setTextColor(0xFFF1E9DC); t.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
            row.addView(t, new LinearLayout.LayoutParams(0, dp(34), 1f));
            Switch s = new Switch(getContext());
            s.setChecked(checked);
            s.setOnCheckedChangeListener((b, v) -> cb.onChanged(v));
            row.addView(s, new LinearLayout.LayoutParams(dp(54), dp(34)));
            sheet.addView(row);
            styleSwitches.put(label, s);
            if (label.startsWith("RAW")) { settingsRawSwitch = s; }
        }
        interface SwitchCallback { void onChanged(boolean v); }
        void applyStyle(int idx) {
            style = idx;
            if (idx == 0) { showFilmStrip = false; showZoom = false; showIntensity = false; showGrid = false; showLevel = false; gridMode = 0; }
            else if (idx == 1) { showFilmStrip = true; showZoom = true; showIntensity = true; showGrid = true; showLevel = false; gridMode = 1; }
            else { showFilmStrip = true; showZoom = true; showIntensity = true; showGrid = true; showLevel = true; gridMode = 2; }
            // 设置页 Switch 必须跟着风格一并回写，否则视觉与真实状态脱节。
            setSwitchQuiet("九宫格", showGrid);
            setSwitchQuiet("实时水平仪", showLevel);
            setSwitchQuiet("焦段胶囊", showZoom);
            setSwitchQuiet("胶卷暗盒条", showFilmStrip);
            setSwitchQuiet("滤镜浓度", showIntensity);
            for (int i = 0; i < styleRow.getChildCount(); i++) {
                TextView b = (TextView) styleRow.getChildAt(i);
                b.setBackground(round(i == idx ? 0xFFE8C08A : 0x33101010,
                        i == idx ? 0xFFFFFFFF : 0x44FFFFFF, 16));
                b.setTextColor(i == idx ? 0xFF1A1410 : 0xFFF1E9DC);
            }
            applyVisibility();
            refreshChips();
            saveUiPrefs();
        }
        void setSwitchQuiet(String key, boolean on) {
            Switch s = styleSwitches.get(key);
            if (s == null) { return; }
            s.setOnCheckedChangeListener(null);
            s.setChecked(on);
            s.setOnCheckedChangeListener((b, v) -> {
                if (key.equals("九宫格")) { showGrid = v; gridMode = v ? (showLevel ? 2 : 1) : 0; }
                else if (key.equals("实时水平仪")) { showLevel = v; if (v) gridMode = 2; }
                else if (key.equals("焦段胶囊")) { showZoom = v; }
                else if (key.equals("胶卷暗盒条")) { showFilmStrip = v; }
                else if (key.equals("滤镜浓度")) { showIntensity = v; }
                applyVisibility(); saveUiPrefs();
            });
        }
        void show() { setVisibility(View.VISIBLE); }
        void hide() { setVisibility(View.GONE); }
        boolean visible() { return getVisibility() == View.VISIBLE; }
        @Override public boolean onTouchEvent(MotionEvent e) { return true; }
    }
}
