/**
 * FilmLab Core · 暗房装裱与日期印记（零 PS / 纯 Canvas 2D）
 * -------------------------------------------------------------------------
 * 12 种边框：白边 / 黑边 / 黑底白线 / 胶片齿孔 / 拍立得 / 纸边 / 双线 / 细金线 /
 *            圆角卡纸 / 16:9 信箱 / 大留白 / 印刷裁切线
 * 日期印记：7 段数码管字形，单字格 14×11（w:h），支持橙 / 红 / 白三色与右下/左下位置
 */
(function (root) {
  "use strict";

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }

  function mkCanvas(w, h) {
    var c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(w));
    c.height = Math.max(1, Math.round(h));
    return c;
  }

  // 纸纹噪点：先画一张 256×256 噪声块，再用 pattern 平铺（大图上不再逐像素遍历）
  function noiseFill(ctx, w, h, alpha, seed) {
    var s = seed || 12345;
    function rnd() { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; }
    var tile = document.createElement("canvas");
    tile.width = 256; tile.height = 256;
    var tctx = tile.getContext("2d");
    var img = tctx.createImageData(256, 256), d = img.data;
    for (var i = 0; i < d.length; i += 4) {
      var v = 128 + (rnd() - 0.5) * 255 * 0.5;
      d[i] = v; d[i + 1] = v; d[i + 2] = v; d[i + 3] = 255;
    }
    tctx.putImageData(img, 0, 0);
    var pat = ctx.createPattern(tile, "repeat");
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
    ctx.globalCompositeOperation = "overlay";
    ctx.fillStyle = pat;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
    ctx.globalCompositeOperation = "source-over";
  }

  var FRAMES = [
    {
      id: "white", name: "经典白边", desc: "4% 象牙白卡纸，暗房标准装裱",
      pad: 0.04, bg: "#f4f0e8"
    },
    {
      id: "black", name: "经典黑边", desc: "4% 哑黑，适合夜景与霓虹",
      pad: 0.04, bg: "#0b0b0c"
    },
    {
      id: "blackline", name: "黑底白线", desc: "黑卡 + 1px 内白框，像展览标签",
      pad: 0.05, bg: "#0b0b0c", innerLine: "#f2eee6"
    },
    {
      id: "film135", name: "135 齿孔片边", desc: "上下片边 + 齿孔 + 边缘代号",
      pad: 0.055, bg: "#141414", sprocket: true, edgeCode: "135"
    },
    {
      id: "film120", name: "120 中画幅黑边", desc: "6×6/6×7 黑片边，保留画幅标记",
      pad: 0.05, bg: "#0d0d0e", edgeCode: "120"
    },
    {
      id: "filmstrip", name: "胶片齿孔", desc: "上下齿孔带，模拟 135 片基",
      pad: 0.055, bg: "#141414", sprocket: true
    },
    {
      id: "polaroid", name: "拍立得", desc: "下沿加宽留手写位",
      pad: 0.05, bg: "#faf8f2", bottomExtra: 0.10
    },
    {
      id: "paper", name: "米色纸边", desc: "暖纸色 + 细纸纹噪点",
      pad: 0.045, bg: "#efe6d6", paperNoise: 0.06
    },
    {
      id: "doubleline", name: "双细线", desc: "两道 1px 线，克制高级",
      pad: 0.05, bg: "#111110", doubleLine: "#cfc3ae"
    },
    {
      id: "gold", name: "细金线", desc: "暗底 + 金线，展陈感",
      pad: 0.045, bg: "#100f0d", goldLine: "#c9a35c"
    },
    {
      id: "rounded", name: "圆角卡纸", desc: "白卡圆角裁切",
      pad: 0.04, bg: "#f6f3ec", round: 0.012
    },
    {
      id: "letterbox", name: "16:9 信箱", desc: "上下黑栏，电影画幅",
      pad: 0, bg: "#000000", letterbox: true
    },
    {
      id: "matte", name: "大留白", desc: "8% 大留白，做画册内页",
      pad: 0.08, bg: "#f3efe7"
    },
    {
      id: "cropmarks", name: "印刷裁切线", desc: "白底 + 四角裁切标记",
      pad: 0.06, bg: "#f7f4ee", cropMarks: true
    }
  ];

  function frameById(id) {
    for (var i = 0; i < FRAMES.length; i++) { if (FRAMES[i].id === id) { return FRAMES[i]; } }
    return FRAMES[0];
  }

  // ---------- 日期印记（7 段数码管，单字 14×11 单位） ----------
  // 段编号 a b c d e f g（a 上、b 右上、c 右下、d 下、e 左下、f 左上、g 中）
  var SEG = {
    "0": "abcdef", "1": "bc", "2": "abged", "3": "abgcd", "4": "fgbc",
    "5": "afgcd", "6": "afgedc", "7": "abc", "8": "abcdefg", "9": "abcdfg"
  };

  // 在 (x,y) 画一个 digit，cell 宽 14u 高 11u，thick 为笔画粗细（单位 u）
  function drawDigit(ctx, ch, x, y, u, color, thick) {
    var segs = SEG[ch];
    if (!segs) { return; }
    var W = 14 * u, H = 11 * u, t = thick || 2 * u, e = Math.max(1, t * 0.5);
    ctx.fillStyle = color;
    function rect(rx, ry, rw, rh) { ctx.fillRect(Math.round(x + rx), Math.round(y + ry), Math.round(rw), Math.round(rh)); }
    var midY = (H - t) / 2;
    // 横向段（a/d/g）
    if (segs.indexOf("a") >= 0) { rect(e, 0, W - 2 * e, t); }
    if (segs.indexOf("d") >= 0) { rect(e, H - t, W - 2 * e, t); }
    if (segs.indexOf("g") >= 0) { rect(e, midY, W - 2 * e, t); }
    // 纵向段：上段 0→中线，下段 中线→底（与横段连成整段，才像真数码管）
    if (segs.indexOf("f") >= 0) { rect(0, 0, t, midY + t); }
    if (segs.indexOf("e") >= 0) { rect(0, midY, t, H - midY); }
    if (segs.indexOf("b") >= 0) { rect(W - t, 0, t, midY + t); }
    if (segs.indexOf("c") >= 0) { rect(W - t, midY, t, H - midY); }
  }

  /**
   * 画日期印记："26 11 27" 这种，sep 为分隔符（默认空格）
   * opts: { u, color, pos: 'br'|'bl', sep }
   */
  function drawStamp(ctx, canvasW, canvasH, text, opts) {
    opts = opts || {};
    var u = Math.max(1, opts.u || 2);
    var color = opts.color || "#ff7a1a";
    var digits = String(text).replace(/\s+/g, "");
    var sep = opts.sep === undefined ? " " : opts.sep;

    // 先算总宽；放不下就整体缩 u（绝不裁字）
    var limit = canvasW * 0.92;
    function measure(uu) {
      var gap = 1.6 * uu, sepW = 3.4 * uu, total = 0;
      for (var i = 0; i < digits.length; i++) {
        total += 14 * uu;
        if (i < digits.length - 1) { total += gap; }
        if (sep && (i === 1 || i === 3)) { total += sepW; }
      }
      return total;
    }
    var total = measure(u);
    if (total > limit) { u = Math.max(1, u * limit / total); total = measure(u); }

    var cellW = 14 * u, cellH = 11 * u, gap = 1.6 * u, sepW = 3.4 * u;
    var x0 = opts.pos === "bl" ? Math.round(canvasW * 0.04) : Math.round(canvasW - total - canvasW * 0.04);
    var y0 = canvasH - cellH - canvasH * 0.038;
    var thick = Math.max(2, Math.round(1.6 * u));

    for (var k = 0; k < digits.length; k++) {
      drawDigit(ctx, digits.charAt(k), x0, y0, u, color, thick);
      x0 += cellW + gap;
      if (sep && (k === 1 || k === 3)) { x0 += sepW; }
    }
    return { w: total, h: cellH };
  }

  /**
   * 浏览器 canvas 面积/单边上限兜底：超过就按比例缩源图，绝不返回一张画不出来的画布。
   * Chrome 单边 65535、面积约 2.68 亿；留出 25% 余量给 50MP+装裱这种叠加场景。
   */
  var CANVAS_MAX_SIDE = 32768;
  var CANVAS_MAX_AREA = 120000000;   // ★ R9-S3fix：2 亿收紧到 1.2 亿，移动端更稳（50MP 装裱仍不触发）

  function fitScale(sw, sh, padX, topPad, bottomPad) {
    var W = sw + padX * 2, H = sh + topPad + bottomPad;
    var sc = 1;
    if (W > CANVAS_MAX_SIDE) { sc = Math.min(sc, CANVAS_MAX_SIDE / W); }
    if (H > CANVAS_MAX_SIDE) { sc = Math.min(sc, CANVAS_MAX_SIDE / H); }
    if (W * H * sc * sc > CANVAS_MAX_AREA) { sc = Math.sqrt(CANVAS_MAX_AREA / (W * H)); }
    return sc;
  }

  function scaleCanvas(src, sc) {
    var c = mkCanvas(Math.max(1, Math.round(src.width * sc)), Math.max(1, Math.round(src.height * sc)));
    var cx = c.getContext("2d");
    cx.imageSmoothingEnabled = true;
    cx.imageSmoothingQuality = "high";
    cx.drawImage(src, 0, 0, c.width, c.height);
    return c;
  }

  /**
   * ★ R12-M1：自定义文字水印（矢量按输出尺寸等比渲染）
   * opts: { on,text,pos,font,color,size,opacity,film,date }
   * pos: tl/tr/bl/br/bc/frameBottom；font: serif/sans/mono/script
   */
  var TEXT_FONTS = {
    serif: 'Georgia,"Times New Roman","Songti SC",STSong,serif',
    sans: '-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif',
    mono: '"JetBrains Mono",Consolas,"Courier New",monospace',
    script: '"Snell Roundhand","Brush Script MT","STKaiti",cursive'
  };
  function textColor(name) {
    if (name === "ivory") { return "#efe7d8"; }
    if (name === "black") { return "#11100e"; }
    if (name === "orange") { return "#d45d2a"; }
    if (name === "amber") { return "#d89b52"; }
    return name || "#efe7d8";
  }
  function resolveText(s, opts) {
    return String(s == null ? "" : s)
      .replace(/\{FILM\}/g, opts.film || "")
      .replace(/\{DATE\}/g, opts.date || "");
  }
  // ★ R12-M2：文字水印已占底部/已写片名时，隐藏 135/拍立得自带的 FILM 底字，避免两行重复。
  function stockSuppressed(opts) {
    var t = opts && opts.text;
    if (!t || !t.on) { return false; }
    var pos = t.pos || "br";
    if (pos === "bl" || pos === "br" || pos === "bc" || pos === "frameBottom") { return true; }
    var raw = String(t.text || "");
    if (raw.indexOf("{FILM}") >= 0) { return true; }
    var film = String(t.film || opts.stock && opts.stock.text || "");
    return !!(film && resolveText(raw, t).indexOf(film) >= 0);
  }
  function drawTextMark(ctx, W, H, opts) {
    if (!opts || !opts.on) { return null; }
    var raw = resolveText(opts.text, opts).replace(/\r/g, "");
    if (!raw.trim()) { return null; }
    var lines = raw.split("\n");
    var pos = opts.pos || "br";
    var size = Math.max(10, Math.min(120, Number(opts.size) || 50));
    var fs = Math.max(8, Math.round(W * (0.010 + 0.00020 * size)));
    var pad = Math.max(8, Math.round(W * 0.018));
    var font = TEXT_FONTS[opts.font] || TEXT_FONTS.sans;
    var color = textColor(opts.color);
    var alpha = Math.max(0, Math.min(1, (opts.opacity == null ? 82 : Number(opts.opacity)) / 100));
    var lineH = Math.round(fs * 1.28);
    ctx.save();
    ctx.font = fs + "px " + font;
    ctx.fillStyle = color;
    ctx.globalAlpha = alpha;
    ctx.textBaseline = "alphabetic";
    // 太长就整体缩字号，绝不裁字
    var maxW = W * 0.92;
    var widest = 0;
    for (var m = 0; m < lines.length; m++) { widest = Math.max(widest, ctx.measureText(lines[m]).width); }
    if (widest > maxW) {
      var k = maxW / widest;
      fs = Math.max(6, Math.floor(fs * k));
      lineH = Math.round(fs * 1.28);
      ctx.font = fs + "px " + font;
    }
    var align = (pos === "tr" || pos === "br") ? "right" : (pos === "tl" || pos === "bl" ? "left" : "center");
    ctx.textAlign = align;
    var x = align === "right" ? W - pad : (align === "left" ? pad : W / 2);
    var y;
    if (pos === "tl" || pos === "tr") { y = pad + fs; }
    else if (pos === "bl" || pos === "br") { y = H - pad - (lines.length - 1) * lineH; }
    else if (pos === "frameBottom") { y = H - Math.max(10, Math.round(H * 0.05)) - (lines.length - 1) * lineH; }
    else { y = H - pad - (lines.length - 1) * lineH; }
    for (var i = 0; i < lines.length; i++) {
      ctx.fillText(lines[i], x, y + i * lineH);
    }
    ctx.restore();
    return { w: widest, h: lineH * lines.length, font: fs };
  }

  /**
   * 给已渲染好的源画布套边框（+可选日期印记），返回新画布。
   * opts: { frame: id, stamp: {on,text,color,pos,scale}, text: {on,text,pos,font,color,size,opacity}, seed }
   * 返回值带 .scaled / .scale，调用方据此知道是否因 canvas 上限被缩过。
   */
  function compose(src, opts) {
    opts = opts || {};
    var f = frameById(opts.frame || "none");
    var sw = src.width, sh = src.height;
    var padX = 0, topPad = 0, bottomPad = 0, extraH = 0, W, H, scaled = false, keepScale = 1;

    if (f.letterbox) {
      // 16:9 装裱：比 16:9 更宽的图加上下黑条（letterbox），更高的图加左右黑条（pillarbox）。
      // 两种都只加不裁——负边距会把主体切掉（R9-S2 返修：竖图/3:2/4:3 曾被裁）。
      var target = 16 / 9;
      var cur = sw / sh;
      if (cur > target) {
        extraH = Math.max(0, Math.round((sw / target - sh) / 2));
        topPad = bottomPad = extraH;
      } else if (cur < target) {
        padX = Math.max(0, Math.round((sh * target - sw) / 2));
      }
    } else {
      padX = Math.round(sw * (f.pad || 0));
      topPad = Math.round(sw * (f.pad || 0));
      bottomPad = topPad + (f.bottomExtra ? Math.round(sh * f.bottomExtra) : 0);
    }

    W = sw + padX * 2;
    H = sh + topPad + bottomPad;

    // ★ R9-S3：50MP 装裱后 W*H 可能逼近 canvas 上限（Chrome 面积约 2.68 亿），超限就整体缩源
    keepScale = fitScale(sw, sh, padX, topPad, bottomPad);
    if (keepScale < 0.999) {
      scaled = true;
      sw = Math.max(1, Math.round(sw * keepScale));
      sh = Math.max(1, Math.round(sh * keepScale));
      padX = Math.max(0, Math.round(padX * keepScale));
      topPad = Math.max(0, Math.round(topPad * keepScale));
      bottomPad = Math.max(0, Math.round(bottomPad * keepScale));
      src = scaleCanvas(src, keepScale);
      W = sw + padX * 2;
      H = sh + topPad + bottomPad;
    }

    var cv = mkCanvas(W, H);
    var ctx = cv.getContext("2d");
    ctx.fillStyle = f.bg || "#000";
    ctx.fillRect(0, 0, W, H);

    if (f.paperNoise) { noiseFill(ctx, W, H, f.paperNoise, opts.seed || 7); }

    var ix = padX, iy = topPad;
    if (f.round) {
      var r = Math.round(W * f.round);
      ctx.save();
      ctx.beginPath();
      roundRectPath(ctx, ix, iy, sw, sh, r);
      ctx.clip();
      ctx.drawImage(src, ix, iy, sw, sh);
      ctx.restore();
    } else {
      ctx.drawImage(src, ix, iy, sw, sh);
    }

    if (f.innerLine) { strokeInset(ctx, ix, iy, sw, sh, 1, f.innerLine); }
    if (f.doubleLine) {
      strokeInset(ctx, ix, iy, sw, sh, 1, f.doubleLine, 0);
      strokeInset(ctx, ix, iy, sw, sh, 1, f.doubleLine, Math.max(2, Math.round(W * 0.006)));
    }
    if (f.goldLine) {
      strokeInset(ctx, ix, iy, sw, sh, Math.max(1, Math.round(W * 0.0015)), f.goldLine, Math.max(2, Math.round(W * 0.008)));
    }
    if (f.sprocket) { drawSprocket(ctx, W, H, ix, iy, sw, sh, topPad); }
    if (f.edgeCode) {
      ctx.save();
      ctx.fillStyle = "#d8c9a8";
      ctx.font = Math.max(9, Math.round(W * 0.009)) + "px monospace";
      ctx.fillText(f.edgeCode + "  FILMLAB", ix + Math.max(6, W * 0.012), iy - Math.max(4, topPad * 0.28));
      ctx.restore();
    }
    if (opts.stock && opts.stock.on && opts.stock.text && !stockSuppressed(opts)) {
      ctx.save();
      ctx.fillStyle = opts.stock.color || "#e9dcc0";
      ctx.font = Math.max(9, Math.round(W * 0.0085)) + "px sans-serif";
      ctx.textAlign = "center";
      // 135 齿孔带：型号必须落在齿孔下缘之外，否则会压在白块上。
      // 底部安全线 = 片边高度 - topPad*0.12，实测在齿孔下缘再留约 10px。
      var stockY = f.sprocket
        ? H - Math.max(10, Math.round(topPad * 0.12))
        : H - Math.max(6, H * 0.012);
      ctx.fillText("FILM · " + String(opts.stock.text).slice(0, 42), W / 2, stockY);
      ctx.restore();
    }
    if (f.cropMarks) { drawCropMarks(ctx, ix, iy, sw, sh, Math.round(W * 0.012)); }

    if (opts.text && opts.text.on) { drawTextMark(ctx, W, H, opts.text); }

    if (opts.stamp && opts.stamp.on) {
      drawStamp(ctx, W, H, opts.stamp.text || "000000", {
        u: Math.max(1, Math.round((opts.stamp.scale || 2) * Math.max(1, W / 1400))),
        color: opts.stamp.color || "#ff7a1a",
        pos: opts.stamp.pos || "br"
      });
    }
    cv.scaled = scaled;
    cv.scale = keepScale;
    return cv;
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
  }

  function strokeInset(ctx, x, y, w, h, lw, color, inset) {
    var d = inset || 0;
    ctx.strokeStyle = color;
    ctx.lineWidth = lw;
    ctx.strokeRect(x + d + 0.5, y + d + 0.5, w - d * 2 - 1, h - d * 2 - 1);
  }

  function drawSprocket(ctx, W, H, ix, iy, sw, sh, bandH) {
    var holeH = Math.max(3, Math.round(bandH * 0.30));
    var holeW = Math.round(holeH * 1.45);
    var gap = Math.round(holeW * 1.5);
    ctx.fillStyle = "#e9e3d4";
    for (var side = 0; side < 2; side++) {
      var y = side === 0 ? (iy * 0.34) : (iy + sh + bandH * 0.36);
      for (var x = ix + gap * 0.25; x < ix + sw - holeW; x += gap) {
        ctx.fillRect(Math.round(x), Math.round(y), holeW, holeH);
      }
    }
  }

  function drawCropMarks(ctx, ix, iy, sw, sh, len) {
    ctx.strokeStyle = "#20201e";
    ctx.lineWidth = 1;
    var pts = [[ix, iy, 1, 1], [ix + sw, iy, -1, 1], [ix, iy + sh, 1, -1], [ix + sw, iy + sh, -1, -1]];
    pts.forEach(function (p) {
      ctx.beginPath();
      ctx.moveTo(p[0] + p[2] * 4, p[1]);
      ctx.lineTo(p[0] + p[2] * (len + 4), p[1]);
      ctx.moveTo(p[0], p[1] + p[3] * 4);
      ctx.lineTo(p[0], p[1] + p[3] * (len + 4));
      ctx.stroke();
    });
  }

  /** 日期文本格式化：Date -> "261127" 或自定义 */
  function stampText(d, style) {
    d = d || new Date();
    var yy = String(d.getFullYear() % 100), mm = ("0" + (d.getMonth() + 1)).slice(-2), dd = ("0" + d.getDate()).slice(-2);
    if (style === "ymd") { return yy + mm + dd; }
    if (style === "md") { return mm + dd; }
    return yy + mm + dd;
  }

  var API = {
    FRAMES: FRAMES,
    frameById: frameById,
    drawStamp: drawStamp,
    drawDigit: drawDigit,
    drawTextMark: drawTextMark,
    resolveText: resolveText,
    stockSuppressed: stockSuppressed,
    compose: compose,
    stampText: stampText,
    fitScale: fitScale,
    limits: { side: CANVAS_MAX_SIDE, area: CANVAS_MAX_AREA }
  };
  if (typeof module !== "undefined" && module.exports) { module.exports = API; }
  if (root) { root.FLLutFrames = API; }
})(typeof window !== "undefined" ? window : (typeof global !== "undefined" ? global : this));
