/* FilmLab · R11-S1b 人像塑形位移场（无第二 GL 上下文 / 零整图重传）
 * -------------------------------------------------------------------------
 * 只做 CPU 位移场与脏矩形打包；变形由 gl_engine.js 的 FS_GRADE 在最前端执行。
 * 场坐标：u=x 从左到右，v=y 从下到上（与 GL 纹理 / gUv 一致）。
 * 存储：field = 内容应移动的位移 w；shader 逆向采样 q = p - w。
 *       推拉向右拖 w.x>0 → 内容向右跟随；Pucker 向心 → 收窄；Bloat 离心 → 放大。
 * 纹理：RGBA8 双通道 16bit 定点，R/G=dx 高/低，B/A=dy 高/低，零点 32768。
 */
(function (global) {
  'use strict';
  var S = 512, RANGE = 0.25;
  var manual = new Float32Array(S * S * 2);
  var autoF = new Float32Array(S * S * 2);
  var field = new Float32Array(S * S * 2);
  var freeze = new Uint8Array(S * S);
  var dirty = null;                 // {x,y,w,h} GL 底部原点
  var undoStack = [], redoStack = [];
  var strength = 1, edits = false;
  var packBuf = new Uint8Array(S * S * 4);
  var freezeCv = null, freezeDirty = true;
  var edgeU = 1e-4;                 // hasEdits 判零阈值（约 0.34px @3376）
  var onAutoReset = null;

  function mark(x0, y0, x1, y1) {
    x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0));
    x1 = Math.min(S, Math.ceil(x1)); y1 = Math.min(S, Math.ceil(y1));
    if (x1 <= x0 || y1 <= y0) { return; }
    if (!dirty) { dirty = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }; return; }
    var ax = Math.min(dirty.x, x0), ay = Math.min(dirty.y, y0);
    var bx = Math.max(dirty.x + dirty.w, x1), by = Math.max(dirty.y + dirty.h, y1);
    dirty.x = ax; dirty.y = ay; dirty.w = bx - ax; dirty.h = by - ay;
  }
  function markAll() { mark(0, 0, S, S); }

  function combineAt(i, prot) {
    var vx = (autoF[i * 2] + manual[i * 2]) * prot;
    var vy = (autoF[i * 2 + 1] + manual[i * 2 + 1]) * prot;
    if (vx > RANGE) vx = RANGE; else if (vx < -RANGE) vx = -RANGE;
    if (vy > RANGE) vy = RANGE; else if (vy < -RANGE) vy = -RANGE;
    field[i * 2] = vx; field[i * 2 + 1] = vy;
  }
  function combineRect(x0, y0, x1, y1) {
    for (var y = y0; y < y1; y++) {
      var row = y * S;
      for (var x = x0; x < x1; x++) {
        var i = row + x;
        combineAt(i, 1 - freeze[i] / 255);
      }
    }
    mark(x0, y0, x1, y1);
  }
  function combineAll() {
    for (var i = 0; i < S * S; i++) { combineAt(i, 1 - freeze[i] / 255); }
    markAll();
    recomputeEdits();
  }
  function recomputeEdits() {
    edits = false;
    for (var i = 0; i < S * S * 2; i++) {
      if (Math.abs(field[i]) > edgeU) { edits = true; return; }
    }
  }

  // 打包脏矩形：固定大缓冲，subarray 不产生百万级分配
  function packRect(r) {
    var w = r.w, h = r.h, out = packBuf.subarray(0, w * h * 4), o = 0;
    for (var y = r.y; y < r.y + h; y++) {
      var row = y * S;
      for (var x = r.x; x < r.x + w; x++) {
        var i = (row + x) * 2;
        var dx = field[i], dy = field[i + 1];
        var ex = Math.round((dx / RANGE) * 32767);
        var ey = Math.round((dy / RANGE) * 32767);
        if (ex > 32767) ex = 32767; else if (ex < -32767) ex = -32767;
        if (ey > 32767) ey = 32767; else if (ey < -32767) ey = -32767;
        var ux = 32768 + ex, uy = 32768 + ey;
        out[o++] = (ux >> 8) & 255; out[o++] = ux & 255;
        out[o++] = (uy >> 8) & 255; out[o++] = uy & 255;
      }
    }
    return out;
  }

  // 把累计脏矩形一次 texSubImage2D 给引擎；拖一笔只传笔刷包围盒
  function sync(eng) {
    if (!eng || !eng.setWarpField || !dirty) { return false; }
    var r = dirty; dirty = null;
    eng.setWarpField(packRect(r), S, { x: r.x, y: r.y, w: r.w, h: r.h });
    return true;
  }

  var autoRect = null;              // 自动面部位移场当前占用的矩形（用于只清理这块）
  function unionRect(a, b) {
    if (!a) { return { x: b.x, y: b.y, w: b.w, h: b.h }; }
    if (!b) { return { x: a.x, y: a.y, w: a.w, h: a.h }; }
    var x0 = Math.min(a.x, b.x), y0 = Math.min(a.y, b.y);
    var x1 = Math.max(a.x + a.w, b.x + b.w), y1 = Math.max(a.y + a.h, b.y + b.h);
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }
  function clearAutoRows(r) {
    if (!r) { return; }
    for (var y = r.y; y < r.y + r.h; y++) {
      var a = y * S * 2, b = a + S * 2;
      autoF.fill(0, a, b);
    }
  }

  function nowVer() { markAll(); }
  function pushUndo() {
    var a = new Int16Array(S * S * 2), k = 32767 / RANGE, i;
    for (i = 0; i < S * S * 2; i++) { a[i] = Math.round(field[i] * k); }
    undoStack.push({ f: a, z: freeze.slice() });
    if (undoStack.length > 30) { undoStack.shift(); }
    redoStack.length = 0;
  }
  function restore(snap) {
    var k = 32767 / RANGE;
    for (var i = 0; i < S * S * 2; i++) {
      field[i] = snap.f[i] / k;
      manual[i] = field[i];
    }
    autoF.fill(0);
    autoRect = null;
    freeze.set(snap.z);
    markAll(); recomputeEdits();
    if (onAutoReset) { onAutoReset(); }
  }

  function applyStroke(tool, x0, y0, x1, y1, rNorm, power, feather, aspect) {
    var rad = Math.max(0.004, rNorm), pw = Math.max(0, Math.min(1, power));
    var fe = Math.max(0.2, Math.min(1, feather));
    var c0x = x0, c0y = 1 - y0, c1x = x1, c1y = 1 - y1;
    var ux0 = c0x, uy0 = c0y, ux1 = c1x, uy1 = c1y;
    var ddx = ux1 - ux0, ddy = uy1 - uy0;
    var steps = Math.max(1, Math.ceil(Math.hypot(ddx * aspect.w, ddy * aspect.h) /
      Math.max(2, rad * Math.min(aspect.w, aspect.h) * 3)));
    var minU = Math.min(ux0, ux1), maxU = Math.max(ux0, ux1);
    var minV = Math.min(uy0, uy1), maxV = Math.max(uy0, uy1);
    var bx0 = Math.max(0, Math.floor((minU - rad) * S)), bx1 = Math.min(S - 1, Math.ceil((maxU + rad) * S));
    var by0 = Math.max(0, Math.floor((minV - rad) * S)), by1 = Math.min(S - 1, Math.ceil((maxV + rad) * S));

    for (var s = 1; s <= steps; s++) {
      var t = s / steps, cx = ux0 + ddx * t, cy = uy0 + ddy * t;
      for (var gy = by0; gy <= by1; gy++) {
        for (var gx = bx0; gx <= bx1; gx++) {
          var ux = (gx + 0.5) / S, uy = (gy + 0.5) / S;
          var px = (ux - cx) * aspect.w, py = (uy - cy) * aspect.h;
          var dist = Math.hypot(px, py) / (rad * Math.min(aspect.w, aspect.h));
          if (dist >= 1) { continue; }
          var fall = Math.pow(1 - dist * dist, 2) * fe;
          var k = gy * S + gx, idx = k * 2;
          if (tool === 'push') {
            // 内容位移 = 光标位移；shader q=p-w → 像素与鼠标同向
            manual[idx] += ddx * fall * pw * 0.9;
            manual[idx + 1] += ddy * fall * pw * 0.9;
          } else if (tool === 'pucker' || tool === 'bloat') {
            var nx = (cx - ux), ny = (cy - uy);
            var len = Math.hypot(nx, ny) || 1; nx /= len; ny /= len;
            var amt = fall * pw * 0.035 * (tool === 'pucker' ? 1 : -1);
            manual[idx] += nx * amt; manual[idx + 1] += ny * amt;
          } else if (tool === 'reconstruct') {
            var keep = 1 - fall * pw * 1.25; if (keep < 0) { keep = 0; }
            manual[idx] *= keep; manual[idx + 1] *= keep;
            autoF[idx] *= keep; autoF[idx + 1] *= keep;
          }
          var lim = RANGE;
          if (manual[idx] > lim) manual[idx] = lim; else if (manual[idx] < -lim) manual[idx] = -lim;
          if (manual[idx + 1] > lim) manual[idx + 1] = lim; else if (manual[idx + 1] < -lim) manual[idx + 1] = -lim;
        }
      }
    }
    combineRect(bx0, by0, bx1 + 1, by1 + 1);
    recomputeEdits();
  }

  function freezeStroke(x0, y0, x1, y1, rNorm, power, feather, aspect) {
    var rad = Math.max(0.004, rNorm);
    var c0x = x0, c0y = 1 - y0, c1x = x1, c1y = 1 - y1;
    var minU = Math.min(c0x, c1x), maxU = Math.max(c0x, c1x);
    var minV = Math.min(c0y, c1y), maxV = Math.max(c0y, c1y);
    var bx0 = Math.max(0, Math.floor((minU - rad) * S)), bx1 = Math.min(S - 1, Math.ceil((maxU + rad) * S));
    var by0 = Math.max(0, Math.floor((minV - rad) * S)), by1 = Math.min(S - 1, Math.ceil((maxV + rad) * S));
    var aMin = Math.min(aspect.w, aspect.h);
    for (var gy = by0; gy <= by1; gy++) {
      for (var gx = bx0; gx <= bx1; gx++) {
        var ux = (gx + 0.5) / S, uy = (gy + 0.5) / S;
        var t = 0, steps = Math.max(1, Math.ceil(Math.hypot((c1x - c0x) * aspect.w, (c1y - c0y) * aspect.h) /
          Math.max(0.0015, rad * aMin * 0.5)));
        for (var s = 1; s <= steps; s++) {
          var qx = c0x + (c1x - c0x) * s / steps, qy = c0y + (c1y - c0y) * s / steps;
          var dist = Math.hypot((ux - qx) * aspect.w, (uy - qy) * aspect.h) / (rad * aMin);
          if (dist < 1) {
            t = Math.max(t, Math.min(1, Math.pow(1 - dist * dist, 1 + (1 - feather) * 2) * 2.2) *
              (0.8 + 0.2 * Math.min(1, power)));
          }
        }
        if (t <= 0) { continue; }
        var k = gy * S + gx;
        freeze[k] = Math.min(255, Math.max(freeze[k], Math.round(t * 255)));
      }
    }
    combineRect(bx0, by0, bx1 + 1, by1 + 1);
    freezeDirty = true;
  }

  function freezeCanvas() {
    if (!freezeDirty && freezeCv) { return freezeCv; }
    if (!freezeCv) { freezeCv = document.createElement('canvas'); freezeCv.width = S; freezeCv.height = S; }
    var c = freezeCv.getContext('2d'), img = c.createImageData(S, S), d = img.data;
    for (var yt = 0; yt < S; yt++) {
      var sy = S - 1 - yt;
      for (var x = 0; x < S; x++) {
        var i = yt * S + x, a = freeze[sy * S + x], o = i * 4;
        d[o] = 70; d[o + 1] = 205; d[o + 2] = 215; d[o + 3] = a;
      }
    }
    c.putImageData(img, 0, 0);
    freezeDirty = false;
    return freezeCv;
  }

  var api = {
    size: S, range: RANGE,
    version: function () { return 1; },
    hasEdits: function () { return edits; },
    hasFreeze: function () { for (var i = 0; i < S * S; i++) { if (freeze[i]) { return true; } } return false; },
    sample: function (u, vTop) {
      var x = Math.max(0, Math.min(S - 1, Math.round(u * (S - 1))));
      var y = Math.max(0, Math.min(S - 1, Math.round((1 - vTop) * (S - 1))));
      var i = y * S + x;
      return { dx: field[i * 2], dy: field[i * 2 + 1], frz: freeze[i] };
    },
    maxDispInFreeze: function () {
      var m = 0;
      for (var i = 0; i < S * S; i++) {
        if (freeze[i] >= 250) {
          var d = Math.hypot(field[i * 2], field[i * 2 + 1]);
          if (d > m) { m = d; }
        }
      }
      return m;
    },
    setStrength: function (pct) { strength = Math.max(0, Math.min(1, (Number(pct) || 0) / 100)); },
    strengthPct: function () { return Math.round(strength * 100); },
    sync: sync,
    beginStroke: pushUndo,
    pushUndo: pushUndo,
    stroke: function (tool, x0, y0, x1, y1, r, power, feather, aspect) {
      if (tool === 'freeze') { freezeStroke(x0, y0, x1, y1, r, power, feather, aspect); }
      else { applyStroke(tool, x0, y0, x1, y1, r, power, feather, aspect); }
    },
    undo: function () {
      if (!undoStack.length) { return false; }
      var cur = new Int16Array(S * S * 2), k = 32767 / RANGE, i;
      for (i = 0; i < S * S * 2; i++) { cur[i] = Math.round(field[i] * k); }
      redoStack.push({ f: cur, z: freeze.slice() });
      restore(undoStack.pop()); return true;
    },
    redo: function () {
      if (!redoStack.length) { return false; }
      var cur = new Int16Array(S * S * 2), k = 32767 / RANGE, i;
      for (i = 0; i < S * S * 2; i++) { cur[i] = Math.round(field[i] * k); }
      undoStack.push({ f: cur, z: freeze.slice() });
      restore(redoStack.pop()); return true;
    },
    canUndo: function () { return undoStack.length > 0; },
    canRedo: function () { return redoStack.length > 0; },
    setAuto: function (arr, rect) {
      if (!arr) {
        clearAutoRows(autoRect);
        autoRect = null;
        combineAll();
        return;
      }
      var r = rect || { x: 0, y: 0, w: S, h: S };
      r = { x: Math.max(0, r.x), y: Math.max(0, r.y), w: Math.min(S - r.x, r.w), h: Math.min(S - r.y, r.h) };
      var u = unionRect(autoRect, r);
      // 只清自动场这一块，手工场完全不动；旧面部位置换脸时也不会留残影
      clearAutoRows(u);
      var any = false, edge = edgeU;
      for (var y = r.y; y < r.y + r.h; y++) {
        var row = y * S;
        for (var x = r.x; x < r.x + r.w; x++) {
          var i = (row + x) * 2, vx = arr[i], vy = arr[i + 1];
          autoF[i] = vx; autoF[i + 1] = vy;
          if (Math.abs(vx) > edge || Math.abs(vy) > edge) { any = true; }
        }
      }
      autoRect = r;
      combineRect(u.x, u.y, u.x + u.w, u.y + u.h);
      if (any) { edits = true; }
    },
    clearAuto: function () {
      if (!autoRect) { return; }
      var r = autoRect;
      clearAutoRows(r);
      autoRect = null;
      combineRect(r.x, r.y, r.x + r.w, r.y + r.h);
    },
    setAutoResetHook: function (fn) { onAutoReset = fn; },
    clear: function () {
      manual.fill(0); autoF.fill(0); field.fill(0); freeze.fill(0);
      autoRect = null;
      undoStack.length = 0; redoStack.length = 0; edits = false; freezeDirty = true; markAll();
      if (onAutoReset) { onAutoReset(); }
    },
    freezeCanvas: freezeCanvas,
    field: function () { return field; },
    manualField: function () { return manual; },
    stats: function () { return { dirty: dirty, undo: undoStack.length, redo: redoStack.length, edits: edits, bytes: 0 }; }
  };
  global.FLWarp = api;
})(window);
