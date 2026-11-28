/* FilmLab · R11-S1b 离线人脸关键点与参数化面部位移场
 * MediaPipe Face Landmarker（478 点）本地 vendor，零外网依赖。
 * 输出与手工液化共用同一张 512×512 位移场，冻结/还原对自动塑形同样生效。
 */
(function (global) {
  'use strict';
  var S = 512;
  var lm = null, ready = false, busy = false;
  var faces = [], sel = 0, srcW = 0, srcH = 0;
  var detCv = null;
  var maps = null, mapKey = "";
  var lastParams = null;
  var fieldBuf = new Float32Array(S * S * 2), fieldRect = null;
  var IDX = {
    oval: [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109],
    cheekL: 234, cheekR: 454, jawL: 172, jawR: 397, jawLowL: 132, jawLowR: 361,
    chin: 152, browL: 127, browR: 356, crown: [10, 338, 109, 67, 297],
    eyeL: [362, 263], eyeR: [33, 133], irisL: 473, irisR: 468,
    noseL: 129, noseR: 358, noseTip: 1,
    mouthL: 61, mouthR: 291
  };
  var PRESETS = {
    natural: { slim: 22, vface: 16, eye: 22, nose: 14, head: 9, smile: 12 },
    refined: { slim: 50, vface: 36, eye: 34, nose: 28, head: 20, smile: 26 }
  };

  function P(i) { return faces[sel] && faces[sel].landmarks[i]; }
  function pxy(i) { var p = P(i); return p ? { x: p.x, y: 1 - p.y } : null; } // 转 GL 底原点
  function mid(a, b) { var pa = pxy(a), pb = pxy(b); return pa && pb ? { x: (pa.x + pb.x) * 0.5, y: (pa.y + pb.y) * 0.5 } : null; }
  function eyeC(side) {
    var iris = side === 'L' ? pxy(IDX.irisL) : pxy(IDX.irisR);
    return iris || mid(side === 'L' ? IDX.eyeL[0] : IDX.eyeR[0], side === 'L' ? IDX.eyeL[1] : IDX.eyeR[1]);
  }
  function faceBox(f) {
    var xs = [], ys = [];
    for (var i = 0; i < f.landmarks.length; i++) { xs.push(f.landmarks[i].x); ys.push(1 - f.landmarks[i].y); }
    return { x0: Math.min.apply(null, xs), x1: Math.max.apply(null, xs), y0: Math.min.apply(null, ys), y1: Math.max.apply(null, ys) };
  }

  function addLobe(dst, cx, cy, rx, ry, dx, dy, ar, gain) {
    // 只扫椭圆包围盒，地图构建一次性开销
    var bx0 = Math.max(0, Math.floor((cx - rx) * S)), bx1 = Math.min(S - 1, Math.ceil((cx + rx) * S));
    var by0 = Math.max(0, Math.floor((cy - ry) * S)), by1 = Math.min(S - 1, Math.ceil((cy + ry) * S));
    var sx = rx * ar, sy = ry;
    if (!(sx > 1e-6) || !(sy > 1e-6)) { return; }   // R11-S2：小脸/全身时 rx/ry 归一化后可能为 0，避免除零造 NaN
    for (var gy = by0; gy <= by1; gy++) {
      var v = (gy + 0.5) / S;
      for (var gx = bx0; gx <= bx1; gx++) {
        var u = (gx + 0.5) / S;
        var qx = (u - cx) * ar / sx, qy = (v - cy) / sy;
        var d2 = qx * qx + qy * qy;
        if (d2 >= 1) { continue; }
        var w = Math.exp(-d2 * 2.8) * gain;
        var k = (gy * S + gx) * 2;
        dst[k] += dx * w; dst[k + 1] += dy * w;
      }
    }
  }
  function normalizeMap(m) {
    var mx = 0, i, n = S * S * 2;
    for (i = 0; i < n; i += 2) {
      var d = Math.sqrt(m[i] * m[i] + m[i + 1] * m[i + 1]);
      if (d > mx) { mx = d; }
    }
    if (mx > 1e-6) { for (i = 0; i < n; i++) { m[i] /= mx; } }
    return m;
  }
  function buildMaps() {
    var key = sel + "|" + faces.length + "|" + srcW + "x" + srcH;
    if (maps && mapKey === key) { return maps; }
    if (!faces.length) { maps = null; return null; }
    var ar = srcW / srcH;
    var f = faces[sel], box = faceBox(f);
    var fw = Math.max(0.08, box.x1 - box.x0), fh = Math.max(0.12, box.y1 - box.y0);
    var cx = (box.x0 + box.x1) * 0.5;
    var out = {};
    function newMap() { return new Float32Array(S * S * 2); }
    var m;

    // 1) 瘦脸：两颊 + 上下颌向中线收
    m = newMap();
    [[IDX.cheekL, -1], [IDX.jawL, -1], [IDX.jawLowL, -1], [IDX.cheekR, 1], [IDX.jawR, 1], [IDX.jawLowR, 1]].forEach(function (a) {
      var p = pxy(a[0]); if (!p) { return; }
      var dir = (cx - p.x) >= 0 ? 1 : -1;
      addLobe(m, p.x, p.y, fw * 0.16, fh * 0.22, dir, 0.10, ar, 1);
    });
    out.slim = normalizeMap(m);

    // 2) V 脸 / 窄下巴：下巴尖 + 下颌缘向中线、向上
    m = newMap();
    [[IDX.chin, 0.6], [IDX.jawLowL, 0.35], [IDX.jawLowR, 0.35]].forEach(function (a) {
      var p = pxy(a[0]); if (!p) { return; }
      var dx = (cx - p.x) >= 0 ? 0.7 : -0.7;
      addLobe(m, p.x, p.y, fw * 0.17, fh * 0.16, dx, a[1], ar, 1);
    });
    out.vface = normalizeMap(m);

    // 3) 大眼：左右眼眶各自径向放大（眼中心用虹膜/眼角中点）
    m = newMap();
    ['L', 'R'].forEach(function (s) {
      var c = eyeC(s); if (!c) { return; }
      var bx0 = Math.max(0, Math.floor((c.x - fw * 0.11) * S)), bx1 = Math.min(S - 1, Math.ceil((c.x + fw * 0.11) * S));
      var by0 = Math.max(0, Math.floor((c.y - fh * 0.07) * S)), by1 = Math.min(S - 1, Math.ceil((c.y + fh * 0.07) * S));
      for (var gy = by0; gy <= by1; gy++) {
        for (var gx = bx0; gx <= bx1; gx++) {
          var u = (gx + 0.5) / S, v = (gy + 0.5) / S;
          var qx = (u - c.x) * ar / (fw * 0.105), qy = (v - c.y) / (fh * 0.065);
          var d2 = qx * qx + qy * qy;
          if (d2 >= 1) { continue; }
          var w = (1 - d2) * (1 - d2), k = (gy * S + gx) * 2;
          m[k] += qx * w * 0.9; m[k + 1] += qy * w * 0.9;
        }
      }
    });
    out.eye = normalizeMap(m);

    // 4) 缩鼻翼 / 瘦鼻：鼻翼两点向鼻梁中线
    m = newMap();
    [IDX.noseL, IDX.noseR].forEach(function (id) {
      var p = pxy(id); if (!p) { return; }
      var dir = (cx - p.x) >= 0 ? 1 : -1;
      addLobe(m, p.x, p.y, fw * 0.095, fh * 0.055, dir, 0, ar, 1);
    });
    out.nose = normalizeMap(m);

    // 5) 小头 / 高颅顶：颅顶向上，颞部向内
    m = newMap();
    IDX.crown.forEach(function (id) {
      var p = pxy(id); if (!p) { return; }
      addLobe(m, p.x, p.y, fw * 0.20, fh * 0.12, 0, 1, ar, 1);
    });
    [IDX.browL, IDX.browR].forEach(function (id) {
      var p = pxy(id); if (!p) { return; }
      var dir = (cx - p.x) >= 0 ? 1 : -1;
      addLobe(m, p.x, p.y, fw * 0.12, fh * 0.16, dir, 0.35, ar, 1);
    });
    out.head = normalizeMap(m);

    // 6) 微笑嘴角：唇角向上 + 微微外拉
    m = newMap();
    [IDX.mouthL, IDX.mouthR].forEach(function (id) {
      var p = pxy(id); if (!p) { return; }
      var dir = (p.x - cx) >= 0 ? 1 : -1;
      addLobe(m, p.x, p.y, fw * 0.10, fh * 0.055, dir * 0.35, 1, ar, 1);
    });
    out.smile = normalizeMap(m);

    maps = out; mapKey = key; lastParams = null;
    return out;
  }

  // 只扫一次：6 张参数图的实际非零包围盒，滑杆只重算这块（约 160×100，不碰 512² 全场）
  function calcBounds(out) {
    var x0 = S, y0 = S, x1 = -1, y1 = -1;
    ['slim', 'vface', 'eye', 'nose', 'head', 'smile'].forEach(function (k) {
      var a = out[k];
      for (var yy = 0; yy < S; yy++) {
        for (var xx = 0; xx < S; xx++) {
          var ii = (yy * S + xx) * 2;
          if (Math.abs(a[ii]) > 1e-6 || Math.abs(a[ii + 1]) > 1e-6) {
            if (xx < x0) x0 = xx; if (xx > x1) x1 = xx;
            if (yy < y0) y0 = yy; if (yy > y1) y1 = yy;
          }
        }
      }
    });
    return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
  }

  function buildField(params) {
    var m = buildMaps();
    if (!m) { return null; }
    var r = m.bounds;
    if (!r) { r = calcBounds(m); m.bounds = r; }
    if (!r || r.w <= 0 || r.h <= 0) { return null; }
    var G = { slim: 0.014, vface: 0.0095, eye: 0.0062, nose: 0.0065, head: 0.0075, smile: 0.0075 };
    var arr = fieldBuf;
    var vals = {};
    for (var k in G) { vals[k] = Math.max(0, Math.min(100, Number(params && params[k]) || 0)) / 100 * G[k]; }
    var y, x, i;
    for (y = r.y; y < r.y + r.h; y++) {
      var row = y * S;
      for (x = r.x; x < r.x + r.w; x++) {
        i = (row + x) * 2;
        var vx = m.slim[i] * vals.slim + m.vface[i] * vals.vface + m.eye[i] * vals.eye +
                 m.nose[i] * vals.nose + m.head[i] * vals.head + m.smile[i] * vals.smile;
        var vy = m.slim[i + 1] * vals.slim + m.vface[i + 1] * vals.vface + m.eye[i + 1] * vals.eye +
                 m.nose[i + 1] * vals.nose + m.head[i + 1] * vals.head + m.smile[i + 1] * vals.smile;
        if (vx > 0.12) vx = 0.12; else if (vx < -0.12) vx = -0.12;
        if (vy > 0.12) vy = 0.12; else if (vy < -0.12) vy = -0.12;
        arr[i] = vx; arr[i + 1] = vy;
      }
    }
    fieldRect = { x: r.x, y: r.y, w: r.w, h: r.h };
    lastParams = params;
    return { data: arr, rect: fieldRect };
  }

  async function init() {
    if (ready) { return true; }
    if (!window.FLVisionRuntime) { throw new Error('FLVisionRuntime 未加载'); }
    var rt = await window.FLVisionRuntime.get();
    var mod = rt.mod, fileset = rt.fileset;
    var opt = {
      baseOptions: { modelAssetPath: './js/core/vendor/mediapipe/face_landmarker.task', delegate: 'GPU' },
      runningMode: 'IMAGE', numFaces: 4, outputFaceBlendshapes: false, outputFacialTransformationMatrixes: false
    };
    try { lm = await mod.FaceLandmarker.createFromOptions(fileset, opt); }
    catch (e) {
      opt.baseOptions.delegate = 'CPU';
      lm = await mod.FaceLandmarker.createFromOptions(fileset, opt);
    }
    ready = true;
    return true;
  }

  async function detect(img) {
    if (busy) { return { busy: true, faces: faces }; }
    busy = true;
    try {
      await init();
      var w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
      var sc = Math.min(1, 1280 / Math.max(w, h));
      var dw = Math.max(2, Math.round(w * sc)), dh = Math.max(2, Math.round(h * sc));
      if (!detCv) { detCv = document.createElement('canvas'); }
      detCv.width = dw; detCv.height = dh;
      detCv.getContext('2d').drawImage(img, 0, 0, dw, dh);
      var res = lm.detect(detCv);
      srcW = w; srcH = h;
      faces = (res && res.faceLandmarks || []).map(function (l, i) {
        var f = { id: i, landmarks: l };
        f.box = faceBox(f);
        return f;
      });
      // ★ R11-S2：全身小脸兜底检测。整幅 1280 长边时脸只有几十像素时容易漏检；
      //   无脸时再对上半身/左右半区做三次放大检测，把归一化点映射回整幅坐标。
      if (!faces.length && Math.max(w, h) >= 600) {
        var crops = [
          [0, 0, w, Math.round(h * 0.58)],
          [0, Math.round(h * 0.10), w, Math.round(h * 0.50)],
          [Math.round(w * 0.18), 0, Math.round(w * 0.64), Math.round(h * 0.58)],
          // 窄中心三条：站姿全身的脸通常只占画面 3%~8%，整幅降采样必漏；
          // 只取中上部 36%~50% 宽再放大，脸能到 100px 以上。
          [Math.round(w * 0.32), 0, Math.round(w * 0.36), Math.round(h * 0.55)],
          [Math.round(w * 0.25), Math.round(h * 0.02), Math.round(w * 0.50), Math.round(h * 0.45)],
          [Math.round(w * 0.38), 0, Math.round(w * 0.24), Math.round(h * 0.52)]
        ];
        var found = [];
        for (var ci = 0; ci < crops.length; ci++) {
          var cr = crops[ci], cw = cr[2], ch = cr[3];
          if (cw < 2 || ch < 2) { continue; }
          var csc = Math.min(4.0, 1280 / Math.max(cw, ch));
          var cdw = Math.max(2, Math.round(cw * csc)), cdh = Math.max(2, Math.round(ch * csc));
          detCv.width = cdw; detCv.height = cdh;
          var dctx = detCv.getContext('2d');
          dctx.clearRect(0, 0, cdw, cdh);
          dctx.drawImage(img, cr[0], cr[1], cw, ch, 0, 0, cdw, cdh);
          var r2 = lm.detect(detCv);
          var lms = (r2 && r2.faceLandmarks) || [];
          for (var li = 0; li < lms.length; li++) {
            var base = lms[li], mapped = base.map(function (p) {
              return { x: (cr[0] + p.x * cw) / w, y: (cr[1] + p.y * ch) / h, z: p.z || 0 };
            });
            var f2 = { id: found.length, landmarks: mapped };
            f2.box = faceBox(f2);
            // 只接受足够大的脸，避免把海报/背景小人脸当主体
            if ((f2.box.x1 - f2.box.x0) * w >= 28) { found.push(f2); }
          }
        }
        if (found.length) {
          found.sort(function (a, b) { return (b.box.x1 - b.box.x0) - (a.box.x1 - a.box.x0); });
          faces = [found[0]];
        }
      }
      faces.forEach(function (f, i) { f.id = i; });
      sel = 0; maps = null; mapKey = "";
      busy = false;
      return { count: faces.length, faces: faces.map(function (f) { return f.box; }), ms: res && res.ts ? 0 : 0 };
    } catch (e) {
      busy = false;
      throw e;
    }
  }

  function drawOverlay(ctx, W, H, showPts, showBox) {
    if (!faces.length || (!showPts && !showBox)) { return; }
    if (showBox) {
      for (var fi = 0; fi < faces.length; fi++) {
        var bx = faces[fi].box, on = fi === sel;
        ctx.strokeStyle = on ? 'rgba(120,235,220,.95)' : 'rgba(180,180,180,.65)';
        ctx.lineWidth = on ? 1.4 : 1;
        ctx.strokeRect(bx.x0 * W, (1 - bx.y1) * H, (bx.x1 - bx.x0) * W, (bx.y1 - bx.y0) * H);
        ctx.fillStyle = on ? 'rgba(120,235,220,.95)' : 'rgba(200,200,200,.75)';
        ctx.font = '11px "Microsoft YaHei",sans-serif';
        ctx.fillText('脸 ' + (fi + 1) + (on ? '（当前）' : ''), bx.x0 * W + 3, (1 - bx.y1) * H - 4);
      }
    }
    if (showPts) {
      var f = faces[sel];
      if (!f) { return; }
      var L = f.landmarks;
      ctx.fillStyle = 'rgba(255,226,170,.95)';
      for (var i = 0; i < L.length; i += 2) {
        ctx.beginPath(); ctx.arc(L[i].x * W, L[i].y * H, 0.9, 0, Math.PI * 2); ctx.fill();
      }
      ctx.fillStyle = 'rgba(120,235,220,.95)';
      [1, 10, 152, 61, 291, 33, 133, 362, 263, 129, 358].forEach(function (id) {
        var p = L[id]; if (!p) { return; }
        ctx.beginPath(); ctx.arc(p.x * W, p.y * H, 2.2, 0, Math.PI * 2); ctx.fill();
      });
    }
  }

  global.FLFace = {
    init: init,
    detect: detect,
    buildField: buildField,
    drawOverlay: drawOverlay,
    isReady: function () { return ready; },
    isBusy: function () { return busy; },
    faces: function () { return faces; },
    selected: function () { return sel; },
    setSelected: function (i) { if (i >= 0 && i < faces.length) { sel = i; maps = null; mapKey = ""; return true; } return false; },
    faceCount: function () { return faces.length; },
    faceBox: function (i) { return faces[i] ? faces[i].box : null; },
    // ★ R11-S2：标准 852 三角网；实际算法在 mesh_tools.js
    buildMesh: function (p) { return global.FLMesh ? global.FLMesh.build(p) : null; },
    hasMesh: function () { return !!(global.FLMesh && global.FLMesh.has()); },
    meshInfo: function () { return global.FLMesh ? global.FLMesh.info() : null; },
    clear: function () { faces = []; sel = 0; maps = null; mapKey = ""; if (global.FLMesh) { global.FLMesh.clear(); } },
    presets: PRESETS,
    reset: function () { faces = []; sel = 0; maps = null; mapKey = ""; }
  };
})(window);
