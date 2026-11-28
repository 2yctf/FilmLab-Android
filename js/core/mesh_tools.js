/* FilmLab Core · R11-S2 三角网人像美型
 * 标准 MediaPipe Face Mesh canonical triangulation（852 三角形）+ 外圈零位移锚点。
 * 位移在顶点着色器完成；本文件只负责用 478 关键点算每顶点目标坐标。
 * 局部骨骼坐标系 = 两眼连线（Roll）+ 眼睛连线法线（Up），歪头/侧脸沿骨骼方向收。
 */
(function (root) {
  "use strict";
  var TRI = root.FLFaceMeshTopology || [];
  var OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109];
  var EYE_L = [33, 133, 159, 145, 153, 154, 155, 163, 7, 161, 160, 144, 158, 157, 173];
  var EYE_R = [362, 263, 386, 374, 380, 381, 382, 384, 249, 390, 388, 398, 466, 467, 473];
  var MOUTH = [61, 291, 185, 40, 39, 37, 0, 267, 269, 270, 409, 405, 321, 375, 291, 61, 146, 91, 181, 84, 17, 314, 405, 320, 307, 375, 321, 308, 324, 318];
  var BROW_L = [70, 63, 105, 66, 107, 55, 65, 52, 53, 46];
  var BROW_R = [336, 296, 334, 293, 300, 285, 295, 282, 283, 276];
  var NOSE = [1, 2, 4, 5, 6, 19, 94, 98, 129, 358, 327, 326, 327, 294, 278, 344, 440, 275, 274, 45, 220, 115, 48, 131, 134, 51, 281, 363, 360, 279, 331, 294, 278];
  var mesh = null, key = "", lastParams = null;

  function dot(a, b) { return a.x * b.x + a.y * b.y; }
  function len(a) { return Math.sqrt(a.x * a.x + a.y * a.y) || 1; }
  function norm(a) { var l = len(a); return { x: a.x / l, y: a.y / l }; }
  function sub(a, b) { return { x: a.x - b.x, y: a.y - b.y }; }
  function add(a, b) { return { x: a.x + b.x, y: a.y + b.y }; }
  function mul(a, k) { return { x: a.x * k, y: a.y * k }; }
  function dist(a, b) { return Math.sqrt((a.x - b.x) * (a.x - b.x) + (a.y - b.y) * (a.y - b.y)); }
  function gauss(d, s) { return Math.exp(-(d * d) / (2 * s * s)); }

  function lm(f, i) {
    var p = f && f.landmarks && f.landmarks[i];
    return p ? { x: p.x, y: 1 - p.y } : null;      // GL 底原点
  }
  function avg(ids, f) {
    var s = { x: 0, y: 0 }, n = 0;
    for (var i = 0; i < ids.length; i++) { var p = lm(f, ids[i]); if (p) { s.x += p.x; s.y += p.y; n++; } }
    return n ? { x: s.x / n, y: s.y / n } : null;
  }
  function setWeight(list, center, sigma, weight) {
    for (var i = 0; i < list.length; i++) weight[list[i]] = Math.max(weight[list[i]] || 0, 0);
  }

  function buildMesh(params) {
    var faces = root.FLFace ? root.FLFace.faces() : [];
    var sel = root.FLFace ? root.FLFace.selected() : 0;
    var f = faces[sel];
    if (!f) { return null; }
    params = params || {};
    var p = {
      slim: clamp(params.slim, 0, 100) / 100, vface: clamp(params.vface, 0, 100) / 100,
      eye: clamp(params.eye, 0, 100) / 100, nose: clamp(params.nose, 0, 100) / 100,
      head: clamp(params.head, 0, 100) / 100, smile: clamp(params.smile, 0, 100) / 100
    };
    if (!(p.slim + p.vface + p.eye + p.nose + p.head + p.smile)) { mesh = null; return null; }

    var n = f.landmarks.length;
    var pos = new Array(n), pt = [];
    for (var i = 0; i < n; i++) { pos[i] = lm(f, i); }
    var box = f.box || (root.FLFace.faceBox(sel));
    var fw = Math.max(0.05, box.x1 - box.x0), fh = Math.max(0.07, box.y1 - box.y0);
    var c = { x: (box.x0 + box.x1) * 0.5, y: (box.y0 + box.y1) * 0.5 };
    var eyeL = avg([33, 133], f), eyeR = avg([362, 263], f);
    var ex = norm(sub(eyeR || c, eyeL || c));
    var ey = { x: -ex.y, y: ex.x };
    if (ey.y < 0) { ey.x = -ey.x; ey.y = -ey.y; }    // 保证局部 +Y 朝额头
    if (!eyeL || !eyeR) { ex = { x: 1, y: 0 }; ey = { x: 0, y: 1 }; }

    var anchors = {};
    OVAL.forEach(function (id) { anchors[id] = 1; });
    // 顶点法：外圈 1 像素内也钉死，防止边界错动
    for (var a = 0; a < n; a++) {
      if (!pos[a]) { continue; }
      if (Math.abs(pos[a].x - box.x0) < fw * 0.012 || Math.abs(pos[a].x - box.x1) < fw * 0.012 ||
          Math.abs(pos[a].y - box.y0) < fh * 0.012 || Math.abs(pos[a].y - box.y1) < fh * 0.012) { anchors[a] = 1; }
    }

    var eyeC = [eyeL, eyeR], mouthL = lm(f, 61), mouthR = lm(f, 291), noseC = lm(f, 1);
    var browL = avg(BROW_L, f), browR = avg(BROW_R, f);
    var maxDisp = fw * 0.085;
    var out = new Float32Array(TRI.length * 3 * 4);
    var o = 0;
    var moved = 0;
    for (var t = 0; t < TRI.length; t++) {
      var ids = TRI[t];
      for (var k = 0; k < 3; k++) {
        var id = ids[k], q = pos[id];
        var target = q;
        if (q && !anchors[id]) {
          var loc = { x: dot(sub(q, c), ex), y: dot(sub(q, c), ey) };
          var dx = 0, dy = 0;
          // 1) 瘦脸：两颊+下颌向内，按局部 X 侧别
          if (p.slim > 0.001) {
            var sl = Math.abs(loc.x) / fw;
            var sy = clamp((0.42 - Math.abs(loc.y) / fh + 0.18) / 0.34, 0, 1);
            var sw = gauss(sl - 0.28, 0.16) * sy;
            if (sw > 0.01) { dx += -Math.sign(loc.x || 0.001) * fw * 0.040 * p.slim * sw; }
          }
          // 2) V 脸：下巴/下颌向中轴+向上
          if (p.vface > 0.001) {
            var vy = clamp((0.38 - (q.y - box.y0) / fh) / 0.24, 0, 1);
            var vw = gauss(Math.abs(loc.x) / fw - 0.18, 0.20) * vy;
            if (vw > 0.01) { dx += -Math.sign(loc.x || 0.001) * fw * 0.020 * p.vface * vw; dy += fh * 0.020 * p.vface * vw; }
          }
          // 3) 大眼：眼周径向向外（眼中心=虹膜/眼角中点）
          if (p.eye > 0.001) {
            for (var e = 0; e < 2; e++) {
              var ec = eyeC[e]; if (!ec) { continue; }
              var d = dist(q, ec), rr = d / (fw * 0.115);
              if (rr < 1.2) {
                var ew = gauss(rr, 0.42);
                // 只作用在眼周，不把鼻梁/眉毛整体推走
                if (ew > 0.01) {
                  var dir = norm(sub(q, ec));
                  dx += dir.x * fw * 0.018 * p.eye * ew;
                  dy += dir.y * fw * 0.018 * p.eye * ew;
                }
              }
            }
          }
          // 4) 缩鼻翼：鼻翼两点向鼻梁中轴
          if (p.nose > 0.001) {
            var nl = lm(f, 129), nr = lm(f, 358);
            var nd = Math.min(nl ? dist(q, nl) : 9, nr ? dist(q, nr) : 9) / (fw * 0.10);
            if (nd < 1.1) { dx += -Math.sign(loc.x || 0.001) * fw * 0.012 * p.nose * gauss(nd, 0.40); }
          }
          // 5) 小头/高颅顶：颅顶向上，颞部向内
          if (p.head > 0.001) {
            var hy = clamp(((q.y - box.y0) / fh - 0.55) / 0.40, 0, 1);
            var hw = hy * (0.45 + 0.55 * gauss(Math.abs(loc.x) / fw - 0.30, 0.22));
            dy += fh * 0.022 * p.head * hw;
            if (Math.abs(loc.x) / fw > 0.28) { dx += -Math.sign(loc.x) * fw * 0.008 * p.head * hy; }
          }
          // 6) 微笑嘴角：嘴角向上 + 微微外拉
          if (p.smile > 0.001) {
            var m1 = mouthL ? dist(q, mouthL) : 9, m2 = mouthR ? dist(q, mouthR) : 9;
            var md = Math.min(m1, m2) / (fw * 0.075);
            if (md < 1.1) {
              var mw = gauss(md, 0.35);
              var side = (mouthL && q.x < c.x) ? -1 : 1;
              dx += side * fw * 0.008 * p.smile * mw;
              dy += fh * 0.014 * p.smile * mw;
            }
          }
          // 安全阈值：不超过脸宽 8.5%，且限制局部 X/Y 方向
          var dl = Math.sqrt(dx * dx + dy * dy);
          if (dl > maxDisp) { dx = dx / dl * maxDisp; dy = dy / dl * maxDisp; }
          target = { x: q.x + ex.x * dx + ey.x * dy, y: q.y + ex.y * dx + ey.y * dy };
          if (Math.abs(target.x - q.x) > 1e-5 || Math.abs(target.y - q.y) > 1e-5) { moved++; }
        }
        out[o++] = q ? q.x : 0; out[o++] = q ? q.y : 0;
        out[o++] = target ? target.x : 0; out[o++] = target ? target.y : 0;
        if (k === 0) { pt.push({ id: id, anchor: !!anchors[id] }); }
      }
    }
    mesh = { data: out, count: TRI.length * 3, tris: TRI.length, moved: moved, anchors: Object.keys(anchors).length, fw: fw, fh: fh, roll: Math.atan2(ex.y, ex.x), key: "" };
    return mesh;
  }

  function clamp(v, a, b) { v = Number(v) || 0; return v < a ? a : (v > b ? b : v); }
  function clear() { mesh = null; }
  function has() { return !!(mesh && mesh.count); }
  function drawMesh(ctx, W, H, alpha) {
    if (!mesh || !root.FLFace) { return; }
    var f = root.FLFace.faces()[root.FLFace.selected()]; if (!f) { return; }
    var L = f.landmarks;
    ctx.save(); ctx.globalAlpha = alpha === undefined ? 0.55 : alpha;
    ctx.strokeStyle = "rgba(120,235,220,.75)"; ctx.lineWidth = 0.6;
    for (var t = 0; t < TRI.length; t++) {
      var a = L[TRI[t][0]], b = L[TRI[t][1]], c = L[TRI[t][2]];
      if (!a || !b || !c) { continue; }
      ctx.beginPath(); ctx.moveTo(a.x * W, a.y * H); ctx.lineTo(b.x * W, b.y * H); ctx.lineTo(c.x * W, c.y * H); ctx.stroke();
    }
    ctx.restore();
  }

  root.FLMesh = { build: buildMesh, clear: clear, has: has, draw: drawMesh, info: function () { return mesh; }, topology: TRI };
})(window);
