package com.dsh.filmlab;

import android.graphics.SurfaceTexture;
import android.opengl.GLES11Ext;
import android.opengl.GLES20;
import android.opengl.GLSurfaceView;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.FloatBuffer;

import javax.microedition.khronos.egl.EGLConfig;
import javax.microedition.khronos.opengles.GL10;

/**
 * Camera OES preview + real 3D LUT strip.
 *
 * Orientation comes from SurfaceTexture.getTransformMatrix() only. The vertex
 * quad stays axis-aligned; UV is transformed by the camera matrix, then
 * center-cropped to the target viewport aspect using the matrix column vectors
 * to detect 90/270 transposition. This keeps circles circular in 3:4 / 1:1 /
 * 16:9 / full-screen instead of stretching the preview.
 * LUT strip layout matches FLLutTools.gridToStrip: x = b*N + r, y = g,
 * sampled with standard trilinear interpolation.
 */
public final class CameraGlRenderer implements GLSurfaceView.Renderer,
        SurfaceTexture.OnFrameAvailableListener {
    public interface SurfaceListener {
        void onSurfaceTexture(SurfaceTexture texture);
    }

    private static final String VERT =
            "attribute vec4 aPos;\n" +
            "attribute vec4 aTex;\n" +
            "uniform mat4 uTexMatrix;\n" +
            "uniform float uMirror;\n" +
            "uniform vec2 uCrop;\n" +
            "varying vec2 vTex;\n" +
            "varying vec2 vScreen;\n" +
            "void main() {\n" +
            "  vec2 p = aPos.xy;\n" +
            "  if (uMirror > 0.5) { p.x = -p.x; }\n" +
            "  gl_Position = vec4(p, 0.0, 1.0);\n" +
            "  vec2 uv = (uTexMatrix * vec4(aTex.xy, 0.0, 1.0)).xy;\n" +
            "  // 1:1 center crop AFTER camera transform: no geometric rotation, no\n" +
            "  // guessed crop-axis swap. uCrop is computed from matrix columns + viewport.\n" +
            "  uv = vec2(0.5) + (uv - vec2(0.5)) * uCrop;\n" +
            "  vTex = uv;\n" +
            "  vScreen = p * 0.5 + 0.5;\n" +
            "}\n";

    private static final String FRAG =
            "#extension GL_OES_EGL_image_external : require\n" +
            "precision mediump float;\n" +
            "varying vec2 vTex;\n" +
            "varying vec2 vScreen;\n" +
            "uniform samplerExternalOES uCam;\n" +
            "uniform sampler2D uLut;\n" +
            "uniform float uHasLut;\n" +
            "uniform float uLutN;\n" +
            "uniform float uLutIntensity;\n" +
            "uniform float uExposure;\n" +
            "uniform float uContrast;\n" +
            "uniform float uSaturation;\n" +
            "uniform float uVignette;\n" +
            "vec3 lutStrip(vec3 c) {\n" +
            "  float n = max(2.0, uLutN);\n" +
            "  vec3 scaled = clamp(c, 0.0, 1.0) * (n - 1.0);\n" +
            "  float b0 = floor(scaled.b);\n" +
            "  float b1 = min(b0 + 1.0, n - 1.0);\n" +
            "  float frac = scaled.b - b0;\n" +
            "  vec2 rg = scaled.rg;\n" +
            "  vec2 uv0 = vec2((b0 * n + rg.x + 0.5) / (n * n), (rg.y + 0.5) / n);\n" +
            "  vec2 uv1 = vec2((b1 * n + rg.x + 0.5) / (n * n), (rg.y + 0.5) / n);\n" +
            "  vec3 c0 = texture2D(uLut, uv0).rgb;\n" +
            "  vec3 c1 = texture2D(uLut, uv1).rgb;\n" +
            "  return mix(c0, c1, frac);\n" +
            "}\n" +
            "void main() {\n" +
            "  vec3 c = texture2D(uCam, vTex).rgb;\n" +
            "  vec3 orig = c;\n" +
            "  c = c * pow(2.0, uExposure);\n" +
            "  c = (c - 0.5) * uContrast + 0.5;\n" +
            "  float l = dot(c, vec3(0.299, 0.587, 0.114));\n" +
            "  c = mix(vec3(l), c, uSaturation);\n" +
            "  if (uHasLut > 0.5) {\n" +
            "    vec3 lutColor = lutStrip(c);\n" +
            "    c = mix(c, lutColor, clamp(uLutIntensity, 0.0, 1.0));\n" +
            "  }\n" +
            "  float d = distance(vScreen, vec2(0.5, 0.5));\n" +
            "  c *= 1.0 - uVignette * 0.38 * smoothstep(0.38, 0.9, d);\n" +
            "  gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);\n" +
            "}\n";

    private final SurfaceListener listener;
    private volatile int lutSize;
    private volatile byte[] pendingLut;
    private volatile boolean lutDirty;
    private volatile float exposure;
    private volatile float contrast = 1.0f;
    private volatile float saturation = 1.0f;
    private volatile float vignette;
    private volatile float lutIntensity = 1.0f;
    private volatile int rotation;
    private volatile boolean mirror;
    private volatile float targetAspect = 3f / 4f;
    private int program;
    private int aPos;
    private int aTex;
    private int uTexMatrix;
    private int uMirror;
    private int uCrop;
    private int uCam;
    private int uLut;
    private int uHasLut;
    private int uLutN;
    private int uLutIntensity;
    private int uExposure;
    private int uContrast;
    private int uSaturation;
    private int uVignette;
    private int oesTexture;
    private int lutTexture;
    private SurfaceTexture surfaceTexture;
    private FloatBuffer pos;
    private FloatBuffer tex;
    private final float[] matrix = new float[16];
    private int viewW;
    private int viewH;
    private int previewW = 1280;
    private int previewH = 720;

    public CameraGlRenderer(SurfaceListener listener) {
        this.listener = listener;
    }

    public void setPreviewSize(int w, int h) {
        previewW = Math.max(2, w);
        previewH = Math.max(2, h);
    }

    /** degrees is the already-resolved sensor-vs-display rotation (0/90/180/270). */
    public void setRotation(int degrees, boolean mirrorFront) {
        rotation = ((degrees % 360) + 360) % 360;
        mirror = mirrorFront;
    }

    public void setTargetAspect(float widthOverHeight) {
        if (widthOverHeight > 0.1f && widthOverHeight < 10f) {
            targetAspect = widthOverHeight;
        }
    }

    public void setTone(float ev, float contrastValue, float saturationValue, float vignetteValue) {
        exposure = ev;
        contrast = Math.max(0.4f, Math.min(2.2f, 1.0f + contrastValue / 300.0f));
        saturation = Math.max(0.0f, Math.min(2.0f, 1.0f + saturationValue / 200.0f));
        vignette = Math.max(0.0f, Math.min(0.5f, vignetteValue / 200.0f));
    }

    public void setLutIntensity(float value) {
        lutIntensity = Math.max(0f, Math.min(1f, value));
    }

    public void setLut(byte[] strip, int size) {
        if (strip == null || size < 2) {
            pendingLut = null;
            lutSize = 0;
        } else {
            pendingLut = strip;
            lutSize = size;
        }
        lutDirty = true;
    }

    public SurfaceTexture getSurfaceTexture() {
        return surfaceTexture;
    }

    @Override
    public void onSurfaceCreated(GL10 gl, EGLConfig config) {
        program = buildProgram(VERT, FRAG);
        aPos = GLES20.glGetAttribLocation(program, "aPos");
        aTex = GLES20.glGetAttribLocation(program, "aTex");
        uTexMatrix = GLES20.glGetUniformLocation(program, "uTexMatrix");
        uMirror = GLES20.glGetUniformLocation(program, "uMirror");
        uCrop = GLES20.glGetUniformLocation(program, "uCrop");
        uCam = GLES20.glGetUniformLocation(program, "uCam");
        uLut = GLES20.glGetUniformLocation(program, "uLut");
        uHasLut = GLES20.glGetUniformLocation(program, "uHasLut");
        uLutN = GLES20.glGetUniformLocation(program, "uLutN");
        uLutIntensity = GLES20.glGetUniformLocation(program, "uLutIntensity");
        uExposure = GLES20.glGetUniformLocation(program, "uExposure");
        uContrast = GLES20.glGetUniformLocation(program, "uContrast");
        uSaturation = GLES20.glGetUniformLocation(program, "uSaturation");
        uVignette = GLES20.glGetUniformLocation(program, "uVignette");

        pos = floatBuffer(new float[]{
                -1f, -1f, 1f, -1f, -1f, 1f,
                1f, -1f, -1f, 1f, 1f, 1f
        });
        tex = floatBuffer(new float[]{
                0f, 0f, 1f, 0f, 0f, 1f,
                1f, 0f, 0f, 1f, 1f, 1f
        });

        int[] t = new int[1];
        GLES20.glGenTextures(1, t, 0);
        oesTexture = t[0];
        GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, oesTexture);
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES,
                GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR);
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES,
                GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR);
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES,
                GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE);
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES,
                GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE);
        surfaceTexture = new SurfaceTexture(oesTexture);
        surfaceTexture.setOnFrameAvailableListener(this);
        if (listener != null) {
            listener.onSurfaceTexture(surfaceTexture);
        }

        int[] l = new int[1];
        GLES20.glGenTextures(1, l, 0);
        lutTexture = l[0];
        GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, lutTexture);
        GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR);
        GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR);
        GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE);
        GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE);
        ByteBuffer identity = ByteBuffer.allocateDirect(3);
        identity.put(new byte[]{(byte) 0, (byte) 0, (byte) 0});
        identity.position(0);
        GLES20.glTexImage2D(GLES20.GL_TEXTURE_2D, 0, GLES20.GL_RGB, 1, 1, 0,
                GLES20.GL_RGB, GLES20.GL_UNSIGNED_BYTE, identity);
        // EGL 重建会换掉 lutTexture；CPU 侧缓存的 pendingLut 必须重新上传，否则整屏黑。
        lutDirty = pendingLut != null && lutSize >= 2;
        GLES20.glClearColor(0f, 0f, 0f, 1f);
    }

    @Override
    public void onSurfaceChanged(GL10 gl, int width, int height) {
        viewW = width;
        viewH = height;
        GLES20.glViewport(0, 0, width, height);
    }

    @Override
    public void onDrawFrame(GL10 gl) {
        GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT);
        if (surfaceTexture == null) {
            return;
        }
        try {
            surfaceTexture.updateTexImage();
            surfaceTexture.getTransformMatrix(matrix);
        } catch (Throwable ignored) {
            return;
        }
        float[] vp = viewport();
        GLES20.glViewport((int) vp[0], (int) vp[1], (int) vp[2], (int) vp[3]);
        GLES20.glUseProgram(program);
        uploadLutIfNeeded();

        GLES20.glActiveTexture(GLES20.GL_TEXTURE0);
        GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, oesTexture);
        GLES20.glUniform1i(uCam, 0);

        GLES20.glActiveTexture(GLES20.GL_TEXTURE1);
        GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, lutTexture);
        GLES20.glUniform1i(uLut, 1);
        GLES20.glUniform1f(uHasLut, lutSize >= 2 ? 1f : 0f);
        GLES20.glUniform1f(uLutN, Math.max(2, lutSize));
        GLES20.glUniform1f(uLutIntensity, lutIntensity);
        GLES20.glUniform1f(uExposure, exposure);
        GLES20.glUniform1f(uContrast, contrast);
        GLES20.glUniform1f(uSaturation, saturation);
        GLES20.glUniform1f(uVignette, vignette);
        // SurfaceTexture 矩阵已经把传感器方向转到屏幕方向。用矩阵列向量判断
        // 是否发生 90/270 转置，再拿“矩阵输出空间”的图像宽高比与 viewport
        // 宽高比做 1:1 居中裁切；几何顶点不再手动旋转，彻底避免拉伸。
        float m00 = matrix[0], m01 = matrix[1];
        float m10 = matrix[4], m11 = matrix[5];
        boolean transposed = Math.abs(m01) > Math.abs(m00);
        float oriented = transposed
                ? (float) previewH / Math.max(1, previewW)
                : (float) previewW / Math.max(1, previewH);
        float target = vp[2] / Math.max(1f, vp[3]);
        float cropX = 1f, cropY = 1f;
        if (target < oriented) {
            cropX = target / oriented;
        } else if (target > oriented) {
            cropY = oriented / target;
        }
        GLES20.glUniform2f(uCrop, cropX, cropY);
        // Camera2 的 SurfaceTexture 矩阵本身就带 Y 轴坐标系手性转换，
        // 后摄 det<0 是正常正像，不能据此再异或翻转；只有前摄自拍才镜像。
        GLES20.glUniform1f(uMirror, mirror ? 1f : 0f);
        GLES20.glUniformMatrix4fv(uTexMatrix, 1, false, matrix, 0);

        GLES20.glEnableVertexAttribArray(aPos);
        GLES20.glVertexAttribPointer(aPos, 2, GLES20.GL_FLOAT, false, 0, pos);
        GLES20.glEnableVertexAttribArray(aTex);
        GLES20.glVertexAttribPointer(aTex, 2, GLES20.GL_FLOAT, false, 0, tex);
        GLES20.glDrawArrays(GLES20.GL_TRIANGLES, 0, 6);
        GLES20.glDisableVertexAttribArray(aPos);
        GLES20.glDisableVertexAttribArray(aTex);
    }

    private float[] viewport() {
        if (viewW <= 0 || viewH <= 0) {
            return new float[]{0, 0, Math.max(1, viewW), Math.max(1, viewH)};
        }
        int vw = viewW;
        int vh = Math.round(viewW / Math.max(0.1f, targetAspect));
        if (vh > viewH) {
            vh = viewH;
            vw = Math.round(viewH * targetAspect);
        }
        return new float[]{(viewW - vw) / 2f, (viewH - vh) / 2f, vw, vh};
    }

    private void uploadLutIfNeeded() {
        if (!lutDirty) {
            return;
        }
        lutDirty = false;
        byte[] data = pendingLut;
        int n = lutSize;
        if (data == null || n < 2 || data.length < n * n * n * 3) {
            return;
        }
        GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, lutTexture);
        GLES20.glPixelStorei(GLES20.GL_UNPACK_ALIGNMENT, 1);
        ByteBuffer buf = ByteBuffer.allocateDirect(data.length);
        buf.put(data);
        buf.position(0);
        GLES20.glTexImage2D(GLES20.GL_TEXTURE_2D, 0, GLES20.GL_RGB, n * n, n, 0,
                GLES20.GL_RGB, GLES20.GL_UNSIGNED_BYTE, buf);
    }

    @Override
    public void onFrameAvailable(SurfaceTexture st) {
    }

    private static int buildProgram(String vert, String frag) {
        int v = compile(GLES20.GL_VERTEX_SHADER, vert);
        int f = compile(GLES20.GL_FRAGMENT_SHADER, frag);
        int p = GLES20.glCreateProgram();
        GLES20.glAttachShader(p, v);
        GLES20.glAttachShader(p, f);
        GLES20.glLinkProgram(p);
        GLES20.glDeleteShader(v);
        GLES20.glDeleteShader(f);
        return p;
    }

    private static int compile(int type, String src) {
        int s = GLES20.glCreateShader(type);
        GLES20.glShaderSource(s, src);
        GLES20.glCompileShader(s);
        return s;
    }

    private static FloatBuffer floatBuffer(float[] values) {
        FloatBuffer b = ByteBuffer.allocateDirect(values.length * 4)
                .order(ByteOrder.nativeOrder()).asFloatBuffer();
        b.put(values);
        b.position(0);
        return b;
    }
}
