/**
 * FilmLab Core · 原创特色 3D LUT 数学合成器（33³）
 * -------------------------------------------------------------------------
 * 针对本地 703 支库检索结果中缺失的 10 个高辨识度胶片/相机色彩科学风格进行原创建模：
 * - Fuji Classic Neg / Nostalgic Neg / Classic Chrome / Acros +Ye
 * - Leica M11 Natural / Hasselblad HNCS / Ricoh GR Positive Film / Panasonic Lumix
 * - CineStill 800T Night / Kodachrome 64 Vintage
 */
(function (root) {
  "use strict";

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function mix(a, b, t) { return a + (b - a) * t; }
  function sstep(e0, e1, x) {
    var t = clamp((x - e0) / (e1 - e0), 0, 1);
    return t * t * (3 - 2 * t);
  }

  function rgb2hsl(r, g, b) {
    var mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    var l = 0.5 * (mx + mn), s = 0, h = 0, d = mx - mn;
    if (d > 1e-5) {
      s = l > 0.5 ? d / Math.max(1e-5, 2 - mx - mn) : d / Math.max(1e-5, mx + mn);
      if (mx === r) { h = (g - b) / d + (g < b ? 6 : 0); }
      else if (mx === g) { h = (b - r) / d + 2; }
      else { h = (r - g) / d + 4; }
      h /= 6;
    }
    return [h, s, l];
  }

  function hue2rgb(p, q, t) {
    if (t < 0) { t += 1; }
    if (t > 1) { t -= 1; }
    if (t < 1 / 6) { return p + (q - p) * 6 * t; }
    if (t < 0.5) { return q; }
    if (t < 2 / 3) { return p + (q - p) * (2 / 3 - t) * 6; }
    return p;
  }

  function hsl2rgb(h, s, l) {
    if (s <= 1e-5) { return [l, l, l]; }
    var q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    var p = 2 * l - q;
    return [hue2rgb(p, q, h + 1 / 3), hue2rgb(p, q, h), hue2rgb(p, q, h - 1 / 3)];
  }

  // 循环色相角度差（-180..+180）与平滑钟形区域权重
  function hueWeight(hDeg, center, width) {
    var d = ((hDeg - center + 540) % 360) - 180;
    var t = clamp(1 - Math.abs(d) / width, 0, 1);
    return t * t * (3 - 2 * t);
  }

  // 胶片特征 S 曲线 + 趾部抬黑/下压 + 肩部柔和滚落
  function filmCurve(v, contrast, toe, shoulder) {
    var s = clamp(v, 0, 1);
    var mid = s - 0.5;
    s = 0.5 + mid * (1 + contrast) - contrast * 0.35 * mid * mid * (mid >= 0 ? 1 : -1);
    if (toe !== 0) {
      var wT = Math.pow(1 - clamp(v, 0, 1), 2.4);
      s += toe * wT;
    }
    if (shoulder > 0 && s > 0.72) {
      var ts = clamp((s - 0.72) / 0.28, 0, 1);
      s -= shoulder * ts * ts * 0.08;
    }
    return clamp(s, 0, 1);
  }

  var RECIPES = [
    {
      id: "custom_fuji_classic_neg",
      name: "Fuji Classic Neg (经典负片)",
      tag: "硬朗反差·冷青暗部",
      desc: "模拟富士 Superia 消费负片质感：压缩中间调反差、暗部泛冷青绿、高光带淡琥珀品红，绿意厚重有层次。",
      fn: function (r, g, b) {
        var L = 0.299 * r + 0.587 * g + 0.114 * b;
        var cr = filmCurve(r, 0.22, -0.015, 0.45), cg = filmCurve(g, 0.22, -0.010, 0.45), cb = filmCurve(b, 0.22, -0.012, 0.45);
        var shW = Math.pow(1 - L, 2.0), hiW = Math.pow(L, 1.8);
        cr += -0.028 * shW + 0.024 * hiW;
        cg += 0.016 * shW - 0.004 * hiW;
        cb += 0.018 * shW - 0.018 * hiW;
        var hsl = rgb2hsl(clamp(cr, 0, 1), clamp(cg, 0, 1), clamp(cb, 0, 1));
        var hD = hsl[0] * 360;
        var wg = hueWeight(hD, 125, 45), wr = hueWeight(hD, 15, 35), wb = hueWeight(hD, 220, 45);
        hsl[0] = (hsl[0] + (8 * wg - 4 * wb) / 360 + 1) % 1;
        hsl[1] = clamp(hsl[1] * (0.94 - 0.12 * wr + 0.08 * wg), 0, 1);
        return hsl2rgb(hsl[0], hsl[1], hsl[2]);
      }
    },
    {
      id: "custom_fuji_nostalgic_neg",
      name: "Fuji Nostalgic Neg (怀旧负片)",
      tag: "琥珀高光·暖调柔阶",
      desc: "致敬 70 年代新彩色摄影风格：高光柔和泛琥珀蜂蜜金、肤色通透偏暖棕、暗部保持饱满层次。",
      fn: function (r, g, b) {
        var L = 0.299 * r + 0.587 * g + 0.114 * b;
        var cr = filmCurve(r, 0.10, 0.012, 0.65), cg = filmCurve(g, 0.10, 0.008, 0.65), cb = filmCurve(b, 0.10, 0.004, 0.65);
        var hiW = sstep(0.35, 0.95, L), shW = Math.pow(1 - L, 2.2);
        cr += 0.036 * hiW + 0.010 * shW;
        cg += 0.018 * hiW;
        cb += -0.034 * hiW - 0.008 * shW;
        var hsl = rgb2hsl(clamp(cr, 0, 1), clamp(cg, 0, 1), clamp(cb, 0, 1));
        var hD = hsl[0] * 360;
        var wSkin = hueWeight(hD, 28, 30);
        hsl[1] = clamp(hsl[1] * (1.04 - 0.08 * wSkin), 0, 1);
        return hsl2rgb(hsl[0], hsl[1], hsl[2]);
      }
    },
    {
      id: "custom_fuji_classic_chrome",
      name: "Fuji Classic Chrome (经典正片)",
      tag: "低饱和纪实·沉稳青空",
      desc: "杂志纪实经典调：压低红橙与洋红艳度、阴影扎实硬朗、蓝天略带克制的青灰感，耐看不腻。",
      fn: function (r, g, b) {
        var cr = filmCurve(r, 0.20, -0.016, 0.50), cg = filmCurve(g, 0.20, -0.016, 0.50), cb = filmCurve(b, 0.20, -0.014, 0.50);
        var hsl = rgb2hsl(cr, cg, cb);
        var hD = hsl[0] * 360;
        var wRed = hueWeight(hD, 5, 35), wSky = hueWeight(hD, 215, 40), wGrn = hueWeight(hD, 120, 40);
        hsl[0] = (hsl[0] + (-10 * wSky + 6 * wGrn) / 360 + 1) % 1;
        hsl[1] = clamp(hsl[1] * (0.86 - 0.14 * wRed - 0.08 * wGrn), 0, 1);
        hsl[2] = clamp(hsl[2] - 0.02 * wSky * hsl[1], 0, 1);
        return hsl2rgb(hsl[0], hsl[1], hsl[2]);
      }
    },
    {
      id: "custom_fuji_acros_ye",
      name: "Fuji Acros +Ye (黑白黄镜)",
      tag: "天鹅绒黑·平滑灰阶",
      desc: "全色黑白银盐模拟叠加黄滤镜响应：略压蓝天层次、提亮肤色与暖调、暗部深邃不死灰。",
      fn: function (r, g, b) {
        var y = 0.44 * r + 0.49 * g + 0.07 * b;
        var g2 = filmCurve(y, 0.24, -0.018, 0.55);
        return [g2, g2, g2];
      }
    },
    {
      id: "custom_leica_m11",
      name: "Leica M11 Natural (德系自然)",
      tag: "微反差·油润红蓝",
      desc: "模拟现代徕卡直出微反差与立体油润感：暗部沉稳、白平衡干净、红蓝表现扎实而不刺眼。",
      fn: function (r, g, b) {
        var cr = filmCurve(r, 0.14, -0.010, 0.40), cg = filmCurve(g, 0.14, -0.010, 0.40), cb = filmCurve(b, 0.14, -0.008, 0.40);
        var hsl = rgb2hsl(cr, cg, cb);
        var hD = hsl[0] * 360;
        var wRed = hueWeight(hD, 355, 30), wBlu = hueWeight(hD, 225, 35), wYel = hueWeight(hD, 55, 30);
        hsl[1] = clamp(hsl[1] * (1.03 + 0.10 * wRed + 0.08 * wBlu - 0.10 * wYel), 0, 1);
        hsl[2] = clamp(hsl[2] - 0.025 * wBlu * hsl[1], 0, 1);
        return hsl2rgb(hsl[0], hsl[1], hsl[2]);
      }
    },
    {
      id: "custom_hasselblad_hncs",
      name: "Hasselblad HNCS (哈苏自然色)",
      tag: "翡翠绿叶·通透肤色",
      desc: "模拟哈苏自然色彩科学：把偏黄的植物绿拉向清新翡翠绿、肤色干净不泛橘、高光宽容柔顺。",
      fn: function (r, g, b) {
        var cr = filmCurve(r, 0.06, 0.004, 0.72), cg = filmCurve(g, 0.06, 0.005, 0.72), cb = filmCurve(b, 0.06, 0.005, 0.72);
        var hsl = rgb2hsl(cr, cg, cb);
        var hD = hsl[0] * 360;
        var wLeaf = hueWeight(hD, 92, 42), wSkin = hueWeight(hD, 26, 28);
        hsl[0] = (hsl[0] + (18 * wLeaf - 4 * wSkin) / 360 + 1) % 1;
        hsl[1] = clamp(hsl[1] * (1.02 - 0.08 * wSkin + 0.06 * wLeaf), 0, 1);
        return hsl2rgb(hsl[0], hsl[1], hsl[2]);
      }
    },
    {
      id: "custom_ricoh_positive",
      name: "Ricoh GR Positive (理光正片)",
      tag: "街拍浓艳·硬核暗影",
      desc: "模拟理光 GR 经典 Positive Film：硬朗黑位、高饱和深蓝与砖红、阴影带一丝胶片青味，街拍利器。",
      fn: function (r, g, b) {
        var L = 0.299 * r + 0.587 * g + 0.114 * b;
        var cr = filmCurve(r, 0.26, -0.022, 0.35), cg = filmCurve(g, 0.26, -0.018, 0.35), cb = filmCurve(b, 0.26, -0.014, 0.35);
        var shW = Math.pow(1 - L, 2.3);
        cr -= 0.018 * shW; cg += 0.004 * shW; cb += 0.014 * shW;
        var hsl = rgb2hsl(clamp(cr, 0, 1), clamp(cg, 0, 1), clamp(cb, 0, 1));
        var hD = hsl[0] * 360;
        var wBlu = hueWeight(hD, 220, 45), wRed = hueWeight(hD, 10, 35);
        hsl[1] = clamp(hsl[1] * (1.12 + 0.10 * wBlu + 0.08 * wRed), 0, 1);
        return hsl2rgb(hsl[0], hsl[1], hsl[2]);
      }
    },
    {
      id: "custom_lumix_cinelike",
      name: "Lumix Natural Cine (松下自然电影)",
      tag: "均衡宽容·柔和皮肤",
      desc: "兼顾高光宽容与肤色平顺的中性电影感色彩，适合弱光室内与漫展人像防高光过曝。",
      fn: function (r, g, b) {
        var L = 0.299 * r + 0.587 * g + 0.114 * b;
        var cr = filmCurve(r, 0.08, 0.010, 0.68), cg = filmCurve(g, 0.08, 0.010, 0.68), cb = filmCurve(b, 0.08, 0.012, 0.68);
        var shW = Math.pow(1 - L, 2.0);
        cb += 0.012 * shW;
        var hsl = rgb2hsl(clamp(cr, 0, 1), clamp(cg, 0, 1), clamp(cb, 0, 1));
        var wYel = hueWeight(hsl[0] * 360, 58, 28);
        hsl[1] = clamp(hsl[1] * (0.96 - 0.10 * wYel), 0, 1);
        return hsl2rgb(hsl[0], hsl[1], hsl[2]);
      }
    },
    {
      id: "custom_cinestill_800t",
      name: "CineStill 800T (灯光电影卷)",
      tag: "冷青暗影·暖橘灯光",
      desc: "钨丝灯平衡 800T 夜景模拟：暗部与阴影偏清冷蓝青，高光与路灯暖肤转向金橘，对比通透。",
      fn: function (r, g, b) {
        var L = 0.299 * r + 0.587 * g + 0.114 * b;
        var cr = filmCurve(r, 0.18, 0.006, 0.50), cg = filmCurve(g, 0.18, 0.010, 0.50), cb = filmCurve(b, 0.18, 0.020, 0.50);
        var shW = Math.pow(1 - L, 1.7), hiW = sstep(0.45, 0.95, L);
        cr += -0.036 * shW + 0.038 * hiW;
        cg += 0.008 * shW + 0.010 * hiW;
        cb += 0.044 * shW - 0.028 * hiW;
        var hsl = rgb2hsl(clamp(cr, 0, 1), clamp(cg, 0, 1), clamp(cb, 0, 1));
        var hD = hsl[0] * 360;
        var wCyan = hueWeight(hD, 195, 40), wOrg = hueWeight(hD, 32, 35);
        hsl[1] = clamp(hsl[1] * (1.02 + 0.12 * wCyan + 0.10 * wOrg), 0, 1);
        return hsl2rgb(hsl[0], hsl[1], hsl[2]);
      }
    },
    {
      id: "custom_kodachrome_64",
      name: "Kodachrome 64 (克罗姆 64)",
      tag: "古典红黄·铁青阴影",
      desc: "经典档案级正片味道：红黄饱和厚重、暗部带一丝铁灰青、蓝天深邃凝重，自带老画报质感。",
      fn: function (r, g, b) {
        var L = 0.299 * r + 0.587 * g + 0.114 * b;
        var cr = filmCurve(r, 0.24, -0.016, 0.42), cg = filmCurve(g, 0.24, -0.014, 0.42), cb = filmCurve(b, 0.24, -0.010, 0.42);
        var shW = Math.pow(1 - L, 2.2), hiW = Math.pow(L, 1.8);
        cr += -0.014 * shW + 0.020 * hiW;
        cb += 0.016 * shW - 0.018 * hiW;
        var hsl = rgb2hsl(clamp(cr, 0, 1), clamp(cg, 0, 1), clamp(cb, 0, 1));
        var hD = hsl[0] * 360;
        var wRed = hueWeight(hD, 8, 35), wYel = hueWeight(hD, 45, 30), wGrn = hueWeight(hD, 130, 40);
        hsl[1] = clamp(hsl[1] * (1.00 + 0.16 * wRed + 0.12 * wYel - 0.14 * wGrn), 0, 1);
        return hsl2rgb(hsl[0], hsl[1], hsl[2]);
      }
    }
  ];

  // ---- R9-S2 · v2 对齐校正：以 abpy Provia 转换版为标尺拟合的 deg4 多项式（平滑、非拷贝） ----
  var TUNE = {
    "custom_fuji_classic_neg": { "deg": 4, "coef": [
      [0.071250230643, 0.662913886492, -0.206996048477, -0.062681501214, 0.050722206758, -0.051967101729, 0.817331445053, 1.094522947149, -0.117028758289, 0.021768036276, 0.75025638278, 1.012757717436, -1.502448246023, -0.977180936269, 0.228979050646, -0.960848105496, 0.103464725639, 0.155191733893, 0.321155676469, -0.470166904822, -0.601847363164, -0.866967975721, 0.959169981556, 0.429640425401, -0.389564504195, 0.760698798226, -0.154561389892, -0.094888371711, -0.329475232586, -0.223631858814, 0.029852140769, 0.370588620573, 0.856370614821, -0.243365313165, -0.473647244885],
      [0.036294432974, -0.023627038273, 0.740637699894, 0.04043091626, 0.037992484624, 0.080530622702, 0.250567109353, 0.171487159404, 0.23341554394, -0.04417395674, 0.238454998779, 0.38767246798, -0.827921337056, -0.418081218386, -0.183830705428, 0.170250893363, -0.507278976124, -0.072000686375, 0.81398368708, -0.141635717043, -0.235821765496, -0.373526912033, 0.670094801434, -0.007209726834, -0.011587277658, -0.222784017139, 0.375685138806, 0.05882731733, -0.622502698568, 0.418510884849, 0.014333166396, -0.032765559811, 0.343000949963, -0.390404016941, 0.017954832207],
      [0.031188082925, -0.023414029272, 0.212036969069, 0.516922182397, -0.356328990291, 0.345033895511, 0.380247785149, 0.138241827357, 0.041931080874, 0.360359666497, 0.163193733656, 0.048291291615, -0.607233511979, -0.313234504759, 0.488891724497, 0.463761331054, -1.131352557499, -0.549727189093, 0.628397066766, 0.069310370829, 0.104245397068, -0.164557325225, 0.459512537866, -0.113449599603, -0.367261013656, -0.387207618884, 0.373931504656, 0.393523078465, -0.863677819865, 0.349365880009, -0.000844717025, 0.495433927268, 0.202185070584, -0.287257834213, -0.11790850679]
    ] },
    "custom_fuji_nostalgic_neg": { "deg": 4, "coef": [
      [0.041787222771, 0.998110116078, -0.060035078931, -0.137730319315, -0.005503105389, 0.73615404969, -0.351189434013, -0.751825331, 0.408772086516, 0.310738801984, -0.531534905447, -0.631588869278, 1.07277728887, 1.021652276791, 0.17138924137, -0.22720443088, -0.081867344341, -0.592815956435, -0.992953865955, 0.623302076087, 0.386888236885, 0.640826398977, -0.40215997033, -0.244717952536, -0.453920337031, -0.418947278487, 0.069245465817, -0.718830953119, -0.417208812849, 0.036180457225, 0.979461025056, 0.846624848199, -0.552970260027, -0.879072511548, 1.064313431385],
      [0.029852674578, -0.046716247988, 1.030658685816, -0.052205260694, 0.048209156619, -0.231070686499, 0.290531640356, -0.116178030325, 0.336831196251, -0.03999165477, -0.018548467955, -0.406201284966, -0.501509339182, -0.092488254742, -0.260203413553, 0.485359872545, 0.09802753438, -0.506353286761, 0.246198452574, 0.117627864578, 0.137807933885, 0.521703964685, 0.518346975404, -0.368230686519, -0.073099756683, -0.444335560233, -0.300177677448, 0.191719167687, -0.769208222221, 0.443505985318, 0.30365212237, 0.496157574744, 0.138878435179, -0.198774740537, -0.002664417434],
      [0.068175395419, -0.241901701163, -0.14804667198, 0.930720826722, -0.162930929741, 1.029318353187, 1.139528907392, 0.578691126609, -0.417030920011, -0.519592428323, 0.616443502638, -1.875651839563, -2.372692689633, -0.256717958163, -0.711374916823, -0.720122019883, 0.85750164558, 0.730618293875, -0.39058495806, 1.272539572135, -0.22953090485, 1.618314281953, 1.163335132374, -0.494069029352, -0.012899300271, 0.355109319548, -1.596874855276, -0.050108790251, 0.391743002972, 0.233103258363, 0.299224272962, 0.727521227783, 0.91891158849, -0.323842352908, -1.352983026967]
    ] }
  };

  function tuneBasis(r, g, b, deg) {
    var v = [1, r, g, b];
    if (deg >= 2) { v.push(r * r, g * g, b * b, r * g, r * b, g * b); }
    if (deg >= 3) { v.push(r * r * r, g * g * g, b * b * b, r * r * g, r * r * b, g * g * r, g * g * b, b * b * r, b * b * g, r * g * b); }
    if (deg >= 4) { v.push(r * r * r * r, g * g * g * g, b * b * b * b, r * r * r * g, r * r * r * b, g * g * g * r, g * g * g * b, b * b * b * r, b * b * b * g, r * r * g * g, r * r * b * b, g * g * b * b, r * r * g * b, g * g * r * b, b * b * r * g); }
    return v;
  }

  // r/g/b 为 0..255，返回 0..255
  function applyTune(m, r, g, b) {
    var v = tuneBasis(r / 255, g / 255, b / 255, m.deg);
    var out = [0, 0, 0], c, i, s, k;
    for (c = 0; c < 3; c++) {
      s = 0; k = m.coef[c];
      for (i = 0; i < v.length; i++) { s += k[i] * v[i]; }
      out[c] = clamp(s * 255, 0, 255);
    }
    return out;
  }

  function buildCustomGrid(recipe, gridSize, useV1) {
    var N = gridSize || 33;
    var data = new Float32Array(N * N * N * 3);
    var idx = 0, bi, gi, ri, rgb;
    for (bi = 0; bi < N; bi++) {
      var b = bi / (N - 1);
      for (gi = 0; gi < N; gi++) {
        var g = gi / (N - 1);
        for (ri = 0; ri < N; ri++) {
          var r = ri / (N - 1);
          rgb = recipe.fn(r, g, b);
          var tn = (useV1 ? null : TUNE[recipe.id]);
          if (tn) { var t3 = applyTune(tn, rgb[0] * 255, rgb[1] * 255, rgb[2] * 255); rgb = [t3[0] / 255, t3[1] / 255, t3[2] / 255]; }
          data[idx++] = clamp(rgb[0], 0, 1) * 255;
          data[idx++] = clamp(rgb[1], 0, 1) * 255;
          data[idx++] = clamp(rgb[2], 0, 1) * 255;
        }
      }
    }
    return { size: N, data: data, title: recipe.name };
  }

  var API = {
    RECIPES: RECIPES,
    TUNE: TUNE,
    applyTune: applyTune,
    buildCustomGrid: buildCustomGrid
  };
  if (typeof module !== "undefined" && module.exports) { module.exports = API; }
  if (root) { root.FLCustomLuts = API; }
})(typeof window !== "undefined" ? window : (typeof global !== "undefined" ? global : this));
