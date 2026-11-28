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
                     boolean flashAvailable, boolean rawSupported, int evMin, int evMax, int evStep);
        void onCaptureDone(File jpeg, File dng);
        void onError(String message);
        default void onDngUnavailable() { }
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
    private long lastExposure = 0;
    private int lastGain = 0;
    private boolean capturing;
    private File pendingJpeg;
    private File pendingDng;
    private Image pendingRawImage;
    private TotalCaptureResult pendingResult;
    private int sensorOrientation;
    private int previewW;
    private int previewH;
    private boolean closed;

    public CameraController(Context context, Callback callback) {
        this.context = context;
        this.callback = callback;
    }

    public void setPreviewTexture(SurfaceTexture texture) {
        this.surfaceTexture = texture;
    }

    public void open(boolean useFront) {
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
            Size preview = chooseSize(previewSizes, 1920, 1080, 4, 3);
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
            int evStep = 1;
            android.util.Rational step = characteristics.get(
                    CameraCharacteristics.CONTROL_AE_COMPENSATION_STEP);
            if (step != null) {
                evStep = Math.max(1, (int) Math.round(step.doubleValue()));
            }
            boolean flashAvailable = Boolean.TRUE.equals(characteristics.get(
                    CameraCharacteristics.FLASH_INFO_AVAILABLE));

            final Size rawFinal = raw;
            final boolean rawOk = rawSupported;
            callback.onReady(previewW, previewH, sensorOrientation,
                    flashAvailable, rawOk, evMin, evMax, evStep);

            List<Surface> outputs = new ArrayList<>();
            outputs.add(previewSurface);
            outputs.add(jpegReader.getSurface());
            if (rawOk && rawReader != null) {
                outputs.add(rawReader.getSurface());
            }
            openSession(outputs, rawOk, rawFinal);
        } catch (Throwable t) {
            callback.onError("打开相机失败：" + t.getClass().getSimpleName() + " " + t.getMessage());
        }
    }

    private void openSession(List<Surface> outputs, boolean includeRaw, Size rawFinal) throws CameraAccessException {
        if (device == null) {
            manager.openCamera(cameraId, new CameraDevice.StateCallback() {
                @Override
                public void onOpened(CameraDevice camera) {
                    device = camera;
                    try {
                        createSession(outputs, includeRaw);
                    } catch (Throwable t) {
                        callback.onError("创建相机会话失败：" + t.getClass().getSimpleName());
                    }
                }

                @Override
                public void onDisconnected(CameraDevice camera) {
                    try {
                        camera.close();
                    } catch (Throwable ignored) {
                    }
                    device = null;
                    callback.onError("相机被其他应用占用");
                }

                @Override
                public void onError(CameraDevice camera, int error) {
                    try {
                        camera.close();
                    } catch (Throwable ignored) {
                    }
                    device = null;
                    callback.onError("相机设备错误 " + error);
                }
            }, handler());
        } else {
            createSession(outputs, includeRaw);
        }
    }

    private void createSession(List<Surface> outputs, boolean includeRaw) throws CameraAccessException {
        if (device == null) {
            return;
        }
        device.createCaptureSession(outputs, new CameraCaptureSession.StateCallback() {
            @Override
            public void onConfigured(CameraCaptureSession s) {
                session = s;
                try {
                    previewBuilder = device.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW);
                    previewBuilder.addTarget(previewSurface);
                    applyPreviewControls(previewBuilder);
                    session.setRepeatingRequest(previewBuilder.build(), previewCb(), handler());
                } catch (Throwable t) {
                    if (includeRaw) {
                        // Some vivo/MTK devices cannot keep preview + JPEG + RAW in one session.
                        if (fallbackSession()) {
                            return;
                        }
                    }
                    callback.onError("开始预览失败：" + t.getClass().getSimpleName());
                }
            }

            @Override
            public void onConfigureFailed(CameraCaptureSession s) {
                if (includeRaw && fallbackSession()) {
                    return;
                }
                callback.onError("相机预览配置失败（可能被占用）");
            }
        }, handler());
    }

    private boolean fallbackSession() {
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
                    session = s;
                    try {
                        previewBuilder = device.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW);
                        previewBuilder.addTarget(previewSurface);
                        applyPreviewControls(previewBuilder);
                        session.setRepeatingRequest(previewBuilder.build(), previewCb(), handler());
                    } catch (Throwable t) {
                        callback.onError("开始预览失败：" + t.getClass().getSimpleName());
                    }
                }

                @Override
                public void onConfigureFailed(CameraCaptureSession s) {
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
                if (exp != null && exp > 0) { lastExposure = exp; }
                if (gain != null && gain > 0) { lastGain = gain; }
            }
        };
    }

    private void applyPreviewControls(CaptureRequest.Builder b) {        applyZoom(b);
        applyFocus(b);
        if (flashMode == 3) {
            b.set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_ON);
            b.set(CaptureRequest.FLASH_MODE, CaptureRequest.FLASH_MODE_TORCH);
        } else {
            b.set(CaptureRequest.FLASH_MODE, CaptureRequest.FLASH_MODE_OFF);
            b.set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_ON);
        }
        b.set(CaptureRequest.CONTROL_AE_EXPOSURE_COMPENSATION, ev);
    }

    private void applyZoom(CaptureRequest.Builder b) {
        try {
            if (android.os.Build.VERSION.SDK_INT >= 30 && ultraWide && zoom < 1f) {
                b.set(CaptureRequest.CONTROL_ZOOM_RATIO, zoom);
            } else if (zoom > 1f) {
                Rect active = characteristics.get(CameraCharacteristics.SENSOR_INFO_ACTIVE_ARRAY_SIZE);
                if (active != null) {
                    int w = Math.round(active.width() / zoom);
                    int h = Math.round(active.height() / zoom);
                    int cx = active.centerX(), cy = active.centerY();
                    Rect crop = new Rect(cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2);
                    crop.intersect(active);
                    b.set(CaptureRequest.SCALER_CROP_REGION, crop);
                }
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
            if (rot == 90) { sx = ny; sy = 1f - nx; }
            else if (rot == 180) { sx = 1f - nx; sy = 1f - ny; }
            else if (rot == 270) { sx = 1f - ny; sy = nx; }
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
                previewBuilder.set(CaptureRequest.CONTROL_AE_PRECAPTURE_TRIGGER,
                        CaptureRequest.CONTROL_AE_PRECAPTURE_TRIGGER_START);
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
        if (capturing || session == null || device == null) {
            return;
        }
        try {
            capturing = true;
            dngRequested = wantDng && rawSupported && rawReader != null;
            pendingJpeg = null;
            pendingDng = null;
            pendingRawImage = null;
            pendingResult = null;
            CaptureRequest.Builder b = device.createCaptureRequest(CameraDevice.TEMPLATE_STILL_CAPTURE);
            b.addTarget(jpegReader.getSurface());
            if (dngRequested) {
                b.addTarget(rawReader.getSurface());
            }
            applyZoom(b);
            if (focusLocked && lastExposure > 0) {
                b.set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_OFF);
                b.set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_OFF);
                b.set(CaptureRequest.SENSOR_EXPOSURE_TIME, lastExposure);
                b.set(CaptureRequest.SENSOR_SENSITIVITY, lastGain);
            } else {
                b.set(CaptureRequest.CONTROL_AF_MODE,
                        CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE);
                b.set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_ON);
            }
            b.set(CaptureRequest.CONTROL_AE_EXPOSURE_COMPENSATION, ev);
            if (flashMode == 1) {
                b.set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_ON_AUTO_FLASH);
                b.set(CaptureRequest.FLASH_MODE, CaptureRequest.FLASH_MODE_OFF);
            } else if (flashMode == 2 || flashMode == 3) {
                b.set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_ON_ALWAYS_FLASH);
                b.set(CaptureRequest.FLASH_MODE, CaptureRequest.FLASH_MODE_SINGLE);
            } else {
                b.set(CaptureRequest.FLASH_MODE, CaptureRequest.FLASH_MODE_OFF);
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
            capturing = false;
            callback.onError("快门失败：" + t.getClass().getSimpleName());
        }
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
            callback.onError("JPEG 保存失败：" + t.getClass().getSimpleName());
            capturing = false;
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
            pendingRawImage = image;
        } catch (Throwable t) {
            callback.onError("RAW 读取失败：" + t.getClass().getSimpleName());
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
        }
        capturing = false;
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
        closed = true;
        capturing = false;
        try {
            if (session != null) {
                session.close();
            }
        } catch (Throwable ignored) {
        }
        session = null;
        try {
            if (device != null) {
                device.close();
            }
        } catch (Throwable ignored) {
        }
        device = null;
        try {
            if (jpegReader != null) {
                jpegReader.close();
            }
            if (rawReader != null) {
                rawReader.close();
            }
        } catch (Throwable ignored) {
        }
        jpegReader = null;
        rawReader = null;
        if (thread != null) {
            try {
                thread.quitSafely();
            } catch (Throwable ignored) {
            }
            thread = null;
        }
        if (previewSurface != null) {
            try {
                previewSurface.release();
            } catch (Throwable ignored) {
            }
            previewSurface = null;
        }
        handler = null;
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
        Size best = null;
        double bestScore = Double.MAX_VALUE;
        for (Size s : sizes) {
            double score = Math.abs((double) s.getWidth() / s.getHeight()
                    - (double) aspectW / aspectH) * 1000
                    + Math.abs(s.getWidth() - targetW) + Math.abs(s.getHeight() - targetH);
            if (score < bestScore) {
                bestScore = score;
                best = s;
            }
        }
        return best;
    }

    private static int intValue(Integer i, int fallback) {
        return i == null ? fallback : i;
    }

    private static int intValue(android.util.Range<Integer> r, int fallback) {
        return r == null ? fallback : r.getLower();
    }
}
