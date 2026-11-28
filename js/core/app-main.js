(function () {
  var $ = function (id) { return document.getElementById(id); };
  var canvas = $("glCanvas");
  var eng = window.FLGLEngine.createEngine(canvas);
  // ★ R11-S2：颗粒场 512×512（3 octave + 锐化 + 归一化）放 Worker 预生成；主线程拖拽不再跑这段。
  //   未就绪时 ensureGrainTile 仍有同步兜底，不影响首帧。
  window.__flGrainWorker = null;
  try {
    var gw = new Worker("./js/core/grain-worker.js");
    gw.onmessage = function (ev) {
      var d = ev.data || {};
      if (!d.style) { return; }
      try { eng.setGrainTileBytes(d.style, !!d.mono, d.bytes); } catch (e) { }
    };
    gw.onerror = function () { window.__flGrainWorker = null; };
    gw.postMessage({ styles: ["fine_100", "soft_400", "push_800", "push_1600", "push_3200", "portrait_400", "gritty_1600"] });
    window.__flGrainWorker = gw;
  } catch (e) { window.__flGrainWorker = null; }
  var engineSrcDirty = true, lastSrcKey = "";
  var _engSetImage = eng.setImage.bind(eng);
  eng.setImage = function (s) { engineSrcDirty = true; return _engSetImage(s); };
  if (!eng) { $("telLeft").textContent = "WebGL 不可用"; return; }
  function syncGlTag() {
    if (!$("glTag")) { return; }
    var v = (eng.version === 2) ? "2.0" : "1.0";
    var fmt = eng.hdr ? "RGBA16F" : "8-bit";
    $("glTag").textContent = "WebGL " + v + " · " + fmt + " · 四面体插值";
  }
  syncGlTag();

  var luts = [], activeA = null, activeB = null, img = null, previewCv = null, peek = false, peekLocked = false;
  var imgQueue = [], imgQueueIdx = 0;
  // ★ R12-M6：构图几何状态。预览/导出都先做一次源图几何预合成，再交给现有 WebGL 调色；
  //   R8 七文件与相机链路完全不碰。
  var geometry = window.FLGeometry ? window.FLGeometry.def() : null;
  var geomCache = { sig: "", edge: 0, canvas: null, w: 0, h: 0 };
  var geomFull = { sig: "", canvas: null, w: 0, h: 0 };
  var curTpl = null, curFrame = "white", blindVars = null;
  // ★ R11-S8：底片格种子。漏光/灰尘/颗粒/纸纹共用；不再永远钉死 20261127。
  var renderSeed = 20261127;
  var lutStore = window.FLLutLibrary.createStore({ limit: 50 });
  function getGrid(l) { return lutStore.getGrid(l); }
  function getStrip(l) { return lutStore.getStrip(l); }
  function lutById(id) { return luts.find(function (x) { return x.id === id; }); }

  window.FLCustomLuts.RECIPES.forEach(function (rc) {
    luts.push({ id: rc.id, name: rc.name, tag: rc.tag + " · v2", recipe: rc, grid: null });
  });
  var CUSTOM_LUT_STORE = "fl_custom_luts_v1";
  function customLutEntries() { return luts.filter(function (l) { return /^usr_/.test(l.id) || /^custom_usr_/.test(l.id); }); }
  function loadCustomLuts() {
    try {
      var arr = JSON.parse(localStorage.getItem(CUSTOM_LUT_STORE) || "[]");
      if (!Array.isArray(arr)) { return; }
      arr.slice(-3).forEach(function (it, i) {
        if (!it || !it.text || !window.FLLutTools) { return; }
        try {
          var g = window.FLLutTools.parseLutToGrid(it.text, /\.cube$/i.test(it.name || ""));
          luts.push({ id: "usr_rest_" + (it.id || i), name: g.title || it.name || "自定义 LUT", tag: "自定义 · " + g.size + "³", grid: g, custom: true });
        } catch (e) { }
      });
    } catch (e) { }
  }
  function importCustomLutText(text, name) {
    if (!text || !window.FLLutTools) { return false; }
    var g;
    try { g = window.FLLutTools.parseLutToGrid(text, /\.cube$/i.test(name || "")); } catch (e) { return false; }
    if (!g || !g.data || !g.size) { return false; }
    var item = { id: "usr_" + Date.now(), name: g.title || name || "自定义 LUT", tag: "自定义 · " + g.size + "³", grid: g, custom: true };
    luts.unshift(item);
    selectA(item);
    try {
      var arr = JSON.parse(localStorage.getItem(CUSTOM_LUT_STORE) || "[]");
      if (!Array.isArray(arr)) { arr = []; }
      arr.push({ id: item.id, name: item.name, text: String(text).slice(0, 4 * 1024 * 1024) });
      while (arr.length > 3) { arr.shift(); }
      localStorage.setItem(CUSTOM_LUT_STORE, JSON.stringify(arr));
    } catch (e2) { }
    draw(); histCommit();
    return { id: item.id, name: item.name, size: g.size };
  }
  loadCustomLuts();

  // ---------------- ★ 胶片档案库（精选 + 自研，统一单列表） ----------------
  var libLuts = [], libLoaded = false, libLoading = false, libFilter = "all", libFam = "all", libQuery = "";
  var libImported = {}, libVecEntries = null, libVecLoading = false, libAll = false, catFolded = false;
  var LIB_BRANDS = [["all", "全部"], ["fav", "★ 收藏"], ["self", "自研特色"], ["fuji", "富士 Fuji"], ["kodak", "柯达 Kodak"],
    ["vsco", "VSCO 模拟"], ["pola", "宝丽来 Polaroid"], ["agfa", "爱克发&伊尔福"], ["cine", "电影院线 Cine"], ["other", "其他"]];
  var LIB_FAMS = [["all", "全部色调"], ["warm", "暖调复古"], ["cool", "冷调清透"], ["jp", "日系淡雅"], ["vivid", "浓郁反转"],
    ["teal", "青橙电影"], ["fade", "褪色空气"], ["night", "暗调夜景"], ["bw", "黑白银盐"]];
  var BRAND_KEY = { "富士 Fuji": "fuji", "柯达 Kodak": "kodak", "VSCO 模拟": "vsco", "宝丽来 Polaroid": "pola", "爱克发&伊尔福": "agfa", "电影院线 Cine": "cine" };
  var FAVS = {};
  try { FAVS = JSON.parse(localStorage.getItem("fl_favs") || "{}") || {}; } catch (e) { FAVS = {}; }
  function favKey(e) { return e.self ? ("self:" + e.lutId) : ("ps:" + e.path); }
  function saveFavs() { try { localStorage.setItem("fl_favs", JSON.stringify(FAVS)); } catch (e) { } }
  function curatedOn() { return !!window.FLCuratedLuts && window.FLCuratedLuts.length; }
  function selfEntries() {
    var out = [];
    luts.forEach(function (l) {
      if (!l.recipe) { return; }
      out.push({ self: true, lutId: l.id, cat: "自研特色", fam: "自研", name: l.name, title: l.name, ext: "LUT", path: "", style: String(l.tag || "").replace(/\s*·\s*v2\s*$/, "") });
    });
    return out;
  }
  function sourceList() { return (curatedOn() && !libAll) ? window.FLCuratedLuts : libLuts; }
  function easyLibCount() { return selfEntries().length + (curatedOn() ? window.FLCuratedLuts.length : (libLuts.length || 206)); }
  function matches(e, brand, fam, q) {
    if (brand === "self" && !e.self) { return false; }
    if (brand === "fav" && !FAVS[favKey(e)]) { return false; }
    if (brand && brand !== "all" && brand !== "self" && brand !== "fav") {
      if (!e.self && BRAND_KEY[e.cat] !== brand) { return false; }
      if (e.self) { return false; }
    }
    if (fam && fam !== "all") {
      var fmap = { warm: "暖调复古", cool: "冷调清透", jp: "日系淡雅", vivid: "浓郁反转", teal: "青橙电影", fade: "褪色空气", night: "暗调夜景", bw: "黑白银盐" };
      if (e.fam !== fmap[fam]) { return false; }
    }
    if (q) {
      var hay = (e.name + " " + (e.style || "") + " " + (e.cat || "")).toLowerCase();
      if (hay.indexOf(q) < 0) { return false; }
    }
    return true;
  }
  function libFiltered() {
    var q = libQuery.trim().toLowerCase(), arr = [], src = sourceList();
    var selfs = selfEntries();
    if (libFilter === "all" || libFilter === "self" || libFilter === "fav" || !libFilter) {
      selfs.forEach(function (e) { if (matches(e, libFilter, libFam, q)) { arr.push(e); } });
      if (libFilter === "self") { return arr; }
    }
    for (var i = 0; i < src.length; i++) { if (matches(src[i], libFilter, libFam, q)) { arr.push(src[i]); } }
    return arr;
  }
  function chipCounts() {
    var src = sourceList(), selfs = selfEntries(), bc = {}, fc = { all: selfs.length + src.length };
    selfs.forEach(function () { bc.self = (bc.self || 0) + 1; bc.all = (bc.all || 0) + 1; });
    var favs = selfs.filter(function (e) { return FAVS[favKey(e)]; }).length;
    src.forEach(function (e) {
      var k = BRAND_KEY[e.cat] || "other"; bc[k] = (bc[k] || 0) + 1; bc.all++;
      fc[e.fam] = (fc[e.fam] || 0) + 1;
      if (FAVS[favKey(e)]) { favs++; }
    });
    bc.fav = favs;
    return { b: bc, f: fc };
  }
  function buildChipRow(box, list, current, onPick, counts, keyMap) {
    if (!box) { return; }
    box.innerHTML = "";
    list.forEach(function (c) {
      var key = c[0];
      var n = counts[(keyMap && keyMap[key]) || key] || 0;
      if (key === "all") { n = counts.all || 0; }
      var s = document.createElement("span");
      s.className = "cat-pill" + (current === key ? " active" : "");
      s.innerHTML = c[1] + '<span class="num">' + n + '</span>';
      s.onclick = function () { onPick(key); };
      box.appendChild(s);
    });
  }
  function buildLibChips() {
    var cts = chipCounts();
    buildChipRow($("catBarBrand"), LIB_BRANDS, libFilter, function (k) { libFilter = k; buildLibChips(); renderLib(); }, cts.b);
    buildChipRow($("catBarStyle"), LIB_FAMS, libFam, function (k) { libFam = k; buildLibChips(); renderLib(); }, cts.f, { all: "all", warm: "暖调复古", cool: "冷调清透", jp: "日系淡雅", vivid: "浓郁反转", teal: "青橙电影", fade: "褪色空气", night: "暗调夜景", bw: "黑白银盐" });
  }
  var thumbCache = {}, thumbEls = {}, thumbEntries = {};
  var photoThumbBase = null, photoThumbCache = {}, thumbGridCache = {}, thumbGridPending = {}, thumbGridOrder = [];
  var thumbObserver = null, thumbQueue = [], thumbQueueSet = {}, thumbVisibleKeys = {};
  var thumbDrainTimer = null, thumbGen = 0;
  var thumbStats = { visibleDraw: 0, invisibleDraw: 0, totalDraw: 0, observed: 0, queued: 0 };
  function clearPhotoThumbs() {
    photoThumbBase = null; photoThumbCache = {}; thumbGridCache = {}; thumbGridPending = {}; thumbGridOrder = []; thumbGen++;
    thumbVisibleKeys = {}; thumbQueue = []; thumbQueueSet = {}; thumbStats = { visibleDraw: 0, invisibleDraw: 0, totalDraw: 0, observed: 0, queued: 0 };
    if (thumbDrainTimer) { clearTimeout(thumbDrainTimer); thumbDrainTimer = null; }
    if (thumbObserver) { thumbObserver.disconnect(); }
    Object.keys(thumbEls).forEach(function (k) {
      var cv = thumbEls[k]; if (!cv) { return; }
      var g = cv.getContext("2d"); g.fillStyle = "#0a0908"; g.fillRect(0, 0, cv.width, cv.height);
    });
    if (img) { refreshThumbObserver(); }
  }
  function makePhotoBase() {
    if (photoThumbBase) { return photoThumbBase; }
    if (!img) { return null; }
    var c = document.createElement("canvas"); c.width = 96; c.height = 96;
    var g = c.getContext("2d", { willReadFrequently: true });
    var src = img.__rawCanvas || img;
    var sw = src.naturalWidth || src.width || 1, sh = src.naturalHeight || src.height || 1;
    var sc = Math.max(96 / sw, 96 / sh), dw = Math.round(sw * sc), dh = Math.round(sh * sc);
    try { g.drawImage(src, (96 - dw) / 2, (96 - dh) / 2, dw, dh); } catch (e) { return null; }
    photoThumbBase = g.getImageData(0, 0, 96, 96).data;
    return photoThumbBase;
  }
  function thumbGridKey(e) { return e.self ? ("s:" + e.lutId) : ("p:" + e.path); }
  function ensureThumbGrid(e) {
    var key = thumbGridKey(e);
    if (thumbGridCache[key]) { return Promise.resolve(thumbGridCache[key]); }
    if (thumbGridPending[key]) { return thumbGridPending[key]; }
    if (e.self) {
      var l = lutById(e.lutId);
      try { return Promise.resolve(l ? getGrid(l) : null); } catch (err) { return Promise.resolve(null); }
    }
    if (e.ext === ".look") { return Promise.resolve(null); }
    var p = window.FLLutLibrary.fetchLutGrid(e).then(function (g) {
      if (!g || !g.size || !g.data) { throw new Error("解析失败"); }
      if (!thumbGridCache[key]) {
        thumbGridCache[key] = g; thumbGridOrder.push(key);
        while (thumbGridOrder.length > 32) { var old = thumbGridOrder.shift(); delete thumbGridCache[old]; }
      }
      return g;
    }).catch(function () { return null; });
    thumbGridPending[key] = p;
    return p;
  }
  function mobileThumb(e, w) {
    var base = makePhotoBase();
    if (!base) { return Promise.resolve(null); }
    var size = w || 72;
    return ensureThumbGrid(e).then(function (g) {
      if (!g || !g.data || !window.FLLutTools) { return null; }
      var out = document.createElement("canvas"); out.width = size; out.height = size;
      var ox = out.getContext("2d"), im = ox.createImageData(size, size), c = [0, 0, 0];
      for (var y = 0; y < size; y++) {
        for (var x = 0; x < size; x++) {
          var s = (Math.round(y * 96 / size) * 96 + Math.round(x * 96 / size)) * 4;
          window.FLLutTools.tetraAt(g, base[s], base[s + 1], base[s + 2], c);
          var o = (y * size + x) * 4;
          im.data[o] = c[0]; im.data[o + 1] = c[1]; im.data[o + 2] = c[2]; im.data[o + 3] = 255;
        }
      }
      ox.putImageData(im, 0, 0);
      return out.toDataURL("image/jpeg", 0.72);
    }).catch(function () { return null; });
  }

  function mobilePreview(e, wMax) {
    var gp = geometryPreview(1280);
    var src = gp ? gp.canvas : (img && (img.__rawCanvas || img));
    if (!src) { return Promise.resolve(null); }
    var sw = src.naturalWidth || src.width || 1, sh = src.naturalHeight || src.height || 1;
    var W = Math.max(1, Math.round(Math.min(wMax || 640, sw)));
    var H = Math.max(1, Math.round(W * sh / sw));
    var out = document.createElement("canvas"); out.width = W; out.height = H;
    var ox = out.getContext("2d", { willReadFrequently: true });
    try { ox.drawImage(src, 0, 0, W, H); } catch (e0) { return Promise.resolve(null); }
    var d = ox.getImageData(0, 0, W, H), px = d.data;
    return ensureThumbGrid(e).then(function (g) {
      if (!g || !g.data || !window.FLLutTools) { return null; }
      var c = [0, 0, 0];
      for (var i = 0; i < px.length; i += 4) {
        window.FLLutTools.tetraAt(g, px[i], px[i + 1], px[i + 2], c);
        px[i] = c[0]; px[i + 1] = c[1]; px[i + 2] = c[2];
      }
      ox.putImageData(d, 0, 0);
      return out.toDataURL("image/jpeg", 0.82);
    }).catch(function () { return null; });
  }

  function paintPhotoThumb(e, cv) {    var base = makePhotoBase(); if (!base) { return false; }
    var key = thumbGridKey(e);
    if (!photoThumbCache[key]) {
      ensureThumbGrid(e).then(function (g) {
        if (!g || !g.data) { return; }
        if (photoThumbCache[key]) { return; }
        var out = document.createElement("canvas"); out.width = 96; out.height = 96;
        var ox = out.getContext("2d"), im = ox.createImageData(96, 96), c = [0, 0, 0];
        for (var i = 0; i < 96 * 96; i++) {
          var o4 = i * 4;
          window.FLLutTools.tetraAt(g, base[o4], base[o4 + 1], base[o4 + 2], c);
          im.data[o4] = c[0]; im.data[o4 + 1] = c[1]; im.data[o4 + 2] = c[2]; im.data[o4 + 3] = 255;
        }
        ox.putImageData(im, 0, 0);
        photoThumbCache[key] = out;
        thumbStats.totalDraw++;
        if (thumbVisibleKeys[key]) { thumbStats.visibleDraw++; } else { thumbStats.invisibleDraw++; }
        if (thumbEls[key]) {
          var g2 = thumbEls[key].getContext("2d");
          g2.clearRect(0, 0, 96, 96); g2.drawImage(out, 0, 0);
        }
      });
      return false;
    }
    var g3 = cv.getContext("2d");
    g3.clearRect(0, 0, 96, 96); g3.drawImage(photoThumbCache[key], 0, 0);
    return true;
  }
  // ★ R11-S7：胶片卡小样改成 IntersectionObserver 视口调度。
  //   只给当前可视区 + 上下 180px 缓冲的卡片排作图任务；216 支列表重建时不再先扫全部 rect。
  function ensureThumbObserver() {
    if (thumbObserver || typeof IntersectionObserver !== "function") { return; }
    var box = $("lutLib");
    if (!box) { return; }
    thumbObserver = new IntersectionObserver(function (entries) {
      for (var i = 0; i < entries.length; i++) {
        var k = entries[i].target.getAttribute("data-thumbkey");
        if (!k) { continue; }
        if (entries[i].isIntersecting) {
          thumbVisibleKeys[k] = 1;
          if (!photoThumbCache[k]) { enqueueThumb(k); }
        } else {
          delete thumbVisibleKeys[k];
        }
      }
    }, { root: box, rootMargin: "180px 0px 180px 0px", threshold: 0 });
  }
  function drainThumbQueue() {
    if (thumbDrainTimer) { return; }
    var myGen = thumbGen;
    function tick() {
      thumbDrainTimer = null;
      if (myGen !== thumbGen) { return; }
      var n = 0;
      while (thumbQueue.length && n < 3) {
        var k = thumbQueue.shift();
        delete thumbQueueSet[k];
        if (!thumbVisibleKeys[k]) { continue; }
        var e = thumbEntries[k];
        if (e && thumbEls[k] && !photoThumbCache[k]) { paintPhotoThumb(e, thumbEls[k]); n++; }
      }
      if (thumbQueue.length) { thumbDrainTimer = setTimeout(tick, 18); }
    }
    thumbDrainTimer = setTimeout(tick, 0);
  }
  function enqueueThumb(k) {
    if (!k || photoThumbCache[k] || thumbQueueSet[k]) { return; }
    thumbQueue.push(k); thumbQueueSet[k] = 1; thumbStats.queued++;
    drainThumbQueue();
  }
  function refreshThumbObserver() {
    var box = $("lutLib"); if (!box || !img) { return; }
    ensureThumbObserver();
    thumbVisibleKeys = {};
    if (!thumbObserver) {
      // 老浏览器兜底：只扫一次可视区，不逐帧轮询。
      var rr = box.getBoundingClientRect();
      var rows0 = box.querySelectorAll(".lut-item[data-thumbkey]");
      thumbStats.observed = rows0.length;
      for (var j = 0; j < rows0.length; j++) {
        var r0 = rows0[j].getBoundingClientRect();
        if (r0.bottom >= rr.top - 180 && r0.top <= rr.bottom + 180) { enqueueThumb(rows0[j].getAttribute("data-thumbkey")); }
      }
      return;
    }
    thumbObserver.disconnect();
    var nodes = box.querySelectorAll(".lut-thumb[data-thumbkey]");
    thumbStats.observed = nodes.length;
    for (var i = 0; i < nodes.length; i++) {
      var k = nodes[i].getAttribute("data-thumbkey");
      if (k) { thumbEls[k] = nodes[i]; }
      thumbObserver.observe(nodes[i]);
    }
  }
  function scheduleVisibleThumbs() { refreshThumbObserver(); }
  window.__flThumbRefresh = refreshThumbObserver;
  function makeThumb(e) {
    var key = e.self ? ("s:" + e.lutId) : ("p:" + e.path);
    thumbEntries[key] = e;
    if (thumbCache[key]) { thumbEls[key] = thumbCache[key]; return thumbCache[key]; }
    var cv = document.createElement("canvas");
    cv.width = 96; cv.height = 96; cv.className = "lut-thumb";
    cv.setAttribute("data-thumbkey", key);
    var c = cv.getContext("2d");
    var probes = e.p;
    if (!probes) {
      try {
        var l = e.self ? lutById(e.lutId) : null;
        probes = l ? window.FLLutTools.probeVector(getGrid(l)) : [[40, 40, 44], [90, 90, 94], [140, 140, 146], [200, 200, 204], [238, 238, 240], [210, 170, 140], [90, 150, 96], [80, 120, 190], [190, 80, 70]];
      } catch (err) { probes = [[40, 40, 44], [90, 90, 94], [140, 140, 146], [200, 200, 204], [238, 238, 240], [210, 170, 140], [90, 150, 96], [80, 120, 190], [190, 80, 70]]; }
    }
    for (var i = 0; i < 9; i++) {
      var p = probes[i] || [128, 128, 128];
      c.fillStyle = "rgb(" + Math.round(p[0]) + "," + Math.round(p[1]) + "," + Math.round(p[2]) + ")";
      c.fillRect((i % 3) * 32, Math.floor(i / 3) * 32, 32.6, 32.6);
    }
    thumbCache[key] = cv; thumbEls[key] = cv;
    if (photoThumbCache[key]) { c.clearRect(0, 0, 96, 96); c.drawImage(photoThumbCache[key], 0, 0); }
    return cv;
  }
  function renderLib() {
    var box = $("lutLib"); if (!box) { return; }
    var arr = libFiltered();
    box.innerHTML = "";
    if (!arr.length) {
      var empty = document.createElement("div");
      empty.className = "hint"; empty.textContent = "没有匹配的胶片，换个分类或关键词。";
      box.appendChild(empty);
    }
    arr.forEach(function (e) {
      var row = document.createElement("div");
      var isOn = e.self ? (activeA && activeA.id === e.lutId) : (activeA && activeA.id === "ps:" + e.path);
      row.className = "lut-item" + (isOn ? " active" : "");
      row.setAttribute("data-thumbkey", e.self ? ("s:" + e.lutId) : ("p:" + e.path));
      var meta = document.createElement("div"); meta.className = "lut-meta";
      var nm = document.createElement("div"); nm.className = "lut-name";
      nm.textContent = String(e.title || e.name).replace(" (by Adobe)", "");
      if (e.self) { var b0 = document.createElement("span"); b0.className = "lut-badge selfbadge"; b0.textContent = "自研"; nm.appendChild(document.createTextNode(" ")); nm.appendChild(b0); }
      var sub = document.createElement("div"); sub.className = "lut-sub"; sub.textContent = e.style || "";
      meta.appendChild(nm); meta.appendChild(sub);
      var right = document.createElement("div"); right.className = "lut-right";
      var fb = document.createElement("button");
      fb.className = "fav-btn" + (FAVS[favKey(e)] ? " faved" : "");
      fb.type = "button"; fb.textContent = "★"; fb.title = "收藏";
      fb.onclick = function (ev) {
        ev.stopPropagation();
        var k = favKey(e);
        if (FAVS[k]) { delete FAVS[k]; } else { FAVS[k] = 1; }
        saveFavs(); buildLibChips();
        fb.classList.toggle("faved");
      };
      right.appendChild(makeThumb(e));
      right.appendChild(fb);
      row.appendChild(meta); row.appendChild(right);
      row.onclick = function () { if (e.self) { selectA(lutById(e.lutId)); } else { loadLibEntry(e, row); } };
      box.appendChild(row);
    });
    if ($("catCur")) {
      var bTxt = "", fTxt = "";
      LIB_BRANDS.forEach(function (c) { if (c[0] === libFilter) { bTxt = c[1]; } });
      LIB_FAMS.forEach(function (c) { if (c[0] === libFam) { fTxt = c[1]; } });
      $("catCur").textContent = (libFilter === "all" ? "" : bTxt) + (libFam === "all" ? "" : (bTxt ? " · " : "") + fTxt);
    }
    if ($("libStat")) { $("libStat").textContent = arr.length + " / " + (selfEntries().length + sourceList().length) + " 支"; }
    if ($("libCount")) { $("libCount").textContent = (selfEntries().length + sourceList().length) + " 支"; }
    if ($("easyLibN")) { $("easyLibN").textContent = String(easyLibCount() || 216); }
    if ($("libCurated")) { $("libCurated").textContent = (curatedOn() && !libAll) ? ("精选 " + window.FLCuratedLuts.length) : "全集"; }
    if (img) { scheduleVisibleThumbs(); }
  }  function loadLibOnce() {
    if (libLoaded || libLoading) { return; }
    libLoading = true;
    fetch("./api/luts").then(function (r) { return r.json(); }).then(function (j) {
      libLuts = (j && j.luts) || [];
      libLoaded = true; libLoading = false;
      if ($("libCount")) { $("libCount").textContent = libLuts.length + " 支"; }
      if ($("easyLibN")) { $("easyLibN").textContent = String(easyLibCount() || 216); }
      buildLibChips(); renderLib();   // ★ 指纹索引由 lut_index.js 预生成（696 条），不再逐支读盘
    }).catch(function () {
      libLoading = false;
      // ★ R12-M1 离线包优先：206 支精选的完整 17³ 网格已内嵌在 luts_bundle.js
      if (window.FLLutLibrary && window.FLLutLibrary.hasBundle() && window.FLCuratedLuts && window.FLCuratedLuts.length) {
        libLuts = window.FLCuratedLuts.slice();
        libLoaded = true;
        if ($("libCount")) { $("libCount").textContent = libLuts.length + " 支（离线包）"; }
        if ($("easyLibN")) { $("easyLibN").textContent = String(easyLibCount() || 216); }
        if ($("libOnline")) { $("libOnline").textContent = "离线胶片包已启用（206 精选 + 10 自研，无后端服务）"; $("libOnline").style.display = "block"; }
        buildLibChips(); renderLib();
        return;
      }
      // ★ R11-S4 离线兜底：不依赖 /api/luts，直接用静态预打包 lut_index.js 建索引
      var staticIdx = window.FLLutIndex || [];
      if (staticIdx.length) {
        libLuts = staticIdx.map(function (e) {
          var f = e.path ? e.path.split("/").pop() : (e.n + ".cube");
          return { name: e.n || f.replace(/\.[^.]+$/, ""), file: f, path: e.path || f, ext: (f.match(/\.[^.]+$/) || [".cube"])[0].toLowerCase(), size: e.size || 0 };
        });
        libLoaded = true;
        if ($("libCount")) { $("libCount").textContent = libLuts.length + " 支（离线索引）"; }
        if ($("easyLibN")) { $("easyLibN").textContent = String(easyLibCount() || 216); }
        if ($("libOnline")) { $("libOnline").textContent = "离线索引已启用（不依赖本地服务）"; $("libOnline").style.display = "block"; }
        buildLibChips(); renderLib();
        return;
      }
      if ($("libOnline")) { $("libOnline").style.display = "block"; }
      if ($("libCount")) { $("libCount").textContent = "离线"; }
    });
  }
  function loadLibEntry(e, row) {
    if (!e || e.ext === ".look") { return Promise.resolve(null); }
    if ($("telRight")) { $("telRight").textContent = "读取 " + e.name + " …"; }
    return window.FLLutLibrary.fetchLutGrid(e).then(function (g) {
      if (!g || !g.size || !g.data) { throw new Error("解析失败"); }
      var id = "ps:" + e.path;
      var item = null;
      for (var i = 0; i < luts.length; i++) { if (luts[i].id === id) { item = luts[i]; } }
      if (!item) { item = { id: id, name: e.name, tag: e.ext.toUpperCase() + " · " + g.size + "³", grid: g, path: e.path }; luts.unshift(item); }
      libImported[e.path] = true;
      selectA(item); renderLib();
      if ($("telRight")) { $("telRight").textContent = "已加载 " + e.name + " · " + g.size + "³ · " + e.ext.toUpperCase(); }
      return item;
    }).catch(function (err) {
      if ($("telRight")) { $("telRight").textContent = "读取失败：" + e.name + " · " + err.message; }
      return null;
    });
  }
  // 703 支指纹索引（参考图 TOP3 用；只在需要时逐支读盘并缓存）
  function buildLibVectors() {
    if (libVecEntries || libVecLoading || !libLuts.length) { return; }
    libVecLoading = true; libVecEntries = [];
    var i = 0, done = 0, active = 0;
    function pull() {
      if (i >= libLuts.length) { if (active === 0) { libVecLoading = false; } return; }
      var e = libLuts[i++];
      if (e.ext === ".look") { pull(); return; }
      active++;
      window.FLLutLibrary.fetchLutGrid(e).then(function (g) {
        if (g && g.data && g.size) { libVecEntries.push({ n: e.name, p: window.FLLutTools.probeVector(g), path: e.path }); }
      }).catch(function () {}).then(function () {
        active--; done++;
        if (done % 120 === 0 && $("telRight")) { $("telRight").textContent = "库指纹索引 " + done + " / " + libLuts.length; }
        if (i < libLuts.length) { pull(); } else if (active === 0) { libVecLoading = false; if ($("telRight") && $("libStat")) { $("libStat").textContent += " · 索引 " + libVecEntries.length; } }
      });
    }
    for (var k = 0; k < 6; k++) { pull(); }
  }
  // ---------------- LUT 列表 ----------------
  function bindLibUI() {
    var si = $("lutSearch"), sc = $("lutClear");
    if (si) {
      si.addEventListener("input", function () {
        libQuery = this.value || "";
        if (sc) { sc.classList.toggle("show", !!libQuery); }
        renderLib();
      });
    }
    if (sc) {
      sc.onclick = function () { if (si) { si.value = ""; } libQuery = ""; sc.classList.remove("show"); si && si.focus(); renderLib(); };
    }
    if ($("libVariants")) {
      $("libVariants").onchange = function () { libAll = !!this.checked; buildLibChips(); renderLib(); };
    }
    if ($("catFold")) {
      $("catFold").onclick = function () {
        catFolded = !catFolded;
        ["catBarBrand", "catBarStyle"].forEach(function (id) { var b = $(id); if (b) { b.style.display = catFolded ? "none" : ""; } });
        this.textContent = "分类筛选 " + (catFolded ? "▸" : "▾");
      };
    }
    buildLibChips(); renderLib();
    var lll = $("lutLib");
    if (lll) { lll.addEventListener("scroll", function () { if (img) { scheduleVisibleThumbs(); } }, { passive: true }); }
    window.addEventListener("scroll", function () { if (img) { scheduleVisibleThumbs(); } }, { passive: true });
  }
  function renderLutUI() {
    var box = $("lutList"), selB = $("selLutB");
    box.innerHTML = ""; selB.innerHTML = "";
    luts.forEach(function (l) {
      var d = document.createElement("div");
      d.className = "lut-card" + (activeA && activeA.id === l.id ? " on" : "");
      d.innerHTML = "<b>" + l.name + "</b><small>" + l.tag + "</small>";
      d.onclick = function () { selectA(l); };
      box.appendChild(d);
      var op = document.createElement("option");
      op.value = l.id; op.textContent = l.name;
      if (activeB && activeB.id === l.id) { op.selected = true; }
      selB.appendChild(op);
    });
    renderLib();
  }

  function selectA(l) {
    activeA = l;
    if (l) { var st = getStrip(l); eng.setLutStrip(1, st.size, st.strip); }
    else { eng.setLutStrip(1, 2, null); }
    renderLutUI(); draw();
    if (typeof histCommit === "function") { histCommit(); }
    if (typeof scheduleVisibleThumbs === "function") { scheduleVisibleThumbs(); }
  }
  function selectB(l) {
    activeB = l;
    if (l) { var st = getStrip(l); eng.setLutStrip(2, st.size, st.strip); }
    else { eng.setLutStrip(2, 2, null); }
    draw();
  }

  // ---------------- ★ R11-S3 蒙版编辑器（状态/指针链在 mask-editor.js） ----------------
  var maskCtl = window.FLMaskEditor ? FLMaskEditor.createController({
    canvas: canvas,
    getImg: function () { return img; },
    draw: function () { draw(); },
    schedDraw: function () { schedDraw(); },
    markDirty: function (k) { if (window.FLAppState) { FLAppState.markDirty(k || "mask"); } },
    onDraft: function () { if (window.FLAppState) { FLAppState.markDirty("maskDraft"); } },
    tel: function (txt) { $("telRight").textContent = txt; }
  }) : null;
  function clearMaskBake() { if (maskCtl) { maskCtl.clearBake(); } }
  function maskItems() { return maskCtl ? maskCtl.items() : []; }
  function maskBakeCache() { return maskCtl ? maskCtl.getBake() : null; }
  // ---------------- 参数读写 ----------------
  var SLIDERS = ["strength", "lutOpacity", "exposure", "fade", "toeAmt", "toeB", "hiDesat", "colorChrome",
    "vibrance", "contrast", "clarity", "halation", "haloEdge", "diffusion", "grain", "vignette",
    "leak", "dust", "chromatic", "dualMix",
    "temp", "tint", "highlight", "shadow", "white", "black", "saturation",
    "sharpAmt", "sharpRadius", "sharpMask", "nrLuma", "nrChroma",
    "grainScale", "vigRadius", "vigRound", "vigFeather", "halRadius", "bwGrade",
    "halThr", "halHue", "emulsionSoft", "splitAmt", "shdCR", "shdBY", "hiCR", "hiBY",
    "camRH", "camRS", "camGH", "camGS", "camBH", "camBS", "shTint"];

  // ★ R10-S1：全局精修状态（极简/专业共用同一份 JS 状态，切模式不丢参数）
  var HSL_NAMES = ["红", "橙", "黄", "绿", "青", "蓝", "紫", "品红"];
  var hslState = [], i0;
  for (i0 = 0; i0 < 8; i0++) { hslState.push({ h: 0, s: 0, l: 0 }); }
  var whState = { sh: { h: 0, s: 0, l: 0 }, mid: { h: 0, s: 0, l: 0 }, hi: { h: 0, s: 0, l: 0 }, bal: 0 };
  var curveState = { p: { hi: 0, li: 0, da: 0, sh: 0 }, rgb: [[0, 0], [1, 1]], r: null, g: null, b: null };
  var curveCh = "rgb", curveDrag = -1, r10Dirty = false;
  var curveSel = -1, curveUndo = [];

  var drawPending = false;
  function schedDraw() {
    // ★ R10-S1fix2 坑：原实现纯靠 requestAnimationFrame，窗口不在前台（或 headless 截图）
    //   时 RAF 可能一直不触发，r10Dirty 卡在 true，之后所有滑杆/蒙版改动静默不刷新。
    //   改成 rAF + setTimeout 双保险，任一先到就画。
    if (!img) { return; }
    if (r10Dirty) { drawPending = true; return; }   // 合并同类改动的同时也别丢掉「松手细烘」那次
    r10Dirty = true;
    var done = false;
    function fire() {
      if (done) { return; }
      done = true; r10Dirty = false; draw();
      if (drawPending) { drawPending = false; schedDraw(); }
    }
    if (window.requestAnimationFrame) { requestAnimationFrame(fire); }
    setTimeout(fire, 20);
  }

  function hslRow(i) {
    var e = hslState[i];
    var d = document.createElement("div");
    d.className = "hsl-band";
    d.innerHTML = '<div class="nm"><span>' + HSL_NAMES[i] + '</span><b id="hv' + i + '"></b></div>' +
      '<div class="tri"><span>色</span><input id="hslH' + i + '" type="range" min="-100" max="100" value="' + e.h + '" data-i="' + i + '" data-k="h"><em id="he' + i + '">' + e.h + '</em></div>' +
      '<div class="tri"><span>饱</span><input id="hslS' + i + '" type="range" min="-100" max="100" value="' + e.s + '" data-i="' + i + '" data-k="s"><em id="hs' + i + '">' + e.s + '</em></div>' +
      '<div class="tri"><span>明</span><input id="hslL' + i + '" type="range" min="-100" max="100" value="' + e.l + '" data-i="' + i + '" data-k="l"><em id="hl' + i + '">' + e.l + '</em></div>';
    return d;
  }

  // ★ 三向色轮：Canvas 圆盘（角度=色相，半径=饱和度），双击复位
  var WH_ZONES = [["sh", "阴影"], ["mid", "中间调"], ["hi", "高光"]];
  function hsv2rgb(h, s, v) {
    h = ((h % 360) + 360) % 360 / 60;
    var c = v * s, x = c * (1 - Math.abs((h % 2) - 1)), m = v - c;
    var r = 0, g = 0, b = 0;
    if (h < 1) { r = c; g = x; } else if (h < 2) { r = x; g = c; }
    else if (h < 3) { g = c; b = x; } else if (h < 4) { g = x; b = c; }
    else if (h < 5) { r = x; b = c; } else { r = c; b = x; }
    return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
  }
  function whBlock(key, name) {
    var e = whState[key];
    var d = document.createElement("div");
    d.className = "wheel";
    var cv = document.createElement("canvas");
    cv.width = 160; cv.height = 160; cv.dataset.w = key;
    var cap = document.createElement("div");
    cap.className = "cap"; cap.id = "wn" + key; cap.textContent = name;
    var br = document.createElement("input");
    br.type = "range"; br.min = -100; br.max = 100; br.value = e.l; br.id = "wl" + key;
    br.style.width = "84px"; br.dataset.wl = key;
    var lab = document.createElement("div");
    lab.className = "cap"; lab.id = "wel" + key; lab.textContent = "亮度 " + e.l;
    d.appendChild(cv); d.appendChild(cap); d.appendChild(lab); d.appendChild(br);
    return d;
  }
  function drawWheel(cv, key) {
    if (!cv || !cv.getContext) { return; }
    var c = cv.getContext("2d"), R = cv.width / 2, e = whState[key];
    c.clearRect(0, 0, cv.width, cv.height);
    var r0 = R - 16, a;
    for (a = 0; a < 360; a += 3) {
      var rgb = hsv2rgb(a, 1, 1);
      c.beginPath();
      c.strokeStyle = "rgb(" + rgb[0] + "," + rgb[1] + "," + rgb[2] + ")";
      c.lineWidth = 14;
      c.arc(R, R, r0 + 7, (a - 1) * Math.PI / 180, (a + 3.4) * Math.PI / 180);
      c.stroke();
    }
    // 内盘：淡淡的方向提示
    c.beginPath(); c.arc(R, R, r0 - 2, 0, Math.PI * 2);
    c.fillStyle = "rgba(255,255,255,.035)"; c.fill();
    c.strokeStyle = "rgba(235,220,200,.18)"; c.lineWidth = 1; c.stroke();
    // 当前值标记：位置=色相+饱和度
    var ang = e.h * Math.PI / 180, rr = (Math.min(100, Math.max(0, e.s)) / 100) * (r0 - 2);
    var mx = R + Math.cos(ang) * rr, my = R + Math.sin(ang) * rr;
    c.beginPath(); c.arc(mx, my, 5, 0, Math.PI * 2);
    c.fillStyle = "#fff"; c.fill();
    c.strokeStyle = "rgba(0,0,0,.55)"; c.stroke();
  }
  function drawAllWheels() {
    WH_ZONES.forEach(function (z) { drawWheel($("whRows") && $("whRows").querySelector('canvas[data-w="' + z[0] + '"]'), z[0]); });
  }
  function wheelSet(cv, ev) {
    var key = cv.dataset.w, c = cv.getBoundingClientRect(), R = c.width / 2;
    var x = ev.clientX - c.left - R, y = ev.clientY - c.top - R;
    var dist = Math.sqrt(x * x + y * y);
    var ang = Math.atan2(y, x) * 180 / Math.PI; if (ang < 0) { ang += 360; }
    var s = Math.min(100, Math.round((dist / (R - 16)) * 100));
    whState[key].h = Math.round(ang);
    whState[key].s = Math.max(0, s);   // ★ 直接同时改色相与饱和度，不再有「s=0 拖色相没反应」
    drawWheel(cv, key); syncR10Labels(); schedDraw();
  }
  function syncR10Labels() {
    var i;
    for (i = 0; i < 8; i++) {
      var e = hslState[i], b = $("hv" + i);
      if (b) { b.textContent = e.h + " / " + e.s + " / " + e.l; }
      var he = $("he" + i), hs = $("hs" + i), hl = $("hl" + i);
      if (he) { he.textContent = e.h; hs.textContent = e.s; hl.textContent = e.l; }
    }
    ["sh", "mid", "hi"].forEach(function (k) {
      var w = whState[k], b = $("wn" + k);
      var nm = { sh: "阴影", mid: "中间调", hi: "高光" }[k];
      if (b) { b.textContent = nm + " · " + w.h + "° / " + w.s; }
      var l1 = $("wel" + k), lb = $("wl" + k);
      if (l1) { l1.textContent = "亮度 " + w.l; }
      if (lb && document.activeElement !== lb) { lb.value = w.l; }
    });
    drawAllWheels();
  }

  function buildWheels() {
    var wr = $("whRows"); if (!wr) { return; }
    wr.innerHTML = "";
    WH_ZONES.forEach(function (z) { wr.appendChild(whBlock(z[0], z[1])); });
    drawAllWheels();
  }
  function bindWheels() {
    var wr = $("whRows"); if (!wr) { return; }
    var drag = null;
    wr.onpointerdown = function (ev) {
      var t = ev.target;
      if (!t || !t.dataset || !t.dataset.w) { return; }
      drag = t; wheelSet(t, ev);
      if (wr.setPointerCapture) { try { wr.setPointerCapture(ev.pointerId); } catch (e) {} }
    };
    wr.onpointermove = function (ev) { if (drag) { wheelSet(drag, ev); } };
    wr.onpointerup = function () { drag = null; };
    wr.onpointercancel = function () { drag = null; };
    wr.ondblclick = function (ev) {
      var t = ev.target;
      if (t && t.dataset && t.dataset.w) {
        whState[t.dataset.w] = { h: 0, s: 0, l: 0 };
        drawWheel(t, t.dataset.w); syncR10Labels(); schedDraw();
      }
    };
    wr.oninput = function (ev) {
      var t = ev.target;
      if (t && t.dataset && t.dataset.wl) {
        whState[t.dataset.wl].l = Number(t.value) || 0;
        syncR10Labels(); schedDraw();
      }
    };
  }
  // HSL：8 色相彩色胶囊，点谁只出谁（可切全部展开）
  var HSL_COLORS = ["#ff4d4d", "#ff9a3d", "#ffe14d", "#7bd66a", "#4ddcd6", "#4d8cff", "#a06bff", "#ff5cc0"];
  var hslSel = 0;
  function buildHslPills() {
    var p = $("hslPills"); if (!p) { return; }
    p.innerHTML = "";
    for (var i = 0; i < 8; i++) {
      var b = document.createElement("span");
      b.className = "hp" + (hslSel === i ? " on" : "");
      b.style.background = HSL_COLORS[i];
      b.textContent = HSL_NAMES[i];
      b.dataset.hp = i;
      b.onclick = function () {
        hslSel = +this.dataset.hp;
        buildHslPills(); refreshHslVis();
      };
      p.appendChild(b);
    }
  }
  function refreshHslVis() {
    var rows = $("hslRows"); if (!rows) { return; }
    var all = $("hslAll") && $("hslAll").checked;
    for (var i = 0; i < rows.children.length; i++) {
      rows.children[i].classList.toggle("hide", !(all || i === hslSel));
    }
  }
  function buildR10UI() {
    var rows = $("hslRows"), i;
    for (i = 0; i < 8; i++) { rows.appendChild(hslRow(i)); }
    rows.addEventListener("input", function (ev) {
      var t = ev.target;
      if (t.dataset && t.dataset.i !== undefined) {
        hslState[+t.dataset.i][t.dataset.k] = Number(t.value) || 0;
        syncR10Labels(); schedDraw();
      }
    });
    buildWheels();
    bindWheels();
    if ($("whBal")) {
      $("whBal").addEventListener("input", function () {
        whState.bal = Number($("whBal").value) || 0;
        if ($("vWhBal")) { $("vWhBal").textContent = whState.bal; }
        schedDraw();
      });
    }
    buildHslPills();
    refreshHslVis();
    if ($("hslAll")) { $("hslAll").onchange = function () { refreshHslVis(); }; }
    ["curHi", "curLi", "curDa", "curSh"].forEach(function (id) {
      $(id).addEventListener("input", function () {
        var key = { curHi: "hi", curLi: "li", curDa: "da", curSh: "sh" }[id];
        curveState.p[key] = Number($(id).value) || 0;
        $("vCur" + key.charAt(0).toUpperCase() + key.slice(1)).textContent = curveState.p[key];
        touchCurve();
        drawCurvePad(); schedDraw();
      });
      $(id).addEventListener("change", function () { histCommit(); });
    });
    $("selCurCh").addEventListener("change", function () {
      curveCh = $("selCurCh").value; curveSel = -1; drawCurvePad();
    });
    $("btnCurReset").onclick = function () {
      pushCurveUndo();
      if (curveCh === "rgb") { curveState.rgb = [[0, 0], [1, 1]]; } else { curveState[curveCh] = null; }
      curveSel = -1;
      touchCurve(); drawCurvePad(); schedDraw(); histCommit();
    };
    $("dehaze").addEventListener("input", function () {
      $("vDeh").textContent = $("dehaze").value; schedDraw();
    });
    bindCurvePad();
    syncR10Labels();
    drawCurvePad();
  }

  // ---- 曲线画板：x=输入 0..1，y=输出 0..1；点空白加点、拖动移动、右键删点 ----
  function pointsOf(ch) {
    var arr = ch === "rgb" ? curveState.rgb : curveState[ch];
    // ★ R11-S9：只读绘制不能把默认 [[0,0],[1,1]] 写回 curveState.r/g/b；
    //   否则切通道只是看一眼，r10Opts 的 anyC 就被污染成“有曲线”。
    if (!arr) { return [[0, 0], [1, 1]]; }
    return arr;
  }
  function touchCurve() {
    // ★ R11-S9：曲线画布是 pointer 事件，不走 input/change 的自动标脏；
    //   不显式 markDirty 时 draw() 会一直读旧缓存，图像和橙点各走各的。
    if (window.FLAppState) { FLAppState.markDirty("curve"); }
  }
  function fitCurvePad() {
    // ★ R11-S9：Canvas CSS 宽 100%，但旧 backing 固定 240×150；高分屏下 1 CSS px
    //   只有 1 backing px，边缘端点和细曲线都糊、命中半径也被压缩。
    //   这里按 clientWidth 固定 16:10 纵横比，并按 devicePixelRatio 提升 backing。
    var cv = $("curvePad");
    if (!cv) { return; }
    var cssW = cv.clientWidth || 0;
    if (cssW < 40) { cv.__padDpr = cv.__padDpr || 1; return; }
    cssW = Math.round(cssW);
    var cssH = cv.closest && cv.closest(".flm-inline-aside") ? 200 : Math.round(cssW * 0.625);
    var dpr = Math.max(1, Math.min(3, Number(window.devicePixelRatio) || 1));
    var bw = Math.round(cssW * dpr), bh = Math.round(cssH * dpr);
    if (cv.width !== bw || cv.height !== bh) { cv.width = bw; cv.height = bh; }
    cv.style.height = cssH + "px";
    cv.__padDpr = dpr;
  }
  function padRect() {
    var cv = $("curvePad");
    var s = cv.__padDpr || 1, w = cv.width, h = cv.height;
    return { cv: cv, s: s, L: 14 * s, T: 10 * s, R: w - 8 * s, B: h - 16 * s, W: w - 22 * s, H: h - 26 * s };
  }
  function padToPx(x, y, r) { return [r.L + x * r.W, r.B - y * r.H]; }
  function pxToPad(px, py, r) { return [(px - r.L) / r.W, (r.B - py) / r.H]; }

  function drawCurvePad() {
    var cv = $("curvePad");
    if (!cv || !cv.getContext) { return; }
    fitCurvePad();
    var r = padRect(), ctx = cv.getContext("2d"), s = r.s;
    ctx.clearRect(0, 0, cv.width, cv.height);
    if (lumBins) {
      var hmax = 1, i0;
      for (i0 = 0; i0 < 256; i0++) { if (lumBins[i0] > hmax) { hmax = lumBins[i0]; } }
      var lg = ctx.createLinearGradient(0, r.B, 0, r.T);
      lg.addColorStop(0, "rgba(216,155,82,.20)");
      lg.addColorStop(1, "rgba(216,155,82,.02)");
      ctx.fillStyle = lg;
      ctx.beginPath();
      ctx.moveTo(r.L, r.B);
      for (i0 = 0; i0 < 256; i0++) {
        var hx = r.L + r.W * (i0 / 255);
        var hy = r.B - r.H * Math.pow(lumBins[i0] / hmax, 0.42) * 0.92;
        ctx.lineTo(hx, hy);
      }
      ctx.lineTo(r.R, r.B);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = "rgba(216,155,82,.24)";
      ctx.lineWidth = 1 * s;
      ctx.stroke();
    }
    ctx.strokeStyle = "rgba(235,220,200,.14)";
    ctx.lineWidth = 1 * s;
    var i;
    for (i = 0; i <= 4; i++) {
      var x = r.L + r.W * i / 4, y = r.B - r.H * i / 4;
      ctx.beginPath(); ctx.moveTo(x, r.B); ctx.lineTo(x, r.T); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(r.L, y); ctx.lineTo(r.R, y); ctx.stroke();
    }
    ctx.strokeStyle = "rgba(235,220,200,.35)";
    ctx.beginPath(); ctx.moveTo(r.L, r.B); ctx.lineTo(r.R, r.T); ctx.stroke();

    // ★ R11-S9：主曲线严格画“当前通道自身控制点的 monotoneSpline”，
    //   橙色点必须 100% 落在线上；4 区 / RGB 总曲线只作虚线参考，不再冒充主曲线。
    var FCT = window.FLCurveTools;
    var ptsMain = pointsOf(curveCh);
    var arrMain = FCT.monotoneSpline(ptsMain);
    var pOn = curveState.p.hi || curveState.p.li || curveState.p.da || curveState.p.sh;
    var needRef = (curveCh !== "rgb") || pOn;
    if (needRef) {
      var TR = FCT.buildCurveTables({ curves: { p: curveState.p, rgb: curveState.rgb, r: null, g: null, b: null } });
      ctx.save();
      ctx.setLineDash([4 * s, 4 * s]);
      ctx.strokeStyle = "rgba(235,220,200,.30)";
      ctx.lineWidth = 1 * s;
      ctx.beginPath();
      for (i = 0; i < 256; i++) {
        var rp = padToPx(i / 255, TR.r[i] / 255, r);
        if (i === 0) { ctx.moveTo(rp[0], rp[1]); } else { ctx.lineTo(rp[0], rp[1]); }
      }
      ctx.stroke();
      ctx.restore();
    }

    ctx.strokeStyle = curveCh === "r" ? "#ff6b5a" : curveCh === "g" ? "#7ae27f" : curveCh === "b" ? "#78a6ff" : "#f0e6d2";
    ctx.lineWidth = 1.6 * s;
    ctx.beginPath();
    for (i = 0; i < 256; i++) {
      var px = padToPx(i / 255, arrMain[i], r);
      if (i === 0) { ctx.moveTo(px[0], px[1]); } else { ctx.lineTo(px[0], px[1]); }
    }
    ctx.stroke();
    for (i = 0; i < ptsMain.length; i++) {
      var pp = padToPx(ptsMain[i][0], ptsMain[i][1], r);
      ctx.fillStyle = "#d89b52";
      ctx.beginPath(); ctx.arc(pp[0], pp[1], 3.6 * s, 0, Math.PI * 2); ctx.fill();
      if (i === curveSel) {
        ctx.strokeStyle = "#f4d3a1";
        ctx.lineWidth = 2 * s;
        ctx.beginPath(); ctx.arc(pp[0], pp[1], 7.2 * s, 0, Math.PI * 2); ctx.stroke();
      }
    }
    ctx.fillStyle = "rgba(235,220,200,.55)";
    ctx.font = (10 * s) + "px monospace";
    ctx.fillText((pOn ? "4 区曲率已启用" : "4 区 0") + " · " + curveCh.toUpperCase(), r.L + 2 * s, cv.height - 4 * s);
  }

  function curveSnap() {
    return { ch: curveCh, p: { hi: curveState.p.hi, li: curveState.p.li, da: curveState.p.da, sh: curveState.p.sh },
      rgb: curveState.rgb.map(function (q) { return [q[0], q[1]]; }),
      r: curveState.r ? curveState.r.map(function (q) { return [q[0], q[1]]; }) : null,
      g: curveState.g ? curveState.g.map(function (q) { return [q[0], q[1]]; }) : null,
      b: curveState.b ? curveState.b.map(function (q) { return [q[0], q[1]]; }) : null };
  }
  function pushCurveUndo() {
    curveUndo.push(curveSnap());
    if (curveUndo.length > 24) { curveUndo.shift(); }
  }
  function restoreCurveSnap(s) {
    if (!s) { return; }
    curveState.p = { hi: s.p.hi, li: s.p.li, da: s.p.da, sh: s.p.sh };
    curveState.rgb = s.rgb; curveState.r = s.r; curveState.g = s.g; curveState.b = s.b;
    curveCh = s.ch || "rgb"; curveSel = -1;
    if ($("selCurCh")) { $("selCurCh").value = curveCh; }
    touchCurve(); drawCurvePad(); schedDraw(); histCommit();
  }
  function curveEdit(action) {
    var pts = pointsOf(curveCh);
    if (action === "delete") {
      if (curveSel <= 0 || curveSel >= pts.length - 1) { return { ok: false, reason: "只有中间锚点可删" }; }
      pushCurveUndo(); pts.splice(curveSel, 1); curveSel = -1;
      touchCurve(); drawCurvePad(); schedDraw(); histCommit();
      return { ok: true, points: pts.length };
    }
    if (action === "undo") {
      if (!curveUndo.length) { return { ok: false, reason: "没有可撤销的点" }; }
      restoreCurveSnap(curveUndo.pop());
      return { ok: true, points: pointsOf(curveCh).length };
    }
    if (action === "zero") {
      pushCurveUndo();
      if (curveCh === "rgb") { curveState.rgb = [[0, 0], [1, 1]]; } else { curveState[curveCh] = null; }
      curveSel = -1; touchCurve(); drawCurvePad(); schedDraw(); histCommit();
      return { ok: true };
    }
    return { ok: false, reason: "未知曲线动作" };
  }
  function bindCurvePad() {
    var cv = $("curvePad");
    if (!cv) { return; }
    var curveDirty = false;
    function ensureCurve(ch) {
      if (ch === "rgb") {
        if (!curveState.rgb) { curveState.rgb = [[0, 0], [1, 1]]; }
        return curveState.rgb;
      }
      if (!curveState[ch] || !curveState[ch].length) { curveState[ch] = [[0, 0], [1, 1]]; }
      return curveState[ch];
    }
    function hit(ev, make) {
      var rc = cv.getBoundingClientRect(), r = padRect();
      var px = (ev.clientX - rc.left) * (cv.width / rc.width);
      var py = (ev.clientY - rc.top) * (cv.height / rc.height);
      var pts = make ? ensureCurve(curveCh) : pointsOf(curveCh), best = -1, bd = 26 * (r.s || 1);
      for (var i = 0; i < pts.length; i++) {
        var q = padToPx(pts[i][0], pts[i][1], r);
        var d = Math.hypot(q[0] - px, q[1] - py);
        if (d < bd) { bd = d; best = i; }
      }
      return { px: px, py: py, pts: pts, idx: best, r: r };
    }
    function place(px, py, r) {
      var x = Math.min(1, Math.max(0, (px - r.L) / r.W));
      var y = Math.min(1, Math.max(0, (r.B - py) / r.H));
      return [x, y];
    }
    cv.addEventListener("contextmenu", function (ev) {
      ev.preventDefault();
      var h = hit(ev);
      if (h.idx > 0 && h.idx < h.pts.length - 1) {
        pushCurveUndo();
        h.pts.splice(h.idx, 1);
        curveSel = -1;
        touchCurve(); drawCurvePad(); schedDraw(); histCommit();
      }
    });
    cv.addEventListener("pointerdown", function (ev) {
      if (ev.button === 2) { return; }
      var h = hit(ev, true);
      if (h.idx >= 0) { curveSel = h.idx; pushCurveUndo(); curveDrag = h.idx; }
      else {
        var xy = place(h.px, h.py, h.r);
        pushCurveUndo();
        h.pts.push(xy);
        h.pts.sort(function (a, b) { return a[0] - b[0]; });
        curveDrag = h.pts.indexOf(xy);
        curveSel = curveDrag;
      }
      curveDirty = true;
      cv.setPointerCapture(ev.pointerId);
      touchCurve(); drawCurvePad(); schedDraw();
    });
    cv.addEventListener("pointermove", function (ev) {
      if (curveDrag < 0) { return; }
      var h = hit(ev), pts = h.pts, xy = place(h.px, h.py, h.r);
      // ★ R11-S9：首尾端点不再锁死在 0 / 1，允许在 [0, nextX-0.02] /
      //   [prevX+0.02, 1] 内水平拖动黑场 / 白场；竖直方向照常抬黑压白。
      if (curveDrag === 0) {
        xy[0] = Math.max(0, Math.min(pts[1][0] - 0.02, xy[0]));
      } else if (curveDrag === pts.length - 1) {
        xy[0] = Math.min(1, Math.max(pts[pts.length - 2][0] + 0.02, xy[0]));
      } else {
        xy[0] = Math.min(pts[curveDrag + 1][0] - 0.02, Math.max(pts[curveDrag - 1][0] + 0.02, xy[0]));
      }
      pts[curveDrag] = xy;
      curveDirty = true;
      touchCurve(); drawCurvePad(); schedDraw();
    });
    cv.addEventListener("pointerup", function () {
      curveDrag = -1;
      if (curveDirty) { curveDirty = false; histCommit(); }
    });
    cv.addEventListener("pointercancel", function () {
      curveDrag = -1;
      if (curveDirty) { curveDirty = false; histCommit(); }
    });
    window.addEventListener("resize", function () { drawCurvePad(); });
  }

  function r10Opts() {
    var anyH = false, i;
    for (i = 0; i < 8; i++) { if (hslState[i].h || hslState[i].s || hslState[i].l) { anyH = true; } }
    var anyW = whState.bal || whState.sh.h || whState.sh.s || whState.sh.l ||
      whState.mid.h || whState.mid.s || whState.mid.l || whState.hi.h || whState.hi.s || whState.hi.l;
    function movedPoints(pts) {
      if (!pts || !pts.length) { return false; }
      if (pts.length !== 2) { return true; }
      return pts[0][0] !== 0 || pts[0][1] !== 0 ||
        pts[pts.length - 1][0] !== 1 || pts[pts.length - 1][1] !== 1;
    }
    var anyC = curveState.p.hi || curveState.p.li || curveState.p.da || curveState.p.sh ||
      movedPoints(curveState.rgb) || movedPoints(curveState.r) ||
      movedPoints(curveState.g) || movedPoints(curveState.b);
    var curveOn = !secOff("secCurve");
    return {
      dehaze: Number($("dehaze").value) || 0,
      masks: maskCtl ? maskCtl.getMasks() : null,
      maskDraft: maskCtl ? maskCtl.isDraft() : false,
      hsl: anyH ? hslState.map(function (e) { return { h: e.h, s: e.s, l: e.l }; }) : null,
      wheels: anyW ? {
        sh: { h: whState.sh.h, s: whState.sh.s, l: whState.sh.l },
        mid: { h: whState.mid.h, s: whState.mid.s, l: whState.mid.l },
        hi: { h: whState.hi.h, s: whState.hi.s, l: whState.hi.l },
        bal: whState.bal
      } : null,
      curves: (curveOn && anyC) ? {
        p: { hi: curveState.p.hi, li: curveState.p.li, da: curveState.p.da, sh: curveState.p.sh },
        rgb: curveState.rgb, r: curveState.r, g: curveState.g, b: curveState.b
      } : null
    };
  }

  function applyR10(o) {
    var i;
    var hs = o.hsl;
    for (i = 0; i < 8; i++) {
      var e = (hs && hs[i]) || {};
      hslState[i] = { h: Number(e.h) || 0, s: Number(e.s) || 0, l: Number(e.l) || 0 };
    }
    var w = o.wheels || {};
    ["sh", "mid", "hi"].forEach(function (k) {
      var q = w[k] || {};
      whState[k] = { h: Number(q.h) || 0, s: Number(q.s) || 0, l: Number(q.l) || 0 };
    });
    whState.bal = Number(w.bal) || 0;
    var c = o.curves || {};
    var p = c.p || {};
    curveState.p = { hi: Number(p.hi) || 0, li: Number(p.li) || 0, da: Number(p.da) || 0, sh: Number(p.sh) || 0 };
    curveState.rgb = (c.rgb && c.rgb.length >= 2) ? c.rgb.map(function (q) { return [Number(q[0]), Number(q[1])]; }) : [[0, 0], [1, 1]];
    curveState.r = c.r || null; curveState.g = c.g || null; curveState.b = c.b || null;
    // 回填滑杆与标签
    var map = { curHi: "hi", curLi: "li", curDa: "da", curSh: "sh" };
    Object.keys(map).forEach(function (id) {
      var v = curveState.p[map[id]];
      $(id).value = v;
      $("vCur" + map[id].charAt(0).toUpperCase() + map[id].slice(1)).textContent = v;
    });
    $( "dehaze" ).value = Number(o.dehaze) || 0;
    if ($("cineS")) { $("cineS").value = Number(o.cineS) || 0; $("vCineS").textContent = $("cineS").value; }
    if (maskCtl) { maskCtl.setMasks(o.masks || null); }
    $("vDeh").textContent = $( "dehaze" ).value;
    if ($("whBal")) { $("whBal").value = whState.bal; $("vWhBal").textContent = whState.bal; }
    // 重新写一遍三条色轮与 8 带滑杆（含数值）
    buildWheels();
    if ($("whBal")) { $("whBal").value = whState.bal; $("vWhBal").textContent = whState.bal; }    var rows = $("hslRows");
    if (rows) {
      rows.innerHTML = "";
      for (i = 0; i < 8; i++) { rows.appendChild(hslRow(i)); }
    }
    buildHslPills(); refreshHslVis();
    syncR10Labels();
    touchCurve();
    drawCurvePad();
  }

  function secOff(id) { var el = $(id); return !!(el && el.getAttribute("data-off") === "1"); }
  function currentOptsRaw() {
    var v = function (id) { return Number($(id).value) || 0; };
    var basic = !secOff("secBasic"), film = !secOff("secFilm"), det = !secOff("secDetail");
    var cal = !secOff("secCal"), chem = !secOff("secChem");
    var store = window.FLAppState ? FLAppState.tree.opts : {};
    var o = {
      // ★ R11-S2：单一真值表兜底；DOM 只覆盖用户真的动过的控件
      tone: Number(store.tone === undefined ? 2 : store.tone),
      vigCenterX: store.vigCenterX === undefined ? 0.5 : store.vigCenterX,
      vigCenterY: store.vigCenterY === undefined ? 0.5 : store.vigCenterY,
      useSplit: chem && $("useSplit") ? $("useSplit").checked : !!store.useSplit,
      shdCR: chem ? v("shdCR") : 0, shdBY: chem ? v("shdBY") : 0,
      hiCR: chem ? v("hiCR") : 0, hiBY: chem ? v("hiBY") : 0, vigBurn: store.vigBurn || 0,
      knee: store.knee || 0,
      skinOn: $("skinOn") ? $("skinOn").checked : false,
      skinAmt: $("skinAmt") ? Number($("skinAmt").value) || 0 : 0,
      skinDetail: $("skinDetail") ? Number($("skinDetail").value) || 55 : 55,
      strength: v("strength"), lutOpacity: v("lutOpacity"),
      exposure: basic ? v("exposure") / 10 : 0,
      fade: film ? v("fade") : 0,
      toeAmt: film ? v("toeAmt") : 0, toeB: film ? v("toeB") : 0,
      hiDesat: film ? v("hiDesat") : 0, colorChrome: film ? v("colorChrome") : 0,
      vibrance: basic ? v("vibrance") : 0, contrast: basic ? v("contrast") : 0, clarity: basic ? v("clarity") : 0,
      halation: film ? v("halation") : 0, haloEdge: v("haloEdge"), diffusion: film ? v("diffusion") : 0,
      halThr: film ? v("halThr") : 0, halHue: film ? v("halHue") : 0,
      emulsionSoft: chem ? v("emulsionSoft") : 0,
      splitAmt: chem ? v("splitAmt") : 0,
      grain: film ? v("grain") : 0, grainMono: $("grainMono").checked,
      vignette: film ? v("vignette") : 0,
      leak: film ? v("leak") : 0, leakStyle: v("leakStyle"),
      dust: film ? v("dust") : 0, chromatic: film ? v("chromatic") : 0,
      dualEnabled: $("dualOn").checked && !!activeB,
      dualMix: v("dualMix") / 100, dualMode: $("selDualMode").value,
      linearMode: (!secOff("secExport") && $("linOn").checked) ? ($("linLutDomain").value === "1" ? 2 : 1) : 0,
      linKnee: 0.82,
      seed: renderSeed,
      // ★ 从底层接出来的 Lightroom 核心参数
      temp: basic ? v("temp") : 0, tint: basic ? v("tint") : 0,
      highlight: basic ? v("highlight") : 0, shadow: basic ? v("shadow") : 0,
      white: basic ? v("white") : 0, black: basic ? v("black") : 0,
      saturation: basic ? v("saturation") : 0,
      sharpAmt: det ? v("sharpAmt") : 0,
      sharpRadius: (v("sharpRadius") || 10) / 10,
      sharpMask: v("sharpMask"),
      nrLuma: det ? v("nrLuma") : 0, nrChroma: det ? v("nrChroma") : 0,
      grainScale: (v("grainScale") || 10) / 10, grainStyle: $("grainStyle").value, crop: $("crop").value,
      vigRadius: (film && v("vignette")) ? (v("vigRadius") || 0.42) : 0,
      vigRound: film ? v("vigRound") : 0, vigFeather: film ? (v("vigFeather") || 0.1) : 0,
      halRadius: (film && v("halation")) ? (v("halRadius") || 40) : 40,
      useDarkroom: film && $("useDarkroom").checked,
      bwFilter: $("bwFilter").value, bwTone: $("bwTone").value, bwGrade: film ? v("bwGrade") : 0,
      cineS: basic === basic ? v("cineS") : 0,
      // ★ R11-S4 两段式化学冲洗 + 光学质感
      pushPull: v("pushPull") / 10,
      baseFog: v("baseFog"),
      printPaper: $("printPaper") ? $("printPaper").value : "none",
      printAmt: v("printAmt"),
      dyeDensity: v("dyeDensity"),
      blackMist: v("blackMist"),
      optVig: v("optVig"),
      camRH: cal ? v("camRH") : 0, camRS: cal ? v("camRS") : 0,
      camGH: cal ? v("camGH") : 0, camGS: cal ? v("camGS") : 0,
      camBH: cal ? v("camBH") : 0, camBS: cal ? v("camBS") : 0,
      shTint: cal ? v("shTint") : 0
    };
    // ★ R10-S1：曲线 / HSL / 色轮 / 去朦胧
    var r10 = r10Opts();
    if (secOff("secCurve")) { r10.curves = null; }
    for (var k10 in r10) { if (Object.prototype.hasOwnProperty.call(r10, k10)) { o[k10] = r10[k10]; } }
    return o;
  }
  // ★ R11-S2：每帧只读缓存；input/change 才把状态树标脏，下一帧才 collect 一次
  function currentOpts() {
    var o = window.FLAppState ? FLAppState.getOpts(currentOptsRaw) : currentOptsRaw();
    var mb = maskBakeCache(); if (mb) { o.maskBake = mb; }
    return o;
  }
  // ★ R12-M5.2 热修：采集器必须在启动时显式注册；只靠 getOpts(fn) 兜底
  // 会让首帧之后 collector 仍为 null，滑杆只改 DOM、不重采样。
  if (window.FLAppState && typeof FLAppState.setCollector === "function") {
    FLAppState.setCollector(currentOptsRaw);
  }

  function applyOpts(o, keepSeed) {
    o = o || {};
    if (window.FLSharedDefaults) { o = FLSharedDefaults.create(o); }
    // ★ R11-S8：模板切换保留当前底片格 seed；历史快照/重置仍按快照里的 seed 恢复。
    if (keepSeed) { o.seed = renderSeed; }
    // ★ R11-S8：模板/历史快照里的 seed 要能回来；归一化后一定有值。
    var sd = Number(o.seed);
    if (isFinite(sd) && sd > 0) { renderSeed = Math.round(sd); }
    syncSeedUI();
    var defaults = window.FLSharedDefaults ? FLSharedDefaults.create({}) : { strength: 100, lutOpacity: 100, exposure: 0, fade: 0, toeAmt: 0, toeB: 0, hiDesat: 0,
      colorChrome: 0, vibrance: 0, contrast: 0, clarity: 0, halation: 0, haloEdge: 100, diffusion: 0,
      grain: 12, vignette: 32, leak: 0, dust: 0, chromatic: 0, dualMix: 0.5,
      temp: 0, tint: 0, highlight: 0, shadow: 0, white: 0, black: 0, saturation: 0,
      sharpAmt: 0, sharpRadius: 1, sharpMask: 0, nrLuma: 0, nrChroma: 0,
      grainScale: 1, vigRadius: 0.46, vigRound: 50, vigFeather: 0.18, halRadius: 40, bwGrade: 0 };
    var LBL = { strength: "vStr", lutOpacity: "vLutOp", exposure: "vExp", fade: "vFade", toeAmt: "vToe",
      toeB: "vToeB", hiDesat: "vHiD", colorChrome: "vChr", vibrance: "vVib", contrast: "vCon", clarity: "vClar",
      halation: "vHal", haloEdge: "vHalE", diffusion: "vDif", grain: "vGrn", vignette: "vVig", leak: "vLeak",
      dust: "vDust", chromatic: "vChrA", dualMix: "vDualMix", temp: "vTemp", tint: "vTint", highlight: "vHi",
      shadow: "vSh", white: "vWh", black: "vBk", saturation: "vSat", sharpAmt: "vShA", sharpRadius: "vShR",
      sharpMask: "vShM", nrLuma: "vNrL", nrChroma: "vNrC", grainScale: "vGrainSz", vigRadius: "vVigR",
      vigRound: "vVigRnd", vigFeather: "vVigF", halRadius: "vHalR", bwGrade: "vBwGrade",
      halThr: "vHalThr", halHue: "vHalHue", emulsionSoft: "vEmulSoft", splitAmt: "vSplitAmt",
      shdCR: "vShdCR", shdBY: "vShdBY", hiCR: "vHiCR", hiBY: "vHiBY",
      camRH: "vCamRH", camRS: "vCamRS", camGH: "vCamGH", camGS: "vCamGS",
      camBH: "vCamBH", camBS: "vCamBS", shTint: "vShTint" };
    SLIDERS.forEach(function (id) {
      var val = o[id];
      if (val === undefined) { val = defaults[id]; }
      if (id === "exposure") { val = Math.round(val * 10); }
      if (id === "dualMix") { val = Math.round((val <= 1 ? val : val / 100) * 100); }
      if (id === "sharpRadius" || id === "grainScale") { val = Math.round((Number(val) || 1) * 10); }
      if (val === undefined) { return; }
      $(id).value = val;
      var lbl = LBL[id];
      if (lbl) { $(lbl).textContent = fmt(id); }
    });
    if (o.useDarkroom !== undefined) { $("useDarkroom").checked = !!o.useDarkroom; }
    if ($("useSplit") && o.useSplit !== undefined) { $("useSplit").checked = !!o.useSplit; }
    if (o.bwFilter !== undefined) { $("bwFilter").value = String(o.bwFilter); }
    if (o.bwTone !== undefined) { $("bwTone").value = String(o.bwTone); }
    if (o.grainStyle !== undefined) { $("grainStyle").value = String(o.grainStyle); }
    if (o.crop !== undefined && $("crop")) { $("crop").value = String(o.crop); }
    if ($("skinOn") && o.skinOn !== undefined) { $("skinOn").checked = !!o.skinOn; }
    if ($("skinAmt") && o.skinAmt !== undefined) { $("skinAmt").value = Number(o.skinAmt) || 0; $("vSkinAmt").textContent = $("skinAmt").value; }
    if ($("skinDetail") && o.skinDetail !== undefined) { $("skinDetail").value = Number(o.skinDetail) || 0; $("vSkinDetail").textContent = $("skinDetail").value; }
    if (o.cineS !== undefined) { $("cineS").value = Number(o.cineS) || 0; $("vCineS").textContent = $("cineS").value; }
    if (o.grainMono !== undefined) { $("grainMono").checked = !!o.grainMono; }
    if (o.leakStyle !== undefined) { $("leakStyle").value = String(o.leakStyle); }
    if (o.dualMode !== undefined) { $("selDualMode").value = o.dualMode; }
    if (o.dualEnabled !== undefined) { $("dualOn").checked = !!o.dualEnabled; }
    var lm = Number(o.linearMode) || 0;
    $("linOn").checked = lm > 0;
    $("linLutDomain").value = lm > 1.5 ? "1" : "0";

    // ★ R10-S1 回填（旧模板没有这些键 → 全部归零，向后兼容）
    applyR10(o);

    // 没有对应滑杆、但要原样交给引擎的键，已进单一状态树
    syncUIAvailability();
    if (window.FLAppState) { FLAppState.commit(o); }
  }

  // ---------------- 控件可用性（消灭假滑杆） ----------------
  function dis(id, off) {
    var el = $(id); if (!el) { return; }
    el.disabled = !!off;
    var row = el.parentElement;
    if (row && (row.classList.contains("ctl") || row.classList.contains("tpl-row") || row.tagName === "LABEL" || row.id.indexOf("row") === 0)) {
      row.classList.toggle("disabled", !!off);
    }
  }
  // ---------------- ★ R11-S6 全局参数快照 / 撤销重做 ----------------
  var histList = [], histIndex = -1, histGuard = false, histHold = 0;
  var recipeClip = null;
  function captureFrameState() {
    return {
      frameOn: $("frameOn") ? !!$("frameOn").checked : false,
      selFrame: $("selFrame") ? $("selFrame").value : "none",
      stampOn: $("stampOn") ? !!$("stampOn").checked : false,
      stampColor: $("stampColor") ? $("stampColor").value : "#e9dcc0",
      stampPos: $("stampPos") ? $("stampPos").value : "br",
      stampDate: $("stampDate") ? $("stampDate").value : "",
      textOn: $("textOn") ? !!$("textOn").checked : false,
      textVal: $("textVal") ? $("textVal").value : "",
      textPos: $("textPos") ? $("textPos").value : "br",
      textFont: $("textFont") ? $("textFont").value : "sans",
      textColor: $("textColor") ? $("textColor").value : "ivory",
      textCustom: $("textCustom") ? $("textCustom").value : "#efe7d8",
      textSize: $("textSize") ? Number($("textSize").value) : 50,
      textOpacity: $("textOpacity") ? Number($("textOpacity").value) : 82
    };
  }
  function clipClone(s) { try { return JSON.parse(JSON.stringify(s)); } catch (e) { return s; } }
  function copyCurrentRecipe() {
    saveQueueSnap();
    recipeClip = clipClone(captureState());
    return { ok: true, film: activeA ? activeA.name : "未选卷", n: imgQueue.length };
  }
  function applyClipToCurrent(keepGeom) {
    if (!recipeClip) { return false; }
    var s = clipClone(recipeClip);
    if (keepGeom && geometry) { s.geom = window.FLGeometry.normalize(geometry); }
    applySnapshot(s);
    historyReset(); draw(); histCommit();
    return true;
  }
  function applyClipToAll(keepGeom) {
    if (!recipeClip || !imgQueue.length) { return 0; }
    saveQueueSnap();
    var n = 0;
    for (var i = 0; i < imgQueue.length; i++) {
      var s = clipClone(recipeClip);
      if (keepGeom && imgQueue[i].snap && imgQueue[i].snap.geom) { s.geom = imgQueue[i].snap.geom; }
      imgQueue[i].snap = s; n++;
    }
    applyClipToCurrent(keepGeom);
    if (window.FLMobileUI && window.FLMobileUI.updateQueueStrip) { window.FLMobileUI.updateQueueStrip(); }
    return n;
  }
  function captureState() {
    var o = currentOpts();
    try { o = JSON.parse(JSON.stringify(o)); } catch (e) { o = {}; }
    delete o.maskBake;
    return { opts: o, activeA: activeA ? activeA.id : null, activeB: activeB ? activeB.id : null, frame: captureFrameState(), geom: geometry ? window.FLGeometry.normalize(geometry) : null };
  }
  function applyFrameState(f) {
    if (!f) { return; }
    if ($("frameOn")) { $("frameOn").checked = !!f.frameOn; }
    if ($("selFrame")) { $("selFrame").value = f.selFrame || "none"; }
    if ($("stampOn")) { $("stampOn").checked = !!f.stampOn; }
    if ($("stampColor")) { $("stampColor").value = f.stampColor || "#e9dcc0"; }
    if ($("stampPos")) { $("stampPos").value = f.stampPos || "br"; }
    if ($("stampDate")) { $("stampDate").value = f.stampDate || $("stampDate").value; }
    if ($("textOn")) { $("textOn").checked = !!f.textOn; }
    if ($("textVal")) { $("textVal").value = f.textVal || ""; }
    if ($("textPos")) { $("textPos").value = f.textPos || "br"; }
    if ($("textFont")) { $("textFont").value = f.textFont || "sans"; }
    if ($("textColor")) { $("textColor").value = f.textColor || "ivory"; }
    if ($("textCustom")) { $("textCustom").value = f.textCustom || "#efe7d8"; }
    if ($("textSize")) { $("textSize").value = f.textSize == null ? 50 : f.textSize; }
    if ($("textOpacity")) { $("textOpacity").value = f.textOpacity == null ? 82 : f.textOpacity; }
    if ($("framePrev")) { $("framePrev").style.display = "none"; }
  }
  function updateHistButtons() {
    if ($("btnUndo")) { $("btnUndo").disabled = histIndex <= 0; }
    if ($("btnRedo")) { $("btnRedo").disabled = histIndex < 0 || histIndex >= histList.length - 1; }
  }
  function histSignature(s) { return JSON.stringify(s); }
  function histCommit() {
    if (!histList || histGuard || histHold > 0) { return; }
    var s = captureState();
    var cur = histIndex >= 0 ? histList[histIndex] : null;
    if (cur && histSignature(cur) === histSignature(s)) { updateHistButtons(); return; }
    histList = histList.slice(0, histIndex + 1);
    histList.push(s);
    if (histList.length > 50) { histList.shift(); }
    histIndex = histList.length - 1;
    updateHistButtons();
    if (imgQueue.length > 1 && imgQueue[imgQueueIdx] && !histGuard) { imgQueue[imgQueueIdx].snap = s; }
  }
  function histBatch(fn) {
    histHold++;
    try { return fn(); }
    finally { histHold--; histCommit(); }
  }
  function historyReset() {
    if (histGuard) { return; }
    histList = [captureState()];
    histIndex = 0;
    updateHistButtons();
  }
  function applySnapshot(s) {
    if (!s) { return false; }
    histGuard = true;
    try {
      applyFrameState(s.frame);
      applyOpts(s.opts || {});
      geometry = window.FLGeometry ? window.FLGeometry.normalize(s.geom || window.FLGeometry.def()) : null;
      invalidateGeometry();
      var a = s.activeA ? lutById(s.activeA) : null;
      if (a) { selectA(a); } else if (!s.activeA) { selectA(null); }
      var b = s.activeB ? lutById(s.activeB) : null;
      if (b) { selectB(b); } else if (!s.activeB) { selectB(null); }
      syncEasyFromPro();
      syncUIAvailability();
      if (typeof renderLib === "function") { renderLib(); }
      draw();
      return true;
    } finally {
      histGuard = false;
    }
  }
  function historyUndo() {
    if (histIndex <= 0) { return false; }
    histIndex--;
    applySnapshot(histList[histIndex]);
    updateHistButtons();
    if ($("telRight")) { $("telRight").textContent = "已撤销 · 第 " + (histIndex + 1) + " / " + histList.length + " 步"; }
    return true;
  }
  function historyRedo() {
    if (histIndex < 0 || histIndex >= histList.length - 1) { return false; }
    histIndex++;
    applySnapshot(histList[histIndex]);
    updateHistButtons();
    if ($("telRight")) { $("telRight").textContent = "已重做 · 第 " + (histIndex + 1) + " / " + histList.length + " 步"; }
    return true;
  }
  if ($("btnUndo")) { $("btnUndo").onclick = function () { historyUndo(); }; }
  if ($("btnRedo")) { $("btnRedo").onclick = function () { historyRedo(); }; }
  window.addEventListener("keydown", function (e) {
    var t = e.target, tag = (t && t.tagName ? t.tagName : "").toLowerCase();
    if (tag === "textarea" || (tag === "input" && /^(text|number|search)$/i.test(t.type || ""))) { return; }
    if (!(e.ctrlKey || e.metaKey) || e.altKey) { return; }
    var k = String(e.key || "").toLowerCase();
    if (k === "z" && !e.shiftKey) { e.preventDefault(); historyUndo(); }
    else if (k === "y" || (k === "z" && e.shiftKey)) { e.preventDefault(); historyRedo(); }
  });
  // 所有滑杆/下拉/开关「松手/选定」后落一步快照；滑杆拖动中的 input 不落，避免 50 步被一次拖动吃光。
  document.addEventListener("change", function (e) {
    var t = e.target;
    if (!t || !/^(INPUT|SELECT)$/.test(t.tagName)) { return; }
    if (t.type === "file") { return; }
    setTimeout(function () { histCommit(); }, 0);
  }, true);

  // ---------------- ★ R11-S6 我的配方（localStorage 持久化） ----------------
  var RECIPE_KEY = "fl_recipes_v1";
  function readRecipes() {
    try { var a = JSON.parse(localStorage.getItem(RECIPE_KEY) || "[]"); return Array.isArray(a) ? a : []; } catch (e) { return []; }
  }
  function writeRecipes(a) {
    try { localStorage.setItem(RECIPE_KEY, JSON.stringify(a)); } catch (e) { if ($("telRight")) { $("telRight").textContent = "配方保存失败：localStorage 空间不足"; } }
  }
  function recipeThumb() {
    try {
      var c = document.createElement("canvas"); c.width = 64; c.height = 64;
      var g = c.getContext("2d");
      g.fillStyle = "#0a0908"; g.fillRect(0, 0, 64, 64);
      if (img) { g.drawImage(img, 0, 0, 64, 64); }
      return c.toDataURL("image/jpeg", 0.55);
    } catch (e) { return ""; }
  }
  function saveRecipe() {
    var name = ($("recipeName") && $("recipeName").value || "").trim();
    if (!name) { name = "配方 " + (readRecipes().length + 1); }
    var s = captureState();
    var list = readRecipes();
    list.unshift({ id: "rcp_" + Date.now(), name: name, at: new Date().toISOString().slice(0, 10), thumb: recipeThumb(), snap: s });
    if (list.length > 40) { list.length = 40; }
    writeRecipes(list);
    if ($("recipeName")) { $("recipeName").value = ""; }
    renderRecipes();
    if ($("telRight")) { $("telRight").textContent = "已存为我的配方：" + name; }
  }
  function applyRecipe(r) {
    if (!r || !r.snap) { return; }
    histGuard = true;
    try {
      applySnapshot(r.snap);
      if ($("telRight")) { $("telRight").textContent = "已套用配方：" + r.name; }
    } finally { histGuard = false; histCommit(); }
  }
  function deleteRecipe(id) {
    var list = readRecipes().filter(function (r) { return r.id !== id; });
    writeRecipes(list); renderRecipes();
  }
  function exportRecipe(r) {
    if (!r || !r.snap) { return; }
    var s = r.snap;
    var tpl = { id: r.id, name: r.name, tag: "我的配方", desc: "", lutId: s.activeA || null, lutIdB: s.activeB || null,
      frame: s.frame && s.frame.frameOn ? s.frame.selFrame : "none",
      stamp: s.frame ? { on: s.frame.stampOn, color: s.frame.stampColor, pos: s.frame.stampPos, date: s.frame.stampDate } : null, opts: s.opts };
    var txt = window.FLPresetPack.pack(tpl, { lutName: s.activeA && lutById(s.activeA) ? lutById(s.activeA).name : null,
      lutNameB: s.activeB && lutById(s.activeB) ? lutById(s.activeB).name : null });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([txt], { type: "application/json" }));
    a.download = "filmlab_recipe_" + String(r.name || "recipe").replace(/[^\w\-]+/g, "_") + ".flpack";
    a.click();
    if ($("telRight")) { $("telRight").textContent = "配方已导出 .flpack：" + r.name; }
  }
  function renderRecipes() {
    var box = $("myRecipes"); if (!box) { return; }
    var list = readRecipes();
    box.innerHTML = "";
    if (!list.length) {
      var h = document.createElement("div"); h.className = "hint"; h.id = "recipeEmpty"; h.textContent = "还没有保存的配方。调好一张，点上面保存。"; box.appendChild(h); return;
    }
    list.forEach(function (r) {
      var d = document.createElement("div"); d.className = "recipe-card";
      var im = document.createElement("img"); im.className = "recipe-thumb"; im.alt = r.name || "配方"; im.src = r.thumb || "";
      var m = document.createElement("div"); m.className = "recipe-meta";
      var n = document.createElement("div"); n.className = "recipe-name"; n.textContent = r.name || "未命名";
      var s = document.createElement("div"); s.className = "recipe-sub"; s.textContent = (r.at || "") + " · " + (r.snap && r.snap.activeA ? (lutById(r.snap.activeA) ? lutById(r.snap.activeA).name : r.snap.activeA) : "无 LUT");
      m.appendChild(n); m.appendChild(s);
      var ops = document.createElement("div"); ops.className = "recipe-ops";
      var b1 = document.createElement("button"); b1.className = "mini primary"; b1.textContent = "套用"; b1.onclick = function (e) { e.stopPropagation(); applyRecipe(r); };
      var b2 = document.createElement("button"); b2.className = "mini"; b2.textContent = "导出"; b2.onclick = function (e) { e.stopPropagation(); exportRecipe(r); };
      var b3 = document.createElement("button"); b3.className = "mini"; b3.textContent = "删"; b3.onclick = function (e) { e.stopPropagation(); if (confirm("删除配方「" + (r.name || "未命名") + "」？")) { deleteRecipe(r.id); } };
      ops.appendChild(b1); ops.appendChild(b2); ops.appendChild(b3);
      d.appendChild(im); d.appendChild(m); d.appendChild(ops);
      d.onclick = function () { applyRecipe(r); };
      box.appendChild(d);
    });
  }
  if ($("btnSaveRecipe")) { $("btnSaveRecipe").onclick = saveRecipe; }
  renderRecipes();

  function syncUIAvailability() {
    var toe = Number($("toeAmt").value) || 0;
    dis("toeB", toe === 0);
    var leak = Number($("leak").value) || 0;
    dis("leakStyle", leak === 0);
    var hal = Number($("halation").value) || 0;
    dis("haloEdge", hal === 0); dis("halRadius", hal === 0);
    if ($("halThr")) { dis("halThr", hal === 0); }
    if ($("halHue")) { dis("halHue", hal === 0); }
    var sp = $("useSplit") && $("useSplit").checked;
    ["splitAmt", "shdCR", "shdBY", "hiCR", "hiBY"].forEach(function (id) { if ($(id)) { dis(id, !sp); } });
    var gr = Number($("grain").value) || 0;
    dis("grainMono", gr === 0); dis("grainScale", gr === 0); dis("grainStyle", gr === 0);
    dis("cineS", !$("linOn").checked);
    var dual = $("dualOn").checked && !!activeB;
    dis("selLutB", !$("dualOn").checked); dis("selDualMode", !dual); dis("dualMix", !dual);
    // ★ 三向色轮的 Balance：三盘都没上色/调亮度时它不影响任何像素，灰显避免「假滑杆」
    var anyWheel = !!(whState.sh.s || whState.mid.s || whState.hi.s || whState.sh.l || whState.mid.l || whState.hi.l);
    dis("whBal", !anyWheel);
    // ★ R11-S9：secCurve 关闭时曲线控件全部置灰，且不再向引擎下发 curves。
    var curveOff = secOff("secCurve");
    ["curHi", "curLi", "curDa", "curSh"].forEach(function (id) { if ($(id)) { dis(id, curveOff); } });
    dis("selCurCh", curveOff); dis("btnCurReset", curveOff); dis("curvePad", curveOff);
    if (maskCtl) { maskCtl.updateAvailability(); }
  }

  // ---------------- 实时 RGB + 亮度直方图 ----------------
  function renderHistogram() {
    var t0 = performance.now();
    var hc = $("histo"), gc = $("glCanvas");
    if (!hc || !gc || !gc.width) { return; }
    var W = 160, H = Math.max(24, Math.round(160 * gc.height / Math.max(1, gc.width)));
    var tmp = document.createElement("canvas"); tmp.width = W; tmp.height = H;
    var tctx = tmp.getContext("2d");
    tctx.drawImage(gc, 0, 0, W, H);
    var d = tctx.getImageData(0, 0, W, H).data;
    var bins = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)], i;
    var clipL = 0, clipH = 0;
    for (i = 0; i < d.length; i += 4) {
      var r = d[i], g = d[i + 1], b = d[i + 2];
      bins[0][r]++; bins[1][g]++; bins[2][b]++;
      var lum = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
      bins[3][lum]++;
      if (r <= 1 && g <= 1 && b <= 1) { clipL++; }
      if (r >= 254 && g >= 254 && b >= 254) { clipH++; }
    }
    lumBins = bins[3];
    // ★ R11-S4fix：化学冲洗/暗场时 bin0 的黑背景会形成百万级尖峰，旧的 max 归一化把
    //   R/G/B 全部压成贴地一条线（截图里“直方图全黑只剩左边竖线”）。
    //   改为：排除 0/255 端 bin，取有效 bin 的 97% 分位做上限，再开 0.5 gamma 提暗部。
    var samples = [];
    for (c = 0; c < 4; c++) {
      for (i = 1; i < 255; i++) { if (bins[c][i] > 0) { samples.push(bins[c][i]); } }
    }
    samples.sort(function (a, b) { return a - b; });
    var histMax = samples.length ? samples[Math.max(0, Math.floor(samples.length * 0.97))] : 1;
    if (!histMax) { histMax = 1; }
    var ctx = hc.getContext("2d"), wpx = hc.width, hpx = hc.height;
    ctx.clearRect(0, 0, wpx, hpx);
    ctx.fillStyle = "#0d0c0b"; ctx.fillRect(0, 0, wpx, hpx);
    ctx.strokeStyle = "rgba(235,220,200,.12)";
    for (i = 1; i < 4; i++) { ctx.beginPath(); ctx.moveTo(wpx * i / 4, 0); ctx.lineTo(wpx * i / 4, hpx); ctx.stroke(); }
    var cols = ["rgba(255,90,80,.75)", "rgba(110,225,120,.72)", "rgba(105,160,255,.75)", "rgba(245,238,220,.9)"];
    for (c = 0; c < 4; c++) {
      ctx.beginPath(); ctx.strokeStyle = cols[c]; ctx.lineWidth = c === 3 ? 1.1 : 0.9;
      for (i = 0; i < 256; i++) {
        var x = i / 255 * wpx, y = hpx - Math.pow(Math.min(1, bins[c][i] / histMax), 0.5) * (hpx - 4);
        if (i === 0) { ctx.moveTo(x, hpx); ctx.lineTo(x, y); } else { ctx.lineTo(x, y); }
      }
      ctx.lineTo(wpx, hpx); ctx.stroke();
    }
    if ($("histClip") && $("histClip").checked) {
      var warn = (clipL > d.length / 4 * 0.35) ? 1 : 0, warnH = (clipH > d.length / 4 * 0.02) ? 1 : 0;
      ctx.fillStyle = "rgba(255,80,60,.9)";
      if (warn) { ctx.beginPath(); ctx.moveTo(4, 4); ctx.lineTo(18, 4); ctx.lineTo(11, 16); ctx.fill(); }
      if (warnH) { ctx.beginPath(); ctx.moveTo(wpx - 4, 4); ctx.lineTo(wpx - 18, 4); ctx.lineTo(wpx - 11, 16); ctx.fill(); }
    }
    if ($("histoTip")) { $("histoTip").textContent = "R/G/B + 亮度 · 黑溢 " + Math.round(clipL / (d.length / 4) * 100) + "% · 白切 " + Math.round(clipH / (d.length / 4) * 100) + "%"; }
    var npx = d.length / 4, clipLP = Math.round(clipL / Math.max(1, npx) * 100), clipHP = Math.round(clipH / Math.max(1, npx) * 100);
    window.__flHist = { r: bins[0], g: bins[1], b: bins[2], lum: bins[3], clipL: clipLP, clipH: clipHP, ms: +(performance.now() - t0).toFixed(2), at: Date.now() };
    drawMicroHist(bins, histMax, clipLP, clipHP);
  }
  function drawMicroHist(bins, histMax, clipL, clipH) {
    var mc = document.getElementById("flmHistCv");
    if (!mc) { return; }
    var ctx = mc.getContext("2d"), w = mc.width, h = mc.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "rgba(8,8,8,.62)"; ctx.fillRect(0, 0, w, h);
    var cols = ["rgba(255,90,80,.82)", "rgba(110,225,120,.78)", "rgba(105,160,255,.82)", "rgba(245,238,220,.92)"];
    for (var c = 0; c < 4; c++) {
      ctx.beginPath(); ctx.strokeStyle = cols[c]; ctx.lineWidth = c === 3 ? 0.8 : 0.7;
      for (var i = 0; i < 256; i++) {
        var x = i / 255 * w, y = h - Math.pow(Math.min(1, bins[c][i] / histMax), 0.5) * (h - 3);
        if (i === 0) { ctx.moveTo(x, h); ctx.lineTo(x, y); } else { ctx.lineTo(x, y); }
      }
      ctx.stroke();
    }
    var cl = document.getElementById("flmHistClip");
    if (cl) { cl.textContent = "黑 " + clipL + "% · 白 " + clipH + "%"; }
  }
  function updateHistogram() {
    if (!window.FLHistOn || !window.FLHistOn()) { var hm0 = document.getElementById("flmHist"); if (hm0) { hm0.style.display = "none"; } window.__flHist = null; return; }
    var hm = document.getElementById("flmHist"); if (hm) { hm.style.display = "block"; }
    if (interactDepth > 0) {
      if (window.__flHist) { window.__flHist.ms = 0; window.__flHist.fast = true; }
      return;
    }
    renderHistogram();
  }
  window.__flHist = null;

  // ---------------- 大类折叠 / 单开关 / 复位 / 全局重置 ----------------
  function resetSection(sec) {
    var body = sec.querySelector(".accBody"); if (!body) { return; }
    body.querySelectorAll("input[type=range]").forEach(function (el) {
      el.value = el.defaultValue;
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    body.querySelectorAll("input[type=checkbox]").forEach(function (el) {
      el.checked = el.defaultChecked;
      el.dispatchEvent(new Event("change", { bubbles: true }));
    });
    body.querySelectorAll("select").forEach(function (el) { el.selectedIndex = 0; el.dispatchEvent(new Event("change", { bubbles: true })); });
    if (typeof histCommit === "function") { histCommit(); }
  }
  function initAccordions() {
    document.querySelectorAll(".acc").forEach(function (sec) {
      var h = sec.querySelector("header");
      var sw = sec.querySelector(".secOn");
      var rs = sec.querySelector(".resetBtn");
      if (h) {
        h.addEventListener("click", function (ev) {
          var tg = ev.target;
          if (tg && (tg.tagName === "INPUT" || tg.tagName === "BUTTON")) { return; }
          sec.classList.toggle("open");
          if (sec.classList.contains("open")) { drawCurvePad(); }
        });
      }
      if (sw) {
        sw.addEventListener("change", function () {
          sec.setAttribute("data-off", sw.checked ? "0" : "1");
          sec.classList.toggle("off", !sw.checked);
          if (window.FLAppState) { FLAppState.markDirty("sec:" + (sec.id || "")); }
          syncUIAvailability(); draw();
        });
      }
      if (rs) {
        rs.addEventListener("click", function (ev) { ev.stopPropagation(); resetSection(sec); });
      }
    });
  }
  function resetAll() {
    applyOpts({});
    // ★ R12-M2：极简页 6 滑杆是视图层，applyOpts 只写专业控件；
    // 不把 ez* 拉回同步值，手机顶栏「重置」后滑杆仍停在旧值（实测 exposure 2.0）。
    if (typeof syncEasyFromPro === "function") { syncEasyFromPro(); }
    if (maskCtl) { maskCtl.reset(); }
    hslState = []; for (var i = 0; i < 8; i++) { hslState.push({ h: 0, s: 0, l: 0 }); }
    whState = { sh: { h: 0, s: 0, l: 0 }, mid: { h: 0, s: 0, l: 0 }, hi: { h: 0, s: 0, l: 0 }, bal: 0 };
    curveState = { p: { hi: 0, li: 0, da: 0, sh: 0 }, rgb: [[0, 0], [1, 1]], r: null, g: null, b: null };
    document.querySelectorAll(".acc").forEach(function (sec) {
      sec.setAttribute("data-off", "0"); sec.classList.remove("off");
      var s = sec.querySelector(".secOn"); if (s) { s.checked = true; }
    });
    buildWheels(); buildHslPills(); refreshHslVis();
    if (maskCtl) { maskCtl.rebuild(); } syncUIAvailability(); draw();
    $("telRight").textContent = "已重置为默认参数";
    histCommit();
  }
  function relocateCore(mode) {
    var box = $("coreBox"); if (!box) { return; }
    var order = ["strength", "lutOpacity", "grain", "vignette", "clarity"];
    if (mode === "easy") {
      order.forEach(function (id) { var ctl = $(id).closest(".ctl"); if (ctl) { box.appendChild(ctl); } });
      return;
    }
    var slots = { strength: "slotStr", lutOpacity: "slotLutOp", grain: "slotGrain", vignette: "slotVig", clarity: "slotClarity" };
    order.forEach(function (id) {
      var ctl = $(id).closest(".ctl"), slot = $(slots[id]);
      if (ctl && slot) { slot.appendChild(ctl); }
    });
  }
  var exportCtl = window.FLExport ? FLExport.create({
    eng: eng,
    canvas: canvas,
    getImg: function () { return img; },
    getPreview: function () { return previewCv; },
    getExportSource: function () { var g = geometryFull(); return g ? { canvas: g.canvas, w: g.w, h: g.h } : null; },
    getOpts: function () { return currentOpts(); },
    getWarpOn: function () { return !!(window.FLWarp && $("liqOn") && $("liqOn").checked); },
    frameOpts: frameOpts,
    applyTexture: function (cv) {
      if (!window.FLTexturePack) { return; }
      window.FLTexturePack.applyToCanvas(cv, window.FLTexturePack.config());
    },
    ensureTexture: function () {
      if (!window.FLTexturePack) { return Promise.resolve(); }
      return window.FLTexturePack.ensureCfg(window.FLTexturePack.config());
    },
    draw: function () { draw(); },
    tel: function (txt) { $("telRight").textContent = txt; },
    setFrame: function (id, stampOn) {
      $("frameOn").checked = true;
      if (id) { $("selFrame").value = id; }
      $("stampOn").checked = !!stampOn;
    }
  }) : null;
  function tiledWithWarp(W, H, tile, srcOverride) { return exportCtl ? exportCtl.tiled(W, H, tile, srcOverride) : null; }  // ---------------- ★ R11-S1 人像液化（FS_GRADE 最前端位移场） ----------------
  var liqState = { tool: "push", drawing: false, last: null, px: -1, py: -1, raf: 0 };
  var perfLog = { on: false, frames: [] };
  function liqOpen() {
    var s = $("secLiquify");
    return !!(s && s.classList.contains("open") && $("liqOn") && $("liqOn").checked && !peek);
  }
  function liqAspect() {
    return { w: img.naturalWidth || img.width, h: img.naturalHeight || img.height, min: Math.min(img.naturalWidth || img.width, img.naturalHeight || img.height) };
  }
  function liqUV(ev) {
    var cv = $("glCanvas"), r = cv.getBoundingClientRect();
    return { x: Math.max(0, Math.min(0.999, (ev.clientX - r.left) / r.width)), y: Math.max(0, Math.min(0.999, (ev.clientY - r.top) / r.height)) };
  }
  function liqParams() {
    return {
      r: (Number($("liqSize").value) || 9) / 100,
      p: (Number($("liqPower").value) || 0) / 100,
      f: (Number($("liqFeather").value) || 0) / 100
    };
  }
  function liqRender() {
    if (liqState.raf) { return; }
    liqState.raf = requestAnimationFrame(function () { liqState.raf = 0; draw(); });
  }
  function drawLiqOverlay() {
    var ov = $("liqOv");
    if (!ov) { return; }
    var on = liqOpen();
    if (!on) { ov.style.display = "none"; return; }
    ov.style.display = "block";
    var W = Math.max(2, viewBaseW || 600), H = Math.max(2, viewBaseH || 400);
    if (ov.width !== W) { ov.width = W; }
    if (ov.height !== H) { ov.height = H; }
    var c = ov.getContext("2d");
    c.clearRect(0, 0, W, H);
    if (window.FLWarp && FLWarp.hasFreeze()) {
      c.globalAlpha = 0.34;
      c.drawImage(FLWarp.freezeCanvas(), 0, 0, W, H);
      c.globalAlpha = 1;
    }
    if (liqState.px >= 0) {
      var r = (Number($("liqSize").value) || 9) / 100 * Math.min(W, H);
      c.beginPath(); c.arc(liqState.px, liqState.py, Math.max(3, r), 0, Math.PI * 2);
      c.strokeStyle = liqState.tool === "freeze" ? "rgba(90,220,230,.95)" : "rgba(246,218,176,.95)";
      c.lineWidth = 1.2; c.setLineDash([4, 4]); c.stroke(); c.setLineDash([]);
      c.beginPath(); c.arc(liqState.px, liqState.py, 2, 0, Math.PI * 2);
      c.fillStyle = "rgba(246,218,176,.9)"; c.fill();
    }
  }
  function liqPointLocal(ev) {
    var w = $("stageWrap").getBoundingClientRect();
    return { x: (ev.clientX - w.left) / (viewZoom || 1), y: (ev.clientY - w.top) / (viewZoom || 1) };
  }
  function bindLiquify() {
    var main = $("stageMain");
    function active(e) {
      return !!(img && liqOpen() && e.button === 0 && !spaceDown && !(e.target && e.target.id === "splitLine"));
    }
    function strokeTo(ev) {
      var q = liqUV(ev), P = liqParams(), A = liqAspect();
      if (!liqState.last) { liqState.last = q; }
      if (liqState.tool === "push" || liqState.tool === "reconstruct" || liqState.tool === "freeze") {
        if (Math.abs(q.x - liqState.last.x) * A.w < 1 && Math.abs(q.y - liqState.last.y) * A.h < 1) { return; }
      }
      FLWarp.stroke(liqState.tool, liqState.last.x, liqState.last.y, q.x, q.y, P.r, P.p, P.f, A);
      liqState.last = q;
      var lp = liqPointLocal(ev); liqState.px = lp.x; liqState.py = lp.y;
      if (liqState.tool === "freeze") { drawLiqOverlay(); draw(); }
      else { liqRender(); }
    }
    main.addEventListener("pointerdown", function (ev) {
      if (!active(ev)) { return; }
      ev.preventDefault(); ev.stopPropagation();
      if (!window.FLWarp) { return; }
      liqState.drawing = true; liqState.last = liqUV(ev);
      FLWarp.beginStroke();
      var lp = liqPointLocal(ev); liqState.px = lp.x; liqState.py = lp.y;
      if (liqState.tool === "pucker" || liqState.tool === "bloat" || liqState.tool === "reconstruct") {
        var P = liqParams(), A = liqAspect();
        FLWarp.stroke(liqState.tool, liqState.last.x, liqState.last.y, liqState.last.x, liqState.last.y, P.r, P.p, P.f, A);
        liqRender();
      }
      if (liqState.tool === "freeze") { var P2 = liqParams(), A2 = liqAspect(); FLWarp.stroke("freeze", liqState.last.x, liqState.last.y, liqState.last.x, liqState.last.y, P2.r, P2.p, P2.f, A2); draw(); drawLiqOverlay(); }
      try { main.setPointerCapture && main.setPointerCapture(ev.pointerId); } catch (e) {}
    }, true);
    main.addEventListener("pointermove", function (ev) {
      if (!liqOpen()) { return; }
      var lp = liqPointLocal(ev); liqState.px = lp.x; liqState.py = lp.y;
      if (liqState.drawing) { strokeTo(ev); }
      else { drawLiqOverlay(); }
    }, true);
    function up(ev) {
      if (!liqState.drawing) { return; }
      liqState.drawing = false; liqState.last = null;
      lastHistKey = ""; draw();
    }
    main.addEventListener("pointerup", up, true);
    main.addEventListener("pointercancel", up, true);
    main.addEventListener("pointerleave", function () { if (!liqState.drawing) { liqState.px = -1; liqState.py = -1; drawLiqOverlay(); } }, true);
    [].forEach.call(document.querySelectorAll(".liq-tool"), function (b) {
      b.onclick = function () {
        [].forEach.call(document.querySelectorAll(".liq-tool"), function (x) { x.classList.remove("on"); });
        b.classList.add("on"); liqState.tool = b.getAttribute("data-tool");
        drawLiqOverlay();
      };
    });
    ["liqSize", "liqPower", "liqFeather"].forEach(function (id) {
      $(id).addEventListener("input", function () {
        var v = id === "liqSize" ? $("vLiqSize") : id === "liqPower" ? $("vLiqPower") : $("vLiqFeather");
        if (v) { v.textContent = $(id).value; }
        drawLiqOverlay();
      });
    });
    $("liqStrength").addEventListener("input", function () {
      $("vLiqStrength").textContent = this.value;
      if (window.FLWarp) { FLWarp.setStrength(Number(this.value)); }
      liqRender();
    });
    $("liqOn").addEventListener("change", function () {
      if (this.checked && facePanel) { facePanel.warmFace(); }
      liqRender(); drawLiqOverlay();
    });
    $("liqUndo").onclick = function () { if (window.FLWarp && FLWarp.undo()) { draw(); } };
    $("liqRedo").onclick = function () { if (window.FLWarp && FLWarp.redo()) { draw(); } };
    $("liqClear").onclick = function () { if (window.FLWarp) { FLWarp.clear(); draw(); } };
    if ($("liqOn")) { $("liqOn").checked = true; }
    if (window.FLWarp) { FLWarp.setStrength(Number($("liqStrength").value)); }
    drawLiqOverlay();
  }
  // ---------------- ★ R11-S3 人像面板（识别/多脸/美型/磨皮在 face-panel.js） ----------------
  var lastFaceSrc = "";
  var facePanel = window.FLFacePanel ? FLFacePanel.create({
    eng: eng,
    getImg: function () { return img; },
    getView: function () { return { w: viewBaseW, h: viewBaseH }; },
    isLiqOpen: function () { return liqOpen(); },
    draw: function () { draw(); },
    liqRender: function () { liqRender(); },
    invalidateHist: function () { lastHistKey = ""; },
    markDirty: function () { if (window.FLAppState) { FLAppState.markDirty(); } }
  }) : null;
  function scanFace() { return facePanel ? facePanel.scanFace() : null; }
  function applyFace() { if (facePanel) { facePanel.apply(); } }
  function refreshFaceList() { if (facePanel) { facePanel.refreshList(); } }
  function zeroFaceSliders() { if (facePanel) { facePanel.zeroSliders(); } }
  function drawFaceOverlay() { if (facePanel) { facePanel.drawOverlay(); } }
  // ---------------- 渲染 ----------------
  // R12-M5.3：拖拽期快速管线。手指按住滑杆/画布时，rAF 合并渲染并把预览长边降到 960，
  // 暂停逐像素直方图；松手 80ms 后补一帧 2048 全分辨率，避免每 1px 都同步跑重活。
  var interactDepth = 0, fastRaf = 0, fullTimer = 0, activeInput = null;
  var perfStats = { fastFrames: 0, fullFrames: 0, fastMs: 0, fullMs: 0, lastFast: null, lastFull: null, histMs: 0 };
  function beginInteract(target) {
    interactDepth++;
    if (target && target.matches && target.matches('input[type="range"]')) { activeInput = target; }
    if (fullTimer) { clearTimeout(fullTimer); fullTimer = 0; }
  }
  function endInteract() {
    if (interactDepth === 0 && !fullTimer) { return; }
    if (interactDepth > 0) { interactDepth--; }
    if (interactDepth > 0) { return; }
    activeInput = null;
    if (fastRaf) { cancelAnimationFrame(fastRaf); fastRaf = 0; }
    if (fullTimer) { clearTimeout(fullTimer); }
    fullTimer = setTimeout(function () {
      fullTimer = 0;
      if (interactDepth === 0 && img) { renderFrame(false); }
    }, 80);
  }
  function scheduleFast() {
    if (fastRaf) { return; }
    fastRaf = requestAnimationFrame(function () {
      fastRaf = 0;
      if (interactDepth > 0 && img) { renderFrame(true); }
    });
  }
  function invalidateGeometry() {
    geomCache = { sig: "", edge: 0, canvas: null, w: 0, h: 0 };
    geomFull = { sig: "", canvas: null, w: 0, h: 0 };
    engineSrcDirty = true;
    lastImgW = 0; lastImgH = 0;
  }
  function geometryPreview(edge) {
    if (!geometry || !window.FLGeometry || !img || !window.FLGeometry.hasEdits(geometry)) { return null; }
    var sig = window.FLGeometry.sig(geometry);
    if (geomCache.canvas && geomCache.sig === sig && geomCache.edge === edge) { return geomCache; }
    var out = window.FLGeometry.compose(img.__rawCanvas || img, geometry, edge);
    if (!out || !out.canvas) { return null; }
    geomCache = { sig: sig, edge: edge, canvas: out.canvas, w: out.w, h: out.h };
    return geomCache;
  }
  function geometryFull() {
    if (!geometry || !window.FLGeometry || !img || !window.FLGeometry.hasEdits(geometry)) { return null; }
    var sig = window.FLGeometry.sig(geometry);
    if (geomFull.canvas && geomFull.sig === sig) { return geomFull; }
    var out = window.FLGeometry.compose(img.__rawCanvas || img, geometry, 0);
    if (!out || !out.canvas) { return null; }
    geomFull = { sig: sig, canvas: out.canvas, w: out.w, h: out.h };
    return geomFull;
  }
  function draw() {
    if (!img) { return; }
    if (interactDepth > 0) { scheduleFast(); return; }
    if (fullTimer) { clearTimeout(fullTimer); fullTimer = 0; }
    renderFrame(false);
  }
  function renderFrame(fast) {
    if (!img) { return; }
    if (fast) {
      perfStats.histMs = 0;
      if (window.__flHist) { window.__flHist.ms = 0; window.__flHist.fast = true; }
    }
    var perfT0 = performance.now();
    var geo = geometryPreview(fast ? 960 : 2048);
    var sc = Math.min(1, (fast ? 960 : 2048) / Math.max(img.naturalWidth, img.naturalHeight));
    var w = geo ? geo.w : Math.max(1, Math.round(img.naturalWidth * sc));
    var h = geo ? geo.h : Math.max(1, Math.round(img.naturalHeight * sc));
    var wOn = !!(window.FLWarp && $("liqOn") && $("liqOn").checked && FLWarp.hasEdits() && !peek);
    var srcKey = (img.src || "canvas") + "|" + img.naturalWidth + "x" + img.naturalHeight + (geometry ? "|g:" + window.FLGeometry.sig(geometry) : "");
    if (srcKey !== lastFaceSrc) {
      lastFaceSrc = srcKey;
      if (facePanel) { facePanel.resetForSource(srcKey); }
      else {
        if (window.FLFace) { FLFace.clear(); }
        if (window.FLWarp) { FLWarp.clearAuto(); }
        zeroFaceSliders();
        if (window.FLFace) { refreshFaceList(); }
      }
    }
    if (srcKey !== lastSrcKey || engineSrcDirty) {
      // ★ R11-S2：引擎只吃预览级纹理，避免 35MP 原图直接进 WebGL 触发整屏黑。
      // ★ R11-S4fix：预览长边由 1000 提到 2048，200% 查看不再把 1000px 纹理硬拉伸成糊。
      //   导出仍走原图分块，不受影响。
      // ★ R11-S4：RAW 例外——线性 16F 数据直接进引擎，Canvas 只用于直方图/分屏的 8-bit 预览。
      if (geo) {
        previewCv = geo.canvas;
        eng.setImage(previewCv, w, h);
      } else if (img.__raw && window.FLRaw) {
        var raw = img.__raw;
        previewCv = window.FLRaw.toCanvas(raw, 2048, 2048);
        w = previewCv.width; h = previewCv.height;
        eng.setImage(img, raw.w, raw.h);
      } else {
        if (!previewCv) { previewCv = document.createElement("canvas"); }
        if (previewCv.width !== w || previewCv.height !== h) { previewCv.width = w; previewCv.height = h; }
        var pctx = previewCv.getContext("2d");
        pctx.clearRect(0, 0, w, h);
        pctx.drawImage(img, 0, 0, w, h);
        eng.setImage(previewCv, w, h);
      }
      lastSrcKey = srcKey; engineSrcDirty = false;
    }
    if (window.FLWarp) { if (wOn) { FLWarp.sync(eng); } eng.setWarpEnabled(wOn); }
    var t0 = performance.now();
    eng.render(w, h, currentOpts(), -1, peek);
    var ms = (performance.now() - t0).toFixed(1);
    $("telLeft").textContent = (activeA ? activeA.name : "原片") + " · " + img.naturalWidth + "×" + img.naturalHeight + " · GPU " + ms + " ms";
    var gw = $("glCanvas").width, gh = $("glCanvas").height;
    // 快档期间不重算视图基准：lastImgW/H 仍保留 2048 档，松手回到全分辨率时不会触发
    // setBase() 把 viewZoom/pan 复位，照片也不会在拖拽结束时跳一下。
    if (!fast && (gw !== lastImgW || gh !== lastImgH || !viewBaseW)) { lastImgW = gw; lastImgH = gh; setBase(false); }
    var histKey = (img.src || "") + "|" + w + "x" + h + "|" + (activeA ? activeA.name : "") + "|" + (activeB ? activeB.name : "") + "|" + JSON.stringify(currentOpts());
    var histMs = 0;
    if (!fast && !liqState.drawing && histKey !== lastHistKey) {
      var histT0 = performance.now();
      renderHistogram(); lastHistKey = histKey;
      histMs = +(performance.now() - histT0).toFixed(2);
      perfStats.histMs = histMs;
    }
    if (!liqState.drawing) {
      if (maskCtl) { maskCtl.updateOverlay(); maskCtl.drawGuides(); } drawFxOverlay(); drawSplit();
      drawCurvePad(); drawFaceOverlay(); syncUIAvailability();
    }
    drawLiqOverlay();
    var totalMs = +(performance.now() - perfT0).toFixed(2);
    var rec = { ms: totalMs, renderMs: +(performance.now() - t0).toFixed(2), histMs: histMs, w: w, h: h };
    if (fast) {
      perfStats.fastFrames++; perfStats.fastMs += totalMs; perfStats.lastFast = rec;
    } else {
      perfStats.fullFrames++; perfStats.fullMs += totalMs; perfStats.lastFull = rec;
    }
    if (perfLog.on) { perfLog.frames.push({ t: perfT0, ms: totalMs }); }
  }

  // ---------------- 视图：适应 / 100% / 滚轮 / 拖动 / 分屏 ----------------
  var viewZoom = 1, viewBaseW = 0, viewBaseH = 0, viewPanX = 0, viewPanY = 0, viewActual = false;
  var splitOn = false, splitRatio = 0.5, spaceDown = false, panDrag = null, splitDrag = false, lumBins = null;
  var lastImgW = 0, lastImgH = 0, lastHistKey = "";

  function stageFitDims() {
    var g = $("glCanvas"), main = $("stageMain");
    if (!g || !g.width) { return null; }
    var mr = main.getBoundingClientRect();
    var availW = Math.max(120, main.clientWidth - 40);
    var availH = Math.max(120, Math.min(main.clientHeight, window.innerHeight - mr.top) - 52);
    var s = Math.min(availW / g.width, availH / g.height, 4);
    return { w: Math.max(60, Math.round(g.width * s)), h: Math.max(60, Math.round(g.height * s)) };
  }
  function applyView() {
    var w = $("stageWrap");
    if (!w) { return; }
    w.style.transform = "translate(" + viewPanX + "px," + viewPanY + "px) scale(" + viewZoom + ")";
    var tag = $("zoomTag");
    if (tag) {
      var pct = Math.round((viewActual ? viewZoom : viewZoom) * 100);
      tag.textContent = pct + "%" + (viewActual ? " · 像素" : "");
      tag.style.display = (viewZoom !== 1 || viewActual) ? "block" : "none";
    }
    if ($("btnZoomFit")) { $("btnZoomFit").textContent = viewActual ? "适应画布" : "100%"; }
  }
  function setBase(actual) {
    var g = $("glCanvas");
    if (!g || !g.width) { return; }
    var d = actual ? { w: g.width, h: g.height } : stageFitDims();
    if (!d) { return; }
    viewActual = !!actual;
    viewBaseW = d.w; viewBaseH = d.h;
    var w = $("stageWrap");
    w.style.width = d.w + "px"; w.style.height = d.h + "px";
    viewZoom = 1; viewPanX = 0; viewPanY = 0;
    applyView();
    drawSplit(); drawFxOverlay();
  }
  function zoomAt(clientX, clientY, factor) {
    var r = $("stageMain").getBoundingClientRect();
    var cx = clientX - (r.left + r.width / 2), cy = clientY - (r.top + r.height / 2);
    var nz = Math.max(1, Math.min(4, viewZoom * factor));
    if (nz === viewZoom) { return; }
    var dx = (cx - viewPanX) / viewZoom, dy = (cy - viewPanY) / viewZoom;
    viewPanX = cx - dx * nz;
    viewPanY = cy - dy * nz;
    viewZoom = nz;
    applyView();
  }
  function drawSplit() {
    if (!splitOn) { return; }
    var s = $("splitOv"); if (!s) { return; }
    var W = Math.max(2, viewBaseW || 600), H = Math.max(2, viewBaseH || 400);
    if (s.width !== W) { s.width = W; }
    if (s.height !== H) { s.height = H; }
    var c = s.getContext("2d");
    c.clearRect(0, 0, W, H);
    var x = Math.round(W * splitRatio);
    if (img) {
      c.save(); c.beginPath(); c.rect(0, 0, x, H); c.clip();
      var before = geometryPreview(2048) || previewCv || img;
      c.drawImage((img.__raw && previewCv) ? before : before, 0, 0, W, H);
      c.restore();
      c.fillStyle = "rgba(11,10,9,.62)";
      c.fillRect(6, 6, 78, 20);
      c.fillStyle = "rgba(237,230,218,.9)";
      c.font = "11px 'JetBrains Mono',monospace";
      c.fillText("BEFORE 原片", 12, 20);
      c.fillStyle = "rgba(11,10,9,.62)";
      c.fillRect(x + 8, 6, 96, 20);
      c.fillStyle = "rgba(216,155,82,.95)";
      c.fillText("AFTER 调色", x + 14, 20);
    }
    var line = $("splitLine");
    if (line) { line.style.left = (splitRatio * 100) + "%"; line.style.display = "block"; }
  }
  function drawFxOverlay() {
    var ov = $("fxOv"), gc = $("glCanvas");
    if (!ov || !gc) { return; }
    var on = $("histClip") && $("histClip").checked && !document.body.classList.contains("mode-easy");
    if (!on) { ov.style.display = "none"; return; }
    ov.style.display = "block";
    var W = Math.min(560, gc.width), H = Math.max(1, Math.round(W * gc.height / gc.width));
    var tmp = document.createElement("canvas"); tmp.width = W; tmp.height = H;
    var tc = tmp.getContext("2d"); tc.drawImage(gc, 0, 0, W, H);
    var d = tc.getImageData(0, 0, W, H);
    var px = d.data, nBlack = 0, nWhite = 0;
    for (var i = 0; i < px.length; i += 4) {
      var r = px[i], g = px[i + 1], b = px[i + 2];
      if (r <= 1 && g <= 1 && b <= 1) { px[i] = 48; px[i + 1] = 120; px[i + 2] = 255; px[i + 3] = 255; nBlack++; }
      else if (r >= 254 && g >= 254 && b >= 254) { px[i] = 255; px[i + 1] = 56; px[i + 2] = 40; px[i + 3] = 255; nWhite++; }
      else { px[i + 3] = 0; }
    }
    tc.putImageData(d, 0, 0);
    if (ov.width !== Math.max(2, viewBaseW)) { ov.width = Math.max(2, viewBaseW); }
    if (ov.height !== Math.max(2, viewBaseH)) { ov.height = Math.max(2, viewBaseH); }
    var c = ov.getContext("2d");
    c.clearRect(0, 0, ov.width, ov.height);
    c.imageSmoothingEnabled = false;
    c.drawImage(tmp, 0, 0, ov.width, ov.height);
    if ($("histoTip")) { $("histoTip").textContent = "RGB + 亮度 · 死黑 " + nBlack + " px · 死白 " + nWhite + " px"; }
  }
  function bindStageView() {
    var main = $("stageMain"), w = $("stageWrap");
    main.addEventListener("wheel", function (e) {
      if (!img) { return; }
      e.preventDefault();
      zoomAt(e.clientX, e.clientY, e.deltaY < 0 ? 1.18 : 1 / 1.18);
    }, { passive: false });
    main.addEventListener("pointerdown", function (e) {
      if (!img) { return; }
      var maskOpen = $("secMask") && $("secMask").classList.contains("open");
      var wantPan = e.button === 1 || spaceDown || (e.button === 0 && !maskOpen && (viewZoom > 1 || viewActual));
      if (!wantPan) { return; }
      if (e.target && e.target.id === "splitLine") { return; }
      panDrag = { x: e.clientX, y: e.clientY, px: viewPanX, py: viewPanY };
      main.classList.add("panning");
      main.setPointerCapture && main.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    main.addEventListener("pointermove", function (e) {
      if (splitDrag) {
        var r = w.getBoundingClientRect();
        var ratio = (e.clientX - r.left) / Math.max(1, r.width);
        splitRatio = Math.max(0.05, Math.min(0.95, ratio));
        drawSplit();
        return;
      }
      if (!panDrag) { return; }
      viewPanX = panDrag.px + (e.clientX - panDrag.x);
      viewPanY = panDrag.py + (e.clientY - panDrag.y);
      applyView();
    });
    function endPan() { panDrag = null; splitDrag = false; main.classList.remove("panning"); }
    main.addEventListener("pointerup", endPan);
    main.addEventListener("pointercancel", endPan);
    if ($("splitLine")) {
      $("splitLine").addEventListener("pointerdown", function (e) {
        splitDrag = true; e.stopPropagation(); e.preventDefault();
      });
    }
    window.addEventListener("keydown", function (e) {
      if (e.code === "Space" && !e.repeat && !/INPUT|SELECT|TEXTAREA/.test((e.target.tagName || ""))) {
        spaceDown = true; main.classList.add("spacepan"); e.preventDefault();
      }
    });
    window.addEventListener("keyup", function (e) {
      if (e.code === "Space") { spaceDown = false; main.classList.remove("spacepan"); }
    });
    if ($("btnZoomFit")) {
      $("btnZoomFit").onclick = function () { setBase(!viewActual); };
    }
    if ($("btnSplit")) {
      $("btnSplit").onclick = function () {
        splitOn = !splitOn;
        this.textContent = splitOn ? "关闭分屏" : "分屏对比";
        $("splitOv").style.display = splitOn ? "block" : "none";
        $("splitLine").style.display = splitOn ? "block" : "none";
        if (splitOn) { drawSplit(); } else { $("splitOv").getContext("2d").clearRect(0, 0, $("splitOv").width, $("splitOv").height); }
      };
    }
    if ($("histClip")) { $("histClip").addEventListener("change", function () { drawFxOverlay(); }); }
    window.addEventListener("resize", function () { if (img) { setBase(viewActual); } });
  }
  function renderSmall(opts, w) {
    var geo = geometryPreview(Math.max(w || 480, 960));
    if (geo) {
      var resG = tiledWithWarp(geo.w, geo.h, Math.max(geo.w, geo.h), geo.canvas);
      return resG.canvas;
    }
    var h = Math.round(w * (img.naturalHeight / img.naturalWidth));
    var res = tiledWithWarp(w, h, Math.max(w, h));
    return res.canvas;
  }

  // ---------------- 模板 ----------------
  function renderTplUI() {
    var box = $("tplList"); box.innerHTML = "";
    window.FLPresetPack.TEMPLATES.forEach(function (t) {
      var d = document.createElement("div");
      d.className = "tpl-card" + (curTpl && curTpl.id === t.id ? " on" : "");
      d.innerHTML = "<b>" + t.name + "</b><small>" + t.desc + "</small>";
      var row = document.createElement("div");
      row.className = "tpl-row";
      var b1 = document.createElement("button");
      b1.className = "mini primary"; b1.textContent = "一键应用";
      b1.onclick = function () { applyTemplate(t); };
      var b2 = document.createElement("button");
      b2.className = "mini"; b2.textContent = "打包 .flpack";
      b2.onclick = function () { downloadPack(t); };
      row.appendChild(b1); row.appendChild(b2);
      d.appendChild(row);
      box.appendChild(d);
    });
  }

  function syncSeedUI() {
    var lab = $("reseedSeed");
    if (lab) { lab.textContent = "当前格种子 " + renderSeed; }
    var tb = $("btnReseed");
    if (tb) { tb.title = "当前格种子 " + renderSeed + "；点击刷新漏光、划痕、颗粒和纸纹"; }
  }

  // ★ R11-S8：换一格底片。只换 seed，不改任何调色参数；走历史栈，Ctrl+Z 可回原格。
  function reseedFilm() {
    var old = renderSeed, n = old, guard = 0;
    while (n === old && guard < 24) {
      if (window.crypto && window.crypto.getRandomValues) {
        var buf = new Uint32Array(1); window.crypto.getRandomValues(buf);
        n = 1 + (buf[0] % 2147483646);
      } else {
        n = 1 + Math.floor(Math.random() * 2147483645);
      }
      guard++;
    }
    if (n === old) { n = old + 1; if (n > 2147483647) { n = 1; } }
    renderSeed = n;
    syncSeedUI();
    if (window.FLAppState) { FLAppState.markDirty("seed"); }
    draw();
    if (window.__flThumbRefresh) { window.__flThumbRefresh(); }
    histCommit();
    if ($("telRight")) { $("telRight").textContent = "换一格底片 · 种子 " + renderSeed; }
    return renderSeed;
  }

  function applyTemplate(t) {
    histHold++;
    try {
      curTpl = t;
      // ★ R11-S7：模板/导入包一律走完整默认值归一化；旧模板缺的键（含 R11-S6 新参数）归零，
      //   切换模板不再把上一套的阴影染色/三原色/分离染色残留带过来。
      applyOpts(window.FLPresetPack.optsOf(t, {}), true);
      var l = t.lutId ? lutById(t.lutId) : null;
      if (l) { selectA(l); } else { selectA(null); }
      var lb = t.lutIdB ? lutById(t.lutIdB) : null;
      if (lb) { selectB(lb); } else { selectB(null); }
      curFrame = t.frame || "none";
      $("selFrame").value = curFrame;
      $("frameOn").checked = !!t.frame && t.frame !== "none";
      var st = t.stamp || {};
      $("stampOn").checked = !!st.on;
      if ($("stampColor")) { $("stampColor").value = st.color || "#e9dcc0"; }
      if ($("stampPos")) { $("stampPos").value = st.pos || "br"; }
      if ($("stampDate")) { $("stampDate").value = st.date || todayLocal(); }
      $("framePrev").style.display = "none";
      syncEasyFromPro();
      syncUIAvailability();
      renderTplUI();
      $("telRight").textContent = "已套用模板：" + t.name;
      draw();
      if (window.__flThumbRefresh) { window.__flThumbRefresh(); }
    } finally {
      histHold--; histCommit();
    }
  }

  // ★ R11-S7：极简常用场景里的「电影青橙」直接套模板，不是只动一两个滑杆。
  document.querySelectorAll("[data-tpl]").forEach(function (b) {
    b.onclick = function () { applyTemplate(window.FLPresetPack.templateById(b.getAttribute("data-tpl"))); };
  });
  if ($("btnReseed")) { $("btnReseed").onclick = reseedFilm; }
  if ($("btnReseedEasy")) { $("btnReseedEasy").onclick = reseedFilm; }

  function downloadPack(t) {
    var txt = window.FLPresetPack.pack(t, { lutName: lutById(t.lutId) ? lutById(t.lutId).name : null });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([txt], { type: "application/json" }));
    a.download = "filmlab_" + t.id + ".flpack";
    a.click();
    $("telRight").textContent = "模板已打包：" + t.name + ".flpack";
  }

  // ★ R10-S1：把「当前所有滑杆 + HSL/曲线/色轮/去朦胧」打包成 .flpack（旧版导入仍兼容：缺键归零）
  function downloadPackCurrent() {
    var base = curTpl || {};
    var fo = frameOpts();
    var tpl = {
      id: String(base.id || "current") + "_cur",
      name: (base.name || "自定义") + " · 当前参数",
      tag: base.tag || "参数", desc: base.desc || "",
      lutId: base.lutId || (activeA ? activeA.id : null),
      lutIdB: activeB ? activeB.id : null,
      frame: fo.frame, stamp: packStamp(),
      opts: currentOpts()
    };
    var txt = window.FLPresetPack.pack(tpl, { lutName: activeA ? activeA.name : null,
      lutNameB: activeB ? activeB.name : null });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([txt], { type: "application/json" }));
    a.download = "filmlab_current.flpack";
    a.click();
    $("telRight").textContent = "已打包当前参数（含 R10 精修）：filmlab_current.flpack";
  }

  // ---------------- 盲盒 ----------------
  var blindLayout = null;

  // ★ R10-S1：.cube 仍是「仅色彩项」（3D LUT 装不下逐像素的 Dehaze/曲线/色轮/HS 带），
  // 盲盒的烘片、取样、真校验统一走这个子集，避免「格子开了精修、cube 没开」的假失配。
  function cubeSubset(o) {
    var c = {};
    for (var k in o) { if (Object.prototype.hasOwnProperty.call(o, k)) { c[k] = o[k]; } }
    c.dehaze = 0; c.hsl = null; c.wheels = null; c.curves = null;
    return c;
  }

  function runBlind(opt) {
    if (!img) { return null; }
    opt = opt || {};
    var seed = Number(opt.seed) || Number($("blindSeed").value) || 20261127;
    var cellW = Number(opt.cellW) || 190;
    var ids = luts.slice(0, 10).map(function (l) { return l.id; });
    var base = cubeSubset(currentOpts());
    blindVars = window.FLBlindBox.variants(ids, base, seed, 9);

    var sheetCanvas = window.FLBlindBox.sheet(function (v, w) {
      var l = lutById(v.lutId);
      var st = getStrip(l);
      eng.setLutStrip(1, st.size, st.strip);
      var o = cubeSubset(window.FLPresetPack.merge(currentOpts(), v.opts));
      o.dualEnabled = false;
      var c = renderSmall(o, w);
      if (activeA) { var stA = getStrip(activeA); eng.setLutStrip(1, stA.size, stA.strip); }
      return c;
    }, blindVars, { cellW: cellW, cols: 3 });

    var cv = $("blindCanvas");
    cv.width = sheetCanvas.width; cv.height = sheetCanvas.height;
    cv.style.display = "block";
    cv.getContext("2d").drawImage(sheetCanvas, 0, 0);
    blindLayout = sheetCanvas.layout; // 命中以此为准，不另算
    $("telRight").textContent = "印相盲盒 · 种子 " + seed + " · 9 格待选";
    return blindLayout;
  }

  function applyBlindIdx(i) {
    if (!blindVars || !blindVars[i]) { return null; }
    var v = blindVars[i], l = lutById(v.lutId);
    applyOpts(window.FLPresetPack.merge(currentOpts(), v.opts));
    if (l) { selectA(l); }
    draw();
    return { label: v.label, tag: v.tag, lut: v.lutId, idx: i };
  }

  function pickBlind(ev) {
    if (!blindVars || !blindLayout) { return; }
    var cv = $("blindCanvas");
    var rect = cv.getBoundingClientRect();
    var x = (ev.clientX - rect.left) / rect.width * cv.width;
    var y = (ev.clientY - rect.top) / rect.height * cv.height;
    var i = window.FLBlindBox.hitTest(blindLayout, x, y);
    if (i < 0) { return; }
    var r = applyBlindIdx(i);
    if (r) { $("telRight").textContent = "已选印相 " + r.label + " · " + r.tag; }
  }

  // ---------------- 参考图匹配 ----------------
  function refMatch(file) {
    var rdImg = new Image();
    rdImg.onload = function () {
      function statsOf(im) {
        var c = document.createElement("canvas"); c.width = 96; c.height = 96;
        var ctx = c.getContext("2d"); ctx.drawImage(im, 0, 0, 96, 96);
        return window.FLLutTools.analyzeRgbaStats(ctx.getImageData(0, 0, 96, 96).data, 96 * 96);
      }
      var sSrc = statsOf(img), sRef = statsOf(rdImg);
      var mg = window.FLLutTools.synthesizeMatchedGrid(sSrc, sRef, 17);
      var simItem = { id: "sim_" + Date.now(), name: "仿色 · " + file.name, tag: "Reinhard lαβ 17³", grid: mg };
      luts.unshift(simItem);

      var vec = window.FLLutTools.probeVector(mg);
      var top3 = [];
      var idx = (libVecEntries && libVecEntries.length) ? libVecEntries : (window.FLLutIndex || []);
      // ★ R11-2：参考图 TOP3 只在「精选库」里匹配（不再从 703 支里挑冷门变体）
      if (!libVariants && window.FLCuratedLuts && window.FLCuratedLuts.length) {
        var cnames = {};
        window.FLCuratedLuts.forEach(function (c) { cnames[c.name] = 1; });
        idx = idx.filter(function (e) { return !!cnames[e.n]; });
      }
      if (idx.length) { top3 = window.FLLutTools.rankIndex(vec, idx, 3); }
      if (!top3.length) {
        top3 = window.FLLutTools.findTopArchiveMatches(mg, luts.slice(1), getGrid, 3).map(function (m) {
          return { name: m.item.name, sim: m.sim, lutId: m.item.id };
        });
      }
      $("matchBox").style.display = "flex";
      $("matchInfo").textContent = (mg.isMono ? "黑白参考" : "彩色参考") + " · 抬黑 " + Math.round(mg.blackFloor * 100) + "% · 库内 " + (idx.length) + " 支精选";
      $("matchSwatches").innerHTML = sRef.swatches.map(function (c) { return "<i style='background:" + c + "'></i>"; }).join("");
      $("matchTop3").innerHTML = top3.map(function (m) {
        return "<button type='button' class='mini'>" + m.name + " (" + m.sim + "%)</button>";
      }).join("");
      var btns = $("matchTop3").querySelectorAll("button");
      top3.forEach(function (m, i) {
        btns[i].onclick = function () { applyMatched(m); };
      });
      window._lastTop3 = top3;
      selectA(simItem);
    };
    rdImg.src = URL.createObjectURL(file);
  }

  /** 点 TOP3：能找到同名自制 LUT 就切过去，否则把库里的 LUT 名字记下来（不强行加载 703 支） */
  function applyMatched(m) {
    if (m.lutId && lutById(m.lutId)) { selectA(lutById(m.lutId)); $("telRight").textContent = "已套用 " + m.name; return; }
    var hit = null;
    if (m.path) { hit = { path: m.path, name: m.name }; }
    if (!hit) {
      for (var i = 0; i < libLuts.length; i++) { if (libLuts[i].name === m.name) { hit = libLuts[i]; break; } }
    }
    if (!hit) {
      for (var j = 0; libVecEntries && j < libVecEntries.length; j++) { if (libVecEntries[j].n === m.name && libVecEntries[j].path) { hit = { path: libVecEntries[j].path, name: m.name }; break; } }
    }
    if (hit) { loadLibEntry(hit); return; }
    $("telRight").textContent = "库里没找到同名文件：" + m.name;
  }

  // ---------------- 装裱 ----------------
  function renderFrameOptions() {
    var sel = $("selFrame");
    sel.innerHTML = "<option value='none'>不套边框</option>" + window.FLLutFrames.FRAMES.map(function (f) {
      return "<option value='" + f.id + "'>" + f.name + " — " + f.desc + "</option>";
    }).join("");
    sel.value = curFrame;
  }

  function todayLocal() {
    var d = new Date();
    var p = function (n) { return (n < 10 ? "0" : "") + n; };
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
  }

  function stampCfg() {
    return {
      on: $("stampOn").checked,
      text: window.FLLutFrames.stampText(new Date(($("stampDate").value || "") + "T12:00:00"), "ymd"),
      color: $("stampColor").value,
      pos: $("stampPos").value,
      scale: 2.2
    };
  }
  // .flpack 存的是可逆的日期字段；stampCfg 的 text 只给渲染层用
  function packStamp() {
    return {
      on: $("stampOn") ? !!$("stampOn").checked : false,
      color: $("stampColor") ? $("stampColor").value : "#e9dcc0",
      pos: $("stampPos") ? $("stampPos").value : "br",
      date: $("stampDate") ? $("stampDate").value : "",
      textOn: $("textOn") ? !!$("textOn").checked : false,
      text: $("textVal") ? $("textVal").value : "",
      textPos: $("textPos") ? $("textPos").value : "br",
      textFont: $("textFont") ? $("textFont").value : "sans",
      textColor: $("textColor") ? $("textColor").value : "ivory",
      textCustom: $("textCustom") ? $("textCustom").value : "#efe7d8",
      textSize: $("textSize") ? Number($("textSize").value) : 50,
      textOpacity: $("textOpacity") ? Number($("textOpacity").value) : 82
    };
  }

  function frameTextCfg() {
    var on = $("textOn") ? !!$("textOn").checked : false;
    var color = $("textColor") ? $("textColor").value : "ivory";
    if (color === "custom") { color = $("textCustom") ? $("textCustom").value : "#efe7d8"; }
    return {
      on: on,
      text: $("textVal") ? $("textVal").value : "",
      pos: $("textPos") ? $("textPos").value : "br",
      font: $("textFont") ? $("textFont").value : "sans",
      color: color,
      size: $("textSize") ? Number($("textSize").value) : 50,
      opacity: $("textOpacity") ? Number($("textOpacity").value) : 82,
      film: activeA ? activeA.name : "",
      date: $("stampDate") ? $("stampDate").value : todayLocal()
    };
  }

  function frameOpts() {
    return {
      frame: $("frameOn").checked ? ($("selFrame").value || "none") : "none",
      stamp: stampCfg(),
      text: frameTextCfg(),
      stock: { on: $("frameOn").checked && !!activeA, text: activeA ? activeA.name : "", color: "#e9dcc0" },
      seed: renderSeed
    };
  }

  function previewFrame() {
    if (!img) { return; }
    var base = renderSmall(currentOpts(), 420);
    var cv = window.FLLutFrames.compose(base, frameOpts());
    var out = $("framePrev");
    out.style.display = "block";
    out.width = cv.width; out.height = cv.height;
    out.getContext("2d").drawImage(cv, 0, 0);
  }

  // ---------------- 文件与按钮 ----------------
  // 冷启动不再注入 960×640 几何测试图；手机端由 FLMobileUI 的暗房空态接管，
  // 桌面端保持空舞台，等用户从相册 / 相机 / 拖拽导入真实底片。

  var binds = [["strength", "vStr"], ["lutOpacity", "vLutOp"], ["exposure", "vExp"], ["fade", "vFade"], ["toeAmt", "vToe"],
    ["toeB", "vToeB"], ["hiDesat", "vHiD"], ["colorChrome", "vChr"], ["vibrance", "vVib"], ["contrast", "vCon"],
    ["clarity", "vClar"], ["halation", "vHal"], ["haloEdge", "vHalE"], ["diffusion", "vDif"], ["grain", "vGrn"],
    ["vignette", "vVig"], ["leak", "vLeak"], ["dust", "vDust"], ["chromatic", "vChrA"], ["dualMix", "vDualMix"],
    ["temp", "vTemp"], ["tint", "vTint"], ["highlight", "vHi"], ["shadow", "vSh"], ["white", "vWh"], ["black", "vBk"],
    ["saturation", "vSat"], ["sharpAmt", "vShA"], ["sharpRadius", "vShR"], ["sharpMask", "vShM"],
    ["nrLuma", "vNrL"], ["nrChroma", "vNrC"], ["grainScale", "vGrainSz"], ["vigRadius", "vVigR"],
    ["vigRound", "vVigRnd"], ["vigFeather", "vVigF"], ["halRadius", "vHalR"], ["bwGrade", "vBwGrade"],
    ["halThr", "vHalThr"], ["halHue", "vHalHue"], ["emulsionSoft", "vEmulSoft"], ["splitAmt", "vSplitAmt"],
    ["shdCR", "vShdCR"], ["shdBY", "vShdBY"], ["hiCR", "vHiCR"], ["hiBY", "vHiBY"],
    ["camRH", "vCamRH"], ["camRS", "vCamRS"], ["camGH", "vCamGH"], ["camGS", "vCamGS"],
    ["camBH", "vCamBH"], ["camBS", "vCamBS"], ["shTint", "vShTint"]];
  function fmt(id) {
    var val = $(id).value;
    if (id === "exposure") { return (val / 10).toFixed(1); }
    if (id === "sharpRadius" || id === "grainScale") { return (Number(val) / 10).toFixed(1); }
    if (id === "vigRadius" || id === "vigFeather") { return Number(val).toFixed(2); }
    if (id === "halRadius") { return String(Math.round(Number(val))); }
    if (id === "halThr") { return Number(val) > 0 ? String(Math.round(150 + Number(val) * 0.96)) : "自动"; }
    if (id === "splitAmt" || id === "emulsionSoft") { return String(Math.round(Number(val))) + "%"; }
    return val;
  }
  binds.forEach(function (b) {
    $(b[0]).addEventListener("input", function () {
      $(b[1]).textContent = fmt(b[0]);
      syncUIAvailability(); draw();
    });
  });
  ["dualOn", "selDualMode", "grainMono", "leakStyle", "useDarkroom", "useSplit", "bwFilter", "bwTone", "grainStyle", "linOn", "linLutDomain"]
    .forEach(function (id) { $(id).addEventListener("change", function () { syncUIAvailability(); draw(); }); });
  [["pushPull", "vPush"], ["baseFog", "vFog"], ["printAmt", "vPrintAmt"], ["dyeDensity", "vDye"], ["blackMist", "vMist"], ["optVig", "vOptVig"]].forEach(function (b) {
    var e = $(b[0]); if (!e) { return; }
    e.addEventListener("input", function () { $(b[1]).textContent = b[0] === "pushPull" ? (Number(e.value) / 10).toFixed(1) : e.value; draw(); });
  });
  if ($("printPaper")) { $("printPaper").addEventListener("change", function () { $("vPaper").textContent = $("printPaper").selectedOptions[0].textContent; draw(); }); }
  ["frameOn", "selFrame", "stampOn", "stampColor", "stampPos", "stampDate", "textOn", "textVal", "textPos", "textFont", "textColor", "textCustom", "textSize", "textOpacity"].forEach(function (id) {
    if (!$(id)) { return; }
    $(id).addEventListener("change", function () {
      // ★ R12-M2：文字色预设与色块预览联动；选「曜石黑」时色块不能还停米白。
      if (id === "textColor" && $("textCustom")) {
        var presetHex = { ivory: "#efe7d8", black: "#11100e", orange: "#d45d2a", amber: "#d89b52" }[$("textColor").value];
        if (presetHex) { $("textCustom").value = presetHex; }
      }
      if ($("framePrev")) { $("framePrev").style.display = "none"; }
      if (id === "textSize" && $("vTextSize")) { $("vTextSize").textContent = $("textSize").value; }
      if (id === "textOpacity" && $("vTextOpacity")) { $("vTextOpacity").textContent = $("textOpacity").value; }
    });
    if (id === "textSize" || id === "textOpacity") {
      $(id).addEventListener("input", function () {
        var lab = $(id === "textSize" ? "vTextSize" : "vTextOpacity");
        if (lab) { lab.textContent = $(id).value; }
      });
    }
  });
  $("selLutB").addEventListener("change", function () {
    var f = lutById($("selLutB").value);
    if (f) { selectB(f); }
  });

  $("btnEasy").onclick = function () { setMode("easy"); };
  $("btnPro").onclick = function () { setMode("pro"); };
  // ★ R11-S5：极简左栏双标签。默认胶片库；模板/盲盒与胶片库互斥，切回专业时库始终可见。
  var easyTabCur = "lib";
  function showEasyTab(which, noRender) {
    easyTabCur = (which === "tpl") ? "tpl" : "lib";
    var tpl = $("easyTplPanel"), lib = $("libWrap");
    if (tpl) { tpl.classList.toggle("off", easyTabCur !== "tpl"); }
    if (lib) { lib.classList.toggle("off", easyTabCur !== "lib"); }
    if ($("easyTabLib")) { $("easyTabLib").className = easyTabCur === "lib" ? "on" : ""; }
    if ($("easyTabTpl")) { $("easyTabTpl").className = easyTabCur === "tpl" ? "on" : ""; }
    if (easyTabCur === "lib" && !noRender) { loadLibOnce(); renderLib(); }
  }
  function setMode(m) {
    $("app").className = "app mode-" + m;
    $("modeBadge").textContent = m === "easy" ? "极简" : "专业";
    $("btnEasy").className = m === "easy" ? "on" : "";
    $("btnPro").className = m === "pro" ? "on" : "";
    if ($("chkPro")) { $("chkPro").checked = (m === "pro"); }
    relocateCore(m);
    syncEasyFromPro();
    if (window.FLUI) { FLUI.setMode(m); }
    if (m === "easy") {
      showEasyTab(easyTabCur, true);
    } else {
      if ($("libWrap")) { $("libWrap").classList.remove("off"); }
      if ($("easyTplPanel")) { $("easyTplPanel").classList.add("off"); }
    }
    if (m === "pro") { renderLutUI(); loadLibOnce(); }
  }
  if ($("easyTabLib")) { $("easyTabLib").onclick = function () { showEasyTab("lib"); }; }
  if ($("easyTabTpl")) { $("easyTabTpl").onclick = function () { showEasyTab("tpl"); }; }

  // ★ R11-S4：极简 6 滑杆只做「视图层」，实际仍写回既有参数控件，避免大改 currentOptsRaw。
  var EASY_MAP = {
    ezLut: "lutOpacity", ezExp: "exposure", ezGrain: "grain",
    ezHal: "halation", ezFade: "fade", ezVig: "vignette"
  };
  function easyLabel(id) {
    var e = $(id); if (!e) { return; }
    var t = EASY_MAP[id], src = $(t);
    var v = src ? Number(src.value) : 0;
    var lab = $("vEz" + (id === "ezLut" ? "Lut" : id === "ezExp" ? "Exp" : id === "ezGrain" ? "Grain" : id === "ezHal" ? "Hal" : id === "ezFade" ? "Fade" : "Vig"));
    if (lab) { lab.textContent = id === "ezExp" ? (v / 10).toFixed(1) : String(Math.round(v)); }
  }
  function syncEasyFromPro() {
    Object.keys(EASY_MAP).forEach(function (id) {
      var e = $(id), src = $(EASY_MAP[id]);
      if (e && src) { e.value = src.value; }
      easyLabel(id);
    });
  }
  function bindEasy() {
    Object.keys(EASY_MAP).forEach(function (id) {
      var e = $(id); if (!e) { return; }
      e.addEventListener("input", function () {
        var t = $(EASY_MAP[id]); if (!t) { return; }
        t.value = e.value;
        t.dispatchEvent(new Event("input", { bubbles: true }));
        t.dispatchEvent(new Event("change", { bubbles: true }));
        easyLabel(id);
      });
    });
  }
  bindEasy();

  // ★ R11-S5：一键胶片测光。采样“未调色”的 previewCv（RAW 为 toCanvas 预览），
  //   只写 exposure / highlight / shadow / white 四个既有控件，不动 R8 封板文件。
  function sourceToneStats() {
    var src = null;
    if (previewCv && previewCv.width) { src = previewCv; }
    else if (img && img.__rawCanvas) { src = img.__rawCanvas; }
    else if (img && img.naturalWidth) { src = img; }
    if (!src) { return null; }
    var sw = 192, sh = Math.max(1, Math.round(sw * (src.height || src.naturalHeight || 1) / (src.width || src.naturalWidth || 1)));
    var cv = document.createElement("canvas"); cv.width = sw; cv.height = sh;
    var cx = cv.getContext("2d", { willReadFrequently: true });
    try { cx.drawImage(src, 0, 0, sw, sh); } catch (e) { return null; }
    var data;
    try { data = cx.getImageData(0, 0, sw, sh).data; } catch (e) { return null; }
    var hist = new Uint32Array(256), n = 0, i, lum;
    for (i = 0; i < data.length; i += 4) {
      lum = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
      if (lum < 0) { lum = 0; } if (lum > 255) { lum = 255; }
      hist[lum]++; n++;
    }
    if (!n) { return null; }
    function q(p) { var target = n * p, acc = 0; for (var j = 0; j < 256; j++) { acc += hist[j]; if (acc >= target) { return j; } } return 255; }
    return { p05: q(.05), p50: q(.50), p95: q(.95), p99: q(.99), n: n };
  }
  function setProRange(id, v) {
    var e = $(id); if (!e) { return; }
    v = Math.round(v);
    if (Number(e.value) === v) { return; }
    e.value = v;
    e.dispatchEvent(new Event("input", { bubbles: true }));
    e.dispatchEvent(new Event("change", { bubbles: true }));
  }
  function smartMeter(silent) {
    var s = sourceToneStats();
    if (!s) {
      if ($("smartTip")) { $("smartTip").textContent = "先打开照片，再按测光。"; }
      return null;
    }
    var ev = 0;
    if (s.p50 < 76) { ev = Math.min(1.45, Math.log2(104 / Math.max(8, s.p50))); }
    else if (s.p50 > 176) { ev = Math.max(-1.45, Math.log2(132 / s.p50)); }
    else if (s.p50 < 88) { ev = 0.24; }
    if (s.p99 >= 245 && ev > 0) { ev = Math.min(ev, 0.28); }
    ev = Math.max(-1.6, Math.min(1.45, ev));

    // 高光保护：按“加完曝光后的 p99”估，超过 235 就往回压；
    // 只借 highlight 负值，不碰 R8 的 fl_grade.js。
    var effHi = s.p99 * Math.pow(2, Math.max(0, ev));
    var hi = 0;
    if (effHi > 235) { hi = -Math.min(58, Math.max(10, Math.round((effHi - 232) * 1.15))); }
    else if (s.p99 >= 252 && ev <= 0) { hi = -24; }
    var shadow = 0, white = 0;
    if (s.p05 <= 2 && ev > 0.55) { shadow = 6; }
    if (effHi > 248) { white = -12; }

    setProRange("exposure", ev * 10);
    setProRange("highlight", hi);
    setProRange("shadow", shadow);
    setProRange("white", white);
    syncEasyFromPro();
    if (!silent) {
      var tag = ev > 0.12 ? "偏暗" : (ev < -0.12 ? "偏亮" : "曝光居中");
      if ($("smartTip")) {
        $("smartTip").textContent = "原图" + tag + " · EV " + (ev >= 0 ? "+" : "") + ev.toFixed(1) + " · 高光保护 " + hi + " · 采样 " + s.n + "px";
      }
      if ($("telRight")) { $("telRight").textContent = "极简测光：EV " + (ev >= 0 ? "+" : "") + ev.toFixed(1) + " · 高光 " + hi; }
      draw();
    }
    histCommit();
    return { ev: +ev.toFixed(2), hi: hi, shadow: shadow, white: white, p05: s.p05, p50: s.p50, p95: s.p95, p99: s.p99, n: s.n };
  }
  if ($("btnSmartMeter")) { $("btnSmartMeter").onclick = function () { smartMeter(false); }; }
  if ($("btnSettings")) {
    $("btnSettings").onclick = function (ev) {
      ev.stopPropagation();
      $("setMenu").className = $("setMenu").className.indexOf("open") >= 0 ? "" : "open";
    };
  }
  if ($("chkPro")) { $("chkPro").onchange = function () { setMode(this.checked ? "pro" : "easy"); }; }

  var SCENES = {
    mag: { lutOpacity: 55, fade: 30, grain: 38, halation: 15, vignette: 25, exposure: 0, temp: 0 },
    jp: { lutOpacity: 35, fade: 20, grain: 24, halation: 22, vignette: 10, exposure: 5, temp: -6 },
    cream: { lutOpacity: 45, fade: 12, grain: 18, halation: 42, vignette: 15, exposure: 8, temp: 8 },
    night: { lutOpacity: 72, fade: 45, grain: 55, halation: 62, vignette: 42, exposure: -5, temp: -10 },
    warm: { lutOpacity: 50, fade: 25, grain: 30, halation: 26, vignette: 28, exposure: 3, temp: 16 },
    mono: { lutOpacity: 0, fade: 32, grain: 58, halation: 18, vignette: 35, exposure: 2, temp: 0, mono: true }
  };
  function applyScene(k) {
    var s = SCENES[k]; if (!s) { return; }
    Object.keys(s).forEach(function (id) {
      if (id === "mono") { if ($("grainMono")) { $("grainMono").checked = true; } return; }
      var e = $(id); if (!e) { return; }
      e.value = s[id];
      e.dispatchEvent(new Event("input", { bubbles: true }));
      e.dispatchEvent(new Event("change", { bubbles: true }));
    });
    syncEasyFromPro();
    $("telRight").textContent = "场景包：" + ({"mag":"杂志褪色","jp":"日系空气","cream":"奶油高光","night":"电影夜景","warm":"复古暖调","mono":"重磅黑白"}[k] || k);
    draw();
    histCommit();
  }
  document.querySelectorAll("[data-scene]").forEach(function (b) {
    b.onclick = function () { applyScene(b.getAttribute("data-scene")); };
  });

  // ★ R11-S6：相机三原色校准预设（不是套 LUT，是动底层基色矩阵）
  var CAL_PRESETS = {
    teal: { camRH: 8, camRS: 10, camGH: -6, camGS: -8, camBH: -28, camBS: 18, shTint: -12 },
    fuji: { camRH: -6, camRS: -4, camGH: -12, camGS: 6, camBH: 20, camBS: 12, shTint: 8 },
    warm: { camRH: 16, camRS: 8, camGH: -4, camGS: -10, camBH: -18, camBS: -4, shTint: -6 },
    zero: { camRH: 0, camRS: 0, camGH: 0, camGS: 0, camBH: 0, camBS: 0, shTint: 0 }
  };
  function applyCal(k) {
    var p = CAL_PRESETS[k]; if (!p) { return; }
    Object.keys(p).forEach(function (id) { setProRange(id, p[id]); });
    draw();
    if ($("telRight")) { $("telRight").textContent = "相机三原色校准：" + ({ teal: "电影青橙", fuji: "富士蓝绿", warm: "复古暖红", zero: "归零" }[k] || k); }
    histCommit();
  }
  document.querySelectorAll("[data-cal]").forEach(function (b) {
    b.onclick = function () { applyCal(b.getAttribute("data-cal")); };
  });

  var SPLIT_PRESETS = {
    cross: { shdCR: -30, shdBY: 14, hiCR: 26, hiBY: 12 },
    teal: { shdCR: -26, shdBY: 16, hiCR: 18, hiBY: 6 },
    warm: { shdCR: -8, shdBY: 6, hiCR: 30, hiBY: 18 },
    zero: { shdCR: 0, shdBY: 0, hiCR: 0, hiBY: 0 }
  };
  function applySplitPreset(k) {
    var p = SPLIT_PRESETS[k]; if (!p) { return; }
    if ($("useSplit")) { $("useSplit").checked = true; }
    Object.keys(p).forEach(function (id) { setProRange(id, p[id]); });
    if ($("splitAmt") && Number($("splitAmt").value) === 0) { setProRange("splitAmt", 100); }
    syncUIAvailability(); draw();
    if ($("telRight")) { $("telRight").textContent = "分离染色：" + ({ cross: "正片负冲", teal: "电影青橙", warm: "复古暖红", zero: "归零" }[k] || k); }
    histCommit();
  }
  document.querySelectorAll("[data-split]").forEach(function (b) {
    b.onclick = function () { applySplitPreset(b.getAttribute("data-split")); };
  });

  $("btnPeek").addEventListener("pointerdown", function () { peek = true; draw(); });
  // ★ R11-S6：极简模式长按画布看原图（不按按钮也能比较，松手回退）
  var lpTimer = null, lpX = 0, lpY = 0, lpOn = false;
  function lpCancel() {
    if (lpTimer) { clearTimeout(lpTimer); lpTimer = null; }
    if (lpOn) { lpOn = false; peek = false; draw(); }
  }
  if ($("stageWrap")) {
    $("stageWrap").addEventListener("pointerdown", function (e) {
      if (!document.getElementById("app") || document.getElementById("app").className.indexOf("mode-easy") < 0 || e.button !== 0) { return; }
      lpX = e.clientX; lpY = e.clientY;
      if (lpTimer) { clearTimeout(lpTimer); }
      lpTimer = setTimeout(function () {
        lpTimer = null; lpOn = true; peek = true; draw();
      }, 320);
    });
    $("stageWrap").addEventListener("pointermove", function (e) {
      if (lpTimer && (Math.abs(e.clientX - lpX) + Math.abs(e.clientY - lpY)) > 8) { clearTimeout(lpTimer); lpTimer = null; }
    });
    ["pointerup", "pointercancel", "pointerleave"].forEach(function (ev) {
      $("stageWrap").addEventListener(ev, lpCancel);
    });
  }
  if ($("histClip")) { $("histClip").addEventListener("change", function () { renderHistogram(); }); }
  window.addEventListener("pointerup", function () { if (peek && !peekLocked) { peek = false; draw(); } });
  $("btnImg").onclick = function () {
    if (window.FLMobileUI && typeof window.FLMobileUI.pickImage === "function") { return window.FLMobileUI.pickImage(); }
    $("inpImg").click();
  };
  // ★ R11-S6：多图队列 + Film Strip。RAW 仍按单张走原 16-bit 线性路径；普通图支持多选/拖入。
  function loadOneImage(f) {
    return new Promise(function (res, rej) {
      var u = URL.createObjectURL(f), im = new Image();
      im.onload = function () {
        var cv = document.createElement("canvas"); cv.width = 66; cv.height = 46;
        var g = cv.getContext("2d");
        var sw = im.naturalWidth || im.width, sh = im.naturalHeight || im.height;
        var sc = Math.max(66 / sw, 46 / sh), dw = sw * sc, dh = sh * sc;
        g.fillStyle = "#0a0908"; g.fillRect(0, 0, 66, 46);
        g.drawImage(im, (66 - dw) / 2, (46 - dh) / 2, dw, dh);
        function done(ex) {
          if (ex) { try { im.__exif = ex; } catch (e) { } }
          res({ im: im, name: f.name || "未命名", url: u, thumb: cv.toDataURL("image/jpeg", 0.6), snap: null, exif: ex || null });
        }
        if (window.FLExif) { window.FLExif.readFile(f).then(done, function () { done(null); }); } else { done(null); }
      };
      im.onerror = function (e) { URL.revokeObjectURL(u); rej(e); };
      im.src = u;
    });
  }
  function renderFilmStrip() {
    var wrap = $("filmStrip"), box = $("filmStripItems");
    if (!wrap || !box) { return; }
    if (imgQueue.length < 2) { wrap.style.display = "none"; box.innerHTML = ""; return; }
    wrap.style.display = "flex";
    box.innerHTML = "";
    imgQueue.forEach(function (it, i) {
      var b = document.createElement("button"); b.type = "button";
      b.className = "fs-item" + (i === imgQueueIdx ? " active" : "");
      b.title = it.name;
      var im = document.createElement("img"); im.src = it.thumb; im.alt = it.name;
      b.appendChild(im);
      b.onclick = function (e) { e.stopPropagation(); switchQueue(i); };
      box.appendChild(b);
    });
  }
  function syncExifDate() {
    if (!img || !$("stampDate")) { return; }
    var ex = img.__exif;
    if (ex && ex.date) { $("stampDate").value = ex.date; }
  }
  function saveQueueSnap() {
    if (imgQueue[imgQueueIdx] && img) { imgQueue[imgQueueIdx].snap = captureState(); }
  }
  function switchQueue(i) {
    if (i < 0 || i >= imgQueue.length || i === imgQueueIdx) { return; }
    saveQueueSnap();
    var prev = captureState();
    var carry = $("fsCarry") ? !!$("fsCarry").checked : true;
    imgQueueIdx = i;
    img = imgQueue[i].im;
    previewCv = null; peek = false; blindLayout = null; blindVars = null;
    if ($("blindCanvas")) { $("blindCanvas").style.display = "none"; }
    clearPhotoThumbs();
    histGuard = true;
    var ownSnap = !!imgQueue[i].snap;
    try {
      if (ownSnap) { applySnapshot(imgQueue[i].snap); }
      else if (carry) { applySnapshot(prev); }
      else { applyOpts({}); selectA(null); selectB(null); }
    } finally { histGuard = false; }
    historyReset();
    draw(); renderFilmStrip(); syncExifDate();
    if ($("telRight")) { $("telRight").textContent = "底片 " + (i + 1) + " / " + imgQueue.length + " · " + imgQueue[i].name + (ownSnap ? " · 已恢复本图配方" : (carry ? " · 已沿用上一张配方" : "")); }
  }
  function installQueue(imgs, keepGrade) {
    var hadImage = !!img;
    var preselected = activeA;
    if (imgQueue.forEach) {
      imgQueue.forEach(function (it) { if (it && it.url) { try { URL.revokeObjectURL(it.url); } catch (e) { } } });
    }
    imgQueue = imgs.slice(0, 24);
    imgQueueIdx = 0;
    img = imgQueue[0].im;
    previewCv = null; peek = false; blindLayout = null; blindVars = null;
    if ($("blindCanvas")) { $("blindCanvas").style.display = "none"; }
    clearPhotoThumbs();
    if (!keepGrade) {
      applyOpts({}); selectB(null);
      // 空态先选卷（没有旧图）→ 导入照片时保留这支预选卷；有旧图再换图才清卷。
      if (hadImage || !preselected) { selectA(null); }
    }
    renderFilmStrip(); draw(); historyReset(); syncExifDate();
    if ($("telRight")) { $("telRight").textContent = imgQueue.length > 1 ? ("已载入 " + imgQueue.length + " 张 · 底片切换条已就绪") : ("已打开：" + imgQueue[0].name); }
  }
  $("inpImg").onchange = function (e) {
    var files = Array.prototype.slice.call(e.target.files || []);
    e.target.value = "";
    if (!files.length) { return; }
    var raw = files.filter(function (f) { return /\.(dng|cr2|nef|arw|raf|rw2|orf)$/i.test(f.name || ""); })[0];
    if (raw && files.length === 1) {
      if (!window.FLRaw) { $("telRight").textContent = "RAW 载入器未加载"; return; }
      $("telRight").textContent = "RAW 解码中… " + raw.name;
      window.FLRaw.loadFile(raw, { max: 2048 }).then(function (r) {
        if (!window.FLRaw || !r || !r.data) { throw new Error("空结果"); }
        img = { naturalWidth: r.w, naturalHeight: r.h, width: r.w, height: r.h, __raw: r, src: "raw:" + raw.name };
        try { img.__rawCanvas = window.FLRaw.toCanvas(r, r.w, r.h); } catch (e0) { img.__rawCanvas = null; }
        imgQueue = []; imgQueueIdx = 0;
        var cv = document.createElement("canvas"); cv.width = 66; cv.height = 46;
        var g = cv.getContext("2d"); g.fillStyle = "#0a0908"; g.fillRect(0, 0, 66, 46);
        if (img.__rawCanvas) { var sc2 = Math.max(66 / r.w, 46 / r.h); g.drawImage(img.__rawCanvas, (66 - r.w * sc2) / 2, (46 - r.h * sc2) / 2, r.w * sc2, r.h * sc2); }
        if ($("filmStrip")) { $("filmStrip").style.display = "none"; }
        clearPhotoThumbs();
        blindLayout = null; blindVars = null; $("blindCanvas").style.display = "none";
        $("telRight").textContent = "RAW 16-bit 线性 · " + r.srcW + "×" + r.srcH + " → " + r.w + "×" + r.h + " · " + (r.ms || 0) + " ms";
        draw(); historyReset();
        if (window.FLMobileUI && window.FLMobileUI.notifyImage) { window.FLMobileUI.notifyImage(); }
      }).catch(function (err) {
        $("telRight").textContent = "RAW 解码失败：" + (err && err.message ? err.message : err);
        if (window.FLMobileUI && window.FLMobileUI.toast) { window.FLMobileUI.toast("RAW 解码失败", 2200); }
      });
      return;
    }
    var normal = files.filter(function (f) { return !/\.(dng|cr2|nef|arw|raf|rw2|orf)$/i.test(f.name || ""); });
    if (!normal.length) { $("telRight").textContent = "多图队列目前支持 JPG/PNG/TIFF；RAW 请单张打开。"; return; }
    $("telRight").textContent = "读取 " + normal.length + " 张…";
    Promise.all(normal.map(loadOneImage)).then(function (items) {
      installQueue(items);
      if (window.FLMobileUI && window.FLMobileUI.notifyImage) { window.FLMobileUI.notifyImage(); }
      if (normal.length < files.length) { $("telRight").textContent = "已载入 " + normal.length + " 张；RAW 已跳过（单张再开）。"; }
    }).catch(function (err) {
      $("telRight").textContent = "图片读取失败：" + (err && err.message ? err.message : err);
      if (window.FLMobileUI && window.FLMobileUI.toast) { window.FLMobileUI.toast("导入失败：" + (err && err.message ? err.message : err), 2200); }
    });
  };
  // Android 壳回传：相册选择 / 原生相机拍完 → AssetServer 临时 URL → 同一套 loadOneImage
  function cropNativeBlob(blob, aspect) {
    if (!aspect || aspect === "full" || aspect === "原始") { return Promise.resolve(blob); }
    var m = String(aspect).match(/^(\d+(?:\.\d+)?)\s*[:/]\s*(\d+(?:\.\d+)?)$/);
    if (!m) { return Promise.resolve(blob); }
    var ar = Number(m[1]) / Number(m[2]);
    if (!ar || !isFinite(ar)) { return Promise.resolve(blob); }
    return new Promise(function (res) {
      var src = URL.createObjectURL(blob), im = new Image();
      im.onload = function () {
        var sw = im.naturalWidth || im.width, sh = im.naturalHeight || im.height;
        if (!sw || !sh) { URL.revokeObjectURL(src); res(blob); return; }
        var cw = sw, ch = Math.round(sw / ar);
        if (ch > sh) { ch = sh; cw = Math.round(sh * ar); }
        var x = Math.round((sw - cw) / 2), y = Math.round((sh - ch) / 2);
        var cv = document.createElement("canvas"); cv.width = cw; cv.height = ch;
        var g = cv.getContext("2d"); g.drawImage(im, x, y, cw, ch, 0, 0, cw, ch);
        URL.revokeObjectURL(src);
        if (cv.toBlob) {
          cv.toBlob(function (b) { res(b || blob); }, "image/jpeg", 0.94);
        } else { res(blob); }
      };
      im.onerror = function () { URL.revokeObjectURL(src); res(blob); };
      im.src = src;
    });
  }
  function applyNativeMeta(meta) {
    if (!meta) { return; }
    if (meta.lutIntensity != null && $("lutOpacity")) {
      var pct = Math.max(0, Math.min(100, Math.round(Number(meta.lutIntensity) * 100)));
      $("lutOpacity").value = String(pct);
      if ($("vLutOp")) { $("vLutOp").textContent = String(pct); }
      try { $("lutOpacity").dispatchEvent(new Event("input", { bubbles: true })); } catch (e) { }
    }
    if (meta.lutName && root.__fl && root.__fl.applyLutByName) {
      try { root.__fl.applyLutByName(meta.lutName); } catch (e) { }
    }
    if (meta.dngUrl && meta.dngDeveloped === false && window.FLMobileUI) {
      try { window.FLMobileUI.toast("DNG 原件已保留；当前只显影 JPEG，原生 DNG 解码尚未接入", 3200); } catch (e) { }
    }
    if (!meta.dateStamp) { draw(); return; }
    var d = new Date(), p = function (v) { return (v < 10 ? "0" : "") + v; };
    var ymd = d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
    if ($("stampOn")) { $("stampOn").checked = true; }
    if ($("stampDate")) { $("stampDate").value = ymd; }
    if ($("stampColor")) { $("stampColor").value = "#ff7a1a"; }
    if ($("stampPos")) { $("stampPos").value = "br"; }
    if ($("stampOn") && $("stampOn").onchange) { try { $("stampOn").onchange(); } catch (e) { } }
    draw();
  }
  function loadNativeUrl(url, kind, meta) {
    if (!url) { return Promise.reject(new Error("空 URL")); }
    if (typeof meta === "string") { try { meta = JSON.parse(meta); } catch (e) { meta = null; } }
    return fetch(String(url), { cache: "no-store" }).then(function (r) {
      if (!r.ok) { throw new Error("native asset " + r.status); }
      return r.blob();
    }).then(function (blob) {
      return cropNativeBlob(blob, meta && meta.cropAspect);
    }).then(function (blob) {
      var ext = (blob.type && blob.type.indexOf("png") >= 0) ? ".png" : ".jpg";
      var name = (kind === "camera" ? "胶片相机_" : "相册_") + Date.now() + ext;
      var f = new File([blob], name, { type: blob.type || "image/jpeg" });
      return loadOneImage(f);
    }).then(function (item) {
      item.__origin = String(url); item.__kind = kind || "import";
      installQueue([item], kind === "camera");
      applyNativeMeta(meta);
      if (window.FLMobileUI && window.FLMobileUI.notifyImage) { window.FLMobileUI.notifyImage(); }
      if (window.FLUI && window.FLUI.bind) { window.FLUI.bind(); }
      return item;
    });
  }
  window.FLMobileNativeImage = function (url, kind, meta) {
    loadNativeUrl(url, kind, meta).catch(function (err) {
      if ($("telRight")) { $("telRight").textContent = "原生底片读取失败：" + (err && err.message ? err.message : err); }
    });
  };
  window.FLMobileNativeImages = function (urls, kind, meta) {
    var list = urls;
    if (typeof urls === "string") { try { list = JSON.parse(urls); } catch (e) { list = [urls]; } }
    if (!Array.isArray(list)) { list = [list]; }
    list = list.filter(Boolean);
    if (!list.length) { return; }
    if (typeof meta === "string") { try { meta = JSON.parse(meta); } catch (e) { meta = null; } }
    Promise.all(list.slice(0, 24).map(function (u, i) {
      return fetch(String(u), { cache: "no-store" }).then(function (r) { return r.blob(); }).then(function (blob) {
        var ext = (blob.type && blob.type.indexOf("png") >= 0) ? ".png" : ".jpg";
        var name = (kind === "camera" ? "胶片相机_" : "相册_") + (i + 1) + "_" + Date.now() + ext;
        return loadOneImage(new File([blob], name, { type: blob.type || "image/jpeg" })).then(function (it) {
          it.__origin = String(list[i]); it.__kind = kind || "import";
          return it;
        });
      });
    })).then(function (items) {
      var merged = (imgQueue.length ? imgQueue : []).concat(items).slice(0, 24);
      installQueue(merged, false);
      applyNativeMeta(meta);
      if (window.FLMobileUI && window.FLMobileUI.notifyImage) { window.FLMobileUI.notifyImage(); }
      if (window.FLUI && window.FLUI.bind) { window.FLUI.bind(); }
      if ($("telRight")) { $("telRight").textContent = "已追加 " + items.length + " 张 · 共 " + merged.length + " 张底片"; }
    }).catch(function (err) {
      if ($("telRight")) { $("telRight").textContent = "原生多图读取失败：" + (err && err.message ? err.message : err); }
    });
  };
  ["dragenter", "dragover"].forEach(function (evt) {
    $("stageMain").addEventListener(evt, function (e) { e.preventDefault(); e.stopPropagation(); });
  });
  $("stageMain").addEventListener("drop", function (e) {
    e.preventDefault(); e.stopPropagation();
    var files = Array.prototype.slice.call(e.dataTransfer && e.dataTransfer.files || []);
    if (!files.length) { return; }
    if (files.length === 1 && /\.(dng|cr2|nef|arw|raf|rw2|orf)$/i.test(files[0].name || "")) {
      var dt = new DataTransfer(); dt.items.add(files[0]); $("inpImg").files = dt.files; $("inpImg").onchange({ target: $("inpImg") }); return;
    }
    Promise.all(files.map(loadOneImage)).then(installQueue).catch(function (err) {
      $("telRight").textContent = "拖入读取失败：" + (err && err.message ? err.message : err);
    });
  });
  $("btnLut").onclick = function () { $("inpLut").click(); };
  $("inpLut").onchange = function (e) {
    var f = e.target.files[0]; if (!f) { return; }
    var rd = new FileReader();
    rd.onload = function () {
      var g = window.FLLutTools.parseLutToGrid(rd.result, /\.cube$/i.test(f.name));
      var item = { id: "usr_" + Date.now(), name: g.title || f.name, tag: f.name + " (" + g.size + "³)", grid: g };
      luts.unshift(item); selectA(item);
    };
    rd.readAsText(f);
  };
  $("btnCube").onclick = function () {
    if (!activeA) { return; }
    var g = ($("dualOn").checked && activeB)
      ? window.FLLutTools.blendDualGrid(getGrid(activeA), getGrid(activeB), { mix: Number($("dualMix").value) / 100, mode: $("selDualMode").value })
      : getGrid(activeA);
    var title = activeA.name + (($("dualOn").checked && activeB) ? " × " + activeB.name : "");
    var txt = window.FLLutTools.exportCubeText(g, title);
    var a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([txt], { type: "text/plain" }));
    a.download = (activeA.id + ((activeB && $("dualOn").checked) ? "_blend" : "")).replace(/[^\w\-]+/g, "_") + ".cube";
    a.click();
    $("telRight").textContent = "已导出 .cube（" + g.size + "³ 四面体烘焙）";
  };
  $("btnRef").onclick = function () { $("inpRef").click(); };
  $("inpRef").onchange = function (e) { var f = e.target.files[0]; if (f && img) { refMatch(f); } };
  $("btnPack").onclick = function () { downloadPackCurrent(); };
  $("btnPackIn").onclick = function () { $("inpPack").click(); };
  $("inpPack").onchange = function (e) {
    var f = e.target.files[0]; if (!f) { return; }
    var rd = new FileReader();
    rd.onload = function () {
      try {
        var t = window.FLPresetPack.unpack(rd.result);
        applyTemplate(t);
        $("telRight").textContent = "已导入模板包：" + t.name;
      } catch (err) { $("telRight").textContent = "模板包解析失败：" + err.message; }
    };
    rd.readAsText(f);
  };
  ["linOn", "linLutDomain"].forEach(function (id) { $(id).onchange = function () { draw(); }; });
  // ---------------- 盲盒 9 格烘焙 .cube（R9-S3） ----------------
  function blindCubes() {
    if (!blindVars) { runBlind(); }
    if (!blindVars) { return []; }
    var base = currentOpts();
    return blindVars.map(function (v) {
      var l = lutById(v.lutId);
      var grid = l ? getGrid(l) : null;
      return { idx: v.idx, label: v.label, tag: v.tag, lutId: v.lutId,
        text: window.FLBlindBox.bakeCube(v, grid, base, "FilmLab Blind " + v.label + " " + (v.lutId || "")) };
    });
  }

  function downloadCubes() {
    var list = blindCubes();
    if (!list.length) { $("telRight").textContent = "先洗一卷再导出"; return; }
    list.forEach(function (c, i) {
      setTimeout(function () {
        var a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob([c.text], { type: "text/plain" }));
        a.download = "blind_" + c.label + "_" + String(c.lutId || "base") + ".cube";
        a.click();
      }, i * 220);
    });
    $("telRight").textContent = "盲盒 " + list.length + " 格已烘焙（仅白平衡+LUT+影调曲线；颗粒/光晕/漏光/R10 精修不烘）";
  }

  /**
   * ★ R9-S3fix：把 64 个随机色铺成 8×8 探针图，用引擎（空间项全关）渲染后回读，
   * 供 verifyBaked 做「引擎实际输出 vs .cube 插值」的真比对。用完还原当前 LUT 与图像。
   */
  function sampleEngineForCube(colors, grid, opts) {
    var n = colors.length, side = Math.ceil(Math.sqrt(n));
    var cv = document.createElement("canvas"); cv.width = side; cv.height = side;
    var ctx = cv.getContext("2d", { willReadFrequently: true });
    var id = ctx.createImageData(side, side);
    for (var i = 0; i < side * side; i++) {
      var c = colors[i] || [0, 0, 0], o4 = i * 4;
      id.data[o4] = c[0]; id.data[o4 + 1] = c[1]; id.data[o4 + 2] = c[2]; id.data[o4 + 3] = 255;
    }
    ctx.putImageData(id, 0, 0);
    var strip = window.FLLutTools.gridToStrip(grid);
    var o2 = {}, k;
    for (k in opts) { if (Object.prototype.hasOwnProperty.call(opts, k)) { o2[k] = opts[k]; } }
    o2.grain = 0; o2.halation = 0; o2.diffusion = 0; o2.leak = 0; o2.dust = 0;
    o2.vignette = 0; o2.chromatic = 0; o2.clarity = 0; o2.linearMode = 0;
    o2.dehaze = 0; o2.hsl = null; o2.wheels = null; o2.curves = null;
    eng.setLutStrip(1, strip.size, strip.strip);
    eng.setImage(cv);
    eng.render(side, side, o2, -1, false);
    var raw = eng.readPixelsAt(0, 0, side, side);
    var row = side * 4, out = new Uint8Array(n * 3);
    for (var y = 0; y < side; y++) {
      for (var x = 0; x < side; x++) {
        var idx = y * side + x;
        if (idx >= n) { continue; }
        var so = (side - 1 - y) * row + x * 4;   // readPixels 原点在左下，按行翻正
        out[idx * 3] = raw[so]; out[idx * 3 + 1] = raw[so + 1]; out[idx * 3 + 2] = raw[so + 2];
      }
    }
    // 还原页面状态
    var cur = activeA ? getGrid(activeA) : null;
    if (cur) { var s2 = window.FLLutTools.gridToStrip(cur); eng.setLutStrip(1, s2.size, s2.strip); }
    else { eng.setLutStrip(1, 2, null); }
    if (img) { eng.setImage(img); }
    return out;
  }

  $("btnBlind").onclick = runBlind;
  $("blindCanvas").onclick = pickBlind;
  $("btnBlindCube").onclick = downloadCubes;
  $("btnFramePrev").onclick = previewFrame;

  // ---------------- ★ R11-S7 导出进度 / 取消 / 队列 ----------------
  var exportJob = { active: false, cancel: false, kind: "" };
  function showExportUI(title) {
    var box = $("exportProg"); if (!box) { return; }
    exportJob.active = true; exportJob.cancel = false;
    $("exportTitle").textContent = title || "正在导出";
    $("exportFill").style.width = "0%";
    $("exportPct").textContent = "0%";
    $("exportDetail").textContent = "准备中…";
    box.classList.add("on");
  }
  function updateExportUI(pct, detail, title) {
    var box = $("exportProg"); if (!box || !exportJob.active) { return; }
    if (title) { $("exportTitle").textContent = title; }
    var p = Math.max(0, Math.min(100, Math.round(pct || 0)));
    $("exportFill").style.width = p + "%";
    $("exportPct").textContent = p + "%";
    if (detail) { $("exportDetail").textContent = detail; }
  }
  function hideExportUI() {
    var box = $("exportProg"); if (box) { box.classList.remove("on"); }
    exportJob.active = false; exportJob.cancel = false; exportJob.kind = "";
  }
  function exportHooks(title, totalLabel) {
    return {
      shouldCancel: function () { return !!exportJob.cancel; },
      onProgress: function (p) {
        if (p.phase === "prepare") { updateExportUI(0, "准备全幅底图…", title); return; }
        var pct = p.total ? (p.done / p.total) * 100 : 0;
        updateExportUI(pct, "正在渲染 " + p.done + " / " + p.total + " 块" + (totalLabel ? " · " + totalLabel : ""), title);
      },
      onPhase: function (phase) {
        if (phase === "seam") { updateExportUI(100, "计算接缝…", title); }
        else if (phase === "download") { updateExportUI(100, "编码 JPG…", title); }
      }
    };
  }
  function runExportJPG(mark50) {
    if (!exportCtl || !img) { if ($("telRight")) { $("telRight").textContent = "还没有打开图片"; } return; }
    if (exportJob.active) { return; }
    var title = mark50 ? "正在导出 50MP 大图" : "正在导出 JPG";
    showExportUI(title); exportJob.kind = "jpg";
    var t0 = performance.now();
    exportCtl.saveJPGAsync(exportHooks(title)).then(function (r) {
      if (r && r.cancelled) { if ($("telRight")) { $("telRight").textContent = "已取消导出"; } }
      else { if ($("telRight")) { $("telRight").textContent = "导出完成 · " + Math.round(performance.now() - t0) + " ms"; } }
    }).catch(function (e) {
      if ($("telRight")) { $("telRight").textContent = "导出失败：" + (e && e.message ? e.message : e); }
    }).finally(function () { hideExportUI(); });
  }
  function queueSafeName(s, i) {
    var base = String(s || ("photo_" + (i + 1))).replace(/\.[^.]+$/, "").replace(/[\\/:*?"<>|]+/g, "_").slice(0, 40);
    return "filmlab_queue_" + String(i + 1).padStart(2, "0") + "_" + (base || "photo") + ".jpg";
  }
  function activateQueueForExport(i, carry, prevSnap) {
    imgQueueIdx = i; img = imgQueue[i].im;
    previewCv = null; peek = false; blindLayout = null; blindVars = null;
    if ($("blindCanvas")) { $("blindCanvas").style.display = "none"; }
    clearPhotoThumbs();
    histGuard = true;
    try {
      var chosen = imgQueue[i].snap || (carry ? prevSnap : null);
      if (chosen) { applySnapshot(chosen); }
      else { applyOpts({}); selectA(null); selectB(null); }
    } finally { histGuard = false; }
    historyReset(); draw(); renderFilmStrip();
    return captureState();
  }
  function restoreQueueAfterExport(idx, snap) {
    if (!imgQueue[idx]) { return; }
    imgQueueIdx = idx; img = imgQueue[idx].im;
    previewCv = null; peek = false;
    clearPhotoThumbs();
    histGuard = true;
    try { if (snap) { applySnapshot(snap); } } finally { histGuard = false; }
    historyReset(); draw(); renderFilmStrip();
  }
  async function exportQueueAsync() {
    if (exportJob.active) { return; }
    if (!exportCtl || !imgQueue || imgQueue.length < 2) {
      if ($("telRight")) { $("telRight").textContent = "底片条至少要有 2 张图"; }
      return;
    }
    if (imgQueue[imgQueueIdx] && !imgQueue[imgQueueIdx].snap) { imgQueue[imgQueueIdx].snap = captureState(); }
    var origIdx = imgQueueIdx, origSnap = captureState();
    var carry = $("fsCarry") ? !!$("fsCarry").checked : true;
    var n = imgQueue.length, prevSnap = origSnap, done = 0;
    showExportUI("连续导出 0 / " + n); exportJob.kind = "queue";
    try {
      for (var i = 0; i < n; i++) {
        if (exportJob.cancel) { break; }
        updateExportUI((i / n) * 100, "第 " + (i + 1) + " / " + n + " 张 · 准备中…", "连续导出 " + (i + 1) + " / " + n);
        var applied = activateQueueForExport(i, carry, prevSnap);
        prevSnap = applied;
        var frameCv = null;
        var out = await exportCtl.export50Async(null, false, 2048, {
          skipSetFrame: true,
          shouldCancel: function () { return !!exportJob.cancel; },
          onFrame: function (cv) { frameCv = cv; },
          onProgress: function (p) {
            if (p.phase === "prepare") { updateExportUI((i / n) * 100, "第 " + (i + 1) + " / " + n + " 张 · 准备全幅底图…", "连续导出 " + (i + 1) + " / " + n); return; }
            var inner = p.total ? (p.done / p.total) : 0;
            updateExportUI(((i + inner) / n) * 100, "第 " + (i + 1) + " / " + n + " 张 · " + p.done + " / " + p.total + " 块", "连续导出 " + (i + 1) + " / " + n);
          },
          onPhase: function (phase) {
            if (phase === "seam") { updateExportUI(((i + 0.92) / n) * 100, "第 " + (i + 1) + " / " + n + " 张 · 计算接缝…", "连续导出 " + (i + 1) + " / " + n); }
            else if (phase === "download") { updateExportUI(((i + 0.97) / n) * 100, "第 " + (i + 1) + " / " + n + " 张 · 写入文件…", "连续导出 " + (i + 1) + " / " + n); }
          }
        });
        if (!out || out.cancelled) { break; }
        if (!frameCv) { throw new Error("队列导出第 " + (i + 1) + " 张没有画布"); }
        var remoteSave = null;
        try {
          var dataUrl = frameCv.toDataURL("image/jpeg", 0.92);
          if (window.FLMobileUI && window.FLMobileUI.saveUrlToAlbum) { remoteSave = window.FLMobileUI.saveUrlToAlbum(dataUrl, queueSafeName(imgQueue[i].name, i)); }
        } catch (e) { remoteSave = null; }
        var savedNative = false;
        if (remoteSave && remoteSave.then) { try { savedNative = await remoteSave; } catch (e2) { savedNative = false; } }
        if (!savedNative) { await exportCtl.downloadCanvas(frameCv, queueSafeName(imgQueue[i].name, i)); }
        done++;
        if (window.FLMobileUI && window.FLMobileUI.setBatchProgress) { window.FLMobileUI.setBatchProgress(done, n); }
        updateExportUI(((i + 1) / n) * 100, "已完成 " + (i + 1) + " / " + n + " 张", "连续导出 " + (i + 1) + " / " + n);
      }
      if ($("telRight")) {
        $("telRight").textContent = exportJob.cancel ? ("已取消连续导出 · 已完成 " + done + " / " + n) : ("连续导出完成 · " + done + " / " + n + " 张");
      }
    } catch (e) {
      if ($("telRight")) { $("telRight").textContent = "连续导出失败：" + (e && e.message ? e.message : e); }
    } finally {
      if (imgQueue[origIdx]) { restoreQueueAfterExport(origIdx, origSnap); }
      hideExportUI();
    }
  }

  $("btnSave").onclick = function () { runExportJPG(false); };
  if ($("btnSave50")) { $("btnSave50").onclick = function () { runExportJPG(true); }; }
  if ($("btnQueueExport")) { $("btnQueueExport").onclick = function () { exportQueueAsync(); }; }
  if ($("btnExportCancel")) { $("btnExportCancel").onclick = function () { if (exportJob.active) { exportJob.cancel = true; $("exportDetail").textContent = "正在取消…"; } }; }

  buildR10UI();
  if (maskCtl) { maskCtl.bindUI(); }
  initAccordions();
  // ★ R12-M5.2 热修：本地导入也必须在启动时绑定一次；此前只有 loadNativeUrl()
  // 才 bind，普通相册导入后所有 input 都没 markDirty，状态树永远返回旧缓存。
  if (window.FLUI && typeof FLUI.bind === "function") { FLUI.bind(); }
  // ★ R11-2：Lightroom 标配交互——双击滑杆滑块 / 标题名 → 该参数快速归零
  document.querySelectorAll("aside.right input[type=range]").forEach(function (el) {
    function z() {
      el.value = el.defaultValue;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    }
    el.addEventListener("dblclick", function (ev) { ev.preventDefault(); z(); });
    var top = el.parentElement && el.parentElement.querySelector(".top span, .sub, label");
    if (top) { top.addEventListener("dblclick", function (ev) { ev.preventDefault(); z(); }); }
  });
  $("btnResetAll").onclick = resetAll;
  $("btnZoomFit").onclick = function () { draw(); };
  $("btnPeek2").addEventListener("pointerdown", function () { peek = true; draw(); });
  renderTplUI();
  renderFrameOptions();
  $("stampDate").value = todayLocal();
  syncSeedUI();
  setMode("easy");
  renderLutUI();
  bindLibUI();
  bindStageView();
  bindLiquify();
  if (facePanel) { facePanel.bind(); }
  loadLibOnce();

  // 调试 / 自测入口（不影响正常 UI）
  // ★ R11-S2：Golden-Image 跨端回归（同源图、同参数；GPU 独立引擎 vs R8 filmCanvas.js）
  function goldenCompare(edge, cfg) {
    if (!img || !window.FilmCanvas) { return null; }
    cfg = cfg || {};
    edge = Math.max(128, Math.min(1024, Number(edge) || 512));
    var src = document.createElement("canvas");
    var sc = Math.min(1, edge / Math.max(img.naturalWidth, img.naturalHeight));
    src.width = Math.max(2, Math.round(img.naturalWidth * sc));
    src.height = Math.max(2, Math.round(img.naturalHeight * sc));
    src.getContext("2d").drawImage(img, 0, 0, src.width, src.height);
    var opts = FLSharedDefaults.create(currentOpts());
    // Golden 只测全局管道，不把当前局部蒙版/Worker 烘焙缓存带进来
    opts.masks = null; opts.maskDraft = false; delete opts.maskBake;
    if (cfg.opts) { Object.keys(cfg.opts).forEach(function (k) { opts[k] = cfg.opts[k]; }); }
    if (cfg.effects !== false) {
      opts.halation = 0; opts.grain = 0; opts.vignette = 0; opts.clarity = 0;
      opts.diffusion = 0; opts.leak = 0; opts.dust = 0; opts.chromatic = 0;
      opts.sharpAmt = 0;
    }
    var cpu = document.createElement("canvas"); cpu.width = src.width; cpu.height = src.height;
    FilmCanvas.setBaseline(src, { w: src.width, h: src.height });
    FilmCanvas.clearLut3D();
    var lutStrip = null;
    if (cfg.lut && cfg.lut.grid && window.FLLutTools) {
      opts.lut = true; opts.lutOpacity = 100;
      FilmCanvas.setLut3D(cfg.lut.grid);
      var st = FLLutTools.gridToStrip(cfg.lut.grid);
      lutStrip = { size: st.size, data: st.strip };
    }
    FilmCanvas.render(cpu, opts);
    var gpuCv = document.createElement("canvas"); gpuCv.width = src.width; gpuCv.height = src.height;
    var e2 = FLGLEngine.createEngine(gpuCv);
    if (!e2) { return { error: "WebGL 不可用" }; }
    e2.setImage(src); e2.setMeshEnabled(false); e2.setSkinParams(false, 0, 0);
    if (lutStrip) { e2.setLutStrip(1, lutStrip.size, lutStrip.data); }
    e2.render(src.width, src.height, opts);
    e2.gl.finish();
    var px = new Uint8Array(src.width * src.height * 4);
    e2.gl.readPixels(0, 0, src.width, src.height, e2.gl.RGBA, e2.gl.UNSIGNED_BYTE, px);
    var a = cpu.getContext("2d").getImageData(0, 0, src.width, src.height).data;
    var w = src.width, h = src.height, de = [], sum = 0, max = 0, n = 0;
    function lab(r, g, b) {
      r /= 255; g /= 255; b /= 255;
      r = r > 0.04045 ? Math.pow((r + 0.055) / 1.055, 2.4) : r / 12.92;
      g = g > 0.04045 ? Math.pow((g + 0.055) / 1.055, 2.4) : g / 12.92;
      b = b > 0.04045 ? Math.pow((b + 0.055) / 1.055, 2.4) : b / 12.92;
      var X = (r * 0.4124 + g * 0.3576 + b * 0.1805) / 0.95047;
      var Y = (r * 0.2126 + g * 0.7152 + b * 0.0722);
      var Z = (r * 0.0193 + g * 0.1192 + b * 0.9505) / 1.08883;
      function f(t) { return t > 0.008856 ? Math.cbrt(t) : (7.787 * t + 16 / 116); }
      var fx = f(X), fy = f(Y), fz = f(Z);
      return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
    }
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var i = ((h - 1 - y) * w + x) * 4, j = (y * w + x) * 4;
        var la = lab(a[j], a[j + 1], a[j + 2]), lb = lab(px[i], px[i + 1], px[i + 2]);
        var d = Math.sqrt((la[0] - lb[0]) ** 2 + (la[1] - lb[1]) ** 2 + (la[2] - lb[2]) ** 2);
        de.push(d); sum += d; n++; if (d > max) { max = d; }
      }
    }
    de.sort(function (x, y) { return x - y; });
    var out = {
      w: w, h: h, n: n,
      meanDe: +(sum / n).toFixed(2),
      p95De: +de[Math.floor(n * 0.95)].toFixed(2),
      maxDe: +de[n - 1].toFixed(2),
      gt2: de.filter(function (d) { return d > 2; }).length,
      gt5: de.filter(function (d) { return d > 5; }).length,
      gpuContext: e2.contextInfo()
    };
    try { e2.gl.getExtension("WEBGL_lose_context").loseContext(); } catch (err) { }
    return out;
  }

  window.__fl = {
    geometry: function () { return geometry ? window.FLGeometry.normalize(geometry) : null; },
    geometryStats: function () {
      if (!img || !geometry || !window.FLGeometry) { return null; }
      var o = window.FLGeometry.outSize(img.naturalWidth, img.naturalHeight, geometry, 0);
      return { sig: window.FLGeometry.sig(geometry), outW: o.w, outH: o.h, crop: o.crop, hasEdits: window.FLGeometry.hasEdits(geometry) };
    },
    setGeometry: function (patch) {
      if (!geometry || !window.FLGeometry) { return null; }
      geometry = window.FLGeometry.normalize(Object.assign({}, geometry, patch || {}));
      invalidateGeometry(); draw();
      if ($("telRight")) { $("telRight").textContent = "构图 · " + (window.FLGeometry.hasEdits(geometry) ? (geometry.ratio + " · " + geometry.straight.toFixed(1) + "° · 透视 " + geometry.perspV + "/" + geometry.perspH) : "原比例"); }
      return geometry;
    },
    resetGeometry: function () { geometry = window.FLGeometry.def(); invalidateGeometry(); draw(); histCommit(); return geometry; },
    toggleGeometry: function (key) {
      if (!geometry) { return null; }
      var p = {}; p[key] = !geometry[key]; return window.__fl.setGeometry(p);
    },
    importLutText: function (text, name) { return importCustomLutText(text, name); },
    customLuts: function () {
      return customLutEntries().map(function (l) {
        return { id: l.id, name: l.name, tag: l.tag, self: true, lutId: l.id, custom: true, grid: l.grid };
      });
    },
    toast: function (msg, ms) { if (window.FLMobileUI && window.FLMobileUI.toast) { try { return window.FLMobileUI.toast(msg, ms); } catch (e) { } } if ($("telRight")) { $("telRight").textContent = msg; } },
    exportQueueNow: function () { return exportQueueAsync(); },
    mobileBatch: function () { return exportQueueAsync(); },
    copyRecipe: copyCurrentRecipe,
    applyClipCurrent: applyClipToCurrent,
    applyClipAll: applyClipToAll,
    recipeClipInfo: function () { return recipeClip ? { film: activeA ? activeA.name : "未选卷", hasGeom: !!recipeClip.geom } : null; },
    histogram: function () { updateHistogram(); return window.__flHist; },
    histStats: function () { return window.__flHist; },
    golden: goldenCompare,
    lruTest: function (n) {
      n = Number(n) || 120;
      var s = FLLutLibrary.createStore({ limit: 50 });
      var heap0 = performance.memory ? performance.memory.usedJSHeapSize : 0;
      for (var i = 0; i < n; i++) {
        s.getGrid({ id: "lru_" + i, grid: { size: 2, data: new Float32Array(24) } });
      }
      var st = s.stats();
      var heap1 = performance.memory ? performance.memory.usedJSHeapSize : 0;
      return { n: n, stats: st, heapMB: heap0 ? [+(heap0 / 1048576).toFixed(1), +(heap1 / 1048576).toFixed(1)] : null };
    },
    opts: function () { return currentOpts(); },
    // ★ R12-M9：曲线点的删除/撤销/归零，供移动端无边框文字工具条调用。
    curveEdit: function (action) { return curveEdit(action); },
    // ★ R12-M9：工作区会话快照/恢复。只恢复原生相册路径可再次读取的底片，blob 链接不写入。
    sessionCapture: function () {
      var im = img;
      if (!im || !im.__origin) { return null; }
      var s = captureState();
      s.url = im.__origin; s.kind = im.__kind || "import"; s.savedAt = Date.now();
      return s;
    },
    sessionRestore: function (snap) {
      if (!snap || !snap.url) { return Promise.reject(new Error("没有可恢复的底片")); }
      return loadNativeUrl(snap.url, snap.kind || "import", snap.meta || null).then(function () {
        applySnapshot(snap);
        historyReset();
        return true;
      });
    },
    // ★ R12-M2：手机端顶栏撤销/重做/重置与历史状态；移动端不再“无撤销可用”。
    undo: function () { return historyUndo(); },
    redo: function () { return historyRedo(); },
    resetAll: function () { resetAll(); return true; },
    commitHistory: function () { histCommit(); return true; },
    historyState: function () { return { index: histIndex, len: histList.length, canUndo: histIndex > 0, canRedo: histIndex >= 0 && histIndex < histList.length - 1 }; },
    recipes: function () { return readRecipes(); },
    applyRecipeById: function (id) {
      var r = readRecipes().filter(function (x) { return x.id === id; })[0];
      if (!r) { return false; }
      applyRecipe(r); return true;
    },
    seed: function () { return renderSeed; },
    reseed: reseedFilm,
    setSeed: function (n) {
      n = Math.max(1, Math.min(2147483647, Math.round(Number(n) || 1)));
      renderSeed = n; syncSeedUI();
      if (window.FLAppState) { FLAppState.markDirty("seed"); }
      draw(); histCommit(); return renderSeed;
    },
    masks: function () { return maskItems(); },
    maskWeight: function (x, y) { var a = maskItems(); return FLMaskEditor.weight(a[maskCtl ? maskCtl.state.sel : 0], x, y); },
    maskBakeInfo: function () { return maskCtl ? maskCtl.bakeInfo() : null; },
    addMaskRaster: function (obj) { return maskCtl ? maskCtl.addRaster(obj) : null; },
    maskAdjust: function (vals) {
      if (!maskCtl) { return null; }
      var m = maskCtl.state.items[maskCtl.state.sel];
      if (!m) { return null; }
      m.adj = m.adj || {};
      Object.keys(vals || {}).forEach(function (k) { m.adj[k] = Number(vals[k]) || 0; });
      if (vals && vals.invert !== undefined) { m.invert = !!vals.invert; }
      if (vals && vals.strength !== undefined) { m.strength = Number(vals.strength); }
      maskCtl.markDraft();
      return { adj: m.adj, invert: m.invert, strength: m.strength };
    },
    skinSegment: function (kind) {
      if (!img || !window.FLSkin) { return Promise.resolve(null); }
      return FLModelLoader.ensure("skin").then(function () {
        return FLSkin.segment(img);
      }).then(function () {
        FLSkin.apply(eng); draw();
        return FLSkin.maskClasses(kind || "subject");
      });
    },
    aiMask: function (kind, opts) {
      opts = opts || {};
      var k = kind || "subject";
      if (!img || !window.FLSkin) { return Promise.resolve(null); }
      return FLModelLoader.ensure("skin").then(function () {
        return FLSkin.segment(img);
      }).then(function () {
        var m = FLSkin.maskClasses(k);
        if (!m) { throw new Error("AI 选区为空"); }
        var r = maskCtl.addRaster({ w: m.w, h: m.h, data: m.data, pct: m.pct, label: k });
        if (opts.adj) { maskCtl.state.items[maskCtl.state.sel].adj = Object.assign({}, opts.adj); maskCtl.markDraft(); }
        return { kind: k, w: m.w, h: m.h, pct: m.pct, index: r ? r.index : -1, info: FLSkin.info() };
      });
    },
    skinApply: function (kind) {
      var m = window.FLSkin ? FLSkin.maskClasses(kind || "subject") : null;
      if (!m) { return null; }
      return maskCtl ? maskCtl.addRaster({ w: m.w, h: m.h, data: m.data, pct: m.pct, label: kind || "subject" }) : null;
    },
    skinInfo: function () { return window.FLSkin ? FLSkin.info() : null; },
    modelSummary: function () { return window.FLModelLoader ? FLModelLoader.summary() : null; },
    faceSliders: function (vals) {
      vals = vals || {};
      Object.keys(vals).forEach(function (k) {
        var el = $(k); if (!el) { return; }
        el.value = vals[k];
        try { el.dispatchEvent(new Event("input", { bubbles: true })); } catch (e) { }
      });
      return true;
    },
    faceCount: function () { return window.FLFace ? FLFace.faceCount() : 0; },
    eng: function () { return eng; },
    img: function () { return img; },
    smartMeter: function (silent) { return smartMeter(!!silent); },
    smartTab: function (which) { showEasyTab(which || "lib", true); return easyTabCur; },
    draw: function () { draw(); },
    beginInteract: function () { beginInteract(); return interactDepth; },
    endInteract: function () { endInteract(); return interactDepth; },
    perfStats: function () {
      return {
        fastFrames: perfStats.fastFrames, fullFrames: perfStats.fullFrames,
        fastAvgMs: perfStats.fastFrames ? +(perfStats.fastMs / perfStats.fastFrames).toFixed(2) : 0,
        fullAvgMs: perfStats.fullFrames ? +(perfStats.fullMs / perfStats.fullFrames).toFixed(2) : 0,
        lastFast: perfStats.lastFast, lastFull: perfStats.lastFull, histMs: perfStats.histMs, depth: interactDepth, active: activeInput ? activeInput.id : null
      };
    },
    perfReset: function () { perfStats.fastFrames = perfStats.fullFrames = 0; perfStats.fastMs = perfStats.fullMs = 0; perfStats.lastFast = perfStats.lastFull = null; perfStats.histMs = 0; return true; },
    faceScan: function () { return scanFace(); },
    faceApply: function () { applyFace(); },
    facePreset: function (n) { if (facePanel) { facePanel.preset(n); return 1; } return 0; },
    focusUV: function (u, v, z) {
      if (!viewBaseW || !viewBaseH) { return null; }
      viewZoom = Math.max(1, Math.min(4, Number(z) || 1));
      viewPanX = -(u - 0.5) * viewBaseW * viewZoom;
      viewPanY = -(v - 0.5) * viewBaseH * viewZoom;
      applyView(); return { z: viewZoom, px: viewPanX, py: viewPanY };
    },
    fitView: function () { setBase(false); return 1; },
    perfStart: function () { perfLog.on = true; perfLog.frames = []; return 1; },    perfStop: function () {
      perfLog.on = false;
      var a = perfLog.frames.slice(), d = [], i;
      for (i = 1; i < a.length; i++) { d.push(a[i].t - a[i - 1].t); }
      function q(arr, p) { if (!arr.length) return 0; var s = arr.slice().sort(function (x, y) { return x - y; }); return +s[Math.min(s.length - 1, Math.floor(s.length * p))].toFixed(2); }
      var msArr = a.map(function (x) { return x.ms; });
      return {
        n: a.length, drawMs_p50: q(msArr, .5), drawMs_p95: q(msArr, .95), drawMs_max: +Math.max.apply(null, msArr.concat([0])).toFixed(2),
        intervalMs_p50: q(d, .5), intervalMs_p95: q(d, .95), intervalMs_max: +Math.max.apply(null, d.concat([0])).toFixed(2),
        heapMB: performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1) : null,
        frames: a
      };
    },
    maskDraft: function () { return maskCtl ? maskCtl.isDraft() : false; },
    openUrl: function (u) {
      var im = new Image();
      im.onload = function () {
        img = im; imgQueue = []; imgQueueIdx = 0;
        blindLayout = null; blindVars = null; $("blindCanvas").style.display = "none";
        if ($("filmStrip")) { $("filmStrip").style.display = "none"; }
        clearPhotoThumbs();
        draw(); historyReset();
      };
      im.src = u;
    },
    openAsync: function (u) {
      return new Promise(function (res, rej) {
        var im = new Image();
        im.onload = function () {
          img = im; imgQueue = []; imgQueueIdx = 0;
          blindLayout = null; blindVars = null; $("blindCanvas").style.display = "none";
          if ($("filmStrip")) { $("filmStrip").style.display = "none"; }
          clearPhotoThumbs();
          draw(); historyReset();
          res({ w: im.naturalWidth, h: im.naturalHeight });
        };
        im.onerror = rej;
        im.src = u;
      });
    },
    zoom: function (f) { zoomAt(innerWidth / 2, innerHeight / 2, f); return 1; },
    setPeek: function (v) {
      peek = !!v;
      if (!peek) { peekLocked = false; }
      draw();
      return peek;
    },
    lockPeek: function () { peekLocked = !!peek; return peekLocked; },
    peekInfo: function () { return { on: peek, locked: peekLocked }; },
    bench: function (n) {
      var a = [];
      for (var i = 0; i < (n || 60); i++) { var t0 = performance.now(); draw(); eng.gl.finish(); a.push(performance.now() - t0); }
      a.sort(function (x, y) { return x - y; });
      return { n: a.length, avg: +(a.reduce(function (x, y) { return x + y; }, 0) / a.length).toFixed(2), p50: +a[Math.floor(a.length / 2)].toFixed(2), p95: +a[Math.floor(a.length * 0.95)].toFixed(2), max: +a[a.length - 1].toFixed(2), fps: +(1000 / (a.reduce(function (x, y) { return x + y; }, 0) / a.length)).toFixed(1) };
    },
    liqSample: function (u, v) { return FLWarp.sample(u, v); },
    tiledWarp: function (W, H, tile) { return tiledWithWarp(W, H, tile); },
    export50: function (frameId, stampOn, tileOpt) { return exportCtl ? exportCtl.export50(frameId, stampOn, tileOpt) : null; },
    export50Async: function (frameId, stampOn, tileOpt, hooks) {
      if (!exportCtl) { return Promise.resolve(null); }
      var fo = frameOpts();
      var f = fo.text && fo.text.on ? (fo.text.font || "sans") : "sans";
      var p = window.FLFontPack ? window.FLFontPack.ensureUsed(f, !!(fo.stamp && fo.stamp.on)) : Promise.resolve();
      return p.then(function () { return exportCtl.ensureTexture ? exportCtl.ensureTexture() : null; })
        .then(function () { return exportCtl.export50Async(frameId, stampOn, tileOpt, hooks); });
    },
    exportQueue: exportQueueAsync,
    cancelExport: function () { if (exportJob.active) { exportJob.cancel = true; } },
    exportProgress: function () { return { active: exportJob.active, cancel: exportJob.cancel, kind: exportJob.kind, pct: $("exportPct") ? $("exportPct").textContent : null, detail: $("exportDetail") ? $("exportDetail").textContent : null }; },
    queueInfo: function () {
      return { idx: imgQueueIdx, i: imgQueueIdx, n: imgQueue.length, names: imgQueue.map(function (it) { return it.name; }), items: imgQueue.map(function (it) { return { name: it.name, hasSnap: !!it.snap, exposure: it.snap && it.snap.opts ? it.snap.opts.exposure : null, exif: it.exif || null }; }) };
    },
    switchQueue: function (i) { return switchQueue(i); },
    applyTpl: function (id) { applyTemplate(window.FLPresetPack.templateById(id)); },
    mode: setMode,
    linMode: function (m) { $("linOn").checked = m > 0; $("linLutDomain").value = m > 1.5 ? "1" : "0"; draw(); return m; },
    blind: runBlind,
    blindCubes: blindCubes,
    blindVerify: function (i) {
      var list = blindCubes(), g0 = list[i];
      if (!g0) { return null; }
      var v = blindVars[i], grid = getGrid(lutById(v.lutId));
      // ★ R10-S1：按该格自己的变体参数合并（不是页面当前参数），并强制关双 LUT，避免把别的参数算进对比
      var opts = cubeSubset(window.FLPresetPack.merge(currentOpts(), v.opts));
      opts.dualEnabled = false; opts.dualMix = 0;
      var r = window.FLBlindBox.verifyBaked(g0.text, v, grid, opts, function (colors) {
        return sampleEngineForCube(colors, grid, opts);
      });
      draw();
      if (r && !r.error) {
        $("telRight").textContent = "真校验 " + r.n + " 样本 · ΔE 均值 " + r.meanDe + " / 最大 " + r.maxDe + " · RGB 最大差 " + r.maxRgbDiff + "/255";
      } else if (r && r.error) {
        $("telRight").textContent = "校验失败：" + r.error;
      }
      return r;
    },
    blindAt: function (opt) { return runBlind(opt); },
    blindLayout: function () { return blindLayout; },
    pickBlindAt: applyBlindIdx,
    hitBlind: function (x, y) { return blindLayout ? window.FLBlindBox.hitTest(blindLayout, x, y) : -1; },
    opts: currentOpts,
    // ★ R12-M1 手机端：库条目 / 应用 / 实拍小样
    curatedEntries: function () { return window.FLCuratedLuts ? window.FLCuratedLuts.slice() : []; },
    selfEntries: selfEntries,
    mobileEntries: function () { return selfEntries().concat(window.FLCuratedLuts ? window.FLCuratedLuts.slice() : []); },
    activeLut: function () { return activeA ? { id: activeA.id, name: activeA.name, tag: activeA.tag } : null; },
    cameraPayload: function () {
      var CAM_TOP14 = [
        "Portra 160", "Portra 400", "Fuji 400H_", "Fujii Velvia 50",
        "Kodak Tri X320", "VSCOX KG2 Kodak Gold 200", "Ilford HP5", "Kodak Portra 100t",
        "VSCO M4 Fade", "LateSunset", "Moonlight",
        "Fuji Classic Neg (经典负片)", "Fuji Classic Chrome (经典正片)", "CineStill 800T (灯光电影卷)"
      ];
      var all = window.FLCuratedLuts || [];
      var byName = {};
      all.forEach(function (e) { byName[e.name] = e; });
      var list = CAM_TOP14.map(function (n) { return byName[n]; }).filter(Boolean);
      var fallback = byName["Portra 400"] || list[0] || all[0] || null;
      var l = activeA || fallback;
      if (l && list.indexOf(l) < 0) { list.unshift(l); }
      if (!list.length && l) { list.push(l); }
      function bytesB64(u8) {
        if (!u8 || !u8.length) { return ""; }
        var s = "", i = 0;
        while (i < u8.length) { s += String.fromCharCode.apply(null, u8.subarray(i, Math.min(i + 4096, u8.length))); i += 4096; }
        return btoa(s);
      }
      function stripOf(e) {
        if (!e) { return null; }
        var st = getStrip(e);
        if (st && st.strip && st.strip.length) { return st; }
        var items = (window.FLLutBundle && window.FLLutBundle.items) ? window.FLLutBundle.items : [];
        for (var i = 0; i < items.length; i++) {
          if (items[i].n === e.name && items[i].d) {
            try {
              var bin = atob(items[i].d), u8 = new Uint8Array(bin.length);
              for (var k = 0; k < bin.length; k++) { u8[k] = bin.charCodeAt(k); }
              var size = window.FLLutBundle.grid || 17;
              var g = window.FLLutTools.uint8RgbToGrid(u8, size);
              var s2 = window.FLLutTools.gridToStrip(g);
              if (s2 && s2.strip && s2.strip.length) { return s2; }
            } catch (err) { }
          }
        }
        return null;
      }
      var st = l ? stripOf(l) : null;
      var strips = list.map(function (e) {
        var s = stripOf(e);
        return { name: e.name, size: s ? s.size : 0, b64: s ? bytesB64(s.strip) : "" };
      }).filter(function (s) { return s.size > 0 && s.b64; });
      var o = currentOpts();
      var hand = "right";
      try { if (window.FLMobileUI && window.FLMobileUI.getState) { hand = window.FLMobileUI.getState().hand || "right"; } } catch (e) { }
      return JSON.stringify({
        lutName: l ? l.name : "",
        lutSize: st ? st.size : 0,
        lutB64: st ? bytesB64(st.strip) : "",
        defaultFilm: l ? l.name : "Portra 400",
        strips: strips,
        hand: hand,
        exposure: Number(o.exposure || 0) / 10,
        contrast: Number(o.contrast || 0),
        saturation: Number(o.saturation || 0),
        vignette: Number(o.vignette || 0)
      });
    },
    applyEntry: function (e) {
      if (!e) { return Promise.resolve(null); }
      if (e.self && e.lutId) {
        var l = lutById(e.lutId);
        if (l) { selectA(l); return Promise.resolve({ id: l.id, name: l.name }); }
        return Promise.resolve(null);
      }
      return loadLibEntry(e).then(function (it) { return it ? { id: it.id, name: it.name } : null; });
    },
    applyLutByName: function (name) {
      var all = selfEntries().concat(window.FLCuratedLuts || []);
      for (var i = 0; i < all.length; i++) {
        if (all[i].name === name) { return this.applyEntry(all[i]); }
      }
      return Promise.resolve(null);
    },
    mobileThumb: mobileThumb,
    mobilePreview: mobilePreview,
    thumbStats: function () { return { visibleDraw: thumbStats.visibleDraw, invisibleDraw: thumbStats.invisibleDraw, totalDraw: thumbStats.totalDraw, observed: thumbStats.observed, queued: thumbStats.queued, visible: Object.keys(thumbVisibleKeys).length, cached: Object.keys(photoThumbCache).length }; },
    thumbRefresh: refreshThumbObserver,
    r10Opts: r10Opts,
    setR10: function (o) { applyR10(o || {}); draw(); return r10Opts(); },
    packCurrentText: function () {
      var fo = frameOpts();
      var txt = window.FLPresetPack.pack({
        id: "current_cur", name: "当前参数", tag: "参数", desc: "",
        lutId: activeA ? activeA.id : null, lutIdB: activeB ? activeB.id : null,
        frame: fo.frame, stamp: packStamp(),
        opts: currentOpts()
      }, { lutName: activeA ? activeA.name : null, lutNameB: activeB ? activeB.name : null });
      try {
        var d = JSON.parse(txt);
        d.geom = geometry ? window.FLGeometry.normalize(geometry) : null;
        d.frameState = captureFrameState();
        if (activeA && /^usr_/.test(activeA.id) && window.FLLutTools && window.FLLutTools.exportCubeText) {
          var g = getGrid(activeA);
          d.lutText = g ? window.FLLutTools.exportCubeText(g, activeA.name || "custom") : null;
        }
        return JSON.stringify(d, null, 1);
      } catch (e) { return txt; }
    },
    buildCurveTables: function (o) { return window.FLCurveTools.buildCurveTables(o || {}); },
    engine: function () { return eng; },
    probeHdr: function (w, h) { return eng.probeHdrGrade(w, h, currentOpts()); },
    fitScale: function (sw, sh, px, tp, bp) { return window.FLLutFrames.fitScale(sw, sh, px, tp, bp); },
    limits: function () { return window.FLLutFrames.limits; },
    frameOpts: frameOpts,
    framePrev: previewFrame,
    collageQueue: function () {
      return imgQueue.map(function (it, i) { return { i: i, name: it.name || ("底片 " + (i + 1)), w: it.im.naturalWidth || it.im.width, h: it.im.naturalHeight || it.im.height }; });
    },
    openSamples: function (urls) {
      if (!urls || !urls.length) { return Promise.resolve(0); }
      return Promise.all(urls.map(function (u, i) {
        return new Promise(function (res, rej) {
          var im = new Image();
          im.onload = function () { res({ im: im, name: "内置试片 " + (i + 1), url: u }); };
          im.onerror = function () { rej(new Error("sample load failed")); };
          im.src = u;
        });
      })).then(function (items) {
        installQueue(items, false);
        if (window.FLMobileUI && window.FLMobileUI.notifyImage) { window.FLMobileUI.notifyImage(); }
        return items.length;
      });
    },
    collageSources: function (maxW, picks) {
      if (!imgQueue.length) { return []; }
      saveQueueSnap();
      var sidx = imgQueueIdx, savedImg = img, savedPrev = previewCv, savedPeek = peek, savedGuard = histGuard;
      var savedSnap = imgQueue[sidx].snap, out = [];
      var list = (picks && picks.length) ? picks : imgQueue.map(function (_, i) { return i; }).slice(0, 4);
      try {
        list.forEach(function (i) {
          var item = imgQueue[i]; if (!item) { return; }
          imgQueueIdx = i; img = item.im; previewCv = null; peek = false; histGuard = true;
          try { applySnapshot(item.snap || savedSnap); } catch (e) { }
          var w = Math.min(maxW || 1800, item.im.naturalWidth || item.im.width || 1600);
          var src = renderSmall(currentOpts(), w);
          var cv = document.createElement("canvas");
          cv.width = src.width; cv.height = src.height;
          cv.getContext("2d").drawImage(src, 0, 0);
          out.push({ canvas: cv, name: item.name || ("底片 " + (i + 1)), index: i, w: cv.width, h: cv.height });
        });
      } finally {
        imgQueueIdx = sidx; img = savedImg; previewCv = savedPrev; peek = savedPeek; histGuard = true;
        try { applySnapshot(savedSnap); } catch (e2) { }
        histGuard = savedGuard; draw();
      }
      return out;
    },
    composeSmall: function (w) { return window.FLLutFrames.compose(renderSmall(currentOpts(), w || 480), frameOpts()); },
    packText: function (id) { return window.FLPresetPack.pack(window.FLPresetPack.templateById(id), { lutName: "x" }); },
    applyPack: function (txt) {
      var tpl = window.FLPresetPack.unpack(txt);
      var d = null;
      try { d = JSON.parse(txt); } catch (e) { }
      if (d && d.lutId && /^usr_/.test(d.lutId) && !lutById(d.lutId) && d.lutText && window.FLLutTools) {
        try { importCustomLutText(d.lutText, d.lutName || "导入 LUT"); } catch (e2) { }
      }
      applyTemplate(tpl);
      if (d && d.frameState) { applyFrameState(d.frameState); }
      if (d && d.geom && window.FLGeometry) {
        geometry = window.FLGeometry.normalize(d.geom);
        invalidateGeometry();
        draw(); histCommit();
      }
      return true;
    },
    cubeText: function () {
      var g = ($("dualOn").checked && activeB)
        ? window.FLLutTools.blendDualGrid(getGrid(activeA), getGrid(activeB), { mix: Number($("dualMix").value) / 100, mode: $("selDualMode").value })
        : (activeA ? getGrid(activeA) : null);
      return g ? window.FLLutTools.exportCubeText(g, "t") : null;
    },
    dualBlend: function (aId, bId, mix, mode) {
      var a = lutById(aId), b = lutById(bId);
      if (!a || !b) { return null; }
      return window.FLLutTools.blendDualGrid(getGrid(a), getGrid(b), { mix: mix, mode: mode || "mix" });
    },
    importGrid: function (g, name) {
      var item = { id: "t_" + Date.now(), name: name || "tmp", tag: "test", grid: g };
      luts.unshift(item); selectA(item); return item.id;
    },
    lutIds: function () { return luts.map(function (l) { return l.id; }); },
    refMatchUrl: function (u, name) {
      function makeBlob(text, type) { return new Blob([text], { type: type }); }
      return fetch(u).then(function (r) { return r.blob(); }).then(function (b) {
        refMatch(new File([b], name || "ref.jpg", { type: b.type || "image/jpeg" }));
        return true;
      });
    },
    top3: function () { return window._lastTop3 || null; },
    fullExportProbe: function () {
      if (!img) { return null; }
      var W = img.naturalWidth, H = img.naturalHeight;
      var t0 = performance.now();
      var res = tiledWithWarp(W, H, 2048);
      var t1 = performance.now();
      var fo = frameOpts();
      var cv = res.canvas;
      if (fo.frame !== "none" || fo.stamp.on || (fo.text && fo.text.on)) { cv = window.FLLutFrames.compose(cv, fo); }
      var t2 = performance.now();
      return {
        srcW: W, srcH: H, outW: cv.width, outH: cv.height, tiles: res.tiles,
        tileMs: Math.round(t1 - t0), frameMs: Math.round(t2 - t1), glErr: eng.gl.getError(),
        px: cv.width * cv.height
      };
    },
    vsFullProbe: function (tile) {
      if (!img) { return null; }
      var W = img.naturalWidth, H = img.naturalHeight, tl = Math.max(256, Number(tile) || 2048);
      var full = tiledWithWarp(W, H, Math.max(W, H));
      var tiled = tiledWithWarp(W, H, tl);
      var cF = full.canvas.getContext("2d"), cT = tiled.canvas.getContext("2d");
      var maxDiff = 0, gt1 = 0, n = 0, step = Math.max(1, Math.floor(H / 320));
      for (var y = 0; y < H; y += step) {
        var rf = cF.getImageData(0, y, W, 1).data, rt = cT.getImageData(0, y, W, 1).data;
        for (var i = 0; i < W * 4; i += 4) {
          for (var c = 0; c < 3; c++) {
            var d = Math.abs(rf[i + c] - rt[i + c]); n++;
            if (d > maxDiff) { maxDiff = d; }
            if (d > 1) { gt1++; }
          }
        }
      }
      return { srcW: W, srcH: H, outW: tiled.canvas.width, outH: tiled.canvas.height, tile: tl, tiles: tiled.tiles, fullTiles: full.tiles, rows: Math.ceil(H / step), maxDiff: maxDiff, gt1: gt1, n: n, glErr: eng.gl.getError() };
    },
    seamProbe: function (tile) {
      if (!img) { return null; }
      var W = img.naturalWidth, H = img.naturalHeight, tl = Math.max(256, Number(tile) || 2048);
      var res = tiledWithWarp(W, H, tl);
      var cv = res.canvas, ctx = cv.getContext("2d");
      var maxDiff = 0, gt1 = 0, n = 0, step = Math.max(1, Math.floor(H / 240));
      for (var y = 0; y < H; y += step) {
        var row = ctx.getImageData(0, y, W, 1).data;
        for (var x = tl; x < W; x += tl) {
          for (var c = 0; c < 3; c++) {
            var d = Math.abs(row[(x - 1) * 4 + c] - row[x * 4 + c]); n++;
            if (d > maxDiff) { maxDiff = d; }
            if (d > 1) { gt1++; }
          }
        }
      }
      return { srcW: W, srcH: H, outW: cv.width, outH: cv.height, tile: tl, tiles: res.tiles, rows: Math.ceil(H / step), maxDiff: maxDiff, gt1: gt1, n: n, glErr: eng.gl.getError() };
    },
    fullExportPreview: function (maxEdge, tile) {
      if (!img) { return null; }
      var geo = geometryFull();
      var W = geo ? geo.w : img.naturalWidth, H = geo ? geo.h : img.naturalHeight;
      var srcMax = Math.max(W, H);
      var targetW = Math.max(1, Math.round(W * Math.min(1, maxEdge / srcMax)));
      var targetH = Math.max(1, Math.round(targetW * H / W));
      var res = tiledWithWarp(targetW, targetH, Math.min(tile || 2048, Math.max(targetW, targetH)), geo ? geo.canvas : null);
      if (!res || !res.canvas) { return null; }
      var cv = res.canvas;
      if (window.FLTexturePack) { try { window.FLTexturePack.applyToCanvas(cv, window.FLTexturePack.config()); } catch (e) { } }
      var fo = frameOpts();
      if (fo.frame !== "none" || fo.stamp.on || (fo.text && fo.text.on)) { cv = window.FLLutFrames.compose(cv, fo); }
      var out = document.createElement("canvas");
      out.width = cv.width;
      out.height = cv.height;
      out.getContext("2d").drawImage(cv, 0, 0);
      return {
        url: out.toDataURL("image/jpeg", 0.92),
        w: out.width, h: out.height,
        sourceW: W, sourceH: H,
        requestedMaxEdge: maxEdge,
        degraded: false,
        tile: Math.min(tile || 2048, Math.max(targetW, targetH))
      };
    }
  };

  // R12-M5.3：滑杆与画布统一进入“交互态”。这里只登记指针生命周期，具体值变化仍由
  // 原 input 监听器触发 draw()，draw() 在交互态里自动合并到 rAF + 960 快档。
  function isInteractTarget(t) {
    if (!t || !t.closest) { return false; }
    if (t.closest('input[type="range"]')) { return true; }
    if (t.closest("button")) { return false; }
    return !!(t.closest("#stageMain") || t.closest("#flmStageHost") || t.closest("#flmGestureLayer") || t.closest("#curvePad"));
  }
  document.addEventListener("pointerdown", function (e) {
    if (isInteractTarget(e.target)) { beginInteract(e.target); }
  }, true);
  document.addEventListener("pointerup", function (e) {
    if (interactDepth > 0) { endInteract(); }
  }, true);
  document.addEventListener("pointercancel", function () {
    if (interactDepth > 0) { endInteract(); }
  }, true);
  document.addEventListener("change", function (e) {
    if (activeInput && e.target === activeInput && interactDepth > 0) { endInteract(); }
  }, true);
})();