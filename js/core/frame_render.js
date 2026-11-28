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
      id: "none", name: "无框", desc: "零边距，不裁不缩",
      pad: 0, bg: "#000000"
    },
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
      pad: 0.055, bg: "#1b1a17", sprocket: true, edgeCode: "135", innerLine: "#8f8168"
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
    },
    {
      id: "cinewide", name: "电影宽幅", desc: "2.39:1 影院遮幅 + 底部片名/日期",
      pad: 0, bg: "#050505", cinema: true
    },
    {
      id: "minipolaroid", name: "Mini 拍立得", desc: "更修长的竖版相纸，宽下巴留签名",
      pad: 0.05, bg: "#faf8f2", bottomExtra: 0.18, miniPolaroid: true
    },
    {
      id: "museum", name: "美术馆卡纸", desc: "厚象牙白卡纸 + 细内槽 + 角落落款",
      pad: 0.085, bg: "#ece5d8", museumMat: true
    },
    {
      id: "darkroom", name: "暗房印样", desc: "四边粗黑片框 + 边码/型号/画幅编号",
      pad: 0.07, bg: "#080808", proof: true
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
    var b = opts.bounds || { x: 0, y: 0, w: canvasW, h: canvasH };

    // 先算总宽；放不下就整体缩 u（绝不裁字）
    var limit = b.w * 0.92;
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
    var pad = Math.round(b.w * 0.04);
    var x0 = opts.pos === "bl" ? b.x + pad : Math.round(b.x + b.w - total - pad);
    var y0 = b.y + b.h - cellH - b.h * 0.038;
    var thick = Math.max(2, Math.round(1.6 * u));
    // 与文字水印避让：同侧重叠就翻到另一侧；仍重叠就抬到文字上方，绝不压字。
    var av = opts.avoid;
    function hit() {
      return !!(av && x0 < av.x + av.w && x0 + total > av.x && y0 < av.y + av.h && y0 + cellH > av.y);
    }
    if (hit()) {
      x0 = opts.pos === "bl" ? Math.round(b.x + b.w - total - pad) : b.x + pad;
    }
    if (hit()) {
      y0 = Math.max(b.y + b.h * 0.02, av.y - cellH - Math.round(b.h * 0.012));
    }

    for (var k = 0; k < digits.length; k++) {
      drawDigit(ctx, digits.charAt(k), x0, y0, u, color, thick);
      x0 += cellW + gap;
      if (sep && (k === 1 || k === 3)) { x0 += sepW; }
    }
    return { w: total, h: cellH, x: x0 - total, y: y0 };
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
  function cropCanvas(src, sx, sy, sw, sh) {
    var c = mkCanvas(sw, sh);
    var cx = c.getContext("2d");
    cx.imageSmoothingEnabled = true;
    cx.imageSmoothingQuality = "high";
    cx.drawImage(src, sx, sy, sw, sh, 0, 0, c.width, c.height);
    return c;
  }

  /**
   * ★ R12-M1：自定义文字水印（矢量按输出尺寸等比渲染）
   * opts: { on,text,pos,font,color,size,opacity,film,date }
   * pos: tl/tr/bl/br/bc/frameBottom；font: serif/sans/mono/script
   */
  var TEXT_FONTS = {
    serif: '"FLSerifSC","Noto Serif SC",Georgia,"Songti SC",STSong,serif',
    sans: '"FLSansSC","Noto Sans SC","PingFang SC","Microsoft YaHei",sans-serif',
    geo: '"FLGeo","FLInter","FLSansSC","PingFang SC",sans-serif',
    display: '"FLGeo","FLInter","FLSansSC",sans-serif',
    mono: '"FLMono","Noto Sans Mono","JetBrains Mono",Consolas,"Courier New",monospace',
    date: '"FLDate","FLMono","Courier New",monospace',
    script: '"FLSerifSC","Noto Serif SC",Georgia,"Songti SC",serif'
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
  function drawTextMark(ctx, W, H, opts, bounds, frame) {
    if (!opts || !opts.on) { return null; }
    var raw = resolveText(opts.text, opts).replace(/\r/g, "");
    if (!raw.trim()) { return null; }
    var lines = raw.split("\n");
    var pos = opts.pos || "br";
    var size = Math.max(10, Math.min(120, Number(opts.size) || 50));
    var fs = Math.max(8, Math.round(W * (0.010 + 0.00020 * size)));
    var area = (bounds && pos !== "frameBottom") ? bounds : { x: 0, y: 0, w: W, h: H };
    var pad = Math.max(8, Math.round(area.w * 0.018));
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
    var maxW = area.w * 0.92;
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
    var x = align === "right" ? area.x + area.w - pad : (align === "left" ? area.x + pad : area.x + area.w / 2);
    var y;
    if (pos === "tl" || pos === "tr") { y = area.y + pad + fs; }
    else if (pos === "bl" || pos === "br") { y = area.y + area.h - pad - (lines.length - 1) * lineH; }
    else if (pos === "frameBottom") {
      var band = bounds ? Math.max(0, H - (bounds.y + bounds.h)) : Math.max(10, Math.round(H * 0.05));
      var off = (frame && frame.sprocket)
        ? Math.max(12, Math.round(band * 0.80))
        : Math.min(Math.max(12, Math.round(band * 0.80)), Math.max(12, Math.round(lineH * 1.15)));
      y = H - off - (lines.length - 1) * lineH;
    }
    else { y = area.y + area.h - pad - (lines.length - 1) * lineH; }
    for (var i = 0; i < lines.length; i++) {
      ctx.fillText(lines[i], x, y + i * lineH);
    }
    ctx.restore();
    var left = align === "right" ? x - widest : (align === "left" ? x : x - widest / 2);
    return {
      w: widest, h: lineH * (lines.length - 1) + fs, font: fs,
      x: left, y: y - fs * 0.92,
      bottom: y + (lines.length - 1) * lineH + fs * 0.22
    };
  }

  /**
   * 给已渲染好的源画布套边框（+可选日期印记），返回新画布。
   * opts: { frame: id, stamp: {on,text,color,pos,scale}, text: {on,text,pos,font,color,size,opacity}, seed }
   * 返回值带 .scaled / .scale，调用方据此知道是否因 canvas 上限被缩过。
   */
  function compose(src, opts) {
    opts = opts || {};
    var frameId = opts.frame || "none";
    var stampOn = !!(opts.stamp && opts.stamp.on);
    var textOn = !!(opts.text && opts.text.on);
    // 无框且无任何标记时，直接返回源画布：绝不 create/fill 新画布，
    // 从根上杜绝 W03「frame=none 偷偷回落白边」。
    if (frameId === "none" && !stampOn && !textOn) { return src; }
    var f = frameById(frameId);
    var sw = src.width, sh = src.height;
    var padX = 0, topPad = 0, bottomPad = 0, extraH = 0, W, H, scaled = false, keepScale = 1;

    if (f.cinema) {
      // 2.39:1 中心裁切后放进 16:9 画布，留下上下对称的影院黑边；
      // 底部黑边足够排版片名 / 型号 / 日期，不做上下不同宽的不对称遮幅。
      var viewA = 2.39, targetA = 16 / 9;
      var cropW = sw, cropH = Math.round(sw / viewA), cropX = 0, cropY = 0;
      if (cropH > sh) {
        cropH = sh; cropW = Math.round(sh * viewA); cropX = Math.round((sw - cropW) / 2); cropY = 0;
      } else {
        cropY = Math.round((sh - cropH) / 2);
      }
      src = cropCanvas(src, cropX, cropY, cropW, cropH);
      sw = cropW; sh = cropH;
      W = sw; H = Math.round(sw / targetA);
      topPad = Math.max(0, Math.round((H - sh) / 2));
      bottomPad = Math.max(0, H - sh - topPad);
      padX = 0;
    } else if (f.letterbox) {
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
    if (f.edgeCode && !f.sprocket) {
      ctx.save();
      ctx.fillStyle = "#d8c9a8";
      ctx.font = Math.max(9, Math.round(W * 0.009)) + "px monospace";
      ctx.fillText(f.edgeCode + "  FILMLAB", ix + Math.max(6, W * 0.012), iy - Math.max(4, topPad * 0.28));
      ctx.restore();
    }
    if (opts.stock && opts.stock.on && opts.stock.text && !stockSuppressed(opts) && !f.sprocket && !f.cinema && !f.museumMat && !f.proof && !f.miniPolaroid) {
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
    if (f.cinema) { drawCinemaFrame(ctx, W, H, ix, iy, sw, sh, opts); }
    if (f.miniPolaroid) { drawMiniPolaroid(ctx, W, H, ix, iy, sw, sh, opts); }
    if (f.museumMat) { drawMuseumMat(ctx, W, H, ix, iy, sw, sh, opts); }
    if (f.proof) { drawProofFrame(ctx, W, H, ix, iy, sw, sh, opts); }

    var textMark = null;
    var imgBounds = { x: ix, y: iy, w: sw, h: sh };
    if (opts.text && opts.text.on) { textMark = drawTextMark(ctx, W, H, opts.text, imgBounds, f); }

    if (opts.stamp && opts.stamp.on) {
      drawStamp(ctx, W, H, opts.stamp.text || "000000", {
        u: Math.max(1, Math.round((opts.stamp.scale || 2) * Math.max(1, W / 1400))),
        color: opts.stamp.color || "#ff7a1a",
        pos: opts.stamp.pos || "br",
        bounds: imgBounds,
        avoid: textMark ? { x: textMark.x, y: textMark.y, w: textMark.w, h: textMark.bottom - textMark.y } : null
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
    var holeH = Math.max(2, Math.round(bandH * 0.24));
    var holeW = Math.round(holeH * 1.25);
    var gap = Math.round(holeW * 3.0);
    ctx.save();
    ctx.fillStyle = "rgba(216,203,176,.46)";
    for (var side = 0; side < 2; side++) {
      var y = side === 0 ? (iy * 0.36) : (iy + sh + bandH * 0.38);
      for (var x = ix + gap * 0.35; x < ix + sw - holeW; x += gap) {
        ctx.fillRect(Math.round(x), Math.round(y), holeW, holeH);
      }
    }
    ctx.restore();
  }

  function frameFilmName(opts) {
    return String((opts && opts.stock && opts.stock.text) || (opts && opts.text && opts.text.film) || "FILMLAB").slice(0, 40);
  }
  function frameDateText(opts) {
    if (!(opts && opts.stamp && opts.stamp.on)) { return ""; }
    return String(opts.stamp.text || "").replace(/\s+/g, "");
  }
  function drawCinemaFrame(ctx, W, H, ix, iy, sw, sh, opts) {
    var bot = Math.max(0, H - (iy + sh));
    ctx.save();
    ctx.fillStyle = "rgba(235,229,216,.16)";
    ctx.fillRect(ix, iy - 1, sw, 1);
    ctx.fillRect(ix, iy + sh, sw, 1);
    var fs = Math.max(10, Math.round(W * 0.017));
    var topFs = Math.max(8, Math.round(W * 0.0105));
    ctx.font = topFs + "px monospace";
    ctx.fillStyle = "rgba(235,229,216,.48)";
    ctx.textAlign = "right";
    ctx.fillText("2.39 : 1", ix + sw - W * 0.018, Math.max(topFs, iy * 0.72));
    var cap = "FILM · " + frameFilmName(opts), dt = frameDateText(opts);
    if (dt) { cap += "   " + dt.slice(0, 2) + "." + dt.slice(2, 4) + "." + dt.slice(4, 6); }
    ctx.textAlign = "center";
    ctx.fillStyle = "#d8cdb8";
    ctx.font = "500 " + fs + "px \"FLSerifSC\", Georgia, serif";
    if (bot >= fs * 2.1) {
      ctx.fillText(cap, W / 2, iy + sh + bot * 0.62);
    } else {
      var gh = Math.max(fs * 2, Math.round(sh * 0.075));
      var grd = ctx.createLinearGradient(0, iy + sh - gh, 0, iy + sh);
      grd.addColorStop(0, "rgba(0,0,0,0)");
      grd.addColorStop(1, "rgba(0,0,0,.72)");
      ctx.fillStyle = grd;
      ctx.fillRect(ix, iy + sh - gh, sw, gh);
      ctx.fillStyle = "#e2d8c5";
      ctx.fillText(cap, W / 2, iy + sh - gh * 0.22);
    }
    ctx.restore();
  }
  function drawMiniPolaroid(ctx, W, H, ix, iy, sw, sh, opts) {
    var bot = Math.max(0, H - (iy + sh));
    ctx.save();
    ctx.strokeStyle = "rgba(80,67,48,.18)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(ix + sw * 0.08, iy + sh + bot * 0.10);
    ctx.lineTo(ix + sw * 0.92, iy + sh + bot * 0.10);
    ctx.stroke();
    var fs = Math.max(9, Math.round(W * 0.0145));
    ctx.textAlign = "center";
    ctx.fillStyle = "rgba(48,40,31,.76)";
    ctx.font = "italic " + fs + "px \"FLSerifSC\", Georgia, serif";
    ctx.fillText(frameFilmName(opts), W / 2, iy + sh + bot * 0.44);
    var dt = frameDateText(opts);
    if (dt) {
      ctx.font = Math.max(7, Math.round(fs * 0.72)) + "px monospace";
      ctx.fillStyle = "rgba(48,40,31,.48)";
      ctx.fillText(dt.slice(0, 2) + "." + dt.slice(2, 4) + "." + dt.slice(4, 6), W / 2, iy + sh + bot * 0.63);
    }
    ctx.restore();
  }
  function drawMuseumMat(ctx, W, H, ix, iy, sw, sh, opts) {
    var groove = Math.max(2, Math.round(W * 0.018));
    ctx.save();
    // 图片落影 + 卡纸内槽：极细深线外侧再压一道高光，形成薄而真实的凹陷。
    ctx.shadowColor = "rgba(44,38,31,.34)";
    ctx.shadowBlur = Math.round(W * 0.018);
    ctx.shadowOffsetY = Math.max(1, Math.round(W * 0.004));
    ctx.strokeStyle = "rgba(44,38,31,.12)";
    ctx.lineWidth = 1;
    ctx.strokeRect(ix, iy, sw, sh);
    ctx.shadowColor = "transparent";
    var gx = ix - groove, gy = iy - groove, gw = sw + groove * 2, gh = sh + groove * 2;
    ctx.strokeStyle = "rgba(55,48,39,.46)";
    ctx.lineWidth = Math.max(1, Math.round(W * 0.0014));
    ctx.strokeRect(gx + 0.5, gy + 0.5, gw - 1, gh - 1);
    ctx.strokeStyle = "rgba(255,252,244,.64)";
    ctx.lineWidth = 1;
    ctx.strokeRect(gx - 1.5, gy - 1.5, gw + 3, gh + 3);
    // 外沿轻微压暗，让厚卡纸有立体坡度。
    var e = Math.max(4, Math.round(W * 0.010));
    ctx.strokeStyle = "rgba(48,42,34,.12)";
    ctx.lineWidth = e;
    ctx.strokeRect(e / 2, e / 2, W - e, H - e);
    var fs = Math.max(8, Math.round(W * 0.0125));
    ctx.font = fs + "px \"FLSansSC\", \"PingFang SC\", sans-serif";
    ctx.fillStyle = "rgba(43,37,30,.62)";
    ctx.textAlign = "right";
    ctx.fillText("A.P.  ·  " + frameFilmName(opts), W - ix * 0.56, H - ix * 0.50);
    ctx.textAlign = "left";
    ctx.fillStyle = "rgba(43,37,30,.38)";
    ctx.font = Math.max(7, Math.round(fs * 0.78)) + "px monospace";
    ctx.fillText("ED. 1 / 1", ix * 0.56, H - ix * 0.50);
    ctx.restore();
  }
  function drawProofFrame(ctx, W, H, ix, iy, sw, sh, opts) {
    var side = Math.max(6, ix);
    var fs = Math.max(8, Math.round(W * 0.0105));
    ctx.save();
    ctx.strokeStyle = "rgba(235,224,203,.30)";
    ctx.lineWidth = 1;
    ctx.strokeRect(ix + 0.5, iy + 0.5, sw - 1, sh - 1);
    ctx.font = fs + "px \"FLMono\", Consolas, monospace";
    ctx.fillStyle = "rgba(226,214,191,.74)";
    ctx.textAlign = "left";
    var proofName = frameFilmName(opts);
    ctx.fillText(proofName && proofName !== "FILMLAB"
      ? "FILMLAB  ·  " + proofName.toUpperCase()
      : "FILMLAB  ·  PROOF", ix + side * 0.22, iy * 0.58);
    var dt = frameDateText(opts);
    ctx.textAlign = "right";
    ctx.fillStyle = "rgba(226,214,191,.56)";
    ctx.fillText(dt ? "PROOF  " + dt : "PROOF  001", ix + sw - side * 0.22, iy * 0.58);
    var bot = Math.max(0, H - (iy + sh));
    ctx.fillStyle = "rgba(226,214,191,.68)";
    ctx.textAlign = "center";
    ctx.fillText("FRAME 12A   ·   " + frameFilmName(opts).toUpperCase(), W / 2, iy + sh + bot * 0.58);
    // 左右片边码：细字竖排，模拟接触印样边缘的 frame number。
    ctx.font = Math.max(7, Math.round(fs * 0.82)) + "px \"FLMono\", Consolas, monospace";
    ctx.fillStyle = "rgba(226,214,191,.40)";
    ctx.save();
    ctx.translate(ix - side * 0.48, iy + sh);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = "left";
    ctx.fillText("11  12A  13  14  15A  ▸", 0, 0);
    ctx.restore();
    ctx.save();
    ctx.translate(ix + sw + side * 0.34, iy + sh);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = "left";
    ctx.fillText("SAFETY FILM  ·  400TX  ·  ▸", 0, 0);
    ctx.restore();
    ctx.restore();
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
