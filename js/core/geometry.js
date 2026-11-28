/* FilmLab Core · R12-M6 · 构图几何预合成
 * 裁剪 / 0.1° 拉直 / 90° 旋转 / 翻转 / 垂直·水平透视。
 * 采用“源图先几何预合成，再进 WebGL 调色”的可逆链路：
 * 预览走 960/2048，导出走原分辨率，输出宽高严格等于裁剪后比例。
 */
(function (root) {
  "use strict";

  var RATIOS = [["orig", "原比例"], ["free", "自由"], ["1:1", "1:1"], ["3:2", "3:2"], ["2:3", "2:3"], ["4:3", "4:3"], ["3:4", "3:4"], ["4:5", "4:5"], ["5:4", "5:4"], ["16:9", "16:9"], ["9:16", "9:16"]];
  function def() {
    return { ratio: "orig", free: { x: 0, y: 0, w: 1, h: 1 }, straight: 0, rotate90: 0, flipH: false, flipV: false, perspV: 0, perspH: 0 };
  }
  function num(v, d) { var x = Number(v); return isFinite(x) ? x : d; }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function normalize(g) {
    g = Object.assign(def(), g || {});
    g.free = Object.assign({ x: 0, y: 0, w: 1, h: 1 }, g.free || {});
    g.free.w = clamp(num(g.free.w, 1), 0.02, 1);
    g.free.h = clamp(num(g.free.h, 1), 0.02, 1);
    g.free.x = clamp(num(g.free.x, 0), 0, 1 - g.free.w);
    g.free.y = clamp(num(g.free.y, 0), 0, 1 - g.free.h);
    g.straight = clamp(num(g.straight, 0), -45, 45);
    g.rotate90 = ((Math.round(num(g.rotate90, 0)) % 4) + 4) % 4;
    g.perspV = clamp(num(g.perspV, 0), -45, 45);
    g.perspH = clamp(num(g.perspH, 0), -45, 45);
    g.flipH = !!g.flipH; g.flipV = !!g.flipV;
    if (!RATIOS.some(function (r) { return r[0] === g.ratio; })) { g.ratio = "orig"; }
    return g;
  }
  function sig(g) {
    g = normalize(g);
    return [g.ratio, g.free.x.toFixed(3), g.free.y.toFixed(3), g.free.w.toFixed(3), g.free.h.toFixed(3),
      g.straight.toFixed(2), g.rotate90, +g.flipH, +g.flipV, g.perspV.toFixed(1), g.perspH.toFixed(1)].join("|");
  }
  function hasEdits(g) {
    g = normalize(g);
    return !(g.ratio === "orig" && !hasFree(g) && Math.abs(g.straight) < 0.001 && !g.rotate90 && !g.flipH && !g.flipV && Math.abs(g.perspV) < 0.001 && Math.abs(g.perspH) < 0.001);
  }
  function hasFree(g) { return g.free.x > 0.0001 || g.free.y > 0.0001 || g.free.w < 0.9999 || g.free.h < 0.9999; }
  function aspectOf(ratio) {
    if (ratio === "1:1") { return 1; }
    if (ratio === "3:2") { return 3 / 2; }
    if (ratio === "2:3") { return 2 / 3; }
    if (ratio === "4:3") { return 4 / 3; }
    if (ratio === "3:4") { return 3 / 4; }
    if (ratio === "4:5") { return 4 / 5; }
    if (ratio === "5:4") { return 5 / 4; }
    if (ratio === "16:9") { return 16 / 9; }
    if (ratio === "9:16") { return 9 / 16; }
    return 0;
  }
  function cropPx(sw, sh, g) {
    g = normalize(g);
    if (g.ratio === "free") {
      return { x: Math.round(sw * g.free.x), y: Math.round(sh * g.free.y), w: Math.max(2, Math.round(sw * g.free.w)), h: Math.max(2, Math.round(sh * g.free.h)) };
    }
    var ar = aspectOf(g.ratio);
    if (!ar) { return { x: 0, y: 0, w: sw, h: sh }; }
    var cw = sw, ch = Math.round(sw / ar);
    if (ch > sh) { ch = sh; cw = Math.round(sh * ar); }
    return { x: Math.round((sw - cw) / 2), y: Math.round((sh - ch) / 2), w: cw, h: ch };
  }
  function outSize(sw, sh, g, maxDim) {
    g = normalize(g);
    var c = cropPx(sw, sh, g);
    var ow = c.w, oh = c.h;
    if (g.rotate90 % 2 === 1) { var t = ow; ow = oh; oh = t; }
    var scale = maxDim ? Math.min(1, maxDim / Math.max(ow, oh)) : 1;
    return { w: Math.max(1, Math.round(ow * scale)), h: Math.max(1, Math.round(oh * scale)), crop: c, scale: scale };
  }
  function drawPerspectiveV(ctx, W, H, amount) {
    if (!amount) { return; }
    var amt = clamp(amount, -45, 45) / 45;
    var tmp = document.createElement("canvas"); tmp.width = W; tmp.height = H;
    var tc = tmp.getContext("2d"); tc.drawImage(ctx.canvas, 0, 0);
    ctx.clearRect(0, 0, W, H);
    var step = Math.max(1, Math.round(H / 900));
    for (var y = 0; y < H; y += step) {
      var u = (y + step / 2) / H, sx = 1 + amt * 0.85 * (u * 2 - 1);
      var dw = Math.max(1, W * sx), dx = (W - dw) / 2;
      ctx.drawImage(tmp, 0, y, W, Math.min(step, H - y), dx, y, dw, Math.min(step, H - y));
    }
  }
  function drawPerspectiveH(ctx, W, H, amount) {
    if (!amount) { return; }
    var amt = clamp(amount, -45, 45) / 45;
    var tmp = document.createElement("canvas"); tmp.width = W; tmp.height = H;
    var tc = tmp.getContext("2d"); tc.drawImage(ctx.canvas, 0, 0);
    ctx.clearRect(0, 0, W, H);
    var step = Math.max(1, Math.round(W / 900));
    for (var x = 0; x < W; x += step) {
      var u = (x + step / 2) / W, sy = 1 + amt * 0.85 * (u * 2 - 1);
      var dh = Math.max(1, H * sy), dy = (H - dh) / 2;
      ctx.drawImage(tmp, x, 0, Math.min(step, W - x), H, x, dy, Math.min(step, W - x), dh);
    }
  }
  function compose(src, geo, maxDim) {
    if (!src) { return null; }
    var sw = src.naturalWidth || src.width, sh = src.naturalHeight || src.height;
    if (!sw || !sh) { return null; }
    var g = normalize(geo), size = outSize(sw, sh, g, maxDim || 0);
    var c = size.crop;
    var cropCv = document.createElement("canvas"); cropCv.width = size.w; cropCv.height = size.h;
    var cctx = cropCv.getContext("2d");
    var rot = g.rotate90 % 2 === 1;
    // 90° 旋转直接把裁剪区按旋转后的画布绘制；flip 在源坐标系先做负缩放。
    cctx.save();
    cctx.translate(size.w / 2, size.h / 2);
    cctx.rotate((g.rotate90 * Math.PI) / 2);
    if (g.flipH || g.flipV) { cctx.scale(g.flipH ? -1 : 1, g.flipV ? -1 : 1); }
    // 旋转 90° 后输出宽高互换；旋转坐标系里的绘制盒仍是“裁剪宽 × 裁剪高”。
    var drawW = rot ? size.h : size.w;
    var drawH = rot ? size.w : size.h;
    cctx.drawImage(src, c.x, c.y, c.w, c.h, -drawW / 2, -drawH / 2, drawW, drawH);
    cctx.restore();
    if (Math.abs(g.straight) > 0.001) {
      var tmp = document.createElement("canvas"); tmp.width = size.w; tmp.height = size.h;
      var tctx = tmp.getContext("2d");
      var rad = (g.straight * Math.PI) / 180;
      var cover = 1 + Math.abs(Math.sin(rad)) * 1.08 + Math.abs(Math.sin(rad)) * Math.abs(Math.cos(rad)) * 0.12;
      tctx.translate(size.w / 2, size.h / 2); tctx.rotate(rad); tctx.scale(cover, cover);
      tctx.drawImage(cropCv, -size.w / 2, -size.h / 2, size.w, size.h);
      cctx.clearRect(0, 0, size.w, size.h);
      cctx.drawImage(tmp, 0, 0);
    }
    drawPerspectiveV(cctx, size.w, size.h, g.perspV);
    drawPerspectiveH(cctx, size.w, size.h, g.perspH);
    return { canvas: cropCv, w: size.w, h: size.h, crop: c, sig: sig(g), scale: size.scale };
  }
  function fromPreset(ratio, sourceW, sourceH) {
    var g = def(); g.ratio = ratio || "orig";
    return g;
  }
  function freeFromRect(x, y, w, h) {
    return { x: clamp(x, 0, 1), y: clamp(y, 0, 1), w: clamp(w, 0.02, 1 - x), h: clamp(h, 0.02, 1 - y) };
  }
  root.FLGeometry = { def: def, normalize: normalize, sig: sig, hasEdits: hasEdits, cropPx: cropPx, outSize: outSize, compose: compose, aspectOf: aspectOf, freeFromRect: freeFromRect, RATIOS: RATIOS };
})(window);
