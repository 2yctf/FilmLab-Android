// FilmLab · R3 物理引擎（Node 侧一次性算好所有「像素产物」，PS 只负责置入）
// 输入：PS 导出的底图 BMP（未压缩 24-bit）
// 输出：1) 真 3D LUT 精确层（全分辨率）  2) 双层光晕（1024 内）  3) 空气柔焦（1024 内）  4) 银盐颗粒（全分辨率）
// 所有大图只在磁盘上走，绝不 base64 回传 PS。
var fs = require("fs");
var os = require("os");
var cp = require("child_process");
var path = require("path");
var LX = require("./lut_exact.js");
var FG = require("./fl_grade.js");   // R6：核心像素数学（纯 JS，可移植手机端）
var TIFF = require("./fl_tiff.js");
function writeImg(p, w, h, px) { if (/\.tiff?$/i.test(p)) { TIFF.writeTiff(p, w, h, px); } else { LX.writeBmp(p, w, h, px); } }

// ---------------- 缩小 / 放大 ----------------
function downscale(img, maxEdge) {
  var long = Math.max(img.w, img.h);
  if (long <= maxEdge) { return { w: img.w, h: img.h, px: img.px }; }
  var k = maxEdge / long;
  var w = Math.max(1, Math.round(img.w * k)), h = Math.max(1, Math.round(img.h * k));
  var out = new Uint8Array(w * h * 3), x, y, sx, sy, acc0, acc1, acc2, n;
  for (y = 0; y < h; y++) {
    sy = Math.floor(y / k); if (sy >= img.h) { sy = img.h - 1; }
    for (x = 0; x < w; x++) {
      sx = Math.floor(x / k); if (sx >= img.w) { sx = img.w - 1; }
      var o = (sy * img.w + sx) * 3, d = (y * w + x) * 3;
      out[d] = img.px[o]; out[d + 1] = img.px[o + 1]; out[d + 2] = img.px[o + 2];
    }
  }
  return { w: w, h: h, px: out };
}

// ---------------- 分离式 O(N) Box Blur（与半径无关） ----------------
function boxBlur(src, w, h, r) {
  if (r < 1) { return src; }
  var tmp = new Float32Array(src.length), out = new Float32Array(src.length);
  var x, y, c, sum, cnt, i0, i1, p;
  // 水平
  for (y = 0; y < h; y++) {
    for (c = 0; c < 3; c++) {
      sum = 0; cnt = 0;
      for (x = -r; x <= r; x++) { if (x >= 0 && x < w) { sum += src[(y * w + x) * 3 + c]; cnt++; } }
      for (x = 0; x < w; x++) {
        tmp[(y * w + x) * 3 + c] = sum / cnt;
        i0 = x - r; i1 = x + r + 1;
        if (i0 >= 0) { sum -= src[(y * w + i0) * 3 + c]; cnt--; }
        if (i1 < w && i1 >= 0) { sum += src[(y * w + i1) * 3 + c]; cnt++; }
      }
    }
  }
  // 垂直
  for (x = 0; x < w; x++) {
    for (c = 0; c < 3; c++) {
      sum = 0; cnt = 0;
      for (y = -r; y <= r; y++) { if (y >= 0 && y < h) { sum += tmp[(y * w + x) * 3 + c]; cnt++; } }
      for (y = 0; y < h; y++) {
        out[(y * w + x) * 3 + c] = sum / cnt;
        i0 = y - r; i1 = y + r + 1;
        if (i0 >= 0) { sum -= tmp[(i0 * w + x) * 3 + c]; cnt--; }
        if (i1 < h && i1 >= 0) { sum += tmp[(i1 * w + x) * 3 + c]; cnt++; }
      }
    }
  }
  return out;
}

// ---------------- 双层光晕 ----------------
// 单通道可分离盒式模糊（边界钳制；光晕高通门用）
function blur1f(src, w, h, r) {
  var tmp = new Float32Array(w * h), out = new Float32Array(w * h), x, y, sum, cnt, i0, i1;
  for (y = 0; y < h; y++) {
    sum = 0; cnt = 0;
    for (x = -r; x <= r; x++) { sum += src[y * w + (x < 0 ? 0 : (x >= w ? w - 1 : x))]; cnt++; }
    for (x = 0; x < w; x++) {
      tmp[y * w + x] = sum / cnt;
      i0 = x - r; i1 = x + r + 1;
      sum += src[y * w + (i1 >= w ? w - 1 : i1)] - src[y * w + (i0 < 0 ? 0 : i0)];
    }
  }
  for (x = 0; x < w; x++) {
    sum = 0; cnt = 0;
    for (y = -r; y <= r; y++) { sum += tmp[(y < 0 ? 0 : (y >= h ? h - 1 : y)) * w + x]; cnt++; }
    for (y = 0; y < h; y++) {
      out[y * w + x] = sum / cnt;
      i0 = y - r; i1 = y + r + 1;
      sum += tmp[(i1 >= h ? h - 1 : i1) * w + x] - tmp[(i0 < 0 ? 0 : i0) * w + x];
    }
  }
  return out;
}

function glowPlates(img, knee, radiusPct, strength, tintIn, tintOut, edgePct) {
  var w = img.w, h = img.h, n = w * h, i;
  var lum = new Float32Array(n), rgb = new Float32Array(n * 3), px = img.px;
  var R = Math.max(w, h) * 0.0045 * (radiusPct > 0 ? radiusPct : 32);
  for (i = 0; i < n; i++) {
    var b = i * 3, r = px[b], g = px[b + 1], bl = px[b + 2];
    var lh = Math.max(0.55 * r + 0.35 * g + 0.10 * bl, 0.85 * r);
    var t = (lh - knee) / (255 - knee);
    t = t < 0 ? 0 : (t > 1 ? 1 : t);
    lum[i] = t * 255;
  }
  // ★ R8 S2.2：边缘梯度门（高通门）—— g = |L - blur(L)|。大片平亮区（白墙/天空）不出晕，
  //   发丝、镜面反光这类细亮源照常出晕。门只减不增，haloEdge=0 时与旧版逐字节一致。
  var he = Number(edgePct === undefined ? 100 : edgePct); if (!isFinite(he)) { he = 100; }
  he = (he < 0 ? 0 : (he > 100 ? 100 : he)) / 100;
  if (he > 0) {
    var lowL = blur1f(lum, w, h, Math.max(2, Math.round(Math.max(w, h) * 0.004)));
    for (i = 0; i < n; i++) {
      var gv = Math.abs(lum[i] - lowL[i]);
      var tw = (gv - 3) / 12;
      tw = tw <= 0 ? 0 : (tw >= 1 ? 1 : tw * tw * (3 - 2 * tw));
      lum[i] *= (1 - he) + he * tw;
    }
  }
  // 内层：半径 0.38R，绯红 [1,0.14,0.04]
  var inner = new Float32Array(n * 3);
  for (i = 0; i < n; i++) { inner[i * 3] = lum[i] * tintIn[0]; inner[i * 3 + 1] = lum[i] * tintIn[1]; inner[i * 3 + 2] = lum[i] * tintIn[2]; }
  var bi = boxBlur(inner, w, h, Math.max(1, Math.round(R * 0.38)));
  // 外层：半径 1.45R，琥珀 [1,0.58,0.22]
  var outer = new Float32Array(n * 3);
  for (i = 0; i < n; i++) { outer[i * 3] = lum[i] * tintOut[0]; outer[i * 3 + 1] = lum[i] * tintOut[1]; outer[i * 3 + 2] = lum[i] * tintOut[2]; }
  var bo = boxBlur(outer, w, h, Math.max(2, Math.round(R * 1.45)));
  function toImg(arr) {
    var p = new Uint8Array(n * 3);
    for (i = 0; i < n * 3; i++) { p[i] = arr[i] < 0 ? 0 : (arr[i] > 255 ? 255 : arr[i] + 0.5); }
    return { w: w, h: h, px: p };
  }
  return { inner: toImg(bi), outer: toImg(bo) };
}

// ---------------- 空气柔焦（黑柔镜感） ----------------
function softPlate(img, amount) {
  var w = img.w, h = img.h, n = w * h, i, px = img.px;
  var src = new Float32Array(n * 3), mid = new Float32Array(n * 3);
  for (i = 0; i < n; i++) {
    var b = i * 3, r = px[b], g = px[b + 1], bl = px[b + 2];
    var L = (0.299 * r + 0.587 * g + 0.114 * bl) / 255;
    // 只取中亮部（L>0.42 软斜坡），避免把暗部糊灰
    var wgt = L < 0.42 ? 0 : (L > 0.9 ? 1 : (L - 0.42) / 0.48);
    wgt = wgt * (0.35 + 0.65 * (1 - Math.abs(L - 0.62) / 0.5));
    if (wgt < 0) { wgt = 0; }
    src[b] = r * wgt; src[b + 1] = g * wgt; src[b + 2] = bl * wgt;
  }
  var R = Math.max(w, h) * 0.012;
  var blur = boxBlur(src, w, h, Math.max(3, Math.round(R)));
  var p = new Uint8Array(n * 3);
  var k = (amount / 100) * 0.55;
  for (i = 0; i < n * 3; i++) {
    // 偏中性暖白：R 稍高、B 稍低
    var ch = (i % 3 === 0) ? 1.02 : (i % 3 === 2 ? 0.94 : 0.99);
    var v = blur[i] * k * ch;
    p[i] = v < 0 ? 0 : (v > 255 ? 255 : v + 0.5);
  }
  return { w: w, h: h, px: p };
}

// ---------------- 银盐颗粒母版 ----------------
// 3 个八度白噪 + 多尺度功率谱 + 3×3 拉普拉斯微锐化 + 循环边界（512 整除）
function mulberry32(a) {
  return function () {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    var t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
function grainTile(style, color, seed) {
  var S = 512;
  var rnd = mulberry32(seed || 12345);
  var octaveAmp = { fine_100: [0.55, 0.30, 0.15], portrait_400: [0.40, 0.38, 0.22], gritty_1600: [0.30, 0.34, 0.36] }[style] || [0.55, 0.30, 0.15];
  var sharp = { fine_100: 0.22, portrait_400: 0.14, gritty_1600: 0.10 }[style] || 0.18;
  var base = new Float32Array(S * S);
  var octs = [1, 2, 4], oi, i, x, y;
  for (oi = 0; oi < 3; oi++) {
    var cell = octs[oi];
    var gw = S / cell, gh = S / cell;
    var lattice = new Float32Array(gw * gh);
    for (i = 0; i < lattice.length; i++) { lattice[i] = (rnd() - 0.5) * 2; }
    // 循环双线性放大（Toroidal：格点索引 & gw-1）
    for (y = 0; y < S; y++) {
      var fy = y / cell, y0 = Math.floor(fy), ty = fy - y0;
      var ya = (y0 % gh + gh) % gh, yb = (ya + 1) % gh;
      for (x = 0; x < S; x++) {
        var fx = x / cell, x0 = Math.floor(fx), tx = fx - x0;
        var xa = (x0 % gw + gw) % gw, xb = (xa + 1) % gw;
        var v00 = lattice[ya * gw + xa], v10 = lattice[ya * gw + xb];
        var v01 = lattice[yb * gw + xa], v11 = lattice[yb * gw + xb];
        var v = (v00 * (1 - tx) + v10 * tx) * (1 - ty) + (v01 * (1 - tx) + v11 * tx) * ty;
        base[y * S + x] += v * octaveAmp[oi];
      }
    }
  }
  // 3×3 拉普拉斯微锐化：center=1+4a, cross=-a（循环边界）
  var sharp2 = new Float32Array(S * S);
  var a = sharp;
  for (y = 0; y < S; y++) {
    for (x = 0; x < S; x++) {
      var c0 = base[y * S + x];
      var up = base[((y - 1 + S) % S) * S + x], dn = base[((y + 1) % S) * S + x];
      var lf = base[y * S + ((x - 1 + S) % S)], rt = base[y * S + ((x + 1) % S)];
      sharp2[y * S + x] = c0 * (1 + 4 * a) - a * (up + dn + lf + rt);
    }
  }
  // 归一化到 ±1
  var maxAbs = 1e-6;
  for (i = 0; i < sharp2.length; i++) { if (Math.abs(sharp2[i]) > maxAbs) { maxAbs = Math.abs(sharp2[i]); } }
  var mono = new Uint8Array(S * S * 3);
  // ★ R8 S2.3：分通道团簇 —— 蓝感层最粗、绿感层最细、红感层居中（各按自己的采样频率重采样 + 相位错开）
  if (!color) {
    for (i = 0; i < S * S; i++) {
      var g0 = 128 + (sharp2[i] / maxAbs) * 127;
      mono[i * 3] = g0; mono[i * 3 + 1] = g0; mono[i * 3 + 2] = g0;
    }
  } else {
    // ★ R8 S2.3：分通道物理团簇 —— 每层独立生成（不同八度配比 + 不同种子），
    //   绿感层压在最高频、红感层居中、蓝感层压在最粗，各自归一到同一标准差（密度相同、尺度不同）。
    var WP = [[0.45, 0.35, 0.20], [0.66, 0.24, 0.10], [0.22, 0.34, 0.44]];
    for (var c4 = 0; c4 < 3; c4++) {
      var fld = buildOctField(S, (seed || 12345) + 7919 * c4, WP[c4], sharp * [0.6, 1.0, 0.12][c4]);
      for (i = 0; i < S * S; i++) {
        var v4 = 128 + fld[i] * (24 / 0.26);
        mono[i * 3 + c4] = v4 < 0 ? 0 : (v4 > 255 ? 255 : v4);
      }
    }
  }
  return { w: S, h: S, px: mono, maxAbs: maxAbs };
}

// 单通道八度母场（八度配比 W 决定颗粒尺度；返回已按标准差 0.26 归一化的 Float32Array）
function buildOctField(S, seed, W, sharpA) {
  var rnd = mulberry32(seed), base = new Float32Array(S * S), octs = [1, 2, 4], oi, i, x, y;
  for (oi = 0; oi < 3; oi++) {
    var cell = octs[oi], gw = S / cell, gh = S / cell;
    var lat = new Float32Array(gw * gh);
    for (i = 0; i < lat.length; i++) { lat[i] = (rnd() - 0.5) * 2; }
    for (y = 0; y < S; y++) {
      var fy = y / cell, y0 = Math.floor(fy), ty = fy - y0, ya = (y0 % gh + gh) % gh, yb = (ya + 1) % gh;
      for (x = 0; x < S; x++) {
        var fx = x / cell, x0 = Math.floor(fx), tx = fx - x0, xa = (x0 % gw + gw) % gw, xb = (xa + 1) % gw;
        var v = (lat[ya * gw + xa] * (1 - tx) + lat[ya * gw + xb] * tx) * (1 - ty) + (lat[yb * gw + xa] * (1 - tx) + lat[yb * gw + xb] * tx) * ty;
        base[y * S + x] += v * W[oi];
      }
    }
  }
  var sh = new Float32Array(S * S), mean = 0, std = 0;
  for (y = 0; y < S; y++) {
    for (x = 0; x < S; x++) {
      var c0 = base[y * S + x];
      sh[y * S + x] = c0 * (1 + 4 * sharpA) - sharpA * (base[((y - 1 + S) % S) * S + x] + base[((y + 1) % S) * S + x] + base[y * S + ((x - 1 + S) % S)] + base[y * S + ((x + 1) % S)]);
    }
  }
  for (i = 0; i < sh.length; i++) { mean += sh[i]; }
  mean /= sh.length;
  for (i = 0; i < sh.length; i++) { var d = sh[i] - mean; std += d * d; }
  std = Math.sqrt(std / sh.length) || 1e-6;
  var k = 0.26 / std;
  for (i = 0; i < sh.length; i++) { sh[i] = (sh[i] - mean) * k; }
  return sh;
}

// 分通道低通 + 标准差归一（颗粒母版专用；循环边界，原地写回）
function polishChannels(px, S, radii, targetStd) {
  var c, x, y, dx, dy, i, sum, cnt, tmp, std, mean, r, yy2, xx2, k;
  for (c = 0; c < 3; c++) {
    r = radii[c] | 0;
    tmp = new Float32Array(S * S);
    for (y = 0; y < S; y++) {
      for (x = 0; x < S; x++) {
        sum = 0; cnt = 0;
        for (dy = -r; dy <= r; dy++) {
          yy2 = ((y + dy) % S + S) % S;
          for (dx = -r; dx <= r; dx++) {
            xx2 = ((x + dx) % S + S) % S;
            sum += px[(yy2 * S + xx2) * 3 + c]; cnt++;
          }
        }
        tmp[y * S + x] = sum / cnt;
      }
    }
    mean = 0; for (i = 0; i < tmp.length; i++) { mean += tmp[i]; }
    mean /= tmp.length;
    std = 0; for (i = 0; i < tmp.length; i++) { var d = tmp[i] - mean; std += d * d; }
    std = Math.sqrt(std / tmp.length) || 1e-6;
    k = targetStd / std;
    for (i = 0; i < tmp.length; i++) {
      var v = 128 + (tmp[i] - mean) * k;
      px[i * 3 + c] = v < 0 ? 0 : (v > 255 ? 255 : v);
    }
  }
}

// 把 512 母版平铺到画布：按画幅长边算物理颗粒尺度（cellPx），双线性采样 + 可选 H&D 包络衰减
function tileToCanvas(tile, w, h, crop, hdW) {
  var scale = { "135": 1.15, "120": 0.82, "4x5": 0.58 }[crop] || 1.15;
  var cellPx = Math.max(0.8, Math.max(w, h) * 0.00038) * scale;
  var out = new Uint8Array(w * h * 3), x, y, S = 512;
  for (y = 0; y < h; y++) {
    var fy = y / cellPx, y0 = Math.floor(fy), ty = fy - y0;
    var ya = ((y0 % S) + S) % S, yb = (ya + 1) % S;
    for (x = 0; x < w; x++) {
      var fx = x / cellPx, x0 = Math.floor(fx), tx = fx - x0;
      var xa = ((x0 % S) + S) % S, xb = (xa + 1) % S;
      var i00 = (ya * S + xa) * 3, i10 = (ya * S + xb) * 3, i01 = (yb * S + xa) * 3, i11 = (yb * S + xb) * 3;
      var d = (y * w + x) * 3, k = hdW ? hdW[y * w + x] : 1;
      for (var c = 0; c < 3; c++) {
        var v = (tile.px[i00 + c] * (1 - tx) + tile.px[i10 + c] * tx) * (1 - ty) + (tile.px[i01 + c] * (1 - tx) + tile.px[i11 + c] * tx) * ty;
        v = 128 + (v - 128) * k;
        out[d + c] = v < 0 ? 0 : (v > 255 ? 255 : v + 0.5);
      }
    }
  }
  return { w: w, h: h, px: out };
}

// H&D 敏感包络：高光端颗粒自然融掉（0.70 起淡出，0.95 处仅剩 22%）
function hdEnvelope(img) {
  var n = img.w * img.h, px = img.px, wgt = new Float32Array(n), i;
  for (i = 0; i < n; i++) {
    var b = i * 3, L = (0.299 * px[b] + 0.587 * px[b + 1] + 0.114 * px[b + 2]) / 255;
    var tt = (L - 0.70) / 0.25; tt = tt < 0 ? 0 : (tt > 1 ? 1 : tt);
    wgt[i] = 1 - 0.78 * tt * tt;
  }
  return wgt;
}

// 95 分位亮度（给光晕 knee 自适应用）
function p95Lum(img) {
  var hist = new Float64Array(256), n = img.w * img.h, px = img.px, i;
  for (i = 0; i < n; i++) {
    var b = i * 3;
    var L = Math.round(0.299 * px[b] + 0.587 * px[b + 1] + 0.114 * px[b + 2]);
    if (L > 255) { L = 255; } if (L < 0) { L = 0; }
    hist[L]++;
  }
  var acc = 0, target = n * 0.95;
  for (i = 0; i < 256; i++) { acc += hist[i]; if (acc >= target) { return i; } }
  return 246;
}

// 两块低频光效按权重做 Screen 合成：1-(1-A)(1-B)
function screenMerge(a, b, wa, wb) {
  var n = a.w * a.h * 3, out = new Uint8Array(n), i;
  for (i = 0; i < n; i++) {
    var A = a.px[i] * wa / 255, B = b.px[i] * wb / 255;
    var C = 255 * (1 - (1 - A) * (1 - B));
    out[i] = C < 0 ? 0 : (C > 255 ? 255 : C + 0.5);
  }
  return { w: a.w, h: a.h, px: out };
}

// 主入口：一次读底图，按需产出所有 plate，返回耗时与尺寸
function run(baseBmp, outDir, opt) {
  var t0 = Date.now();
  var timings = {};
  var img = /\.tiff?$/i.test(baseBmp) ? TIFF.readTiff(baseBmp) : LX.readBmp(baseBmp);
  var out = { w: img.w, h: img.h, files: {}, ms: {} };
  var kneeLast = 0;
  function kneeOf(s, o) { return kneeLast; }

  // 1) 真 3D LUT 精确层（全分辨率）
  if (opt.lut) {
    var tL = Date.now();
    var res = LX.exact(opt.lut, baseBmp, outDir + "/exact.tif");
    out.files.exact = outDir + "/exact.tif";
    out.ms.lut = Date.now() - tL;
  }

  // 2) 光晕 / 柔焦：都在 <=1024 上算
  var small = null;
  if (opt.halation > 0 || opt.diffusion > 0) {
    var tD = Date.now();
    small = downscale(img, 1024);
    out.ms.down = Date.now() - tD;
  }
  if (opt.halation > 0 && small) {
    var tH = Date.now();
    var knee = opt.knee ? Number(opt.knee) : p95Lum(small);   // 自适应：小图 95 分位（夜景/高调自动收放）
    knee = Math.min(246, Math.max(120, knee)); kneeLast = knee;
    var gp = glowPlates(small, Math.min(246, Math.max(120, knee)), opt.halRadius, opt.halation,
      opt.tintInner || [1.0, 0.14, 0.04], opt.tintOuter || [1.0, 0.58, 0.22], opt.haloEdge);
    writeImg(outDir + "/glow_in.tif", gp.inner.w, gp.inner.h, gp.inner.px);
    out.files.glowIn = outDir + "/glow_in.tif";   // 仅调试保留
    out._inner = gp.inner;
    out._wIn = Math.min(92, Number(opt.halation) * 0.9) / 100;
    out._outer = gp.outer;
    out._wOut = Math.min(88, Number(opt.halation) * 0.6) / 100;
    out.ms.hal = Date.now() - tH;
  }
  if (opt.diffusion > 0 && small) {
    var tS = Date.now();
    var sp = softPlate(small, opt.diffusion);
    out._soft = sp;
    out._wSoft = Math.min(70, Number(opt.diffusion) * 0.5) / 100;
    out.ms.soft = Date.now() - tS;
  }
  // 外层琥珀晕 + 柔焦：同是 1024px 上的低频 SCREEN，预合成一张 → 只占 1 次 placeEvent
  if (out._outer || out._soft) {
    var tM = Date.now();
    var gs;
    if (out._outer && out._soft) { gs = screenMerge(out._outer, out._soft, out._wOut, out._wSoft); }
    else if (out._outer) { gs = screenMerge(out._outer, out._outer, out._wOut, 0); }
    else { gs = screenMerge(out._soft, out._soft, out._wSoft, 0); }
    writeImg(outDir + "/glow_soft.tif", gs.w, gs.h, gs.px);
    out.files.glowSoft = outDir + "/glow_soft.tif";
    out.ms.merge = Date.now() - tM;
    // Screen 可结合：把「绯红核 + 琥珀晕⊕柔焦」压成一张 light.tif → PS 只置入 1 次
    if (out._inner) {
      var li = screenMerge(out._inner, gs, out._wIn, 1);
      writeImg(outDir + "/light.tif", li.w, li.h, li.px);
      out.files.light = outDir + "/light.tif";
    } else {
      out.files.light = outDir + "/glow_soft.tif";
    }
    out.kneeUsed = kneeOf(small, opt);
  }

  // 3) 颗粒（全分辨率平铺）
  if (opt.grain > 0) {
    var tG = Date.now();
    // R6 收口（单一事实源）：grainMono 未给时默认「单色」，与 bakeAll / filmCanvas 同口径。
    //   原来这里直接写 opt.grainMono ? "_m" : "_c"，undefined 会被当成彩色颗粒，
    //   而 bakeAll 同一字段的默认是单色 → 同一份配方在「多层」和「极速单层」里出两种颗粒，
    //   实测 24MP 成片通道差最大 48（G 通道被彩色颗粒拉低）。
    var monoG = (opt.grainMono === undefined) ? true : !!opt.grainMono;
    // ★ R8 S2.3：母版结构已变（分通道团簇）→ 缓存文件名升到 tile2_，避免命中旧黑白/平铺母版
    var tilePath = outDir + "/tile2_" + opt.grainStyle + (monoG ? "_m" : "_c") + ".tif";
    var tile;
    if (fs.existsSync(tilePath) && !opt.forceTile) {
      var r = TIFF.readTiff(tilePath);
      tile = { w: r.w, h: r.h, px: r.px };
      out.ms.tileCache = 1;
    } else {
      var tT = Date.now();
      tile = grainTile(opt.grainStyle || "fine_100", !monoG, 20261125);
      writeImg(tilePath, tile.w, tile.h, tile.px);
      out.ms.tile = Date.now() - tT;
    }
    var hdW = opt.grainEnvelope === false ? null : hdEnvelope(img);
    var tE = Date.now();
    if (hdW) { out.ms.env = Date.now() - tE; }
    out.files.tile = tilePath;
    // ★ R8 S5：颗粒板必须与 PS 文档 1:1 同尺寸同向（docW/docH 由 host 带来）。
    //   S4 的教训：板是 6000×3376 横置、文档 3376×6000 竖置，placeEvent 按宽等比缩放 0.56，
    //   高频噪点被重采样抹平（Δstd 8.18 → 0.26）。这里直接按文档尺寸铺板，不缩放、不旋转。
    var pW = Number(opt.docW) > 0 ? Number(opt.docW) : img.w;
    var pH = Number(opt.docH) > 0 ? Number(opt.docH) : img.h;
    if (hdW && (pW !== img.w || pH !== img.h)) { hdW = null; }   // 尺寸不符就不叠亮度包络，宁可均匀也别错配
    var plate = tileToCanvas(tile, pW, pH, opt.crop || "135", hdW);
    writeImg(outDir + "/grain.tif", plate.w, plate.h, plate.px);
    out.files.grain = outDir + "/grain.tif";
    out.ms.grain = Date.now() - tG;
    out.grainMean = 128;
  }

  out.ms.total = Date.now() - t0;
  out.ms.node = 0;
  return out;
}

// ================= R5：fastFlat「极速单层出片」烘焙器 =================
// 一次把整条链路烘成一张 TIFF（PS 端只做 1 次 placeEvent）。
// 说明：这里是 Node 版同源数学的**近似实现**——3D LUT（四面体 + 不透明度）/ 白平衡影调 /
// 色彩密度 / 显影液微反差 / 暗房黑白 / 分离色调 / 颗粒 / 暗角 与前端 filmCanvas 同公式；
// 双层光晕与柔焦复用 1024 小图上算好的 plate 再放大 Screen 混合（与多层模式同一份 plate）。
// R6：多层模式下的人像精修底图 —— 读底图 TIFF → 磨皮 → 写 TIFF（不额外导出原图）
// R6-A：RAW 静默解码（LibRaw dcraw_emu）——彻底绕开 ACR 派生文档的模态框死锁
// 约束：dcraw_emu 只稳吃 ASCII 路径，所以先把 RAW 复制进临时目录（Node 的 fs 支持中文路径）
var RAW_RE = /\.(arw|dng|cr2|cr3|nef|raf|orf|rw2|srf|sr2)$/i;
function decodeRaw(srcPath, opt) {
  opt = opt || {};
  var bin = path.join(__dirname, "..", "_bin", "dcraw_emu.exe");
  if (!fs.existsSync(bin)) {
    var e1 = new Error("缺少 _bin\\dcraw_emu.exe（LibRaw 解码器没装好）：" + bin);
    e1.code = "NO_DCRAW";
    throw e1;
  }
  if (!RAW_RE.test(srcPath)) { throw new Error("不是 RAW 文件：" + srcPath); }
  // dcraw_emu 在「exe 与输出不在同一磁盘」时会报 Cannot write / Unknown error code
  // → 依次尝试：系统临时目录、插件同盘缓存目录、源文件同目录
  // dcraw_emu 完全不认非 ASCII 路径（连"打不开"都报 Input/output error）→ 只准 ASCII 目录
  // 注意：dcraw_emu 在「盘符根目录下新建的目录」也会报 Cannot write（实测 E:\flmlab_tmp 失败、
  // E:\dsh-workspace\_tmp 成功）→ 候选只取「有上级的深目录」，且必须纯 ASCII
  var driveRoot = path.parse(bin).root;
  var extDir = path.resolve(__dirname, "..", "..");
  // R6 复验（2026-11-26）：dcraw 的真实限制是「输出必须与 exe 同盘」，跨盘一律
  //   Cannot write … Unknown error code（实测 bin 在 E 盘、输出到 C:\WINDOWS\TEMP 与
  //   C:\Users\asus\AppData\Local\Temp 都失败；同盘 R6 全程正常）。
  //   所以候选顺序 = 「与 bin 同盘的深目录」优先，其余仅作兜底：
  //   1) opt.dir（调用方指定的工作目录，面板批量会把 decodeRaw 成功过的目录回传）
  //   2) <bin 所在目录>\flmlab_tmp（与 exe 同盘同目录，最保险）
  //   3) os.tmpdir()/flmlab 与 %LOCALAPPDATA%\Temp\flmlab（CEP 里 bin 在 C 盘时用这两个，
  //      刻意避开受保护的 C:\WINDOWS\TEMP）
  //   4) 插件目录\flmlab_tmp、源文件同目录
  var binDir = path.dirname(bin);
  var sameDrive = driveRoot ? String(driveRoot).toUpperCase().charAt(0) : "";
  function onBinDrive(d) {
    if (!sameDrive) { return true; }
    return String(path.parse(d).root).toUpperCase().charAt(0) === sameDrive;
  }
  var rawCands = [
    opt.dir,
    path.join(binDir, "flmlab_tmp"),
    (process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "Temp", "flmlab") : ""),
    path.join(os.tmpdir(), "flmlab"),
    path.join(extDir, "flmlab_tmp"),
    path.dirname(String(srcPath))
  ].filter(function (d) { return d && /^[\x00-\x7F]*$/.test(d) && onBinDrive(d); });
  var cands = [];
  for (var qi = 0; qi < rawCands.length; qi++) {
    if (cands.indexOf(rawCands[qi]) < 0) { cands.push(rawCands[qi]); }
  }
  var stamp = Date.now();
  var ext = (String(srcPath).match(/\.([a-z0-9]+)$/i) || [, "raw"])[1].toLowerCase();
  var fails = [], t0 = Date.now(), copyMs = 0;
  for (var ci = 0; ci < cands.length; ci++) {
    var dir = cands[ci];
    try { if (!fs.existsSync(dir)) { fs.mkdirSync(dir, { recursive: true }); } } catch (e) { fails.push(dir + " 不可写"); continue; }
    var work = path.join(dir, "src_" + stamp + "_" + ci + "." + ext);
    try { var tc = Date.now(); fs.copyFileSync(srcPath, work); if (!copyMs) { copyMs = Date.now() - tc; } }
    catch (e) { fails.push(dir + " 复制失败"); continue; }
    var args = ["-T", "-w", "-H", "2", "-q", "3", "-o", "1"];
    if (opt.half) { args.push("-h"); }
    args.push(work);
    var r = cp.spawnSync(bin, args, { windowsHide: true, timeout: 120000, encoding: "utf8", cwd: dir });
    var out = work + ".tiff";
    var ok = fs.existsSync(out) && fs.statSync(out).size > 1024;
    try { fs.unlinkSync(work); } catch (e2) { }
    if (ok) {
      // dcraw 写的 TIFF 带 LibRaw 私有 ICC（"sRGB gamma 2.222 toe slope 4.5"），
      // PS 27.4 打开时会卡在「指定配置文件」/存盘弹「存储副本」。
      // 用 fl_tiff 重写一张无 ICC 的干净 8bit TIFF（像素不动），PS 即可零弹窗打开。
      var fin = path.join(dir, "flraw_" + stamp + ".tiff");
      var rewriteMs = 0;
      try {
        var tw = Date.now();
        var im = TIFF.readTiff(out);
        TIFF.writeTiff(fin, im.w, im.h, im.px);
        rewriteMs = Date.now() - tw;
        try { fs.unlinkSync(out); } catch (e0) { }
      } catch (e1) {
        try { if (fs.existsSync(fin)) { fs.unlinkSync(fin); } } catch (e2) { }
        try { fs.copyFileSync(out, fin); } catch (e3) { }
      }
      return { path: fin, ms: Date.now() - t0, copyMs: copyMs, rewriteMs: rewriteMs, dir: dir, src: srcPath };
    }
    var msg = r ? String(r.stdout || "") + String(r.stderr || "") : "";
    fails.push(dir + " → " + msg.replace(/\s+/g, " ").trim().slice(0, 90));
    try { if (fs.existsSync(out)) { fs.unlinkSync(out); } } catch (e3) { }
  }
  throw new Error("RAW 解码失败（3 个临时目录都写不出）：" + fails.join(" | "));
}

function portraitFile(basePath, outPath, opt) {
  opt = opt || {};
  var img = /\.tiff?$/i.test(basePath) ? TIFF.readTiff(basePath) : LX.readBmp(basePath);
  var px = Buffer.from(img.px);
  var t0 = Date.now();
  FG.portrait(px, img.w, img.h, 3, 0, {
    skinSmooth: Number(opt.skinSmooth) || 0,
    skinBright: Number(opt.skinBright) || 0,
    eyeSharp: Number(opt.eyeSharp) || 0,
    skinTier: Number(opt.skinTier) || 0
  });
  TIFF.writeTiff(outPath, img.w, img.h, px);
  return { path: outPath, ms: Date.now() - t0, w: img.w, h: img.h };
}

function bakeAll(basePath, outPath, opt) {
  var t0 = Date.now(), ms = {};
  var img = /\.tiff?$/i.test(basePath) ? TIFF.readTiff(basePath) : LX.readBmp(basePath);
  var w = img.w, h = img.h, n = w * h, px = img.px, i;
  opt = opt || {};

  // ---- 1) 3D LUT（四面体 + lutOpacity 线性混合）----
  var g = null, lutP = 0;
  if (opt.lut) {
    var t1 = Date.now();
    var txt = fs.readFileSync(opt.lut, "utf8");
    var pp = LX.parseLutText(txt, /.cube$/i.test(opt.lut));
    g = { size: pp.size, data: LX.buildGrid(pp.raw, pp.size, pp.scale, LX.chooseOrder(pp.raw)) };
    lutP = Math.max(0, Math.min(100, (opt.lutOpacity === undefined ? 100 : opt.lutOpacity))) / 100;
    ms.lutGrid = Date.now() - t1;
  }

  // ---- 1b) R6 人像精修（高低频）：必须在 LUT / 色彩 / 颗粒之前 ----
  var ps = Number(opt.skinSmooth) || 0, pb = Number(opt.skinBright) || 0, pe = Number(opt.eyeSharp) || 0;
  if (opt.usePortrait && (ps || pb || pe)) {
    var tPo = Date.now();
    FG.portrait(px, w, h, 3, 0, { skinSmooth: ps, skinBright: pb, eyeSharp: pe, skinTier: Number(opt.skinTier) || 0 });
    ms.portrait = Date.now() - tPo;
  }

  // ---- 2) 与 filmCanvas 100% 同源的整链：sonyFix → 智能测光 → 33³ finalGrid（LUT+白平衡+影调+色彩密度+暗房+分离） ----
  var t2 = Date.now();
  // 索尼去黄绿前置校准（进 LUT 之前）
  if (opt.sonyFix > 0) { FG.sonyFix(px, w, h, opt.sonyFix); }
  // 智能测光：用像素实测 p5/p50/p95 推安全 EV / 高光保护
  // R6 缺陷 2：前端字段是 rawAutoMeter，这里原来读 rawAuto（烘焙测光成死代码）；两边都认，主用 rawAutoMeter
  var meter = null;
  var wantMeter = (opt.rawAutoMeter !== undefined) ? !!opt.rawAutoMeter : !!opt.rawAuto;
  if (wantMeter) {
    meter = FG.autoMeter(px, w, h);
    opt.exposure = (Number(opt.exposure) || 0) + meter.ev;
    opt.highlight = (Number(opt.highlight) || 0) + meter.hi;
  }
  var grid = FG.buildGrid(opt, g);
  FG.applyGrid(px, w, h, grid);
  ms.grade = Date.now() - t2;
  ms.meter = meter ? meter.notes : "off";

  // ---- 3) 显影液微反差（R6：改成与 host.jsx flClarity 完全同口径的 7 点 S 曲线 + 层不透明度）----
  var clar = Number(opt.clarity) || 0;
  if (clar) {
    var t3 = Date.now();
    // R6 缺陷 9：这里原来调的是全局 7 点 S 曲线，前端是 1/4 缓冲局部高通 → 两边原理不同。
    // 统一走 fl_grade.clarity（内部自带 boxBlurF，负值也已修好）。
    FG.clarity(px, w, h, clar);
    ms.clarity = Date.now() - t3;
  }

  // ---- 4) 光晕 / 柔焦：1024 小图算 plate，放大 Screen 混合 ----
  var t4 = Date.now();
  if ((Number(opt.halation) || 0) > 0 || (Number(opt.diffusion) || 0) > 0) {
    var sm = downscale(img, 1024);
    var pl = null;
    if ((Number(opt.halation) || 0) > 0) {
      var knee = opt.knee ? Number(opt.knee) : p95Lum(sm);
      knee = Math.min(246, Math.max(120, knee));
      var gpl = glowPlates(sm, knee, opt.halRadius, opt.halation, opt.tintInner || [1.0, 0.14, 0.04], opt.tintOuter || [1.0, 0.58, 0.22], opt.haloEdge);
      var wIn = Math.min(92, Number(opt.halation) * 0.9) / 100, wOut = Math.min(88, Number(opt.halation) * 0.6) / 100;
      var sp2 = (Number(opt.diffusion) || 0) > 0 ? softPlate(sm, opt.diffusion) : null;
      var wSoft = Math.min(70, Number(opt.diffusion) * 0.5) / 100;
      var merged = sp2 ? screenMerge(gpl.outer, sp2, wOut, wSoft) : screenMerge(gpl.outer, gpl.outer, wOut, 0);
      pl = screenMerge(gpl.inner, merged, wIn, 1);
    } else {
      pl = softPlate(sm, opt.diffusion);
    }
    // 放大 + Screen 混合（与多层模式的 light.tif 走同一份数学）
    var kx = sm.w / w, ky = sm.h / h;
    for (var y4 = 0; y4 < h; y4++) {
      var sy4 = Math.floor(y4 * ky); if (sy4 >= sm.h) { sy4 = sm.h - 1; }
      for (var x4 = 0; x4 < w; x4++) {
        var sx4 = Math.floor(x4 * kx); if (sx4 >= sm.w) { sx4 = sm.w - 1; }
        var ps = (sy4 * sm.w + sx4) * 3, pd = (y4 * w + x4) * 3;
        px[pd] = 255 - (255 - px[pd]) * (255 - pl.px[ps]) / 255;
        px[pd + 1] = 255 - (255 - px[pd + 1]) * (255 - pl.px[ps + 1]) / 255;
        px[pd + 2] = 255 - (255 - px[pd + 2]) * (255 - pl.px[ps + 2]) / 255;
      }
    }
  }
  ms.glow = Date.now() - t4;

  // ---- 5) 银盐颗粒（512 母版平铺 + H&D 包络，同 run 里的同一套）----
  var t5 = Date.now();
  var grain = Number(opt.grain) || 0;
  if (grain > 0) {
    var monoG = (opt.grainMono === undefined) ? true : !!opt.grainMono;
    var tile = grainTile(opt.grainStyle || "fine_100", !monoG, 20261125);
    var hdW = opt.grainEnvelope === false ? null : hdEnvelope(img);
    // 缺陷 10：H&D 高光衰减已经在 tileToCanvas(hdW) 里乘过一次，这里绝不能再乘一遍
    var plate = tileToCanvas(tile, w, h, opt.crop || "135", hdW);
    var amp = grain / 100 * 1.5;
    for (var i5 = 0; i5 < n; i5++) {
      var b5 = i5 * 3;
      if (monoG) {
        var add = (plate.px[b5] - 128) * amp;
        px[b5] = px[b5] + add; px[b5 + 1] = px[b5 + 1] + add; px[b5 + 2] = px[b5 + 2] + add;
      } else {
        // 彩色颗粒：三个通道各用各的散度，不能拿 R 通道一个值糊到 RGB（那样会退化成黑白）
        px[b5] = px[b5] + (plate.px[b5] - 128) * amp;
        px[b5 + 1] = px[b5 + 1] + (plate.px[b5 + 1] - 128) * amp;
        px[b5 + 2] = px[b5 + 2] + (plate.px[b5 + 2] - 128) * amp;
      }
    }
    ms.grain = Date.now() - t5;
  }

  // ---- 6) 暗角 + 暗房烧边（椭圆遮罩，中心不动）----
  var t6 = Date.now();
  var vig = Number(opt.vignette) || 0;
  if (vig > 0 || opt.vigBurn) {
    var vr = Number(opt.vigRadius); if (!(vr > 0)) { vr = 0.46; }
    var vf = Number(opt.vigFeather); if (!(vf > 0)) { vf = 0.18; }
    var vcy = Number(opt.vigCenterY); if (!(vcy > 0)) { vcy = 0.5; }
    var vcx = Number(opt.vigCenterX); if (!(vcx > 0)) { vcx = 0.5; }
    var vrd = Number(opt.vigRound) || 0; if (vrd > 100) { vrd = 100; }
    var rk = vrd / 100;
    var ry = h * vr * (1 - rk) + w * vr * rk, rx = w * vr;
    var fe = Math.min(w, h) * vf;
    // ★ R8 S4：与 filmCanvas 同一条剖面（按 PS 27.4 真机 160 灰底实测重标定）
    //   暗从 rr≈0.21 淡入、rr=1 约 0.57×op、四角 0.93×op 封顶；feather 只控制斜坡长度（越大越柔、起暗越早）
    var r0V = Math.max(0.08, 1 - 4.4 * vf), r1V = 1.38 + 0.78 * vf;
    if (r1V < r0V + 0.25) { r1V = r0V + 0.25; }
    var op = vig / 100, burn = opt.vigBurn ? 0.35 : 0;
    for (var y6 = 0; y6 < h; y6++) {
      for (var x6 = 0; x6 < w; x6++) {
        var dx6 = (x6 - w * vcx) / rx, dy6 = (y6 - h * vcy) / ry;
        var rr = Math.sqrt(dx6 * dx6 + dy6 * dy6);
        var k6 = (rr - r0V) / (r1V - r0V);
        k6 = k6 < 0 ? 0 : (k6 > 1 ? 1 : k6);
        k6 = Math.pow(k6, 1.15);
        if (k6 > 0.94) { k6 = 0.94; }
        var b6 = (y6 * w + x6) * 3;
        if (op > 0) {
          var dk6 = 1 - op * k6;
          px[b6] *= dk6; px[b6 + 1] *= dk6; px[b6 + 2] *= dk6;
        }
        if (burn > 0 && k6 > 0.05) {
          // 缺陷 8：标准 Soft Light（PS BlendMode.SOFTLIGHT）：b = 炭灰 24/255 < 0.5
          //   B(a,b) = a - (1-2b)·a·(1-a)  ≡  2ab + a²(1-2b)
          // 原来那种「线性混炭灰」在暗灰角部会反向提亮，已废弃。
          var bl6 = burn * k6, bN6 = 24 / 255, two6 = 2 * bN6, one26 = 1 - 2 * bN6;
          for (var ch6 = 0; ch6 < 3; ch6++) {
            var a6 = px[b6 + ch6] / 255;
            var sl6 = a6 * two6 + a6 * a6 * one26;
            var ov6 = (a6 * (1 - bl6) + sl6 * bl6) * 255;
            px[b6 + ch6] = ov6 < 0 ? 0 : (ov6 > 255 ? 255 : ov6);
          }
        }
      }
    }
    ms.vignette = Date.now() - t6;
  }

  var t7 = Date.now();
  writeImg(outPath, w, h, px);
  ms.write = Date.now() - t7;
  ms.total = Date.now() - t0;
  return { w: w, h: h, path: outPath, ms: ms };
}

// R6 缺陷 7：多层（非 fastFlat）出片时，把 sonyFix / 智能测光 EV / 人像磨皮这些「必须算像素」的
//   前置动作统一做成一张前处理底图，PS 只在组底置入一次（后续 LUT/曲线/颗粒层全压在它上面）。
//   返回 { path, ms, ev, hi }；调用方负责把 ev 从 opts.exposure 扣掉、把 hi 加到 opts.highlight，
//   并在 flApply 里打 prefaced 标记，避免 PS 端再算一遍 → 防双倍叠加。
function prefaceFile(basePath, outPath, opt) {
  opt = opt || {};
  var t0 = Date.now(), ms = {};
  var img = /\.tiff?$/i.test(basePath) ? TIFF.readTiff(basePath) : LX.readBmp(basePath);
  var w = img.w, h = img.h, n = w * h, px = Buffer.from(img.px), i, b3;
  var sf = Number(opt.sonyFix) || 0;
  if (sf > 0) { var tS = Date.now(); FG.sonyFix(px, w, h, sf); ms.sonyFix = Date.now() - tS; }
  var ev = Number(opt.exposure) || 0, hi = 0, meter = null;
  if (opt.rawAutoMeter) {
    var tM = Date.now();
    meter = FG.autoMeter(px, w, h);
    ev += Number(meter.ev) || 0;
    hi = Number(meter.hi) || 0;
    ms.meter = Date.now() - tM;
  }
  if (ev !== 0) {
    var tE = Date.now(), g = Math.pow(2, ev), c = 0;
    for (i = 0; i < n; i++) {
      b3 = i * 3;
      c = px[b3] * g; px[b3] = c < 0 ? 0 : (c > 255 ? 255 : c);
      c = px[b3 + 1] * g; px[b3 + 1] = c < 0 ? 0 : (c > 255 ? 255 : c);
      c = px[b3 + 2] * g; px[b3 + 2] = c < 0 ? 0 : (c > 255 ? 255 : c);
    }
    ms.exposure = Date.now() - tE;
  }
  var ps = Number(opt.skinSmooth) || 0, pb = Number(opt.skinBright) || 0, pe = Number(opt.eyeSharp) || 0;
  if (opt.usePortrait && (ps || pb || pe)) {
    var tP = Date.now();
    FG.portrait(px, w, h, 3, 0, { skinSmooth: ps, skinBright: pb, eyeSharp: pe, skinTier: Number(opt.skinTier) || 0 });
    ms.portrait = Date.now() - tP;
  }
  var tW = Date.now();
  TIFF.writeTiff(outPath, w, h, px);
  ms.write = Date.now() - tW;
  ms.total = Date.now() - t0;
  return { path: outPath, w: w, h: h, ev: ev, hi: hi, ms: ms, meter: meter ? meter.notes : null };
}

module.exports = { decodeRaw: decodeRaw, run: run, bakeAll: bakeAll, grainTile: grainTile, tileToCanvas: tileToCanvas, hdEnvelope: hdEnvelope, p95Lum: p95Lum, screenMerge: screenMerge, boxBlur: boxBlur, glowPlates: glowPlates, softPlate: softPlate, downscale: downscale , portraitFile: portraitFile, prefaceFile: prefaceFile };
