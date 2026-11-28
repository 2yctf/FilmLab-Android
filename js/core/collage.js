/* FilmLab Core · R12-M7 · 高清胶片拼版工坊
 * 4 套模板：135 三格电影长条 / 2×2 拍立得四宫格 / 双联画册对比 / 竖向胶片连拍
 * 输入为 app 渲染好的高清 canvas（已带当前调色/几何），输出 3000px 级拼版。
 */
(function (root) {
  "use strict";
  var TPL = {
    cine3: { id: "cine3", name: "135 电影长条", desc: "齿孔片基 · 2–4 连幅", w: 3360, h: 1420, gap: 16, bg: "#080807", mat: 54, strip: true },
    polaroid4: { id: "polaroid4", name: "2×2 拍立得四宫格", desc: "米白卡纸 · 手写留白", w: 3000, h: 3100, gap: 26, bg: "#efe8da", mat: 34, strip: false },
    diptych: { id: "diptych", name: "双联画册对比", desc: "黑场画册 · 双页并置", w: 3400, h: 2180, gap: 12, bg: "#0b0b0c", mat: 60, strip: false },
    vertical: { id: "vertical", name: "竖向胶片连拍", desc: "竖幅四连 · 片边编号", w: 1540, h: 3860, gap: 14, bg: "#070707", mat: 42, strip: true }
  };
  var COLORWAYS = [
    { id: "orig", name: "原色", f: "none" },
    { id: "warm", name: "暖调", f: "sepia(0.28) saturate(1.18) brightness(1.02)" },
    { id: "cool", name: "冷调", f: "hue-rotate(-10deg) saturate(1.05) brightness(1.01)" },
    { id: "fade", name: "褪色", f: "saturate(0.68) brightness(1.06) contrast(0.94)" }
  ];

  function cover(ctx, img, x, y, w, h, filter) {
    var iw = img.width || img.naturalWidth, ih = img.height || img.naturalHeight;
    var sc = Math.max(w / iw, h / ih);
    var dw = iw * sc, dh = ih * sc;
    ctx.save();
    ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
    if (filter && filter !== "none" && "filter" in ctx) { ctx.filter = filter; }
    ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
    ctx.restore();
  }
  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y); ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r); ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h); ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r); ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }
  function text(ctx, str, x, y, size, color, align, weight) {
    ctx.save();
    ctx.font = (weight || 500) + " " + size + 'px "NotoSansSCLocal","NotoSansSC","Noto Sans SC",system-ui,sans-serif';
    ctx.fillStyle = color; ctx.textAlign = align || "left"; ctx.textBaseline = "alphabetic";
    ctx.fillText(str, x, y);
    ctx.restore();
  }
  function mono(ctx, str, x, y, size, color, align) {
    ctx.save();
    ctx.font = "500 " + size + 'px "NotoSansMonoLocal","NotoSansMono","Roboto Mono",monospace';
    if ("letterSpacing" in ctx) { ctx.letterSpacing = "1px"; }
    ctx.fillStyle = color; ctx.textAlign = align || "left";
    ctx.fillText(str, x, y);
    ctx.restore();
  }
  function sprocket(ctx, x, y, w, h, vertical) {
    ctx.save();
    ctx.fillStyle = "rgba(0,0,0,.86)";
    ctx.fillRect(x, y, w, h);
    var n = Math.max(6, Math.floor((vertical ? h : w) / 92));
    var len = vertical ? h : w;
    for (var i = 0; i < n; i++) {
      var p = (i + 0.5) * (len / n);
      ctx.fillStyle = "rgba(232,226,208,.20)";
      if (vertical) { roundRect(ctx, x + w / 2 - 10, y + p - 14, 20, 28, 5); }
      else { roundRect(ctx, x + p - 14, y + h / 2 - 10, 28, 20, 5); }
      ctx.fill();
    }
    ctx.restore();
  }

  function layoutCine(sources, o, t) {
    var n = sources.length, gap = o.gap, m = t.mat;
    var top = 92, bot = 92, sh = t.h - top - bot;
    var cw = (t.w - m * 2 - gap * (n - 1)) / n;
    sprocket(ctx0, 0, 0, t.w, 70, false);
    sprocket(ctx0, 0, t.h - 70, t.w, 70, false);
    sources.forEach(function (s, i) {
      var x = m + i * (cw + gap);
      cover(ctx0, s.canvas, x, top, cw, sh);
      ctx0.strokeStyle = "rgba(255,255,255,.12)"; ctx0.lineWidth = 2;
      ctx0.strokeRect(x, top, cw, sh);
      mono(ctx0, "0" + (i + 1), x + 4, top - 14, 22, "rgba(230,220,196,.62)");
    });
  }

  var ctx0 = null;
  function layoutVertical(sources, o, t) {
    var n = sources.length, gap = o.gap, m = t.mat;
    var side = 54, top = 40, bot = 40;
    var cw = t.w - side * 2 - m * 2;
    var ch = (t.h - top - bot - gap * (n - 1) - m * 2) / n;
    sprocket(ctx0, 0, 0, 44, t.h, true);
    sprocket(ctx0, t.w - 44, 0, 44, t.h, true);
    sources.forEach(function (s, i) {
      var y = m + top + i * (ch + gap);
      cover(ctx0, s.canvas, m + side, y, cw, ch);
      mono(ctx0, "FL " + (i + 1) + " / " + n, m + side + 8, y + ch - 12, 20, "rgba(240,232,210,.66)");
    });
  }

  function layoutPolaroid(sources, o, t) {
    var n = sources.length, gap = o.gap;
    var cols = 2, rows = Math.ceil(n / 2);
    var m = t.mat;
    var cw = (t.w - m * 2 - gap * (cols - 1)) / cols;
    var ch = (t.h - m * 2 - gap * (rows - 1)) / rows;
    sources.forEach(function (s, i) {
      var r = Math.floor(i / cols), c = i % cols;
      var x = m + c * (cw + gap), y = m + r * (ch + gap);
      if (n % 2 === 1 && i === n - 1) { x = (t.w - cw) / 2; }
      ctx0.save();
      ctx0.shadowColor = "rgba(30,24,16,.22)"; ctx0.shadowBlur = 28; ctx0.shadowOffsetY = 12;
      ctx0.fillStyle = "#fbf7ee"; roundRect(ctx0, x, y, cw, ch, 8); ctx0.fill();
      ctx0.restore();
      var pad = 26, cap = 94;
      cover(ctx0, s.canvas, x + pad, y + pad, cw - pad * 2, ch - pad - cap);
      mono(ctx0, "FILMLAB · " + ((o.date || "").slice(0, 10) || "—"), x + pad, y + ch - 34, 22, "#5a5146");
      mono(ctx0, "0" + (i + 1), x + cw - pad, y + ch - 34, 20, "#8a7f70", "right");
    });
  }

  function layoutDiptych(sources, o, t) {
    var n = sources.length, gap = o.gap, m = t.mat;
    var cw = (t.w - m * 2 - gap * (n - 1)) / n;
    var ch = t.h - m * 2 - 110;
    sources.forEach(function (s, i) {
      var x = m + i * (cw + gap);
      cover(ctx0, s.canvas, x, m, cw, ch);
      ctx0.strokeStyle = "rgba(255,255,255,.14)"; ctx0.lineWidth = 2; ctx0.strokeRect(x, m, cw, ch);
      mono(ctx0, "FRAME " + (i + 1), x, t.h - m + 4, 24, "rgba(235,228,210,.58)");
    });
    text(ctx0, o.title || "双联画册", t.w - m, t.h - m + 4, 30, "rgba(245,238,220,.85)", "right", 600);
  }

  function compose(tplId, sources, opt) {
    var t = TPL[tplId] || TPL.cine3;
    var o = Object.assign({ gap: t.gap, bg: t.bg, date: "", title: "", colorway: false, scale: 1 }, opt || {});
    var scale = Math.max(0.08, Math.min(1, Number(o.scale) || 1));
    var cv = document.createElement("canvas");
    cv.width = Math.round(t.w * scale); cv.height = Math.round(t.h * scale);
    ctx0 = cv.getContext("2d");
    ctx0.setTransform(scale, 0, 0, scale, 0, 0);
    ctx0.fillStyle = o.bg; ctx0.fillRect(0, 0, t.w, t.h);
    sources = (sources || []).slice(0, 4);
    if (!sources.length) { return cv; }
    if (o.colorway && sources.length === 1) {
      var base = sources[0];
      sources = COLORWAYS.slice(0, Math.max(2, Math.min(4, Number(o.colorwayCount) || 3))).map(function (c) {
        return { canvas: base.canvas, color: c.f, name: c.name };
      });
    }
    if (!o.colorway) {
      // 单图也可正常拼版：按需复制到 2~4 格
      if (sources.length === 1) {
        sources = [sources[0], sources[0]];
      }
    }
    // 应用每格配色滤镜：在 cover 里通过参数传入
    var patched = sources.map(function (s) { return { canvas: s.canvas, color: s.color || "none" }; });
    // 临时替换 cover 的 filter 支持：模板内部需要读取当前格；用代理 canvas 预着色太重，直接在 draw 时用 ctx.filter
    var origCover = cover;
    var idx = 0;
    cover = function (ctx, img, x, y, w, h) { var f = patched[idx] ? patched[idx].color : "none"; idx++; origCover(ctx, img, x, y, w, h, f); };
    if (tplId === "vertical") { layoutVertical(patched, o, t); }
    else if (tplId === "polaroid4") { layoutPolaroid(patched, o, t); }
    else if (tplId === "diptych") { layoutDiptych(patched, o, t); }
    else { layoutCine(patched, o, t); }
    cover = origCover;
    // 片边整体标记
    mono(ctx0, "FILMLAB · " + (o.date || "").slice(0, 10), t.w - 52, 50, 22, "rgba(232,224,204,.55)", "right");
    return cv;
  }

  // R12-M7：拼版 JPEG 写入最小 EXIF（DateTime + DateTimeOriginal），相机/相册可读到拍摄日期。
  function exifSegment(dateStr) {
    var ymd = (dateStr || "").replace(/-/g, "");
    if (!/^\d{8}$/.test(ymd)) {
      var d = new Date();
      ymd = "" + d.getFullYear() + String(d.getMonth() + 1).padStart(2, "0") + String(d.getDate()).padStart(2, "0");
    }
    var stamp = ymd.slice(0, 4) + ":" + ymd.slice(4, 6) + ":" + ymd.slice(6, 8) + " 00:00:00";
    var tiffLen = 96, payload = 6 + tiffLen, total = 4 + payload;
    var a = new Uint8Array(total), p = 4;
    a[0] = 0xFF; a[1] = 0xE1; a[2] = (payload + 2) >> 8; a[3] = (payload + 2) & 0xFF;
    [0x45, 0x78, 0x69, 0x66, 0, 0].forEach(function (v) { a[p++] = v; });
    var t = p; // TIFF 起点
    a.set([0x49, 0x49, 0x2A, 0x00, 0x08, 0x00, 0x00, 0x00], t);
    var d0 = t + 8;
    a[d0] = 2; a[d0 + 1] = 0;
    a[d0 + 2] = 0x32; a[d0 + 3] = 0x01; a[d0 + 4] = 2; a[d0 + 5] = 0;
    a[d0 + 6] = 20; a[d0 + 7] = 0; a[d0 + 8] = 0; a[d0 + 9] = 0;
    a[d0 + 10] = 38; a[d0 + 11] = 0; a[d0 + 12] = 0; a[d0 + 13] = 0;
    a[d0 + 14] = 0x69; a[d0 + 15] = 0x87; a[d0 + 16] = 4; a[d0 + 17] = 0;
    a[d0 + 18] = 1; a[d0 + 19] = 0; a[d0 + 20] = 0; a[d0 + 21] = 0;
    a[d0 + 22] = 58; a[d0 + 23] = 0; a[d0 + 24] = 0; a[d0 + 25] = 0;
    a[d0 + 26] = 0; a[d0 + 27] = 0; a[d0 + 28] = 0; a[d0 + 29] = 0;
    var s1 = d0 + 30;
    for (var i = 0; i < 19; i++) { a[s1 + i] = stamp.charCodeAt(i); }
    a[s1 + 19] = 0;
    var e0 = t + 58;
    a[e0] = 1; a[e0 + 1] = 0;
    a[e0 + 2] = 0x03; a[e0 + 3] = 0x90; a[e0 + 4] = 2; a[e0 + 5] = 0;
    a[e0 + 6] = 20; a[e0 + 7] = 0; a[e0 + 8] = 0; a[e0 + 9] = 0;
    a[e0 + 10] = 76; a[e0 + 11] = 0; a[e0 + 12] = 0; a[e0 + 13] = 0;
    a[e0 + 14] = 0; a[e0 + 15] = 0; a[e0 + 16] = 0; a[e0 + 17] = 0;
    var s2 = t + 76;
    for (var j = 0; j < 19; j++) { a[s2 + j] = stamp.charCodeAt(j); }
    a[s2 + 19] = 0;
    return a;
  }
  function withExifDataUrl(url, dateStr) {
    try {
      var head = "data:image/jpeg;base64,";
      if (!url || url.indexOf(head) !== 0) { return url; }
      var bin = atob(url.slice(head.length)), src = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) { src[i] = bin.charCodeAt(i); }
      if (src[0] !== 0xFF || src[1] !== 0xD8) { return url; }
      var seg = exifSegment(dateStr), out = new Uint8Array(src.length + seg.length);
      out[0] = 0xFF; out[1] = 0xD8;
      out.set(seg, 2);
      out.set(src.subarray(2), 2 + seg.length);
      var s = "", chunk = 8192;
      for (var k = 0; k < out.length; k += chunk) {
        s += String.fromCharCode.apply(null, out.subarray(k, k + chunk));
      }
      return head + btoa(s);
    } catch (e) { return url; }
  }

  root.FLCollage = {
    TPL: TPL, COLORWAYS: COLORWAYS, compose: compose, withExifDataUrl: withExifDataUrl,
    template: function (id) { return TPL[id] || TPL.cine3; }
  };
})(window);
