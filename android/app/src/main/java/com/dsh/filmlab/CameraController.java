package com.dsh.filmlab;

import android.content.Context;
import android.graphics.ImageFormat;
import android.graphics.Rect;
import android.graphics.SurfaceTexture;
import android.hardware.camera2.CameraAccessException;
import android.hardware.camera2.CameraCaptureSession;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraDevice;
import android.hardware.camera2.CameraManager;
import android.hardware.camera2.CaptureRequest;
import android.hardware.camera2.CaptureResult;
import android.hardware.camera2.DngCreator;
import android.hardware.camera2.TotalCaptureResult;
import android.hardware.camera2.params.MeteringRectangle;
import android.hardware.camera2.params.StreamConfigurationMap;
import android.media.Image;
import android.media.ImageReader;
import android.os.Handler;
import android.os.HandlerThread;
import android.util.Size;
import android.view.Surface;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.List;

/**
 * Camera2 capture controller for the native FilmLab camera. It deliberately
 * uses only framework classes; no CameraX / AndroidX / mediapipe.
 */
public final class CameraController {
    public interface Callback {
        void onReady(int previewW, int previewH, int sensorOrientation,
                     boolean flashAvailable, boolean rawSupported, int evMin, int evMax, float evStep);
        void onCaptureDone(File jpeg, File dng);
        void onError(String message);
        default void onDngUnavailable() { }
        default void onCaptureFailed(String reason) { onError(reason); }
    }

    private final Context context;
    private final Callback callback;
    private CameraManager manager;
    private CameraDevice device;
    private CameraCaptureSession session;
    private CaptureRequest.Builder previewBuilder;
    private ImageReader jpegReader;
    private ImageReader rawReader;
    private HandlerThread thread;
    private Handler handler;
    private SurfaceTexture surfaceTexture;
    private Surface previewSurface;
    private String cameraId;
    private CameraCharacteristics characteristics;
    private boolean rawSupported;
    private boolean dngRequested;
    private boolean front;
    private int ev;
    private int flashMode; // 0 off, 1 auto, 2 on, 3 torch
    private float zoom = 1f;
    private float minZoom = 1f;
    private boolean ultraWide;
    private boolean focusLocked;
    private float focusAspect = 3f / 4f;
    private long lastExposure = 0;
    private int lastGain = 0;
    private float lastFocusDistance = 0f;
    private boolean capturing;
    private File pendingJpeg;
    private File pendingDng;
    private Image pendingRawImage;
    private TotalCaptureResult pendingResult;
    private int sensorOrientation;
    private int previewW;
    private int previewH;
    private boolean closed;
    private int generation;
    private boolean readySent;
    private boolean flashAvailable;
    private int readyEvMin, readyEvMax;
    private float readyEvStep = 1f;
    private Runnable captureTimeout;

    public CameraController(Context context, Callback callback) {
        this.context = context;
        this.callback = callback;
    }

    public void setPreviewTexture(SurfaceTexture texture) {
        this.surfaceTexture = texture;
    }

    public void open(boolean useFront) {
        final int gen = ++generation;
        closed = false;
        readySent = false;
        handler().post(() -> openInternal(useFront, gen));
    }

    private void openInternal(boolean useFront, int gen) {
        if (closed || gen != generation) { return; }
        this.front = useFront;
        if (surfaceTexture == null) {
            callback.onError("相机预览表面尚未就绪");
            return;
        }
        try {
            manager = (CameraManager) context.getSystemService(Context.CAMERA_SERVICE);
            if (manager == null) {
                callback.onError("CameraManager 不可用");
                return;
            }
            cameraId = chooseCamera(useFront);
            if (cameraId == null) {
                callback.onError("没有找到可用摄像头");
                return;
            }
            characteristics = manager.getCameraCharacteristics(cameraId);
            StreamConfigurationMap map = characteristics.get(
                    CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP);
            if (map == null) {
                callback.onError("相机不提供输出配置");
                return;
            }
            Size[] previewSizes = map.getOutputSizes(SurfaceTexture.class);
            Size[] jpegSizes = map.getOutputSizes(ImageFormat.JPEG);
            Size preview = chooseSize(previewSizes, 1920, 1440, 4, 3);
            Size jpeg = chooseSize(jpegSizes, 4000, 3000, 4, 3);
            if (preview == null || jpeg == null) {
                callback.onError("相机没有合适的预览/拍照尺寸");
                return;
            }
            rawSupported = supportsRaw(characteristics, map);
            Size raw = null;
            if (rawSupported) {
                Size[] rawSizes = map.getOutputSizes(ImageFormat.RAW_SENSOR);
                raw = chooseSize(rawSizes, 4000, 3000, 4, 3);
                if (raw == null) {
                    rawSupported = false;
                }
            }
            previewW = preview.getWidth();
            previewH = preview.getHeight();
            sensorOrientation = intValue(characteristics.get(
                    CameraCharacteristics.SENSOR_ORIENTATION), 90);
            ultraWide = detectUltraWide(characteristics);
            minZoom = ultraWide ? 0.6f : 1f;
            surfaceTexture.setDefaultBufferSize(previewW, previewH);
            previewSurface = new Surface(surfaceTexture);

            jpegReader = ImageReader.newInstance(jpeg.getWidth(), jpeg.getHeight(),
                    ImageFormat.JPEG, 2);
            rawReader = rawSupported ? ImageReader.newInstance(raw.getWidth(), raw.getHeight(),
                    ImageFormat.RAW_SENSOR, 2) : null;

            jpegReader.setOnImageAvailableListener(this::onJpegAvailable, handler());
            if (rawReader != null) {
                rawReader.setOnImageAvailableListener(this::onRawAvailable, handler());
            }

            int evMin;
            android.util.Range<Integer> evRange = characteristics.get(
                    CameraCharacteristics.CONTROL_AE_COMPENSATION_RANGE);
            if (evRange == null) {
                evMin = 0;
            } else {
                evMin = evRange.getLower();
            }
            int evMax = evRange == null ? 0 : evRange.getUpper();
            float evStep = 1f;
            android.util.Rational step = characteristics.get(
                    CameraCharacteristics.CONTROL_AE_COMPENSATION_STEP);
            if (step != null && step.floatValue() > 0f) {
                evStep = step.floatValue(); // 1/3、1/2 原样保留，不取整
            }
            readyEvMin = evMin;
            readyEvMax = evMax;
            readyEvStep = evStep;
            flashAvailable = Boolean.TRUE.equals(characteristics.get(
                    CameraCharacteristics.FLASH_INFO_AVAILABLE));

            final Size rawFinal = raw;
            final boolean rawOk = rawSupported;

            List<Surface> outputs = new ArrayList<>();
            outputs.add(previewSurface);
            outputs.add(jpegReader.getSurface());
            if (rawOk && rawReader != null) {
                outputs.add(rawReader.getSurface());
            }
            openSession(outputs, rawOk, rawFinal, gen);
        } catch (Throwable t) {
            callback.onError("打开相机失败：" + t.getClass().getSimpleName() + " " + t.getMessage());
        }
    }

    private void openSession(List<Surface> outputs, boolean includeRaw, Size rawFinal, int gen) throws CameraAccessException {
        if (device == null) {
            manager.openCamera(cameraId, new CameraDevice.StateCallback() {
                @Override
                public void onOpened(CameraDevice camera) {
                    if (closed || gen != generation) {
                        try { camera.close(); } catch (Throwable ignored) { }
                        return;
                    }
                    device = camera;
                    try {
                        createSession(outputs, includeRaw, gen);
                    } catch (Throwable t) {
                        callback.onError("创建相机会话失败：" + t.getClass().getSimpleName());
                    }
                }

                @Override
                public void onDisconnected(CameraDevice camera) {
                    try { camera.close(); } catch (Throwable ignored) { }
                    if (closed || gen != generation) { return; }
                    device = null;
                    cameraReadyFailed();
                    callback.onError("相机被其他应用占用");
                }

                @Override
                public void onError(CameraDevice camera, int error) {
                    try { camera.close(); } catch (Throwable ignored) { }
                    if (closed || gen != generation) { return; }
                    device = null;
                    cameraReadyFailed();
                    callback.onError("相机设备错误 " + error);
                }
            }, handler());
        } else {
            createSession(outputs, includeRaw, gen);
        }
    }

    private void createSession(List<Surface> outputs, boolean includeRaw, int gen) throws CameraAccessException {
        if (device == null) {
            return;
        }
        device.createCaptureSession(outputs, new CameraCaptureSession.StateCallback() {
            @Override
            public void onConfigured(CameraCaptureSession s) {
                if (closed || gen != generation) {
                    try { s.close(); } catch (Throwable ignored) { }
                    return;
                }
                session = s;
                try {
                    previewBuilder = device.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW);
                    previewBuilder.addTarget(previewSurface);
                    applyPreviewControls(previewBuilder);
                    session.setRepeatingRequest(previewBuilder.build(), previewCb(), handler());
                    notifyReady();
                } catch (Throwable t) {
                    if (includeRaw) {
                        // Some vivo/MTK devices cannot keep preview + JPEG + RAW in one session.
                        if (fallbackSession(gen)) {
                            return;
                        }
                    }
                    callback.onError("开始预览失败：" + t.getClass().getSimpleName());
                }
            }

            @Override
            public void onConfigureFailed(CameraCaptureSession s) {
                if (closed || gen != generation) { return; }
                if (includeRaw && fallbackSession(gen)) {
                    return;
                }
                callback.onError("相机预览配置失败（可能被占用）");
            }
        }, handler());
    }

    private void notifyReady() {
        if (closed || readySent) { return; }
        readySent = true;
        callback.onReady(previewW, previewH, sensorOrientation,
                flashAvailable, rawSupported, readyEvMin, readyEvMax, readyEvStep);
    }

    private void cameraReadyFailed() {
        readySent = false;
    }

    private boolean fallbackSession(int gen) {
        try {
            rawSupported = false;
            callback.onDngUnavailable();
            if (rawReader != null) {
                rawReader.close();
                rawReader = null;
            }
            List<Surface> fallback = new ArrayList<>();
            fallback.add(previewSurface);
            fallback.add(jpegReader.getSurface());
            device.createCaptureSession(fallback, new CameraCaptureSession.StateCallback() {
                @Override
                public void onConfigured(CameraCaptureSession s) {
                    if (closed || gen != generation) {
                        try { s.close(); } catch (Throwable ignored) { }
                        return;
                    }
                    session = s;
                    try {
                        previewBuilder = device.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW);
                        previewBuilder.addTarget(previewSurface);
                        applyPreviewControls(previewBuilder);
                        session.setRepeatingRequest(previewBuilder.build(), previewCb(), handler());
                        notifyReady();
                    } catch (Throwable t) {
                        callback.onError("开始预览失败：" + t.getClass().getSimpleName());
                    }
                }

                @Override
                public void onConfigureFailed(CameraCaptureSession s) {
                    if (closed || gen != generation) { return; }
                    callback.onError("相机预览配置失败（可能被占用）");
                }
            }, handler());
            return true;
        } catch (Throwable ignored) {
            return false;
        }
    }

    private CameraCaptureSession.CaptureCallback previewCb() {
        return new CameraCaptureSession.CaptureCallback() {
            @Override
            public void onCaptureCompleted(CameraCaptureSession session, CaptureRequest request,
                                           TotalCaptureResult result) {
                Long exp = result.get(CaptureResult.SENSOR_EXPOSURE_TIME);
                Integer gain = result.get(CaptureResult.SENSOR_SENSITIVITY);
                Float fd = result.get(CaptureResult.LENS_FOCUS_DISTANCE);
                if (exp != null && exp > 0) { lastExposure = exp; }
                if (gain != null && gain > 0) { lastGain = gain; }
                if (fd != null && fd > 0f) { lastFocusDistance = fd; }
            }
        };
    }

    private void applyPreviewControls(CaptureRequest.Builder b) {
        applyZoom(b);
        if (flashMode == 3) {
            b.set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_ON);
            b.set(CaptureRequest.FLASH_MODE, CaptureRequest.FLASH_MODE_TORCH);
        } else {
            b.set(CaptureRequest.FLASH_MODE, CaptureRequest.FLASH_MODE_OFF);
            b.set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_ON);
        }
        b.set(CaptureRequest.CONTROL_AE_EXPOSURE_COMPENSATION, ev);
        // Focus/AE lock must be applied last: it intentionally turns AE off and
        // restores the last metered exposure, so a preceding AE_MODE_ON would
        // silently cancel the lock.
        applyFocus(b);
    }

    private void applyZoom(CaptureRequest.Builder b) {
        try {
            Rect active = characteristics.get(CameraCharacteristics.SENSOR_INFO_ACTIVE_ARRAY_SIZE);
            if (android.os.Build.VERSION.SDK_INT >= 30 && ultraWide) {
                b.set(CaptureRequest.CONTROL_ZOOM_RATIO, zoom);
            }
            if (zoom > 1f && active != null) {
                int w = Math.round(active.width() / zoom);
                int h = Math.round(active.height() / zoom);
                int cx = active.centerX(), cy = active.centerY();
                Rect crop = new Rect(cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2);
                crop.intersect(active);
                b.set(CaptureRequest.SCALER_CROP_REGION, crop);
            } else if (active != null) {
                // 回到 1x 必须显式清掉旧 crop，否则上一档变焦会一直生效。
                b.set(CaptureRequest.SCALER_CROP_REGION, active);
            }
        } catch (Throwable ignored) {
        }
    }

    private void applyFocus(CaptureRequest.Builder b) {
        if (focusLocked && lastExposure > 0) {
            b.set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_OFF);
            b.set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_OFF);
            b.set(CaptureRequest.SENSOR_EXPOSURE_TIME, lastExposure);
            b.set(CaptureRequest.SENSOR_SENSITIVITY, lastGain);
            if (lastFocusDistance > 0f && characteristics != null) {
                Float min = characteristics.get(CameraCharacteristics.LENS_INFO_MINIMUM_FOCUS_DISTANCE);
                float cap = min == null || min <= 0f ? lastFocusDistance : Math.min(min, lastFocusDistance);
                b.set(CaptureRequest.LENS_FOCUS_DISTANCE, cap);
            }
        } else {
            b.set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE);
            b.set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_ON);
        }
    }

    public void setEv(int value) {
        ev = value;
        refreshPreview();
    }

    public void setFlashMode(int mode) {
        flashMode = Math.max(0, Math.min(3, mode));
        refreshPreview();
    }

    public void setZoom(float ratio) {
        zoom = Math.max(minZoom, Math.min(8f, ratio));
        refreshPreview();
    }

    public float getZoom() { return zoom; }
    public float getMinZoom() { return minZoom; }
    public boolean hasUltraWide() { return ultraWide; }

    /** Target viewport width/height; used only to invert preview crop on tap-to-focus. */
    public void setPreviewAspect(float widthOverHeight) {
        if (widthOverHeight > 0.1f && widthOverHeight < 10f) {
            focusAspect = widthOverHeight;
        }
    }

    public void setFocusLock(boolean locked) {
        focusLocked = locked;
        refreshPreview();
    }

    public boolean isFocusLocked() { return focusLocked; }

    private void refreshPreview() {
        try {
            if (session != null && previewBuilder != null) {
                applyPreviewControls(previewBuilder);
                session.setRepeatingRequest(previewBuilder.build(), previewCb(), handler());
            }
        } catch (Throwable ignored) {
        }
    }

    public void setFlash(boolean on) {
        setFlashMode(on ? 3 : 0);
    }

    public void focusAt(float nx, float ny) {
        if (characteristics == null) {
            return;
        }
        focusLocked = false;
        try {
            Rect active = characteristics.get(CameraCharacteristics.SENSOR_INFO_ACTIVE_ARRAY_SIZE);
            if (active == null) {
                return;
            }
            int rot = orientationDegrees();
            float sx = nx, sy = ny;
            // 前摄镜像 + 预览 1:1 居中裁切 + zoom 裁切逆映射：顺序必须与
            // CameraGlRenderer 的顶点/UV 管线一致，否则对焦点会偏。
            if (front) { sx = 1f - sx; }
            float oriented = (rot == 90 || rot == 270)
                    ? (float) previewH / Math.max(1, previewW)
                    : (float) previewW / Math.max(1, previewH);
            float cropX = 1f, cropY = 1f;
            if (focusAspect < oriented) { cropX = focusAspect / oriented; }
            else if (focusAspect > oriented) { cropY = oriented / focusAspect; }
            if (cropX > 0.01f) { sx = 0.5f + (sx - 0.5f) / cropX; }
            if (cropY > 0.01f) { sy = 0.5f + (sy - 0.5f) / cropY; }
            if (zoom > 1f) {
                sx = 0.5f + (sx - 0.5f) / zoom;
                sy = 0.5f + (sy - 0.5f) / zoom;
            }
            if (rot == 90) { float tx = sx; sx = sy; sy = 1f - tx; }
            else if (rot == 180) { sx = 1f - sx; sy = 1f - sy; }
            else if (rot == 270) { float tx = sx; sx = 1f - sy; sy = tx; }
            int x = active.left + (int) (Math.max(0f, Math.min(1f, sx)) * active.width());
            int y = active.top + (int) (Math.max(0f, Math.min(1f, sy)) * active.height());
            int half = Math.max(60, Math.min(active.width(), active.height()) / 12);
            Rect region = new Rect(
                    Math.max(active.left, x - half),
                    Math.max(active.top, y - half),
                    Math.min(active.right, x + half),
                    Math.min(active.bottom, y + half));
            MeteringRectangle mr = new MeteringRectangle(region,
                    MeteringRectangle.METERING_WEIGHT_MAX - 1);
            if (previewBuilder != null && session != null) {
                applyPreviewControls(previewBuilder);
                previewBuilder.set(CaptureRequest.CONTROL_AF_REGIONS, new MeteringRectangle[]{mr});
                previewBuilder.set(CaptureRequest.CONTROL_AE_REGIONS, new MeteringRectangle[]{mr});
                previewBuilder.set(CaptureRequest.CONTROL_AF_MODE,
                        CaptureRequest.CONTROL_AF_MODE_AUTO);
                // AE pretrigger 只允许一次性提交；残留在 repeating builder 里会每帧重启测光。
                session.setRepeatingRequest(previewBuilder.build(), previewCb(), handler());
                CaptureRequest.Builder trigger = device.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW);
                trigger.addTarget(previewSurface);
                trigger.set(CaptureRequest.CONTROL_AF_REGIONS, new MeteringRectangle[]{mr});
                trigger.set(CaptureRequest.CONTROL_AE_REGIONS, new MeteringRectangle[]{mr});
                trigger.set(CaptureRequest.CONTROL_AF_TRIGGER, CaptureRequest.CONTROL_AF_TRIGGER_START);
                trigger.set(CaptureRequest.CONTROL_AE_PRECAPTURE_TRIGGER,
                        CaptureRequest.CONTROL_AE_PRECAPTURE_TRIGGER_START);
                session.capture(trigger.build(), null, handler());
                handler().postDelayed(() -> {
                    try {
                        if (previewBuilder != null && session != null) {
                            applyPreviewControls(previewBuilder);
                            session.setRepeatingRequest(previewBuilder.build(), previewCb(), handler());
                        }
                    } catch (Throwable ignored) {
                    }
                }, 900);
            }
        } catch (Throwable ignored) {
        }
    }

    private int orientationDegrees() {
        int display = 0;
        try {
            int r = ((android.app.Activity) context).getWindowManager()
                    .getDefaultDisplay().getRotation();
            display = r == Surface.ROTATION_90 ? 90 : r == Surface.ROTATION_180 ? 180
                    : r == Surface.ROTATION_270 ? 270 : 0;
        } catch (Throwable ignored) {
        }
        return front ? (sensorOrientation + display) % 360
                : (sensorOrientation - display + 360) % 360;
    }

    public void capture(boolean wantDng) {
        if (closed || capturing || session == null || device == null) {
            return;
        }
        final int gen = generation;
        try {
            capturing = true;
            dngRequested = wantDng && rawSupported && rawReader != null;
            pendingJpeg = null;
            pendingDng = null;
            pendingRawImage = null;
            pendingResult = null;
            captureTimeout = () -> {
                if (capturing && gen == generation) {
                    abortCapture("拍摄超时：JPEG/RAW 未在 4s 内回齐");
                }
            };
            handler().postDelayed(captureTimeout, 4000);
            CaptureRequest.Builder b = device.createCaptureRequest(CameraDevice.TEMPLATE_STILL_CAPTURE);
            b.addTarget(jpegReader.getSurface());
            if (dngRequested) {
                b.addTarget(rawReader.getSurface());
            }
            applyZoom(b);
            b.set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_ON);
            b.set(CaptureRequest.FLASH_MODE, CaptureRequest.FLASH_MODE_OFF);
            if (flashMode == 1) {
                b.set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_ON_AUTO_FLASH);
                b.set(CaptureRequest.FLASH_MODE, CaptureRequest.FLASH_MODE_OFF);
            } else if (flashMode == 2 || flashMode == 3) {
                b.set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_ON_ALWAYS_FLASH);
                b.set(CaptureRequest.FLASH_MODE, CaptureRequest.FLASH_MODE_SINGLE);
            }
            b.set(CaptureRequest.CONTROL_AE_EXPOSURE_COMPENSATION, ev);
            if (focusLocked && lastExposure > 0) {
                b.set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_OFF);
                b.set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_OFF);
                b.set(CaptureRequest.SENSOR_EXPOSURE_TIME, lastExposure);
                b.set(CaptureRequest.SENSOR_SENSITIVITY, lastGain);
            } else {
                b.set(CaptureRequest.CONTROL_AF_MODE,
                        CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE);
            }
            b.set(CaptureRequest.JPEG_QUALITY, (byte) 95);
            b.set(CaptureRequest.JPEG_ORIENTATION, jpegOrientation());
            session.capture(b.build(), new CameraCaptureSession.CaptureCallback() {
                @Override
                public void onCaptureCompleted(CameraCaptureSession s, CaptureRequest request,
                                               TotalCaptureResult result) {
                    pendingResult = result;
                    maybeFinish();
                }
            }, handler());
        } catch (Throwable t) {
            abortCapture("快门失败：" + t.getClass().getSimpleName());
        }
    }

    private void abortCapture(String reason) {
        if (!capturing) { return; }
        capturing = false;
        if (captureTimeout != null && handler != null) {
            try { handler.removeCallbacks(captureTimeout); } catch (Throwable ignored) { }
        }
        captureTimeout = null;
        if (pendingRawImage != null) {
            try { pendingRawImage.close(); } catch (Throwable ignored) { }
            pendingRawImage = null;
        }
        if (pendingJpeg != null) {
            try { pendingJpeg.delete(); } catch (Throwable ignored) { }
            pendingJpeg = null;
        }
        if (pendingDng != null) {
            try { pendingDng.delete(); } catch (Throwable ignored) { }
            pendingDng = null;
        }
        callback.onCaptureFailed(reason);
    }

    private int jpegOrientation() {
        int rotation = 0;
        try {
            int display = ((android.app.Activity) context).getWindowManager()
                    .getDefaultDisplay().getRotation();
            rotation = display == Surface.ROTATION_90 ? 90
                    : display == Surface.ROTATION_180 ? 180
                    : display == Surface.ROTATION_270 ? 270 : 0;
        } catch (Throwable ignored) {
        }
        if (front) {
            return (sensorOrientation + rotation) % 360;
        }
        return (sensorOrientation - rotation + 360) % 360;
    }

    private void onJpegAvailable(ImageReader reader) {
        Image image = null;
        try {
            image = reader.acquireNextImage();
            if (image == null) {
                return;
            }
            if (!capturing) {
                try { image.close(); } catch (Throwable ignored) { }
                return;
            }
            ByteBuffer buffer = image.getPlanes()[0].getBuffer();
            byte[] bytes = new byte[buffer.remaining()];
            buffer.get(bytes);
            File f = new File(context.getFilesDir(),
                    "camera-" + System.currentTimeMillis() + ".jpg");
            try (OutputStream out = new FileOutputStream(f)) {
                out.write(bytes);
            }
            pendingJpeg = f;
        } catch (Throwable t) {
            abortCapture("JPEG 保存失败：" + t.getClass().getSimpleName());
        } finally {
            if (image != null) {
                try {
                    image.close();
                } catch (Throwable ignored) {
                }
            }
        }
        maybeFinish();
    }

    private void onRawAvailable(ImageReader reader) {
        Image image = null;
        try {
            image = reader.acquireNextImage();
            if (image == null) {
                return;
            }
            if (!capturing) {
                try { image.close(); } catch (Throwable ignored) { }
                return;
            }
            pendingRawImage = image;
            image = null; // 所有权移交 pendingRawImage，由 writeDng / abortCapture 关闭
        } catch (Throwable t) {
            if (image != null) {
                try { image.close(); } catch (Throwable ignored) { }
            }
            abortCapture("RAW 读取失败：" + t.getClass().getSimpleName());
            return;
        }
        maybeFinish();
    }

    private void maybeFinish() {
        if (!capturing) {
            return;
        }
        if (pendingJpeg == null) {
            return;
        }
        if (dngRequested) {
            if (pendingRawImage == null || pendingResult == null) {
                return;
            }
            pendingDng = writeDng(pendingRawImage, pendingResult);
            pendingRawImage = null; // writeDng 已在 finally 关闭 raw，避免 releaseLocked 二次 close
        }
        capturing = false;
        if (captureTimeout != null && handler != null) {
            try { handler.removeCallbacks(captureTimeout); } catch (Throwable ignored) { }
        }
        captureTimeout = null;
        File jpg = pendingJpeg;
        File dng = pendingDng;
        pendingJpeg = null;
        pendingDng = null;
        callback.onCaptureDone(jpg, dng);
    }

    private File writeDng(Image raw, TotalCaptureResult result) {
        File outFile = new File(context.getFilesDir(),
                "camera-" + System.currentTimeMillis() + ".dng");
        DngCreator creator = null;
        try {
            creator = new DngCreator(characteristics, result);
            try (OutputStream out = new FileOutputStream(outFile)) {
                creator.writeImage(out, raw);
            }
            return outFile;
        } catch (Throwable t) {
            try {
                outFile.delete();
            } catch (Throwable ignored) {
            }
            callback.onError("DNG 写入失败：" + t.getClass().getSimpleName());
            return null;
        } finally {
            if (creator != null) {
                try {
                    creator.close();
                } catch (Throwable ignored) {
                }
            }
            try {
                raw.close();
            } catch (Throwable ignored) {
            }
        }
    }

    public void close() {
        generation++;
        closed = true;
        Handler h = handler;
        if (h != null) {
            h.post(this::releaseLocked);
        } else {
            releaseLocked();
        }
    }

    private void releaseLocked() {
        capturing = false;
        if (captureTimeout != null && handler != null) {
            try { handler.removeCallbacks(captureTimeout); } catch (Throwable ignored) { }
        }
        captureTimeout = null;
        if (pendingRawImage != null) {
            try { pendingRawImage.close(); } catch (Throwable ignored) { }
            pendingRawImage = null;
        }
        try {
            if (pendingJpeg != null) { pendingJpeg.delete(); }
            if (pendingDng != null) { pendingDng.delete(); }
        } catch (Throwable ignored) { }
        pendingJpeg = null;
        pendingDng = null;
        try {
            if (session != null) { session.close(); }
        } catch (Throwable ignored) { }
        session = null;
        try {
            if (device != null) { device.close(); }
        } catch (Throwable ignored) { }
        device = null;
        try {
            if (jpegReader != null) { jpegReader.close(); }
            if (rawReader != null) { rawReader.close(); }
        } catch (Throwable ignored) { }
        jpegReader = null;
        rawReader = null;
        if (previewSurface != null) {
            try { previewSurface.release(); } catch (Throwable ignored) { }
            previewSurface = null;
        }
        if (thread != null) {
            try { thread.quitSafely(); } catch (Throwable ignored) { }
            thread = null;
        }
        handler = null;
        readySent = false;
    }

    private Handler handler() {
        if (handler == null) {
            thread = new HandlerThread("FilmLabCamera");
            thread.start();
            handler = new Handler(thread.getLooper());
        }
        return handler;
    }

    private String chooseCamera(boolean useFront) {
        try {
            for (String id : manager.getCameraIdList()) {
                CameraCharacteristics c = manager.getCameraCharacteristics(id);
                Integer facing = c.get(CameraCharacteristics.LENS_FACING);
                if (facing == null) {
                    continue;
                }
                boolean isFront = facing == CameraCharacteristics.LENS_FACING_FRONT;
                if ((useFront && isFront) || (!useFront && !isFront)) {
                    return id;
                }
            }
        } catch (Throwable ignored) {
        }
        return null;
    }

    private static boolean detectUltraWide(CameraCharacteristics c) {
        try {
            if (android.os.Build.VERSION.SDK_INT >= 30) {
                android.util.Range<Float> zr = c.get(CameraCharacteristics.CONTROL_ZOOM_RATIO_RANGE);
                if (zr != null && zr.getLower() < 0.9f) { return true; }
            }
            float[] focal = c.get(CameraCharacteristics.LENS_INFO_AVAILABLE_FOCAL_LENGTHS);
            if (focal != null && focal.length > 1) {
                float min = focal[0], max = focal[0];
                for (float f : focal) { min = Math.min(min, f); max = Math.max(max, f); }
                if (max > 0 && min / max < 0.9f) { return true; }
            }
        } catch (Throwable ignored) {
        }
        return false;
    }

    private static boolean supportsRaw(CameraCharacteristics c, StreamConfigurationMap map) {
        try {
            int[] caps = c.get(CameraCharacteristics.REQUEST_AVAILABLE_CAPABILITIES);
            if (caps == null) {
                return false;
            }
            boolean rawCap = false;
            for (int cap : caps) {
                if (cap == CameraCharacteristics.REQUEST_AVAILABLE_CAPABILITIES_RAW) {
                    rawCap = true;
                }
            }
            Size[] sizes = map.getOutputSizes(ImageFormat.RAW_SENSOR);
            return rawCap && sizes != null && sizes.length > 0;
        } catch (Throwable ignored) {
            return false;
        }
    }

    private static Size chooseSize(Size[] sizes, int targetW, int targetH,
                                   int aspectW, int aspectH) {
        if (sizes == null || sizes.length == 0) {
            return null;
        }
        double targetRatio = (double) aspectW / aspectH;
        // 先按宽高比硬过滤：3:4 请求绝不能因为 1920×1080 分辨率更接近而选到
        // 16:9 预览流（那是取景器人物被横向拉伸/裁切的根因）。2.5% 容差只允许
        // 真正同比例的流（如 1440×1080、1920×1440、4000×3000）。
        Size[] pool = sizes;
        Size[] strict = filterByAspect(sizes, targetRatio, 0.025);
        if (strict.length > 0) {
            pool = strict;
        } else {
            Size[] loose = filterByAspect(sizes, targetRatio, 0.08);
            if (loose.length > 0) { pool = loose; }
        }
        Size best = null;
        double bestScore = Double.MAX_VALUE;
        for (Size s : pool) {
            double score = Math.abs((double) s.getWidth() / s.getHeight() - targetRatio) * 10000
                    + Math.abs(s.getWidth() - targetW) + Math.abs(s.getHeight() - targetH);
            if (score < bestScore) {
                bestScore = score;
                best = s;
            }
        }
        return best;
    }

    private static Size[] filterByAspect(Size[] sizes, double targetRatio, double tolerance) {
        java.util.ArrayList<Size> out = new java.util.ArrayList<>();
        for (Size s : sizes) {
            if (s == null || s.getWidth() <= 0 || s.getHeight() <= 0) { continue; }
            double ratio = (double) s.getWidth() / s.getHeight();
            if (Math.abs(ratio - targetRatio) <= tolerance) { out.add(s); }
        }
        return out.toArray(new Size[0]);
    }

    private static int intValue(Integer i, int fallback) {
        return i == null ? fallback : i;
    }

    private static int intValue(android.util.Range<Integer> r, int fallback) {
        return r == null ? fallback : r.getLower();
    }
}
