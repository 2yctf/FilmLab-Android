/* FilmLab Core · R11-S2 六类人像语义分割（本地 MediaPipe ImageSegmenter）
 * 输出：0 背景 / 1 头发 / 2 身体皮肤 / 3 面部皮肤 / 4 衣物 / 5 配饰
 * 磨皮只取 2+3 类；用 478 关键点把眼眶、眉毛、鼻孔、嘴唇从皮肤遮罩里扣掉。
 */
(function (root) {
  "use strict";
  var seg = null, ready = false, busy = false;
  var mask = null, mw = 0, mh = 0, last = null, cat8 = null;
  var CLASS_GROUPS = {
    subject: [1, 2, 3, 4, 5],
    background: [0],
    skin: [2, 3],
    hair: [1]
  };

  async function init() {
    if (ready) { return true; }
    if (!window.FLVisionRuntime) { throw new Error('FLVisionRuntime 未加载'); }
    var rt = await window.FLVisionRuntime.get();
    var mod = rt.mod, fileset = rt.fileset;
    var opt = {
      baseOptions: { modelAssetPath: './js/core/vendor/mediapipe/selfie_multiclass_256x256.tflite', delegate: 'GPU' },
      runningMode: 'IMAGE', outputCategoryMask: true, outputConfidenceMasks: false
    };
    try { seg = await mod.ImageSegmenter.createFromOptions(fileset, opt); }
    catch (e) {
      opt.baseOptions.delegate = 'CPU';
      seg = await mod.ImageSegmenter.createFromOptions(fileset, opt);
    }
    ready = true;
    return true;
  }

  function exclCircles(landmarks, w, h) {
    if (!landmarks || !landmarks.length) { return []; }
    function p(i) { var q = landmarks[i]; return q ? { x: q.x * w, y: q.y * h } : null; }
    function avg(a, b) { var x = p(a), y = p(b); return x && y ? { x: (x.x + y.x) / 2, y: (x.y + y.y) / 2 } : null; }
    var out = [];
    // 眼眶 / 眉毛 / 鼻孔 / 嘴唇：用脸宽比例估半径
    var faceW = 0.16 * w;
    var eL = avg(33, 133), eR = avg(362, 263);
    if (eL) { out.push({ x: eL.x, y: eL.y, r: faceW * 0.10 }); }
    if (eR) { out.push({ x: eR.x, y: eR.y, r: faceW * 0.10 }); }
    var bL = avg(70, 63), bR = avg(336, 296);
    if (bL) { out.push({ x: bL.x, y: bL.y, r: faceW * 0.16 }); }
    if (bR) { out.push({ x: bR.x, y: bR.y, r: faceW * 0.16 }); }
    var nose = p(1), nl = p(129), nr = p(358);
    if (nose) { out.push({ x: nose.x, y: nose.y, r: faceW * 0.11 }); }
    if (nl && nr) { out.push({ x: (nl.x + nr.x) * 0.5, y: (nl.y + nr.y) * 0.5, r: faceW * 0.10 }); }
    var mL = p(61), mR = p(291), top = p(0), bot = p(17);
    if (mL && mR) { out.push({ x: (mL.x + mR.x) * 0.5, y: (mL.y + mR.y) * 0.5, r: faceW * 0.18 }); }
    if (top && bot) { out.push({ x: (top.x + bot.x) * 0.5, y: (top.y + bot.y) * 0.5, r: faceW * 0.20 }); }
    return out;
  }

  function feather(src, w, h) {
    var dst = new Uint8Array(w * h);
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var s = 0, n = 0;
        for (var dy = -1; dy <= 1; dy++) {
          for (var dx = -1; dx <= 1; dx++) {
            var xx = x + dx, yy = y + dy;
            if (xx >= 0 && xx < w && yy >= 0 && yy < h) { s += src[yy * w + xx]; n++; }
          }
        }
        dst[y * w + x] = Math.round(s / n);
      }
    }
    return dst;
  }

  async function segment(img) {
    if (busy) { return { busy: true, w: mw, h: mh }; }
    busy = true;
    try {
      await init();
      var w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
      var sc = Math.min(1, 512 / Math.max(w, h));
      var cw = Math.max(2, Math.round(w * sc)), ch = Math.max(2, Math.round(h * sc));
      var cv = document.createElement('canvas'); cv.width = cw; cv.height = ch;
      cv.getContext('2d').drawImage(img, 0, 0, cw, ch);
      var res = seg.segment(cv);
      var cm = res && res.categoryMask;
      if (!cm) { throw new Error("分割结果没有 categoryMask"); }
      var sw = cm.width || 256, sh = cm.height || 256;
      var cat = cm.getAsUint8Array ? cm.getAsUint8Array() : (cm.getAsUint8Array ? cm.getAsUint8Array() : null);
      if (!cat) { throw new Error("categoryMask 无像素"); }
      var one = new Uint8Array(sw * sh), counts = [0, 0, 0, 0, 0, 0];
      for (var i = 0; i < cat.length; i++) {
        var v = cat[i] & 0xFF; counts[v] = (counts[v] || 0) + 1;
        one[i] = (v === 2 || v === 3) ? 255 : 0;
      }
      // 主动扣眼/眉/鼻/唇（按每张脸的 478 点）
      var faces = root.FLFace ? root.FLFace.faces() : [];
      for (var fi = 0; fi < faces.length; fi++) {
        var circles = exclCircles(faces[fi].landmarks, sw, sh);
        for (var ci = 0; ci < circles.length; ci++) {
          var cc = circles[ci], r2 = cc.r * cc.r;
          var x0 = Math.max(0, Math.floor(cc.x - cc.r)), x1 = Math.min(sw - 1, Math.ceil(cc.x + cc.r));
          var y0 = Math.max(0, Math.floor(cc.y - cc.r)), y1 = Math.min(sh - 1, Math.ceil(cc.y + cc.r));
          for (var yy = y0; yy <= y1; yy++) {
            for (var xx = x0; xx <= x1; xx++) {
              var ddx = xx + 0.5 - cc.x, ddy = yy + 0.5 - cc.y;
              if (ddx * ddx + ddy * ddy <= r2) { one[yy * sw + xx] = 0; }
            }
          }
        }
      }
      one = feather(one, sw, sh);
      var rgba = new Uint8Array(sw * sh * 4);
      for (var k = 0; k < sw * sh; k++) { var q = one[k]; rgba[k * 4] = q; rgba[k * 4 + 1] = q; rgba[k * 4 + 2] = q; rgba[k * 4 + 3] = 255; }
      mask = rgba; mw = sw; mh = sh;
      cat8 = cat.slice ? cat.slice() : new Uint8Array(cat);
      last = { w: sw, h: sh, classes: counts, skinPct: +(counts[2] + counts[3]) / (sw * sh) * 100 };
      return last;
    } finally { busy = false; }
  }

  function apply(eng) {
    if (!mask) { return false; }
    return eng.setSkinMask(mask, mw, mh);
  }
  function maskClasses(name) {
    var classes = CLASS_GROUPS[name] || null;
    if (!cat8 || !mw || !mh) { return null; }
    var one = new Uint8Array(mw * mh), hit = 0;
    for (var i = 0; i < one.length; i++) {
      var v = cat8[i] & 0xFF;
      if (classes && classes.indexOf(v) >= 0) { one[i] = 255; hit++; }
    }
    // 轻微羽化，避免局部调色边缘出现硬切
    var soft = feather(one, mw, mh);
    return { w: mw, h: mh, data: soft, hit: hit, pct: +(hit / one.length * 100).toFixed(2) };
  }
  function clear() { mask = null; last = null; mw = mh = 0; cat8 = null; }

  root.FLSkin = {
    init: init, segment: segment, apply: apply, clear: clear,
    maskClasses: maskClasses, CLASS_GROUPS: CLASS_GROUPS,
    hasMask: function () { return !!mask; },
    info: function () { return last; },
    isBusy: function () { return busy; }
  };
})(window);
