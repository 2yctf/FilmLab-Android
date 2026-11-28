/**
 * FilmLab Core · WebGL1 电影暗房 GPU 渲染引擎（零 PS、零 Node、跨桌面与手机端）
 * -------------------------------------------------------------------------
 * 设计目标：
 * 1. 用 WebGL1 60fps 实时管线替代原 CPU Canvas2D，预览耗时从 ~638ms 压至 <30ms。
 * 2. 所有核心数学与 R8 标定保持同构：
 *    - 1D 影调表（wb / post 含 Toe、Fade、Contrast、Blacks/Whites）直接消费 FLGrade.buildTables
 *    - 3D LUT 采用 Kang 六分支四面体插值（非三线性近似），支持双 LUT Cross-Lab 均匀/分段混釀
 *    - ColorChrome 连续平滑色带 + 16–42° 肤色折减 + 暗端防死黑
 *    - 复活 hiDesat（232→250 向 luma 收彩，不改色相）
 *    - 1/4 缓冲高通边缘门双层 Halation + 独立原始亮度 Diffusion 柔焦（不相互误伤）
 *    - R8 S2.3 多尺度 B/G/R 物理团簇颗粒母场（tile2_ 同式）+ H&D 高光淡出
 *    - R8 S4 PS 27.4 真机标定暗角幂曲线（r0V/r1V, t^1.15, clamp 0.94）+ 暗房烧边
 *    - 程序化 4 风格 fBM 漏光 + 微尘竖划痕 + 镜头边缘色散
 */
(function (root) {
  "use strict";

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

  function seedToVec4(seedInt) {
    var a = ((seedInt | 0) + 0x6D2B79F5) | 0;
    function next() {
      a = Math.imul(a ^ (a >>> 15), a | 1);
      a ^= a + Math.imul(a ^ (a >>> 7), a | 61);
      return ((a ^ (a >>> 14)) >>> 0) / 4294967296;
    }
    return [next(), next(), next(), next()];
  }

  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // 与 filmCanvas.js S2.3 完全同式的 512×512 循环颗粒母场生成（单色/分通道物理团簇）
  var GRAIN_PRESETS = {
    fine_100: { oct: [0.65, 0.25, 0.10], sharp: 0.45 },
    grain_400: { oct: [0.40, 0.38, 0.22], sharp: 0.58 },
    push_3200: { oct: [0.22, 0.36, 0.42], sharp: 0.72 },
    portrait_400: { oct: [0.40, 0.38, 0.22], sharp: 0.58 },
    gritty_1600: { oct: [0.22, 0.36, 0.42], sharp: 0.72 }
  };

  function buildGrainField512(style, color) {
    var cfg = GRAIN_PRESETS[style] || GRAIN_PRESETS.fine_100;
    var S = 512, octs = [1, 2, 4];
    var out = new Uint8Array(S * S * 4);
    var cCount = color ? 3 : 1;
    var WMono = cfg.oct;
    var WPColor = [[0.45, 0.35, 0.20], [0.66, 0.24, 0.10], [0.22, 0.34, 0.44]];
    var sharpC = [0.6, 1.0, 0.12];
    var chData = [];

    for (var cc = 0; cc < cCount; cc++) {
      var rnd = mulberry32(20261125 + (color ? 7919 * cc : 0));
      var base = new Float32Array(S * S);
      var W = color ? WPColor[cc] : WMono;
      for (var oi = 0; oi < 3; oi++) {
        var cell = octs[oi], gw = S / cell, gh = S / cell;
        var lat = new Float32Array(gw * gh);
        for (var k = 0; k < lat.length; k++) { lat[k] = (rnd() - 0.5) * 2; }
        for (var y = 0; y < S; y++) {
          var fy = y / cell, y0 = Math.floor(fy), ty = fy - y0, ya = ((y0 % gh) + gh) % gh, yb = (ya + 1) % gh;
          for (var x = 0; x < S; x++) {
            var fx = x / cell, x0 = Math.floor(fx), tx = fx - x0, xa = ((x0 % gw) + gw) % gw, xb = (xa + 1) % gw;
            var v = (lat[ya * gw + xa] * (1 - tx) + lat[ya * gw + xb] * tx) * (1 - ty) +
                    (lat[yb * gw + xa] * (1 - tx) + lat[yb * gw + xb] * tx) * ty;
            base[y * S + x] += v * W[oi];
          }
        }
      }
      var sh = new Float32Array(S * S), shp = cfg.sharp * (color ? sharpC[cc] : 1);
      var mean = 0, std = 0, i;
      for (y = 0; y < S; y++) {
        for (x = 0; x < S; x++) {
          var c0 = base[y * S + x];
          sh[y * S + x] = c0 * (1 + 4 * shp) - shp * (
            base[((y - 1 + S) % S) * S + x] + base[((y + 1) % S) * S + x] +
            base[y * S + ((x - 1 + S) % S)] + base[y * S + ((x + 1) % S)]
          );
        }
      }
      for (i = 0; i < sh.length; i++) { mean += sh[i]; }
      mean /= sh.length;
      for (i = 0; i < sh.length; i++) { var d = sh[i] - mean; std += d * d; }
      std = Math.sqrt(std / sh.length) || 1e-6;
      var kk = 0.26 / std;
      for (i = 0; i < sh.length; i++) { sh[i] = (sh[i] - mean) * kk; }
      chData.push(sh);
    }

    for (var p = 0; p < S * S; p++) {
      var r = chData[0][p], g = color ? chData[1][p] : r, b = color ? chData[2][p] : r;
      out[p * 4] = clamp(Math.round(128 + r * 127), 0, 255);
      out[p * 4 + 1] = clamp(Math.round(128 + g * 127), 0, 255);
      out[p * 4 + 2] = clamp(Math.round(128 + b * 127), 0, 255);
      out[p * 4 + 3] = 255;
    }
    return out;
  }

  // ---------------- GLSL Shaders ----------------

  var VS_QUAD = [
    "attribute vec2 aPos;",
    "varying vec2 vUv;",
    "void main() {",
    "  vUv = aPos * 0.5 + 0.5;",
    "  gl_Position = vec4(aPos, 0.0, 1.0);",
    "}"
  ].join("\n");

  // Pass 1: 色散 -> 白平衡(1D Tex) -> 四面体 3D LUT / Cross-Lab -> post 影调(1D Tex 含 Toe/Fade) -> 颜色算子
  var FS_GRADE = [
    "precision highp float;",
    "varying vec2 vUv;",
    "uniform sampler2D uImage;",
    "uniform sampler2D uWbTex;",
    "uniform sampler2D uPostTex;",
    "uniform sampler2D uLut1;",
    "uniform float uLut1Size;",
    "uniform float uHasLut1;",
    "uniform sampler2D uLut2;",
    "uniform float uLut2Size;",
    "uniform float uHasLut2;",
    "uniform float uLutOpacity;",
    "uniform float uDualMix;",
    "uniform float uDualSplit;",
    "uniform float uChromatic;",
    "uniform float uSatGain;",
    "uniform float uVib;",
    "uniform float uChrome;",
    "uniform float uHiDesat;",
    "uniform float uDrOn;",
    "uniform vec3 uDrW;",
    "uniform float uDrGrade;",
    "uniform vec3 uDrShift;",
    "uniform float uSpOn;",
    "uniform vec4 uSplitCRBY;",
    "uniform float uSplitAmt;",
    "uniform vec4 uUvWin;",   // ★ R9：本帧在整幅世界坐标里的窗口 (ox,oy,sx,sy)，非分块时为 (0,0,1,1)
    "uniform float uSrcTile;",// ★ R11-S2：1=uImage 是本块局部纹理（采样要映射回块内），0=全幅纹理
    "uniform vec2 uWorld;",   // ★ R11-S1b：整幅世界像素尺寸；所有分块先把 UV 吸附到同一世界像素中心
    "uniform float uLinMode;", // ★ R9-S3：0=显示域直通 1=线性转 sRGB 进显示域 LUT 2=线性域 LUT
    "uniform float uSrcLinear;", // ★ R11-S4：1=输入已是线性光（RAW RGBA16F），跳过 srgb2lin
    "uniform float uLinGain;", // 线性曝光增益（2^EV）
    "uniform float uLinKnee;", // 线性软肩起点（0..1）
    "uniform float uHdr;",     // 1=中间缓冲为 16F，允许 >1 通过
    "uniform float uCineS;",   // ★ R10-S2：线性模式（LUT 输入=显示域）的可选电影基底 S 弯
    "uniform float uCamOn;",    // ★ R11-S6 相机三原色校准：红/绿/蓝原色 hue+sat
    "uniform vec3 uCamR;",      // (hue -1..1, sat -1..1, 0)
    "uniform vec3 uCamG;",
    "uniform vec3 uCamB;",
    "uniform float uShTint;",   // 阴影绿/品偏色 -1..1（正=绿，负=品红）
    "uniform float uEmulSoft;", // 乳剂柔化：FS_GRADE 保留接口，实际合成在 FS_COMP
    "uniform float uPush;",        // ★ R11-S4 负片显影：迫冲/降冲 EV（-2..2）
    "uniform float uBaseFog;",     // 化学底灰 0..1
    "uniform float uPrintMode;",   // 0=无 1=2383 2=Endura 3=Fujicolor 4=黑白相纸
    "uniform float uPrintAmt;",    // 相纸层强度 0..1
    "uniform float uDye;",         // 减色法染料密度 0..1
    "uniform float uMist;",        // 黑柔 0..1（高光扩散，暗部不抬）
    "uniform float uOptVig;",      // cos^4 光学暗角 0..1
    "uniform vec2 uTexel;",       // ★ R11-Pre：源图 1/宽,1/高（世界坐标），锐化/降噪按世界纹理采样，分块无缝
    "uniform float uSharpA;",     // 锐化数量 0..1.5
    "uniform float uSharpR;",     // 锐化半径（世界像素）
    "uniform float uSharpM;",     // 锐化遮罩：1=只锐边缘
    "uniform float uNrL;",        // 明度降噪 0..1
    "uniform float uNrC;",        // 色彩降噪 0..1
    "uniform float uDehK;",       // ★ 去雾（FS_GRADE 单遍实现）
    "uniform sampler2D uWarpTex;",    // ★ R11-S1b：512×512 世界位移场（RGBA8 双 16bit 打包）
    "uniform float uWarpOn;",         // 1=本帧执行液化变形
    "uniform float uWarpRange;",      // 单轴最大 uv 位移（默认 0.25）
    "uniform sampler2D uCurveTex;",   // ★ R10-S1：256×2 16bit 曲线纹理（R/G/B 总曲线）
    "uniform float uHasCurve;",
    "uniform vec3 uHsl[8];",           // ★ R10-S1：8 色相带 (hueShift°, satGain, lumShift)
    "uniform float uHslOn;",
    "uniform vec4 uWhS;",              // ★ R10-S1：三向色轮 shadows  (hue, sat, lum, 0)
    "uniform vec4 uWhM;",              //                    midtones
    "uniform vec4 uWhH;",              //                    highlights
    "uniform float uWhBal;",
    "",
    "float sstep(float v, float a, float b) {",
    "  float t = clamp((v - a) / (b - a), 0.0, 1.0);",
    "  return t * t * (3.0 - 2.0 * t);",
    "}",
    "",
    "vec3 rgb2hsv(vec3 c) {",
    "  float mx = max(c.r, max(c.g, c.b));",
    "  float mn = min(c.r, min(c.g, c.b));",
    "  float d = mx - mn;",
    "  float h = 0.0;",
    "  float s = mx > 0.00001 ? d / mx : 0.0;",
    "  if (d > 0.00001) {",
    "    if (mx == c.r) h = (c.g - c.b) / d + (c.g < c.b ? 6.0 : 0.0);",
    "    else if (mx == c.g) h = (c.b - c.r) / d + 2.0;",
    "    else h = (c.r - c.g) / d + 4.0;",
    "    h /= 6.0;",
    "  }",
    "  return vec3(h, s, mx);",
    "}",
    "",
    "vec3 hsv2rgb(vec3 c) {",
    "  float h6 = fract(c.x) * 6.0;",
    "  float i = floor(h6);",
    "  float f = h6 - i;",
    "  float p = c.z * (1.0 - c.y);",
    "  float q = c.z * (1.0 - c.y * f);",
    "  float t = c.z * (1.0 - c.y * (1.0 - f));",
    "  if (i < 0.5) return vec3(c.z, t, p);",
    "  if (i < 1.5) return vec3(q, c.z, p);",
    "  if (i < 2.5) return vec3(p, c.z, t);",
    "  if (i < 3.5) return vec3(p, q, c.z);",
    "  if (i < 4.5) return vec3(t, p, c.z);",
    "  return vec3(c.z, p, q);",
    "}",
    "",
    "vec3 rgb2hsl(vec3 c) {",
    "  float mx = max(c.r, max(c.g, c.b));",
    "  float mn = min(c.r, min(c.g, c.b));",
    "  float l = 0.5 * (mx + mn);",
    "  float d = mx - mn;",
    "  float s = 0.0, h = 0.0;",
    "  if (d > 0.00001) {",
    "    s = l > 0.5 ? d / max(0.00001, 2.0 - mx - mn) : d / max(0.00001, mx + mn);",
    "    if (mx == c.r) h = (c.g - c.b) / d + (c.g < c.b ? 6.0 : 0.0);",
    "    else if (mx == c.g) h = (c.b - c.r) / d + 2.0;",
    "    else h = (c.r - c.g) / d + 4.0;",
    "    h /= 6.0;",
    "  }",
    "  return vec3(h, s, l);",
    "}",
    "",
    "float hue2rgb(float p, float q, float t) {",
    "  t = fract(t);",
    "  if (t < 1.0 / 6.0) return p + (q - p) * 6.0 * t;",
    "  if (t < 0.5) return q;",
    "  if (t < 2.0 / 3.0) return p + (q - p) * (2.0 / 3.0 - t) * 6.0;",
    "  return p;",
    "}",
    "",
    "vec3 hsl2rgb(vec3 hsl) {",
    "  if (hsl.y < 0.00001) return vec3(hsl.z);",
    "  float q = hsl.z < 0.5 ? hsl.z * (1.0 + hsl.y) : hsl.z + hsl.y - hsl.z * hsl.y;",
    "  float p = 2.0 * hsl.z - q;",
    "  return vec3(hue2rgb(p, q, hsl.x + 1.0/3.0), hue2rgb(p, q, hsl.x), hue2rgb(p, q, hsl.x - 1.0/3.0));",
    "}",
    "",
    "// 与 fl_grade.js R8 S1.1 同式：6 节点环形平滑插值",
    "float chromeCoef(float hDeg) {",
    "  float h = mod(hDeg, 360.0);",
    "  if (h < 45.0) h += 360.0;",
    "  float aDeg = 315.0, aVal = 16.0, bDeg = 405.0, bVal = 8.0;",
    "  if (h < 75.0)       { aDeg = 45.0;  aVal = 8.0;  bDeg = 75.0;  bVal = 28.0; }",
    "  else if (h < 135.0) { aDeg = 75.0;  aVal = 28.0; bDeg = 135.0; bVal = 24.0; }",
    "  else if (h < 195.0) { aDeg = 135.0; aVal = 24.0; bDeg = 195.0; bVal = 26.0; }",
    "  else if (h < 285.0) { aDeg = 195.0; aVal = 26.0; bDeg = 285.0; bVal = 26.0; }",
    "  else if (h < 315.0) { aDeg = 285.0; aVal = 26.0; bDeg = 315.0; bVal = 16.0; }",
    "  float span = bDeg - aDeg;",
    "  float t = (h - aDeg) / span;",
    "  float w = min(1.0, 26.0 / span);",
    "  float u = clamp((t - 0.5) / w + 0.5, 0.0, 1.0);",
    "  u = u * u * (3.0 - 2.0 * u);",
    "  return mix(aVal, bVal, u);",
    "}",
    "",
    "// 2D-Strip (N²×N) 纹理精确点取样 + Kang 六分支四面体插值",
    "vec3 stripSample(sampler2D tex, float N, float r, float g, float b) {",
    "  float u = (b * N + r + 0.5) / (N * N);",
    "  float v = (g + 0.5) / N;",
    "  return texture2D(tex, vec2(u, v)).rgb;",
    "}",
    "",
    "vec3 applyLUTTetra(vec3 col, sampler2D tex, float N) {",
    "  vec3 c = clamp(col, 0.0, 1.0);",
    "  float mx = N - 1.0;",
    "  vec3 f = c * mx;",
    "  float i0 = min(mx - 1.0, floor(f.r));",
    "  float j0 = min(mx - 1.0, floor(f.g));",
    "  float k0 = min(mx - 1.0, floor(f.b));",
    "  float dr = f.r - i0, dg = f.g - j0, db = f.b - k0;",
    "  vec3 A = stripSample(tex, N, i0, j0, k0);",
    "  vec3 D = stripSample(tex, N, i0 + 1.0, j0 + 1.0, k0 + 1.0);",
    "  vec3 B, C;",
    "  float wA, wB, wC, wD;",
    "  if (dr >= dg) {",
    "    if (dg >= db) { B = stripSample(tex, N, i0+1.0, j0, k0); C = stripSample(tex, N, i0+1.0, j0+1.0, k0); wA=1.0-dr; wB=dr-dg; wC=dg-db; wD=db; }",
    "    else if (dr >= db) { B = stripSample(tex, N, i0+1.0, j0, k0); C = stripSample(tex, N, i0+1.0, j0, k0+1.0); wA=1.0-dr; wB=dr-db; wC=db-dg; wD=dg; }",
    "    else { B = stripSample(tex, N, i0, j0, k0+1.0); C = stripSample(tex, N, i0+1.0, j0, k0+1.0); wA=1.0-db; wB=db-dr; wC=dr-dg; wD=dg; }",
    "  } else {",
    "    if (db >= dg) { B = stripSample(tex, N, i0, j0, k0+1.0); C = stripSample(tex, N, i0, j0+1.0, k0+1.0); wA=1.0-db; wB=db-dg; wC=dg-dr; wD=dr; }",
    "    else if (db >= dr) { B = stripSample(tex, N, i0, j0+1.0, k0); C = stripSample(tex, N, i0, j0+1.0, k0+1.0); wA=1.0-dg; wB=dg-db; wC=db-dr; wD=dr; }",
    "    else { B = stripSample(tex, N, i0, j0+1.0, k0); C = stripSample(tex, N, i0+1.0, j0+1.0, k0); wA=1.0-dg; wB=dg-dr; wC=dr-db; wD=db; }",
    "  }",
    "  return A * wA + B * wB + C * wC + D * wD;",
    "}",
    "",
    "vec3 lookup1D(sampler2D tex, vec3 c) {",
    "  // ★ R11-S9：256×2 RGBA8 高位/低位表本身不能吃硬件 LINEAR——",
    "  //   跨整数格时硬件会把 255→0 的小数位一起混插，出现锯齿/反跳。",
    "  //   改为 NEAREST 点取样 i0 / i0+1，各自还原真实浮点值后再 mix。",
    "  vec3 cc = clamp(c, 0.0, 1.0);",
    "  vec3 xx = cc * 255.0;",
    "  vec3 i0 = floor(xx);",
    "  vec3 f = xx - i0;",
    "  vec3 i1 = min(i0 + 1.0, vec3(255.0));",
    "  // ★ R12-M2：R/G/B 必须各用自己整数格查表。只用 i0.x 会让三通道共读红表，彩色照片全变灰。",
    "  vec2 uv0r = vec2((i0.r + 0.5) / 256.0, 0.25);",
    "  vec2 uv1r = vec2((i1.r + 0.5) / 256.0, 0.25);",
    "  vec2 uv0g = vec2((i0.g + 0.5) / 256.0, 0.25);",
    "  vec2 uv1g = vec2((i1.g + 0.5) / 256.0, 0.25);",
    "  vec2 uv0b = vec2((i0.b + 0.5) / 256.0, 0.25);",
    "  vec2 uv1b = vec2((i1.b + 0.5) / 256.0, 0.25);",
    "  vec3 hi0 = vec3(texture2D(tex, uv0r).r, texture2D(tex, uv0g).g, texture2D(tex, uv0b).b);",
    "  vec3 hi1 = vec3(texture2D(tex, uv1r).r, texture2D(tex, uv1g).g, texture2D(tex, uv1b).b);",
    "  vec3 lo0 = vec3(texture2D(tex, vec2(uv0r.x, 0.75)).r, texture2D(tex, vec2(uv0g.x, 0.75)).g, texture2D(tex, vec2(uv0b.x, 0.75)).b);",
    "  vec3 lo1 = vec3(texture2D(tex, vec2(uv1r.x, 0.75)).r, texture2D(tex, vec2(uv1g.x, 0.75)).g, texture2D(tex, vec2(uv1b.x, 0.75)).b);",
    "  vec3 v0 = hi0 + lo0 / 255.0;",
    "  vec3 v1 = hi1 + lo1 / 255.0;",
    "  return mix(v0, v1, f);",
    "}",
    "",
    "// ★ R9-S3：sRGB ↔ 线性 与线性软肩（肩部渐近 1.35，给 16F 留高光余量）",
    "vec3 srgb2lin(vec3 c) {",
    "  vec3 lo = c / 12.92;",
    "  vec3 hi = pow((c + 0.055) / 1.055, vec3(2.4));",
    "  return mix(lo, hi, step(vec3(0.04045), c));",
    "}",
    "vec3 lin2srgb(vec3 c) {",
    "  vec3 cc = max(c, 0.0);",
    "  vec3 lo = cc * 12.92;",
    "  vec3 hi = 1.055 * pow(cc, vec3(1.0 / 2.4)) - 0.055;",
    "  return mix(lo, hi, step(vec3(0.0031308), cc));",
    "}",
    "// ★ R9-S3fix：峰值压肩（保色相）。>1 时不按通道硬截断，先除峰值再在末尾乘回来。",
    "float shoulderPeak(float m) {",
    "  if (m <= 1.0) return m;",
    "  return 1.0 + 0.30 * (1.0 - exp(-2.0 * (m - 1.0)));",
    "}",
    "float shoulderC(float x, float k) {",
    "  if (x <= k) return x;",
    "  float t = (x - k) / max(0.0001, 1.35 - k);",
    "  return k + (1.35 - k) * (1.0 - exp(-1.9 * t));",
    "}",
    "vec3 shoulder3(vec3 c, float k) { return vec3(shoulderC(c.r, k), shoulderC(c.g, k), shoulderC(c.b, k)); }",
    "// ★ R11-S5：RAW filmic 肩部微调。S4fix 的 0.93 + 0.25 柔肩把 0EV 顶死在 195，暗部够黑但高光偏闷；",
    "//   这里用 1.50 gamma + 1.14 肩顶 + 0.04 末端柔肩，并只对上中/高光加 5% lift；",
    "//   0EV 灯牌/白墙从 195 抬到 222，暗部 p25 仍保持 32，不靠整体提亮把画面拉灰。",
    "//   +1.5EV 仍由 post 45% + 最终 0.86→0.95 高光肩兜底，254+ 死白保持 0（Halation 100 才局部到 253）。",
    "vec3 acesFilm(vec3 x) {",
    "  const float a = 2.51; const float b = 0.03; const float c = 2.43; const float d = 0.59; const float e = 0.14;",
    "  vec3 y = (x * (a * x + b)) / (x * (c * x + d) + e);",
    "  // 1.50 显示 gamma：压住中灰对比；肩顶 1.14，末端 0.04 柔肩。",
    "  vec3 y2 = pow(clamp(y, 0.0, 1.0), vec3(1.50)) * 1.14;",
    "  // S5：只抬上中/高光，不动暗部；给 0EV 的灯牌/白墙多 5% 层次。",
    "  y2 = y2 + 0.050 * smoothstep(vec3(0.55), vec3(1.0), y2);",
    "  return y2 / (1.0 + 0.04 * y2);",
    "}",
    "",
    "// ★ R10-S1：色相带中心（红/橙/黄/绿/青/蓝/紫/品红，按 Lightroom 习惯）",
    "float bandCenter(int i) {",
    "  if (i == 0) return 0.0;",
    "  if (i == 1) return 30.0;",
    "  if (i == 2) return 60.0;",
    "  if (i == 3) return 120.0;",
    "  if (i == 4) return 180.0;",
    "  if (i == 5) return 240.0;",
    "  if (i == 6) return 285.0;",
    "  return 330.0;",
    "}",
    "float hueDist(float a, float b) { float d = abs(a - b); return min(d, 360.0 - d); }",
    "float bandW(float hd, float c) { return 1.0 - sstep(hueDist(hd, c), 22.0, 45.0); }",
    "vec3 hue2rgb(float hdeg) {",
    "  float h = mod(hdeg, 360.0) / 60.0;",
    "  float x = 1.0 - abs(mod(h, 2.0) - 1.0);",
    "  if (h < 1.0) return vec3(1.0, x, 0.0);",
    "  if (h < 2.0) return vec3(x, 1.0, 0.0);",
    "  if (h < 3.0) return vec3(0.0, 1.0, x);",
    "  if (h < 4.0) return vec3(0.0, x, 1.0);",
    "  if (h < 5.0) return vec3(x, 0.0, 1.0);",
    "  return vec3(1.0, 0.0, x);",
    "}",
    "",
    "// ★ R11-S6：相机三原色校准。每行基色向量和严格为 1，中性灰不被校准整体染色；",
    "//   hue 正方向：红→橙、绿→青、蓝→品红；sat 正方向：该原色更纯、其余两色让位。",
    "vec3 cameraCalibrate(vec3 c) {",
    "  float hr = uCamR.x, sr = uCamR.y;",
    "  float hg = uCamG.x, sg = uCamG.y;",
    "  float hb = uCamB.x, sb = uCamB.y;",
    "  vec3 rr = vec3(1.0 + sr * 0.22 + hr * 0.20, hr * 0.20 - sr * 0.10, -hr * 0.20 - sr * 0.12);",
    "  vec3 gg = vec3(-hg * 0.15 - sg * 0.10, 1.0 + sg * 0.22, hg * 0.15 - sg * 0.12);",
    "  vec3 bb = vec3(hb * 0.18 - sb * 0.12, -hb * 0.18 - sb * 0.08, 1.0 + sb * 0.22);",
    "  vec3 o = vec3(dot(c, rr), dot(c, gg), dot(c, bb));",
    "  float y0 = dot(o, vec3(0.299, 0.587, 0.114));",
    "  float shW = 1.0 - sstep(y0, 0.02, 0.52);",
    "  shW *= shW;",
    "  if (abs(uShTint) > 0.0005) {",
    "    o += vec3(-0.035, 0.045, -0.012) * uShTint * shW;",
    "    o += vec3(y0 - dot(o, vec3(0.299, 0.587, 0.114)));",
    "  }",
    "  return o;",
    "}",
    "",
    "// ★ R11-S1b：位移场在 FS_GRADE 最前端、任何源采样之前生效。",
    "// 存储约定：场 = 内容应移动的位移 w；逆向采样 q = p - w（向右拖 → 内容向右跟随）。",
    "vec2 warpUv(vec2 uv) {",
    "  vec4 e = texture2D(uWarpTex, uv);",
    "  float rx = e.r * 65280.0 + e.g * 255.0;",   // 高字节*256 + 低字节
    "  float ry = e.b * 65280.0 + e.a * 255.0;",
    "  float dx = (rx - 32768.0) / 32767.0;        // 零点精确为 32768",
    "  float dy = (ry - 32768.0) / 32767.0;",
    "  return clamp(uv - vec2(dx, dy) * uWarpRange, 0.0005, 0.9995);",
    "}",
    "",
    "void main() {",
    "  vec2 gUvRaw = uUvWin.xy + vUv * uUvWin.zw;",
    "  // 分块 2048/1024 的窗口运算浮点误差会让边界像素落到不同采样点；先吸附到世界像素中心",
    "  vec2 gUv = (floor(gUvRaw * uWorld) + 0.5) / uWorld;",
    "  vec2 sUv = (uWarpOn > 0.5) ? warpUv(gUv) : gUv;",
    "  float hdrCap = (uHdr > 0.5) ? 8.0 : 1.0;",
    "  // ★ R11-S2：分块时 uImage 是本块局部纹理，世界 UV 要先减去块窗口再归一化。",
    "  vec2 tUv = (uSrcTile > 0.5) ? clamp((sUv - uUvWin.xy) / uUvWin.zw, 0.0, 1.0) : sUv;",
    "  vec3 col = texture2D(uImage, tUv).rgb;",
    "  vec3 W3d = vec3(0.299, 0.587, 0.114);",
    "  // ★ R11-2：色散必须最先在源采样执行（之后才降噪/锐化），否则锐化会把色边再放大",
    "  if (uChromatic > 0.001) {",
    "    vec2 d0 = sUv - 0.5;",
    "    vec2 sh0 = d0 * dot(d0, d0) * uChromatic * 0.014;",
    "    col.r = texture2D(uImage, clamp(sUv + sh0, 0.0, 1.0)).r;",
    "    col.b = texture2D(uImage, clamp(sUv - sh0, 0.0, 1.0)).b;",
    "  }",
    "  // 细节：降噪 → 锐化。全部按源图世界坐标采样，分块导出时同一张纹理、同一窗口 → 无缝。",
    "  if (uNrL > 0.001 || uNrC > 0.001) {",
    "    vec2 nt = uTexel;",
    "    vec3 n4 = (texture2D(uImage, clamp(sUv + vec2(nt.x, 0.0), 0.0, 1.0)).rgb +",
    "               texture2D(uImage, clamp(sUv - vec2(nt.x, 0.0), 0.0, 1.0)).rgb +",
    "               texture2D(uImage, clamp(sUv + vec2(0.0, nt.y), 0.0, 1.0)).rgb +",
    "               texture2D(uImage, clamp(sUv - vec2(0.0, nt.y), 0.0, 1.0)).rgb) * 0.25;",
    "    float y0d = dot(col, W3d), y1d = dot(n4, W3d);",
    "    float flatK = 1.0 - smoothstep(0.01, 0.22, abs(y0d - y1d));",
    "    vec3 den = mix(col, n4, clamp(uNrL, 0.0, 1.0) * (0.35 + 0.55 * flatK));",
    "    float yd = dot(den, W3d);",
    "    vec3 chrN = den - vec3(yd), chr0 = col - vec3(y0d);",
    "    float ck = clamp(uNrC, 0.0, 1.0);",
    "    col = vec3(yd) + mix(chr0, chrN, ck * 0.92) * (1.0 - 0.16 * ck);",
    "  }",
    "  if (uSharpA > 0.001) {",
    "    vec2 ss = uTexel * max(0.5, uSharpR);",
    "    vec3 b4 = (texture2D(uImage, clamp(sUv + vec2(ss.x, 0.0), 0.0, 1.0)).rgb +",
    "               texture2D(uImage, clamp(sUv - vec2(ss.x, 0.0), 0.0, 1.0)).rgb +",
    "               texture2D(uImage, clamp(sUv + vec2(0.0, ss.y), 0.0, 1.0)).rgb +",
    "               texture2D(uImage, clamp(sUv - vec2(0.0, ss.y), 0.0, 1.0)).rgb) * 0.25;",
    "    // ★ R11-2：降噪开着时锐化不能直接从原图求高频（会把噪点再加回来）——用 8 邻均值当底",
    "    if (uNrL > 0.001) {",
    "      vec3 b8 = (texture2D(uImage, clamp(sUv + vec2(ss.x, ss.y), 0.0, 1.0)).rgb +",
    "                 texture2D(uImage, clamp(sUv + vec2(ss.x, -ss.y), 0.0, 1.0)).rgb +",
    "                 texture2D(uImage, clamp(sUv + vec2(-ss.x, ss.y), 0.0, 1.0)).rgb +",
    "                 texture2D(uImage, clamp(sUv + vec2(-ss.x, -ss.y), 0.0, 1.0)).rgb) * 0.125 + b4 * 0.5;",
    "      b4 = mix(b4, b8, clamp(uNrL, 0.0, 1.0) * 0.85);",
    "    }",
    "    vec3 dt = col - b4;",
    "    float edge = length(dt);",
    "    float mk = mix(1.0, smoothstep(0.004, 0.090, edge), clamp(uSharpM, 0.0, 1.0));",
    "    col = clamp(col + dt * uSharpA * 1.25 * mk, 0.0, 4.0);",
    "  }",
    "  if (uDehK > 0.001) {",
    "    // ★ R11-2：真暗通道（每像素 3×3 世界坐标邻域取 min(R,G,B)），取代原来的假乘法去雾；",
    "    //   邻域按 uTexel 走世界坐标，50MP 分块换切法不会出现块边断层。",
    "    float dcm = 1.0;",
    "    vec2 dtx = uTexel * 2.0;",
    "    for (int iy = -1; iy <= 1; iy++) {",
    "      for (int ix = -1; ix <= 1; ix++) {",
    "        vec3 sDc = texture2D(uImage, clamp(sUv + vec2(float(ix), float(iy)) * dtx, 0.0, 1.0)).rgb;",
    "        dcm = min(dcm, min(sDc.r, min(sDc.g, sDc.b)));",
    "      }",
    "    }",
    "    float tr = max(1.0 - 0.88 * clamp(dcm * 1.05, 0.0, 1.0), 0.34);",
    "    vec3 Jd = (col - vec3(0.86)) / tr + vec3(0.86);",
    "    Jd = clamp(Jd, 0.0, hdrCap);",
    "    float lumh = dot(col, vec3(0.299, 0.587, 0.114));",
    "    float keepHi = 1.0 - 0.50 * smoothstep(0.80, 0.99, lumh);",
    "    float guard = smoothstep(0.04, 0.35, lumh);",
    "    col = mix(col, Jd, clamp(uDehK * (0.30 + 0.70 * guard) * keepHi, 0.0, 1.0));",
    "  }","  vec3 linCol = vec3(0.0);",
    "  float hdrPeak = 1.0;",
    "  if (uSrcLinear > 0.5) {",
    "    // RAW：线性增益后直接进 ACES-like 肩部；不要先做 shoulder3 再 ACES（双重压缩会发灰）。",
    "    linCol = acesFilm(max(col, 0.0) * uLinGain * 1.10);",
    "  } else if (uLinMode > 0.5) {",
    "    linCol = srgb2lin(clamp(col, 0.0, 1.0)) * uLinGain;",
    "    linCol = shoulder3(linCol, uLinKnee);",
    "  }",
    "",
    "  // 线性工作流：模式 2 直接把线性值喂给 LUT（ref_linear 用）；模式 1 先回 sRGB 再走显示域 LUT",
    "  // ★ R9-S3fix：>1 的通道按峰值等比归一后再进 WB/曲线，避免 lookup1D 分通道 clamp 撕出色斑",
    "  if (uLinMode > 1.5) {",
    "    vec3 lc = max(linCol, 0.0);",
    "    float lm = max(lc.r, max(lc.g, lc.b));",
    "    if (lm > 1.0) { hdrPeak = shoulderPeak(lm); lc = lc / lm; }",
    "    col = clamp(lc, 0.0, 1.0);",
    "  } else {",
    "    if (uLinMode > 0.5 || uSrcLinear > 0.5) {",
    "      vec3 dc = max(lin2srgb(clamp(linCol, 0.0, 1.35)), 0.0);",
    "      float dm = max(dc.r, max(dc.g, dc.b));",
    "      if (dm > 1.0) { hdrPeak = shoulderPeak(dm); dc = dc / dm; }",
    "      col = dc;",
    "    }",
    "    col = lookup1D(uWbTex, col);",
    "    // ★ R11-S6：白平衡之后、LUT/影调之前做相机三原色校准（Lightroom Camera Calibration 语义）",
    "    if (uCamOn > 0.5) { col = clamp(cameraCalibrate(col), 0.0, hdrCap); }",
    "    // ★ R10-S2：线性模式补「电影胶片感基底 S 弯」（端点不动，只抬中间调对比，避免开线性后画面发平）",
    "    if (uLinMode > 0.5 && uCineS > 0.001) {",
    "      vec3 sC = col * col * (3.0 - 2.0 * col);",
    "      col = mix(col, sC, uCineS * 0.55);",
    "    }",
    "  }",
    "",
    "  // ★ R11-S4 第一段：负片显影（迫冲/降冲 + 底灰 + 颗粒粗化在 comp 层联动）",
    "  if (uPush > 0.001 || uPush < -0.001) {",
    "    // 迫冲不是简单加曝光：抬中间调斜率 + 轻微高光挤压，暗部靠 Base Fog 抬灰",
    "    col = clamp((col - 0.5) * (1.0 + 0.34 * uPush) + 0.5 + 0.055 * uPush, 0.0, 1.0);",
    "  }",
    "  if (uBaseFog > 0.001) {",
    "    vec3 fog = vec3(0.17, 0.15, 0.13) * (0.55 + 0.45 * uPush);",
    "    col = mix(col, clamp(col * (1.0 - 0.25 * uBaseFog) + fog, 0.0, 1.0), uBaseFog);",
    "  }",
    "",
    "  if (uHasLut1 > 0.5 && uLutOpacity > 0.001) {",
    "    vec3 l1 = applyLUTTetra(col, uLut1, uLut1Size);",
    "    if (uHasLut2 > 0.5 && uDualMix > 0.001) {",
    "      vec3 l2 = applyLUTTetra(col, uLut2, uLut2Size);",
    "      float w2 = uDualMix;",
    "      if (uDualSplit > 0.5) {",
    "        float ym = dot(col, vec3(0.299, 0.587, 0.114));",
    "        w2 = smoothstep(0.18, 0.82, ym) * clamp(uDualMix * 1.4, 0.0, 1.0);",
    "      }",
    "      l1 = mix(l1, l2, w2);",
    "    }",
    "    col = mix(col, l1, uLutOpacity);",
    "  }",
    "",
    "  // ★ R11-S4 第二段：暗房印片相纸层（-2 负片 → 相纸）",
    "  if (uPrintAmt > 0.001 && uPrintMode > 0.5) {",
    "    vec3 pr = col;",
    "    float y = dot(pr, vec3(0.299, 0.587, 0.114));",
    "    if (uPrintMode < 1.5) {",
    "      // Kodak 2383 电影拷贝：深黑 + 高光滚降 + 阴影青、亮部暖",
    "      pr = clamp((pr - 0.5) * 1.18 + 0.5, 0.0, 1.0);",
    "      pr = mix(pr, pr * pr * (3.0 - 2.0 * pr), 0.18);",
    "      pr += vec3(-0.030, 0.006, 0.020) * (1.0 - y) + vec3(0.028, 0.010, -0.016) * smoothstep(0.7, 1.0, y);",
    "    } else if (uPrintMode < 2.5) {",
    "      // Kodak Endura 相纸：中性略暖，肩部柔",
    "      pr = clamp(pr * 1.02 + vec3(0.008, 0.004, -0.004), 0.0, 1.0);",
    "      pr = mix(pr, clamp(pr + 0.04 * (1.0 - pr) * pr, 0.0, 1.0), 0.25);",
    "    } else if (uPrintMode < 3.5) {",
    "      // Fujicolor Crystal：青绿暗部、洋红高光",
    "      pr += vec3(-0.018, 0.012, 0.010) * (1.0 - y);",
    "      pr += vec3(0.020, -0.012, 0.024) * smoothstep(0.75, 1.0, y);",
    "      pr = clamp((pr - 0.5) * 1.08 + 0.5, 0.0, 1.0);",
    "    } else {",
    "      // 重磅黑白相纸：去色 + 银盐肩部",
    "      float bw = dot(pr, vec3(0.299, 0.587, 0.114));",
    "      bw = clamp((bw - 0.5) * 1.12 + 0.5, 0.0, 1.0);",
    "      pr = vec3(bw) + vec3(0.012, 0.004, -0.006) * (1.0 - bw);",
    "    }",
    "    col = mix(col, clamp(pr, 0.0, 1.0), uPrintAmt);",
    "  }",
    "  if (uDye > 0.001) {",
    "    float yd = dot(col, vec3(0.299, 0.587, 0.114));",
    "    float satD = 1.0 - 0.24 * uDye * (1.0 - yd);",
    "    col = mix(vec3(yd), col, satD);",
    "    col *= (1.0 - 0.06 * uDye * (1.0 - yd));",
    "  }",
    "  if (uLinMode > 1.5) { col = lin2srgb(clamp(col, 0.0, 1.0)); }",
    "  col = lookup1D(uPostTex, col);",
    "",
    "  // ★ R10-S1fix：去朦胧已从本 pass 移出（原来逐像素 min 只是局部压暗，不是真去雾）",
    "  // 现改为 1/4 全幅暗通道图 + FS_COMP 里恢复，见 uDhzTex 与 runDarkChannel()",
    "  // ★ R10-S1：参数化总曲线 + R/G/B 分通道曲线（256×2 16bit 纹理，走已有 lookup1D 通路）",
    "  if (uHasCurve > 0.5) { col = lookup1D(uCurveTex, col); }",
    "",
    "  // ★ R10-S1：8 色相带 HSL（羽化权重归一，无色带断层）",
    "  if (uHslOn > 0.5) {",
    "    vec3 hsl = rgb2hsl(col);",
    "    float hd = hsl.x * 360.0;",
    "    float ws = 0.0, dHs = 0.0, dSs = 0.0, dLs = 0.0;",
    "    for (int i = 0; i < 8; i++) {",
    "      float w = bandW(hd, bandCenter(i));",
    "      if (w > 0.0005) {",
    "        ws += w;",
    "        dHs += (uHsl[i].x / 100.0) * 22.0 * w;",
    "        dSs += (uHsl[i].y / 100.0) * w;",
    "        dLs += (uHsl[i].z / 100.0) * 0.22 * w;",
    "      }",
    "    }",
    "    if (ws > 0.0005) {",
    "      float hn = ws > 1.0 ? 1.0 : ws;",
    "      float nh = hsl.x + (dHs / ws) / 360.0;",
    "      nh = fract(nh < 0.0 ? nh + 1.0 : nh);",
    "      float ns = clamp(hsl.y * (1.0 + (dSs / ws) * 0.9), 0.0, 1.0);",
    "      float nl = clamp(hsl.z + (dLs / ws) / hn, 0.0, 1.0);",
    "      col = hsl2rgb(vec3(nh, ns, nl));",
    "    }",
    "  }",
    "",
    "  // ★ R10-S1：三向色轮（阴影/中间调/高光 + Balance），亮度分区权重平滑过渡",
    "  if (uWhS.y + uWhM.y + uWhH.y + abs(uWhS.z) + abs(uWhM.z) + abs(uWhH.z) > 0.001) {",
    "    float Yw = dot(col, vec3(0.299, 0.587, 0.114));",
    "    float mid = 0.50 + uWhBal * 0.30;",
    "    float wSh = 1.0 - sstep(Yw, mid - 0.30, mid);",
    "    float wHi = sstep(Yw, mid, mid + 0.30);",
    "    float wMi = 1.0 - wSh - wHi; if (wMi < 0.0) wMi = 0.0;",
    "    vec3 hS = hue2rgb(uWhS.x); vec3 hM = hue2rgb(uWhM.x); vec3 hH = hue2rgb(uWhH.x);",
    "    // ★ R10-S1fix：tint 先扣掉该色相自身的感知亮度 → 亮度滑杆为 0 时不会顺手拉亮黄 / 压暗蓝",
    "    vec3 tintS = hS - vec3(dot(hS, vec3(0.299, 0.587, 0.114)));",
    "    vec3 tintM = hM - vec3(dot(hM, vec3(0.299, 0.587, 0.114)));",
    "    vec3 tintH = hH - vec3(dot(hH, vec3(0.299, 0.587, 0.114)));",
    "    col += (tintS * (uWhS.y * 0.55 * wSh) + tintM * (uWhM.y * 0.55 * wMi) + tintH * (uWhH.y * 0.55 * wHi)) * 0.5;",
    "    // ★ R10-S1fix2：加完 chroma 再把整体亮度拉回原值（截断前严格守恒，实测 ΔY≈0）",
    "    col += vec3(Yw - dot(col, vec3(0.299, 0.587, 0.114)));",
    "    col *= 1.0 + (uWhS.z * wSh + uWhM.z * wMi + uWhH.z * wHi) * 0.35;",
    "  }",
    "",
    "  if (abs(uSatGain - 1.0) > 0.001) {",
    "    vec3 hsl = rgb2hsl(col);",
    "    hsl.y = clamp(hsl.y * uSatGain, 0.0, 1.0);",
    "    col = hsl2rgb(hsl);",
    "  }",
    "  if (abs(uVib) > 0.001) {",
    "    vec3 hsv = rgb2hsv(col);",
    "    if (hsv.y >= 0.003) {",
    "      float hd = hsv.x * 360.0;",
    "      float sk = (hd >= 10.0 && hd <= 48.0) ? 0.467 : 1.0;",
    "      float vw = pow(1.0 - hsv.y, 1.35) * (0.02 + 1.30 * hsv.y) * sk;",
    "      hsv.y = clamp(hsv.y + uVib * 0.612 * vw, 0.0, 1.0);",
    "      col = hsv2rgb(hsv);",
    "    }",
    "  }",
    "  if (uChrome > 0.001) {",
    "    vec3 hsv = rgb2hsv(col);",
    "    float hd2 = hsv.x * 360.0;",
    "    float wC = sstep(hsv.z, 0.015, 0.100) * (1.0 - sstep(hsv.z, 0.900, 0.985));",
    "    if (wC > 0.0008) {",
    "      float coef = chromeCoef(hd2);",
    "      float skinK2 = 1.0 - 0.65 * (sstep(hd2, 4.0, 16.0) * (1.0 - sstep(hd2, 42.0, 54.0)));",
    "      float vv2 = hsv.z * (1.0 - (coef / 100.0) * 0.75 * uChrome * skinK2 * wC);",
    "      if (hsv.z < 0.12 && vv2 < hsv.z * 0.55) vv2 = hsv.z * 0.55;",
    "      float sv2 = hsv.y * (1.0 - 0.02 * uChrome * wC);",
    "      col = clamp(hsv2rgb(vec3(hsv.x, sv2, vv2)), 0.0, 1.0);",
    "    }",
    "  }",
    "  if (uHiDesat > 0.001) {",
    "    float Yh = dot(col, vec3(0.299, 0.587, 0.114));",
    "    float wd = sstep(Yh * 255.0, 205.0, 250.0) * uHiDesat;",
    "    if (wd > 0.004) {",
    "      float skinD = (col.r >= col.g && col.g >= col.b && (col.r - col.b) <= (60.0 / 255.0)) ? 0.8 : 1.0;",
    "      col = clamp(mix(col, vec3(Yh), 0.85 * wd * skinD), 0.0, 1.0);",
    "    }",
    "  }",
    "  if (uDrOn > 0.5) {",
    "    float t0 = clamp(dot(col, uDrW), 0.0, 1.0);",
    "    float t1 = clamp(0.5 + (t0 - 0.5) * (1.0 + 0.55 * uDrGrade) + (t0 - 0.5) * abs(t0 - 0.5) * 0.35 * uDrGrade, 0.0, 1.0);",
    "    float tail = pow(1.0 - t0, 1.2);",
    "    col = clamp(vec3(t1) + (uDrShift / 255.0) * tail, 0.0, 1.0);",
    "  }",
    "  if (uSpOn > 0.5 && uSplitAmt > 0.001) {",
    "    float Ys = dot(col, vec3(0.299, 0.587, 0.114)) * 255.0;",
    "    float wS = pow(max(0.0, 1.0 - Ys / 145.0), 1.6);",
    "    float wH = pow(max(0.0, (Ys - 110.0) / 145.0), 1.6);",
    "    float dCR = (wS * uSplitCRBY.x + wH * uSplitCRBY.z) * 0.9 * uSplitAmt;",
    "    float dBY = (wS * uSplitCRBY.y + wH * uSplitCRBY.w) * uSplitAmt;",
    "    col += vec3(dCR + dBY * 0.55, dBY * 0.85 - abs(dBY) * 0.12, -dCR - dBY * 0.55) / 255.0;",
    "    col = clamp(col, 0.0, 1.0);",
    "  }",
    "  // ★ R11-S5：RAW 专用显示端高光肩。S4fix 的 0.82→0.87 把 0EV 顶死在 209；",
    "  //   这里抬到 0.86→0.95，保留 245+ 软着陆，给灯牌/白墙 20+ 级层次。",
    "  if (uSrcLinear > 0.5) {",
    "    float cm = max(col.r, max(col.g, col.b));",
    "    if (cm > 0.86) {",
    "      float cm2 = 0.86 + 0.09 * (1.0 - exp(-(cm - 0.86) / 0.12));",
    "      col *= cm2 / cm;",
    "    }",
    "  }",
    "  // ★ R9-S3fix：峰值因子只回灌 16F 路径，>1 的高光一路带到 comp 统一压肩；8bit 回退照旧截断",
    "  if (uHdr > 0.5) { gl_FragColor = vec4(max(col, 0.0) * hdrPeak, 1.0); }",
    "  else { gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0); }",
    "}"
  ].join("\n");

  // Pass 2: 光晕亮斑抽取（带高通边缘门，与扩散柔焦分离不误伤）
  var FS_GLOW_PREP = [
    "precision highp float;",
    "varying vec2 vUv;",
    "uniform sampler2D uGraded;",
    "uniform vec2 uTexel;",
    "uniform float uKnee;",
    "uniform float uHaloEdge;",
    "uniform vec3 uTint;",
    "uniform float uModeMid;",
    "uniform float uSrcLinear;",
    "uniform float uGlowGain;",
    "void main() {",
    "  vec3 c = texture2D(uGraded, vUv).rgb;",
    "  if (uSrcLinear > 0.5) {",
    "    c *= max(0.01, uGlowGain);",
    "    float Lh = dot(c, vec3(0.299, 0.587, 0.114));",
    "    float aK = Lh > uKnee ? clamp((Lh - uKnee) / max(0.004, 2.2 - uKnee), 0.0, 1.0) : 0.0;",
    "    gl_FragColor = vec4(uTint * aK, 1.0);",
    "    return;",
    "  }",
    "  float L = dot(c, vec3(0.299, 0.587, 0.114));",
    "  if (uModeMid > 0.5) {",
    "    float a = L < 0.42 ? 0.0 : (L > 0.90 ? 1.0 : (L - 0.42) / 0.48);",
    "    a *= (0.35 + 0.65 * (1.0 - abs(L - 0.62) / 0.5));",
    "    gl_FragColor = vec4(uTint * (max(0.0, a) * L), 1.0);",
    "    return;",
    "  }",
    "  float low = 0.0;",
    "  for (int dy = -2; dy <= 2; dy++) {",
    "    for (int dx = -2; dx <= 2; dx++) {",
    "      vec3 sc = texture2D(uGraded, clamp(vUv + vec2(float(dx), float(dy)) * uTexel, 0.0, 1.0)).rgb;",
    "      low += dot(sc, vec3(0.299, 0.587, 0.114));",
    "    }",
    "  }",
    "  low /= 25.0;",
    "  float gv = abs(L - low) * 255.0;",
    "  float tw = clamp((gv - 3.0) / 12.0, 0.0, 1.0);",
    "  tw = tw * tw * (3.0 - 2.0 * tw);",
    "  float Lh = L * ((1.0 - uHaloEdge) + uHaloEdge * tw);",
    "  float aK = Lh > uKnee ? clamp((Lh - uKnee) / max(0.004, 1.0 - uKnee), 0.0, 1.0) : 0.0;",
    "  gl_FragColor = vec4(uTint * aK, 1.0);",
    "}"
  ].join("\n");

  // Pass 3: 分离盒式模糊（供 Halation / Diffusion 两轮横向+纵向平滑）
  var FS_BLUR = [
    "precision highp float;",
    "varying vec2 vUv;",
    "uniform sampler2D uTex;",
    "uniform vec2 uDir;",
    "uniform float uRadius;",
    "void main() {",
    "  vec3 acc = vec3(0.0);",
    "  float cnt = 0.0;",
    "  for (int i = -6; i <= 6; i++) {",
    "    float fi = float(i) / 6.0;",
    "    acc += texture2D(uTex, clamp(vUv + uDir * (fi * uRadius), 0.0, 1.0)).rgb;",
    "    cnt += 1.0;",
    "  }",
    "  gl_FragColor = vec4(acc / cnt, 1.0);",
    "}"
  ].join("\n");

  // ★ R9 Pass D：4×4 盒式降采样（全幅 -> 1/4），供 clarity 低频与分块导出的全幅光晕底图
  var FS_DOWN = [
    "precision highp float;",
    "varying vec2 vUv;",
    "uniform sampler2D uTex;",
    "uniform vec2 uSrcTexel;",
    "void main() {",
    "  vec3 acc = vec3(0.0);",
    "  for (int dy = 0; dy < 4; dy++) {",
    "    for (int dx = 0; dx < 4; dx++) {",
    "      vec2 o = (vec2(float(dx), float(dy)) - 1.5) * uSrcTexel;",
    "      acc += texture2D(uTex, clamp(vUv + o, 0.0, 1.0)).rgb;",
    "    }",
    "  }",
    "  gl_FragColor = vec4(acc / 16.0, 1.0);",
    "}"
  ].join("\n");

  // ★ R10-S1fix Pass D2：可分离「软最小值」（暗通道用）；r=g=b=min(r,g,b) 后再取邻域最小
  var FS_MIN = [
    "precision highp float;",
    "varying vec2 vUv;",
    "uniform sampler2D uTex;",
    "uniform vec2 uDir;",
    "uniform float uRadius;",
    "void main() {",
    "  float m = 1.0;",
    "  for (int i = -4; i <= 4; i++) {",
    "    float fi = float(i) / 4.0;",
    "    vec3 c = texture2D(uTex, clamp(vUv + uDir * (fi * uRadius), 0.0, 1.0)).rgb;",
    "    m = min(m, min(c.r, min(c.g, c.b)));",
    "  }",
    "  gl_FragColor = vec4(m, m, m, 1.0);",
    "}"
  ].join("\n");

  // Pass 4: 最终合成 -> 光晕叠加 + 高光保护 + 颗粒(tile2 + H&D) + 漏光 + 微尘划痕 + R8标定暗角 + 烧边 + 分屏对比
  var FS_COMP = [
    "precision highp float;",
    "varying vec2 vUv;",
    "uniform sampler2D uOrig;",
    "uniform sampler2D uGraded;",
    "uniform sampler2D uHalIn;",
    "uniform sampler2D uHalOut;",
    "uniform sampler2D uDifTex;",
    "uniform sampler2D uSoftTex;",
    "uniform float uSoftAmt;",
    "uniform sampler2D uTileTex;",
    "uniform vec2 uRes;",
    "uniform float uHalInAmt;",
    "uniform float uHalOutAmt;",
    "uniform float uDifAmt;",
    "uniform float uGrainAmt;",
    "uniform float uGrainCell;",
    "uniform float uGrainEnv;",
    "uniform float uGrainMonoGain;",  // ★ R9：单色银盐颗粒幅度补偿（与 filmCanvas 单通道场对齐全 1.0→1.42）
    "uniform float uLeakAmt;",
    "uniform float uLeakStyle;",
    "uniform vec3 uLeakRGB;",
    "uniform vec2 uLeakPos;",
    "uniform float uLeakRad;",
    "uniform float uLeakAng;",
    "uniform float uDustAmt;",
    "uniform float uVigAmt;",
    "uniform float uVigR;",
    "uniform float uVigF;",
    "uniform float uVigRnd;",
    "uniform vec2 uVigC;",
    "uniform float uVigBurn;",
    "uniform float uSeed;",
    "uniform vec4 uSeedVec;",
    "uniform float uSplit;",
    "uniform float uShowOrig;",
    "uniform float uStrength;",
    "uniform float uMist;",      // ★ R11-S4 黑柔：只在高光区扩散，暗部不抬灰
    "uniform float uOptVig;",    // ★ R11-S4 cos^4 光学暗角
    "uniform vec4 uUvWin;",      // ★ R9 分块导出：本块在世界坐标的窗口
    "uniform vec2 uWorld;",      // ★ R9 分块导出：整幅世界像素尺寸
    "uniform sampler2D uQ;",     // ★ R9 clarity：1/4 降采样后的已调色图
    "uniform sampler2D uQLow;",  // ★ R9 clarity：1/4 缓冲的低频（模糊后）
    "uniform float uClarK;",
    "uniform float uHdr;",      // ★ R9-S3：中间缓冲 16F 时按滚降压肩，避免硬 clip
    "",
    "float hash11(float p) { p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }",
    "float hash21(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }",
    "vec3 hash32(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); p3 += dot(p3, p3.yxz + 33.33); return fract((p3.xxy + p3.yzz) * p3.zyx); }",
    "float vnoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f); return mix(mix(hash21(i), hash21(i+vec2(1.0,0.0)), f.x), mix(hash21(i+vec2(0.0,1.0)), hash21(i+vec2(1.0,1.0)), f.x), f.y); }",
    "float fbm(vec2 p) { float v=0.0, a=0.5; mat2 r=mat2(0.8,0.6,-0.6,0.8); for(int i=0;i<4;i++){ v+=a*vnoise(p); p=r*p*2.03+vec2(13.1,7.7); a*=0.5; } return v; }",
    "",
    "vec3 protectHigh(vec3 cur, vec3 grd) {",
    "  float lB = dot(grd, vec3(0.299, 0.587, 0.114));",
    "  if (lB < 0.76) return cur;",
    "  float t = clamp((lB - 0.76) / 0.24, 0.0, 1.0);",
    "  float keep = max(0.10, 1.0 - 0.78 * t);",
    "  return mix(grd, cur, keep);",
    "}",
    "",
    "vec3 computeLeak(vec2 uv) {",
    "  if (uLeakStyle < 0.5) {",
    "    // 兼容原始三叶椭圆方向漏光",
    "    vec2 px = uv * uRes, c = uLeakPos * uRes;",
    "    float rad = max(uRes.x, uRes.y) * uLeakRad;",
    "    float ang = radians(uLeakAng);",
    "    float ca = cos(ang), sa = sin(ang);",
    "    float elong = 0.52 + 0.34 * abs(sa);",
    "    vec3 sumL = vec3(0.0);",
    "    for (int i = 0; i < 3; i++) {",
    "      vec2 off = (i == 0) ? vec2(0.0) : (i == 1 ? vec2(rad*0.55, rad*0.18) : vec2(-rad*0.42, -rad*0.12));",
    "      float rMul = (i == 0) ? 1.0 : (i == 1 ? 0.62 : 0.48);",
    "      float kMul = (i == 0) ? 1.0 : (i == 1 ? 0.62 : 0.45);",
    "      vec2 bp = c + vec2(ca*off.x - sa*off.y, sa*off.x + ca*off.y);",
    "      vec2 d = px - bp;",
    "      vec2 rd = vec2(ca*d.x + sa*d.y, -sa*d.x + ca*d.y);",
    "      vec2 sd = vec2(rd.x * elong, rd.y / elong);",
    "      float dist = length(sd) / max(1.0, rad * rMul);",
    "      float w = clamp(1.0 - smoothstep(0.08, 1.0, dist), 0.0, 1.0);",
    "      sumL = 1.0 - (1.0 - sumL) * (1.0 - uLeakRGB * (uLeakAmt * kMul * w));",
    "    }",
    "    return sumL;",
    "  }",
    "  // 程序化百万种子 fBM 烧片 / 洋红 / 冷青",
    "  vec2 p = uv;",
    "  if (uSeedVec.x > 0.5) p.x = 1.0 - p.x;",
    "  if (uSeedVec.y > 0.5) p.y = 1.0 - p.y;",
    "  float cutPos = mix(0.28, 0.52, uSeedVec.z);",
    "  float n = (fbm(vec2(uv.y * 5.2 + uSeedVec.w * 12.0, uv.x * 2.1 + uSeed * 0.1)) - 0.5) * 0.24;",
    "  float d = p.x + n;",
    "  float zone = 1.0 - smoothstep(cutPos - 0.14, cutPos + 0.16, d);",
    "  float core = 1.0 - smoothstep(0.0, cutPos * 0.62, d);",
    "  float rim = exp(-pow((d - cutPos) / 0.085, 2.0)) * (0.65 + 0.35 * fbm(uv * 8.0 + uSeedVec.w * 10.0));",
    "  vec3 c1 = vec3(0.95, 0.11, 0.03), c2 = vec3(1.00, 0.46, 0.06), c3 = vec3(1.00, 0.90, 0.66);",
    "  if (uLeakStyle > 1.5 && uLeakStyle < 2.5) { c1 = vec3(0.84, 0.10, 0.48); c2 = vec3(0.98, 0.32, 0.56); c3 = vec3(1.00, 0.74, 0.82); }",
    "  else if (uLeakStyle > 2.5) { c1 = vec3(0.06, 0.46, 0.88); c2 = vec3(0.14, 0.82, 0.92); c3 = vec3(0.72, 0.96, 1.00); }",
    "  return clamp((c1 * zone * 0.95 + c2 * (zone * 0.65 + rim * 0.9) + c3 * pow(core, 1.8) * 0.92) * uLeakAmt, 0.0, 0.96);",
    "}",
    "",
    "void main() {",
    "  vec2 gUv = uUvWin.xy + vUv * uUvWin.zw;",
    "  float hdrCap = (uHdr > 0.5) ? 8.0 : 1.0;",
    "  vec3 orig = texture2D(uOrig, gUv).rgb;",
    "  if (uShowOrig > 0.5 || (uSplit >= 0.0 && gUv.x < uSplit)) {",
    "    gl_FragColor = vec4(orig, 1.0);",
    "    return;",
    "  }",
    "  vec3 grd = texture2D(uGraded, vUv).rgb;",
    "  vec3 col = grd;",
    "",
    "  // ★ R9 clarity：1/4 缓冲高频回灌（对齐 filmCanvas.js 824-867 的 mm/收边/满块均摊）",
    "  if (abs(uClarK) > 0.0005) {",
    "    vec3 qc = texture2D(uQ, gUv).rgb;",
    "    vec3 ql = texture2D(uQLow, gUv).rgb;",
    "    float lv2 = dot(qc, vec3(0.299, 0.587, 0.114));",
    "    float mm2 = 4.0 * lv2 * (1.0 - lv2);",
    "    if (lv2 < 0.10) mm2 *= lv2 / 0.10;",
    "    else if (lv2 > 0.88) mm2 *= (1.0 - lv2) / 0.12;",
    "    float kk2 = uClarK * mm2;",
    "    col = clamp(col + (qc - ql) * kk2, 0.0, hdrCap);",
    "  }",
    "",
    "  // ★ R11-S4fix：16F/HDR 路径不再把光晕加回后砍到 1.0，>1 的高光保留下来交给下游 tone map。",
    "  if (uHalInAmt > 0.001)  col = clamp(col + texture2D(uHalIn, gUv).rgb * uHalInAmt, 0.0, hdrCap);",
    "  if (uHalOutAmt > 0.001) {",
    "    vec3 hg = clamp(texture2D(uHalOut, gUv).rgb * uHalOutAmt, 0.0, hdrCap);",
    "    if (uHdr > 0.5) { col = clamp(col + hg, 0.0, hdrCap); }",
    "    else { col = 1.0 - (1.0 - col) * (1.0 - hg); }",
    "  }",
    "  if (uDifAmt > 0.001) {",
    "    vec3 dg = clamp(texture2D(uDifTex, gUv).rgb * uDifAmt, 0.0, hdrCap);",
    "    if (uHdr > 0.5) { col = clamp(col + dg, 0.0, hdrCap); }",
    "    else { col = 1.0 - (1.0 - col) * (1.0 - dg); }",
    "  }",
    "  if (uHalInAmt > 0.001 || uHalOutAmt > 0.001 || uDifAmt > 0.001) col = protectHigh(col, grd);",
    "",
    "  // ★ R11-S4 黑柔：取现有 diffusion 高光层，只混入亮部，暗部反差保住",
    "  if (uMist > 0.001) {",
    "    float yM = dot(col, vec3(0.299, 0.587, 0.114));",
    "    vec3 df = texture2D(uDifTex, gUv).rgb;",
    "    float wM = uMist * smoothstep(0.30, 0.85, yM) * 0.55;",
    "    col = clamp(col + df * wM, 0.0, 1.0);",
    "    col = protectHigh(col, grd);",
    "  }",
    "",
    "  if (uLeakAmt > 0.001) {",
    "    vec3 lk = computeLeak(gUv);",
    "    col = 1.0 - (1.0 - col) * (1.0 - lk);",
    "    col = protectHigh(col, grd);",
    "  }",
    "",
    "  // ★ R11-S6 乳剂光学 MTF：在颗粒之前，把数码硬边和颗粒场做一次低通融合。",
    "  //   uSoftTex 是「全幅一次算」的 1/4 柔和底图，分块 2048/1024 看到的是同一张纹理，块边不会断。",
    "  if (uSoftAmt > 0.001) {",
    "    vec3 sm = texture2D(uSoftTex, gUv).rgb;",
    "    col = mix(col, sm, clamp(uSoftAmt * 0.36, 0.0, 0.40));",
    "    col = clamp(col, 0.0, hdrCap);",
    "  }",
    "",
    "  if (uGrainAmt > 0.001) {",
    "    vec2 gUv2 = (gUv * uWorld) / (max(0.15, uGrainCell) * 512.0);",
    "    vec3 tile = texture2D(uTileTex, fract(gUv2)).rgb;",
    "    vec3 nf = (tile - (128.0 / 255.0)) / (127.0 / 255.0);",
    "    // ★ R11-S4 无周期三层乳剂：第二层异尺度/异相位采样 + 非周期低频调制，打散 512 平铺纹",
    "    vec2 g2 = gUv2 * 0.371 + vec2(19.7, 7.3);",
    "    vec3 tile2 = texture2D(uTileTex, fract(g2)).rgb;",
    "    vec3 nf2 = (tile2 - (128.0 / 255.0)) / (127.0 / 255.0);",
    "    nf = nf * 0.70 + nf2 * 0.30;",
    "    nf *= 0.78 + 0.44 * (vnoise(gUv2 * 0.137 + vec2(uSeed * 0.7, uSeed * 1.3)) - 0.5);",
    "    float L = clamp(dot(col, vec3(0.299, 0.587, 0.114)), 0.0, 1.0);",
    "    float wg = min(1.12, 0.14 + 0.95 * pow(1.0 - L, 1.9) + 0.30 * exp(-pow((L - 0.42) / 0.30, 2.0)));",
    "    float hd = 1.0;",
    "    if (uGrainEnv > 0.5) {",
    "      float tHi = clamp((L - 0.70) / 0.25, 0.0, 1.0);",
    "      hd = 1.0 - 0.78 * tHi * tHi;",
    "    }",
    "    float amp = (uGrainAmt * 1.5) / 255.0;",   // ★ R11-S2：与 filmCanvas 同一标准差标定，去掉 1.42× 单色增益
    "    col = clamp(col + nf * (wg * hd * amp), 0.0, 1.0);",
    "  }",
    "",
    "  if (uDustAmt > 0.001) {",
    "    float aspect = uWorld.x / max(1.0, uWorld.y);",
    "    vec2 p = vec2(gUv.x * aspect, gUv.y);",
    "    float scr = 0.0;",
    "    for (int i = 0; i < 3; i++) {",
    "      float fi = float(i);",
    "      float sx = hash11(uSeed * 3.17 + fi * 19.3) * aspect;",
    "      float wob = (vnoise(vec2(gUv.y * 6.0 + fi * 4.0, uSeed)) - 0.5) * 0.0022;",
    "      float line = smoothstep(mix(0.00055, 0.0013, hash11(uSeed + fi * 7.1)), 0.0, abs(p.x - sx + wob));",
    "      float seg = smoothstep(0.32, 0.78, vnoise(vec2(gUv.y * 3.5 + fi * 11.0, uSeed * 0.7)));",
    "      scr += line * seg * step(0.22 + fi * 0.22, hash11(uSeed * 5.1 + fi * 2.9));",
    "    }",
    "    float dB = 0.0, dD = 0.0;",
    "    for (int l = 0; l < 2; l++) {",
    "      float sc = (l == 0) ? 26.0 : 52.0;",
    "      vec2 gp = p * sc + vec2(uSeed * (0.37 + float(l) * 0.19), uSeed * 0.23);",
    "      vec2 cell = floor(gp), f = fract(gp);",
    "      vec3 rnd = hash32(cell + float(l) * 17.0);",
    "      if (rnd.z > 0.945) {",
    "        vec2 d = (f - (0.2 + 0.6 * rnd.xy)) * vec2(1.0, mix(0.6, 1.8, hash21(cell + 3.7)));",
    "        float spk = smoothstep(mix(0.025, 0.075, hash21(cell + 9.1)), 0.02, length(d));",
    "        if (rnd.x > 0.35) dB += spk * 0.65; else dD += spk * 0.45;",
    "      }",
    "    }",
    "    col = mix(col, col + vec3(0.22, 0.20, 0.17), clamp(scr * uDustAmt, 0.0, 0.55));",
    "    col = mix(col, vec3(0.92, 0.89, 0.84), clamp(dB * uDustAmt * 0.72, 0.0, 0.65));",
    "    col = mix(col, col * 0.35, clamp(dD * uDustAmt * 0.6, 0.0, 0.45));",
    "  }",
    "",
    "  if (uVigAmt > 0.001 || uVigBurn > 0.5 || uOptVig > 0.001) {",
    "    float rx = uWorld.x * uVigR;",
    "    float ry = uWorld.y * uVigR * (1.0 - uVigRnd) + uWorld.x * uVigR * uVigRnd;",
    "    vec2 dp = (gUv - uVigC) * uWorld / vec2(max(1.0, rx), max(1.0, ry));",
    "    float rr = length(dp);",
    "    float r0V = max(0.08, 1.0 - 4.4 * uVigF);",
    "    float r1V = max(r0V + 0.25, 1.38 + 0.78 * uVigF);",
    "    float tV = clamp((rr - r0V) / (r1V - r0V), 0.0, 1.0);",
    "    float dV = min(0.94, pow(tV, 1.15));",
    "    if (uVigAmt > 0.001) col *= (1.0 - uVigAmt * dV);",
    "    if (uOptVig > 0.001) {",
    "      vec2 rel = (gUv - uVigC) * 2.0;",
    "      float r2 = dot(rel, rel) * 1.35;",
    "      float c4 = 1.0 / ((1.0 + r2) * (1.0 + r2));",
    "      col *= mix(1.0, c4, uOptVig);",
    "    }",
    "    if (uVigBurn > 0.5) {",
    "      float kB = clamp((rr - 0.55) / 0.80, 0.0, 1.0);",
    "      if (kB > 0.05) {",
    "        float bN = 24.0 / 255.0;",
    "        vec3 sl = col * (2.0 * bN) + col * col * (1.0 - 2.0 * bN);",
    "        col = clamp(mix(col, sl, 0.35 * kB), 0.0, 1.0);",
    "      }",
    "    }",
    "  }",
    "",
    "  // ★ R9-S3：16F 高光滚降（按最大通道等比缩放，保色相、不硬切白）",
    "  if (uHdr > 0.5) {",
    "    float mH = max(col.r, max(col.g, col.b));",
    "    if (mH > 1.0) { col = col / (1.0 + 0.55 * (mH - 1.0)); }",
    "  }",
    "  col = clamp(col, 0.0, 1.0);",
    "  gl_FragColor = vec4(mix(orig, col, uStrength), 1.0);",
    "}"
  ].join("\n");

  // ★ R10-S1fix / R10-S2：grade 与 comp 之间的「局部层」pass
  //   1) 真去朦胧：读 1/4 全幅暗通道图（世界坐标），回灌细节
  //   2) 局部蒙版：最多 4 层（模板纹理 RGBA 四通道 = 四层权重），逐层叠局部参数
  var FS_LOCAL = [
    "precision highp float;",
    "varying vec2 vUv;",
    "uniform sampler2D uBase;",
    "uniform sampler2D uMaskTex;",
    "uniform sampler2D uQ;",
    "uniform sampler2D uQLow;",
    "uniform sampler2D uDhzTex;",
    "uniform vec4 uUvWin;",
    "uniform float uDhzOn;",
    "uniform float uDhzK;",
    "uniform float uDhzW;",
    "uniform float uDhzA;",
    "uniform float uHdr;",      // ★ R10-S1fix2：>0.5 时局部 pass 不把 >1 的 HDR 高光 clamp 回 1.0
    "uniform float uMkOn[4];",
    "uniform float uMkStr[4];",
    "uniform vec4 uMkA[4];",   // ev, contrast, sat, temp
    "uniform vec4 uMkB[4];",   // tint, hi, sh, clarity
    "vec3 applyDehaze(vec3 c, float dc) {",
    "  float t = max(1.0 - uDhzW * clamp(dc, 0.0, 1.0), 0.35);",
    "  vec3 J = (c - vec3(uDhzA)) / t + vec3(uDhzA);",
    "  float hdrCap = (uHdr > 0.5) ? 8.0 : 1.0;",
    "  J = clamp(J, 0.0, hdrCap);",
    "  float Y = dot(c, vec3(0.299, 0.587, 0.114));",
    "  float guard = smoothstep(0.06, 0.40, Y);",
    "  // ★ R10-S2：高光保护——纯白衣服/白墙（Y>0.62）不跟着暗通道被压黑",
    "  float hp = 1.0 - smoothstep(0.72, 0.96, Y);",
    "  // 单点暗压上限：最多比原值暗 5/255，杜绝白衣被「去雾」压成灰",
    "  J = max(J, c - vec3(0.05));",
    "  return mix(c, J, clamp(uDhzK * (0.35 + 0.65 * guard) * hp, 0.0, 1.0));",
    "}",
    "void main() {",
    "  vec3 col = texture2D(uBase, vUv).rgb;",
    "  vec2 gUv = uUvWin.xy + vUv * uUvWin.zw;",
    "  float hdrCap = (uHdr > 0.5) ? 8.0 : 1.0;",
    "  if (uDhzOn > 0.5) {",
    "    float dc = texture2D(uDhzTex, gUv).r;",
    "    col = applyDehaze(col, dc);",
    "  }",
    "  if (uMkOn[0] > 0.5 || uMkOn[1] > 0.5 || uMkOn[2] > 0.5 || uMkOn[3] > 0.5) {",
    "    vec4 mw = texture2D(uMaskTex, gUv);",
    "    for (int i = 0; i < 4; i++) {",
    "      if (uMkOn[i] > 0.5) {",
    "        float w = (i == 0) ? mw.r : (i == 1) ? mw.g : (i == 2) ? mw.b : mw.a;",
    "        w = w * uMkStr[i];",
    "        if (w >= 0.003) {",
    "          vec4 A = uMkA[i]; vec4 B = uMkB[i];",
    "          vec3 c = col;",
    "          c *= pow(2.0, A.x * w);",
    "          c *= vec3(1.0 + 0.22 * A.w * w, 1.0 + 0.15 * B.x * w, 1.0 - 0.22 * A.w * w - 0.06 * B.x * w);",
    "          c = clamp((c - 0.5) * (1.0 + 0.9 * A.y * w) + 0.5, 0.0, hdrCap);",
    "          float Y1 = dot(c, vec3(0.299, 0.587, 0.114));",
    "          float hiW = smoothstep(0.55, 0.95, Y1), shW = 1.0 - smoothstep(0.05, 0.45, Y1);",
    "          c += B.y * w * hiW * 0.55 * (1.0 - c);",
    "          c += B.z * w * shW * 0.32 * (0.45 - c);",
    "          float Y2 = dot(c, vec3(0.299, 0.587, 0.114));",
    "          c = mix(vec3(Y2), c, clamp(1.0 + A.z * w, 0.0, 4.0));",
    "          if (abs(B.w) > 0.0005) {",
    "            vec3 q = texture2D(uQ, gUv).rgb, ql = texture2D(uQLow, gUv).rgb;",
    "            c = clamp(c + (q - ql) * B.w * w, 0.0, hdrCap);",
    "          }",
    "          col = clamp(c, 0.0, hdrCap);",
    "        }",
    "      }",
    "    }",
    "  }",
    "  gl_FragColor = vec4(col, 1.0);",
    "}"
  ].join("\n");

  // ★ R11-S2：共享 GLSL 工具片段（新 Pass 统一从这里注入，避免各 shader 各写一份）
  var GLSL_COMMON = [
    "float fl_sstep(float v, float a, float b) {",
    "  float t = clamp((v - a) / max(1e-6, b - a), 0.0, 1.0);",
    "  return t * t * (3.0 - 2.0 * t);",
    "}",
    "float fl_hash21(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }"
  ].join("\n");

  // ★ R11-S2：三角网格人像美型 Pass（全图底 + 标准 FaceMesh 三角网，顶点位移在 VS 完成）
  var VS_MESH = [
    "attribute vec2 aPos;",
    "attribute vec2 aTarget;",
    "uniform vec4 uUvWin;",
    "varying vec2 vUv;",
    "void main() {",
    "  // aPos/aTarget 是整幅世界 UV；分块时先换到本块局部 UV，再裁到本块 NDC。",
    "  // 否则顶点仍按整幅 NDC 画，会跑到块外，分块导出的块边界对不上。",
    "  vec2 local = (aPos - uUvWin.xy) / uUvWin.zw;",
    "  vec2 tgt = (aTarget - uUvWin.xy) / uUvWin.zw;",
    "  vUv = local;",
    "  gl_Position = vec4(tgt * 2.0 - 1.0, 0.0, 1.0);",
    "}"
  ].join("\n");
  var FS_MESH = [
    "precision highp float;",
    "varying vec2 vUv;",
    "uniform sampler2D uTex;",
    "uniform vec4 uUvWin;",
    "uniform vec2 uWorld;",
    "void main() {",
    "  // 先落到整幅像素坐标并吸附到像素中心，再采样。",
    "  // 分块 2048/1024 时浮点 UV 会在 1px 网格点/星点上差 1 像素，吸附后完全一致。",
    "  vec2 px = uUvWin.xy * uWorld + vUv * uUvWin.zw * uWorld;",
    "  vec2 gUv = (floor(px) + 0.5) / uWorld;",
    "  gl_FragColor = texture2D(uTex, gUv);",
    "}"
  ].join("\n");
  // 只画全图底（分块时按 uUvWin 取窗口）
  var FS_COPY = FS_MESH;

  // ★ R11-S2：GPU 高低频保真磨皮。低频=1/4 模糊，细节=原图-低频，按皮肤遮罩回补高频毛孔。
  var FS_SKIN = [
    "precision highp float;",
    "varying vec2 vUv;",
    "uniform sampler2D uGrade;",
    "uniform sampler2D uLow;",
    "uniform sampler2D uSkinTex;",
    "uniform vec4 uUvWin;",
    "uniform float uSkinAmt;",
    "uniform float uSkinDetail;",
    "uniform float uHdr;",
    GLSL_COMMON,
    "void main() {",
    "  vec2 gUv = uUvWin.xy + vUv * uUvWin.zw;",
    "  vec3 src = texture2D(uGrade, vUv).rgb;",
    "  vec3 low = texture2D(uLow, gUv).rgb;",
    "  float mk = texture2D(uSkinTex, gUv).r;",
    "  float amt = clamp(uSkinAmt, 0.0, 1.0) * fl_sstep(mk, 0.06, 0.94);",
    "  if (amt < 0.001) { gl_FragColor = vec4(src, 1.0); return; }",
    "  vec3 hp = src - low;",
    "  // 高反差保留：保留 55%–95% 高频，皮肤色块被低频匀掉，毛孔/绒毛仍留",
    "  float keep = 0.55 + 0.40 * clamp(uSkinDetail, 0.0, 1.0);",
    "  vec3 outC = low + hp * keep;",
    "  outC = mix(src, outC, amt);",
    "  float hdrCap = (uHdr > 0.5) ? 8.0 : 1.0;",
    "  outC = clamp(outC, 0.0, hdrCap);",
    "  gl_FragColor = vec4(outC, 1.0);",
    "}"
  ].join("\n");

  function compileProgram(gl, vsSrc, fsSrc) {
    function comp(type, src) {
      var sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        var log = gl.getShaderInfoLog(sh);
        gl.deleteShader(sh);
        throw new Error("Shader 编译失败: " + log);
      }
      return sh;
    }
    var p = gl.createProgram();
    gl.attachShader(p, comp(gl.VERTEX_SHADER, vsSrc));
    gl.attachShader(p, comp(gl.FRAGMENT_SHADER, fsSrc));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      throw new Error("Program 链接失败: " + gl.getProgramInfoLog(p));
    }
    return p;
  }

  function createFbo(gl, w, h, hdr) {
    var tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    // ★ R9-S3：可渲染半浮点（WebGL2 + EXT_color_buffer_float）时中间缓冲用 RGBA16F，
    // 高光滚降不再被 8bit 的 1.0 天花板截断；不支持则回落到 RGBA8（与 S1 完全同一路径）。
    if (hdr && gl.HDR_BITS === 32) { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, w, h, 0, gl.RGBA, gl.FLOAT, null); }
    else if (hdr) { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null); }
    else { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null); }
    var fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { fb: fb, tex: tex, w: w, h: h, hdr: !!hdr };
  }

  /**
   * 创建电影暗房渲染器实例：优先 WebGL2 + 可渲染半浮点（RGBA16F），
   * 不支持时自动回退 WebGL1 / 8bit（S1 路径，行为完全不变）。
   * @param {HTMLCanvasElement} canvas
   * @param {object} [opt] { force: "gl1" | "gl2", hdr: false }
   */
  function createEngine(target, opt) {
    opt = opt || {};
    var canvas = null, givenGL = null;
    if (target && typeof target.getContext === "function") {
      canvas = target;
    } else if (target && (target instanceof WebGLRenderingContext || target instanceof WebGL2RenderingContext)) {
      givenGL = target; canvas = target.canvas;
    } else {
      return null;
    }
    var attrs = { preserveDrawingBuffer: true, premultipliedAlpha: false, antialias: false, alpha: false };
    var gl = givenGL, ver = 1, hdr = false, hdrExt = null;
    if (!gl && (!opt.force || opt.force === "gl2")) {
      gl = canvas.getContext("webgl2", attrs);
      if (gl) {
        ver = 2;
        if (opt.hdr !== false) {
          hdrExt = gl.getExtension("EXT_color_buffer_float") || gl.getExtension("EXT_color_buffer_half_float");
          hdr = !!hdrExt;
        }
      }
    }
    if (!gl) {
      gl = canvas.getContext("webgl", attrs) || canvas.getContext("experimental-webgl", attrs);
      ver = 1; hdr = false;
    }
    if (!gl) { return null; }
    if (gl instanceof WebGL2RenderingContext) { ver = 2; }
    var HDR = !!hdr;
    // 32F 只作内部「浮点参考」：要求 RGBA32F 可渲染且可线性过滤，否则一律 16F（本机 ANGLE 多数无 float-linear）
    var want32 = HDR && Number(opt.bits) === 32;
    var floatLinear = want32 ? (gl.getExtension("OES_texture_float_linear") || null) : null;
    gl.HDR_BITS = (want32 && floatLinear) ? 32 : 16;

    var pGrade = compileProgram(gl, VS_QUAD, FS_GRADE);
    var pPrep = compileProgram(gl, VS_QUAD, FS_GLOW_PREP);
    var pBlur = compileProgram(gl, VS_QUAD, FS_BLUR);
    var pComp = compileProgram(gl, VS_QUAD, FS_COMP);
    var pDown = compileProgram(gl, VS_QUAD, FS_DOWN);
    var pMin = compileProgram(gl, VS_QUAD, FS_MIN);       // ★ R10-S1fix 暗通道
    var pLocal = compileProgram(gl, VS_QUAD, FS_LOCAL);   // ★ R10-S1fix/S2 去雾 + 局部蒙版
    var pMesh = compileProgram(gl, VS_MESH, FS_MESH);     // ★ R11-S2 三角网
    var pCopy = compileProgram(gl, VS_QUAD, FS_COPY);     // ★ R11-S2 全图底
    var pSkin = compileProgram(gl, VS_QUAD, FS_SKIN);     // ★ R11-S2 保真磨皮

    var quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    var meshBuf = gl.createBuffer(), meshCount = 0, meshData = null;


    function bindQuad(prog) {
      gl.useProgram(prog);
      // ★ R11-S2fix：mesh pass 会把 ARRAY_BUFFER 切成 meshBuf；这里必须显式切回 quad，
      //   否则后续全屏 Pass 用 meshBuf 的前 4 个顶点画 quad，FBO 里会整块空/透明。
      gl.bindBuffer(gl.ARRAY_BUFFER, quad);
      var loc = gl.getAttribLocation(prog, "aPos");
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    }

    function mkTex(filter, wrap) {
      var t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap || gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap || gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
      return t;
    }

    var texOrig = mkTex(gl.LINEAR);
    var texWb = mkTex(gl.LINEAR);
    var texPost = mkTex(gl.LINEAR);
    var texCurve = mkTex(gl.LINEAR);
    var texMask = mkTex(gl.LINEAR);       // ★ R10-S2：蒙版纹理 1（RGBA = 第 1–4 层权重）
    var texMask2 = mkTex(gl.LINEAR);      // ★ R10-S2：蒙版纹理 2（RGBA = 第 5–8 层权重）
    var texLut1 = mkTex(gl.NEAREST);
    var texLut2 = mkTex(gl.NEAREST);
    var texTile = mkTex(gl.LINEAR, gl.REPEAT);
    // ★ R11-S1b：液化位移场纹理（RGBA8：R/G=dx 高/低，B/A=dy 高/低，16bit 定点）
    // 零点 = 32768 → 字节 (128,0,128,0)。默认整张为零位移，不启用时 shader 也不取样。
    var texWarp = mkTex(gl.LINEAR);
    var texSkin = mkTex(gl.LINEAR);
    var skinInit = new Uint8Array(4);
    skinInit[0] = 0; skinInit[1] = 0; skinInit[2] = 0; skinInit[3] = 255;
    gl.bindTexture(gl.TEXTURE_2D, texSkin);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, skinInit);
    var warpInit = new Uint8Array(512 * 512 * 4);
    var warpFull = new Uint8Array(512 * 512 * 4);
    for (var wi = 0; wi < 512 * 512; wi++) {
      warpInit[wi * 4] = 128; warpInit[wi * 4 + 1] = 0;
      warpInit[wi * 4 + 2] = 128; warpInit[wi * 4 + 3] = 0;
      warpFull[wi * 4] = 128; warpFull[wi * 4 + 1] = 0;
      warpFull[wi * 4 + 2] = 128; warpFull[wi * 4 + 3] = 0;
    }
    gl.bindTexture(gl.TEXTURE_2D, texWarp);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 512, 512, 0, gl.RGBA, gl.UNSIGNED_BYTE, warpInit);
    var texSkinW = 1, texSkinH = 1;

    // 绑定默认 256×2 恒等曲线（★ R9 起 16bit 打包：y=0.25 高位 / y=0.75 低位）
    var idCurve = new Uint8Array(256 * 2 * 4);
    for (var ic = 0; ic < 256; ic++) {
      idCurve[ic * 4] = ic; idCurve[ic * 4 + 1] = ic; idCurve[ic * 4 + 2] = ic; idCurve[ic * 4 + 3] = 255;
      var lo = 256 * 4 + ic * 4;
      idCurve[lo] = 0; idCurve[lo + 1] = 0; idCurve[lo + 2] = 0; idCurve[lo + 3] = 255;
    }
    gl.bindTexture(gl.TEXTURE_2D, texWb);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 2, 0, gl.RGBA, gl.UNSIGNED_BYTE, idCurve);
    gl.bindTexture(gl.TEXTURE_2D, texPost);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 2, 0, gl.RGBA, gl.UNSIGNED_BYTE, idCurve);
    gl.bindTexture(gl.TEXTURE_2D, texCurve);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 2, 0, gl.RGBA, gl.UNSIGNED_BYTE, idCurve);

    var state = {
      hasLut1: false, lut1Size: 2,
      hasLut2: false, lut2Size: 2,
      grainKey: "",
      grainBank: {},
      imgW: 0, imgH: 0, srcLinear: false,
      fGrade: null, fGlowA: null, fGlowB: null, fHalIn: null, fHalOut: null, fDif: null,
      fSoft: null, fSoftLow: null,
      fQ: null, fQLow: null, fTmp: null,
      fDhz: null, fDhz2: null, fMaskOut: null, fMaskOut2: null, fTileM: null, fTileM2: null,   // ★ R10-S1fix / S2
      fMesh: null, fMeshOut: null, fSkin: null, fSkinLow: null,
      maskSig: "", maskCv: null, maskData: null,
      warpOn: false, warpRange: 0.25, warpSize: 512, warpRect: null, warpBytes: 0,
      meshOn: false, meshData: null, meshCount: 0,
      skinOn: false, skinAmt: 0, skinDetail: 0.55, skinMask: null,
      lastSource: null, p95Lum: 200, lost: false, onRestore: null,      lut1Bytes: null, lut1Size: 2, lut2Bytes: null, lut2Size: 2, grainBytes: null
    };

    // ★ R11-S2：context restored 时重建全部 GPU 资源，并回传原图 / LUT / 位移场 / 蒙版。
    function rebuildResources() {
      // ★ R11-S2：context restore 后扩展状态不会自动恢复，必须重新 getExtension，
      //   否则 RGBA16F FBO 会 INCOMPLETE（glErr 1286），整屏黑。
      hdrExt = gl.getExtension("EXT_color_buffer_float") || gl.getExtension("EXT_color_buffer_half_float");
      HDR = !!hdrExt;
      if (!HDR) { gl.HDR_BITS = 16; }
      while (gl.getError()) { }
      pGrade = compileProgram(gl, VS_QUAD, FS_GRADE);
      pPrep = compileProgram(gl, VS_QUAD, FS_GLOW_PREP);
      pBlur = compileProgram(gl, VS_QUAD, FS_BLUR);
      pComp = compileProgram(gl, VS_QUAD, FS_COMP);
      pDown = compileProgram(gl, VS_QUAD, FS_DOWN);
      pMin = compileProgram(gl, VS_QUAD, FS_MIN);
      pLocal = compileProgram(gl, VS_QUAD, FS_LOCAL);
      pMesh = compileProgram(gl, VS_MESH, FS_MESH);
      pCopy = compileProgram(gl, VS_QUAD, FS_COPY);
      pSkin = compileProgram(gl, VS_QUAD, FS_SKIN);
      quad = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, quad);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      meshBuf = gl.createBuffer();
      texOrig = mkTex(gl.LINEAR); texWb = mkTex(gl.LINEAR); texPost = mkTex(gl.LINEAR); texCurve = mkTex(gl.LINEAR);
      texMask = mkTex(gl.LINEAR); texMask2 = mkTex(gl.LINEAR);
      texLut1 = mkTex(gl.NEAREST); texLut2 = mkTex(gl.NEAREST);
      texTile = mkTex(gl.LINEAR, gl.REPEAT); texWarp = mkTex(gl.LINEAR); texSkin = mkTex(gl.LINEAR);
      var idc = new Uint8Array(256 * 2 * 4);
      for (var ic2 = 0; ic2 < 256; ic2++) {
        idc[ic2 * 4] = ic2; idc[ic2 * 4 + 1] = ic2; idc[ic2 * 4 + 2] = ic2; idc[ic2 * 4 + 3] = 255;
        var lo2 = 256 * 4 + ic2 * 4; idc[lo2] = 0; idc[lo2 + 1] = 0; idc[lo2 + 2] = 0; idc[lo2 + 3] = 255;
      }
      gl.bindTexture(gl.TEXTURE_2D, texWb); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 2, 0, gl.RGBA, gl.UNSIGNED_BYTE, idc);
      gl.bindTexture(gl.TEXTURE_2D, texPost); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 2, 0, gl.RGBA, gl.UNSIGNED_BYTE, idc);
      gl.bindTexture(gl.TEXTURE_2D, texCurve); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 2, 0, gl.RGBA, gl.UNSIGNED_BYTE, idc);
      gl.bindTexture(gl.TEXTURE_2D, texWarp); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 512, 512, 0, gl.RGBA, gl.UNSIGNED_BYTE, warpFull);
      gl.bindTexture(gl.TEXTURE_2D, texSkin);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
      state.fGrade = state.fGlowA = state.fGlowB = state.fHalIn = state.fHalOut = state.fDif = null;
      state.fSoft = state.fSoftLow = null;
      state.fQ = state.fQLow = state.fTmp = state.fDhz = state.fDhz2 = null;
      state.fMaskOut = state.fMaskOut2 = state.fMesh = state.fSkin = state.fSkinLow = null;
      state.fTileG = state.fTileO = state.fTileW = state.fTileM = state.fTileM2 = null;
      state.grainKey = ""; state.maskSig = "";
      if (state.lastSource) { setImage(state.lastSource, state.imgW, state.imgH); }
      if (state.lut1Bytes) { setLutStrip(1, state.lut1Size, state.lut1Bytes); }
      if (state.lut2Bytes) { setLutStrip(2, state.lut2Size, state.lut2Bytes); }
      if (state.grainBytes) { gl.bindTexture(gl.TEXTURE_2D, texTile); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 512, 512, 0, gl.RGBA, gl.UNSIGNED_BYTE, state.grainBytes); }
      if (state.meshData) { setMesh({ data: state.meshData, count: state.meshCount }); }
      if (state.skinMask) { setSkinMask(state.skinMask.data, state.skinMask.w, state.skinMask.h); }
    }

    function ensureFbos(w, h) {
      var gw = Math.max(8, Math.round(w / 4)), gh = Math.max(8, Math.round(h / 4));
      function chk(key, tw, th) {
        if (state[key] && state[key].w === tw && state[key].h === th && state[key].hdr === HDR) { return; }
        if (state[key]) {
          gl.deleteFramebuffer(state[key].fb);
          gl.deleteTexture(state[key].tex);
        }
        state[key] = createFbo(gl, tw, th, HDR);
      }
      chk("fGrade", w, h);
      chk("fGlowA", gw, gh);
      chk("fGlowB", gw, gh);
      chk("fHalIn", gw, gh);
      chk("fHalOut", gw, gh);
      chk("fDif", gw, gh);
      chk("fSoft", gw, gh);
      chk("fSoftLow", gw, gh);
      chk("fQ", gw, gh);
      chk("fQLow", gw, gh);
      chk("fTmp", gw, gh);
      chk("fDhz", gw, gh);        // ★ R10-S1fix 暗通道（可分离最小值）
      chk("fDhz2", gw, gh);
      chk("fMaskOut", w, h);      // ★ R10-S2 局部层输出（第 1–4 层）
      chk("fMaskOut2", w, h);     // ★ R10-S2 局部层输出（第 5–8 层，串在第一层之后）
      chk("fMesh", w, h);         // ★ R11-S2 三角网输出
      chk("fSkin", w, h);         // ★ R11-S2 磨皮输出
      chk("fSkinLow", gw, gh);    // ★ R11-S2 磨皮低频
    }

    function sourceSize(source, w, h) {
      if (source && source.data && typeof source.width === "number") { return [source.width, source.height]; }
      if (w && h) { return [Number(w), Number(h)]; }
      return [source.naturalWidth || source.width || 0, source.naturalHeight || source.height || 0];
    }
    function estimateP95(source, w, h) {
      try {
        var hist = new Uint32Array(256), total = 0;
        if (source && source.data && source.data.length) {
          var step = Math.max(4, Math.floor(source.data.length / 4 / 4096) * 4);
          for (var i = 0; i < source.data.length; i += step) {
            var r = source.data[i], g = source.data[i + 1], b = source.data[i + 2];
            hist[(0.299 * r + 0.587 * g + 0.114 * b) | 0]++; total++;
          }
        } else if (typeof document !== "undefined") {
          var doc = (canvas && canvas.ownerDocument) || document;
          var cv = doc.createElement("canvas"); cv.width = 64; cv.height = 64;
          var ctx = cv.getContext("2d");
          ctx.drawImage(source, 0, 0, 64, 64);
          var d = ctx.getImageData(0, 0, 64, 64).data;
          for (var j = 0; j < d.length; j += 4) {
            hist[(0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2]) | 0]++; total++;
          }
        }
        if (!total) { return 200; }
        var acc = 0, target = total * 0.95;
        for (var q = 0; q < 256; q++) { acc += hist[q]; if (acc >= target) { return Math.max(120, Math.min(246, q)); } }
      } catch (e) { }
      return 200;
    }

    function setImage(source, w, h) {
      if (source && source.__raw && source.__raw.data) {
        if (state.rawKey && state.rawKey === source.src && state.imgW === source.__raw.w && state.imgH === source.__raw.h) { return true; }
        state.rawKey = source.src || 'raw';
        return setImageRaw(source.__raw.w, source.__raw.h, source.__raw.data);
      }
      state.srcLinear = false;
      var sz = sourceSize(source, w, h);
      state.imgW = sz[0]; state.imgH = sz[1];
      state.lastSource = source;
      state.p95Lum = estimateP95(source, state.imgW, state.imgH);
      if (!state.imgW || !state.imgH) { return false; }
      if (state.lost) { return true; }
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texOrig);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      if (source && source.data && source.data.length) {
        var pixels = source.data;
        if (!(pixels instanceof Uint8Array) && !(pixels instanceof Uint8ClampedArray)) { pixels = new Uint8Array(pixels); }
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, state.imgW, state.imgH, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      } else if (source && source.width && typeof source.getContext === "function") {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      } else if (source && typeof source === "object" && (source instanceof ImageData || source.data)) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      } else {
        // HTMLImageElement / ImageBitmap / OffscreenCanvas 都走浏览器原生上传
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      }
      return true;
    }

    /** ★ R11-S4：RAW 16-bit 线性源。data 为 RGBA16F 半浮点（Uint16Array），直接上传不受 sRGB 曲线污染。 */
    function setImageRaw(w, h, data) {
      state.imgW = w | 0; state.imgH = h | 0; state.srcLinear = true;
      state.lastSource = { __raw: { w: w, h: h, data: data } };
      state.p95Lum = 200;
      if (!state.imgW || !state.imgH || !data) { return false; }
      if (state.lost) { return true; }
      if (!HDR) {
        state.srcLinear = false;
        if (typeof console !== "undefined") { console.error("FilmLab: RAW 线性光需要 WebGL2 RGBA16F"); }
        return false;
      }
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texOrig);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, state.imgW, state.imgH, 0, gl.RGBA, gl.HALF_FLOAT, data);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      return true;
    }
    /**
     * ★ R11-S1b：增量上传液化位移场（只传脏矩形，不重传原图）。
     * data = RGBA8，尺寸 rect.w×rect.h；坐标以 512 场左上角为 0（上传时 FLIP=false）。
     */
    function setWarpField(data, size, rect) {
      if (!data) { return false; }
      size = Number(size) || 512;
      rect = rect || { x: 0, y: 0, w: size, h: size };
      gl.bindTexture(gl.TEXTURE_2D, texWarp);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, rect.x, rect.y, rect.w, rect.h, gl.RGBA, gl.UNSIGNED_BYTE, data);
      // 留一份完整场：context lost/restored 后可无损回传（1 MB，固定上限）
      try {
        for (var row = 0; row < rect.h; row++) {
          var srcOff = row * rect.w * 4, dstOff = ((rect.y + row) * size + rect.x) * 4;
          warpFull.set(data.subarray ? data.subarray(srcOff, srcOff + rect.w * 4) : Array.prototype.slice.call(data, srcOff, srcOff + rect.w * 4), dstOff);
        }
      } catch (e) { }
      state.warpOn = true; state.warpSize = size; state.warpRect = rect;
      state.warpBytes = rect.w * rect.h * 4;
      return true;
    }
    function setWarpEnabled(on) { state.warpOn = !!on; }
    function setWarpRange(r) { state.warpRange = Math.max(0.001, Math.min(1, Number(r) || 0.25)); }

    // ★ R11-S2：三角网顶点数据。data = 每顶点 [u,v,targetU,targetV]，count = 顶点数。
    function setMesh(mesh) {
      if (!mesh || !mesh.data || !mesh.count) { meshCount = 0; meshData = null; state.meshCount = 0; state.meshData = null; return; }
      meshData = mesh.data; meshCount = mesh.count;
      state.meshCount = meshCount; state.meshData = meshData;
      gl.bindBuffer(gl.ARRAY_BUFFER, meshBuf);
      gl.bufferData(gl.ARRAY_BUFFER, meshData, gl.DYNAMIC_DRAW);
    }
    function setMeshEnabled(on) { state.meshOn = !!on; }
    function setSkinMask(data, w, h, rect) {
      if (!data || !w || !h) { state.skinOn = false; return false; }
      rect = rect || { x: 0, y: 0, w: w, h: h };
      gl.bindTexture(gl.TEXTURE_2D, texSkin);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
      texSkinW = w; texSkinH = h; state.skinMask = { w: w, h: h, data: data };
      return true;
    }
    function setSkinParams(on, amt, detail) {
      state.skinOn = !!on;
      state.skinAmt = Math.max(0, Math.min(1, Number(amt) || 0));
      state.skinDetail = Math.max(0, Math.min(1, Number(detail) || 0));
    }

    // IEEE754 float32 → float16（LUT RGBA16F 上传用）
    function f2h(v) {
      var f = Math.max(0, Math.min(1, v));
      if (f === 0) { return 0; }
      if (f === 1) { return 0x3C00; }
      var e = Math.floor(Math.log2(f));
      if (e < -14) { return 0; }
      var m = Math.round((f / Math.pow(2, e) - 1) * 1024);
      if (m >= 1024) { m = 0; e++; }
      return ((e + 15) << 10) | (m & 1023);
    }

    function setLutStrip(slot, size, stripBytes) {      var isOne = slot !== 2;
      if (isOne) { state.hasLut1 = !!stripBytes; state.lut1Size = size || 2; state.lut1Bytes = stripBytes || null; }
      else { state.hasLut2 = !!stripBytes; state.lut2Size = size || 2; state.lut2Bytes = stripBytes || null; }
      if (!stripBytes) { return; }
      gl.bindTexture(gl.TEXTURE_2D, isOne ? texLut1 : texLut2);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      if (ver === 2) {
        // ★ R11-S2：WebGL2 用 RGBA16F，暗部/高饱和不再被 8bit 截断；WebGL1 仍走 RGB8 兜底
        var n = size * size * size, half = new Uint16Array(n * 4);
        for (var i = 0, s3 = 0, h4 = 0; i < n; i++, s3 += 3, h4 += 4) {
          half[h4] = f2h(stripBytes[s3] / 255);
          half[h4 + 1] = f2h(stripBytes[s3 + 1] / 255);
          half[h4 + 2] = f2h(stripBytes[s3 + 2] / 255);
          half[h4 + 3] = 0x3C00;
        }
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, size * size, size, 0, gl.RGBA, gl.HALF_FLOAT, half);
      } else {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, size * size, size, 0, gl.RGB, gl.UNSIGNED_BYTE, stripBytes);
      }
    }

    function uploadCurves(opts) {
      var FG = (typeof window !== "undefined" && window.FLGrade) ? window.FLGrade : null;
      if (!FG || !FG.buildTables) { return null; }
      var tbOpts = (window.FLR8Adapter ? window.FLR8Adapter.prepareGrade(opts, Number(opts.linearMode) > 0) : opts);
      var T = FG.buildTables(tbOpts);
      function putTab(tex, rA, gA, bA) {
        var b = new Uint8Array(256 * 2 * 4);
        for (var i = 0; i < 256; i++) {
          var vr = clamp(rA[i], 0, 255), vg = clamp(gA[i], 0, 255), vb = clamp(bA[i], 0, 255);
          b[i * 4] = Math.floor(vr); b[i * 4 + 1] = Math.floor(vg); b[i * 4 + 2] = Math.floor(vb); b[i * 4 + 3] = 255;
          var o2 = 256 * 4 + i * 4;
          b[o2] = Math.round((vr - Math.floor(vr)) * 255);
          b[o2 + 1] = Math.round((vg - Math.floor(vg)) * 255);
          b[o2 + 2] = Math.round((vb - Math.floor(vb)) * 255);
          b[o2 + 3] = 255;
        }
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 2, 0, gl.RGBA, gl.UNSIGNED_BYTE, b);
        // ★ R11-S9：高/低位双行编码必须点取样，插值交给 lookup1D 的 i0/i0+1 显式 mix。
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      }
      putTab(texWb, T.wbR, T.wbG, T.wbB);
      if (state.srcLinear && T.postR) {
        // ★ R11-S4fix：RAW 已经过 ACES-like 曲线，再叠一遍完整 post S 会把高光二次顶到 1.0。
        //   这里只保留 45% 的 post 调子（55% identity），0EV 仍保留胶片对比，+1.5EV 不二次撞白。
        for (var pi = 0; pi < 256; pi++) {
          T.postR[pi] = pi * 0.55 + T.postR[pi] * 0.45;
          T.postG[pi] = pi * 0.55 + T.postG[pi] * 0.45;
          T.postB[pi] = pi * 0.55 + T.postB[pi] * 0.45;
        }
      }
      putTab(texPost, T.postR, T.postG, T.postB);
      // ★ R10-S1：4 区 + 点曲线表（沿用同一 256×2 的 8bit+小数位通路）
      var FC = (typeof root !== "undefined" && root.FLCurveTools) ? root.FLCurveTools : null;
      var CT = (FC && FC.buildCurveTables && opts.curves) ? FC.buildCurveTables(tbOpts) : null;
      if (CT) { putTab(texCurve, CT.r, CT.g, CT.b); }
      state.hasCurve = !!CT;
      return T.P;
    }

    // Worker 预生成颗粒场的入口：收到 ArrayBuffer 后进 bank；当前正在用的 style 立刻重传纹理。
    function grainInfo() {
      var b = state.grainBytes;
      if (!b) { return null; }
      var min = 255, max = 0, sum = 0, n = 0;
      for (var i = 0; i < b.length; i += 4) {
        var v = b[i]; if (v < min) min = v; if (v > max) max = v; sum += v; n++;
      }
      return { key: state.grainKey, n: n, min: min, max: max, mean: +(sum / n).toFixed(2) };
    }
    function setGrainTileBytes(style, mono, bytes) {
      var key = (style || "fine_100") + "|" + (mono ? "m" : "c");
      state.grainBank[key] = (bytes instanceof Uint8Array) ? bytes : new Uint8Array(bytes);
      if (state.grainKey === key) {
        state.grainKey = "";
        ensureGrainTile({ grainStyle: style || "fine_100", grainMono: !!mono });
      }
    }
    function ensureGrainTile(opts) {      var mono = opts.grainMono === undefined ? true : !!opts.grainMono;
      var style = opts.grainStyle || "fine_100";
      var key = style + "|" + (mono ? "m" : "c");
      if (state.grainKey === key) { return; }
      state.grainKey = key;
      var rgba = state.grainBank[key] || buildGrainField512(style, !mono);
      state.grainBytes = rgba;
      gl.bindTexture(gl.TEXTURE_2D, texTile);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 512, 512, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    }

    function bindTex(prog, name, unit, tex) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(ul(prog, name), unit);
    }

    function runBlurPass(srcTex, dstFbo, radPx, gw, gh) {
      bindQuad(pBlur);
      gl.viewport(0, 0, gw, gh);
      gl.uniform1f(ul(pBlur, "uRadius"), Math.max(0.5, radPx));
      var tmp = state.fTmp;
      if (!tmp || tmp.w !== gw || tmp.h !== gh) {
        if (tmp) { gl.deleteFramebuffer(tmp.fb); gl.deleteTexture(tmp.tex); }
        state.fTmp = createFbo(gl, gw, gh, HDR);
        tmp = state.fTmp;
      }

      gl.bindFramebuffer(gl.FRAMEBUFFER, tmp.fb);
      bindTex(pBlur, "uTex", 0, srcTex);
      gl.uniform2f(ul(pBlur, "uDir"), 1 / gw, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      gl.bindFramebuffer(gl.FRAMEBUFFER, dstFbo.fb);
      bindTex(pBlur, "uTex", 0, tmp.tex);
      gl.uniform2f(ul(pBlur, "uDir"), 0, 1 / gh);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    function runGlowLayer(dstFbo, tint, knee, heW, radPx, midMode, srcTex, srcLinear, glowGain) {
      var gw = state.fGlowA.w, gh = state.fGlowA.h;
      bindQuad(pPrep);
      gl.bindFramebuffer(gl.FRAMEBUFFER, state.fGlowA.fb);
      gl.viewport(0, 0, gw, gh);
      bindTex(pPrep, "uGraded", 0, srcLinear ? texOrig : (srcTex || state.fGrade.tex));
      gl.uniform2f(ul(pPrep, "uTexel"), 1 / gw, 1 / gh);
      gl.uniform1f(ul(pPrep, "uKnee"), knee);
      gl.uniform1f(ul(pPrep, "uHaloEdge"), heW);
      gl.uniform1f(ul(pPrep, "uSrcLinear"), srcLinear ? 1.0 : 0.0);
      gl.uniform1f(ul(pPrep, "uGlowGain"), Math.max(0.01, Number(glowGain) || 1));
      gl.uniform3f(ul(pPrep, "uTint"), tint[0], tint[1], tint[2]);
      gl.uniform1f(ul(pPrep, "uModeMid"), midMode ? 1.0 : 0.0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      runBlurPass(state.fGlowA.tex, dstFbo, radPx, gw, gh);
    }

    // ★ R10：全幅降采样（1/4），clarity 低频 & 分块导出共用
    function runDown4(srcTex, dstFbo, sw, sh) {
      bindQuad(pDown);
      gl.bindFramebuffer(gl.FRAMEBUFFER, dstFbo.fb);
      gl.viewport(0, 0, dstFbo.w, dstFbo.h);
      bindTex(pDown, "uTex", 0, srcTex);
      gl.uniform2f(ul(pDown, "uSrcTexel"), 1 / sw, 1 / sh);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    // ★ R10-S1fix：可分离软最小值 → 暗通道雾度图（1/4 全幅，世界坐标，分块共享）
    function runDarkChannel(srcTex, qw, qh, radPx) {
      bindQuad(pMin);
      gl.viewport(0, 0, qw, qh);
      gl.uniform1f(ul(pMin, "uRadius"), Math.max(1, radPx));
      gl.bindFramebuffer(gl.FRAMEBUFFER, state.fDhz2.fb);
      bindTex(pMin, "uTex", 0, srcTex);
      gl.uniform2f(ul(pMin, "uDir"), 1 / qw, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, state.fDhz.fb);
      bindTex(pMin, "uTex", 0, state.fDhz2.tex);
      gl.uniform2f(ul(pMin, "uDir"), 0, 1 / qh);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      // 轻微模糊，避免 min 滤波的硬块边界变成雾斑块
      runBlurPass(state.fDhz.tex, state.fDhz2, 1.2, qw, qh);
    }

    // ★ R10-S2：把 4 层蒙版（线性/径向/画笔）烘成一张 RGBA 纹理（低分辨率软蒙版）
    // ★ R10-S2：把 ≤8 层蒙版「CPU 烘成两张低分辨率软蒙版纹理」——
    // 第 1 张 RGBA = 第 1–4 层，第 2 张 RGBA = 第 5–8 层（避开 WebGL1 16 vec4 的 uniform 下限）。
    // 全幅一次烘、shader 按世界坐标 gUv 取样 → 实时预览与 exportTiled 分块天然对齐。
    function ensureMaskTexture(opts, w, h) {
      state.dbgMask = (state.dbgMask || 0) + 1; state.dbgMaskLast = [w, h, !!opts.maskDraft, opts.masks ? opts.masks.length : 0];
      var masks = opts.masks || [];
      var sig;
      try { sig = JSON.stringify(masks); } catch (e) { sig = "unserializable"; }
      sig += "|" + w + "x" + h + (opts.maskDraft ? "|draft" : "|full");
      // ★ R11-S3：Worker 烘焙到达时，即使 maskSig 相同也必须换掉 CPU 兜底纹理。
      var mb = opts.maskBake;
      var canBake = !!(mb && mb.a && mb.b && typeof mb.a.subarray === "function" && typeof mb.b.subarray === "function" && mb.sigMasks === JSON.stringify(masks) && mb.draft === !!opts.maskDraft);
      if (state.maskSig === sig && state.maskData &&
          (!canBake || (state.maskBakeSig === mb.sigMasks && state.maskBakeDraft === !!opts.maskDraft))) { return; }
      // ★ R11-S2：主线程已用 mask-worker.js 烘好的 8 层权重，直接上传，跳过逐像素 CPU 循环。
      if (canBake) {
        state.dbgBake = (state.dbgBake || 0) + 1;
        state.dbgBakeLast = [mb.w, mb.h, !!opts.maskDraft];
        var mw0 = Math.max(32, Math.min(1536, Math.round(mb.w)));
        var mh0 = Math.max(32, Math.min(1536, Math.round(mb.h)));
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        gl.bindTexture(gl.TEXTURE_2D, texMask);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, mw0, mh0, 0, gl.RGBA, gl.UNSIGNED_BYTE, flipRows(mb.a, mw0, mh0));
        gl.bindTexture(gl.TEXTURE_2D, texMask2);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, mw0, mh0, 0, gl.RGBA, gl.UNSIGNED_BYTE, flipRows(mb.b, mw0, mh0));
        state.maskW = mw0; state.maskH = mh0;
        state.maskSig = sig; state.maskData = mb.a; state.maskDraft = !!opts.maskDraft;
        state.maskBakeSig = mb.sigMasks; state.maskBakeDraft = !!opts.maskDraft;
        return;
      }
      state.maskSig = sig;
      // ★ R10-S1fix2：蒙版纹理分辨率
      //   - 拖拽预览（opts.maskDraft）= 长边 256，松手回 512+ 细烘（选项 1 节流）
      //   - 常态按「长边 max(512, w/6) 上限 1536」烘，比原来的 w/8 上限 1024 更细，画笔斜边不再阶梯
      var longCap = opts.maskDraft ? 256 : Math.max(512, Math.min(1536, Math.round(Math.max(w, h) / 6)));
      var scale = longCap / Math.max(1, Math.max(w, h));
      var mw = Math.max(32, Math.min(longCap, Math.round(w * scale)));
      var mh = Math.max(32, Math.min(longCap, Math.round(h * scale)));
      var n = mw * mh;
      var bufA = new Uint8Array(n * 4), bufB = new Uint8Array(n * 4);
      function sstep(a, b2, x) { var t2 = Math.min(1, Math.max(0, (x - a) / (b2 - a || 1e-6))); return t2 * t2 * (3 - 2 * t2); }
      // 画笔：先用 canvas 径向渐变画软笔迹，再读回像素（低分辨率天然软边）
      var brushPix = new Array(8), i, hasBrush = false;
      for (i = 0; i < 8; i++) {
        var m = masks[i];
        if (m && m.type === "brush" && m.strokes && m.strokes.length) {
          hasBrush = true;
          var bc = document.createElement("canvas"); bc.width = mw; bc.height = mh;
          var bx = bc.getContext("2d", { willReadFrequently: true });
          bx.globalCompositeOperation = "lighten";
          for (var s3 = 0; s3 < m.strokes.length; s3++) {
            var st = m.strokes[s3];
            var cx = Math.round((Number(st.x) || 0) * mw), cy = Math.round((Number(st.y) || 0) * mh);
            var rr = Math.max(1, Math.round((Number(st.r) || 0.05) * Math.min(mw, mh)));
            var a0 = Math.min(1, Math.max(0, st.s === undefined ? 0.8 : Number(st.s)));
            var g = bx.createRadialGradient(cx, cy, 0, cx, cy, rr);
            g.addColorStop(0, "rgba(255,255,255," + a0 + ")");
            g.addColorStop(0.45, "rgba(255,255,255," + (a0 * 0.82) + ")");
            g.addColorStop(0.75, "rgba(255,255,255," + (a0 * 0.42) + ")");
            g.addColorStop(1, "rgba(255,255,255,0)");
            bx.fillStyle = g;
            bx.beginPath(); bx.arc(cx, cy, rr, 0, Math.PI * 2); bx.fill();
          }
          brushPix[i] = bx.getImageData(0, 0, mw, mh).data;
        }
      }
      // 逐像素求 8 层权重（图像坐标 y 向下）—— 只存 0..1 纯几何权重，叠加强度交给 shader 的 uMkStr
      for (var y = 0; y < mh; y++) {
        var py = (y + 0.5) / mh;
        for (var x = 0; x < mw; x++) {
          var px = (x + 0.5) / mw;
          var o4 = (y * mw + x) * 4;
          for (i = 0; i < 8; i++) {
            var mk = masks[i];
            var wgt = 0;
            if (mk && mk.on !== false) {
              var g2 = mk.geo || mk;
              if (mk.type === "linear") {
                var ang = (Number(g2.angle) || 0) * Math.PI / 180;
                var soft = Math.max(0.002, Number(g2.soft) || 0.18);
                var t2 = ((px - (Number(g2.x) || 0.5)) * Math.cos(ang) + (py - (Number(g2.y) || 0.5)) * Math.sin(ang)) / soft + 0.5;
                wgt = sstep(0, 1, Math.min(1, Math.max(0, t2)));
              } else if (mk.type === "radial") {
                var rx = Math.max(0.002, Number(g2.rx) || 0.35), ry = Math.max(0.002, Number(g2.ry) || 0.35);
                var dx = (px - (Number(g2.x) || 0.5)) / rx, dy = (py - (Number(g2.y) || 0.5)) / ry;
                var d = Math.sqrt(dx * dx + dy * dy);
                // ★ 坑：Number(x) === undefined 永远 false（Number(undefined) 是 NaN），这里必须直接比 undefined
                var fe = Math.min(0.95, Math.max(0, g2.feather === undefined ? 0.5 : Number(g2.feather)));
                wgt = 1 - sstep(1 - fe, 1, d);
              } else if (mk.type === "brush") {
                // ★ 坑：画布上笔迹是「白色 + alpha 渐变」，取红通道会得到 255/0 硬边（斜边阶梯的真凶）；
                // 权重必须取 alpha 通道才是真实覆盖度。
                wgt = brushPix[i] ? brushPix[i][o4 + 3] / 255 : 0;
              }
              if (mk.invert) { wgt = 1 - wgt; }
            }
            var val = Math.round(Math.min(1, Math.max(0, wgt)) * 255);
            if (i < 4) { bufA[o4 + i] = val; } else { bufB[o4 + (i - 4)] = val; }
          }
        }
      }
      // 画笔：3×3 轻羽化（1,2,1 分离），专治低分辨率笔迹的斜边阶梯
      if (hasBrush) {
        function blurBuf(src) {
          var tmp = new Uint8Array(src.length);
          for (var yy = 0; yy < mh; yy++) {
            for (var xx = 0; xx < mw; xx++) {
              var o = (yy * mw + xx) * 4;
              var l = xx > 0 ? o - 4 : o, r2 = xx < mw - 1 ? o + 4 : o;
              for (var c = 0; c < 4; c++) { tmp[o + c] = (src[l + c] + 2 * src[o + c] + src[r2 + c]) >> 2; }
            }
          }
          for (var yy2 = 0; yy2 < mh; yy2++) {
            for (var xx2 = 0; xx2 < mw; xx2++) {
              var o2 = (yy2 * mw + xx2) * 4;
              var u = yy2 > 0 ? o2 - mw * 4 : o2, dn = yy2 < mh - 1 ? o2 + mw * 4 : o2;
              for (var c2 = 0; c2 < 4; c2++) { src[o2 + c2] = (tmp[u + c2] + 2 * tmp[o2 + c2] + tmp[dn + c2]) >> 2; }
            }
          }
          return src;
        }
        blurBuf(bufA); blurBuf(bufB);
      }
      // ★ 坑：canvas 直传 texImage2D 在本机 ANGLE 上会得到全黑纹理（蒙版权重恒 0，实测）。
      // 改成手动翻行（WebGL v=0 在图底）+ Uint8Array 裸传，绕开 UNPACK_FLIP_Y 的 canvas 路径。
      function flipRows(src, w0, h0) {
        var ww = w0 || mw, hh = h0 || mh;
        var out = new Uint8Array(src.length), rowB = ww * 4;
        for (var yy = 0; yy < hh; yy++) { out.set(src.subarray((hh - 1 - yy) * rowB, (hh - yy) * rowB), yy * rowB); }
        return out;
      }
      // ★ 显式复位像素存储状态：前面 setImage 可能留下 FLIP_Y/ALIGNMENT，不重置会串味
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.bindTexture(gl.TEXTURE_2D, texMask);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, mw, mh, 0, gl.RGBA, gl.UNSIGNED_BYTE, flipRows(bufA));
      gl.bindTexture(gl.TEXTURE_2D, texMask2);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, mw, mh, 0, gl.RGBA, gl.UNSIGNED_BYTE, flipRows(bufB));
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      state.maskW = mw; state.maskH = mh;
      state.maskData = bufA;
      state.maskDraft = !!opts.maskDraft;
    }
    function setLocalUniforms(opts, win, off) {
      var dhz = Math.max(0, Math.min(100, Number(opts.dehaze) || 0));
      gl.uniform4f(ul(pLocal, "uUvWin"), win[0], win[1], win[2], win[3]);
      // ★ R10-S1fix2：第 5–8 层那段（off=4）绝不能再跑一次去雾，否则同一张图去两次
      gl.uniform1f(ul(pLocal, "uDhzOn"), 0.0);   // ★ 去雾已挪到 FS_GRADE，这里关掉避免双跑
      gl.uniform1f(ul(pLocal, "uHdr"), HDR ? 1.0 : 0.0);
      gl.uniform1f(ul(pLocal, "uDhzK"), clamp(dhz / 100 * 0.92, 0, 1));
      gl.uniform1f(ul(pLocal, "uDhzW"), 0.85);
      gl.uniform1f(ul(pLocal, "uDhzA"), 0.98);
      var masks = opts.masks || []; off = off || 0;
      var on = new Float32Array(4), strg = new Float32Array(4), A = new Float32Array(16), B = new Float32Array(16);
      for (var i = 0; i < 4; i++) {
        var m = masks[off + i];
        if (!m || m.on === false) { continue; }
        on[i] = 1;
        strg[i] = m.strength === undefined ? 1 : clamp(Number(m.strength) / 100, 0, 1);
        var ad = m.adj || {};
        A[i * 4] = clamp(Number(ad.ev) || 0, -5, 5);
        A[i * 4 + 1] = clamp((Number(ad.contrast) || 0) / 100, -1, 1);
        A[i * 4 + 2] = clamp((Number(ad.sat) || 0) / 100, -1, 1);
        A[i * 4 + 3] = clamp((Number(ad.temp) || 0) / 100, -1, 1);
        B[i * 4] = clamp((Number(ad.tint) || 0) / 100, -1, 1);
        B[i * 4 + 1] = clamp((Number(ad.hi) || 0) / 100, -1, 1);
        B[i * 4 + 2] = clamp((Number(ad.sh) || 0) / 100, -1, 1);
        B[i * 4 + 3] = clamp((Number(ad.clar) || 0) / 100, -1, 1);
      }
      gl.uniform1fv(ul(pLocal, "uMkOn[0]"), on);
      gl.uniform1fv(ul(pLocal, "uMkStr[0]"), strg);
      gl.uniform4fv(ul(pLocal, "uMkA[0]"), A);
      gl.uniform4fv(ul(pLocal, "uMkB[0]"), B);
    }

    function drawLocal(opts, srcTex, win, dstFbo, vw, vh, off) {
      off = off || 0;
      bindQuad(pLocal);
      gl.bindFramebuffer(gl.FRAMEBUFFER, dstFbo.fb);
      gl.viewport(0, 0, vw, vh);
      bindTex(pLocal, "uBase", 0, srcTex);
      bindTex(pLocal, "uMaskTex", 1, off >= 4 ? texMask2 : texMask);
      bindTex(pLocal, "uQ", 2, state.fQ.tex);
      bindTex(pLocal, "uQLow", 3, state.fQLow.tex);
      bindTex(pLocal, "uDhzTex", 4, state.fDhz2.tex);
      setLocalUniforms(opts, win, off);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    function needsLocal(opts) {
      return !!(opts.masks && opts.masks.length > 0);
    }

    // ---- 参数装配（预览与分块导出共用同一套 uniform 语义）----
    var _locCache = new Map();
    function ul(prog, name) {
      // ★ R9 坑：uniform location 是「按 program」的，缓存必须按 program 分表，
      // 否则同名 uniform（uUvWin / uRes）在不同 program 间串号，后续 uniform 全部静默丢失。
      var m = _locCache.get(prog);
      if (!m) { m = {}; _locCache.set(prog, m); }
      if (m[name] === undefined) { m[name] = gl.getUniformLocation(prog, name); }
      return m[name];
    }

    function setGradeUniforms(opts, P, win, srcTile) {
      gl.uniform1f(ul(pGrade, "uSrcTile"), srcTile ? 1.0 : 0.0);
      // ★ 坑：buildTables 的 P 里字段叫 saturation / vibrance，P.sat、P.vib 都是 undefined → NaN uniform → 滑杆白拖
      var sSat = Number((P && P.saturation !== undefined ? P.saturation : null) !== null ? P.saturation : (opts.saturation || 0)) || 0;
      var satGain = Math.max(0.02, sSat > 0 ? (1 + sSat / 100 * 1.6) : (1 + sSat / 100));
      var BW_F = { none: [0.30, 0.59, 0.11], yellow: [0.46, 0.48, 0.06], orange: [0.60, 0.36, 0.04], red: [0.76, 0.22, 0.02], green: [0.18, 0.72, 0.10] };
      var BW_S = { neutral: [0, 0, 0], warm: [8, 4, -6], selenium: [5, -2, 6], cool: [-4, 1, 7] };
      var drW = BW_F[String(opts.bwFilter || "none")] || BW_F.none;
      var drSh = BW_S[String(opts.bwTone || "neutral")] || BW_S.neutral;

      gl.uniform1f(ul(pGrade, "uLut1Size"), state.lut1Size);
      gl.uniform1f(ul(pGrade, "uHasLut1"), state.hasLut1 ? 1.0 : 0.0);
      gl.uniform1f(ul(pGrade, "uLut2Size"), state.lut2Size);
      gl.uniform1f(ul(pGrade, "uHasLut2"), (state.hasLut2 && opts.dualEnabled) ? 1.0 : 0.0);
      gl.uniform1f(ul(pGrade, "uLutOpacity"), clamp(Number(opts.lutOpacity === undefined ? 100 : opts.lutOpacity) / 100, 0, 1));
      gl.uniform1f(ul(pGrade, "uDualMix"), clamp(Number(opts.dualMix === undefined ? 0.5 : opts.dualMix), 0, 1));
      gl.uniform1f(ul(pGrade, "uDualSplit"), opts.dualMode === "split" ? 1.0 : 0.0);
      gl.uniform1f(ul(pGrade, "uChromatic"), clamp(Number(opts.chromatic) || 0, 0, 100) / 100);
      gl.uniform1f(ul(pGrade, "uSatGain"), satGain);
      gl.uniform1f(ul(pGrade, "uVib"), (Number((P && P.vibrance !== undefined ? P.vibrance : opts.vibrance) || 0)) / 100);
      gl.uniform1f(ul(pGrade, "uChrome"), clamp(Number(opts.colorChrome) || 0, 0, 100) / 100);
      gl.uniform1f(ul(pGrade, "uHiDesat"), clamp(Number(opts.hiDesat) || 0, 0, 100) / 100);
      gl.uniform1f(ul(pGrade, "uDrOn"), opts.useDarkroom ? 1.0 : 0.0);
      gl.uniform3f(ul(pGrade, "uDrW"), drW[0], drW[1], drW[2]);
      gl.uniform1f(ul(pGrade, "uDrGrade"), (Number(opts.bwGrade) || 0) / 50);
      gl.uniform3f(ul(pGrade, "uDrShift"), drSh[0], drSh[1], drSh[2]);
      gl.uniform1f(ul(pGrade, "uSpOn"), opts.useSplit ? 1.0 : 0.0);
      gl.uniform4f(ul(pGrade, "uSplitCRBY"),
        clamp(Number(opts.shdCR) || 0, -100, 100),
        clamp(Number(opts.shdBY) || 0, -100, 100),
        clamp(Number(opts.hiCR) || 0, -100, 100),
        clamp(Number(opts.hiBY) || 0, -100, 100));
      gl.uniform1f(ul(pGrade, "uSplitAmt"), clamp(Number(opts.splitAmt) || 0, 0, 100) / 100);
      // ★ R11-S6：相机三原色校准 + 阴影偏色；所有值归一到 -1..1，任一非零才开矩阵。
      var camRH = clamp(Number(opts.camRH) || 0, -100, 100) / 100;
      var camRS = clamp(Number(opts.camRS) || 0, -100, 100) / 100;
      var camGH = clamp(Number(opts.camGH) || 0, -100, 100) / 100;
      var camGS = clamp(Number(opts.camGS) || 0, -100, 100) / 100;
      var camBH = clamp(Number(opts.camBH) || 0, -100, 100) / 100;
      var camBS = clamp(Number(opts.camBS) || 0, -100, 100) / 100;
      var shTint = clamp(Number(opts.shTint) || 0, -100, 100) / 100;
      gl.uniform1f(ul(pGrade, "uCamOn"), (Math.abs(camRH) + Math.abs(camRS) + Math.abs(camGH) + Math.abs(camGS) + Math.abs(camBH) + Math.abs(camBS) + Math.abs(shTint)) > 0.001 ? 1.0 : 0.0);
      gl.uniform3f(ul(pGrade, "uCamR"), camRH, camRS, 0);
      gl.uniform3f(ul(pGrade, "uCamG"), camGH, camGS, 0);
      gl.uniform3f(ul(pGrade, "uCamB"), camBH, camBS, 0);
      gl.uniform1f(ul(pGrade, "uShTint"), shTint);
      gl.uniform1f(ul(pGrade, "uEmulSoft"), 0);
      gl.uniform4f(ul(pGrade, "uUvWin"), win[0], win[1], win[2], win[3]);
      gl.uniform2f(ul(pGrade, "uWorld"), state.imgW, state.imgH);
      // ★ R9-S3：线性工作流 + 16F 开关
      var linMode = Number(opts.linearMode) || 0;
      var linEv = Number(opts.exposure) || 0;
      gl.uniform1f(ul(pGrade, "uLinMode"), linMode > 1.5 ? 2.0 : (linMode > 0.5 ? 1.0 : 0.0));
      gl.uniform1f(ul(pGrade, "uSrcLinear"), state.srcLinear ? 1.0 : 0.0);
      gl.uniform1f(ul(pGrade, "uLinGain"), (state.srcLinear ? 0.85 : (linMode > 0.5 ? 1.0 : 0.0)) * Math.pow(2, linEv));
      gl.uniform1f(ul(pGrade, "uLinKnee"), clamp(Number(opts.linKnee === undefined ? 0.82 : opts.linKnee), 0.3, 1.2));
      gl.uniform1f(ul(pGrade, "uHdr"), HDR ? 1.0 : 0.0);
      gl.uniform1f(ul(pGrade, "uCineS"), clamp((Number(opts.cineS) || 0) / 100, 0, 1));
      // ★ R11-S4 两段式化学冲洗
      gl.uniform1f(ul(pGrade, "uPush"), clamp(Number(opts.pushPull) || 0, -2, 2));
      gl.uniform1f(ul(pGrade, "uBaseFog"), clamp((Number(opts.baseFog) || 0) / 100, 0, 1));
      var paper = String(opts.printPaper || "none");
      gl.uniform1f(ul(pGrade, "uPrintMode"), paper === "2383" ? 1.0 : paper === "endura" ? 2.0 : paper === "fuji" ? 3.0 : paper === "bw" ? 4.0 : 0.0);
      gl.uniform1f(ul(pGrade, "uPrintAmt"), clamp((Number(opts.printAmt) || 0) / 100, 0, 1));
      gl.uniform1f(ul(pGrade, "uDye"), clamp((Number(opts.dyeDensity) || 0) / 100, 0, 1));
      // ★ R11-Pre：细节 uniform（世界坐标 1/宽高 + 锐化/降噪量）
      gl.uniform2f(ul(pGrade, "uTexel"), 1 / Math.max(1, state.imgW || w), 1 / Math.max(1, state.imgH || h));
      gl.uniform1f(ul(pGrade, "uSharpA"), clamp((Number(opts.sharpAmt) || 0) / 100, 0, 1.5));
      gl.uniform1f(ul(pGrade, "uSharpR"), clamp(Number(opts.sharpRadius) || 1, 0.4, 6));
      gl.uniform1f(ul(pGrade, "uSharpM"), clamp((Number(opts.sharpMask) || 0) / 100, 0, 1));
      gl.uniform1f(ul(pGrade, "uNrL"), clamp((Number(opts.nrLuma) || 0) / 100, 0, 1));
      gl.uniform1f(ul(pGrade, "uNrC"), clamp((Number(opts.nrChroma) || 0) / 100, 0, 1));
      gl.uniform1f(ul(pGrade, "uDehK"), clamp((Number(opts.dehaze) || 0) / 100, 0, 1));
      gl.uniform1f(ul(pGrade, "uWarpOn"), state.warpOn ? 1.0 : 0.0);
      gl.uniform1f(ul(pGrade, "uWarpRange"), state.warpRange);

      // ★ R10-S1：曲线 / 8 色相带 HSL / 三向色轮 / 去朦胧
      gl.uniform1f(ul(pGrade, "uHasCurve"), state.hasCurve ? 1.0 : 0.0);
      var hArr = opts.hsl, hBuf = new Float32Array(24), hOn = 0;
      if (hArr && hArr.length >= 8) {
        for (var hi2 = 0; hi2 < 8; hi2++) {
          var e = hArr[hi2] || {};
          var hv = Number(e.h || e.hue) || 0, sv = Number(e.s || e.sat) || 0, lv = Number(e.l || e.lum) || 0;
          hBuf[hi2 * 3] = hv; hBuf[hi2 * 3 + 1] = sv; hBuf[hi2 * 3 + 2] = lv;
          if (hv || sv || lv) { hOn = 1; }
        }
      }
      gl.uniform3fv(ul(pGrade, "uHsl[0]"), hBuf);
      gl.uniform1f(ul(pGrade, "uHslOn"), hOn);
      var WH = opts.wheels || {}, wS = WH.sh || WH.shadows || {}, wM = WH.mid || WH.midtones || {}, wH = WH.hi || WH.highlights || {};
      function whV(o) { return [Number(o.h || o.hue) || 0, (Number(o.s || o.sat) || 0) / 100, (Number(o.l || o.lum) || 0) / 100]; }
      var ws3 = whV(wS), wm3 = whV(wM), wh3 = whV(wH);
      gl.uniform4f(ul(pGrade, "uWhS"), ws3[0], ws3[1], ws3[2], 0);
      gl.uniform4f(ul(pGrade, "uWhM"), wm3[0], wm3[1], wm3[2], 0);
      gl.uniform4f(ul(pGrade, "uWhH"), wh3[0], wh3[1], wh3[2], 0);
      gl.uniform1f(ul(pGrade, "uWhBal"), clamp((Number(WH.bal) || 0) / 100, -1, 1));
    }

    function setCompUniforms(opts, w, h, win, splitVal, showOrig) {
      var cropScale = { "135": 1.15, "120": 0.82, "4x5": 0.58 }[opts.crop || "135"] || 1.15;
      var gcell = Math.max(0.8, Math.max(w, h) * 0.00038) * cropScale * (Number(opts.grainScale) || 1.0);
      var leakAmt = opts.bw ? 0 : clamp(Number(opts.leak) || 0, 0, 100) / 100 * 0.95;
      var lrgb = opts.leakRGB || [255, 90, 40];
      var seed = Number(opts.seed) || 4821;
      var sv = seedToVec4(seed);
      var clar = Number(opts.clarity) || 0;

      gl.uniform2f(ul(pComp, "uRes"), w, h);
      gl.uniform2f(ul(pComp, "uWorld"), w, h);
      gl.uniform4f(ul(pComp, "uUvWin"), win[0], win[1], win[2], win[3]);
      gl.uniform1f(ul(pComp, "uClarK"), (clar / 100) * 1.6);
      gl.uniform1f(ul(pComp, "uHalInAmt"), clamp(Number(opts.halation) || 0, 0, 100) / 100 * 0.69);
      gl.uniform1f(ul(pComp, "uHalOutAmt"), clamp(Number(opts.halation) || 0, 0, 100) / 100 * 0.50);
      gl.uniform1f(ul(pComp, "uDifAmt"), clamp(Number(opts.diffusion) || 0, 0, 100) / 100 * 0.30);
      gl.uniform1f(ul(pComp, "uSoftAmt"), clamp(Number(opts.emulsionSoft) || 0, 0, 100) / 100);
      // ★ R11-S2：0..100 原始颗粒强度（与 filmCanvas `noiseAmp = grain*1.5` 同尺度）；
      //   旧版这里误写成 0..1，grain=12 时实际只有 ±0.2 灰阶，几乎看不见。
      gl.uniform1f(ul(pComp, "uGrainAmt"), clamp(Number(opts.grain) || 0, 0, 100));
      gl.uniform1f(ul(pComp, "uGrainCell"), gcell);
      gl.uniform1f(ul(pComp, "uGrainEnv"), opts.grainEnvelope === false ? 0.0 : 1.0);
      gl.uniform1f(ul(pComp, "uGrainMonoGain"), 1.0);
      gl.uniform1f(ul(pComp, "uLeakAmt"), leakAmt);
      gl.uniform1f(ul(pComp, "uLeakStyle"), Number(opts.leakStyle) || 0);
      gl.uniform3f(ul(pComp, "uLeakRGB"), lrgb[0] / 255, lrgb[1] / 255, lrgb[2] / 255);
      gl.uniform2f(ul(pComp, "uLeakPos"), clamp(Number(opts.leakX) || 0.82, 0.05, 0.95), clamp(Number(opts.leakY) || 0.28, 0.05, 0.95));
      gl.uniform1f(ul(pComp, "uLeakRad"), clamp(Number(opts.leakR) || 0.55, 0.2, 0.9));
      gl.uniform1f(ul(pComp, "uLeakAng"), Number(opts.leakAng) || 0);
      gl.uniform1f(ul(pComp, "uDustAmt"), clamp(Number(opts.dust) || 0, 0, 100) / 100);
      gl.uniform1f(ul(pComp, "uVigAmt"), clamp(Number(opts.vignette) || 0, 0, 100) / 100);
      gl.uniform1f(ul(pComp, "uVigR"), clamp(Number(opts.vigRadius) || 0.46, 0.28, 0.62));
      gl.uniform1f(ul(pComp, "uVigF"), clamp(Number(opts.vigFeather) || 0.18, 0.04, 0.36));
      gl.uniform1f(ul(pComp, "uVigRnd"), clamp(Number(opts.vigRound) || 0, 0, 100) / 100);
      gl.uniform2f(ul(pComp, "uVigC"), Number(opts.vigCenterX) || 0.5, Number(opts.vigCenterY) || 0.5);
      gl.uniform1f(ul(pComp, "uVigBurn"), opts.vigBurn ? 1.0 : 0.0);
      gl.uniform1f(ul(pComp, "uMist"), clamp((Number(opts.blackMist) || 0) / 100, 0, 1));
      gl.uniform1f(ul(pComp, "uOptVig"), clamp((Number(opts.optVig) || 0) / 100, 0, 1));
      gl.uniform1f(ul(pComp, "uSeed"), (seed % 997) + sv[0]);
      gl.uniform4f(ul(pComp, "uSeedVec"), sv[0], sv[1], sv[2], sv[3]);
      gl.uniform1f(ul(pComp, "uSplit"), splitVal === undefined ? -1.0 : Number(splitVal));
      gl.uniform1f(ul(pComp, "uShowOrig"), showOrig ? 1.0 : 0.0);
      gl.uniform1f(ul(pComp, "uStrength"), clamp(Number(opts.strength === undefined ? 100 : opts.strength) / 100, 0, 1));
      gl.uniform1f(ul(pComp, "uHdr"), HDR ? 1.0 : 0.0);
      return clar;
    }

    // ★ R11-S2：三角网变形 Pass。先铺全图底，再把 FaceMesh 三角形按顶点位移画上去。
    function drawMeshPass(srcTex, win, dstFbo, vw, vh) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, dstFbo.fb);
      gl.viewport(0, 0, vw, vh);
      gl.disable(gl.BLEND);
      bindQuad(pCopy);
      bindTex(pCopy, "uTex", 0, srcTex);
      // ★ 分块底图 1:1 拷贝用 NEAREST，避免 LINEAR 在 1px 网格/星点上
      //   因 tile 尺寸不同产生浮点采样漂移（50MP 分块 maxDiff 会冒到 242）。
      gl.bindTexture(gl.TEXTURE_2D, srcTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.uniform4f(ul(pCopy, "uUvWin"), win[0], win[1], win[2], win[3]);
      gl.uniform2f(ul(pCopy, "uWorld"), state.imgW, state.imgH);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      if (!meshCount || !meshData) { return; }
      gl.useProgram(pMesh);
      gl.bindBuffer(gl.ARRAY_BUFFER, meshBuf);
      var locPos = gl.getAttribLocation(pMesh, "aPos"), locTgt = gl.getAttribLocation(pMesh, "aTarget");
      gl.enableVertexAttribArray(locPos);
      gl.enableVertexAttribArray(locTgt);
      gl.vertexAttribPointer(locPos, 2, gl.FLOAT, false, 16, 0);
      gl.vertexAttribPointer(locTgt, 2, gl.FLOAT, false, 16, 8);
      bindTex(pMesh, "uTex", 0, srcTex);
      gl.uniform4f(ul(pMesh, "uUvWin"), win[0], win[1], win[2], win[3]);
      gl.uniform2f(ul(pMesh, "uWorld"), state.imgW, state.imgH);
      gl.drawArrays(gl.TRIANGLES, 0, meshCount);
      gl.disableVertexAttribArray(locTgt);
    }

    // ★ R11-S2：低频匀肤色 + 高频毛孔回补；只作用在皮肤遮罩内。
    function drawSkinPass(srcTex, lowTex, win, dstFbo, vw, vh) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, dstFbo.fb);
      gl.viewport(0, 0, vw, vh);
      bindQuad(pSkin);
      bindTex(pSkin, "uGrade", 0, srcTex);
      bindTex(pSkin, "uLow", 1, lowTex);
      bindTex(pSkin, "uSkinTex", 2, texSkin);
      gl.uniform4f(ul(pSkin, "uUvWin"), win[0], win[1], win[2], win[3]);
      gl.uniform1f(ul(pSkin, "uSkinAmt"), state.skinAmt);
      gl.uniform1f(ul(pSkin, "uSkinDetail"), state.skinDetail);
      gl.uniform1f(ul(pSkin, "uHdr"), HDR ? 1.0 : 0.0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    function drawGrade(opts, P, win, dstFbo, vw, vh, srcTex, srcTile) {
      bindQuad(pGrade);
      gl.bindFramebuffer(gl.FRAMEBUFFER, dstFbo);
      gl.viewport(0, 0, vw, vh);
      bindTex(pGrade, "uImage", 0, srcTex || texOrig);
      bindTex(pGrade, "uWbTex", 1, texWb);
      bindTex(pGrade, "uPostTex", 2, texPost);
      bindTex(pGrade, "uLut1", 3, texLut1);
      bindTex(pGrade, "uLut2", 4, texLut2);
      bindTex(pGrade, "uCurveTex", 5, texCurve);
      bindTex(pGrade, "uWarpTex", 6, texWarp);
      setGradeUniforms(opts, P, win, srcTile);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    function drawComp(opts, w, h, win, dstFbo, vw, vh, splitVal, showOrig, srcGradeTex) {
      bindQuad(pComp);
      gl.bindFramebuffer(gl.FRAMEBUFFER, dstFbo);
      gl.viewport(0, 0, vw, vh);
      bindTex(pComp, "uOrig", 0, texOrig);
      bindTex(pComp, "uGraded", 1, srcGradeTex);
      bindTex(pComp, "uHalIn", 2, state.fHalIn.tex);
      bindTex(pComp, "uHalOut", 3, state.fHalOut.tex);
      bindTex(pComp, "uDifTex", 4, state.fDif.tex);
      bindTex(pComp, "uSoftTex", 8, state.fSoftLow.tex);
      bindTex(pComp, "uTileTex", 5, texTile);
      bindTex(pComp, "uQ", 6, state.fQ.tex);
      bindTex(pComp, "uQLow", 7, state.fQLow.tex);
      setCompUniforms(opts, w, h, win, splitVal, showOrig);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    function clarityBuffers(w, h) {
      var qw = state.fQ.w, qh = state.fQ.h;
      runDown4(state.fGrade.tex, state.fQ, w, h);
      var radQ = Math.max(1, Math.round(Math.max(w, h) * 0.012 / 4));
      runBlurPass(state.fQ.tex, state.fQLow, radQ, qw, qh);
    }

    function render(width, height, opts, splitVal, showOrig) {
      opts = opts || {};
      state.dbgRender = (state.dbgRender || 0) + 1;
      state.dbgRenderLast = [width, height, !!opts.maskDraft];
      if (!state.imgW) { return; }
      if (state.lost) { return; }
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width; canvas.height = height;
      }
      ensureFbos(width, height);
      var P = uploadCurves(opts);
      var grainAmt = clamp(Number(opts.grain) || 0, 0, 100) / 100;
      if (grainAmt > 0.001) { ensureGrainTile(opts); }
      setSkinParams(opts.skinOn, (Number(opts.skinAmt) || 0) / 100, (Number(opts.skinDetail === undefined ? 55 : opts.skinDetail)) / 100);

      // Pass 0 -> 三角网变形（在调色/LUT 之前；边界锚点零位移）
      var srcOrig = texOrig;
      if (state.meshOn && meshCount && meshData) {
        drawMeshPass(texOrig, [0, 0, 1, 1], state.fMesh, width, height);
        srcOrig = state.fMesh.tex;
      }

      // Pass 1 -> fGrade（全幅）
      drawGrade(opts, P, [0, 0, 1, 1], state.fGrade.fb, width, height, srcOrig);


      // Pass 1b -> clarity 1/4 缓冲（仅 clarity≠0 时才算）
      var clar = Number(opts.clarity) || 0;
      if (clar) { clarityBuffers(width, height); }

      // Pass 2 & 3 -> Halation + Diffusion
      var hal = clamp(Number(opts.halation) || 0, 0, 100) / 100;
      var dif = clamp(Number(opts.diffusion) || 0, 0, 100) / 100;
      var hr = Number(opts.halRadius) || 40;
      var heW = clamp(Number(opts.haloEdge === undefined ? 100 : opts.haloEdge), 0, 100) / 100;
      var halThr = clamp(Number(opts.halThr) || 0, 0, 100);
      var knee = (halThr > 0.5 ? (150 + halThr * 0.96) : (Number(opts.knee) > 0 ? clamp(Number(opts.knee), 120, 246) : clamp(state.p95Lum || 200, 120, 246))) / 255;
      // ★ R11-S6：光晕色偏 -100 更橙 / 0 保持旧版橙红 / +100 深红
      var halHue = clamp(Number(opts.halHue) || 0, -100, 100) / 100;
      function halTint(base, warm, deep, t) {
        return t < 0
          ? [base[0] + (warm[0] - base[0]) * (-t), base[1] + (warm[1] - base[1]) * (-t), base[2] + (warm[2] - base[2]) * (-t)]
          : [base[0] + (deep[0] - base[0]) * t, base[1] + (deep[1] - base[1]) * t, base[2] + (deep[2] - base[2]) * t];
      }
      var tintIn = opts.bw ? [1, 236 / 255, 222 / 255] : halTint([1, 36 / 255, 10 / 255], [1, 138 / 255, 42 / 255], [0.84, 6 / 255, 26 / 255], halHue);
      var tintOut = opts.bw ? [1, 246 / 255, 236 / 255] : halTint([1, 148 / 255, 56 / 255], [1, 196 / 255, 86 / 255], [0.92, 8 / 255, 30 / 255], halHue);
      var glowGain = state.srcLinear ? 0.85 * Math.pow(2, Number(opts.exposure) || 0) : 1;

      if (hal > 0.001) {
        var gmin = state.fGlowA ? Math.min(state.fGlowA.w, state.fGlowA.h) : Math.round(Math.min(width, height) / 4);
        var rIn = Math.max(1, Math.round((hr / 100) * gmin * 0.12));
        var rOut = Math.max(2, Math.round((hr / 100) * gmin * 0.42));
        runGlowLayer(state.fHalIn, tintIn, knee, heW, rIn, false, state.fGrade.tex, state.srcLinear, glowGain);
        runGlowLayer(state.fHalOut, tintOut, knee, heW, rOut, false, state.fGrade.tex, state.srcLinear, glowGain);
      }
      if (dif > 0.001 || (Number(opts.blackMist) || 0) > 0.001) {
        var rDif = Math.max(1, (12 / 100) * Math.max(width, height) * 0.0045 / 4);
        runGlowLayer(state.fDif, [1, 250 / 255, 242 / 255], knee, 0, rDif, true, state.fGrade.tex, state.srcLinear, glowGain);
      }

      // Pass 4 -> 最终输出到默认屏缓冲
      var srcGrade = state.fGrade.tex;
      if (needsLocal(opts)) {
        var qw0 = state.fQ.w, qh0 = state.fQ.h;
        if (!clar) {
          runDown4(state.fGrade.tex, state.fQ, width, height);
          runBlurPass(state.fQ.tex, state.fQLow, 0.5, qw0, qh0);
        }
        if ((Number(opts.dehaze) || 0) > 0.5) {
          runDarkChannel(state.fQ.tex, qw0, qh0, Math.max(1, Math.round(Math.min(qw0, qh0) * 0.02)));
        }
        if (opts.masks && opts.masks.length) { ensureMaskTexture(opts, width, height); }
        drawLocal(opts, state.fGrade.tex, [0, 0, 1, 1], state.fMaskOut, width, height, 0);
        srcGrade = state.fMaskOut.tex;
        state.localStages = 1;
        if (opts.masks && opts.masks.length > 4) {
          drawLocal(opts, srcGrade, [0, 0, 1, 1], state.fMaskOut2, width, height, 4);
          srcGrade = state.fMaskOut2.tex;
          state.localStages = 2;
        }
      }
      // Pass 4b -> GPU 保真磨皮（在局部层之后、颗粒/合成之前）
      if (state.skinOn && state.skinAmt > 0.001 && state.skinMask) {
        if (!clar && !needsLocal(opts)) {
          runDown4(srcGrade, state.fQ, width, height);
          runBlurPass(state.fQ.tex, state.fQLow, 0.5, state.fQ.w, state.fQ.h);
        }
        drawSkinPass(srcGrade, state.fQLow.tex, [0, 0, 1, 1], state.fSkin, width, height);
        srcGrade = state.fSkin.tex;
        state.skinStages = 1;
      }
      // ★ R11-S6 乳剂柔化：从「最终调色层」做全幅低频底图，颗粒在 FS_COMP 里最后叠。
      var emul = clamp(Number(opts.emulsionSoft) || 0, 0, 100) / 100;
      if (emul > 0.001) {
        runDown4(srcGrade, state.fSoft, width, height);
        runBlurPass(state.fSoft.tex, state.fSoftLow, 0.8, state.fSoft.w, state.fSoft.h);
      }
      drawComp(opts, width, height, [0, 0, 1, 1], null, width, height, splitVal, showOrig, srcGrade);
    }

    /**
     * ★ R9：分块 Tiled 导出（20MP–50MP 不爆显存）。
     * 全幅相关效果（光晕/柔焦/暗角/漏光/颗粒/clarity）按世界坐标一次算好低频底图，
     * 再把 grade+comp 逐块渲染进 tile FBO、readPixels 回读拼成一张 canvas。
     */
    function prepareTiled(w, h, opts, tileMax) {
      opts = opts || {};
      if (!state.imgW) { return null; }
      if (state.lost) { throw new Error("WebGL context lost"); }
      var t0 = (typeof performance !== "undefined" ? performance.now() : Date.now());
      var maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);
      var tile = Math.max(256, Math.min(Number(tileMax) || 2048, Math.min(maxTex, 4096)));

      var qw = Math.max(8, Math.round(w / 4)), qh = Math.max(8, Math.round(h / 4));
      var hw2 = Math.max(16, Math.round(w / 2)), hh2 = Math.max(16, Math.round(h / 2));
      function chk2(key, tw2, th2, hdr2) {
        if (state[key] && state[key].w === tw2 && state[key].h === th2 && state[key].hdr === !!hdr2) { return; }
        if (state[key]) { gl.deleteFramebuffer(state[key].fb); gl.deleteTexture(state[key].tex); }
        state[key] = createFbo(gl, tw2, th2, !!hdr2);
      }
      chk2("fQ", qw, qh, HDR);
      chk2("fQLow", qw, qh, HDR);
      chk2("fGlowA", qw, qh, HDR);
      chk2("fGlowB", qw, qh, HDR);
      chk2("fHalIn", qw, qh, HDR);
      chk2("fHalOut", qw, qh, HDR);
      chk2("fDif", qw, qh, HDR);
      chk2("fSoft", qw, qh, HDR);
      chk2("fSoftLow", qw, qh, HDR);
      chk2("fHalf", hw2, hh2, HDR);
      chk2("fTmp", Math.max(hw2, qw), Math.max(hh2, qh), HDR);
      chk2("fDhz", qw, qh, HDR);
      chk2("fDhz2", qw, qh, HDR);
      chk2("fTileG", tile, tile, HDR);
      chk2("fTileW", tile, tile, HDR);
      chk2("fTileO", tile, tile, false);

      var P = uploadCurves(opts);
      var grainAmt = clamp(Number(opts.grain) || 0, 0, 100) / 100;
      if (grainAmt > 0.001) { ensureGrainTile(opts); }
      setSkinParams(opts.skinOn, (Number(opts.skinAmt) || 0) / 100, (Number(opts.skinDetail === undefined ? 55 : opts.skinDetail)) / 100);

      drawGrade(opts, P, [0, 0, 1, 1], state.fHalf.fb, hw2, hh2);
      runDown4(state.fHalf.tex, state.fQ, hw2, hh2);
      var clar = Number(opts.clarity) || 0;
      if (clar) {
        var radQ = Math.max(1, Math.round(Math.max(w, h) * 0.012 / 4));
        runBlurPass(state.fQ.tex, state.fQLow, radQ, qw, qh);
      } else {
        runBlurPass(state.fQ.tex, state.fQLow, 0.5, qw, qh);
      }

      var emul2 = clamp(Number(opts.emulsionSoft) || 0, 0, 100) / 100;
      if (emul2 > 0.001) {
        runDown4(state.fQ.tex, state.fSoft, qw, qh);
        runBlurPass(state.fSoft.tex, state.fSoftLow, 0.8, qw, qh);
      }

      var hal = clamp(Number(opts.halation) || 0, 0, 100) / 100;
      var dif = clamp(Number(opts.diffusion) || 0, 0, 100) / 100;
      var hr = Number(opts.halRadius) || 40;
      var heW = clamp(Number(opts.haloEdge === undefined ? 100 : opts.haloEdge), 0, 100) / 100;
      var halThr2 = clamp(Number(opts.halThr) || 0, 0, 100);
      var knee = (halThr2 > 0.5 ? (150 + halThr2 * 0.96) : (Number(opts.knee) > 0 ? clamp(Number(opts.knee), 120, 246) : clamp(state.p95Lum || 200, 120, 246))) / 255;
      var halHue2 = clamp(Number(opts.halHue) || 0, -100, 100) / 100;
      function halTint2(base, warm, deep, t) {
        return t < 0
          ? [base[0] + (warm[0] - base[0]) * (-t), base[1] + (warm[1] - base[1]) * (-t), base[2] + (warm[2] - base[2]) * (-t)]
          : [base[0] + (deep[0] - base[0]) * t, base[1] + (deep[1] - base[1]) * t, base[2] + (deep[2] - base[2]) * t];
      }
      var tintIn2 = opts.bw ? [1, 236 / 255, 222 / 255] : halTint2([1, 36 / 255, 10 / 255], [1, 138 / 255, 42 / 255], [0.84, 6 / 255, 26 / 255], halHue2);
      var tintOut2 = opts.bw ? [1, 246 / 255, 236 / 255] : halTint2([1, 148 / 255, 56 / 255], [1, 196 / 255, 86 / 255], [0.92, 8 / 255, 30 / 255], halHue2);
      var glowGain = state.srcLinear ? 0.85 * Math.pow(2, Number(opts.exposure) || 0) : 1;
      if (hal > 0.001) {
        var rIn2 = Math.max(1, (0.38 * hr / 100) * Math.max(w, h) * 0.0045 / 4);
        var rOut2 = Math.max(1, (1.45 * hr / 100) * Math.max(w, h) * 0.0045 / 4);
        runGlowLayer(state.fHalIn, tintIn2, knee, heW, rIn2, false, state.fQ.tex, state.srcLinear, glowGain);
        runGlowLayer(state.fHalOut, tintOut2, knee, heW, rOut2, false, state.fQ.tex, state.srcLinear, glowGain);
      }
      if (dif > 0.001 || (Number(opts.blackMist) || 0) > 0.001) {
        var rDif2 = Math.max(1, (12 / 100) * Math.max(w, h) * 0.0045 / 4);
        runGlowLayer(state.fDif, [1, 250 / 255, 242 / 255], knee, 0, rDif2, true, state.fQ.tex, state.srcLinear, glowGain);
      }

      var locOn = needsLocal(opts);
      if (locOn) {
        if ((Number(opts.dehaze) || 0) > 0.5) {
          runDarkChannel(state.fQ.tex, qw, qh, Math.max(1, Math.round(Math.min(qw, qh) * 0.02)));
        }
        if (opts.masks && opts.masks.length) { ensureMaskTexture(opts, w, h); }
      }
      var meshFull = null, srcFull = texOrig;
      if (state.meshOn && meshCount && meshData) {
        meshFull = createFbo(gl, w, h, false);
        drawMeshPass(texOrig, [0, 0, 1, 1], meshFull, w, h);
        srcFull = meshFull.tex;
      }
      var cv = (typeof document !== "undefined") ? document.createElement("canvas") : null;
      if (!cv) { return null; }
      cv.width = w; cv.height = h;
      var ctx2d = cv.getContext("2d");
      var cols = Math.ceil(w / tile), rows = Math.ceil(h / tile);
      return { cv: cv, ctx2d: ctx2d, w: w, h: h, tile: tile, cols: cols, rows: rows,
        total: cols * rows, tiles: 0, P: P, locOn: locOn, srcFull: srcFull, meshFull: meshFull,
        buf: new Uint8Array(tile * tile * 4), t0: t0, hal: hal, dif: dif, opts: opts,
        tileGHdr: state.fTileG ? state.fTileG.hdr : null, tileOHdr: state.fTileO ? state.fTileO.hdr : null };
    }

    function renderTiledBlock(S, x0, y0) {
      var tw3 = Math.min(S.tile, S.w - x0), th3 = Math.min(S.tile, S.h - y0);
      // ★ R9 坑：边缘小块必须用「与块等尺寸」的 FBO。若在 tile×tile 的 FBO 上用小块
      // viewport 渲染，内容只落在纹理角落，而 sampling 的 uv 仍覆盖整张纹理 → 取样错位。
      // ★ R9-S3fix：fTileG 必须显式带上 HDR 参数，否则首次分块就把 16F 重建回 RGBA8
      var P = S.P;
      function chk3(key, tw4, th4, hdr4) {
        if (state[key] && state[key].w === tw4 && state[key].h === th4 && state[key].hdr === !!hdr4) { return; }
        if (state[key]) { gl.deleteFramebuffer(state[key].fb); gl.deleteTexture(state[key].tex); }
        state[key] = createFbo(gl, tw4, th4, !!hdr4);
      }
      chk3("fTileG", tw3, th3, HDR);
      chk3("fTileW", tw3, th3, HDR);
      chk3("fTileO", tw3, th3, false);
      if (S.locOn) { chk3("fTileM", tw3, th3, HDR); chk3("fTileM2", tw3, th3, HDR); }
      var win = [x0 / S.w, 1 - (y0 + th3) / S.h, tw3 / S.w, th3 / S.h];
      var srcTile = S.srcFull;
      drawGrade(S.opts, P, win, state.fTileG.fb, tw3, th3, srcTile, false);
      var tileTex = state.fTileG.tex;
      if (S.locOn) {
        drawLocal(S.opts, state.fTileG.tex, win, state.fTileM, tw3, th3, 0);
        tileTex = state.fTileM.tex;
        if (S.opts.masks && S.opts.masks.length > 4) {
          drawLocal(S.opts, tileTex, win, state.fTileM2, tw3, th3, 4);
          tileTex = state.fTileM2.tex;
        }
      }
      if (state.skinOn && state.skinAmt > 0.001 && state.skinMask) {
        drawSkinPass(tileTex, state.fQLow.tex, win, state.fTileW, tw3, th3);
        tileTex = state.fTileW.tex;
      }
      drawComp(S.opts, S.w, S.h, win, state.fTileO.fb, tw3, th3, -1, false, tileTex);
      gl.readPixels(0, 0, tw3, th3, gl.RGBA, gl.UNSIGNED_BYTE, S.buf);
      var img = S.ctx2d.createImageData(tw3, th3);
      for (var ry = 0; ry < th3; ry++) {
        var srcRow = (th3 - 1 - ry);
        var so = srcRow * tw3 * 4, dof = ry * tw3 * 4;
        for (var rx = 0; rx < tw3 * 4; rx++) { img.data[dof + rx] = S.buf[so + rx]; }
      }
      S.ctx2d.putImageData(img, x0, y0);
      S.tiles++;
    }

    function finishTiled(S) {
      if (S.meshFull) { gl.deleteFramebuffer(S.meshFull.fb); gl.deleteTexture(S.meshFull.tex); S.meshFull = null; }
      var ms = (typeof performance !== "undefined" ? performance.now() : Date.now()) - S.t0;
      return { canvas: S.cv, tiles: S.tiles, total: S.total, ms: ms, tile: S.tile, w: S.w, h: S.h,
        tileGHdr: S.tileGHdr, tileOHdr: S.tileOHdr, hdr: HDR };
    }

    function exportTiled(w, h, opts, tileMax) {
      var S = prepareTiled(w, h, opts, tileMax);
      if (!S) { return null; }
      for (var y0 = 0; y0 < h; y0 += S.tile) {
        for (var x0 = 0; x0 < w; x0 += S.tile) { renderTiledBlock(S, x0, y0); }
      }
      return finishTiled(S);
    }

    /**
     * ★ R11-S7：异步分块导出。每块之间 setTimeout(0) 让浏览器重绘进度条；
     *   hooks.onProgress({done,total,x,y,w,h,phase})；hooks.shouldCancel() 返回 true 时释放全幅底图并返回 {cancelled:true}。
     */
    function exportTiledAsync(w, h, opts, tileMax, hooks) {
      hooks = hooks || {};
      return new Promise(function (resolve, reject) {
        var S;
        try { S = prepareTiled(w, h, opts, tileMax); }
        catch (e) { reject(e); return; }
        if (!S) { resolve(null); return; }
        if (hooks.onProgress) { hooks.onProgress({ done: 0, total: S.total, tile: S.tile, phase: "prepare" }); }
        function step() {
          if (hooks.shouldCancel && hooks.shouldCancel()) {
            finishTiled(S);
            resolve({ cancelled: true, tiles: S.tiles, total: S.total, tile: S.tile, w: S.w, h: S.h, ms: (typeof performance !== "undefined" ? performance.now() : Date.now()) - S.t0 });
            return;
          }
          if (S.tiles >= S.total) { resolve(finishTiled(S)); return; }
          var x0 = (S.tiles % S.cols) * S.tile, y0 = Math.floor(S.tiles / S.cols) * S.tile;
          try { renderTiledBlock(S, x0, y0); }
          catch (e) { finishTiled(S); reject(e); return; }
          if (hooks.onProgress) { hooks.onProgress({ done: S.tiles, total: S.total, x: x0, y: y0, w: S.w, h: S.h, tile: S.tile, phase: "tile" }); }
          if (S.tiles >= S.total) { resolve(finishTiled(S)); return; }
          setTimeout(step, 0);
        }
        step();
      });
    }

    function readPixelsAt(x, y, w, h) {
      var buf = new Uint8Array(w * h * 4);
      gl.readPixels(x, y, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
      return buf;
    }

    // 诊断用：回读 clarity 的 1/4 缓冲，返回 q / qLow / 差值 的 RMS-255
    function probeQuarter() {
      if (!state.fQ) { return null; }
      if (state.fQ.hdr) { return { skipped: true, reason: "fQ 为 RGBA16F，8bit 回读不适用" }; }
      var qw = state.fQ.w, qh = state.fQ.h;
      function grab(fbo) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo.fb);
        var b = new Uint8Array(qw * qh * 4);
        gl.readPixels(0, 0, qw, qh, gl.RGBA, gl.UNSIGNED_BYTE, b);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        return b;
      }
      var a = grab(state.fQ), b2 = grab(state.fQLow);
      var s2 = 0, d2 = 0, n = 0, minL = 1e9, maxL = -1e9;
      for (var i = 0; i < a.length; i += 4) {
        var la = a[i] * 0.299 + a[i + 1] * 0.587 + a[i + 2] * 0.114;
        var lb = b2[i] * 0.299 + b2[i + 1] * 0.587 + b2[i + 2] * 0.114;
        s2 += la * la; d2 += (la - lb) * (la - lb); n++;
        if (la < minL) minL = la; if (la > maxL) maxL = la;
      }
      return { qw: qw, qh: qh, rmsQ: +Math.sqrt(s2 / n).toFixed(2), rmsDiff: +Math.sqrt(d2 / n).toFixed(2), minL: minL, maxL: maxL };
    }

    /**
     * ★ R9-S3fix：fGrade 数值探针 —— 直接读 16F 附件的 FLOAT 像素，证明 >1 的高光真的过了 grade。
     * 返回 max 通道值、>1 像素比例、以及 fGrade.hdr 标记；读不动就 readOk:false（不编数）。
     */
    function probeHdrGrade(width, height, opts) {
      opts = opts || {};
      var w = Math.max(16, Math.min(width || 256, 1024)), h = Math.max(16, Math.min(height || 256, 1024));
      if (!state.imgW) { return { readOk: false, reason: "无图像" }; }
      ensureFbos(w, h);
      var P = uploadCurves(opts);
      if (typeof ensureGrainTile === "function") { /* 探针不做颗粒 */ }
      drawGrade(opts, P, [0, 0, 1, 1], state.fGrade.fb, w, h);
      var maxV = null, over1 = 0, n = 0, readOk = false, ext = !!(gl.getExtension("EXT_color_buffer_float") || gl.getExtension("EXT_color_buffer_half_float"));
      try {
        gl.bindFramebuffer(gl.FRAMEBUFFER, state.fGrade.fb);
        var buf = new Float32Array(w * h * 4);
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, buf);
        if (gl.getError() === 0) {
          readOk = true; maxV = 0;
          for (var i = 0; i < buf.length; i += 4) {
            var m = Math.max(buf[i], buf[i + 1], buf[i + 2]);
            if (m > maxV) { maxV = m; }
            if (m > 1.0) { over1++; }
            n++;
          }
        }
      } catch (e) { readOk = false; }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return {
        hdr: state.fGrade.hdr, bits: gl.HDR_BITS, colorBufferFloat: ext,
        readOk: readOk, w: w, h: h,
        max: readOk ? +maxV.toFixed(3) : null,
        over1Pct: readOk ? +(over1 / n * 100).toFixed(2) : null
      };
    }

    if (canvas && canvas.addEventListener) {
      canvas.addEventListener("webglcontextlost", function (e) {
        if (e && e.preventDefault) { e.preventDefault(); }
        state.lost = true;
      }, false);
      canvas.addEventListener("webglcontextrestored", function () {
        state.lost = false;
        try { rebuildResources(); } catch (err) {
          if (typeof console !== "undefined") { console.error("FilmLab GL restore failed", err); }
        }
        try { if (typeof state.onRestore === "function") { state.onRestore(); } } catch (e2) { }
      }, false);
    }

    return {
      gl: gl,
      version: ver,
      hdr: HDR,
      hdrBits: gl.HDR_BITS,
      canvas: canvas,
      setImage: setImage,
      setImageRaw: setImageRaw,
      isSourceLinear: function () { return !!state.srcLinear; },
      setWarpField: setWarpField,
      setWarpEnabled: setWarpEnabled,
      setWarpRange: setWarpRange,
      warpInfo: function () { return { on: state.warpOn, range: state.warpRange, size: state.warpSize, rect: state.warpRect, bytes: state.warpBytes }; },
      warpPixel: function (x, y) {
        var fb = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texWarp, 0);
        var ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
        var px = new Uint8Array(4);
        if (ok) { gl.readPixels(x | 0, y | 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); }
        var err = gl.getError();
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.deleteFramebuffer(fb);
        return { ok: ok, rgba: [px[0], px[1], px[2], px[3]], err: err };
      },
      setLutStrip: setLutStrip,
      setGrainTileBytes: setGrainTileBytes,
      grainInfo: grainInfo,
      setMesh: setMesh,
      setMeshEnabled: setMeshEnabled,
      setSkinMask: setSkinMask,
      setSkinParams: setSkinParams,
      onRestore: function (fn) { state.onRestore = fn; },
      contextInfo: function () { return { lost: state.lost, p95Lum: state.p95Lum, meshCount: meshCount, skinOn: state.skinOn }; },
      render: render,
      exportTiled: exportTiled,
      exportTiledAsync: exportTiledAsync,
      readPixelsAt: readPixelsAt,
      probeQuarter: probeQuarter,
      probeHdrGrade: probeHdrGrade,
      // 诊断：直接读 fMaskOut（局部 pass 的输出）中心像素
      probeLocal: function () {
        if (!state.fMaskOut) { return null; }
        var f = state.fMaskOut;
        var fb = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, f.tex, 0);
        var px = new Float32Array(4);
        var ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
        if (ok) { gl.readPixels((f.w / 2) | 0, (f.h / 2) | 0, 1, 1, gl.RGBA, gl.FLOAT, px); }
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.deleteFramebuffer(fb);
        return { w: f.w, h: f.h, ok: ok, rgba: [px[0], px[1], px[2], px[3]] };
      },
      // 诊断：读回蒙版烘焙数据（CPU 侧，中心像素四通道；null=还没烘过）
      // 诊断：fMaskOut / fMaskOut2 全幅 HDR 峰值（>1 说明局部 pass 没把高光砍回 1.0）
      probeLocalPeak: function () {
        var f = (state.localStages === 2 && state.fMaskOut2) ? state.fMaskOut2 : state.fMaskOut;
        if (!f) { return null; }
        var buf = new Float32Array(f.w * f.h * 4);
        gl.bindFramebuffer(gl.FRAMEBUFFER, f.fb);
        gl.readPixels(0, 0, f.w, f.h, gl.RGBA, gl.FLOAT, buf);
        var err = gl.getError();
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        if (err !== 0) { return { readOk: false, err: err }; }
        var mx = 0, over1 = 0, n = 0;
        for (var i = 0; i < buf.length; i += 4) {
          var m = Math.max(buf[i], buf[i + 1], buf[i + 2]);
          if (m > mx) { mx = m; }
          if (m > 1.0) { over1++; }
          n++;
        }
        return { readOk: true, w: f.w, h: f.h, max: +mx.toFixed(3), over1: over1, pct: +(over1 / n * 100).toFixed(2) };
      },
      maskDebug: function () { return { calls: state.dbgMask || 0, last: state.dbgMaskLast || null, data: !!state.maskData, renders: state.dbgRender || 0, renderLast: state.dbgRenderLast || null, bake: state.dbgBake || 0, bakeLast: state.dbgBakeLast || null }; },
      probeMaskData: function () {
        if (!state.maskData || !state.maskW) { return null; }
        var w = state.maskW, h = state.maskH, d = state.maskData, mx = 0, sum = 0, n = 0;
        for (var y = 0; y < h; y++) {
          for (var x = 0; x < w; x++) {
            var o = (y * w + x) * 4;
            var a = d[o];
            if (x + 1 < w) { var g1 = Math.abs(a - d[o + 4]); if (g1 > mx) { mx = g1; } sum += g1; n++; }
            if (y + 1 < h) { var g2 = Math.abs(a - d[o + w * 4]); if (g2 > mx) { mx = g2; } sum += g2; n++; }
          }
        }
        return { w: w, h: h, maxJump: mx, meanJump: +(sum / n).toFixed(2) };
      },
      probeMask: function () {
        if (!state.maskData || !state.maskW) { return null; }
        var w = state.maskW, h = state.maskH;
        var o = (((h / 2) | 0) * w + ((w / 2) | 0)) * 4;
        return { w: w, h: h, rgba: [state.maskData[o], state.maskData[o + 1], state.maskData[o + 2], state.maskData[o + 3]] };
      },
      maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE),
      maxRenderbufferSize: gl.getParameter(gl.MAX_RENDERBUFFER_SIZE)
    };
  }

  var API = {
    createEngine: createEngine,
    buildGrainField512: buildGrainField512,
    seedToVec4: seedToVec4
  };
  if (typeof module !== "undefined" && module.exports) { module.exports = API; }
  if (root) { root.FLGLEngine = API; }
})(typeof window !== "undefined" ? window : (typeof global !== "undefined" ? global : this));
