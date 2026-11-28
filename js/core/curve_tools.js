/**
 * FilmLab Core · R10 曲线表工具（curve_tools.js）
 * -------------------------------------------------------------------------
 * 为什么单独一个文件：`js/fl_grade.js` 是 R8 的封板文件（MD5 8FFAF7DF，与
 * CEP 目录逐字节相同，不许再改）。R10 的「4 区参数化 + 单调样条点曲线」
 * 只属于 WebGL 独立暗房，因此抽到这里，由 gl_engine 直接调用。
 *
 * 输出约定：三通道 Float32Array(256)，值域 0..255；上传到 256×2 的
 * RGBA8 纹理时，上行存整数、下行存小数位（1/255 精度）。
 */
(function (root) {
  "use strict";

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }

  // 三角窗：t 落在 [a,b] 内给 1，端点 0
  function triW(t, a, b) {
    if (t <= a || t >= b) { return 0; }
    var mid = (a + b) / 2, half = (b - a) / 2;
    return 1 - Math.abs(t - mid) / half;
  }

  /**
   * Fritsch–Carlson 单调样条：给定 [x,y] 锚点，返回 256 个采样（0..1）。
   * 保证不过冲、不震荡；端点缺省补 (0,0)/(1,1)。
   */
  function monotoneSpline(anchors) {
    var pts = (anchors || []).filter(function (p) {
      return p && isFinite(p[0]) && isFinite(p[1]);
    }).map(function (p) { return [clamp(p[0], 0, 1), clamp(p[1], 0, 1)]; });
    pts.sort(function (a, b) { return a[0] - b[0]; });

    var uniq = [], i;
    for (i = 0; i < pts.length; i++) {
      if (!uniq.length || pts[i][0] - uniq[uniq.length - 1][0] > 1e-4) { uniq.push(pts[i]); }
    }
    if (!uniq.length || uniq[0][0] > 0.001) { uniq.unshift([0, 0]); }
    if (uniq[uniq.length - 1][0] < 0.999) { uniq.push([1, 1]); }

    var n = uniq.length, d = [], m = [];
    for (i = 0; i < n - 1; i++) {
      d.push((uniq[i + 1][1] - uniq[i][1]) / ((uniq[i + 1][0] - uniq[i][0]) || 1e-6));
    }
    m[0] = d[0]; m[n - 1] = d[n - 2];
    for (i = 1; i < n - 1; i++) { m[i] = (d[i - 1] * d[i] <= 0) ? 0 : (d[i - 1] + d[i]) / 2; }
    // 限幅：保证单调段内不超调
    for (i = 0; i < n - 1; i++) {
      if (Math.abs(d[i]) < 1e-9) { m[i] = 0; m[i + 1] = 0; continue; }
      var a1 = m[i] / d[i], b1 = m[i + 1] / d[i], s = a1 * a1 + b1 * b1;
      if (s > 9) { var tt = 3 / Math.sqrt(s); m[i] = tt * a1 * d[i]; m[i + 1] = tt * b1 * d[i]; }
    }

    var out = new Float32Array(256), k;
    for (k = 0; k < 256; k++) {
      var x = k / 255, j = 0;
      while (j < n - 2 && x > uniq[j + 1][0]) { j++; }
      var x0 = uniq[j][0], x1 = uniq[j + 1][0], h = (x1 - x0) || 1e-6, u = (x - x0) / h;
      var h00 = 2 * u * u * u - 3 * u * u + 1, h10 = u * u * u - 2 * u * u + u;
      var h01 = -2 * u * u * u + 3 * u * u, h11 = u * u * u - u * u;
      var y = h00 * uniq[j][1] + h10 * h * m[j] + h01 * uniq[j + 1][1] + h11 * h * m[j + 1];
      out[k] = clamp(y, 0, 1);
    }
    return out;
  }

  /**
   * 4 区参数化（hi/li/da/sh，-100..100）+ RGB 总曲线 + R/G/B 分通道点曲线 → 256×3 表。
   * 分通道查表走**相邻格线性插值**（不再 Math.round 取整），保住 1/255 以下的精度；
   * 这也是 256×2 纹理下行存小数位的意义：不插值等于把 16bit 通路白搭了。
   */
  function buildCurveTables(o) {
    o = o || {};
    var C = o.curves || {};
    var p = C.p || {};
    var base = monotoneSpline(C.rgb);
    var chR = (C.r && C.r.length) ? monotoneSpline(C.r) : null;
    var chG = (C.g && C.g.length) ? monotoneSpline(C.g) : null;
    var chB = (C.b && C.b.length) ? monotoneSpline(C.b) : null;

    var hi = (Number(p.hi) || 0) / 100, li = (Number(p.li) || 0) / 100;
    var da = (Number(p.da) || 0) / 100, sh = (Number(p.sh) || 0) / 100;

    var R = new Float32Array(256), G = new Float32Array(256), B = new Float32Array(256), k;
    function lerpTab(tab, v01) {
      var x = clamp(v01, 0, 1) * 255;
      var i0 = Math.floor(x), i1 = i0 < 255 ? i0 + 1 : 255, f = x - i0;
      return tab[i0] * (1 - f) + tab[i1] * f;
    }
    for (k = 0; k < 256; k++) {
      var t = k / 255, v = base[k];
      v += hi * 0.55 * Math.pow(Math.max(0, (t - 0.55) / 0.45), 1.5);
      v += li * 0.42 * triW(t, 0.28, 0.72);
      v += da * 0.38 * triW(t, 0.10, 0.52);
      v += sh * 0.50 * Math.pow(Math.max(0, (0.42 - t) / 0.42), 1.5);
      v = clamp(v, 0, 1);
      R[k] = (chR ? lerpTab(chR, v) : v) * 255;
      G[k] = (chG ? lerpTab(chG, v) : v) * 255;
      B[k] = (chB ? lerpTab(chB, v) : v) * 255;
    }
    return { r: R, g: G, b: B };
  }

  root.FLCurveTools = {
    buildCurveTables: buildCurveTables,
    monotoneSpline: monotoneSpline,
    triW: triW
  };
})(typeof window !== "undefined" ? window : this);
