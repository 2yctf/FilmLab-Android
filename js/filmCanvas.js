/* filmCanvas.js —— 前端实时预演引擎（不碰 PS 主文档，所以不会黑屏/闪）
 *
 * 做的事：拿一张 PS 导出的 780px 基准小图，在 Canvas 上按当前参数合成
 *   LUT 近似曲线 → 高光压缩 → 光晕 → 颗粒 → 暗角
 * 得到接近 flApply 的观感（是近似，不是像素级一致；需要精确结果时再点「PS 实样」）。
 *
 * API：window.FilmCanvas
 *   setBaseline(img, meta)     传入 Image（基准图）与 {path,w,h}
 *   render(canvas, opts)       按参数画进目标 canvas；返回耗时 ms
 *   thumb(opts, edge)          返回 dataURL（用于卡片小样），edge 默认 200
 *   lutReady / setLut(curves)  设置三通道曲线（来自 host 的 flLutAx）
 */
window.FilmCanvas = (function () {
  "use strict";

  var base = null;          // HTMLImageElement
  var baseMeta = null;
  var baseCanvas = null;    // 离屏
  var baseData = null;      // ImageData（原图）
  var _baseSeq = 0;         // 缺陷 12：底图换代号，前处理缓存靠它失效
  var _preCache = null;     // { key, w, h, px } 780px 的 sonyFix+portrait 结果
  var lut = null;           // {r:[256],g:[256],b:[256]}
  var lut3d = null;         // {size:N, data:Float32Array(N*N*N*3)} 真 3D LUT（.cube/.3dl）
  var calib = null;         // PS 真成片校准 {gain:[gr,gg,gb], off:[or,og,ob]}
  // ★ R6：33³ 最终网格（finalGrid）参数指纹缓存 —— 只拖颗粒/光晕/柔焦/漏光/暗角时直接复用
  var _fgKey = "", _fgGrid = null, _lutVer = 0;
  var kneeCache = null;     // 原图 95 分位亮度（0-255）
  var noise = null;         // 预生成噪声
  var lastMs = 0;

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }

  // ★ R8 S1.1：chromeCoef / chromeGate / skinCoef 的本地兜底（与 fl_grade.js 同式；正常路径走 window.FLGrade）
  var _SS = function (v, a, b) { var t = (v - a) / (b - a); return t <= 0 ? 0 : (t >= 1 ? 1 : t * t * (3 - 2 * t)); };
  var _CK = [[45, 8], [75, 28], [135, 24], [195, 26], [285, 26], [315, 16]];
  function _chromeCoefLocal(hDeg) {
    if (!isFinite(hDeg)) { return 0; }
    var h = hDeg % 360; if (h < 0) { h += 360; }
    var K = _CK, i, a = null, b, span, t, w, u;
    if (h < K[0][0]) { h += 360; }
    for (i = 0; i < K.length - 1; i++) { if (h >= K[i][0] && h < K[i + 1][0]) { a = K[i]; b = K[i + 1]; break; } }
    if (!a) { a = K[K.length - 1]; b = [K[0][0] + 360, K[0][1]]; }
    span = b[0] - a[0]; t = (h - a[0]) / span;
    w = 26 / span; if (w > 1) { w = 1; }
    u = (t - 0.5) / w + 0.5;
    u = u <= 0 ? 0 : (u >= 1 ? 1 : u * u * (3 - 2 * u));
    return a[1] + (b[1] - a[1]) * u;
  }
  function _chromeGateLocal(v) { return _SS(v, 0.015, 0.100) * (1 - _SS(v, 0.900, 0.985)); }

// R1：HSL 转换（0–255 RGB ↔ H(0–1)/S/L）—— 与 PS 原生 Hue/Sat 的彩度轴一致
function rgb2hsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  var mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
  var mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
  var l = (mx + mn) / 2, s = 0, h = 0, d = mx - mn;
  if (d > 0.00001) {
    s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
    if (mx === r) { h = ((g - b) / d) % 6; }
    else if (mx === g) { h = (b - r) / d + 2; }
    else { h = (r - g) / d + 4; }
    h /= 6;
    if (h < 0) { h += 1; }
  }
  return [h, s, l];
}
function hsl2rgb(h, s, l) {
  if (s <= 0) { var v0 = l * 255; return [v0, v0, v0]; }
  var q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  var pp = 2 * l - q;
  function hue(t) {
    if (t < 0) { t += 1; }
    if (t > 1) { t -= 1; }
    if (t < 1 / 6) { return pp + (q - pp) * 6 * t; }
    if (t < 1 / 2) { return q; }
    if (t < 2 / 3) { return pp + (q - pp) * (2 / 3 - t) * 6; }
    return pp;
  }
  return [hue(h + 1 / 3) * 255, hue(h) * 255, hue(h - 1 / 3) * 255];
  }

  // ★ R5 提速：主循环里不再 new 数组 —— 三组 scratch 变量 + 标量内联版本
  var _hH = 0, _hS = 0, _hL = 0, _oR = 0, _oG = 0, _oB = 0, _vV = 0, _CROP_SCALE = { "135": 1.15, "120": 0.82, "4x5": 0.58 };
  function rgb2hslIn(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    var mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
    var mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
    var l = (mx + mn) / 2, s = 0, h = 0, d = mx - mn;
    if (d > 0.00001) {
      s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
      if (mx === r) { h = ((g - b) / d) % 6; } else if (mx === g) { h = (b - r) / d + 2; } else { h = (r - g) / d + 4; }
      h /= 6; if (h < 0) { h += 1; }
    }
    _hH = h; _hS = s; _hL = l;
  }
  function hueAt(t, q, pr) {
    if (t < 0) { t += 1; } if (t > 1) { t -= 1; }
    if (t < 1 / 6) { return pr + (q - pr) * 6 * t; }
    if (t < 1 / 2) { return q; }
    if (t < 2 / 3) { return pr + (q - pr) * (2 / 3 - t) * 6; }
    return pr;
  }
  function hsl2rgbIn(h, s, l) {
    if (s <= 0) { var v0 = l * 255; _oR = v0; _oG = v0; _oB = v0; return; }
    var q = l < 0.5 ? l * (1 + s) : l + s - l * s, pr = 2 * l - q;
    _oR = hueAt(h + 1 / 3, q, pr) * 255; _oG = hueAt(h, q, pr) * 255; _oB = hueAt(h - 1 / 3, q, pr) * 255;
  }
  function rgb2hsvIn(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    var mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
    var mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
    var d = mx - mn, h = 0, s = mx > 0.00001 ? d / mx : 0;
    if (d > 0.00001) {
      if (mx === r) { h = ((g - b) / d) % 6; } else if (mx === g) { h = (b - r) / d + 2; } else { h = (r - g) / d + 4; }
      h /= 6; if (h < 0) { h += 1; }
    }
    _hH = h; _hS = s; _vV = mx;
  }
  function hsv2rgbIn(h, s, v) {
    var c = v * s, x = c * (1 - Math.abs(((h * 6) % 2) - 1)), m = v - c;
    var rr, gg, bb, seg = (h * 6) | 0;
    if (seg === 0) { rr = c; gg = x; bb = 0; }
    else if (seg === 1) { rr = x; gg = c; bb = 0; }
    else if (seg === 2) { rr = 0; gg = c; bb = x; }
    else if (seg === 3) { rr = 0; gg = x; bb = c; }
    else if (seg === 4) { rr = x; gg = 0; bb = c; }
    else { rr = c; gg = 0; bb = x; }
    _oR = (rr + m) * 255; _oG = (gg + m) * 255; _oB = (bb + m) * 255;
  }

  function setBaseline(img, meta) {
    base = img;
    baseMeta = meta || null;
    var w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
    baseCanvas = document.createElement("canvas");
    baseCanvas.width = w; baseCanvas.height = h;
    var c = baseCanvas.getContext("2d");
    c.drawImage(img, 0, 0, w, h);
    baseData = c.getImageData(0, 0, w, h);
    _baseSeq++;
    _preCache = null;
    kneeCache = null;
    buildNoise(w, h);
  }

  function hasBaseline() { return !!baseData; }
  function meta() { return baseMeta; }

  function setLut(curves) { lut = curves || null; _lutVer++; }
  function clearLut() { lut = null; }

  // R2：真 3D LUT（.cube/.3dl 由 workbench 用 Node 解析成 Float32Array，索引 (b,g,r)，r 变化最快）
  function setLut3D(t) { lut3d = (t && t.data && t.size) ? t : null; _lutVer++; }
  function clearLut3D() { lut3d = null; _lutVer++; }
  function hasLut3D() { return !!lut3d; }

  // 四面体插值（Kang 六种排序分支）：比三线性准，斜对角灰轴不会有阶梯色偏
  function tetra3d(g, r, gg, b, out) {
    var n = g.size, d = g.data, mx = n - 1;
    var fr = clamp(r, 0, 255) / 255 * mx, fg = clamp(gg, 0, 255) / 255 * mx, fb = clamp(b, 0, 255) / 255 * mx;
    var i0 = Math.floor(fr), j0 = Math.floor(fg), k0 = Math.floor(fb);
    if (i0 > mx - 1) { i0 = mx - 1; }
    if (j0 > mx - 1) { j0 = mx - 1; }
    if (k0 > mx - 1) { k0 = mx - 1; }
    var dr = fr - i0, dg = fg - j0, db = fb - k0;
    // ★ R5：原来每像素 new 一个 off() 闭包 → 现在纯算术偏移
    var st3 = 3, stj = n * 3, stk = n * n * 3, base = ((k0 * n + j0) * n + i0) * 3;
    var o000 = base, o111 = base + st3 + stj + stk;
    var oA = o000, oB, oC, oD = o111, wA, wB, wC, wD;
    if (dr >= dg) {
      if (dg >= db) { oB = base + st3; oC = base + st3 + stj; wA = 1 - dr; wB = dr - dg; wC = dg - db; wD = db; }
      else if (dr >= db) { oB = base + st3; oC = base + st3 + stk; wA = 1 - dr; wB = dr - db; wC = db - dg; wD = dg; }
      else { oB = base + stk; oC = base + st3 + stk; wA = 1 - db; wB = db - dr; wC = dr - dg; wD = dg; }
    } else {
      if (db >= dg) { oB = base + stk; oC = base + stk + stj; wA = 1 - db; wB = db - dg; wC = dg - dr; wD = dr; }
      else if (db >= dr) { oB = base + stk; oC = base + stj + stk; wA = 1 - db; wB = db - dr; wC = dr - dg; wD = dg; }
      else { oB = base + stj; oC = base + stj + stk; wA = 1 - dg; wB = dg - db; wC = db - dr; wD = dr; }
    }
    out[0] = d[oA] * wA + d[oB] * wB + d[oC] * wC + d[oD] * wD;
    out[1] = d[oA + 1] * wA + d[oB + 1] * wB + d[oC + 1] * wC + d[oD + 1] * wD;
    out[2] = d[oA + 2] * wA + d[oB + 2] * wB + d[oC + 2] * wC + d[oD + 2] * wD;
  }
  function setCalib(c) { calib = (c && (c.gain || c.points)) ? c : null; _lutVer++; }
  // ★ R6：finalGrid 指纹 —— 全量校验所有会影响网格的 1D 表 + 白平衡表 + LUT 版本 + 颜色算子参数
  function _tabSig(t) {
    var v = 0, i;
    for (i = 0; i < 256; i++) { v = (v + t[i] * (i + 7)) % 1e9; }
    return Math.round(v * 1000);
  }
  function _fgKeyOf(tabR, tabG, tabB, wbR, wbG, wbB, lutP, satGain, sVib, chromeK, drStr, spStr) {
    return [
      _tabSig(tabR), _tabSig(tabG), _tabSig(tabB),
      _tabSig(wbR), _tabSig(wbG), _tabSig(wbB),
      Math.round(lutP * 1000), _lutVer,
      Math.round(satGain * 1000), Math.round(sVib * 100), Math.round(chromeK * 1000),
      drStr, spStr
    ].join("|");
  }

  function weightOf(o) {
    var v = (Number(o.strength === undefined ? 100 : o.strength) / 100) * 0.4 +
            (Number(o.grain) || 0) / 30 * 0.2 +
            (Number(o.halation) || 0) / 100 * 0.2 +
            (Number(o.vignette) || 0) / 100 * 0.2;
    v += (Number(o.leak) || 0) / 100 * 0.1 + (Number(o.fade) || 0) / 100 * 0.1;
    return v < 0 ? 0 : (v > 1 ? 1 : v);
  }
  function resolveCalib(o) {
    if (!calib) { return null; }
    if (calib.gain) { return calib; }
    var pts = calib.points;
    if (!pts || !pts.length) { return null; }
    var wv = weightOf(o), i, a = pts[0], b = pts[0];
    if (wv <= pts[0].w) { return pts[0]; }
    for (i = 0; i < pts.length - 1; i++) {
      if (wv >= pts[i].w && wv <= pts[i + 1].w) { a = pts[i]; b = pts[i + 1]; break; }
    }
    if (wv > pts[pts.length - 1].w) { return pts[pts.length - 1]; }
    var k = (b.w - a.w) ? (wv - a.w) / (b.w - a.w) : 0;
    var gain = [], off = [];
    for (i = 0; i < 3; i++) {
      gain.push(a.gain[i] + (b.gain[i] - a.gain[i]) * k);
      off.push(a.off[i] + (b.off[i] - a.off[i]) * k);
    }
    return { gain: gain, off: off, k: k };
  }
  function getCalib() { return calib; }

  // ---------- R3：与 fl_photo.js 同源的 512 颗粒母版（同种子同算法 → 纹理一致） ----------
  var _tiles = {};
  function mulberry32(a) {
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      var t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  var BW_FILTER = {
  none: [0.30, 0.59, 0.11], yellow: [0.42, 0.50, 0.08], orange: [0.55, 0.40, 0.05],
  red: [0.72, 0.25, 0.03], green: [0.25, 0.62, 0.13]
};
var BW_SHIFT = {
  neutral: [0, 0, 0], selenium: [4, -2, 8], warm: [9, 4, -6], sepia: [14, 7, -10], cyan: [-6, 4, 10]
};
function makeTile(style, color) {
    var key = style + (color ? '_c' : '_m');
    if (_tiles[key]) { return _tiles[key]; }
    var S = 512, rnd = mulberry32(20261125), i, x, y;
    var amp = { fine_100: [0.55, 0.30, 0.15], portrait_400: [0.40, 0.38, 0.22], gritty_1600: [0.30, 0.34, 0.36] }[style] || [0.55, 0.30, 0.15];
    var sharp = { fine_100: 0.22, portrait_400: 0.14, gritty_1600: 0.10 }[style] || 0.18;
    var base = new Float32Array(S * S), octs = [1, 2, 4], oi;
    for (oi = 0; oi < 3; oi++) {
      var cell = octs[oi], gw = S / cell, gh = S / cell;
      var lat = new Float32Array(gw * gh);
      for (i = 0; i < lat.length; i++) { lat[i] = (rnd() - 0.5) * 2; }
      for (y = 0; y < S; y++) {
        var fy = y / cell, y0 = Math.floor(fy), ty = fy - y0, ya = ((y0 % gh) + gh) % gh, yb = (ya + 1) % gh;
        for (x = 0; x < S; x++) {
          var fx = x / cell, x0 = Math.floor(fx), tx = fx - x0, xa = ((x0 % gw) + gw) % gw, xb = (xa + 1) % gw;
          var v = (lat[ya * gw + xa] * (1 - tx) + lat[ya * gw + xb] * tx) * (1 - ty) + (lat[yb * gw + xa] * (1 - tx) + lat[yb * gw + xb] * tx) * ty;
          base[y * S + x] += v * amp[oi];
        }
      }
    }
    var sh = new Float32Array(S * S);
    for (y = 0; y < S; y++) {
      for (x = 0; x < S; x++) {
        var c0 = base[y * S + x];
        var up = base[((y - 1 + S) % S) * S + x], dn = base[((y + 1) % S) * S + x];
        var lf = base[y * S + ((x - 1 + S) % S)], rt = base[y * S + ((x + 1) % S)];
        sh[y * S + x] = c0 * (1 + 4 * sharp) - sharp * (up + dn + lf + rt);
      }
    }
    var maxAbs = 1e-6;
    for (i = 0; i < sh.length; i++) { if (Math.abs(sh[i]) > maxAbs) { maxAbs = Math.abs(sh[i]); } }
    var px = new Float32Array(S * S * 3);
    if (!color) {
      for (i = 0; i < S * S; i++) { var g0 = sh[i] / maxAbs; px[i * 3] = g0; px[i * 3 + 1] = g0; px[i * 3 + 2] = g0; }
    } else {
      // ★ R8 S2.3：分通道物理团簇 —— 每层用「不同的八度配比 + 不同随机种子」独立生成一张母场：
      //   绿感层压在高频（细颗粒）、红感层居中、蓝感层压在低频（粗颗粒），再各自归一到同一标准差。
      //   这样三层颗粒密度相同、尺度不同、互不相关 → 放大是彩色团簇，不是 RGB 彩虹噪点。
      var WP = [[0.45, 0.35, 0.20], [0.66, 0.24, 0.10], [0.22, 0.34, 0.44]];
      var cc2, S4 = S;
      for (cc2 = 0; cc2 < 3; cc2++) {
        var rnd3 = mulberry32(20261125 + 7919 * cc2), b3 = new Float32Array(S4 * S4), oi3, y3, x3;
        for (oi3 = 0; oi3 < 3; oi3++) {
          var cell3 = octs[oi3], gw3 = S4 / cell3, gh3 = S4 / cell3;
          var lat3 = new Float32Array(gw3 * gh3);
          for (i = 0; i < lat3.length; i++) { lat3[i] = (rnd3() - 0.5) * 2; }
          for (y3 = 0; y3 < S4; y3++) {
            var fy3 = y3 / cell3, y03 = Math.floor(fy3), ty3 = fy3 - y03, ya3 = ((y03 % gh3) + gh3) % gh3, yb3 = (ya3 + 1) % gh3;
            for (x3 = 0; x3 < S4; x3++) {
              var fx3 = x3 / cell3, x03 = Math.floor(fx3), tx3 = fx3 - x03, xa3 = ((x03 % gw3) + gw3) % gw3, xb3 = (xa3 + 1) % gw3;
              var vv5 = (lat3[ya3 * gw3 + xa3] * (1 - tx3) + lat3[ya3 * gw3 + xb3] * tx3) * (1 - ty3) +
                        (lat3[yb3 * gw3 + xa3] * (1 - tx3) + lat3[yb3 * gw3 + xb3] * tx3) * ty3;
              b3[y3 * S4 + x3] += vv5 * WP[cc2][oi3];
            }
          }
        }
        var sh3 = new Float32Array(S4 * S4);
        for (y3 = 0; y3 < S4; y3++) {
          for (x3 = 0; x3 < S4; x3++) {
            var c03 = b3[y3 * S4 + x3];
            var shp3 = sharp * [0.6, 1.0, 0.12][cc2];   // 粗颗粒层少锐化，否则高频又把它拉回白噪
            sh3[y3 * S4 + x3] = c03 * (1 + 4 * shp3) - shp3 * (b3[((y3 - 1 + S4) % S4) * S4 + x3] + b3[((y3 + 1) % S4) * S4 + x3] + b3[y3 * S4 + ((x3 - 1 + S4) % S4)] + b3[y3 * S4 + ((x3 + 1) % S4)]);
          }
        }
        var mean3 = 0, std3 = 0;
        for (i = 0; i < sh3.length; i++) { mean3 += sh3[i]; }
        mean3 /= sh3.length;
        for (i = 0; i < sh3.length; i++) { var d3 = sh3[i] - mean3; std3 += d3 * d3; }
        std3 = Math.sqrt(std3 / sh3.length) || 1e-6;
        var kk3 = 0.26 / std3;
        for (i = 0; i < sh3.length; i++) { px[i * 3 + cc2] = (sh3[i] - mean3) * kk3; }
      }
    }
    _tiles[key] = { px: px, S: S };
    return _tiles[key];
  }
  // 循环边界分通道低通 + 每通道标准差归一（返回新数组，不改入参）
  function _tilePolish(px, S, radii) {
    var out = new Float32Array(px.length), c, x, y, i, dx, dy, sum, cnt, tmp, std, mean;
    for (c = 0; c < 3; c++) {
      var r = radii[c] | 0;
      tmp = new Float32Array(S * S);
      for (y = 0; y < S; y++) {
        for (x = 0; x < S; x++) {
          sum = 0; cnt = 0;
          for (dy = -r; dy <= r; dy++) {
            var yy2 = ((y + dy) % S + S) % S;
            for (dx = -r; dx <= r; dx++) {
              var xx2 = ((x + dx) % S + S) % S;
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
      var k = 0.26 / std;   // 归一目标：三层标准差一致（0.26 ≈ 原彩色颗粒量级，不改整体强度）
      for (i = 0; i < tmp.length; i++) { out[i * 3 + c] = tmp[i] * k; }
    }
    return out;
  }
  function hdEnv(L) {
    var t2 = (L - 0.70) / 0.25; t2 = t2 < 0 ? 0 : (t2 > 1 ? 1 : t2);
    return 1 - 0.78 * t2 * t2;
  }
  // ★ R5：整条「按颜色逐像素」的处理链（饱和度 / 自然饱和度 / 色彩密度 / 暗房 / 分离色调）
  //   抽成纯函数，既能逐像素调用，也能离线烘进 33³ 3D 网格（主循环只剩一次四面体插值）。
  var _co = { satGain: 1, vib: 0, chrome: 0, hiDesat: 0, drOn: false, drW: null, drGrade: 0, drShift: null,
              spOn: false, spCR: 0, spBY: 0, spHCR: 0, spHBY: 0, wShd: null, wHi: null, tail: null };
  function flColorOps(r, g, b) {
    var satGain = _co.satGain, sVib = _co.vib, chromeK = _co.chrome;
    var s1v, hueDeg, skinK, vw, sv2, sC, lC, hDeg2, skinK2, drop;
    if (satGain !== 1) {
      rgb2hslIn(r, g, b);
      s1v = _hS * satGain;
      if (s1v > 1) { s1v = 1; } else if (s1v < 0) { s1v = 0; }
      hsl2rgbIn(_hH, s1v, _hL); r = _oR; g = _oG; b = _oB;
    }
    if (sVib !== 0) {
      rgb2hsvIn(r, g, b);
      if (_hS >= 0.003) {
        hueDeg = _hH * 360;
        skinK = (hueDeg >= 10 && hueDeg <= 48) ? 0.467 : 1;
        vw = Math.pow(1 - _hS, 1.35) * (0.02 + 1.30 * _hS) * skinK;
        sv2 = _hS + (sVib / 100) * 0.612 * vw;
        if (sv2 > 1) { sv2 = 1; } else if (sv2 < 0) { sv2 = 0; }
        hsv2rgbIn(_hH, sv2, _vV); r = _oR; g = _oG; b = _oB;
      }
    }
    if (chromeK > 0) {
      // R6 缺陷 6：原来这里是旧版「按饱和度压 HSL.L」，fl_grade.ops 已改成 PS HStr 反解的
      // 「HSV 的 V 按色带压明度」。两处必须同构，否则前端预演 ≠ 成片。
      // ★ R8 S1.1：色带硬阶跃已废，改调 fl_grade 的同一份 chromeCoef / chromeGate / skinCoef
      //   （fl_grade.js 在 index.html 里先于本文件加载 → window.FLGrade 一定在）。
      rgb2hsvIn(r, g, b);
      hDeg2 = _hH * 360;
      var FGc = (typeof window !== "undefined" && window.FLGrade) ? window.FLGrade : null;
      var wC2 = FGc && FGc.chromeGate ? FGc.chromeGate(_vV) : _chromeGateLocal(_vV);
      if (wC2 > 0.0008) {
        var coef2 = FGc && FGc.chromeCoef ? FGc.chromeCoef(hDeg2) : _chromeCoefLocal(hDeg2);
        if (coef2 > 0) {
          skinK2 = FGc && FGc.skinCoef ? FGc.skinCoef(hDeg2) : 1;
          var vv2 = _vV * (1 - (coef2 / 100) * 0.75 * chromeK * skinK2 * wC2);
          if (_vV < 0.12 && vv2 < _vV * 0.55) { vv2 = _vV * 0.55; }
          var sv3 = _hS * (1 - 0.02 * chromeK * wC2);
          hsv2rgbIn(_hH, sv3, vv2);
          r = clamp(_oR, 0, 255); g = clamp(_oG, 0, 255); b = clamp(_oB, 0, 255);
        }
      }
    }
    if (_co.hiDesat > 0) {
      // ★ R8 S2.1：与 fl_grade.ops 同一公式（232→250 收彩，朝 luma 混合不改色相，肤色 0.8 折）
      var Yh2 = 0.299 * r + 0.587 * g + 0.114 * b;
      var wd2 = _SS(Yh2, 232, 250) * _co.hiDesat;
      if (wd2 > 0.004) {
        var skinD2 = (r >= g && g >= b && (r - b) <= 60) ? 0.8 : 1;   // 暖肤区只退 80%
        var tt2 = 0.85 * wd2 * skinD2;
        r = clamp(r + (Yh2 - r) * tt2, 0, 255);
        g = clamp(g + (Yh2 - g) * tt2, 0, 255);
        b = clamp(b + (Yh2 - b) * tt2, 0, 255);
      }
    }
    if (_co.drOn) {
      var grayV = r * _co.drW[0] + g * _co.drW[1] + b * _co.drW[2];
      var t0 = clamp(grayV / 255, 0, 1);
      var t1 = clamp(0.5 + (t0 - 0.5) * (1 + 0.55 * _co.drGrade) + (t0 - 0.5) * Math.abs(t0 - 0.5) * 0.35 * _co.drGrade, 0, 1);
      var bv = t1 * 255, tail = _co.tail[(t0 * 255) | 0];
      r = bv + _co.drShift[0] * tail; g = bv + _co.drShift[1] * tail; b = bv + _co.drShift[2] * tail;
    }
    if (_co.spOn) {
      var lv2 = (r * 0.299 + g * 0.587 + b * 0.114) | 0;
      if (lv2 < 0) { lv2 = 0; } else if (lv2 > 255) { lv2 = 255; }
      var dCR = _co.wShd[lv2] * _co.spCR * 0.9 + _co.wHi[lv2] * _co.spHCR * 0.9;
      var dBY = _co.wShd[lv2] * _co.spBY + _co.wHi[lv2] * _co.spHBY;
      r += dCR + dBY * 0.55; g += dBY * 0.85 - Math.abs(dBY) * 0.12; b += -dCR - dBY * 0.55;
    }
    _oR = r; _oG = g; _oB = b;
  }

  // 分离式 O(N) Box Blur（3 通道 Float32）
  // R5：颗粒综合权重表（wgt × H&D 包络），256 级，只建一次
  var _gwt = null;
  function _grainWgtTab() {
    if (_gwt) { return _gwt; }
    _gwt = new Float32Array(256);
    for (var q = 0; q < 256; q++) {
      var L = q / 255;
      var wg = 0.14 + 0.95 * Math.pow(1 - L, 1.9) + 0.30 * Math.exp(-Math.pow((L - 0.42) / 0.30, 2));
      if (wg > 1.12) { wg = 1.12; }
      _gwt[q] = wg * hdEnv(L);
    }
    return _gwt;
  }

  // R5：颗粒噪声场（按 尺寸/风格/裁切 缓存；同参数重复预演只算一次）
  var _gfKey = "", _gf = null;
  function _grainField(w, h, opts) {
    var mono = (opts.grainMono === undefined) ? true : !!opts.grainMono;
    var key = w + "x" + h + "|" + (opts.grainStyle || "fine_100") + "|" + (opts.crop || "135") + "|" + (mono ? "m" : "c");
    if (_gfKey === key && _gf) { return _gf; }
    var tile = makeTile(opts.grainStyle || "fine_100", !mono);
    var gcell = Math.max(0.8, Math.max(w, h) * 0.00038) * (_CROP_SCALE[opts.crop] || 1.15);
    // ★ R8 S2.3：彩色颗粒必须按 RGB 三通道各自采样（旧实现把三通道求和/3 → 彩色颗粒退化成单通道）
    var out = mono ? new Float32Array(w * h) : new Float32Array(w * h * 3), tp = tile.px;
    var x, y, c;
    for (y = 0; y < h; y++) {
      var fy = y / gcell, yi = Math.floor(fy), ty = fy - yi;
      var ya = ((yi % 512) + 512) % 512, yb = (ya + 1) % 512;
      for (x = 0; x < w; x++) {
        var fx = x / gcell, xi = Math.floor(fx), tx = fx - xi;
        var xa = ((xi % 512) + 512) % 512, xb = (xa + 1) % 512;
        // ★ R8 S2.3 修正：原写法 t00 = 行*512 + 列*3 是错的索引（应该 (行*512+列)*3），
        //   三通道会互相串味、彩色颗粒退化成同一张纹理。这里按真正的像素号算偏移。
        var t00 = (ya * 512 + xa) * 3, t10 = (ya * 512 + xb) * 3, t01 = (yb * 512 + xa) * 3, t11 = (yb * 512 + xb) * 3;
        var u0 = 1 - tx, u1 = tx, v0 = 1 - ty, v1 = ty;
        if (mono) {
          out[y * w + x] = (tp[t00] * u0 + tp[t10] * u1) * v0 + (tp[t01] * u0 + tp[t11] * u1) * v1;
        } else {
          var gi3 = (y * w + x) * 3;
          for (c = 0; c < 3; c++) {
            out[gi3 + c] = (tp[t00 + c] * u0 + tp[t10 + c] * u1) * v0 + (tp[t01 + c] * u0 + tp[t11 + c] * u1) * v1;
          }
        }
      }
    }
    _gfKey = key; _gf = { mono: mono, a: out };
    return _gf;
  }

  // 单通道可分离盒式模糊（光晕高通门用；边界钳制）
  function blur1(src, w, h, r) {
    var tmp = new Float32Array(w * h), out = new Float32Array(w * h);
    var x, y, sum, cnt, i0, i1;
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

  function boxBlurF(src, w, h, r) {    if (r < 1) { return src; }
    var tmp = new Float32Array(src.length), out = new Float32Array(src.length);
    var x, y, c, sum, cnt, i0, i1;
    for (y = 0; y < h; y++) {
      for (c = 0; c < 3; c++) {
        sum = 0; cnt = 0;
        for (x = -r; x <= r; x++) { if (x >= 0 && x < w) { sum += src[(y * w + x) * 3 + c]; cnt++; } }
        for (x = 0; x < w; x++) {
          tmp[(y * w + x) * 3 + c] = sum / cnt;
          i0 = x - r; i1 = x + r + 1;
          if (i0 >= 0) { sum -= src[(y * w + i0) * 3 + c]; cnt--; }
          if (i1 < w) { sum += src[(y * w + i1) * 3 + c]; cnt++; }
        }
      }
    }
    for (x = 0; x < w; x++) {
      for (c = 0; c < 3; c++) {
        sum = 0; cnt = 0;
        for (y = -r; y <= r; y++) { if (y >= 0 && y < h) { sum += tmp[(y * w + x) * 3 + c]; cnt++; } }
        for (y = 0; y < h; y++) {
          out[(y * w + x) * 3 + c] = sum / cnt;
          i0 = y - r; i1 = y + r + 1;
          if (i0 >= 0) { sum -= tmp[(i0 * w + x) * 3 + c]; cnt--; }
          if (i1 < h) { sum += tmp[(i1 * w + x) * 3 + c]; cnt++; }
        }
      }
    }
    return out;
  }

  function buildNoise(w, h) {
    // 固定种子的伪随机，保证同一张图每次颗粒位置一致（拖动滑杆时颗粒不会乱跳）
    var n = new Uint8Array(w * h), s = 12345;
    for (var i = 0; i < n.length; i++) {
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      n[i] = (s >> 16) & 0xff;
    }
    noise = n;
  }

  function p95(imgData) {
    if (kneeCache) { return kneeCache; }
    var d = imgData.data, hist = new Array(256), i;
    for (i = 0; i < 256; i++) { hist[i] = 0; }
    var total = 0;
    for (i = 0; i < d.length; i += 4 * 7) {          // 抽样，够用且快
      var l = (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114);
      hist[l | 0]++;
      total++;
    }
    var acc = 0;
    for (i = 0; i < 256; i++) {
      acc += hist[i];
      if (acc >= total * 0.95) { break; }
    }
    kneeCache = clamp(i, 120, 246);
    return kneeCache;
  }

  function lutAt(arr, v) {
    var lo = Math.floor(v), hi = Math.min(255, lo + 1), k = v - lo;
    if (!arr) { return v; }
    return arr[lo] * (1 - k) + arr[hi] * k;
  }
  function postTone(v, g, sh, hi, fade) {
    var o = v * g;
    if (sh) { o += sh * 0.22 * (1 - o / 255); }              // 暗部抬升，保留细节
    if (hi) { var t3 = o / 255; o -= hi * 1.1 * t3 * t3 * t3; } // 只压真正的高光
    if (fade) { o += fade * 0.32 * (1 - o / 255); }           // 哑光空气感
    return o;
  }
  function lutChannel(v) {
    // 三通道曲线 + LUT 不透明度混合（与 flAddLutCurves 的思路一致）
    var l = lut || null;
    if (!l) { return null; }
    return [l.r[v], l.g[v], l.b[v]];
  }

  // 高光压缩/趾部：与 host.jsx 完全同一条曲线（R1 修 Bug B：以前两边公式不一样）
  //   [[0,1+1.2k],[64,64+1.5k],[192,192-2.2k],[255,255-1.6k]]，k = tone
  function toneCurve(v, tone) {
    var k = Number(tone) || 0;
    if (!k) { return v; }
    return pw(v, [[0, 1 + k * 1.2], [64, 64 + k * 1.5], [192, 192 - k * 2.2], [255, 255 - k * 1.6]]);
  }

  function pw(v, pts) {
    var a, b, i;
    for (i = 1; i < pts.length; i++) {
      if (v <= pts[i][0]) {
        a = pts[i - 1]; b = pts[i];
        var span = b[0] - a[0];
        return span <= 0 ? b[1] : a[1] + (b[1] - a[1]) * ((v - a[0]) / span);
      }
    }
    return pts[pts.length - 1][1];
  }
  // v2.9：与 PS 端同序的曲线近似（对比度 → 白色 → 黑色 → 去灰 → 饱和度）
  function colorGrade(v, g) {
    if (g.contrast) { v = 128 + (v - 128) * (1 + g.contrast / 100 * 0.85); }
    if (g.white) {
      v = pw(v, [[0, 0], [128, 128], [200, 200 + g.white * 0.30], [235, 235 + g.white * 0.32], [255, g.white < 0 ? 255 + g.white * 0.45 : 255]]);
    }
    if (g.black) {
      var lift = g.black * 0.55;
      v = pw(v, [[0, lift > 0 ? lift : 0], [32, 32 + lift * 0.7], [96, 96 + lift * 0.18], [160, 160], [255, 255]]);
    }
    if (g.dehaze > 0) {
      var k = g.dehaze / 100;
      v = pw(v, [[0, 2 + k * 6], [40, 40 - k * 10], [128, 128], [200, 200 + k * 8], [255, 255]]);
    }
    return clamp(v, 0, 255);
  }
  function renderTo(target, opts) {
    if (!baseData) { return 0; }
    var t0 = (performance && performance.now) ? performance.now() : Date.now();
    var w = baseData.width, h = baseData.height;
    var src = baseData.data;
    // ★ R6 前置校准：索尼去黄绿 / 人像高低频磨皮 —— 必须在 3D LUT 与颗粒之前
    var FGg = (typeof window !== "undefined" && window.FLGrade) ? window.FLGrade : null;
    var sonyA = Number(opts.sonyFix) || 0;
    var poOn = !!opts.usePortrait;
    var poS = poOn ? (Number(opts.skinSmooth) || 0) : 0;
    var poB = poOn ? (Number(opts.skinBright) || 0) : 0;
    var poE = poOn ? (Number(opts.eyeSharp) || 0) : 0;
    var poT = poOn ? Math.round(Number(opts.skinTier) || 0) : 0;   // R7 任务4：档位必须进缓存键
    if (FGg && (sonyA > 0 || poS || poB || poE)) {
      // R6 缺陷 12：开磨皮/去黄绿时，拖颗粒、暗角、LUT 滑杆不必把导向滤波全量重跑。
      // 只按「底图 + 这 6 个参数」缓存；其余滑杆直接复用。
      var _pk = _baseSeq + "|" + sonyA + "|" + (poOn ? 1 : 0) + "|" + poS + "|" + poB + "|" + poE + "|" + poT;
      if (_preCache && _preCache.key === _pk && _preCache.w === w && _preCache.h === h) {
        src = _preCache.px;
      } else {
        var pre = new Uint8ClampedArray(src.length);
        pre.set(src);
        if (sonyA > 0) { FGg.sonyFix(pre, w, h, sonyA); }
        if (poS || poB || poE) { FGg.portrait(pre, w, h, 4, 0, { skinSmooth: poS, skinBright: poB, eyeSharp: poE, skinTier: poT }); }
        _preCache = { key: _pk, w: w, h: h, px: pre };
        src = pre;
      }
    }
    var out = target.getContext("2d").createImageData(w, h);
    var dst = out.data;

    var lutP = opts.lut ? clamp(Number(opts.lutOpacity === undefined ? 100 : opts.lutOpacity), 0, 100) / 100 : 0;
    var st = clamp(Number(opts.strength === undefined ? 100 : opts.strength), 0, 100) / 100;
    var tone = Number(opts.tone) || 0;
    var grain = Number(opts.grain) || 0;
    var vig = Number(opts.vignette) || 0;
    var vigR = Number(opts.vigRadius) || 0.46;
    var vigF = Number(opts.vigFeather) || 0.18;
    var gray = opts.grainMono !== false;

    // 预生成 256 级合成表（白平衡 → LUT → 高光压缩 → 曝光 → 阴影高光 → 褪色 → 校准）
    var temp = Number(opts.temp) || 0, tintv = Number(opts.tint) || 0;
    var ev = Number(opts.exposure) || 0;
    var sh = Number(opts.shadow) || 0, hi = Number(opts.highlight) || 0;
    var fade = Number(opts.fade) || 0;
    // ★ R8 S2.4：趾部底灰（0–100，toeB 正=暖棕 / 负=冷青）
    var toeAmt = clamp(Number(opts.toeAmt) || 0, 0, 100), toeBv = clamp(Number(opts.toeB) || 0, -100, 100);
    var hiDesatK = clamp(Number(opts.hiDesat) || 0, 0, 100) / 100;
    // ★ R6 智能测光：把 RAW 原片直接锚到胶片甜区（EV 偏移 + 高光保护）
    var pMeter = (opts.rawAutoMeter && opts.rawMeter) ? opts.rawMeter : null;
    if (pMeter) { ev += Number(pMeter.ev) || 0; hi += Number(pMeter.hi) || 0; }
    // R6 缺陷 3：evGain 原来在这两行之前就算好了 → 智能测光的 EV 从来没生效，只改了高光保护
    var evGain = Math.pow(2, ev);
    var sSat = Number(opts.saturation) || 0, sVib = Number(opts.vibrance) || 0;
    var grade = { contrast: Number(opts.contrast) || 0, white: Number(opts.white) || 0, black: Number(opts.black) || 0, dehaze: Number(opts.dehaze) || 0 };
    var res = resolveCalib(opts);
    var tabR = new Float32Array(256), tabG = new Float32Array(256), tabB = new Float32Array(256);
    // R2：拆成两张表 —— wb（输入域，白平衡 256 级）与 post（输出域，影调/曝光/褪色/校准）
    //   1D LUT 路径：tab = post[ wb + (lut(wb)-wb)*lutP ]
    //   3D LUT 路径：逐像素 tetra3d(wb) → 再用 post 查一次，管道语义与 1D 完全一致
    var wbRT = new Float32Array(256), wbGT = new Float32Array(256), wbBT = new Float32Array(256);
    var postR = new Float32Array(256), postG = new Float32Array(256), postB = new Float32Array(256);
    // R1：白平衡改成锚定黑/白的乘性弧形（纯黑不再被抬成死红，纯白不爆）
    var aR = temp * 0.0022 + tintv * 0.0012;
    var aG = -tintv * 0.0018;
    var aB = -temp * 0.0022 + tintv * 0.0012;
    for (var i = 0; i < 256; i++) {
      var wArc = Math.sin(Math.PI * i / 255);
      wbRT[i] = clamp(i * (1 + aR * wArc), 0, 255);
      wbGT[i] = clamp(i * (1 + aG * wArc), 0, 255);
      wbBT[i] = clamp(i * (1 + aB * wArc), 0, 255);
      var pR = colorGrade(postTone(toneCurve(i, tone), evGain, sh, hi, fade), grade);
      var pG = colorGrade(postTone(toneCurve(i, tone), evGain, sh, hi, fade), grade);
      var pB = colorGrade(postTone(toneCurve(i, tone), evGain, sh, hi, fade), grade);
      // ★ R8 S2.4：趾部底灰（与 fl_grade.buildTables 同一份 toeChan）
      if (toeAmt) {
        var FGt = (typeof window !== "undefined" && window.FLGrade) ? window.FLGrade : null;
        if (FGt && FGt.toeChan) {
          pR = clamp(pR + FGt.toeChan(pR, toeAmt, toeBv, 0), 0, 255);
          pG = clamp(pG + FGt.toeChan(pG, toeAmt, toeBv, 1), 0, 255);
          pB = clamp(pB + FGt.toeChan(pB, toeAmt, toeBv, 2), 0, 255);
        }
      }
      if (res) {   // 用 PS 真样张算出来的每通道增益/偏移，把「试印偏暗偏浓」拉回来
        pR = pR * res.gain[0] + res.off[0];
        pG = pG * res.gain[1] + res.off[1];
        pB = pB * res.gain[2] + res.off[2];
      }
      postR[i] = pR; postG[i] = pG; postB[i] = pB;
    }
    for (var i2 = 0; i2 < 256; i2++) {
      var qR = wbRT[i2], qG = wbGT[i2], qB = wbBT[i2];
      if (lut) {
        qR = qR * (1 - lutP) + lutAt(lut.r, qR) * lutP;
        qG = qG * (1 - lutP) + lutAt(lut.g, qG) * lutP;
        qB = qB * (1 - lutP) + lutAt(lut.b, qB) * lutP;
      }
      // ★ R8 S1.2：post 表查值改线性插值（原来 `clamp(q)|0` 截断，暗部密集处丢 1 码 → 断层）
      tabR[i2] = lutAt(postR, clamp(qR, 0, 255));
      tabG[i2] = lutAt(postG, clamp(qG, 0, 255));
      tabB[i2] = lutAt(postB, clamp(qB, 0, 255));
    }

    // ★ R8 S1.2：不再单独烘 combGrid。33³ 节点只烘一次：
    //   白平衡(线性插值) → 3D LUT / 1D 曲线 → post 影调(线性插值) → 颜色算子 → finalGrid。
    //   旧路径 combGrid→tetra3d→finalGrid 会让同一节点被插值两遍，叠加 `|0` 截断后
    //   暗部密集区会被放大成可见断层（Agfa Ultra 50 这类高反差 LUT 最明显）。
    var _preCo = [0, 0, 0];
    function preAt(r0, g0, b0, out) {
      var q0 = lutAt(wbRT, r0), q1 = lutAt(wbGT, g0), q2 = lutAt(wbBT, b0);
      if (lut3d && lutP > 0.001) {
        tetra3d(lut3d, q0, q1, q2, _preCo);
        q0 = q0 + (_preCo[0] - q0) * lutP;
        q1 = q1 + (_preCo[1] - q1) * lutP;
        q2 = q2 + (_preCo[2] - q2) * lutP;
      } else if (lut && lutP > 0.001) {
        q0 = q0 * (1 - lutP) + lutAt(lut.r, q0) * lutP;
        q1 = q1 * (1 - lutP) + lutAt(lut.g, q1) * lutP;
        q2 = q2 * (1 - lutP) + lutAt(lut.b, q2) * lutP;
      }
      out[0] = lutAt(postR, clamp(q0, 0, 255));
      out[1] = lutAt(postG, clamp(q1, 0, 255));
      out[2] = lutAt(postB, clamp(q2, 0, 255));
      return out;
    }

    // R1：饱和度 / 自然饱和度改成 HSL 彩度轴运算（与 PS 原生 Hue/Sat + Vibrance 同构）
    //   以前是「围绕 128 缩放 RGB」= 变相对比度，-100 会把整张压成灰板
    //   正增益用 1.6 倍标定：真机实测 PS HStr +40 的彩度增益约 1.65、-40 约 0.60
    var satGain = sSat > 0 ? (1 + sSat / 100 * 1.6) : (1 + sSat / 100);
    if (satGain < 0.02) { satGain = 0.02; }

    // R3-B / R4 参数（与 host.jsx 同源权重）
    var chromeK = clamp(Number(opts.colorChrome) || 0, 0, 100) / 100;
    var spOn = !!opts.useSplit;
    var spCR = Number(opts.shdCR) || 0, spBY = Number(opts.shdBY) || 0;
    var spHCR = Number(opts.hiCR) || 0, spHBY = Number(opts.hiBY) || 0;
    var drOn = !!opts.useDarkroom;
    var drW = BW_FILTER[String(opts.bwFilter || "none")] || BW_FILTER.none;
    var drGrade = (Number(opts.bwGrade) || 0) / 50;
    var drShift = BW_SHIFT[String(opts.bwTone || "neutral")] || BW_SHIFT.neutral;

    // 分离色调 / 暗房的 256 级权重表
    var wShdTab = new Float32Array(256), wHiTab = new Float32Array(256), tailTab = new Float32Array(256);
    for (var wq = 0; wq < 256; wq++) {
      wShdTab[wq] = Math.pow(Math.max(0, 1 - wq / 145), 1.6);
      wHiTab[wq] = Math.pow(Math.max(0, (wq - 110) / 145), 1.6);
      tailTab[wq] = Math.pow(1 - wq / 255, 1.2);
    }

    // ★ R5：颜色算子参数注入（网格烘焙与逐像素同一份实现）
    _co.satGain = satGain; _co.vib = sVib; _co.chrome = chromeK; _co.hiDesat = hiDesatK;
    _co.drOn = drOn; _co.drW = drW; _co.drGrade = drGrade; _co.drShift = drShift;
    _co.spOn = spOn; _co.spCR = spCR; _co.spBY = spBY; _co.spHCR = spHCR; _co.spHBY = spHBY;
    _co.wShd = wShdTab; _co.wHi = wHiTab; _co.tail = tailTab;

    // ★ R5：把「1D 表 / 33³ LUT 网格 → 饱和度/自然饱和/色彩密度/暗房/分离」整条链离线烘成
    //   一张 33³ 最终颜色网格。主循环里只剩一次四面体插值 + 写像素。
    var needOps = (satGain !== 1) || (sVib !== 0) || (chromeK > 0) || (hiDesatK > 0) || drOn || spOn;
    var finalGrid = null;
    // ★ R6 缓存键：颗粒/光晕/柔焦/漏光/暗角都不进键，所以只拖这些时直接复用上一张网格
    var fkey = _fgKeyOf(tabR, tabG, tabB, wbRT, wbGT, wbBT, lutP, satGain, sVib, chromeK,
                        drOn ? (String(drW) + drShift + drGrade) : "-",
                        spOn ? (spCR + "," + spBY + "," + spHCR + "," + spHBY) : "-") + "|hd" + Math.round(hiDesatK * 100);
    if (needOps || lut3d) {
      if (_fgGrid && fkey === _fgKey) { finalGrid = _fgGrid; } else {
      var FN = 33, fmx = FN - 1, fdata = new Float32Array(FN * FN * FN * 3);
      var fk, fj, fi, fr2, fg2, fb2, tr2, tg2, tb2, fidx, fpre = [0, 0, 0];
      for (fk = 0; fk < FN; fk++) {
        fb2 = fk * 255 / fmx;
        for (fj = 0; fj < FN; fj++) {
          fg2 = fj * 255 / fmx;
          for (fi = 0; fi < FN; fi++) {
            fr2 = fi * 255 / fmx;
            preAt(fr2, fg2, fb2, fpre);   // R8：单次烘焙，wb→LUT→post 全走线性插值
            tr2 = fpre[0]; tg2 = fpre[1]; tb2 = fpre[2];
            if (needOps) { flColorOps(tr2, tg2, tb2); tr2 = _oR; tg2 = _oG; tb2 = _oB; }
            fidx = ((fk * FN + fj) * FN + fi) * 3;
            fdata[fidx] = tr2; fdata[fidx + 1] = tg2; fdata[fidx + 2] = tb2;
          }
        }
      }
      finalGrid = { size: FN, data: fdata };
        _fgKey = fkey; _fgGrid = finalGrid;
      }
    }

    // 主循环：一次插值 + 写像素（颗粒已移到 clarity 之后做）
    var noiseAmp = grain * 1.5;
    var o3 = [0, 0, 0];
    var p, j, r, g, b;
    for (p = 0, j = 0; p < src.length; p += 4, j++) {
      if (finalGrid) {
        tetra3d(finalGrid, src[p], src[p + 1], src[p + 2], o3);
        r = o3[0]; g = o3[1]; b = o3[2];
      } else {
        r = tabR[src[p]]; g = tabG[src[p + 1]]; b = tabB[src[p + 2]];
      }
      dst[p] = r < 0 ? 0 : (r > 255 ? 255 : r);
      dst[p + 1] = g < 0 ? 0 : (g > 255 ? 255 : g);
      dst[p + 2] = b < 0 ? 0 : (b > 255 ? 255 : b);
      dst[p + 3] = 255;
    }
    // R1 收尾：把「叠加光之前」的已调色像素快照留一份
    //   光晕提取与高光保护都改用这份快照（原来读 baseData = 没调色的原图，
    //   大曝光 / 暗调 LUT 下亮度判据会整体偏一档，保护点错位）
    // R3-B 显影液微反差：1/4 缓冲低通（R5：JS 块平均代替 canvas 往返，省掉两次 4MB 级 getImageData）
    var clar = Number(opts.clarity) || 0;
    if (clar) {
      var cw2 = Math.max(8, w >> 2), ch3 = Math.max(8, h >> 2);
      var cbuf = new Float32Array(cw2 * ch3 * 3), cxx, cyy, csum0, csum1, csum2, cbase, cblk;
      for (cyy = 0; cyy < ch3; cyy++) {
        for (cxx = 0; cxx < cw2; cxx++) {
          csum0 = 0; csum1 = 0; csum2 = 0;
          for (var dy = 0; dy < 4; dy++) {
            cbase = ((cyy * 4 + dy) * w + cxx * 4) * 4;
            for (var dx = 0; dx < 4; dx++) {
              cblk = cbase + dx * 4;
              csum0 += dst[cblk]; csum1 += dst[cblk + 1]; csum2 += dst[cblk + 2];
            }
          }
          var ci2 = (cyy * cw2 + cxx) * 3;
          cbuf[ci2] = csum0 / 16; cbuf[ci2 + 1] = csum1 / 16; cbuf[ci2 + 2] = csum2 / 16;
        }
      }
      var crad = Math.max(1, Math.round(Math.max(w, h) * 0.012 / 4));
      var low = boxBlurF(cbuf, cw2, ch3, crad);
      var kc2 = (clar / 100) * 1.6;
      for (cyy = 0; cyy < ch3; cyy++) {
        for (cxx = 0; cxx < cw2; cxx++) {
          var oi2 = (cyy * cw2 + cxx) * 3;
          var lv2 = (cbuf[oi2] * 0.299 + cbuf[oi2 + 1] * 0.587 + cbuf[oi2 + 2] * 0.114) / 255;
          var mm2 = 4 * lv2 * (1 - lv2);
          if (lv2 < 0.10) { mm2 *= lv2 / 0.10; } else if (lv2 > 0.88) { mm2 *= (1 - lv2) / 0.12; }
          var kk2 = kc2 * mm2;
          if (Math.abs(kk2) > 0.0005) {   // R6 缺陷 9：负清晰度原来被这行吞掉
            var dR2 = kk2 * (cbuf[oi2] - low[oi2]);
            var dG2 = kk2 * (cbuf[oi2 + 1] - low[oi2 + 1]);
            var dB2 = kk2 * (cbuf[oi2 + 2] - low[oi2 + 2]);
            for (var dy2 = 0; dy2 < 4; dy2++) {
              var pb2 = ((cyy * 4 + dy2) * w + cxx * 4) * 4;
              for (var dx2 = 0; dx2 < 4; dx2++) {
                dst[pb2]     = dst[pb2] + dR2;
                dst[pb2 + 1] = dst[pb2 + 1] + dG2;
                dst[pb2 + 2] = dst[pb2 + 2] + dB2;
                pb2 += 4;
              }
            }
          }
        }
      }
    }
    // 颗粒（R5：挪到 clarity 之后，避免微反差把颗粒锐化成数码沙粒）
    if (noiseAmp > 0) {
      var gwTab = _grainWgtTab();
      var gfld = _grainField(w, h, opts), nfield = gfld.a, gfMono = gfld.mono;
      var ng4 = noiseAmp;
      if (gfMono) {
        for (var gp4 = 0, gq4 = 0; gp4 < dst.length; gp4 += 4, gq4++) {
          var lum4 = (dst[gp4] * 0.299 + dst[gp4 + 1] * 0.587 + dst[gp4 + 2] * 0.114) | 0;
          if (lum4 < 0) { lum4 = 0; } else if (lum4 > 255) { lum4 = 255; }
          var nv4 = nfield[gq4] * gwTab[lum4] * ng4;
          dst[gp4] = dst[gp4] + nv4;
          dst[gp4 + 1] = dst[gp4 + 1] + nv4;
          dst[gp4 + 2] = dst[gp4 + 2] + nv4;
        }
      } else {
        for (var gp5 = 0, gq5 = 0; gp5 < dst.length; gp5 += 4, gq5++) {
          var lum5 = (dst[gp5] * 0.299 + dst[gp5 + 1] * 0.587 + dst[gp5 + 2] * 0.114) | 0;
          if (lum5 < 0) { lum5 = 0; } else if (lum5 > 255) { lum5 = 255; }
          var k5 = gwTab[lum5] * ng4, b5 = gq5 * 3;
          dst[gp5] = dst[gp5] + nfield[b5] * k5;
          dst[gp5 + 1] = dst[gp5 + 1] + nfield[b5 + 1] * k5;
          dst[gp5 + 2] = dst[gp5 + 2] + nfield[b5 + 2] * k5;
        }
      }
    }
    // R6 缺陷 11：原来连写三遍整图拷贝；而且不开光晕/柔焦/漏光时这份拷贝根本没人用 → 惰性分配
    var graded = null;
    function ensureGraded() {
      if (!graded) { graded = new ImageData(new Uint8ClampedArray(dst), w, h); }
      return graded;
    }

    // v3.0：高光保护 —— 亮部越亮，叠加光（光晕/漏光）越克制，避免大面积死白
    function protectHigh(pix, base, hard) {
      var n = pix.length;
      for (var i = 0; i < n; i += 4) {
        var bl = (base[i] * 0.299 + base[i + 1] * 0.587 + base[i + 2] * 0.114) / 255;
        if (bl < 0.76) { continue; }
        var t = (bl - 0.76) / 0.24;
        if (t > 1) { t = 1; }
        var keep = 1 - 0.78 * t * (hard || 1);
        if (keep < 0.10) { keep = 0.10; }
        pix[i] = base[i] + (pix[i] - base[i]) * keep;
        pix[i + 1] = base[i + 1] + (pix[i + 1] - base[i + 1]) * keep;
        pix[i + 2] = base[i + 2] + (pix[i + 2] - base[i + 2]) * keep;
      }
    }

    var hal = Number(opts.halation) || 0;
    var dif = Number(opts.diffusion) || 0;
    if (hal > 0 || dif > 0) {
      // R3：1/4 缓冲 + 分离式 Box Blur（O(N)，与半径无关）；绯红紧核 lighter + 琥珀柔晕 screen + 空气柔焦 screen
      var knee = p95(ensureGraded());
      var gs = 4;
      var gw = Math.max(8, Math.round(w / gs)), gh = Math.max(8, Math.round(h / gs));
      var gsrc = document.createElement("canvas"); gsrc.width = w; gsrc.height = h;
      gsrc.getContext("2d").putImageData(graded, 0, 0);
      var sc = document.createElement("canvas"); sc.width = gw; sc.height = gh;
      var sctx = sc.getContext("2d");
      sctx.drawImage(gsrc, 0, 0, gw, gh);
      var si = sctx.getImageData(0, 0, gw, gh), sd = si.data, n1 = gw * gh, qq;
      var lumA = new Float32Array(n1);
      for (qq = 0; qq < n1; qq++) { lumA[qq] = sd[qq * 4] * 0.299 + sd[qq * 4 + 1] * 0.587 + sd[qq * 4 + 2] * 0.114; }
      // ★ R8 S2.2：边缘梯度门（与 fl_photo.glowPlates 同一公式）——亮且边界强才出光晕，平亮区不整片泛色
      var heW = clamp(Number(opts.haloEdge === undefined ? 100 : opts.haloEdge) || 0, 0, 100) / 100;
      // ★ 光晕专用亮度缓冲 lumH（高通门只作用在 "knee" 光晕）；
      //   lumA 保持原始亮度给 "mid" 空气柔焦用 —— 否则 halation>0 且门=100 时，平亮区的柔焦会被一起关掉
      var lumH = lumA;
      if (heW > 0) {
        var lowA = blur1(lumA, gw, gh, 2), q3;
        lumH = new Float32Array(n1);
        for (q3 = 0; q3 < n1; q3++) {
          var gv3 = Math.abs(lumA[q3] - lowA[q3]);
          var tw3 = (gv3 - 3) / 12;
          tw3 = tw3 <= 0 ? 0 : (tw3 >= 1 ? 1 : tw3 * tw3 * (3 - 2 * tw3));
          lumH[q3] = lumA[q3] * ((1 - heW) + heW * tw3);
        }
      }
      var c2 = target.getContext("2d");
      c2.putImageData(out, 0, 0);
      var addGlow = function (tint, radPct, mode, alpha, wmode) {
        var buf = new Float32Array(n1 * 3), t3, a3, L, ll;
        for (t3 = 0; t3 < n1; t3++) {
          L = (wmode === "mid") ? lumA[t3] : lumH[t3];   // 柔焦用原始亮度，光晕用高通门亮度
          if (wmode === "mid") {
            ll = L / 255;
            a3 = ll < 0.42 ? 0 : (ll > 0.9 ? 1 : (ll - 0.42) / 0.48);
            a3 = a3 * (0.35 + 0.65 * (1 - Math.abs(ll - 0.62) / 0.5));
            if (a3 < 0) { a3 = 0; }
            a3 = a3 * L;                      // 柔焦取原亮度（不是二值遮罩）
          } else {
            a3 = 0;
            if (L > knee) { a3 = Math.min(1, (L - knee) / Math.max(1, 255 - knee)); }
            a3 = a3 * 255;
          }
          buf[t3 * 3] = tint[0] * a3 / 255; buf[t3 * 3 + 1] = tint[1] * a3 / 255; buf[t3 * 3 + 2] = tint[2] * a3 / 255;
        }
        var rad = Math.max(1, Math.round(radPct / 100 * Math.max(w, h) * 0.0045 / gs));
        var bl = boxBlurF(buf, gw, gh, rad);
        var img = sctx.createImageData(gw, gh), id = img.data;
        for (t3 = 0; t3 < n1; t3++) {
          id[t3 * 4] = clamp(bl[t3 * 3], 0, 255);
          id[t3 * 4 + 1] = clamp(bl[t3 * 3 + 1], 0, 255);
          id[t3 * 4 + 2] = clamp(bl[t3 * 3 + 2], 0, 255);
          id[t3 * 4 + 3] = 255;
        }
        sctx.putImageData(img, 0, 0);
        c2.save();
        c2.globalCompositeOperation = mode;
        c2.globalAlpha = clamp(alpha, 0, 1);
        c2.drawImage(sc, 0, 0, w, h);
        c2.restore();
      };
      if (hal > 0) {
        var hr = Number(opts.halRadius) || 40;
        addGlow(opts.bw ? [255, 236, 222] : [255, 36, 10], 0.38 * hr, "lighter", hal / 100 * 0.55, "knee");
        addGlow(opts.bw ? [255, 246, 236] : [255, 148, 56], 1.45 * hr, "screen", hal / 100 * 0.40, "knee");
      }
      if (dif > 0) { addGlow([255, 250, 242], 12, "screen", dif / 100 * 0.30, "mid"); }
      out = c2.getImageData(0, 0, w, h);
      dst = out.data;
      protectHigh(dst, ensureGraded().data, 1);
    } else {
      target.getContext("2d").putImageData(out, 0, 0);
    }
    var ctx = target.getContext("2d");

    // 漏光：v3.0 三层椭圆光斑按角度拉长排布，screen 叠加（和 PS 的「滤色」一致）
    //       黑白银盐自动关彩色漏光；亮部再做一次高光保护，避免整片死白
    var leak = Number(opts.leak) || 0;
    if (opts.bw) { leak = 0; }
    if (leak > 0) {
      var lc = opts.leakRGB || [255, 90, 40];
      var lx = w * clamp(Number(opts.leakX) || 0.82, 0.05, 0.95);
      var ly = h * clamp(Number(opts.leakY) || 0.28, 0.05, 0.95);
      var lr = Math.max(w, h) * clamp(Number(opts.leakR) || 0.55, 0.2, 0.9);
      var la = clamp(leak / 100, 0, 1) * 0.95;
      var ang = (Number(opts.leakAng) || 0) * Math.PI / 180;
      var ux = Math.cos(ang), uy = Math.sin(ang);
        var blobs = [[0, 0, 1.00, 1.00], [lr * 0.55, lr * 0.18, 0.62, 0.62], [-lr * 0.42, -lr * 0.12, 0.48, 0.45]];
      ctx.save();
      ctx.globalCompositeOperation = "screen";
      for (var bi = 0; bi < blobs.length; bi++) {
        var bx = lx + ux * blobs[bi][0] - uy * blobs[bi][1];
        var by = ly + uy * blobs[bi][0] + ux * blobs[bi][1];
        var br = lr * blobs[bi][2];
        var bk = blobs[bi][3];
        // 沿漏光方向拉长（大风向/斜入光的真实形态），不再是正圆一团
        var elong = 0.52 + 0.34 * Math.abs(Math.sin(ang));
        var bg = ctx.createRadialGradient(0, 0, br * 0.08, 0, 0, br);
        var ba = la * bk;
        bg.addColorStop(0, "rgba(" + lc[0] + "," + lc[1] + "," + lc[2] + "," + ba + ")");
        bg.addColorStop(0.5, "rgba(" + lc[0] + "," + lc[1] + "," + lc[2] + "," + ba * 0.5 + ")");
        bg.addColorStop(1, "rgba(" + lc[0] + "," + lc[1] + "," + lc[2] + ",0)");
        ctx.save();
        ctx.translate(bx, by);
        ctx.rotate(ang);
        ctx.scale(1 / elong, elong);
        ctx.fillStyle = bg;
        ctx.fillRect(-br, -br, br * 2, br * 2);
        ctx.restore();
      }
      ctx.restore();
      out = ctx.getImageData(0, 0, w, h);
      protectHigh(out.data, ensureGraded().data, 1);     // 与光晕同一判据（已调色快照）
      ctx.putImageData(out, 0, 0);
    }

    // 暗角：先铺最暗底，再把「白 → 暗」的椭圆渐变打上去，最后正片叠底
    // 这样圆度（椭圆/正圆）和四角都能同时成立
    if (vig > 0) {
      var rad2 = clamp(vigR, 0.28, 0.62);
      var feather = clamp(vigF, 0.04, 0.36);
      var rnd2 = clamp(Number(opts.vigRound) || 0, 0, 100) / 100;
      var vcx = Number(opts.vigCenterX) || 0.5, vcy = Number(opts.vigCenterY) || 0.5;
      var cx = w * vcx, cy = h * vcy;
      var rxPx = w * rad2, ryPx = h * rad2 * (1 - rnd2) + w * rad2 * rnd2;
      // ★ R8 S4：暗角剖面按 PS 27.4 真机实测重标定（160 灰底，横/竖各一张，取 PS「暗角」图层像素）
      //   实测：暗从 rr≈0.21 起淡入（不是等到 r=1 边界），rr=1 处约 0.34/0.6 → 0.57×op，
      //         四角 rr≈1.54 处 0.93×op 封顶（op=60 时 97/160 = 0.606 亮度）。
      //   旧版两处硬伤在 S4 已撤：①0.55 强度硬顶（四角明显比 PS 亮 25%）②羽化全放椭圆外侧（中景不暗）。
      var opV = clamp(vig / 100, 0, 1);
      var r0V = Math.max(0.08, 1 - 4.4 * feather);
      var r1V = 1.38 + 0.78 * feather;
      if (r1V < r0V + 0.25) { r1V = r0V + 0.25; }
      var ov = document.createElement("canvas"); ov.width = w; ov.height = h;
      var oc = ov.getContext("2d");
      oc.fillStyle = "rgb(255,255,255)";
      oc.fillRect(0, 0, w, h);
      oc.save();
      oc.translate(cx, cy); oc.scale(Math.max(1, rxPx), Math.max(1, ryPx));
      // 单位空间（scale 已把 1 映射成 rxPx/ryPx）里 rr=1 就是椭圆边界；用 23 段折线近似幂曲线
      var R2 = 2.2;
      var g3 = oc.createRadialGradient(0, 0, 0, 0, 0, R2);
      for (var si = 0; si <= 22; si++) {
        var rrS = R2 * si / 22;
        var tS = (rrS - r0V) / (r1V - r0V);
        tS = tS < 0 ? 0 : (tS > 1 ? 1 : tS);
        var dS = Math.pow(tS, 1.15);
        if (dS > 0.94) { dS = 0.94; }
        var vS = Math.round(255 * (1 - opV * dS));
        g3.addColorStop(si / 22, "rgb(" + vS + "," + vS + "," + vS + ")");
      }
      oc.fillStyle = g3;
      oc.fillRect(-R2 - 0.1, -R2 - 0.1, (R2 + 0.1) * 2, (R2 + 0.1) * 2);
      oc.restore();
      ctx.save();
      ctx.globalCompositeOperation = "multiply";
      ctx.drawImage(ov, 0, 0);
      ctx.restore();
    }

    // R6 缺陷 8：暗房烧边（柔光）。几何与 bakeAll 的 k6 完全一致：中心 0、椭圆边界 0.56、rr≈1.35 到满。
    // 公式用标准 Soft Light（b = 炭灰 24/255，b<=0.5 分支 = 2ab + a²(1-2b)），再按 0.35*k6 混合。
    if (opts.vigBurn) {
      var vr1 = Number(opts.vigRadius) || 0.46;
      var vrd1 = clamp(Number(opts.vigRound) || 0, 0, 100) / 100;
      var ry1 = h * vr1 * (1 - vrd1) + w * vr1 * vrd1, rx1 = w * vr1;
      var cx1 = w * (Number(opts.vigCenterX) || 0.5), cy1 = h * (Number(opts.vigCenterY) || 0.5);
      var bimg = ctx.getImageData(0, 0, w, h), bd1 = bimg.data;
      var bN = 24 / 255, two = 2 * bN, one2 = 1 - 2 * bN, amtMax = 0.35;
      for (var by = 0; by < h; by++) {
        for (var bx = 0; bx < w; bx++) {
          var dx1 = (bx - cx1) / rx1, dy1 = (by - cy1) / ry1;
          var rr1 = Math.sqrt(dx1 * dx1 + dy1 * dy1);
          var k1 = (rr1 - 0.55) / 0.80;
          k1 = k1 < 0 ? 0 : (k1 > 1 ? 1 : k1);
          if (k1 <= 0.05) { continue; }
          var amt1 = amtMax * k1, bi1 = (by * w + bx) * 4;
          for (var ch1 = 0; ch1 < 3; ch1++) {
            var a1 = bd1[bi1 + ch1] / 255;
            var sl1 = a1 * two + a1 * a1 * one2;
            var ov1 = (a1 * (1 - amt1) + sl1 * amt1) * 255;
            bd1[bi1 + ch1] = ov1 < 0 ? 0 : (ov1 > 255 ? 255 : ov1);
          }
        }
      }
      ctx.putImageData(bimg, 0, 0);
    }

    // R1 修 Bug C：强度统一在最后按「原始底图 ↔ 全部效果」混合，
    //   与 PS 端 grp.opacity = strength 语义一致（影调、颗粒、光晕、漏光、暗角一起受控）
    if (st < 0.999) {
      var fin = ctx.getImageData(0, 0, w, h), fd = fin.data;
      for (var q = 0; q < fd.length; q += 4) {
        fd[q] = src[q] * (1 - st) + fd[q] * st;
        fd[q + 1] = src[q + 1] * (1 - st) + fd[q + 1] * st;
        fd[q + 2] = src[q + 2] * (1 - st) + fd[q + 2] * st;
      }
      ctx.putImageData(fin, 0, 0);
    }

    lastMs = ((performance && performance.now) ? performance.now() : Date.now()) - t0;
    return lastMs;
  }

  function thumbDataURL(opts, edge) {
    if (!baseData) { return null; }
    var e = edge || 200;
    var w = baseData.width, h = baseData.height;
    var scale = e / Math.max(w, h);
    var cw = Math.max(1, Math.round(w * scale)), ch = Math.max(1, Math.round(h * scale));
    var small = document.createElement("canvas");
    small.width = cw; small.height = ch;
    small.getContext("2d").drawImage(baseCanvas, 0, 0, cw, ch);
    renderTo(small, opts);
    try { return small.toDataURL("image/jpeg", 0.7); } catch (err) { return null; }
  }

  return {
    setBaseline: setBaseline, hasBaseline: hasBaseline, meta: meta,
    setLut: setLut, clearLut: clearLut, setCalib: setCalib, getCalib: getCalib, weightOf: weightOf,
    setLut3D: setLut3D, clearLut3D: clearLut3D, hasLut3D: hasLut3D,
    render: renderTo, thumb: thumbDataURL,
    getBase: function () { return baseCanvas; },
    drawBase: function (target) {
      if (!baseCanvas) { return false; }
      target.width = baseCanvas.width; target.height = baseCanvas.height;
      target.getContext("2d").drawImage(baseCanvas, 0, 0);
      return true;
    },
    lastMs: function () { return lastMs; },
    _test: { makeTile: makeTile, hdEnv: hdEnv, boxBlurF: boxBlurF }
  };
})();
