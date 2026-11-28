// fl_grade.js —— R6：核心像素算法沉淀层（纯标准 JS，只吃 Buffer/Uint8Array，不碰 DOM / PS / Node）
// 目标：同一份数学在「前端预览 / Node 烘焙 / 未来手机端」三处可无损复用。
// 约定：像素一律 8bit 0–255，3 通道紧密排列（Buffer[(y*w+x)*3+c]）。
// 本文件不 require 任何东西；fl_photo.js / filmCanvas.js / 手机端都可以直接用。

(function (root) {
  "use strict";

  var LUTS = {
    BW_FILTER: {
      none: [0.30, 0.59, 0.11], yellow: [0.42, 0.50, 0.08], orange: [0.55, 0.40, 0.05],
      red: [0.72, 0.25, 0.03], green: [0.25, 0.62, 0.13]
    },
    BW_SHIFT: {
      neutral: [0, 0, 0], selenium: [4, -2, 8], warm: [9, 4, -6], sepia: [14, 7, -10], cyan: [-6, 4, 10]
    }
  };

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }

  function pw(v, pts) {
    var i, a, b;
    for (i = 1; i < pts.length; i++) {
      if (v <= pts[i][0]) {
        a = pts[i - 1]; b = pts[i];
        var span = b[0] - a[0];
        return span <= 0 ? b[1] : a[1] + (b[1] - a[1]) * ((v - a[0]) / span);
      }
    }
    return pts[pts.length - 1][1];
  }

  // 高光压缩 / 趾部（与 host.jsx、filmCanvas 同一条曲线）
  function toneCurve(v, tone) {
    var k = Number(tone) || 0;
    if (!k) { return v; }
    return pw(v, [[0, 1 + k * 1.2], [64, 64 + k * 1.5], [192, 192 - k * 2.2], [255, 255 - k * 1.6]]);
  }

  function postTone(v, g, sh, hi, fade) {
    var o = v * g;
    if (sh) { o += sh * 0.22 * (1 - o / 255); }
    if (hi) { var t = o / 255; o -= hi * 1.1 * t * t * t; }
    if (fade) { o += fade * 0.32 * (1 - o / 255); }
    return o;
  }

  // ★ R8 S2.4：胶片趾部底灰（Film Toe Density）
  //   暗部（v<56）按平方衰减抬一点底灰，三通道不等：toeB>0 走柯达暖棕（R>G>B），
  //   toeB<0 走富士冷青（B>G>R）。只在最暗端生效，中高调几乎不动。
  function toeDelta(v, amt, tint) {
    if (!amt) { return 0; }
    var t = 1 - clamp(v / 56, 0, 1);
    var d = (amt / 100) * 10.5 * t * t;
    return d;
  }
  function toeChan(v, amt, tint, c) {
    var d = toeDelta(v, amt, tint);
    if (!d) { return 0; }
    var k = tint >= 0
      ? [0.84, 0.60, 0.36][c]                 // 暖棕：R 抬得多
      : [0.24, 0.56, 1.00][c];                // 冷青：B 抬得多
    return d * k;
  }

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

  // ---------------- HSL / HSV 标量转换（无临时对象） ----------------
  function rgb2hsl(r, g, b, out) {
    r /= 255; g /= 255; b /= 255;
    var mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
    var mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
    var l = (mx + mn) / 2, h = 0, s = 0;
    if (mx !== mn) {
      var d = mx - mn;
      s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
      if (mx === r) { h = (g - b) / d + (g < b ? 6 : 0); }
      else if (mx === g) { h = (b - r) / d + 2; }
      else { h = (r - g) / d + 4; }
      h /= 6;
    }
    out[0] = h; out[1] = s; out[2] = l;
    return out;
  }

  function hsl2rgb(h, s, l, out) {
    var q, p, t;
    if (s === 0) { q = p = t = l * 255; out[0] = q; out[1] = p; out[2] = t; return out; }
    q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    p = 2 * l - q;
    function hue2rgb(tt) {
      if (tt < 0) { tt += 1; } if (tt > 1) { tt -= 1; }
      if (tt < 1 / 6) { return p + (q - p) * 6 * tt; }
      if (tt < 1 / 2) { return q; }
      if (tt < 2 / 3) { return p + (q - p) * (2 / 3 - tt) * 6; }
      return p;
    }
    out[0] = hue2rgb(h + 1 / 3) * 255;
    out[1] = hue2rgb(h) * 255;
    out[2] = hue2rgb(h - 1 / 3) * 255;
    return out;
  }

  function rgb2hsv(r, g, b, out) {
    r /= 255; g /= 255; b /= 255;
    var mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
    var mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
    var v = mx, s = mx === 0 ? 0 : (mx - mn) / mx, h = 0;
    if (mx !== mn) {
      var d = mx - mn;
      if (mx === r) { h = (g - b) / d + (g < b ? 6 : 0); }
      else if (mx === g) { h = (b - r) / d + 2; }
      else { h = (r - g) / d + 4; }
      h /= 6;
    }
    out[0] = h; out[1] = s; out[2] = v;
    return out;
  }

  function hsv2rgb(h, s, v, out) {
    var i = Math.floor(h * 6), f = h * 6 - i;
    var p = v * (1 - s), q = v * (1 - f * s), t = v * (1 - (1 - f) * s);
    var r, g, b;
    switch (i % 6) {
      case 0: r = v; g = t; b = p; break;
      case 1: r = q; g = v; b = p; break;
      case 2: r = p; g = v; b = t; break;
      case 3: r = p; g = q; b = v; break;
      case 4: r = t; g = p; b = v; break;
      default: r = v; g = p; b = q; break;
    }
    out[0] = r * 255; out[1] = g * 255; out[2] = b * 255;
    return out;
  }

  // ---------------- 参数 → 表 / 网格 ----------------
  function readParams(o) {
    o = o || {};
    return {
      temp: Number(o.temp) || 0,
      tint: Number(o.tint) || 0,
      tone: Number(o.tone) || 0,
      exposure: Number(o.exposure) || 0,
      contrast: Number(o.contrast) || 0,
      white: Number(o.white) || 0,
      black: Number(o.black) || 0,
      dehaze: Number(o.dehaze) || 0,
      shadow: Number(o.shadow) || 0,
      highlight: Number(o.highlight) || 0,
      fade: Number(o.fade) || 0,
      saturation: Number(o.saturation) || 0,
      vibrance: Number(o.vibrance) || 0,
      colorChrome: Number(o.colorChrome) || 0,
      // ★ R8 S2：高光退彩（0–100）/ 趾部底灰（0–100，toeB −100..100 正暖棕负冷青）
      hiDesat: clamp(Number(o.hiDesat) || 0, 0, 100),
      toeAmt: clamp(Number(o.toeAmt) || 0, 0, 100),
      toeB: clamp(Number(o.toeB) || 0, -100, 100),
      useSplit: !!o.useSplit,
      shdCR: Number(o.shdCR) || 0, shdBY: Number(o.shdBY) || 0,
      hiCR: Number(o.hiCR) || 0, hiBY: Number(o.hiBY) || 0,
      useDarkroom: !!o.useDarkroom || o.bw === true,
      bwFilter: String(o.bwFilter || "none"),
      bwTone: String(o.bwTone || "neutral"),
      bwGrade: Number(o.bwGrade) || 0,
      lutOpacity: o.lutOpacity === undefined ? 100 : Number(o.lutOpacity),
      strength: o.strength === undefined ? 100 : Number(o.strength),
      sonyFix: Number(o.sonyFix) || 0,
      // R6 缺陷 2：前端传 rawAutoMeter，这里原来读 rawAuto → 智能测光成死代码。
      // 统一到 rawAutoMeter，同时兼容旧配方（rawAuto）。
      rawAutoMeter: (o.rawAutoMeter !== undefined) ? !!o.rawAutoMeter : !!o.rawAuto,
      rawAuto: (o.rawAutoMeter !== undefined) ? !!o.rawAutoMeter : !!o.rawAuto
    };
  }

  // 白平衡（sin 弧形，锚定黑/白）+ 影调 + 校准 → 1D 三表 / 拆开的 wb、post 两域
  function buildTables(o) {
    var P = readParams(o);
    var lutP = clamp(P.lutOpacity, 0, 100) / 100;
    var evGain = Math.pow(2, P.exposure);
    var sh = P.shadow, hi = P.highlight, fade = P.fade;
    var grade = { contrast: P.contrast, white: P.white, black: P.black, dehaze: P.dehaze };
    var wbR = new Float32Array(256), wbG = new Float32Array(256), wbB = new Float32Array(256);
    var postR = new Float32Array(256), postG = new Float32Array(256), postB = new Float32Array(256);
    // temp/tint 口径与前端一致：temp、tint 都是 -100..100
    var tempv = P.temp, tintv = P.tint;
    var aR = tempv * 0.0022 + tintv * 0.0012;
    var aG = -tintv * 0.0018;
    var aB = -tempv * 0.0022 + tintv * 0.0012;
    for (var i = 0; i < 256; i++) {
      var wArc = Math.sin(Math.PI * i / 255);
      wbR[i] = clamp(i * (1 + aR * wArc), 0, 255);
      wbG[i] = clamp(i * (1 + aG * wArc), 0, 255);
      wbB[i] = clamp(i * (1 + aB * wArc), 0, 255);
      var pv = colorGrade(postTone(toneCurve(i, P.tone), evGain, sh, hi, fade), grade);
      // ★ R8 S2.4：趾部底灰按通道分别抬（暖棕 / 冷青），只作用最暗端
      if (P.toeAmt) {
        postR[i] = clamp(pv + toeChan(pv, P.toeAmt, P.toeB, 0), 0, 255);
        postG[i] = clamp(pv + toeChan(pv, P.toeAmt, P.toeB, 1), 0, 255);
        postB[i] = clamp(pv + toeChan(pv, P.toeAmt, P.toeB, 2), 0, 255);
      } else {
        postR[i] = pv; postG[i] = pv; postB[i] = pv;
      }
    }
    return { P: P, lutP: lutP, wbR: wbR, wbG: wbG, wbB: wbB, postR: postR, postG: postG, postB: postB };
  }

  // 颜色算子（饱和度 / 自然饱和度 / 色彩密度 / 暗房 / 分离色调），与 filmCanvas.flColorOps 同式
  function makeOps(o) {
    var P = readParams(o);
    var chromeK = clamp(P.colorChrome, 0, 100) / 100;
    var sat = P.saturation, vib = P.vibrance;
    var satGain = sat > 0 ? (1 + sat / 100 * 1.6) : (1 + sat / 100);
    var drW = LUTS.BW_FILTER[P.bwFilter] || LUTS.BW_FILTER.none;
    var drShift = LUTS.BW_SHIFT[P.bwTone] || LUTS.BW_SHIFT.neutral;
    var drGrade = P.bwGrade / 50;
    var wShd = new Float32Array(256), wHi = new Float32Array(256), tail = new Float32Array(256);
    for (var q = 0; q < 256; q++) {
      wShd[q] = Math.pow(Math.max(0, 1 - q / 145), 1.6);
      wHi[q] = Math.pow(Math.max(0, (q - 110) / 145), 1.6);
      tail[q] = Math.pow(1 - q / 255, 1.2);
    }
    var ctx = {
      satGain: satGain, vib: vib, chrome: chromeK,
      hiDesat: clamp(P.hiDesat, 0, 100) / 100,
      drOn: P.useDarkroom, drW: drW, drGrade: drGrade, drShift: drShift,
      spOn: P.useSplit, spCR: P.shdCR, spBY: P.shdBY, spHCR: P.hiCR, spHBY: P.hiBY,
      wShd: wShd, wHi: wHi, tail: tail,
      _h: [0, 0, 0], _o: [0, 0, 0]
    };
    var needOps = (satGain !== 1) || (vib !== 0) || (chromeK > 0) || (ctx.hiDesat > 0) || ctx.drOn || ctx.spOn;
    return { ctx: ctx, needOps: needOps };
  }

  // ★ R8 S1.1：colorChrome 色相带连续插值
  //   旧实现按 45/75/135/195/315 做 if/else 硬阶跃（75° 两侧 8→28 瞬跳），
  //   而且 285–315 落在所有分支之外 → 系数从 26 直接掉到 0，紫红/暗绿交界会撕出黑块。
  //   这里控制点仍用 R6 按 PS 27.4 HStr「Lght」反解的标定系数，相邻点之间走 26° 宽
  //   smoothstep（节点附近保平台、一阶导连续），并把 285–315 补成 26→16 的连续过渡。
  var CHROME_KNOTS = [[45, 8], [75, 28], [135, 24], [195, 26], [285, 26], [315, 16]];
  function sstep(v, a, b) {
    var t = (v - a) / (b - a);
    return t <= 0 ? 0 : (t >= 1 ? 1 : t * t * (3 - 2 * t));
  }
  function chromeCoef(hDeg) {
    if (!isFinite(hDeg)) { return 0; }
    var h = hDeg % 360; if (h < 0) { h += 360; }
    var K = CHROME_KNOTS, i, a = null, b, span, t, w, u;
    if (h < K[0][0]) { h += 360; }
    for (i = 0; i < K.length - 1; i++) {
      if (h >= K[i][0] && h < K[i + 1][0]) { a = K[i]; b = K[i + 1]; break; }
    }
    if (!a) { a = K[K.length - 1]; b = [K[0][0] + 360, K[0][1]]; }
    span = b[0] - a[0];
    t = (h - a[0]) / span;
    w = 26 / span; if (w > 1) { w = 1; }
    u = (t - 0.5) / w + 0.5;
    u = u <= 0 ? 0 : (u >= 1 ? 1 : u * u * (3 - 2 * u));
    return a[1] + (b[1] - a[1]) * u;
  }
  // 暗端 / 高光端平滑门（替代 vv3 > 0.04 && vv3 < 0.96 的硬截断：暗黑底不再断崖压暗）
  function chromeGate(v) { return sstep(v, 0.015, 0.100) * (1 - sstep(v, 0.900, 0.985)); }
  // 肤色区折减：16°–42° 内 0.35，两侧各 12° 平滑过渡（原来是 10–48 区间硬切 0.35/1）
  function skinCoef(hDeg) { return 1 - 0.65 * (sstep(hDeg, 4, 16) * (1 - sstep(hDeg, 42, 54))); }

  function ops(r, g, b, ctx) {
    var h3 = ctx._h, o3 = ctx._o;
    if (ctx.satGain !== 1) {
      rgb2hsl(r, g, b, h3);
      var s1 = clamp(h3[1] * ctx.satGain, 0, 1);
      hsl2rgb(h3[0], s1, h3[2], o3);
      r = o3[0]; g = o3[1]; b = o3[2];
    }
    if (ctx.vib !== 0) {
      rgb2hsv(r, g, b, h3);
      if (h3[1] >= 0.003) {
        var hueDeg = h3[0] * 360;
        var skinK = (hueDeg >= 10 && hueDeg <= 48) ? 0.467 : 1;
        var vw = Math.pow(1 - h3[1], 1.35) * (0.02 + 1.30 * h3[1]) * skinK;
        var sv = clamp(h3[1] + (ctx.vib / 100) * 0.612 * vw, 0, 1);
        hsv2rgb(h3[0], sv, h3[2], o3);
        r = o3[0]; g = o3[1]; b = o3[2];
      }
    }
    if (ctx.chrome > 0) {
      // R6：按 PS 27.4 HStr「Lght」实测剖面反解 —— 作用在 HSV 的 V（明度）上，
      // 色带系数 Grn28 / Cyn24 / Bl26 / Rd16 / Yllw8，整体标定 0.75，肤色区 0.35 折
      // R8 S1.1：色相带改 chromeCoef 连续插值，暗端/高光端改 chromeGate 平滑门
      rgb2hsv(r, g, b, h3);
      var hh3 = h3[0] * 360, ss3 = h3[1], vv3 = h3[2];
      var wC = chromeGate(vv3);
      if (wC > 0.0008) {
        var coef = chromeCoef(hh3);
        var skinK2 = skinCoef(hh3);
        if (coef > 0) {
          var vv4 = vv3 * (1 - (coef / 100) * 0.75 * ctx.chrome * skinK2 * wC);
          if (vv3 < 0.12 && vv4 < vv3 * 0.55) { vv4 = vv3 * 0.55; }   // 暗部防死黑：最多压 45%
          var ss4 = ss3 * (1 - 0.02 * ctx.chrome * wC);
          hsv2rgb(h3[0], ss4, vv4, o3);
          r = clamp(o3[0], 0, 255); g = clamp(o3[1], 0, 255); b = clamp(o3[2], 0, 255);
        }
      }
    }
    if (ctx.hiDesat > 0) {
      // ★ R8 S2.1：高光退彩卷曲 —— 232→250 渐进把彩度朝亮度收（luma 混合，不改色相），
      //   满档收到 85%；白纱/反光金属不再挂死橘红品红。肤色区（10–48°）只退 80%。
      var Yh = 0.299 * r + 0.587 * g + 0.114 * b;
      var wd = sstep(Yh, 232, 250) * ctx.hiDesat;
      if (wd > 0.004) {
        var skinD = (r >= g && g >= b && (r - b) <= 60) ? 0.8 : 1;   // 暖肤区（R>G>B 且差不大）只退 80%
        var tt = 0.85 * wd * skinD;
        r = clamp(r + (Yh - r) * tt, 0, 255);
        g = clamp(g + (Yh - g) * tt, 0, 255);
        b = clamp(b + (Yh - b) * tt, 0, 255);
      }
    }
    if (ctx.drOn) {
      // 缺陷 5：makeOps 早就算好了 drOn/drW/drGrade/drShift，ops() 里却漏了这两段 → bakeAll 暗房失效
      var grayV = r * ctx.drW[0] + g * ctx.drW[1] + b * ctx.drW[2];
      var t0 = clamp(grayV / 255, 0, 1);
      var t1 = clamp(0.5 + (t0 - 0.5) * (1 + 0.55 * ctx.drGrade) + (t0 - 0.5) * Math.abs(t0 - 0.5) * 0.35 * ctx.drGrade, 0, 1);
      var bv = t1 * 255, tail = ctx.tail[(t0 * 255) | 0];
      r = bv + ctx.drShift[0] * tail; g = bv + ctx.drShift[1] * tail; b = bv + ctx.drShift[2] * tail;
    }
    if (ctx.spOn) {
      var lv = (r * 0.299 + g * 0.587 + b * 0.114) | 0;
      if (lv < 0) { lv = 0; } else if (lv > 255) { lv = 255; }
      var dCR = ctx.wShd[lv] * ctx.spCR * 0.9 + ctx.wHi[lv] * ctx.spHCR * 0.9;
      var dBY = ctx.wShd[lv] * ctx.spBY + ctx.wHi[lv] * ctx.spHBY;
      r += dCR + dBY * 0.55; g += dBY * 0.85 - Math.abs(dBY) * 0.12; b += -dCR - dBY * 0.55;
    }
    var _ob = ctx._orb || (ctx._orb = [0, 0, 0]);
    _ob[0] = r; _ob[1] = g; _ob[2] = b;
    return _ob;
  }

  // 33³ 四面体插值：按分量小数排序逐步递进（等价于 6 个四面体分解）
  function tetra(grid, r, g, b, out) {
    var n = grid.size, m = n - 1, d = grid.data;
    var rf = clamp(r, 0, 255) * m / 255, gf = clamp(g, 0, 255) * m / 255, bf = clamp(b, 0, 255) * m / 255;
    var ri = rf | 0, gi = gf | 0, bi = bf | 0;
    if (ri > m - 1) { ri = m - 1; } if (gi > m - 1) { gi = m - 1; } if (bi > m - 1) { bi = m - 1; }
    var fr = rf - ri, fg = gf - gi, fb = bf - bi;
    var cur = [ri, gi, bi];
    var idx = ((bi * n + gi) * n + ri) * 3;
    var v0 = d[idx], v1 = d[idx + 1], v2 = d[idx + 2];
    var fr2 = [fr, fg, fb];
    var ax = [0, 1, 2];
    if (fr2[0] < fr2[1]) { var t0 = fr2[0]; fr2[0] = fr2[1]; fr2[1] = t0; var t1 = ax[0]; ax[0] = ax[1]; ax[1] = t1; }
    if (fr2[1] < fr2[2]) { var t2 = fr2[1]; fr2[1] = fr2[2]; fr2[2] = t2; var t3 = ax[1]; ax[1] = ax[2]; ax[2] = t3; }
    if (fr2[0] < fr2[1]) { var t4 = fr2[0]; fr2[0] = fr2[1]; fr2[1] = t4; var t5 = ax[0]; ax[0] = ax[1]; ax[1] = t5; }
    var k, a, nidx;
    for (k = 0; k < 3; k++) {
      a = ax[k];
      if (fr2[k] <= 0) { continue; }
      cur[a] = cur[a] + 1;
      nidx = ((cur[2] * n + cur[1]) * n + cur[0]) * 3;
      v0 += (d[nidx] - d[idx]) * fr2[k];
      v1 += (d[nidx + 1] - d[idx + 1]) * fr2[k];
      v2 += (d[nidx + 2] - d[idx + 2]) * fr2[k];
      idx = nidx;
    }
    out[0] = v0; out[1] = v1; out[2] = v2;
  }

  // 全图一次应用（8bit 三通道 Buffer / Uint8Array）
  function applyGrid(px, w, h, grid) {
    var n = w * h, i, p3, o = [0, 0, 0];
    for (i = 0; i < n; i++) {
      p3 = i * 3;
      tetra(grid, px[p3], px[p3 + 1], px[p3 + 2], o);
      px[p3] = clamp(o[0], 0, 255) | 0;
      px[p3 + 1] = clamp(o[1], 0, 255) | 0;
      px[p3 + 2] = clamp(o[2], 0, 255) | 0;
    }
    return px;
  }

  // 33³ 最终网格：白平衡 → 3D LUT(不透明度) → 影调 → 颜色算子
  function buildGrid(o, lutGrid) {
    var tables = buildTables(o);
    var op = makeOps(o);
    var N = 33, mx = N - 1, data = new Float32Array(N * N * N * 3);
    var out = [0, 0, 0], i, j, k;
    for (k = 0; k < N; k++) {
      var bb = k * 255 / mx;
      for (j = 0; j < N; j++) {
        var gg = j * 255 / mx;
        for (i = 0; i < N; i++) {
          var rr = i * 255 / mx;
          var q0 = tables.wbR[rr | 0], q1 = tables.wbG[gg | 0], q2 = tables.wbB[bb | 0];
          if (lutGrid && tables.lutP > 0.001) {
            tetra(lutGrid, q0, q1, q2, out);
            q0 = q0 + (out[0] - q0) * tables.lutP;
            q1 = q1 + (out[1] - q1) * tables.lutP;
            q2 = q2 + (out[2] - q2) * tables.lutP;
          }
          var cr = tables.postR[clamp(q0, 0, 255) | 0];
          var cg = tables.postG[clamp(q1, 0, 255) | 0];
          var cb = tables.postB[clamp(q2, 0, 255) | 0];
          if (op.needOps) {
            var res = ops(cr, cg, cb, op.ctx);
            cr = res[0]; cg = res[1]; cb = res[2];
          }
          var gi = ((k * N + j) * N + i) * 3;
          data[gi] = cr; data[gi + 1] = cg; data[gi + 2] = cb;
        }
      }
    }
    return { size: N, data: data };
  }

  // ---------------- 像素级算子（Buffer 友好） ----------------

  // 索尼去黄绿前置校准（进入 LUT 之前）：0–100
  // 思路：黄绿底色 = 高 G、低 B、色相落在 55°–110° 的中低饱和区；把它往干净暖桃回正，
  //       肤色区（h 10°–48°）单独往桃红+明度微提，避免把人脸也刷成灰。
  function sonyFix(px, w, h, amount) {
    var a = clamp(Number(amount) || 0, 0, 100) / 100;
    if (a <= 0) { return px; }
    var n = w * h, h3 = [0, 0, 0], o3 = [0, 0, 0], i, b3, r, g, b;
    for (i = 0; i < n; i++) {
      b3 = i * 3; r = px[b3]; g = px[b3 + 1]; b = px[b3 + 2];
      rgb2hsl(r, g, b, h3);
      var hd = h3[0] * 360, s = h3[1], l = h3[2];
      if (s > 0.05 && l > 0.06 && l < 0.94) {
        var wgt = 0;
        if (hd >= 55 && hd <= 110) {
          // 黄绿：色相往 42°（暖桃）轻推，同时压一点绿、抬一点红
          wgt = a * 0.62 * Math.min(1, (hd - 55) / 20) * (1 - Math.abs(hd - 82) / 28);
          if (wgt < 0) { wgt = 0; }
          h3[0] = (hd + (42 - hd) * wgt * 0.55) / 360;
        } else if (hd >= 10 && hd <= 48) {
          wgt = a * 0.30;
          h3[0] = (hd + (26 - hd) * wgt * 0.25) / 360;
          h3[2] = clamp(l + 0.035 * wgt, 0, 1);
        }
        hsl2rgb(h3[0], h3[1] * (1 - wgt * 0.35), h3[2], o3);
        px[b3] = clamp(o3[0] + 0.5, 0, 255) | 0;
        px[b3 + 1] = clamp(o3[1] + 0.5, 0, 255) | 0;
        px[b3 + 2] = clamp(o3[2] + 0.5, 0, 255) | 0;
      }
    }
    return px;
  }

  // 智能测光（p5 / p50 / p95）→ 安全 EV 与高光保护，返回 {ev, hi, notes}
  function autoMeter(px, w, h) {
    var n = w * h, hist = new Float64Array(256), i, b3, L;
    for (i = 0; i < n; i++) {
      b3 = i * 3;
      L = Math.round(0.299 * px[b3] + 0.587 * px[b3 + 1] + 0.114 * px[b3 + 2]);
      if (L < 0) { L = 0; } else if (L > 255) { L = 255; }
      hist[L]++;
    }
    function q(p) {
      var acc = 0, target = n * p;
      for (var k = 0; k < 256; k++) { acc += hist[k]; if (acc >= target) { return k; } }
      return 255;
    }
    var p5 = q(0.05), p50 = q(0.50), p95 = q(0.95);
    // 目标：中位落到 108–132（胶片甜区），高光 p95 拉到 ≤ 236，暗部 p5 不低于 8
    var ev = 0;
    if (p50 > 0) { ev = Math.log((p50 > 132 ? 132 : (p50 < 108 ? 118 : p50)) / p50) / Math.LN2; }
    ev = clamp(ev, -1.2, 1.2);
    var hi = 0;
    if (p95 > 236) { hi = clamp((p95 - 236) * 0.35, 0, 24); }
    var notes = "p5=" + p5 + " p50=" + p50 + " p95=" + p95 + " ev=" + ev.toFixed(2) + " hi=" + hi.toFixed(1);
    return { p5: p5, p50: p50, p95: p95, ev: ev, hi: hi, notes: notes };
  }

  // 显影液微反差（PS 层口径：7 点 S 曲线 + 层不透明度 45+40|k|），烘焙用这份保证与多层一致
  function clarityCurve(px, w, h, amount) {
    var k = (Number(amount) || 0) / 100;
    if (!k) { return px; }
    var pts = [[0, 0], [32, Math.round(32 - 10 * k)], [96, Math.round(96 - 7 * k)], [128, 128],
               [160, Math.round(160 + 7 * k)], [224, Math.round(224 + 10 * k)], [255, 255]];
    var op = Math.min(100, 45 + 40 * Math.abs(k)) / 100;
    var n = w * h, i, b3, c;
    var tab = new Float32Array(256);
    for (i = 0; i < 256; i++) { tab[i] = i + (clamp(pw(i, pts), 0, 255) - i) * op; }
    for (i = 0; i < n; i++) {
      b3 = i * 3;
      for (c = 0; c < 3; c++) { px[b3 + c] = clamp(tab[px[b3 + c] | 0], 0, 255) | 0; }
    }
    return px;
  }
  // ================= R6：人像精修（纯标准 JS，8bit 任意通道跨度）=================
  // 管线位置：必须在 3D LUT / 色彩风格 / 颗粒之前（磨完皮再铺胶片色与银盐颗粒）
  // 1) 双保护肤色软遮罩：YCbCr 肤色范围 + 局部梯度边缘权重（五官/睫毛/发丝保留）
  // 2) 高低频分离：Low = 保边平滑，High = Orig - Low，只对离群尖峰软阈值压制，保留 45%~70% 微纹理
  // 3) skinBright 只在遮罩内轻提亮 + 微去黄；eyeSharp 只在非肤色高梯度轮廓做微反差
  function _sepBox(src, dst, tmp, w, h, rad) {
    var x, y, i, acc, n, cnt = rad * 2 + 1;
    for (y = 0; y < h; y++) {
      acc = 0; var row = y * w;
      for (x = -rad; x <= rad; x++) { acc += src[row + (x < 0 ? 0 : (x >= w ? w - 1 : x))]; }
      for (x = 0; x < w; x++) {
        tmp[row + x] = acc / cnt;
        var add = x + rad + 1, sub = x - rad;
        acc += src[row + (add >= w ? w - 1 : add)] - src[row + (sub < 0 ? 0 : sub)];
      }
    }
    for (x = 0; x < w; x++) {
      acc = 0;
      for (y = -rad; y <= rad; y++) { acc += tmp[(y < 0 ? 0 : (y >= h ? h - 1 : y)) * w + x]; }
      for (y = 0; y < h; y++) {
        dst[y * w + x] = acc / cnt;
        var ad = y + rad + 1, sb = y - rad;
        acc += tmp[(ad >= h ? h - 1 : ad) * w + x] - tmp[(sb < 0 ? 0 : sb) * w + x];
      }
    }
  }

  // ---- O(N) 快速导向滤波（Fast Guided Filter）----
  // 自引导 guide=p=I：a = var/(var+eps)，b = meanI*(1-a)
  // 平坦区 a→0 ⇒ 输出均值（抹平）；边缘 a→1 ⇒ 输出原值（保住），eps 控保边强度
  function _gfCore(I, w, h, r, eps, out) {
    var n = w * h, i, meanI, varI;
    var mI = new Float32Array(n), sq = new Float32Array(n), a = new Float32Array(n), b = new Float32Array(n);
    var tmp = new Float32Array(n), ta = new Float32Array(n), tb = new Float32Array(n);
    for (i = 0; i < n; i++) { sq[i] = I[i] * I[i]; }
    _sepBox(I, mI, tmp, w, h, r);
    _sepBox(sq, b, tmp, w, h, r);
    for (i = 0; i < n; i++) {
      meanI = mI[i]; varI = b[i] - meanI * meanI; if (varI < 0) { varI = 0; }
      a[i] = varI / (varI + eps);
      b[i] = meanI * (1 - a[i]);
    }
    _sepBox(a, ta, tmp, w, h, r);
    _sepBox(b, tb, tmp, w, h, r);
    for (i = 0; i < n; i++) { out[i] = ta[i] * I[i] + tb[i]; }
  }
  function _gfDown(src, w, h, tw, th, dst) {
    var x, y, ix0, ix1, iy0, iy1, sx, sy, acc, n, kx, ky;
    kx = w / tw; ky = h / th;
    for (y = 0; y < th; y++) {
      iy0 = Math.floor(y * ky); iy1 = Math.min(h - 1, iy0 + Math.max(1, Math.floor(ky)));
      for (x = 0; x < tw; x++) {
        ix0 = Math.floor(x * kx); ix1 = Math.min(w - 1, ix0 + Math.max(1, Math.floor(kx)));
        acc = 0; n = 0;
        for (sy = iy0; sy <= iy1; sy++) { for (sx = ix0; sx <= ix1; sx++) { acc += src[sy * w + sx]; n++; } }
        dst[y * tw + x] = acc / n;
      }
    }
  }
  function _gfUp(src, tw, th, w, h, dst) {
    var x, y, fx, fy, x0, y0, x1, y1, kx, ky, a, b, cc, d;
    for (y = 0; y < h; y++) {
      fy = th > 1 ? (y * (th - 1)) / (h - 1) : 0; y0 = Math.floor(fy); y1 = Math.min(th - 1, y0 + 1); ky = fy - y0;
      for (x = 0; x < w; x++) {
        fx = tw > 1 ? (x * (tw - 1)) / (w - 1) : 0; x0 = Math.floor(fx); x1 = Math.min(tw - 1, x0 + 1); kx = fx - x0;
        a = src[y0 * tw + x0]; b = src[y0 * tw + x1]; cc = src[y1 * tw + x0]; d = src[y1 * tw + x1];
        dst[y * w + x] = (a * (1 - kx) + b * kx) * (1 - ky) + (cc * (1 - kx) + d * kx) * ky;
      }
    }
  }
  // R7：双线性上采样（预算内版本）——映射表只算一次，内层不再做除法
  function _gfUpFast(src, tw, th, w, h, dst) {
    var xs = new Int32Array(w), xe = new Int32Array(w), xk = new Float32Array(w);
    var ys = new Int32Array(h), ye = new Int32Array(h), yk = new Float32Array(h);
    var i, f, i0;
    var kx = tw > 1 ? (tw - 1) / (w > 1 ? w - 1 : 1) : 0;
    var ky = th > 1 ? (th - 1) / (h > 1 ? h - 1 : 1) : 0;
    for (i = 0; i < w; i++) { f = i * kx; i0 = f | 0; xs[i] = i0; xe[i] = i0 + 1 < tw ? i0 + 1 : tw - 1; xk[i] = f - i0; }
    for (i = 0; i < h; i++) { f = i * ky; i0 = f | 0; ys[i] = i0; ye[i] = i0 + 1 < th ? i0 + 1 : th - 1; yk[i] = f - i0; }
    for (var y = 0; y < h; y++) {
      var r0 = ys[y] * tw, r1 = ye[y] * tw, v = yk[y], o = y * w;
      for (var x = 0; x < w; x++) {
        var c0 = xs[x], c1 = xe[x], u = xk[x];
        dst[o + x] = (src[r0 + c0] * (1 - u) + src[r0 + c1] * u) * (1 - v) + (src[r1 + c0] * (1 - u) + src[r1 + c1] * u) * v;
      }
    }
  }
  function _gfUpNN(src, tw, th, w, h, dst) {    var x, y, sx, sy, kx = tw / w, ky = th / h, v;
    for (y = 0; y < h; y++) {
      sy = Math.floor(y * ky); if (sy >= th) { sy = th - 1; }
      for (x = 0; x < w; x++) { sx = Math.floor(x * kx); if (sx >= tw) { sx = tw - 1; } dst[y * w + x] = src[sy * tw + sx]; }
    }
  }  function _gf(src, w, h, r, eps) {
    var n = w * h, out = new Float32Array(n);
    var s = r > 8 ? 4 : (r > 3 ? 2 : 1);
    if (s > 1 && w > 64 && h > 64) {
      var tw = Math.round(w / s), th = Math.round(h / s);
      if (tw < 8) { tw = 8; } if (th < 8) { th = 8; }
      var small = new Float32Array(tw * th), q = new Float32Array(tw * th);
      _gfDown(src, w, h, tw, th, small);
      _gfCore(small, tw, th, Math.max(1, Math.round(r / s)), eps, q);
      _gfUp(q, tw, th, w, h, out);
      return out;
    }
    _gfCore(src, w, h, r, eps, out);
    return out;
  }

  function portrait(px, w, h, stride, off, o) {
    o = o || {};
    var ss = clamp(Number(o.skinSmooth) || 0, 0, 100) / 100;   // ★ ss 真正接入：线性控制磨皮幅度
    var sb = clamp(Number(o.skinBright) || 0, 0, 100) / 100;
    var es = clamp(Number(o.eyeSharp) || 0, 0, 100) / 100;
    // R7 任务4：轻量肤质档位（0=手动/默认；1 留肌理；2 商业清透；3 质感男士）
    //   只调内部权重，不改滑杆语义；未传 tier 时三个乘子都是 1，行为与旧版完全一致
    var tier = Math.round(Number(o.skinTier) || 0);
    if (tier < 0 || tier > 3) { tier = 0; }
    var porMul = 1, oilMul = 1, ssMul = 1, sbMul = 1, esMul = 1;
    if (tier === 1) { porMul = 0.55; oilMul = 0.60; ssMul = 0.85; sbMul = 0.90; esMul = 0.85; }
    else if (tier === 2) { porMul = 1.15; oilMul = 1.00; ssMul = 1.10; sbMul = 1.05; esMul = 1.10; }
    else if (tier === 3) { porMul = 0.75; oilMul = 0.70; ssMul = 1.05; sbMul = 0.65; esMul = 1.20; }
    ss = ss * ssMul; if (ss > 1) { ss = 1; }
    sb = sb * sbMul; if (sb > 1) { sb = 1; }
    es = es * esMul; if (es > 1) { es = 1; }
    if (!ss && !sb && !es) { return px; }
    var n = w * h, i, p3;
    var Y = new Float32Array(n), Cb = new Float32Array(n), Cr = new Float32Array(n);
    for (i = 0; i < n; i++) {
      p3 = i * stride + off;
      var r0 = px[p3], g0 = px[p3 + 1], b0 = px[p3 + 2];
      Y[i] = 0.299 * r0 + 0.587 * g0 + 0.114 * b0;
      Cb[i] = -0.1687 * r0 - 0.3313 * g0 + 0.5 * b0 + 128;
      Cr[i] = 0.5 * r0 - 0.4187 * g0 - 0.0813 * b0 + 128;
    }
    function ss01(v, a, b) { var t = (v - a) / (b - a); return t <= 0 ? 0 : (t >= 1 ? 1 : t * t * (3 - 2 * t)); }

    // 肤色软遮罩：YCbCr 三段 smoothstep × R>G>B（挡暖色木纹 / 米黄衣物）
    var mask = new Float32Array(n), gx = new Float32Array(n), gxd = new Float32Array(n), tmp2 = new Float32Array(n);
    for (i = 0; i < n; i++) {
      p3 = i * stride + off;
      var rr = px[p3], gg = px[p3 + 1], bb = px[p3 + 2];
      var wcb = ss01(Cb[i], 74, 86) * (1 - ss01(Cb[i], 122, 132));
      var wcr = ss01(Cr[i], 130, 141) * (1 - ss01(Cr[i], 168, 178));
      var wy = ss01(Y[i], 30, 55);
      var wrgb = ss01(rr - gg, 0, 10) * ss01(gg - bb, 0, 12);
      mask[i] = wcb * wcr * wy * wrgb;
    }
    var gw = w - 1, gh = h - 1;
    for (i = 0; i < n; i++) {
      var xi = i % w, yi = (i - xi) / w;
      var xm = xi > 0 ? i - 1 : i, xp = xi < gw ? i + 1 : i;
      var ym = yi > 0 ? i - w : i, yp = yi < gh ? i + w : i;
      var gv = Math.abs(Y[xp] - Y[xm]) + Math.abs(Y[yp] - Y[ym]);
      gx[i] = gv > 255 ? 255 : gv;
    }
    // 3px 外扩：单调队列滑动最大值，O(N)（原来是 O(N*rad)，20MP 上要 0.8s）
    (function dilate(src, tmp, dst, w, h, rad) {
      var qi = new Int32Array(Math.max(w, h) + 2 * rad + 2), x, y, head, tail, idx;
      for (y = 0; y < h; y++) {
        var row = y * w; head = 0; tail = 0;
        for (x = 0; x <= rad; x++) {
          var v0 = src[row + x];
          while (tail > head && src[row + qi[tail - 1]] <= v0) { tail--; }
          qi[tail++] = x;
        }
        for (x = 0; x < w; x++) {
          idx = x + rad; if (idx < w) {
            var v1 = src[row + idx];
            while (tail > head && src[row + qi[tail - 1]] <= v1) { tail--; }
            qi[tail++] = idx;
          }
          while (qi[head] < x - rad) { head++; }
          tmp[row + x] = src[row + qi[head]];
        }
      }
      for (x = 0; x < w; x++) {
        head = 0; tail = 0;
        for (y = 0; y <= rad; y++) {
          var v2 = tmp[y * w + x];
          while (tail > head && tmp[qi[tail - 1] * w + x] <= v2) { tail--; }
          qi[tail++] = y;
        }
        for (y = 0; y < h; y++) {
          idx = y + rad; if (idx < h) {
            var v3 = tmp[idx * w + x];
            while (tail > head && tmp[qi[tail - 1] * w + x] <= v3) { tail--; }
            qi[tail++] = idx;
          }
          while (qi[head] < y - rad) { head++; }
          dst[y * w + x] = tmp[qi[head] * w + x];
        }
      }
    })(gx, tmp2, gxd, w, h, 3);

    var outY = new Float32Array(n), CbO = new Float32Array(n), CrO = new Float32Array(n), i2;
    for (i2 = 0; i2 < n; i2++) { outY[i2] = Y[i2]; CbO[i2] = Cb[i2]; CrO[i2] = Cr[i2]; }

    // 半径按画幅定义：痘印/斑驳尺度 ≈ min/70（1200px 图 ≈17px，20MP ≈48px），base = 3×mid
    var baseRad = Math.round(Math.min(w, h) / 70);
    if (baseRad < 4) { baseRad = 4; } if (baseRad > 60) { baseRad = 60; }

    // R7 修复（2026-11-26）：低通色度 cbL/crL 与映射表 sxT/syT 原来写在 if (ss > 0) 里面，
    //   但 sb 分支（肤色通透/匀净）也要用它们；用户把磨皮拉到 0、只开「肤色通透」就会 TypeError。
    //   提取成公共前置：ss>0 或 sb>0 任一开启就准备。
    var tw = Math.round(w / 4), th = Math.round(h / 4);
    if (tw < 8) { tw = 8; } if (th < 8) { th = 8; }
    var sxT = null, syT = null, cbL = null, crL = null;
    if (ss > 0 || sb > 0) {
      var cbS = new Float32Array(tw * th), crS = new Float32Array(tw * th);
      cbL = new Float32Array(tw * th); crL = new Float32Array(tw * th);
      _gfDown(Cb, w, h, tw, th, cbS);
      _gfDown(Cr, w, h, tw, th, crS);
      var radC = Math.max(1, Math.round(baseRad / 4));
      var tSC = new Float32Array(tw * th);
      _sepBox(cbS, cbL, tSC, tw, th, radC);
      _sepBox(crS, crL, tSC, tw, th, radC);
      sxT = new Int32Array(w); syT = new Int32Array(h);
      for (var ii0 = 0; ii0 < w; ii0++) { sxT[ii0] = Math.min(tw - 1, Math.floor(ii0 * tw / w)); }
      for (ii0 = 0; ii0 < h; ii0++) { syT[ii0] = Math.min(th - 1, Math.floor(ii0 * th / h)); }
    }

    if (ss > 0) {
      // 同一张小图上算 base(大结构) + mid(斑驳尺度)，只上采样 2 张，20MP 才跑得动
      var bandS = null;
      var Ys0 = new Float32Array(tw * th);
      _gfDown(Y, w, h, tw, th, Ys0);
      var bS = new Float32Array(tw * th), mS = new Float32Array(tw * th);
      _gfCore(Ys0, tw, th, Math.max(1, Math.round(baseRad * 3 / 4)), 3200, bS);
      _gfCore(Ys0, tw, th, Math.max(1, Math.round(baseRad / 12)), 200, mS);
      bandS = new Float32Array(tw * th);
      for (i2 = 0; i2 < tw * th; i2++) { bandS[i2] = mS[i2] - bS[i2]; }
      // R7 任务1：自适应局部除瑕门控 —— 在 w/4 小图上多算两遍盒滤波得到 E[Y]、E[Y²]
      //   → σ_local = sqrt(E[Y²]-E[Y]²)，再除以「皮肤区 σ 中位数」得突兀度 sev。
      //   平滑皮肤（sev 低）只做 0.32×ss 的轻压，保留自然光影转折；突兀痘印/眼袋沟（sev 高）才收敛到 1.0×ss。
      var sqS = new Float32Array(tw * th), e1S = new Float32Array(tw * th), e2S = new Float32Array(tw * th), tS = new Float32Array(tw * th);
      for (i2 = 0; i2 < tw * th; i2++) { var yv0 = Ys0[i2]; sqS[i2] = yv0 * yv0; }
      var radV = Math.max(1, Math.round(baseRad / 24));
      _sepBox(Ys0, e1S, tS, tw, th, radV);
      _sepBox(sqS, e2S, tS, tw, th, radV);
      var sigS = new Float32Array(tw * th), histS = new Int32Array(66), cntS = 0, i3;
      // R7 任务2：σ 中位数只在「肤色遮罩有效」的小块里统计，避免背景树叶/花纹衣服把中位拉偏
      //   （用最近邻下采样取小块代表值即可，比逐块扫描省 ~80ms）
      var maskS = new Float32Array(tw * th);
      _gfDown(mask, w, h, tw, th, maskS);
      for (i3 = 0; i3 < tw * th; i3++) {
        var va0 = e2S[i3] - e1S[i3] * e1S[i3];
        if (va0 < 0) { va0 = 0; }
        var sg0 = Math.sqrt(va0);
        sigS[i3] = sg0;
        if (maskS[i3] > 0.5 && e1S[i3] > 45 && e1S[i3] < 235) { var hb = sg0 > 40 ? 64 : ((sg0 * 1.6) | 0); histS[hb]++; cntS++; }
      }
      var sigMed = 0.6;
      if (cntS > 0) {
        var accS = 0, hb2;
        for (hb2 = 0; hb2 < 65; hb2++) {
          accS += histS[hb2];
          if (accS >= cntS * 0.5) { sigMed = hb2 >= 64 ? 40 : ((hb2 + 0.5) / 1.6); break; }
        }
      }
      if (!(sigMed > 0.6)) { sigMed = 0.6; }        // 极干净皮肤给下限，防除零放大
      var sevS = new Float32Array(tw * th);
      for (i3 = 0; i3 < tw * th; i3++) {
        var sv0 = (sigS[i3] / sigMed - 1) / 1.6;    // >1.0（σ 超中位 2.6 倍）= 突兀
        sevS[i3] = sv0 <= 0 ? 0 : (sv0 >= 1 ? 1 : sv0 * sv0 * (3 - 2 * sv0));
      }
      var Band = new Float32Array(n), MidG = new Float32Array(n), Sev = new Float32Array(n);
      // R7 任务2：Band/MidG 改双线性上采样（NN 在 20MP 会有 4×4 阶梯，浅痘印与平滑区 |ΔY| 都受影响）
      _gfUpFast(bandS, tw, th, w, h, Band);    // 斑驳/痘印尺度（要压）
      _gfUpFast(mS, tw, th, w, h, MidG);       // 中尺度参考
      _gfUpNN(sevS, tw, th, w, h, Sev);        // 突兀门控只在阈值附近用，NN 足够
      var micG = new Float32Array(n), tmp3 = new Float32Array(n);
      _sepBox(Y, micG, tmp3, w, h, 2);       // 2px 微细节参考
      var kMicroBase = 1 - 0.20 * ss * porMul;   // 毛孔微纹理保留（档位可调：留肌理 > 质感男士 > 商业清透）
      if (kMicroBase < 0.55) { kMicroBase = 0.55; }
      var kFine = 1 - 0.06 * ss;        // R7：平滑区少压一点（原 0.10），保自然光影转折
      var liftK = 0.12 * ss;            // 暗斑本体走「中性灰收敛」，这里只补一点边
      for (var yy = 0; yy < h; yy++) {
        var srow = syT[yy] * tw, i2 = yy * w;
        for (var xx = 0; xx < w; xx++, i2++) {
        var si = srow + sxT[xx];
        var Bd = Band[i2];                     // 斑驳/痘印尺度（Md<0 = 暗斑/痘坑）
        var BaseV = MidG[i2] - Bd;             // R7：大结构 = mid 减 band
        var Hd = Y[i2] - micG[i2];             // 毛孔（≤2px）
        var Fd = micG[i2] - MidG[i2];          // 2px~rad 的细节
        // R7 任务2：唇部用「低通色度」判断（整片连续高红 + 明显低于肤底），孤立红痘在低通层被均值吃掉，不会误跳过
        var lipW = 0;
        if (crL[si] > 147 && cbL[si] < 119) { lipW = ss01(crL[si], 147, 159) * ss01(128 - cbL[si], 9, 22) * (1 - ss01(MidG[i2], 120, 172)); }
        // R7 任务2：眼部锚定「高梯度硬边 + 明显暗于肤底」，黑眼袋（平滑大片）不进来
        var ds0 = BaseV - Y[i2];
        var eyeW = 0;
        if (gxd[i2] > 68) { eyeW = ss01(gxd[i2], 68, 118) * ss01(ds0 > 0 ? ds0 : 0, 8, 26); }
        // 门控 = ①暗斑深度 ②浅痘印（2..rad 尺度暗部，避开 1px 毛孔）× 突兀度 ③亮斑 0.55 档
        var depD = ss01(ds0, 2, 14), depS = ss01(-Fd, 1.5, 8);
        var g = depD * (0.55 + 0.45 * Sev[i2]);
        var g2 = depS * (0.55 + 0.45 * Sev[i2]);
        if (g2 > g) { g = g2; }
        var depB = ss01(-ds0, 2, 14);
        if (depB * 0.55 > g) { g = depB * 0.55; }
        if (g > 1) { g = 1; }
        var mw0 = mask[i2] * (1 - 0.5 * Math.min(1, gx[i2] / 46)) * (1 - 0.92 * lipW) * (1 - 0.88 * eyeW);
        var edgeW = Math.min(1, gxd[i2] / 45);
        // 陡峭连续硬边（唇线/眼线/发丝）不再被 g 强行放行；只有柔和瑕疵边才放宽
        var softRim = 1;
        if (gxd[i2] > 55) { softRim = 1 - ss01(gxd[i2], 55, 105); }
        var wBlend = mw0 * (1 - edgeW * (1 - 0.85 * g * softRim));
        // R7 收口：睫毛/眼线/深唇线这类「陡峭 + 明显暗于肤底」的连续硬边，整像素不再参与磨皮
        //   （eyeW 的 ss01 斜坡在 gxd 刚过 68 时还很弱，会漏掉 0.3~0.4% 的梯度，这里补一刀硬保护）
        if (gxd[i2] > 72 && ds0 > 12) { wBlend *= (1 - ss01(gxd[i2], 72, 110)); }
        if (wBlend <= 0.001) { continue; }
        /* R6 缺陷 13：这行是历史废代码（算出来从没被用过），已删 */
        var kMidI = ss * (0.32 + 0.68 * g);    // 平滑处最多 0.32×ss，突兀处到 1.0×ss
        var midNeg = Bd < 0 ? 1.0 : 0.90;
        var kMic = kMicroBase + (1 - kMicroBase) * (1 - g) * 0.5;   // 突兀区也守住一半毛孔
        var yn = BaseV + Bd * (1 - kMidI * midNeg) + Fd * kFine + Hd * kMic;
        if (Bd < 0) { yn += (-Bd) * liftK * (0.30 + 0.55 * (1 - g)); }  // 压得越狠，回提越少，避免发白
        // R7 核心：暗斑/眼袋沟做「强非线性中性灰收敛」——只削掉相对大结构的多余暗部，不动大结构本身
        //   注意用「残留暗部」(BaseV - yn) 而不是原始 (BaseV - Y)：两者都算会重复提亮、把痘印提成白点
        var dsn = BaseV - yn;
        if (dsn > 0) { yn += dsn * 0.80 * g * (1 - 0.5 * edgeW) * (1 - 0.9 * lipW) * (1 - 0.85 * eyeW); }
        // R7 任务3：油光柔收 —— 只削 244 以上的镜面硬边，峰值与高光细节都留着（免得后面胶片高光压缩发脏）
        var oilW = ss01(Y[i2], 234, 250) * mask[i2] * (1 - edgeW);
        if (yn > 244 && oilW > 0) { yn -= (yn - 244) * (0.45 * oilMul) * oilW; }
        outY[i2] = Y[i2] + (yn - Y[i2]) * wBlend;
        var cw = ss * wBlend * 0.85;
        CbO[i2] = Cb[i2] + (cbL[si] - Cb[i2]) * cw;
        CrO[i2] = Cr[i2] + (crL[si] - Cr[i2]) * cw;
        }
      }
    }
    if (sb > 0) {
      for (var yy3 = 0; yy3 < h; yy3++) {
        var srow3 = syT[yy3] * tw, i5 = yy3 * w;
        for (var xx3 = 0; xx3 < w; xx3++, i5++) {
        var si3 = srow3 + sxT[xx3];
        // 任务2：唇部不参与提亮/匀净（用低通色度判断，红痘不误伤）
        var lipS = 0;
        if (crL[si3] > 147 && cbL[si3] < 119) { lipS = ss01(crL[si3], 147, 159) * ss01(128 - cbL[si3], 9, 22) * (1 - ss01(outY[i5], 120, 172)); }
        var mm2 = mask[i5] * (1 - 0.90 * lipS);
        if (mm2 <= 0.001) { continue; }
        // R7 任务3：温和提亮（中间调优先、高光守恒）+ 微压黄绿 + 保健康红润，不再“抬 Y 混均值”导致发灰假白
        var yy5 = outY[i5], hk = yy5 > 225 ? (1 - ss01(yy5, 225, 252)) : 1;
        outY[i5] = yy5 + (255 - yy5) / 255 * 14 * sb * mm2 * hk;
        // 保红润血色：低 Cr（偏黄灰）的皮肤托一点红，饱和妆容/唇色本来 Cr 高，不受影响
        var crv = CrO[i5];
        if (crv < 152) { CrO[i5] = crv + (152 - crv) * 0.22 * sb * mm2; }
        CrO[i5] += (crL[si3] - CrO[i5]) * 0.10 * sb * mm2;
        // 微压黄绿杂色（黄/绿都是低 Cb，往中性抬）；按 Cr 加权，越偏黄压得越狠，保住彩色妆容
        var cbv = CbO[i5];
        if (cbv < 118) { CbO[i5] = cbv + (118 - cbv) * (0.42 * (1 - ss01(CrO[i5], 144, 158))) * sb * mm2; }
        CbO[i5] += (cbL[si3] - CbO[i5]) * 0.12 * sb * mm2;                  // 匀净（权重收小，防发灰）
        }
      }
    }
    if (es > 0) {
      var Ys = new Float32Array(n), tmp4 = new Float32Array(n);
      _sepBox(outY, Ys, tmp4, w, h, 1);
      for (i2 = 0; i2 < n; i2++) {
        var em = Math.min(1, gx[i2] / 22) * (1 - mask[i2] * 0.85);
        if (em > 0.02) { outY[i2] += (outY[i2] - Ys[i2]) * 0.55 * es * em; }
      }
    }
    for (i2 = 0; i2 < n; i2++) {
      var yy = outY[i2], cb = CbO[i2] - 128, cr = CrO[i2] - 128;
      p3 = i2 * stride + off;
      px[p3] = clamp(yy + 1.402 * cr, 0, 255) | 0;
      px[p3 + 1] = clamp(yy - 0.344136 * cb - 0.714136 * cr, 0, 255) | 0;
      px[p3 + 2] = clamp(yy + 1.772 * cb, 0, 255) | 0;
    }
    return px;
  }

  // 显影液微反差（4×4 块低通）
  // 自带的 O(N) 分离盒滤波（Float32/3 通道），供 clarity 在没人传 blurFn 时兜底
  function _boxF(src, w, h, rad) {
    var tmp = new Float32Array(src.length), dst = new Float32Array(src.length);
    var win = rad * 2 + 1, x, y, c, sum, base, xi;
    for (y = 0; y < h; y++) {
      for (c = 0; c < 3; c++) {
        base = (y * w) * 3 + c;
        sum = 0;
        for (x = -rad; x <= rad; x++) { xi = x < 0 ? 0 : (x >= w ? w - 1 : x); sum += src[base + xi * 3]; }
        for (x = 0; x < w; x++) {
          tmp[base + x * 3] = sum / win;
          var xo = x - rad; if (xo < 0) { xo = 0; }
          var xn = x + rad + 1; if (xn >= w) { xn = w - 1; }
          sum += src[base + xn * 3] - src[base + xo * 3];
        }
      }
    }
    for (x = 0; x < w; x++) {
      for (c = 0; c < 3; c++) {
        base = x * 3 + c;
        sum = 0;
        for (y = -rad; y <= rad; y++) { var yi = y < 0 ? 0 : (y >= h ? h - 1 : y); sum += tmp[base + yi * w * 3]; }
        for (y = 0; y < h; y++) {
          dst[base + y * w * 3] = sum / win;
          var yo = y - rad; if (yo < 0) { yo = 0; }
          var yn = y + rad + 1; if (yn >= h) { yn = h - 1; }
          sum += tmp[base + yn * w * 3] - tmp[base + yo * w * 3];
        }
      }
    }
    return dst;
  }

  function clarity(px, w, h, amount, blurFn) {
    var clar = Number(amount) || 0;
    if (!clar) { return px; }
    var cw = Math.max(8, w >> 2), ch = Math.max(8, h >> 2), cbuf = new Float32Array(cw * ch * 3);
    var cxx, cyy, dy, dx;
    for (cyy = 0; cyy < ch; cyy++) {
      for (cxx = 0; cxx < cw; cxx++) {
        var s0 = 0, s1 = 0, s2 = 0;
        for (dy = 0; dy < 4; dy++) {
          var base2 = ((cyy * 4 + dy) * w + cxx * 4) * 3;
          for (dx = 0; dx < 4; dx++) { var bb = base2 + dx * 3; s0 += px[bb]; s1 += px[bb + 1]; s2 += px[bb + 2]; }
        }
        var ci = (cyy * cw + cxx) * 3;
        cbuf[ci] = s0 / 16; cbuf[ci + 1] = s1 / 16; cbuf[ci + 2] = s2 / 16;
      }
    }
    var rad = Math.max(1, Math.round(Math.max(w, h) * 0.012 / 4));
    var low = (blurFn || _boxF)(cbuf, cw, ch, rad), kc = (clar / 100) * 1.6;
    for (cyy = 0; cyy < ch; cyy++) {
      for (cxx = 0; cxx < cw; cxx++) {
        var oi = (cyy * cw + cxx) * 3;
        var lv = (cbuf[oi] * 0.299 + cbuf[oi + 1] * 0.587 + cbuf[oi + 2] * 0.114) / 255;
        var mm = 4 * lv * (1 - lv);
        if (lv < 0.10) { mm *= lv / 0.10; } else if (lv > 0.88) { mm *= (1 - lv) / 0.12; }
        var kk = kc * mm;
        // R6 缺陷 9：原来写死 kk > 0.0005，负清晰度（-50..0）整段被跳过
        if (Math.abs(kk) > 0.0005) {
          var dR = kk * (cbuf[oi] - low[oi]), dG = kk * (cbuf[oi + 1] - low[oi + 1]), dB = kk * (cbuf[oi + 2] - low[oi + 2]);
          for (dy = 0; dy < 4; dy++) {
            var pb = ((cyy * 4 + dy) * w + cxx * 4) * 3;
            for (dx = 0; dx < 4; dx++) {
              px[pb] = px[pb] + dR; px[pb + 1] = px[pb + 1] + dG; px[pb + 2] = px[pb + 2] + dB;
              pb += 3;
            }
          }
        }
      }
    }
    return px;
  }

  // 全图套网格
  function applyGrid(px, w, h, grid) {
    var n = w * h, i, b3, out = [0, 0, 0];
    for (i = 0; i < n; i++) {
      b3 = i * 3;
      tetra(grid, px[b3], px[b3 + 1], px[b3 + 2], out);
      px[b3] = out[0] < 0 ? 0 : (out[0] > 255 ? 255 : out[0] + 0.5);
      px[b3 + 1] = out[1] < 0 ? 0 : (out[1] > 255 ? 255 : out[1] + 0.5);
      px[b3 + 2] = out[2] < 0 ? 0 : (out[2] > 255 ? 255 : out[2] + 0.5);
    }
    return px;
  }

  var API = {
    clamp: clamp, pw: pw, toneCurve: toneCurve, postTone: postTone, colorGrade: colorGrade,
    rgb2hsl: rgb2hsl, hsl2rgb: hsl2rgb, rgb2hsv: rgb2hsv, hsv2rgb: hsv2rgb,
    readParams: readParams, buildTables: buildTables, makeOps: makeOps, ops: ops,
    chromeCoef: chromeCoef, chromeGate: chromeGate, skinCoef: skinCoef,
    toeChan: toeChan,
    tetra: tetra, buildGrid: buildGrid, applyGrid: applyGrid,
    sonyFix: sonyFix, autoMeter: autoMeter, clarity: clarity, clarityCurve: clarityCurve, portrait: portrait,
    BW_FILTER: LUTS.BW_FILTER, BW_SHIFT: LUTS.BW_SHIFT
  };
  if (typeof module !== "undefined" && module.exports) { module.exports = API; }
  else { root.FLGrade = API; }
})(typeof module !== "undefined" && module.exports ? module.exports : (typeof window !== "undefined" ? window : this));