/* FilmLab Core · R11-S2 蒙版红膜 Worker
 * 将最多 8 层线性/径向/画笔蒙版的逐像素权重计算移出主线程。
 * 主线程只负责 createImageData + putImageData；拖拽/渲染帧内不再跑 maskWeight。
 * 协议：{ id, items, w, h } -> { id, alpha: Uint8ClampedArray(w*h) }
 */
(function () {
  "use strict";
  var rcache = {};
  function rasterBytes(s) {
    if (!s) { return null; }
    if (rcache[s]) { return rcache[s]; }
    var bin = atob(s), arr = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) { arr[i] = bin.charCodeAt(i); }
    rcache[s] = arr;
    return arr;
  }
  function rasterAt(m, x, y) {
    if (!m.raster) { return 0; }
    var rw = Math.max(1, Number(m.raster.w) || 1), rh = Math.max(1, Number(m.raster.h) || 1);
    var bytes = rasterBytes(m.raster.data); if (!bytes) { return 0; }
    var px = Math.max(0, Math.min(rw - 1, Math.round(x * (rw - 1))));
    var py = Math.max(0, Math.min(rh - 1, Math.round(y * (rh - 1))));
    return bytes[py * rw + px] / 255;
  }

  function maskWeight(m, x, y) {
    if (!m || m.on === false) { return 0; }
    var g = m.geo || {}, w = 0;
    if (m.type === "linear") {
      var ang = (Number(g.angle) || 0) * Math.PI / 180;
      var soft = Math.max(0.002, Number(g.soft) || 0.18);
      var t = ((x - (Number(g.x) || 0.5)) * Math.cos(ang) + (y - (Number(g.y) || 0.5)) * Math.sin(ang)) / soft + 0.5;
      t = Math.min(1, Math.max(0, t)); w = t * t * (3 - 2 * t);
    } else if (m.type === "radial") {
      var rx = Math.max(0.002, Number(g.rx) || 0.35), ry = Math.max(0.002, Number(g.ry) || 0.35);
      var dx = (x - (Number(g.x) || 0.5)) / rx, dy = (y - (Number(g.y) || 0.5)) / ry;
      var d = Math.sqrt(dx * dx + dy * dy);
      var fe = Math.min(0.95, Math.max(0, Number(g.feather) === undefined ? 0.5 : Number(g.feather)));
      var s0 = 1 - fe; var t2 = Math.min(1, Math.max(0, (d - s0) / (fe || 1e-6)));
      w = 1 - t2 * t2 * (3 - 2 * t2);
    } else if (m.type === "brush" && m.strokes) {
      for (var i = 0; i < m.strokes.length; i++) {
        var st = m.strokes[i], rr = Number(st.r) || 0.05;
        var ddx = (x - st.x) / rr, ddy = (y - st.y) / rr;
        var dd = Math.sqrt(ddx * ddx + ddy * ddy);
        if (dd < 1) {
          var f = 1 - dd; f = f * f * (3 - 2 * f);
          var ww = (Number(st.s) === undefined ? 0.8 : Number(st.s)) * (dd < 0.55 ? 1 : (1 - (dd - 0.55) / 0.45));
          if (ww > w) { w = ww; }
        }
      }
    } else if (m.type === "raster") {
      w = rasterAt(m, x, y);
    }
    if (m.invert) { w = 1 - w; }
    w *= (Number(m.strength) === undefined ? 1 : Math.max(0, Math.min(1, Number(m.strength) / 100)));
    return Math.min(1, Math.max(0, w));
  }

  function geomWeight(m, x, y) {
    if (!m || m.on === false) { return 0; }
    var g = m.geo || {}, w = 0;
    if (m.type === "linear") {
      var ang = (Number(g.angle) || 0) * Math.PI / 180;
      var soft = Math.max(0.002, Number(g.soft) || 0.18);
      var t = ((x - (Number(g.x) || 0.5)) * Math.cos(ang) + (y - (Number(g.y) || 0.5)) * Math.sin(ang)) / soft + 0.5;
      t = Math.min(1, Math.max(0, t)); w = t * t * (3 - 2 * t);
    } else if (m.type === "radial") {
      var rx = Math.max(0.002, Number(g.rx) || 0.35), ry = Math.max(0.002, Number(g.ry) || 0.35);
      var dx = (x - (Number(g.x) || 0.5)) / rx, dy = (y - (Number(g.y) || 0.5)) / ry;
      var d = Math.sqrt(dx * dx + dy * dy);
      var fe = Math.min(0.95, Math.max(0, Number(g.feather) === undefined ? 0.5 : Number(g.feather)));
      var s0 = 1 - fe; var t2 = Math.min(1, Math.max(0, (d - s0) / (fe || 1e-6)));
      w = 1 - t2 * t2 * (3 - 2 * t2);
    } else if (m.type === "raster") {
      w = rasterAt(m, x, y);
    }
    if (m.invert) { w = 1 - w; }
    return Math.min(1, Math.max(0, w));
  }

  self.onmessage = function (e) {
    var d = e.data || {};
    if (d.mode === "bake") {
      var bw = Math.max(32, Math.min(1536, Math.round(d.w || 32)));
      var bh = Math.max(32, Math.min(1536, Math.round(d.h || 32)));
      var items0 = (d.items || []).slice(0, 8);
      var hasBrush = items0.some(function (m) { return m && m.type === "brush"; });
      if (hasBrush) { self.postMessage({ id: d.id, a: null, b: null, w: bw, h: bh }); return; }
      var a = new Uint8Array(bw * bh * 4), b = new Uint8Array(bw * bh * 4);
      for (var y = 0; y < bh; y++) {
        var py = (y + 0.5) / bh;
        for (var x = 0; x < bw; x++) {
          var px = (x + 0.5) / bw, o = (y * bw + x) * 4;
          for (var i = 0; i < items0.length; i++) {
            var val = Math.round(geomWeight(items0[i], px, py) * 255);
            if (i < 4) { a[o + i] = val; } else { b[o + (i - 4)] = val; }
          }
        }
      }
      self.postMessage({ id: d.id, a: a, b: b, w: bw, h: bh }, [a.buffer, b.buffer]);
      return;
    }
    var w = Math.max(2, Math.min(1024, Math.round(d.w || 2)));
    var h = Math.max(2, Math.min(1024, Math.round(d.h || 2)));
    var items = (d.items || []).slice(0, 8);
    var alpha = new Uint8ClampedArray(w * h);
    for (var y = 0; y < h; y++) {
      var py = (y + 0.5) / h;
      for (var x = 0; x < w; x++) {
        var px = (x + 0.5) / w, wsum = 0;
        for (var i = 0; i < items.length; i++) {
          var mw = maskWeight(items[i], px, py);
          if (mw > wsum) { wsum = mw; }
        }
        alpha[y * w + x] = Math.round(120 * wsum);
      }
    }
    self.postMessage({ id: d.id, alpha: alpha }, [alpha.buffer]);
  };
})(self);
