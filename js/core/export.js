/* FilmLab Core · R11-S3 导出管线
 * 50MP 分块调度、全幅网格底、装裱合成、JPG 下载与导出统计都在这里。
 * app-main 只负责把当前图/参数/预览纹理注入。
 */
(function (root) {
  "use strict";

  function create(opt) {
    opt = opt || {};
    function img() { return opt.getImg ? opt.getImg() : null; }
    function exportSource() {
      if (opt.getExportSource) {
        try { var g = opt.getExportSource(); if (g && g.canvas && g.w && g.h) { return { canvas: g.canvas, w: g.w, h: g.h, geom: true }; } } catch (e) { }
      }
      var s = img();
      if (!s) { return null; }
      return { canvas: s, w: s.naturalWidth, h: s.naturalHeight, geom: false };
    }
    function preview() { return opt.getPreview ? opt.getPreview() : null; }
    function opts() { return opt.getOpts ? opt.getOpts() : {}; }
    function frameOpts() { return opt.frameOpts ? opt.frameOpts() : { frame: "none", stamp: { on: false } }; }
    function tel(txt) { if (opt.tel) { opt.tel(txt); } }
    function draw() { if (opt.draw) { opt.draw(); } }
    function texture(cv) {
      if (!cv || !opt.applyTexture) { return cv; }
      try { opt.applyTexture(cv); } catch (e) { }
      return cv;
    }
    function ensureTexture() {
      if (!opt.ensureTexture) { return Promise.resolve(); }
      try { return Promise.resolve(opt.ensureTexture()); } catch (e) { return Promise.resolve(); }
    }

    function maxTex() { return Math.max(1024, opt.eng.maxTextureSize || 4096); }
    function guardSource(W, H) {
      var lim = maxTex();
      if (W > lim || H > lim) {
        throw new Error("源图 " + W + "×" + H + " 超过 GPU 纹理上限 " + lim + "，请先裁剪或缩小源图再导出");
      }
    }

    function tiled(W, H, tile, srcOverride) {
      guardSource(W, H);
      var eng = opt.eng;
      var on = !!(root.FLWarp && opt.getWarpOn && opt.getWarpOn() && root.FLWarp.hasEdits());
      if (root.FLWarp) { root.FLWarp.sync(eng); }
      eng.setWarpEnabled(on);
      var info = exportSource(), source = srcOverride || (info && info.canvas) || img();
      var srcCv = source && source.__rawCanvas ? source.__rawCanvas : source, pv = preview();
      var fullCv = null, oldW = pv ? pv.width : 0, oldH = pv ? pv.height : 0;
      if (srcOverride) {
        fullCv = srcOverride;
        eng.setImage(fullCv, W, H);
      } else if (source && !source.__raw && W === source.naturalWidth && H === source.naturalHeight) {
        fullCv = document.createElement("canvas");
        fullCv.width = W; fullCv.height = H;
        fullCv.getContext("2d").drawImage(srcCv, 0, 0, W, H);
        eng.setImage(fullCv, W, H);
      }
      try {
        return eng.exportTiled(W, H, opts(), tile);
      } finally {
        if (fullCv && pv && oldW && oldH) { eng.setImage(pv, oldW, oldH); }
      }
    }

    function tiledAsync(W, H, tile, hooks, srcOverride) {
      guardSource(W, H);
      var eng = opt.eng;
      hooks = hooks || {};
      var on = !!(root.FLWarp && opt.getWarpOn && opt.getWarpOn() && root.FLWarp.hasEdits());
      if (root.FLWarp) { root.FLWarp.sync(eng); }
      eng.setWarpEnabled(on);
      var info = exportSource(), source = srcOverride || (info && info.canvas) || img();
      var srcCv = source && source.__rawCanvas ? source.__rawCanvas : source, pv = preview();
      var fullCv = null, oldW = pv ? pv.width : 0, oldH = pv ? pv.height : 0;
      if (srcOverride) {
        fullCv = srcOverride;
        eng.setImage(fullCv, W, H);
      } else if (source && !source.__raw && W === source.naturalWidth && H === source.naturalHeight) {
        fullCv = document.createElement("canvas");
        fullCv.width = W; fullCv.height = H;
        fullCv.getContext("2d").drawImage(srcCv, 0, 0, W, H);
        eng.setImage(fullCv, W, H);
      }
      function restore() { if (fullCv && pv && oldW && oldH) { eng.setImage(pv, oldW, oldH); } }
      if (!eng.exportTiledAsync) {
        try { var r0 = eng.exportTiled(W, H, opts(), tile); restore(); return Promise.resolve(r0); }
        catch (e) { restore(); return Promise.reject(e); }
      }
      return eng.exportTiledAsync(W, H, opts(), tile, hooks).then(function (r) { restore(); return r; },
        function (e) { restore(); throw e; });
    }

    function downloadCanvas(cv, name) {
      return new Promise(function (resolve) {
        cv.toBlob(function (bl) {
          if (!bl) { resolve(0); return; }
          var a = document.createElement("a");
          a.href = URL.createObjectURL(bl);
          a.download = name;
          a.click();
          setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
          resolve(bl.size);
        }, "image/jpeg", 0.95);
      });
    }

    function saveJPGAsync(hooks) {
      var info = exportSource(); if (!info) { return Promise.resolve(null); }
      var W = info.w, H = info.h;
      var t0 = performance.now();
      hooks = hooks || {};
      return ensureTexture().then(function () {
        return tiledAsync(W, H, 2048, hooks, info.geom ? info.canvas : null);
      }).then(function (res) {
        if (!res || res.cancelled) {
          tel(res && res.cancelled ? "已取消导出" : "导出失败：分块渲染没有返回画布");
          return res || { cancelled: true };
        }
        var cv = res.canvas, tiles = res.tiles, ms = Math.round(performance.now() - t0);
        texture(cv);
        var fo = frameOpts();
        if (fo.frame !== "none" || fo.stamp.on) { cv = root.FLLutFrames.compose(cv, fo); }
        if (hooks.onPhase) { hooks.onPhase("download"); }
        return downloadCanvas(cv, "filmlab_" + cv.width + "x" + cv.height + ".jpg").then(function () {
          if (cv.scaled) {
            tel("超出安全像素上限，已等比缩至 " + Math.round(cv.scale * 100) + "%（" + cv.width + "×" + cv.height + "）");
          } else {
            tel("导出 " + cv.width + "×" + cv.height + " · " + tiles + " 块 · " + ms + " ms");
          }
          draw();
          return { tiles: tiles, ms: ms, w: cv.width, h: cv.height, size: cv.size };
        });
      }).catch(function (e) {
        var msg = "导出失败：" + (e && e.message ? e.message : e);
        tel(msg);
        if (root.alert) { root.alert(msg); }
        throw e;
      });
    }

    function saveJPG() {
      var info = exportSource(); if (!info) { return null; }
      var W = info.w, H = info.h;
      var t0 = performance.now();
      var res = null, cv = null, tiles = 1;
      try {
        res = tiled(W, H, 2048, info.geom ? info.canvas : null);
      } catch (e) {
        var msg = "导出失败：" + (e && e.message ? e.message : e);
        tel(msg);
        if (root.alert) { root.alert(msg); }
        return null;
      }
      if (!res || !res.canvas) {
        tel("导出失败：分块渲染没有返回画布");
        if (root.alert) { root.alert("导出失败：分块渲染没有返回画布"); }
        return null;
      }
      cv = res.canvas;
      tiles = res.tiles;
      texture(cv);
      var fo = frameOpts();
      if (fo.frame !== "none" || fo.stamp.on) { cv = root.FLLutFrames.compose(cv, fo); }
      var ms = Math.round(performance.now() - t0);
      cv.toBlob(function (bl) {
        var a = document.createElement("a");
        a.href = URL.createObjectURL(bl);
        a.download = "filmlab_" + cv.width + "x" + cv.height + ".jpg";
        a.click();
        if (cv.scaled) {
          tel("超出安全像素上限，已等比缩至 " + Math.round(cv.scale * 100) + "%（" + cv.width + "×" + cv.height + "）");
        } else {
          tel("导出 " + cv.width + "×" + cv.height + " · " + tiles + " 块 · " + ms + " ms");
        }
        draw();
      }, "image/jpeg", 0.95);
      return { tiles: tiles, ms: ms };
    }

    function seam(c, tile) {
      var ctx = c.getContext("2d");
      var maxSeam = 0, maxInner = 0;
      for (var x = tile; x < c.width - 1; x += tile) {
        var colA = ctx.getImageData(x - 1, 0, 1, c.height).data;
        var colB = ctx.getImageData(x, 0, 1, c.height).data;
        var s = 0, n = 0;
        for (var y = 0; y < c.height; y += 4) {
          s += Math.abs(colA[y * 4] - colB[y * 4]) + Math.abs(colA[y * 4 + 1] - colB[y * 4 + 1]) + Math.abs(colA[y * 4 + 2] - colB[y * 4 + 2]);
          n++;
        }
        maxSeam = Math.max(maxSeam, s / n);
      }
      for (var k = 0; k < 6; k++) {
        var xx = Math.round(20 + k * 37);
        var a = ctx.getImageData(xx, 0, 1, c.height).data, b = ctx.getImageData(xx + 1, 0, 1, c.height).data;
        var s2 = 0, n2 = 0;
        for (var y2 = 0; y2 < c.height; y2 += 4) {
          s2 += Math.abs(a[y2 * 4] - b[y2 * 4]) + Math.abs(a[y2 * 4 + 1] - b[y2 * 4 + 1]) + Math.abs(a[y2 * 4 + 2] - b[y2 * 4 + 2]);
          n2++;
        }
        maxInner = Math.max(maxInner, s2 / n2);
      }
      return { maxSeamMeanAbs: +maxSeam.toFixed(2), maxInnerMeanAbs: +maxInner.toFixed(2) };
    }

    function export50(frameId, stampOn, tileOpt) {
      var info = exportSource(); if (!info) { return null; }
      var W = info.w, H = info.h;
      if (opt.setFrame) { opt.setFrame(frameId, stampOn); }
      var t0 = performance.now();
      var mem0 = performance.memory ? performance.memory.usedJSHeapSize : 0;
      var res;
      try {
        res = tiled(W, H, tileOpt || 2048, info.geom ? info.canvas : null);
      } catch (e) {
        var msg = "导出失败：" + (e && e.message ? e.message : e);
        tel(msg);
        if (root.alert) { root.alert(msg); }
        throw e;
      }
      var tImg = performance.now() - t0;
      var cv = res.canvas, tiles = res.tiles, tile = res.tile;
      var sm = seam(cv, tile);
      var tCompose0 = performance.now();
      texture(cv);
      var fo = frameOpts();
      var cvF = (fo.frame !== "none" || fo.stamp.on) ? root.FLLutFrames.compose(cv, fo) : cv;
      var tCompose = performance.now() - tCompose0;
      var mem1 = performance.memory ? performance.memory.usedJSHeapSize : 0;
      var out = {
        src: W + "x" + H, pixelsMP: +((W * H) / 1e6).toFixed(2),
        tiles: tiles, tile: tile, msImage: Math.round(tImg), tileMsAvg: Math.round(res.ms / tiles),
        frame: fo.frame, out: cvF.width + "x" + cvF.height, outMP: +((cvF.width * cvF.height) / 1e6).toFixed(2),
        msCompose: Math.round(tCompose), scaled: !!cvF.scaled, scale: cvF.scale,
        heapMB: mem0 ? [+(mem0 / 1048576).toFixed(1), +(mem1 / 1048576).toFixed(1)] : "n/a",
        seam: sm, glErr: opt.eng.gl.getError(), total: Math.round(performance.now() - t0),
        tileGHdr: res.tileGHdr, tileOHdr: res.tileOHdr, hdr: res.hdr
      };
      root.__lastFrame = cvF;
      if (opt.onFrame) { opt.onFrame(cvF); }
      if (cvF.scaled) {
        tel("超出安全像素上限，已等比缩至 " + Math.round(cvF.scale * 100) + "%（" + cvF.width + "×" + cvF.height + "）");
      } else {
        tel("导出 " + cvF.width + "×" + cvF.height + " · " + tiles + " 块 · " + Math.round(performance.now() - t0) + " ms");
      }
      return out;
    }

    function export50Async(frameId, stampOn, tileOpt, hooks) {
      var info = exportSource(); if (!info) { return Promise.resolve(null); }
      var W = info.w, H = info.h;
      hooks = hooks || {};
      if (opt.setFrame && !hooks.skipSetFrame) { opt.setFrame(frameId, stampOn); }
      var t0 = performance.now();
      var mem0 = performance.memory ? performance.memory.usedJSHeapSize : 0;
      return tiledAsync(W, H, tileOpt || 2048, hooks, info.geom ? info.canvas : null).then(function (res) {
        if (!res || res.cancelled) {
          tel(res && res.cancelled ? "已取消导出" : "导出失败：分块渲染没有返回画布");
          return { cancelled: true, tiles: res ? res.tiles : 0, tilesTotal: res ? res.total : 0, total: Math.round(performance.now() - t0), ms: Math.round(performance.now() - t0) };
        }
        var tImg = performance.now() - t0;
        var cv = res.canvas, tiles = res.tiles, tile = res.tile;
        if (hooks.onPhase) { hooks.onPhase("seam"); }
        var sm = seam(cv, tile);
        var tCompose0 = performance.now();
        texture(cv);
        var fo = frameOpts();
        var cvF = (fo.frame !== "none" || fo.stamp.on || (fo.text && fo.text.on)) ? root.FLLutFrames.compose(cv, fo) : cv;
        var tCompose = performance.now() - tCompose0;
        var mem1 = performance.memory ? performance.memory.usedJSHeapSize : 0;
        var out = {
          src: W + "x" + H, pixelsMP: +((W * H) / 1e6).toFixed(2),
          tiles: tiles, tilesTotal: res.total || (Math.ceil(res.w / res.tile) * Math.ceil(res.h / res.tile)), tile: tile, msImage: Math.round(tImg), tileMsAvg: Math.round(res.ms / tiles),
          frame: fo.frame, out: cvF.width + "x" + cvF.height, outMP: +((cvF.width * cvF.height) / 1e6).toFixed(2),
          msCompose: Math.round(tCompose), scaled: !!cvF.scaled, scale: cvF.scale,
          heapMB: mem0 ? [+(mem0 / 1048576).toFixed(1), +(mem1 / 1048576).toFixed(1)] : "n/a",
          seam: sm, glErr: opt.eng.gl.getError(), total: Math.round(performance.now() - t0),
          tileGHdr: res.tileGHdr, tileOHdr: res.tileOHdr, hdr: res.hdr
        };
        root.__lastFrame = cvF;
        if (hooks.onFrame) { hooks.onFrame(cvF); }
        if (opt.onFrame) { opt.onFrame(cvF); }
        if (cvF.scaled) {
          tel("超出安全像素上限，已等比缩至 " + Math.round(cvF.scale * 100) + "%（" + cvF.width + "×" + cvF.height + "）");
        } else {
          tel("导出 " + cvF.width + "×" + cvF.height + " · " + tiles + " 块 · " + Math.round(performance.now() - t0) + " ms");
        }
        return out;
      }).catch(function (e) {
        var msg = "导出失败：" + (e && e.message ? e.message : e);
        tel(msg);
        if (root.alert) { root.alert(msg); }
        throw e;
      });
    }

    return { tiled: tiled, tiledAsync: tiledAsync, saveJPG: saveJPG, saveJPGAsync: saveJPGAsync, export50: export50, export50Async: export50Async, ensureTexture: ensureTexture, seam: seam, downloadCanvas: downloadCanvas };
  }

  root.FLExport = { create: create };
})(window);
