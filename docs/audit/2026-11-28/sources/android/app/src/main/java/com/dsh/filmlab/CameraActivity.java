package com.dsh.filmlab;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.RectF;
import android.graphics.SurfaceTexture;
import android.graphics.drawable.GradientDrawable;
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
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.SeekBar;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;

/**
 * Native Camera2 film camera. No AndroidX: GLSurfaceView preview + SurfaceTexture
 * + real 3D LUT sampled in CameraGlRenderer.
 */
public class CameraActivity extends Activity implements CameraController.Callback {
    public static final String EXTRA_PAYLOAD = "com.dsh.filmlab.extra.CAMERA_PAYLOAD";
    public static final String EXTRA_IMAGE_URL = "com.dsh.filmlab.extra.IMAGE_URL";
    public static final String EXTRA_DNG_URL = "com.dsh.filmlab.extra.DNG_URL";
    public static final String EXTRA_KIND = "com.dsh.filmlab.extra.KIND";
    private static final int REQ_CAMERA = 2101;

    private FrameLayout root;
    private GLSurfaceView glView;
    private CameraGlRenderer renderer;
    private CameraController controller;
    private SurfaceTexture surfaceTexture;
    private boolean surfaceReady;
    private boolean permissionAsked;
    private boolean cameraReady;
    private boolean useFront;
    private boolean flashOn;
    private boolean rawSupported;
    private int ev;
    private int evMin;
    private int evMax;
    private int sensorOrientation = 90;
    private String payload = "{}";
    private String lutName = "";

    private LinearLayout topBar;
    private LinearLayout bottomBar;
    private TextView title;
    private TextView status;
    private TextView evLabel;
    private TextView presetLabel;
    private Button closeBtn;
    private Button flashBtn;
    private Button switchBtn;
    private Button shutterBtn;
    private CheckBox dngCheck;
    private SeekBar evBar;
    private GridView gridView;
    private View permissionGate;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        setupFullscreen();
        buildUi();
        payload = getIntent() == null ? "{}" : getIntent().getStringExtra(EXTRA_PAYLOAD);
        if (payload == null) {
            payload = "{}";
        }
        applyPayload(payload);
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
        } catch (Throwable ignored) {
        }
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
        root.addView(glView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        gridView = new GridView(this);
        gridView.setClickable(false);
        gridView.setFocusable(false);
        root.addView(gridView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        topBar = new LinearLayout(this);
        topBar.setOrientation(LinearLayout.HORIZONTAL);
        topBar.setGravity(Gravity.CENTER_VERTICAL);
        topBar.setPadding(dp(10), dp(8), dp(10), 0);
        FrameLayout.LayoutParams topLp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(56), Gravity.TOP);
        root.addView(topBar, topLp);

        closeBtn = iconButton("✕");
        closeBtn.setOnClickListener(v -> finish());
        topBar.addView(closeBtn, new LinearLayout.LayoutParams(dp(44), dp(44)));

        title = new TextView(this);
        title.setText("FilmLab 胶片相机");
        title.setTextColor(Color.WHITE);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        title.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout.LayoutParams titleLp = new LinearLayout.LayoutParams(0,
                ViewGroup.LayoutParams.MATCH_PARENT, 1f);
        titleLp.setMargins(dp(6), 0, dp(6), 0);
        topBar.addView(title, titleLp);

        presetLabel = new TextView(this);
        presetLabel.setTextColor(Color.parseColor("#F4D3A9"));
        presetLabel.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10);
        presetLabel.setGravity(Gravity.CENTER);
        topBar.addView(presetLabel, new LinearLayout.LayoutParams(dp(92), dp(34)));

        flashBtn = iconButton("⚡");
        flashBtn.setOnClickListener(v -> {
            flashOn = !flashOn;
            flashBtn.setAlpha(flashOn ? 1f : 0.45f);
            if (controller != null) {
                controller.setFlash(flashOn);
            }
        });
        topBar.addView(flashBtn, new LinearLayout.LayoutParams(dp(44), dp(44)));

        switchBtn = iconButton("⟲");
        switchBtn.setOnClickListener(v -> switchCamera());
        topBar.addView(switchBtn, new LinearLayout.LayoutParams(dp(44), dp(44)));

        bottomBar = new LinearLayout(this);
        bottomBar.setOrientation(LinearLayout.VERTICAL);
        bottomBar.setGravity(Gravity.CENTER_HORIZONTAL);
        bottomBar.setPadding(dp(14), dp(8), dp(14), dp(12));
        GradientDrawable bottomBg = new GradientDrawable(
                GradientDrawable.Orientation.BOTTOM_TOP,
                new int[]{0xCC000000, 0x66000000, 0x00000000});
        bottomBar.setBackground(bottomBg);
        FrameLayout.LayoutParams bottomLp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(190), Gravity.BOTTOM);
        root.addView(bottomBar, bottomLp);

        status = new TextView(this);
        status.setTextColor(Color.parseColor("#D9CBB6"));
        status.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10);
        status.setGravity(Gravity.CENTER);
        status.setText("正在准备取景器…");
        bottomBar.addView(status, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(20)));

        LinearLayout evRow = new LinearLayout(this);
        evRow.setOrientation(LinearLayout.HORIZONTAL);
        evRow.setGravity(Gravity.CENTER_VERTICAL);
        evLabel = new TextView(this);
        evLabel.setText("EV 0.0");
        evLabel.setTextColor(Color.WHITE);
        evLabel.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10);
        evLabel.setGravity(Gravity.CENTER);
        evRow.addView(evLabel, new LinearLayout.LayoutParams(dp(62), dp(34)));
        evBar = new SeekBar(this);
        evBar.setMax(2);
        evBar.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override
            public void onProgressChanged(SeekBar seekBar, int progress, boolean fromUser) {
                ev = evMin + progress;
                evLabel.setText("EV " + (ev > 0 ? "+" : "") + ev);
                if (controller != null) {
                    controller.setEv(ev);
                }
            }

            @Override
            public void onStartTrackingTouch(SeekBar seekBar) {
            }

            @Override
            public void onStopTrackingTouch(SeekBar seekBar) {
            }
        });
        evRow.addView(evBar, new LinearLayout.LayoutParams(0,
                ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        bottomBar.addView(evRow, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(38)));

        LinearLayout controlRow = new LinearLayout(this);
        controlRow.setOrientation(LinearLayout.HORIZONTAL);
        controlRow.setGravity(Gravity.CENTER_VERTICAL);
        dngCheck = new CheckBox(this);
        dngCheck.setText("DNG");
        dngCheck.setTextColor(Color.parseColor("#D9CBB6"));
        dngCheck.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        dngCheck.setButtonTintList(android.content.res.ColorStateList.valueOf(
                Color.parseColor("#D89B52")));
        dngCheck.setEnabled(false);
        controlRow.addView(dngCheck, new LinearLayout.LayoutParams(0, dp(44), 1f));

        shutterBtn = new Button(this);
        shutterBtn.setText("●");
        shutterBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 26);
        shutterBtn.setTextColor(Color.WHITE);
        GradientDrawable shutterBg = new GradientDrawable();
        shutterBg.setShape(GradientDrawable.OVAL);
        shutterBg.setColor(Color.parseColor("#F1E9DC"));
        shutterBg.setStroke(dp(5), Color.parseColor("#D89B52"));
        shutterBtn.setBackground(shutterBg);
        shutterBtn.setPadding(0, 0, 0, 0);
        shutterBtn.setOnClickListener(v -> takePhoto());
        LinearLayout.LayoutParams shutterLp = new LinearLayout.LayoutParams(dp(78), dp(78));
        shutterLp.setMargins(dp(8), 0, dp(8), 0);
        controlRow.addView(shutterBtn, shutterLp);

        LinearLayout.LayoutParams spacer = new LinearLayout.LayoutParams(0, dp(44), 1f);
        controlRow.addView(new View(this), spacer);
        bottomBar.addView(controlRow, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(84)));

        root.setOnApplyWindowInsetsListener((v, insets) -> {
            try {
                int top;
                int bottom;
                if (Build.VERSION.SDK_INT >= 30) {
                    android.graphics.Insets bars = insets.getInsets(
                            android.view.WindowInsets.Type.systemBars()
                                    | android.view.WindowInsets.Type.displayCutout());
                    top = bars.top;
                    bottom = bars.bottom;
                } else {
                    top = insets.getSystemWindowInsetTop();
                    bottom = insets.getSystemWindowInsetBottom();
                }
                topBar.setPadding(dp(10), top + dp(8), dp(10), 0);
                bottomBar.setPadding(dp(14), dp(8), dp(14), bottom + dp(12));
            } catch (Throwable ignored) {
            }
            return insets;
        });
        root.requestApplyInsets();

        glView.setOnTouchListener((v, ev) -> {
            if (ev.getAction() == MotionEvent.ACTION_DOWN) {
                float nx = ev.getX() / Math.max(1f, v.getWidth());
                float ny = ev.getY() / Math.max(1f, v.getHeight());
                gridView.focus(nx, ny);
                if (controller != null) {
                    controller.focusAt(nx, ny);
                }
                return true;
            }
            return false;
        });
        ensureCameraPermission();
    }

    private void applyPayload(String json) {
        try {
            JSONObject o = new JSONObject(json);
            lutName = o.optString("lutName", "");
            int n = o.optInt("lutSize", 0);
            String b64 = o.optString("lutB64", "");
            if (n >= 2 && b64.length() > 0) {
                byte[] bytes = Base64.decode(b64, Base64.DEFAULT);
                if (bytes.length >= n * n * n * 3) {
                    renderer.setLut(bytes, n);
                }
            }
            renderer.setTone((float) o.optDouble("exposure", 0.0),
                    (float) o.optDouble("contrast", 0.0),
                    (float) o.optDouble("saturation", 0.0),
                    (float) o.optDouble("vignette", 0.0));
            presetLabel.setText(lutName.length() == 0 ? "无 LUT" : lutName);
        } catch (Throwable ignored) {
            presetLabel.setText("无 LUT");
        }
    }

    private void ensureCameraPermission() {
        if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            startCameraIfAllowed();
            return;
        }
        if (permissionAsked) {
            showPermissionGate();
            return;
        }
        permissionAsked = true;
        requestPermissions(new String[]{Manifest.permission.CAMERA}, REQ_CAMERA);
    }

    private void startCameraIfAllowed() {
        if (!surfaceReady || checkSelfPermission(Manifest.permission.CAMERA)
                != PackageManager.PERMISSION_GRANTED) {
            return;
        }
        if (controller != null) {
            return;
        }
        controller = new CameraController(this, this);
        controller.setPreviewTexture(surfaceTexture);
        controller.open(useFront);
        cameraReady = false;
    }

    @Override
    public void onReady(int previewW, int previewH, int orientation,
                        boolean flashAvailable, boolean rawOk, int min, int max, int step) {
        sensorOrientation = orientation;
        rawSupported = rawOk;
        evMin = min;
        evMax = max;
        if (flashAvailable) {
            flashBtn.setAlpha(flashOn ? 1f : 0.55f);
        } else {
            flashBtn.setEnabled(false);
            flashBtn.setAlpha(0.25f);
        }
        int stepValue = Math.max(1, step);
        int range = Math.max(0, max - min);
        evBar.setMax(range);
        evBar.setProgress(Math.max(0, Math.min(range, ev - min)));
        dngCheck.setEnabled(rawSupported);
        if (!rawSupported) {
            dngCheck.setChecked(false);
        }
        renderer.setPreviewSize(previewW, previewH);
        int displayRotation = 90;
        try {
            int r = getWindowManager().getDefaultDisplay().getRotation();
            displayRotation = r == android.view.Surface.ROTATION_90 ? 90
                    : r == android.view.Surface.ROTATION_180 ? 180
                    : r == android.view.Surface.ROTATION_270 ? 270 : 0;
        } catch (Throwable ignored) {
        }
        int rotation = useFront ? (sensorOrientation + displayRotation) % 360
                : (sensorOrientation - displayRotation + 360) % 360;
        renderer.setRotation(rotation, useFront);
        cameraReady = true;
        status.setText("实拍预览 · 点击画面对焦 / 测光");
        if (controller != null) {
            controller.setEv(ev);
            controller.setFlash(flashOn);
        }
    }

    @Override
    public void onCaptureDone(File jpeg, File dng) {
        String jpgUrl = null;
        String dngUrl = null;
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
            runOnUiThread(() -> status.setText("回传失败：" + t.getMessage()));
            return;
        }
        Intent out = new Intent();
        out.putExtra(EXTRA_IMAGE_URL, jpgUrl);
        out.putExtra(EXTRA_DNG_URL, dngUrl);
        out.putExtra(EXTRA_KIND, "camera");
        setResult(RESULT_OK, out);
        runOnUiThread(() -> {
            Toast.makeText(this, "已拍下，正在回暗房…", Toast.LENGTH_SHORT).show();
            finish();
        });
    }

    @Override
    public void onDngUnavailable() {
        rawSupported = false;
        runOnUiThread(() -> {
            if (dngCheck != null) {
                dngCheck.setChecked(false);
                dngCheck.setEnabled(false);
            }
            status.setText("当前取景组合不支持 DNG，已切回 JPG");
        });
    }

    @Override
    public void onError(String message) {
        runOnUiThread(() -> {
            status.setText(message == null ? "相机错误" : message);
            Toast.makeText(this, message == null ? "相机错误" : message, Toast.LENGTH_SHORT).show();
        });
    }

    private void takePhoto() {
        if (!cameraReady || controller == null) {
            Toast.makeText(this, "取景器还没准备好", Toast.LENGTH_SHORT).show();
            return;
        }
        controller.capture(dngCheck.isChecked());
    }

    private void switchCamera() {
        if (!cameraReady || controller == null) {
            return;
        }
        useFront = !useFront;
        controller.close();
        controller = null;
        cameraReady = false;
        status.setText("正在切换镜头…");
        startCameraIfAllowed();
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_CAMERA) {
            if (grantResults != null && grantResults.length > 0
                    && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
                hidePermissionGate();
                startCameraIfAllowed();
            } else {
                showPermissionGate();
            }
        }
    }

    private void showPermissionGate() {
        if (permissionGate != null) {
            return;
        }
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);
        box.setPadding(dp(24), dp(24), dp(24), dp(24));
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(Color.parseColor("#E61A1714"));
        bg.setCornerRadius(dp(16));
        bg.setStroke(dp(1), Color.parseColor("#D89B52"));
        box.setBackground(bg);
        TextView t = new TextView(this);
        t.setText("需要相机权限\n\nFilmLab 用相机拍底片，不会上传照片。请在系统设置里允许「相机」后返回。");
        t.setTextColor(Color.WHITE);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        t.setGravity(Gravity.CENTER);
        box.addView(t, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        Button settingsBtn = new Button(this);
        settingsBtn.setText("去系统设置");
        settingsBtn.setOnClickListener(v -> {
            try {
                Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                        Uri.parse("package:" + getPackageName()));
                startActivity(i);
            } catch (Throwable ignored) {
            }
        });
        LinearLayout.LayoutParams bp = new LinearLayout.LayoutParams(dp(180), dp(46));
        bp.topMargin = dp(14);
        box.addView(settingsBtn, bp);
        permissionGate = box;
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.CENTER);
        root.addView(box, lp);
    }

    private void hidePermissionGate() {
        if (permissionGate != null) {
            try {
                root.removeView(permissionGate);
            } catch (Throwable ignored) {
            }
            permissionGate = null;
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (glView != null) {
            glView.onResume();
        }
        if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            hidePermissionGate();
            startCameraIfAllowed();
        }
    }

    @Override
    protected void onPause() {
        if (controller != null) {
            controller.close();
            controller = null;
        }
        cameraReady = false;
        if (glView != null) {
            glView.onPause();
        }
        super.onPause();
    }

    private Button iconButton(String text) {
        Button b = new Button(this);
        b.setText(text);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        b.setTextColor(Color.WHITE);
        b.setPadding(0, 0, 0, 0);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(0x66000000);
        bg.setCornerRadius(dp(22));
        b.setBackground(bg);
        return b;
    }

    private int dp(int value) {
        return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value,
                getResources().getDisplayMetrics());
    }

    private static class GridView extends View {
        private final Paint linePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint focusPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private float fx = -1f;
        private float fy = -1f;
        private long focusTime;
        private final Handler handler = new Handler(Looper.getMainLooper());

        GridView(Activity context) {
            super(context);
            linePaint.setColor(0x33FFFFFF);
            linePaint.setStrokeWidth(1f);
            focusPaint.setColor(0xFFF4D3A9);
            focusPaint.setStyle(Paint.Style.STROKE);
            focusPaint.setStrokeWidth(3f);
        }

        void focus(float nx, float ny) {
            fx = nx;
            fy = ny;
            focusTime = System.currentTimeMillis();
            invalidate();
            handler.removeCallbacksAndMessages(null);
            handler.postDelayed(this::invalidate, 900);
        }

        @Override
        protected void onDraw(Canvas canvas) {
            super.onDraw(canvas);
            int w = getWidth();
            int h = getHeight();
            canvas.drawLine(w / 3f, 0, w / 3f, h, linePaint);
            canvas.drawLine(2 * w / 3f, 0, 2 * w / 3f, h, linePaint);
            canvas.drawLine(0, h / 3f, w, h / 3f, linePaint);
            canvas.drawLine(0, 2 * h / 3f, w, 2 * h / 3f, linePaint);
            if (fx >= 0 && System.currentTimeMillis() - focusTime < 900) {
                float cx = fx * w;
                float cy = fy * h;
                float r = Math.min(w, h) * 0.09f;
                canvas.drawRoundRect(new RectF(cx - r, cy - r, cx + r, cy + r), 8, 8, focusPaint);
            }
        }
    }
}
