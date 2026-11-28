/* FilmLab Core · R11-S3 蒙版编辑器
 * 状态、列表/几何、画笔/线性/径向指针链全部收进本模块；app-main 只负责注入宿主能力。
 * 红膜 overlay 与线性/径向烘焙仍然交给 mask-worker.js；Worker 不可用时才同步兜底。
 */
(function (root) {
  "use strict";

  var rasterCache = {};
  function b64ToBytes(s) {
    if (!s) { return null; }
    if (rasterCache[s]) { return rasterCache[s]; }
    var bin = atob(s), arr = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) { arr[i] = bin.charCodeAt(i); }
    rasterCache[s] = arr;
    return arr;
  }
  function bytesToB64(u8) {
    var s = "", chunk = 0x8000;
    for (var i = 0; i < u8.length; i += chunk) { s += String.fromCharCode.apply(null, u8.subarray(i, i + chunk)); }
    return btoa(s);
  }
  function weight(m, x, y) {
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
    } else if (m.type === "raster" && m.raster) {
      var rw = Math.max(1, Number(m.raster.w) || 1), rh = Math.max(1, Number(m.raster.h) || 1);
      var bytes = b64ToBytes(m.raster.data);
      if (bytes) {
        var px = Math.max(0, Math.min(rw - 1, Math.round(x * (rw - 1))));
        var py = Math.max(0, Math.min(rh - 1, Math.round(y * (rh - 1))));
        w = bytes[py * rw + px] / 255;
      }
    }
    if (m.invert) { w = 1 - w; }
    w *= (Number(m.strength) === undefined ? 1 : Math.max(0, Math.min(1, Number(m.strength) / 100)));
    return Math.min(1, Math.max(0, w));
  }

  var worker = null, workerBad = false, seq = 0, pending = {};

  function ensureWorker() {
    if (worker || workerBad || typeof Worker === "undefined") { return worker; }
    try {
      worker = new Worker("js/core/mask-worker.js");
      worker.onmessage = function (e) {
        var d = e.data || {}, p = pending[d.id];
        delete pending[d.id];
        if (!p) { return; }
        if (p.kind === "bake") { p.cb(d); } else { p.cb(d.alpha); }
      };
      worker.onerror = function () {
        workerBad = true;
        try { worker.terminate(); } catch (err) {}
        worker = null;
        var list = pending; pending = {};
        Object.keys(list).forEach(function (k) { list[k].cb(null); });
      };
    } catch (err) {
      workerBad = true; worker = null;
    }
    return worker;
  }

  function overlay(items, w, h, cb) {
    var id = ++seq;
    var wk = ensureWorker();
    if (wk) {
      pending[id] = { kind: "overlay", cb: cb };
      wk.postMessage({ id: id, items: items, w: w, h: h });
      return true;
    }
    var alpha = new Uint8ClampedArray(w * h);
    for (var y = 0; y < h; y++) {
      var py = (y + 0.5) / h;
      for (var x = 0; x < w; x++) {
        var px = (x + 0.5) / w, wsum = 0;
        for (var i = 0; i < items.length && i < 8; i++) {
          var mw = weight(items[i], px, py);
          if (mw > wsum) { wsum = mw; }
        }
        alpha[y * w + x] = Math.round(120 * wsum);
      }
    }
    if (cb) { cb(alpha); }
    return false;
  }

  function bake(items, w, h, cb) {
    var id = ++seq;
    var wk = ensureWorker();
    if (!wk) {
      if (cb) { cb(null); }
      return false;
    }
    pending[id] = { kind: "bake", cb: cb };
    wk.postMessage({ id: id, mode: "bake", items: items, w: w, h: h });
    return true;
  }

  function createController(host) {
    host = host || {};
    function $(id) { return document.getElementById(id); }
    function canvasEl() { return host.canvas || $("glCanvas"); }
    function callDraw() { if (host.draw) { host.draw(); } }
    function sched() { if (host.schedDraw) { host.schedDraw(); } else { callDraw(); } }
    function markDirty(key) { if (host.markDirty) { host.markDirty(key || "mask"); } }
    function tel(txt) { if (host.tel) { host.tel(txt); } else if ($("telRight")) { $("telRight").textContent = txt; } }

    var state = { items: [], sel: 0, undo: [], painting: false };
    var draft = false, timer = 0, bakeCache = null, bakeSeq = 0, overlaySeq = 0, drag = null;
    var TYPE_NAMES = { linear: "线性", radial: "径向", brush: "画笔", raster: "AI 选区" };

    function commitDraft(v) {
      draft = !!v;
      if (host.onDraft) { host.onDraft(draft); }
    }
    function clearBake() { bakeCache = null; }
    function items() { return state.items; }
    function masksJson() {
      return state.items.length ? JSON.parse(JSON.stringify(state.items)) : null;
    }
    function isDraft() { return draft; }
    function getBake() { return bakeCache; }
    function bakeInfo() {
      return bakeCache ? { w: bakeCache.w, h: bakeCache.h, draft: bakeCache.draft, keys: bakeCache.a.length + bakeCache.b.length } : null;
    }

    function bakeFull() {
      var im = host.getImg && host.getImg();
      if (!im || !state.items.length || !root.FLMaskEditor || !root.FLMaskEditor.bake) {
        clearBake(); return;
      }
      var W = im.naturalWidth || im.width, H = im.naturalHeight || im.height;
      var longCap = draft ? 256 : Math.max(512, Math.min(1536, Math.round(Math.max(W, H) / 6)));
      var sc = longCap / Math.max(1, Math.max(W, H));
      var mw = Math.max(32, Math.min(longCap, Math.round(W * sc)));
      var mh = Math.max(32, Math.min(longCap, Math.round(H * sc)));
      var sigMasks = JSON.stringify(state.items);
      var sq = ++bakeSeq;
      root.FLMaskEditor.bake(state.items, mw, mh, function (d) {
        if (sq !== bakeSeq) { return; }
        if (!d || !d.a || !d.b) { clearBake(); sched(); return; }
        bakeCache = { sigMasks: sigMasks, draft: draft, w: d.w, h: d.h, a: d.a, b: d.b };
        callDraw();
      });
    }

    function markDraft() {
      clearBake();
      markDirty("mask");
      commitDraft(true);
      sched();
      if (timer) { clearTimeout(timer); }
      timer = setTimeout(function () {
        timer = 0; commitDraft(false);
        bakeFull();
        callDraw();
      }, 320);
    }

    function flush() {
      if (timer) { clearTimeout(timer); timer = 0; }
      if (draft) { commitDraft(false); }
      bakeFull();
    }

    function maskSel() { return state.items[state.sel] || null; }
    function snapshot() { return JSON.stringify(state.items); }
    function pushUndo() {
      state.undo.push(snapshot());
      if (state.undo.length > 40) { state.undo.shift(); }
    }

    function defaultMask(type) {
      var m = { type: type, on: true, strength: 100, invert: false,
        adj: { ev: 0, contrast: 0, sat: 0, temp: 0, tint: 0, hi: 0, sh: 0, clar: 0 } };
      if (type === "linear") { m.geo = { x: 0.5, y: 0.5, angle: 90, soft: 0.35 }; }
      else if (type === "radial") { m.geo = { x: 0.5, y: 0.5, rx: 0.32, ry: 0.45, feather: 0.55 }; }
      else { m.geo = {}; m.strokes = []; m.brushR = 0.09; }
      return m;
    }

    function rebuildList() {
      var box = $("maskList"); if (!box) { return; }
      box.innerHTML = "";
      state.items.forEach(function (m, i) {
        var row = document.createElement("div");
        row.className = "hsl-band";
        row.style.cssText = "display:flex;align-items:center;gap:6px;padding:3px 0;cursor:pointer;";
        row.innerHTML = '<input type="checkbox" data-mk-i="' + i + '"' + (m.on ? " checked" : "") + '>' +
          '<span style="flex:1;font-size:12px;' + (i === state.sel ? "color:var(--amber);" : "opacity:.8;") + '">' +
          (i + 1) + " · " + (TYPE_NAMES[m.type] || m.type) + (m.invert ? " · 反相" : "") +
          (m.type === "brush" ? " · " + (m.strokes ? m.strokes.length : 0) + " 笔" : "") + "</span>" +
          '<b style="font-size:11px;font-weight:500;">' + (m.strength === undefined ? 100 : m.strength) + '</b>';
        row.addEventListener("pointerdown", function (ev) {
          if (ev.target && ev.target.type === "checkbox") { return; }
          state.sel = i; rebuildList(); rebuildGeo(); sched();
        });
        box.appendChild(row);
      });
      box.onchange = function (ev) {
        var t = ev.target;
        if (t && t.dataset && t.dataset.mkI !== undefined) {
          pushUndo();
          state.items[+t.dataset.mkI].on = t.checked;
          rebuildList(); markDraft();
        }
      };
      syncPanel();
    }

    function geoSlider(label, key, min, max, step, val) {
      return '<div class="tri"><span>' + label + '</span><input type="range" min="' + min + '" max="' + max +
        '" step="' + step + '" value="' + val + '" data-g="' + key + '"><em data-gv="' + key + '">' + val + '</em></div>';
    }

    function rebuildGeo() {
      var box = $("maskGeo"); if (!box) { return; }
      var m = maskSel();
      box.innerHTML = "";
      if (!m) {
        box.innerHTML = '<div class="hint">还没有蒙版：选类型后点「＋新建」，再在画面上拖动。</div>';
        box.oninput = null; box.onpointerdown = null; box.onchange = null;
        updateAvailability(); drawGuides();
        return;
      }
      var g = m.geo || {}, html = "";
      if (m.type === "linear") {
        html = geoSlider("X", "x", 0, 1, 0.01, Number(g.x === undefined ? 0.5 : g.x)) +
          geoSlider("Y", "y", 0, 1, 0.01, Number(g.y === undefined ? 0.5 : g.y)) +
          geoSlider("角度", "angle", -180, 180, 1, Number(g.angle === undefined ? 90 : g.angle)) +
          geoSlider("羽化宽", "soft", 0.02, 1, 0.01, Number(g.soft === undefined ? 0.35 : g.soft)) +
          '<div class="hint">画布上：拖中心点=移动，拖角度手柄=旋转，拖羽化手柄=改宽度。</div>';
      } else if (m.type === "radial") {
        html = geoSlider("X", "x", 0, 1, 0.01, Number(g.x === undefined ? 0.5 : g.x)) +
          geoSlider("Y", "y", 0, 1, 0.01, Number(g.y === undefined ? 0.5 : g.y)) +
          geoSlider("半径X", "rx", 0.02, 1, 0.01, Number(g.rx === undefined ? 0.32 : g.rx)) +
          geoSlider("半径Y", "ry", 0.02, 1, 0.01, Number(g.ry === undefined ? 0.45 : g.ry)) +
          geoSlider("内羽化", "feather", 0, 0.95, 0.01, Number(g.feather === undefined ? 0.55 : g.feather)) +
          '<div class="hint">画布上：拖中心=移动，拖左右/上下手柄=改椭圆大小。</div>';
      } else if (m.type === "raster") {
        var pct = m.raster && m.raster.pct ? m.raster.pct : 0;
        html = '<div class="hint">AI 智能选区已烘焙：' + (m.raster ? m.raster.w + "×" + m.raster.h : "无数据") + ' · 覆盖 ' + pct + '%。' +
          '<br>用下方局部参数只调这一区域；再点 AI 面板可换「人像 / 背景 / 皮肤 / 头发」。</div>' +
          '<div class="tpl-row"><span class="hint" style="flex:1;">不参与手绘拖拽</span></div>';
      } else {
        html = geoSlider("笔刷半径", "brushR", 0.01, 0.35, 0.005, Number(m.brushR === undefined ? 0.09 : m.brushR)) +
          '<div class="tpl-row"><span class="hint" style="flex:1;">在画面上按住拖动涂抹</span></div>';
      }
      box.innerHTML = html;
      var snap = false;
      box.onpointerdown = function (ev) {
        if (ev.target && ev.target.dataset && ev.target.dataset.g) { pushUndo(); snap = true; }
      };
      box.onchange = function (ev) {
        if (ev.target && ev.target.dataset && ev.target.dataset.g && !snap) { pushUndo(); }
        snap = false;
      };
      box.oninput = function (ev) {
        var t = ev.target;
        if (!t || !t.dataset || !t.dataset.g) { return; }
        var m2 = maskSel(); if (!m2) { return; }
        var v = Number(t.value);
        var em = box.querySelector('[data-gv="' + t.dataset.g + '"]');
        if (t.dataset.g === "brushR") {
          m2.brushR = v;
          if (em) { em.textContent = v.toFixed(3); }
          drawGuides(); updateAvailability();
          return;
        }
        m2.geo[t.dataset.g] = v;
        if (em) { em.textContent = v; }
        markDraft(); drawGuides(); updateAvailability();
      };
      updateAvailability(); drawGuides();
    }

    function syncPanel() {
      var m = maskSel(); if (!m) { return; }
      var ad = m.adj || {};
      var map = { mkEv: "ev", mkCon: "contrast", mkSat: "sat", mkTemp: "temp", mkTint: "tint", mkHi: "hi", mkSh: "sh", mkClar: "clar" };
      Object.keys(map).forEach(function (id) {
        var k = map[id], v = Number(ad[k]) || 0;
        if ($(id)) { $(id).value = id === "mkEv" ? Math.round(v * 100) : v; }
      });
      if ($("mkStr")) { $("mkStr").value = m.strength === undefined ? 100 : m.strength; }
      if ($("mkInv")) { $("mkInv").checked = !!m.invert; }
      if ($("vMkStr")) { $("vMkStr").textContent = $("mkStr").value; }
      if ($("vMkEv")) { $("vMkEv").textContent = (Number($("mkEv").value) / 100).toFixed(2); }
      Object.keys({ vMkCon: "mkCon", vMkSat: "mkSat", vMkTemp: "mkTemp", vMkTint: "mkTint", vMkHi: "mkHi", vMkSh: "mkSh", vMkClar: "mkClar" })
        .forEach(function (lab) { if ($(lab)) { $(lab).textContent = $(lab.replace("vMk", "mk")).value; } });
    }

    function clamp01(v) { return Math.min(1, Math.max(0, v)); }
    function handlePx(m, cv) {
      var r = cv.getBoundingClientRect(), W = r.width, H = r.height;
      var g = m.geo || {};
      var cx = clamp01(Number(g.x === undefined ? 0.5 : g.x)) * W, cy = clamp01(Number(g.y === undefined ? 0.5 : g.y)) * H;
      if (m.type === "linear") {
        var a = (Number(g.angle === undefined ? 90 : g.angle)) * Math.PI / 180;
        var L = Math.min(W, H) * 0.16;
        var softPx = Math.max(0.02, Number(g.soft === undefined ? 0.35 : g.soft)) * Math.min(W, H) * 0.5;
        return { W: W, H: H, cx: cx, cy: cy, a: a, L: L, softPx: softPx,
          rot: { x: cx + Math.cos(a) * L, y: cy + Math.sin(a) * L },
          soft: { x: cx - Math.sin(a) * softPx, y: cy + Math.cos(a) * softPx } };
      }
      var rxW = Math.max(0.02, Number(g.rx === undefined ? 0.32 : g.rx)) * W;
      var ryH = Math.max(0.02, Number(g.ry === undefined ? 0.45 : g.ry)) * H;
      return { W: W, H: H, cx: cx, cy: cy, rxW: rxW, ryH: ryH };
    }

    function drawGuides() {
      var cv = canvasEl(), gd = $("maskGuides");
      if (!cv || !gd) { return; }
      var m = maskSel();
      if (!m || m.type === "brush" || m.type === "raster") { gd.style.display = "none"; return; }
      var r = cv.getBoundingClientRect(), st = cv.parentElement.getBoundingClientRect();
      gd.style.left = (r.left - st.left) + "px"; gd.style.top = (r.top - st.top) + "px";
      gd.style.width = r.width + "px"; gd.style.height = r.height + "px";
      gd.width = Math.max(8, Math.round(r.width)); gd.height = Math.max(8, Math.round(r.height));
      var c = gd.getContext("2d"); c.clearRect(0, 0, gd.width, gd.height);
      var P = handlePx(m, cv);
      c.lineWidth = 1.6;
      c.strokeStyle = "rgba(255,244,225,.95)"; c.fillStyle = "rgba(255,206,120,.95)";
      function dot(x, y, rr) {
        c.beginPath(); c.arc(x, y, rr || 8, 0, Math.PI * 2);
        c.fillStyle = "rgba(216,155,82,.98)"; c.fill();
        c.lineWidth = 2.4; c.strokeStyle = "rgba(0,0,0,.9)"; c.stroke();
        c.lineWidth = 1.2; c.strokeStyle = "rgba(255,255,255,.55)";
        c.beginPath(); c.arc(x, y, (rr || 8) - 2.4, 0, Math.PI * 2); c.stroke();
      }
      dot(P.cx, P.cy, 8);
      if (m.type === "linear") {
        c.beginPath();
        c.moveTo(P.cx - Math.cos(P.a) * P.L, P.cy - Math.sin(P.a) * P.L);
        c.lineTo(P.rot.x, P.rot.y); c.stroke();
        c.beginPath(); c.setLineDash([4, 4]);
        c.moveTo(P.cx, P.cy); c.lineTo(P.soft.x, P.soft.y); c.stroke(); c.setLineDash([]);
        dot(P.rot.x, P.rot.y, 9); dot(P.soft.x, P.soft.y, 8);
      } else {
        c.beginPath(); c.ellipse(P.cx, P.cy, P.rxW, P.ryH, 0, 0, Math.PI * 2); c.stroke();
        dot(P.cx + P.rxW, P.cy, 8); dot(P.cx, P.cy + P.ryH, 8);
      }
      gd.style.display = "block";
    }

    function updateAvailability() {
      var m = maskSel();
      var ok = !!(m && (m.type === "raster" ? !!(m.raster && m.raster.data) : (m.type !== "brush" || (m.strokes && m.strokes.length > 0))));
      var box = $("maskLocalBox");
      if (box) {
        var ips = box.querySelectorAll("input");
        for (var i = 0; i < ips.length; i++) { ips[i].disabled = !ok; }
        box.classList.toggle("disabled", !ok);
      }
      if ($("maskTip")) {
        $("maskTip").textContent = ok
          ? (m && m.type === "brush" ? "已落笔：局部参数对笔迹生效。" : "蒙版已建立：局部参数对这一层生效。")
          : "先新建蒙版并落笔，局部参数才会生效（当前已灰显）。";
      }
    }

    function updateOverlay() {
      var ov = $("maskOverlay"), cv = canvasEl();
      if (!ov || !cv) { return; }
      var on = $("maskOv") && $("maskOv").checked && state.items.length > 0;
      if (!on) { ov.style.display = "none"; return; }
      var st = cv.parentElement;
      var r = cv.getBoundingClientRect(), sr = st.getBoundingClientRect();
      ov.style.left = (r.left - sr.left) + "px";
      ov.style.top = (r.top - sr.top) + "px";
      ov.style.width = r.width + "px";
      ov.style.height = r.height + "px";
      var w = Math.max(32, Math.min(360, Math.round(r.width / 2)));
      var h = Math.max(24, Math.round(w * (cv.height / Math.max(1, cv.width))));
      ov.width = w; ov.height = h;
      var ctx = ov.getContext("2d");
      var im = ctx.createImageData(w, h);
      var n = w * h;
      for (var i = 0; i < n; i++) {
        im.data[i * 4] = 255; im.data[i * 4 + 1] = 40; im.data[i * 4 + 2] = 30;
      }
      var sq = ++overlaySeq;
      if (!root.FLMaskEditor || !root.FLMaskEditor.overlay) { ov.style.display = "none"; return; }
      root.FLMaskEditor.overlay(state.items, w, h, function (alpha) {
        if (sq !== overlaySeq || !alpha) { return; }
        for (var k = 0; k < n; k++) { im.data[k * 4 + 3] = alpha[k]; }
        ctx.putImageData(im, 0, 0);
        ov.style.display = "block";
      });
    }

    function bindUI() {
      if (!$("btnMaskAdd")) { return; }
      if ($("btnBrushClear")) {
        $("btnBrushClear").onclick = function () { clearBrush(); };
      }
      $("btnMaskAdd").onclick = function () {
        if (state.items.length >= 8) { tel("蒙版上限 8 层"); return; }
        pushUndo();
        state.items.push(defaultMask($("selMaskType").value));
        state.sel = state.items.length - 1;
        rebuildList(); rebuildGeo(); markDraft();
      };
      $("btnMaskDel").onclick = function () {
        if (!state.items.length) { return; }
        pushUndo();
        state.items.splice(state.sel, 1);
        state.sel = Math.max(0, state.sel - 1);
        rebuildList(); rebuildGeo(); markDraft();
      };
      $("btnMaskUndo").onclick = function () {
        if (!state.undo.length) { return; }
        state.items = JSON.parse(state.undo.pop());
        state.sel = Math.min(state.sel, Math.max(0, state.items.length - 1));
        rebuildList(); rebuildGeo(); markDraft();
      };
      if ($("maskOv")) { $("maskOv").onchange = updateOverlay; }
      $("mkStr").addEventListener("input", function () {
        var m = maskSel(); if (!m) { return; }
        pushUndo(); m.strength = Number($("mkStr").value) || 0;
        $("vMkStr").textContent = m.strength; rebuildList(); markDraft();
      });
      $("mkInv").addEventListener("change", function () {
        var m = maskSel(); if (!m) { return; }
        pushUndo(); m.invert = $("mkInv").checked;
        rebuildList(); markDraft();
      });
      var map = { mkEv: "ev", mkCon: "contrast", mkSat: "sat", mkTemp: "temp", mkTint: "tint", mkHi: "hi", mkSh: "sh", mkClar: "clar" };
      Object.keys(map).forEach(function (id) {
        $(id).addEventListener("input", function () {
          var m = maskSel(); if (!m) { return; }
          pushUndo();
          var v = Number($(id).value) || 0;
          m.adj[map[id]] = id === "mkEv" ? v / 100 : v;
          var lab = { mkEv: "vMkEv", mkCon: "vMkCon", mkSat: "vMkSat", mkTemp: "vMkTemp", mkTint: "vMkTint", mkHi: "vMkHi", mkSh: "vMkSh", mkClar: "vMkClar" }[id];
          if ($(lab)) { $(lab).textContent = id === "mkEv" ? (v / 100).toFixed(2) : v; }
          markDraft();
        });
      });
      var cv = canvasEl();
      function canvasXY(ev) {
        var r = cv.getBoundingClientRect();
        return { x: ev.clientX - r.left, y: ev.clientY - r.top, W: r.width, H: r.height };
      }
      function brushPoint(ev) {
        var m = maskSel();
        if (!m || m.type !== "brush") { return; }
        if (!m.strokes) { m.strokes = []; }
        var p = canvasXY(ev);
        var x = clamp01(p.x / p.W), y = clamp01(p.y / p.H);
        var rad = Number(m.brushR) || 0.09;
        var last = m.strokes[m.strokes.length - 1];
        if (last && Math.abs(last.x - x) < rad * 0.22 && Math.abs(last.y - y) < rad * 0.22) { return; }
        m.strokes.push({ x: x, y: y, r: rad, s: 0.85 });
        rebuildList(); updateAvailability(); markDraft();
      }
      cv.addEventListener("pointerdown", function (ev) {
        var m = maskSel(); if (!m) { return; }
        if (m.type === "raster") { return; }
        if (m.type === "brush") { pushUndo(); state.painting = true; brushPoint(ev); return; }
        var P = handlePx(m, cv), p = canvasXY(ev);
        function near(q, d) { var dx = p.x - q.x, dy = p.y - q.y; return dx * dx + dy * dy <= (d || 13) * (d || 13); }
        var mode = null;
        if (m.type === "linear") {
          if (near(P.rot)) { mode = "rot"; }
          else if (near(P.soft, 11)) { mode = "soft"; }
          else if (near({ x: P.cx, y: P.cy })) { mode = "move"; }
        } else {
          if (near({ x: P.cx + P.rxW, y: P.cy }, 11)) { mode = "rx"; }
          else if (near({ x: P.cx, y: P.cy + P.ryH }, 11)) { mode = "ry"; }
          else if (near({ x: P.cx, y: P.cy })) { mode = "move"; }
        }
        if (!mode) { return; }
        pushUndo();
        drag = { mode: mode, m: m };
        if (cv.setPointerCapture) { try { cv.setPointerCapture(ev.pointerId); } catch (e) {} }
      });
      cv.addEventListener("pointermove", function (ev) {
        if (state.painting) { brushPoint(ev); return; }
        if (!drag) { return; }
        var m = drag.m; if (maskSel() !== m) { drag = null; return; }
        var P = handlePx(m, cv), p = canvasXY(ev), g = m.geo || (m.geo = {});
        if (drag.mode === "move") {
          g.x = +clamp01(p.x / p.W).toFixed(3); g.y = +clamp01(p.y / p.H).toFixed(3);
        } else if (drag.mode === "rot") {
          var a = Math.atan2(p.y - P.cy, p.x - P.cx) * 180 / Math.PI;
          g.angle = Math.round(a);
        } else if (drag.mode === "soft") {
          var d = Math.sqrt((p.x - P.cx) * (p.x - P.cx) + (p.y - P.cy) * (p.y - P.cy));
          g.soft = +Math.min(1, Math.max(0.02, d / (Math.min(p.W, p.H) * 0.5))).toFixed(2);
        } else if (drag.mode === "rx") {
          g.rx = +Math.min(1, Math.max(0.02, Math.abs(p.x - P.cx) / p.W)).toFixed(3);
        } else if (drag.mode === "ry") {
          g.ry = +Math.min(1, Math.max(0.02, Math.abs(p.y - P.cy) / p.H)).toFixed(3);
        }
        rebuildGeo(); markDraft(); drawGuides();
      });
      cv.addEventListener("pointerup", function () { state.painting = false; drag = null; });
      cv.addEventListener("pointercancel", function () { state.painting = false; drag = null; });
      rebuildList(); rebuildGeo(); updateOverlay();
    }

    function addRaster(obj) {
      if (!obj || !obj.data || !obj.w || !obj.h) { return null; }
      if (state.items.length >= 8) { state.items.shift(); state.sel = Math.max(0, state.sel - 1); }
      pushUndo();
      var item = { type: "raster", on: true, strength: 100, invert: false,
        adj: { ev: 0, contrast: 0, sat: 0, temp: 0, tint: 0, hi: 0, sh: 0, clar: 0 },
        raster: { w: obj.w, h: obj.h, data: bytesToB64(obj.data), pct: Number(obj.pct) || 0, label: obj.label || "AI 选区" } };
      state.items.push(item);
      state.sel = state.items.length - 1;
      if ($("maskList")) { rebuildList(); rebuildGeo(); }
      markDraft();
      updateOverlay();
      return { index: state.sel, w: obj.w, h: obj.h, pct: Number(obj.pct) || 0 };
    }

    function setMasks(arr) {
      state.items = (arr && arr.length) ? JSON.parse(JSON.stringify(arr.slice(0, 8))) : [];
      state.undo = [];
      state.sel = Math.min(state.sel, Math.max(0, state.items.length - 1));
      clearBake();
      if ($("maskList")) { rebuildList(); rebuildGeo(); }
      updateOverlay();
    }
    function reset() {
      state.items = []; state.undo = []; state.sel = 0;
      clearBake();
      if ($("maskList")) { rebuildList(); rebuildGeo(); updateOverlay(); }
    }
    function clearBrush() {
      var m = maskSel();
      if (!m || m.type !== "brush") {
        if (typeof tel === "function") { tel("当前选中的不是画笔蒙版"); }
        return false;
      }
      pushUndo();
      m.strokes = [];
      rebuildList();
      updateAvailability();
      markDraft();
      updateOverlay();
      drawGuides();
      if (typeof tel === "function") { tel("已清空本层画笔笔迹"); }
      return true;
    }

    return {
      bindUI: bindUI,
      items: items,
      getMasks: masksJson,
      setMasks: setMasks,
      reset: reset,
      addRaster: addRaster,
      clearBrush: clearBrush,
      isDraft: isDraft,
      getBake: getBake,
      bakeInfo: bakeInfo,
      clearBake: clearBake,
      bakeFull: bakeFull,
      markDraft: markDraft,
      flush: flush,
      updateOverlay: updateOverlay,
      drawGuides: drawGuides,
      updateAvailability: updateAvailability,
      rebuild: function () { rebuildList(); rebuildGeo(); },
      resetBake: clearBake,
      state: state
    };
  }

  function create(opt) {
    opt = opt || {};
    var draft = false, timer = 0;
    function set(v) { draft = !!v; if (opt.onDraft) { opt.onDraft(draft); } }
    function mark() {
      set(true);
      if (opt.onDraw) { opt.onDraw(); }
      if (timer) { clearTimeout(timer); }
      timer = setTimeout(function () {
        timer = 0; set(false);
        if (opt.onBake) { opt.onBake(); }
      }, opt.delay || 320);
    }
    function flush() {
      if (timer) { clearTimeout(timer); timer = 0; }
      if (draft) { set(false); }
      if (opt.onBake) { opt.onBake(); }
    }
    return { mark: mark, flush: flush, isDraft: function () { return draft; } };
  }

  root.FLMaskEditor = {
    create: create,
    createController: createController,
    overlay: overlay,
    bake: bake,
    weight: weight,
    workerOK: function () { return !!worker && !workerBad; },
    terminate: function () {
      if (worker) { try { worker.terminate(); } catch (e) {} }
      worker = null; pending = {};
    }
  };
})(window);
