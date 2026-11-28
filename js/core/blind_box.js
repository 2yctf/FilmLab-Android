/**
 * FilmLab Core · 3×3 印相盲盒（R9-S2）
 * -------------------------------------------------------------------------
 * 从一套基准参数出发，按种子生成 9 个「同一卷胶片的不同冲洗」变体：
 * LUT 在给定清单里轮换，影调/颗粒/暗角/清晰度在各自可用区间内随机，
 * 渲染成 3×3 印相接触表（contact sheet），点哪格就用哪格。
 */
(function (root) {
  "use strict";

  function mulberry32(a) {
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      var t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }

  function pick(rnd, lo, hi) { return lo + (hi - lo) * rnd(); }
  function ipick(rnd, lo, hi) { return Math.round(pick(rnd, lo, hi)); }
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }

  /**
   * @param {string[]} lutIds 参与盲盒的 LUT id 列表（至少 1 个）
   * @param {object} base   基准参数（引擎 opts）
   * @param {number} seed   种子，同一个种子出同一卷
   * @param {number} n      默认 9
   */
  function variants(lutIds, base, seed, n) {
    n = n || 9;
    var rnd = mulberry32(seed || 20261127);
    base = base || {};
    var out = [];
    var labels = ["A", "B", "C", "D", "E", "F", "G", "H", "I"];

    for (var i = 0; i < n; i++) {
      var lutId = lutIds[i % lutIds.length];
      var o = {};
      for (var k in base) { if (Object.prototype.hasOwnProperty.call(base, k)) { o[k] = base[k]; } }

      // 三个「冲洗档」：轻 / 中 / 重，保证 9 格有梯度而不是纯随机
      var tier = Math.floor(i / 3);           // 0..2
      var vib = [0.82, 1.0, 1.18][tier];

      o.contrast = clamp(Math.round(pick(rnd, -6, 18) * vib), -30, 40);
      o.clarity = clamp(Math.round(pick(rnd, -10, 34) * vib), -40, 60);
      o.grain = clamp(Math.round(pick(rnd, 16, 34) + tier * 12), 0, 80);
      o.vignette = clamp(Math.round(pick(rnd, 8, 22) + tier * 6), 0, 60);
      o.fade = clamp(Math.round(pick(rnd, 0, 12) + tier * 6), 0, 40);
      o.hiDesat = clamp(Math.round(pick(rnd, 0, 35)), 0, 100);
      o.colorChrome = clamp(Math.round(pick(rnd, 0, 30)), 0, 100);
      o.vibrance = clamp(Math.round(pick(rnd, -8, 12)), -40, 40);
      o.halation = clamp(Math.round(o.halation || pick(rnd, 0, 20) + tier * 8), 0, 60);
      o.diffusion = clamp(Math.round(pick(rnd, 0, 10) + tier * 4), 0, 40);
      o.toeAmt = clamp(Math.round(pick(rnd, 0, 20)), 0, 60);
      o.toeB = clamp(Math.round(pick(rnd, -20, 20)), -60, 60);
      o.lutOpacity = 100;
      o.strength = 100;

      out.push({
        idx: i, label: labels[i],
        lutId: lutId,
        opts: o,
        tag: ["轻冲", "标准", "浓冲"][tier]
      });
    }
    return out;
  }

  /**
   * 渲染接触表。
   * @param {function} renderFn (variant, w, h) -> HTMLCanvasElement
   * @param {Array} vars  variants()
   * @param {object} opt  { cellW, gap, cols, title(boolean) }
   */
  function sheet(renderFn, vars, opt) {
    opt = opt || {};
    var cols = opt.cols || 3;
    var gap = opt.gap || 6;
    var titleH = opt.title === false ? 0 : 30;
    var cellW = opt.cellW || 300;

    // 先渲染每格，拿到实际高度（按原图比例）
    var cells = vars.map(function (v) {
      var c = renderFn(v, cellW);
      return { v: v, c: c };
    });
    var cellH = cells.reduce(function (m, x) { return Math.max(m, x.c.height); }, 0);

    var rows = Math.ceil(cells.length / cols);
    var out = document.createElement("canvas");
    out.width = cols * cellW + (cols + 1) * gap;
    out.height = titleH + rows * cellH + (rows + 1) * gap;
    var ctx = out.getContext("2d");
    ctx.fillStyle = "#121110";
    ctx.fillRect(0, 0, out.width, out.height);
    if (titleH) {
      ctx.fillStyle = "#d89b52";
      ctx.font = 'bold 16px "Microsoft YaHei", sans-serif';
      ctx.textBaseline = "middle";
      ctx.fillText("3×3 印相盲盒 · 点选一格应用（同一卷不同冲洗）", gap + 2, titleH / 2 + 2);
    }

    cells.forEach(function (x, i) {
      var r = Math.floor(i / cols), cIdx = i % cols;
      var x0 = gap + cIdx * (cellW + gap);
      var y0 = titleH + gap + r * (cellH + gap);
      ctx.drawImage(x.c, x0, y0 + (cellH - x.c.height) / 2);
      // 角标
      ctx.fillStyle = "rgba(0,0,0,.62)";
      ctx.fillRect(x0, y0, 26, 22);
      ctx.fillStyle = "#f2d7a8";
      ctx.font = 'bold 14px Consolas, monospace';
      ctx.fillText(x.v.label, x0 + 7, y0 + 15);
      ctx.fillStyle = "rgba(0,0,0,.55)";
      ctx.fillRect(x0, y0 + cellH - 20, cellW, 20);
      ctx.fillStyle = "#cfc3ae";
      ctx.font = '12px "Microsoft YaHei", sans-serif';
      ctx.fillText(x.v.tag + " · " + (x.v.lutId || "").replace("custom_", ""), x0 + 6, y0 + cellH - 7);
    });

    // 布局真导出：页面点击命中必须复用这份数据，不得另算一套常量
    var rects = cells.map(function (x, i) {
      var r = Math.floor(i / cols), cIdx = i % cols;
      return {
        idx: i,
        x: gap + cIdx * (cellW + gap),
        y: titleH + gap + r * (cellH + gap),
        w: cellW,
        h: cellH
      };
    });
    out.layout = { cols: cols, rows: rows, cellW: cellW, cellH: cellH, gap: gap, titleH: titleH,
      width: out.width, height: out.height, rects: rects };
    return out;
  }

  /** 命中最简单版：按 layout.rects 顺序返回第一个命中的格子序号，未命中返回 -1 */
  function hitTest(layout, px, py) {
    if (!layout || !layout.rects) { return -1; }
    for (var i = 0; i < layout.rects.length; i++) {
      var r = layout.rects[i];
      if (px >= r.x && px < r.x + r.w && py >= r.y && py < r.y + r.h) { return r.idx; }
    }
    return -1;
  }

  /**
   * ★ R9-S3fix：盲盒单格烘焙 .cube（浮点精度，不再做 8bit 量化）
   * 烘焙顺序与引擎一致：WB 表 → LUT 四面体（含 lutOpacity）→ 影调/对比/褪色/趾部表 → 点色算子。
   * 连「非空间点色项」一起烘：saturation / vibrance / colorChrome / hiDesat / 暗房(bw) / 分离色调。
   * 按规范排除空间或随机项：grain / halation / diffusion / leak / dust / vignette / chromatic / clarity。
   */
  function bakeCube(v, grid, baseOpts, title) {
    var FG = (typeof root !== "undefined" && root.FLGrade) ? root.FLGrade : null;
    var LT = (typeof root !== "undefined" && root.FLLutTools) ? root.FLLutTools : null;
    if (!FG || !LT || !grid) { return null; }
    baseOpts = baseOpts || {};
    var o = {}, k;
    for (k in baseOpts) { if (Object.prototype.hasOwnProperty.call(baseOpts, k)) { o[k] = baseOpts[k]; } }
    for (k in v.opts) { if (Object.prototype.hasOwnProperty.call(v.opts, k)) { o[k] = v.opts[k]; } }
    o.grain = 0; o.halation = 0; o.diffusion = 0; o.leak = 0; o.dust = 0;
    o.vignette = 0; o.chromatic = 0; o.clarity = 0;

    var T = FG.buildTables(o);
    var OPS = FG.makeOps(o);
    var lutP = clamp((o.lutOpacity === undefined ? 100 : o.lutOpacity) / 100, 0, 1);

    function tab(arr, x01) {
      var x = clamp(x01, 0, 1) * 255;
      var i0 = Math.floor(x), i1 = Math.min(255, i0 + 1), f = x - i0;
      return arr[i0] + (arr[i1] - arr[i0]) * f;   // 0..255
    }

    var N = 33;
    var out = new Float32Array(N * N * N * 3);
    var tmp = [0, 0, 0];
    var idx = 0;
    for (var b = 0; b < N; b++) {
      for (var g = 0; g < N; g++) {
        for (var r = 0; r < N; r++) {
          var rr = r / (N - 1), gg = g / (N - 1), bb = b / (N - 1);
          var wr = tab(T.wbR, rr), wg2 = tab(T.wbG, gg), wb2 = tab(T.wbB, bb);
          var lr = wr, lg = wg2, lb = wb2;
          if (lutP > 0.001) {
            LT.tetraAt(grid, wr, wg2, wb2, tmp);
            lr = wr + (tmp[0] - wr) * lutP;
            lg = wg2 + (tmp[1] - wg2) * lutP;
            lb = wb2 + (tmp[2] - wb2) * lutP;
          }
          var pr = tab(T.postR, lr / 255), pg = tab(T.postG, lg / 255), pb = tab(T.postB, lb / 255);
          var res = OPS.needOps ? FG.ops(pr, pg, pb, OPS.ctx) : [pr, pg, pb];
          out[idx++] = clamp(res[0], 0, 255);
          out[idx++] = clamp(res[1], 0, 255);
          out[idx++] = clamp(res[2], 0, 255);
        }
      }
    }
    // 直接把 0..255 的浮点网格交给导出器（内部 /255 + 5 位小数），不经过 Uint8ClampedArray 量化
    return LT.exportCubeText({ size: N, data: out }, title || ("FilmLab Blind " + v.label + " " + (v.lutId || "")));
  }

  // ---- CIELAB（D65）换算，用于 ΔE76 ----
  function _lin(c) { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }
  function labOf(r, g, b, o) {
    var R = _lin(r), G = _lin(g), B = _lin(b);
    var X = R * 0.4124 + G * 0.3576 + B * 0.1805;
    var Y = R * 0.2126 + G * 0.7152 + B * 0.0722;
    var Z = R * 0.0193 + G * 0.1192 + B * 0.9505;
    function f(t) { return t > 0.008856 ? Math.cbrt(t) : (7.787 * t + 16 / 116); }
    o[0] = 116 * f(Y / 1.0) - 16;
    o[1] = 500 * (f(X / 0.95047) - f(Y));
    o[2] = 200 * (f(Y) - f(Z / 1.08883));
    return o;
  }

  /**
   * ★ R9-S3fix：真验证 —— 用 64 个随机 RGB 样本，比较「引擎关掉空间项后的实际输出」与
   * 「导出的 .cube 经 tetraAt 插值后的输出」，给出真实平均/最大 ΔE76。
   * @param sampleFn function(colors[ [r,g,b] ... ]) -> Float32Array/Uint8Array 长度 3*n，值域 0..255
   */
  function verifyBaked(cubeText, v, grid, baseOpts, sampleFn) {
    var LT = (typeof root !== "undefined" && root.FLLutTools) ? root.FLLutTools : null;
    if (!LT) { return null; }
    var g = LT.parseLutToGrid(cubeText, true);
    if (!g || !g.size) { return null; }
    if (typeof sampleFn !== "function") {
      return { error: "verifyBaked 需要 engine sampleFn（否则只是自己比自己）", size: g.size };
    }
    var rnd = mulberry32((v && v.idx ? (0x9E37 + v.idx) : 0x5EED));
    var n = 64, colors = [];
    for (var i = 0; i < n; i++) {
      // 一半均匀覆盖，一半刻意压在暗部/高光/高饱和，避免样本只在中间调
      var mode = i % 4;
      var r, gg, b;
      if (mode === 0) { r = rnd() * 255; gg = rnd() * 255; b = rnd() * 255; }
      else if (mode === 1) { r = rnd() * 40; gg = rnd() * 40; b = rnd() * 40; }
      else if (mode === 2) { r = 215 + rnd() * 40; gg = 215 + rnd() * 40; b = 215 + rnd() * 40; }
      else { r = 128 + rnd() * 127; gg = rnd() * 90; b = rnd() * 90; }
      colors.push([r, gg, b]);
    }
    var eng = sampleFn(colors);
    if (!eng || eng.length < n * 3) { return { error: "sampleFn 返回值不足", size: g.size }; }

    var la = [0, 0, 0], lb = [0, 0, 0], tmp = [0, 0, 0];
    var sumDe = 0, maxDe = 0, sumRgb = 0, maxRgb = 0, atMax = null;
    for (var s = 0; s < n; s++) {
      var c = colors[s];
      LT.tetraAt(g, c[0], c[1], c[2], tmp);
      var er = eng[s * 3], eg = eng[s * 3 + 1], eb = eng[s * 3 + 2];
      labOf(tmp[0], tmp[1], tmp[2], la);
      labOf(er, eg, eb, lb);
      var de = Math.sqrt((la[0] - lb[0]) * (la[0] - lb[0]) + (la[1] - lb[1]) * (la[1] - lb[1]) + (la[2] - lb[2]) * (la[2] - lb[2]));
      var drgb = Math.max(Math.abs(tmp[0] - er), Math.abs(tmp[1] - eg), Math.abs(tmp[2] - eb));
      sumDe += de; sumRgb += drgb;
      if (de > maxDe) { maxDe = de; atMax = [c[0] | 0, c[1] | 0, c[2] | 0, +de.toFixed(2)]; }
      if (drgb > maxRgb) { maxRgb = drgb; }
    }
    return {
      size: g.size, n: n, mode: "engine-64sample",
      meanDe: +(sumDe / n).toFixed(2), maxDe: +maxDe.toFixed(2),
      meanRgbDiff: +(sumRgb / n).toFixed(2), maxRgbDiff: +maxRgb.toFixed(2),
      worstSample: atMax
    };
  }

  var API = { variants: variants, sheet: sheet, hitTest: hitTest, bakeCube: bakeCube, verifyBaked: verifyBaked, mulberry32: mulberry32 };
  if (typeof module !== "undefined" && module.exports) { module.exports = API; }
  if (root) { root.FLBlindBox = API; }
})(typeof window !== "undefined" ? window : (typeof global !== "undefined" ? global : this));
