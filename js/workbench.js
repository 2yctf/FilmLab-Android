/* 大暗房工作台 · v2.6（Panel 主入口 + 前端实时预演 + 柔和质感 + 配方 + 小样缓存）
 *
 * 三条硬要求：
 *   1) 菜单直开大窗：manifest 已把 workbench 改成 Panel，这里不需要再靠小面板转发。
 *   2) 预览不闪：只在「打开 / 换文档 / 点刷新底图」时调一次 flSnapshot 取 780px 基准图，
 *      之后滑杆、换 LUT、改暗角/颗粒全部在 Canvas 里算（FilmCanvas），跟手出图，不建临时文档。
 *   3) 想要像素级真实结果时点「PS 实样」（会调一次 flPreview，可能闪一下，属预期）。
 */
(function () {
  var cs = new CSInterface();
  var IN_CEP = (typeof window.__adobe_cep__ !== "undefined");

  /* ---- 灰屏修复（v2.9.2）----
   * CEP 的浮窗是先建好再显示；首次显示时 Chromium 不会自动重绘，
   * 窗口就停在 #535353 的灰壳上（DOM 其实已经加载完）。
   * 这里在 load / 重新可见 / 获得焦点 / 尺寸变化时各强推一次合成。 */
  var kickCount = 0;
  function flKickPaint(tag) {
    try {
      var b = document.body;
      if (!b) return;
      kickCount++;
      b.style.transform = "translateZ(0)";
      void b.offsetHeight;
      b.style.willChange = "transform";
      requestAnimationFrame(function () {
        b.style.transform = "none";
        b.style.willChange = "auto";
      });
      try { console.log("[paint-kick] " + tag + " #" + kickCount); } catch (e) {}
    } catch (e) {}
  }
  window.addEventListener("load", function () {
    flKickPaint("load");
    setTimeout(function () { flKickPaint("t300"); }, 300);
  });
  var _docSyncAt = 0;
  function checkActiveDocSoon() {
    if (!IN_CEP || typeof checkActiveDoc !== "function") { return; }
    var now = Date.now();
    if (now - _docSyncAt < 800) { return; }
    _docSyncAt = now;
    checkActiveDoc();
  }
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden) {
      flKickPaint("visible");
      checkActiveDocSoon();
    }
  });
  window.addEventListener("focus", function () { flKickPaint("focus"); checkActiveDocSoon(); });
  window.addEventListener("resize", function () {
    if (window.innerWidth > 0 && window.innerHeight > 0) flKickPaint("resize");
  });
  var BASE_EDGE = 780;
  var THUMB_EDGE = 200;
  var CARD_MAX = 260;
  var THUMB_BATCH = 80;
  var APP_VER = "v3.1-ui / v10";

  var allLuts = [], selected = null;
  var filter = { brand: "all", style: "", fam: "", scene: "" };
  var tint = [255, 90, 30];
  var leakRGB = [255, 72, 36];
  var appliedGroup = null;
  var qText = "";
  var thumbCache = {};           // key -> dataURL
  var thumbCur = {};             // lutPath -> {r,g,b} 256 级曲线
  var thumbQueue = [];
  var thumbBusy = false, thumbDone = 0, thumbTotal = 0;
  var baseReady = false, baseMeta = null, baseBusy = false;
  var rawMeter = null;          // R6：RAW 智能测光结果 {p5,p50,p95,ev,hi,notes}
  var renderRaf = null;
  var autoPreview = true;

  var MEM = { sel: "fl.wb.sel", opts: "fl.wb.opts", filt: "fl.wb.filter", recipes: "fl.wb.recipes" };
  var THUMB_STORE = "fl.wb.thumbs";
  // ★ R8 S3.1：缓存根从 C 盘临时目录迁到 E 盘工作区（thumbs=小样 JPG，work=中间大 TIFF）
  //   E 盘不可写（不在 / 无权限）自动回落原来的 C 盘目录，功能不降级，只是位置回去。
  var CACHE_ROOT = "E:/dsh-workspace/_tmp/flmlab_cache";
  var DISK_DIR = CACHE_ROOT + "/thumbs";
  var DISK_DIR_OLD = "C:/WINDOWS/TEMP/filmlab-thumbs";
  var WORK_DIR = CACHE_ROOT + "/work";
  // R6 缺陷 14：插件导出的中间大图（60MB 级）用完必须清，但 tile_*.tif 是 512×512 的
  // 颗粒母版缓存（<1MB，可复用），一律保留。启动清理必须延后 2s 异步跑，不许首屏扫盘。
  // 2026-11-26 补：flraw_*.tiff 也要清 —— RAW 解码产物单张 69MB，原来不在清单里，
  //   实测遗留 3 张就吃掉 208MB；批量通道靠每张 unlink 兜底，异常中断的残渣靠这里扫掉。
  var FL_BIG_RE = /^(base_|base_proc|flat_|pre_|portrait|baked|exact|grain|light|glow_|flraw_|ref_).*\.[tT][iI][fF]([fF])?$/;
  function cleanTempBig(dir, olderMs) {
    if (!fsNode || !dir) { return 0; }
    var n = 0, list;
    try { list = fsNode.readdirSync(dir); } catch (e1) { return 0; }
    for (var i = 0; i < list.length; i++) {
      var nm = String(list[i]);
      if (!FL_BIG_RE.test(nm)) { continue; }
      if (/^tile_/i.test(nm)) { continue; }
      var full = dir + "/" + nm;
      try {
        if (olderMs) {
          var st = fsNode.statSync(full);
          if (Date.now() - st.mtimeMs < olderMs) { continue; }
        }
        fsNode.unlinkSync(full); n++;
      } catch (e2) { }
    }
    return n;
  }
  function pruneThumbCache(maxFiles) {
    if (!fsNode) { return 0; }
    try {
      if (!fsNode.existsSync(DISK_DIR)) { return 0; }
      var names = fsNode.readdirSync(DISK_DIR).filter(function (nm) { return /\.jpg$/i.test(nm); });
      if (names.length <= (maxFiles || 400)) { return 0; }
      var stats = [], i;
      for (i = 0; i < names.length; i++) {
        var fp = DISK_DIR + "/" + names[i];
        try { stats.push({ fp: fp, nm: names[i], mt: fsNode.statSync(fp).mtimeMs || 0 }); } catch (e0) { }
      }
      stats.sort(function (a, b) { return a.mt - b.mt; });
      var keep = Math.min(250, maxFiles || 400), del = stats.length - keep, n = 0;
      for (i = 0; i < del; i++) {
        try {
          fsNode.unlinkSync(stats[i].fp);
          if (diskFiles) { delete diskFiles[stats[i].nm]; }
          n++;
        } catch (e1) { }
      }
      return n;
    } catch (e) { return 0; }
  }
  function cleanTempDirs(olderMs) {
    var bins = ["C:/WINDOWS/TEMP/flmlab", WORK_DIR];
    try { var osn = require("os"); bins.push(String(osn.tmpdir()).replace(/\\/g, "/") + "/flmlab"); } catch (e) { }
    // R7 任务4：单张拖入 .ARW 时 dcraw 会写插件目录下的 _bin/flmlab_tmp（同盘约束），旧 flraw_*.tiff 也要扫掉
    try { if (typeof EXT_DIR === "string" && EXT_DIR) { bins.push(EXT_DIR + "/_bin/flmlab_tmp"); } } catch (e3) { }
    var tot = 0;
    for (var bi2 = 0; bi2 < bins.length; bi2++) { tot += cleanTempBig(bins[bi2], olderMs); }
    return tot;
  }

  var fsNode = null, _photoMod = null, _photoTried = false;
  try { if (IN_CEP && typeof require === "function") { fsNode = require("fs"); } } catch (e) { fsNode = null; }
  // ★ R8 S3.1：逐级建目录（CEP 里的 Node 版本对 recursive 支持不一，手写循环最稳）
  function ensureDirDeep(p) {
    if (!fsNode || !p) { return false; }
    try { if (fsNode.existsSync(p)) { return true; } } catch (e0) { }
    var parts = String(p).split("/"), step = "", i2;
    for (i2 = 0; i2 < parts.length; i2++) {
      if (!parts[i2]) { continue; }
      step = (step === "") ? parts[i2] : (step + "/" + parts[i2]);
      try { if (!fsNode.existsSync(step)) { fsNode.mkdirSync(step, { recursive: true }); } } catch (e1) { }
    }
    try { return fsNode.existsSync(p); } catch (e2) { return false; }
  }
  var _diskInited = false, _diskFallback = false;
  function initDiskDir() {
    if (_diskInited || !fsNode) { return; }
    _diskInited = true;
    if (ensureDirDeep(DISK_DIR)) { return; }
    if (ensureDirDeep(DISK_DIR_OLD)) { DISK_DIR = DISK_DIR_OLD; _diskFallback = true; }
  }
  initDiskDir();
  var EXT_DIR = (function () {
    try { return String(cs.getSystemPath(SystemPath.EXTENSION)).replace(/\\/g, "/"); }
    catch (e) { return ""; }
  })();
  function getPhotoMod() {
    if (_photoMod) { return _photoMod; }
    if (_photoTried || !IN_CEP || typeof require !== "function") { return null; }
    _photoTried = true;
    try {
      var modPath = EXT_DIR ? (EXT_DIR + "/js/fl_photo.js") : "../js/fl_photo.js";
      _photoMod = require(modPath);
    } catch (e) { _photoMod = null; }
    return _photoMod;
  }

  function $(id) { return document.getElementById(id); }
  function memGet(k) {
    try { var s = window.localStorage.getItem(k); return s ? JSON.parse(s) : null; } catch (e) { return null; }
  }
  function memSet(k, v) {
    try { window.localStorage.setItem(k, JSON.stringify(v)); } catch (e) { }
  }
  function status(msg, kind) {
    var el = $("status");
    if (!el) { return; }
    el.textContent = msg;
    el.className = "status" + (kind ? " " + kind : "");
  }
  var memTimer = null;
  function memBadge(txt, on) {
    var el = $("memBadge");
    if (!el) { return; }
    el.textContent = txt;
    el.className = "membadge" + (on ? " on" : " off");
    if (memTimer) { clearTimeout(memTimer); memTimer = null; }
    if (on) { memTimer = setTimeout(function () { el.className = "membadge fade"; }, 12000); }
  }
  function link(on) {
    var el = $("linkState");
    if (!el) { return; }
    el.textContent = on ? "已连接 PS" : "未连接";
    el.className = "link" + (on ? " on" : " off");
  }

  var HOST_JSX = EXT_DIR ? (EXT_DIR + "/jsx/host.jsx") : "";
  var hostPrimed = false;

  function call(script, onDone, quiet) {
    if (!IN_CEP) { if (!quiet) { status("未运行在 PS 里：只做排版预览", "err"); } if (onDone) { onDone(null); } return; }
    var pre = (!hostPrimed && HOST_JSX) ? ('if(typeof flListLuts!=="function"){$.evalFile("' + HOST_JSX + '");};') : "";
    cs.evalScript(pre + script, function (raw) {
      if (raw === "EvalScript error." || raw === "" || raw === undefined) {
        hostPrimed = false;
        if (!quiet) { status("宿主脚本无响应", "err"); link(false); }
        if (onDone) { onDone(null); }
        return;
      }
      var data;
      try { raw = decodeURIComponent(raw); } catch (e) { }
      try { data = JSON.parse(raw); } catch (e) {
        if (!quiet) { status("返回异常：" + String(raw).slice(0, 120), "err"); }
        if (onDone) { onDone(null); }
        return;
      }
      hostPrimed = true;
      link(true);
      if (!data.ok && !quiet) { status(data.msg || "执行失败", "err"); }
      if (onDone) { onDone(data.ok ? data : null); }
    });
  }

  // ---------------- 风格元数据 ----------------
  function styleOf(l) {
    if (!l) { return null; }
    if (window.FilmStyles) { return window.FilmStyles.styleFor(l.name, l.brand); }
    return { tag: "—", desc: "", scene: "", colors: ["#666", "#999"], tone: "中性", contrast: "中", sat: "中", fams: [], scenes: [], traits: "" };
  }
  function styleCss(s) {    return window.FilmStyles ? window.FilmStyles.css(s.colors) : "linear-gradient(135deg,#666,#999)";
  }
  var BW_RE = /(tri[- ]?x|hp5|fp4|acros|delta|pan ?f|tmax|bw|b&w|black ?&? ?white|mono|silver|neopan|apx ?(100|400)|xp2)/i;
  function isBW(l) {
    if (!l) { return false; }
    if (BW_RE.test(String(l.name || ""))) { return true; }
    var st = l.style || styleOf(l);
    if (st && st.tag && /黑白|银盐/.test(st.tag)) { return true; }
    if (st && st.fams && st.fams.length) {
      for (var i = 0; i < st.fams.length; i++) { if (/黑白|银盐/.test(st.fams[i])) { return true; } }
    }
    return false;
  }
  function listOf(fn, fb) {
    try { return (window.FilmStyles && window.FilmStyles[fn]) ? window.FilmStyles[fn]() : fb; } catch (e) { return fb; }
  }

  // ---------------- v3.0 精选模式：型号归一化 + 曲线近似去重 ----------------
  var curatedLuts = [], curatedOn = true, curatedReady = false;
  try { curatedOn = (window.localStorage.getItem("fl.wb.curated") !== "0"); } catch (e) { }
  function normBase(n) {
    var s = String(n || "").toLowerCase();
    s = s.replace(/[（(][^)）]*[)）]/g, " ");
    s = s.replace(/[_\-]+/g, " ");
    for (var t = 0; t < 4; t++) {
      var before = s;
      s = s.replace(/\b(over|vib|viv|vibrant|nc|vc|ncwvf|std|soft|hard|fade|faded|warm|cool|cw|hk|alt|pro|mx|push(ed)?|pull(ed)?|exp)\b/g, " ");
      s = s.replace(/\s*(?:\+\+|--|[+\-~]+)\s*\d*(?:\.\d+)?\s*$/g, " ");
      s = s.replace(/(\d+)\s*(?:ev|stop)\b/g, "$1");
      s = s.replace(/\s+/g, " ").trim();
      if (s === before) { break; }
    }
    return s || String(n || "").toLowerCase();
  }
  function repScore(l) {
    var s = l.style || styleOf(l), sc = 0;
    var n = String(l.name || "");
    if (normBase(n) === n.toLowerCase().replace(/\s+/g, " ").trim()) { sc += 60; }   // 无后缀原版优先
    if (s && s.sat === "高") { sc += 30; } else if (s && s.sat === "中") { sc += 14; }
    if (s && s.contrast === "高") { sc += 8; }
    if (/fade|soft|washed|flat/i.test(n)) { sc -= 25; }
    sc -= Math.min(20, n.length / 3);
    return sc;
  }
  function sigDist(a, b) {
    if (!a || !b || a.length !== b.length) { return 999; }
    var d = 0, n = a.length;
    for (var i = 0; i < n; i++) { d += Math.abs(a[i] - b[i]); }
    return d / n;
  }
  var CURATED_CACHE = "fl.wb.curated.cache.v1", curatedJobId = 0;
  function lutLibSig(list) {
    var h = list.length | 0, i, s, j;
    for (i = 0; i < list.length; i++) {
      s = String(list[i].path || list[i].name || "");
      for (j = 0; j < s.length; j++) { h = ((h * 31) + s.charCodeAt(j)) | 0; }
    }
    return list.length + ":" + (h >>> 0).toString(16);
  }
  function buildCurated(forceRebuild) {
    curatedJobId++;
    var myJob = curatedJobId;
    var i, groups = {}, order = [];
    for (i = 0; i < allLuts.length; i++) {
      var k = normBase(allLuts[i].name);
      if (!groups[k]) { groups[k] = []; order.push(k); }
      groups[k].push(allLuts[i]);
    }
    var reps = [];
    for (i = 0; i < order.length; i++) {
      var g = groups[order[i]], best = g[0], bs = repScore(g[0]);
      for (var j = 1; j < g.length; j++) {
        var s2 = repScore(g[j]);
        if (s2 > bs) { bs = s2; best = g[j]; }
      }
      best._dupN = g.length;
      reps.push(best);
    }
    curatedLuts = reps;
    curatedReady = true;
    var label = function () {
      $("btnCurated").className = "mini" + (curatedOn ? " solid" : "");
      $("lutCount").textContent = curatedOn
        ? ("精选 " + curatedLuts.length + " / 全部 " + allLuts.length)
        : (allLuts.length + " 支 · 全部");
    };
    if (!IN_CEP) { label(); return; }
    var libSig = lutLibSig(allLuts);
    if (!forceRebuild) {
      var cached = memGet(CURATED_CACHE);
      if (cached && cached.sig === libSig && cached.paths && cached.paths.length) {
        var byAll = {};
        for (i = 0; i < allLuts.length; i++) { byAll[allLuts[i].path] = allLuts[i]; }
        var restored = [];
        for (i = 0; i < cached.paths.length; i++) { if (byAll[cached.paths[i]]) { restored.push(byAll[cached.paths[i]]); } }
        if (restored.length >= Math.max(10, reps.length * 0.3)) {
          curatedLuts = restored;
          label();
          return;
        }
      }
    }
    var paths = reps.map(function (r) { return r.path; });
    var sigs = [], idx = 0, CH = 40;
    var finish = function () {
      if (myJob !== curatedJobId || !sigs.length) { return; }
      sigs.sort(function (x, y) { return (y.c || 0) - (x.c || 0); });
      var keep = [], TH = 7.0;
      for (var q = 0; q < sigs.length; q++) {
        var it = sigs[q], dup = false;
        for (var w2 = 0; w2 < keep.length; w2++) {
          if (sigDist(it.s, keep[w2].s) < TH) { dup = true; break; }
        }
        if (!dup) { keep.push(it); }
      }
      var byPath = {}, sigPath = {};
      for (var z = 0; z < keep.length; z++) { byPath[keep[z].p] = 1; }
      for (var z2 = 0; z2 < sigs.length; z2++) { sigPath[sigs[z2].p] = 1; }
      var cn = reps.filter(function (r) { return byPath[r.path]; });
      cn = cn.concat(reps.filter(function (r) { return !sigPath[r.path]; }));
      curatedLuts = (cn.length < reps.length * 0.3) ? reps : cn;
      memSet(CURATED_CACHE, { sig: libSig, paths: curatedLuts.map(function (r) { return r.path; }) });
      label(); fillChips(); render();
      status("精选已缓存：" + curatedLuts.length + " 支（型号归一 " + allLuts.length + "→" + reps.length + " 支，下次打开秒开）", "ok");
    };
    function nextChunk() {
      if (myJob !== curatedJobId) { return; }
      if (idx >= paths.length) { finish(); return; }
      var part = paths.slice(idx, idx + CH); idx += Math.min(CH, paths.length - idx);
      call("flLutSigs(" + JSON.stringify(part.join("\n")) + ")", function (data) {
        if (myJob !== curatedJobId) { return; }
        if (data && data.items && data.items.length) { sigs = sigs.concat(data.items); }
        setTimeout(nextChunk, 35);
      }, true);
    }
    // 延后到首屏底图就绪后再后台精炼去重，避免打开面板时把 PS 卡住
    setTimeout(nextChunk, 1200);
    label();
  }
  function pool() { return (curatedOn && curatedReady && curatedLuts.length) ? curatedLuts : allLuts; }

  // ---------------- 四维筛选 ----------------
  var DIMS = [
    { key: "brand", label: "厂商", box: "brandChips" },
    { key: "style", label: "风格", box: "styleChips" },
    { key: "fam", label: "特征", box: "famChips" },
    { key: "scene", label: "场景", box: "sceneChips" }
  ];
  function textHit(l) { return !qText || l.name.toLowerCase().indexOf(qText) >= 0; }
  function hits(l, f, dim) {
    if (dim !== "brand" && f.brand && f.brand !== "all" && l.brand !== f.brand) { return false; }
    if (dim !== "style" && f.style && l.style.tag !== f.style) { return false; }
    if (dim !== "fam" && f.fam && l.style.fams.indexOf(f.fam) < 0) { return false; }
    if (dim !== "scene" && f.scene && l.style.scenes.indexOf(f.scene) < 0) { return false; }
    return textHit(l);
  }
  function passes(l, f) { return hits(l, f, "all"); }
  function visible() { return pool().filter(function (l) { return passes(l, filter); }); }
  function facetCount(dim, val) {
    var src = pool(), n = 0;
    for (var i = 0; i < src.length; i++) {
      var l = src[i];
      if (!hits(l, filter, dim)) { continue; }
      if (dim === "brand" ? l.brand !== val
        : (dim === "style" ? l.style.tag !== val
        : (dim === "fam" ? l.style.fams.indexOf(val) < 0 : l.style.scenes.indexOf(val) < 0))) { continue; }
      n++;
    }
    return n;
  }
  function facetTotal() {
    var src = pool(), n = 0;
    for (var i = 0; i < src.length; i++) { if (passes(src[i], filter)) { n++; } }
    return n;
  }
  function chip(text, active, count, dim, val) {
    var b = document.createElement("button");
    b.className = "chip" + (active ? " on" : "") + (count === 0 ? " dim" : "");
    b.setAttribute("data-k", dim); b.setAttribute("data-v", val);
    b.textContent = text;
    if (count !== null && count !== undefined) { var i = document.createElement("i"); i.textContent = count; b.appendChild(i); }
    return b;
  }
  function valuesOf(dim) {
    if (dim === "style") { return listOf("tagList", []); }
    if (dim === "fam") { return listOf("famList", []); }
    if (dim === "scene") { return listOf("sceneList", []); }
    var seen = {}, keys = [], i, b, src = pool();
    for (i = 0; i < src.length; i++) { b = src[i].brand; if (!seen[b]) { seen[b] = 1; keys.push(b); } }
    var order = { "Kodak": 1, "Fuji": 2, "VSCO": 3, "Agfa": 4, "Ilford": 5, "Polaroid": 6 };
    var counts = {};
    for (i = 0; i < src.length; i++) { counts[src[i].brand] = (counts[src[i].brand] || 0) + 1; }
    keys.sort(function (x, y) {
      var ox = order[x] || 99, oy = order[y] || 99;
      if (ox !== oy) { return ox - oy; }
      return counts[y] - counts[x];
    });
    return keys;
  }
  function updateFilterSummary() {
    var sum = $("filterSummary");
    if (!sum) { return; }
    var parts = [];
    if (filter.brand && filter.brand !== "all") { parts.push(filter.brand); }
    if (filter.style) { parts.push(filter.style); }
    if (filter.fam) { parts.push(filter.fam); }
    if (filter.scene) { parts.push(filter.scene); }
    if (qText) { parts.push("“" + qText + "”"); }
    sum.textContent = parts.length ? parts.join(" · ") : "全部";
  }
  function fillChips() {
    qText = $("search").value.trim().toLowerCase();
    for (var d = 0; d < DIMS.length; d++) {
      var dim = DIMS[d], box = $(dim.box);
      if (!box) { continue; }
      box.innerHTML = "";
      var allVal = (dim.key === "brand") ? "all" : "";
      var isAll = (dim.key === "brand") ? (!filter.brand || filter.brand === "all") : !filter[dim.key];
      box.appendChild(chip("全部", isAll, (dim.key === "brand" ? facetTotal() : null), dim.key, allVal));
      var vals = valuesOf(dim.key);
      for (var i = 0; i < vals.length; i++) {
        box.appendChild(chip(vals[i], filter[dim.key] === vals[i], facetCount(dim.key, vals[i]), dim.key, vals[i]));
      }
    }
    updateFilterSummary();
  }
  function onChipClick(e) {
    var el = e.target.closest ? e.target.closest(".chip") : null;
    if (!el) { return; }
    var dim = el.getAttribute("data-k"), val = el.getAttribute("data-v");
    if (!dim) { return; }
    filter[dim] = val;
    memSet(MEM.filt, filter);
    fillChips(); render(); updateDiag();
    var parts = [];
    for (var i = 0; i < DIMS.length; i++) {
      var fv = filter[DIMS[i].key];
      parts.push(DIMS[i].label + " " + ((!fv || fv === "all") ? "全部" : fv));
    }
    status("筛选：" + parts.join(" ｜ "));
  }

  // ---------------- 底图（只在这里碰 PS 文档） ----------------
  function loadBaseline(force) {
    if (!IN_CEP) { status("未运行在 PS 里：没有底图，只验排版"); updateDiag(); return; }
    if (baseBusy) { return; }
    baseBusy = true;
    status("取底图…（只切一次文档，之后预览全在前端算）");
    call("flSnapshot(" + BASE_EDGE + ")", function (data) {
      baseBusy = false;
      if (!data) { updateDiag(); return; }
      var img = new Image();
      img.onload = function () {
        baseReady = true; baseMeta = data;
        FilmCanvas.setBaseline(img, data);
        computeRawMeter(img);
        ensureLut(selected ? selected.path : null, function () {
          renderNow(true);
          if (!docId || force) { askDocId(); }
          else { updateDiag(); }
          status("底图就绪 " + data.w + "×" + data.h + " · 之后拖滑杆不再碰 PS", "ok");
        });
      };
      img.onerror = function () { baseReady = false; status("底图加载失败：" + data.path, "err"); updateDiag(); };
      img.src = toFileURL(data.path) + "?t=" + data.ts;
    });
  }

  // R6：RAW 智能测光（在前端底图上算，p5/p50/p95 → 安全 EV 与高光保护）
  function computeRawMeter(img) {
    rawMeter = null;
    try {
      var FG = window.FLGrade;
      if (!FG || !FG.autoMeter) { return null; }
      var c = document.createElement("canvas");
      c.width = img.width; c.height = img.height;
      var g = c.getContext("2d");
      g.drawImage(img, 0, 0);
      var d = g.getImageData(0, 0, c.width, c.height).data;
      var n = c.width * c.height, b = new Uint8Array(n * 3), i;
      for (i = 0; i < n; i++) { b[i * 3] = d[i * 4]; b[i * 3 + 1] = d[i * 4 + 1]; b[i * 3 + 2] = d[i * 4 + 2]; }
      var m = FG.autoMeter(b, c.width, c.height);
      rawMeter = { p5: m.p5, p50: m.p50, p95: m.p95, ev: m.ev, hi: m.hi, notes: m.notes };
      if ($("vRawMeter")) { $("vRawMeter").textContent = m.notes; }
    } catch (e) { rawMeter = null; }
    return rawMeter;
  }

  // R6：把 .ARW/.DNG/.CR2/.NEF/.RAF（以及普通图）直接拖进试印台 → 静默打开 + 换底图
  function dropPath(e) {
    var dt = e.dataTransfer;
    if (!dt) { return ""; }
    if (dt.files && dt.files.length) {
      var f = dt.files[0];
      if (f && f.path) { return String(f.path); }
    }
    var uri = "";
    try { uri = dt.getData("text/uri-list") || dt.getData("text/plain") || ""; } catch (e2) { uri = ""; }
    uri = String(uri).split("\n")[0].trim();
    if (/^file:\/\//i.test(uri)) {
      var q = decodeURIComponent(uri.replace(/^file:\/\//i, ""));
      q = q.replace(/^\/([A-Za-z]:)/, "$1");
      return q;
    }
    return "";
  }

  function bindDrop() {
    var zone = $("frame");
    if (!zone) { return; }
    var over = function (e) { e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = "copy"; zone.style.outline = "2px dashed #c9a86a"; zone.style.outlineOffset = "-4px"; };
    var out = function (e) { e.preventDefault(); zone.style.outline = ""; };
    zone.addEventListener("dragover", over);
    zone.addEventListener("dragenter", over);
    zone.addEventListener("dragleave", out);
    zone.addEventListener("drop", function (e) {
      e.preventDefault(); e.stopPropagation();
      zone.style.outline = "";
      var path = dropPath(e);
      if (!path) { status("没认出拖进来的文件路径（请从资源管理器拖文件）", "err"); return; }
      if (!IN_CEP) { status("未运行在 PS 里：拖入只做提示", "err"); return; }
      var nm = path.replace(/^.*[\\\/]/, "");
      var isRaw = /\.(arw|dng|cr2|cr3|nef|raf|orf|rw2|srf|sr2)$/i.test(path);
      var openIt = function (target, tag) {
        call("flOpenPath(" + JSON.stringify(target) + ")", function (d) {
          if (!d) { status("打不开这张：" + nm, "err"); return; }
          status("已打开 " + d.name + "（" + d.w + "×" + d.h + "）" + (tag || "") + "，换底图…", "ok");
          loadBaseline(true);
        });
      };
      if (isRaw) {
        var pm = getPhotoMod();
        if (!pm || !pm.decodeRaw) { status("RAW 通道不可用（Node 模块未加载）", "err"); return; }
        status("RAW 静默解码（LibRaw）…" + nm, "warn");
        var dec = null, err = null;
        try { dec = pm.decodeRaw(path, {}); } catch (eD) { err = String((eD && eD.message) || eD); }
        if (err) { status(err, "err"); return; }
        status("已解码（" + dec.ms + "ms，含复制 " + dec.copyMs + "ms），正在进 PS…", "ok");
        openIt(dec.path, "，RAW→TIFF 静默通道");
        return;
      }
      status("打开 " + nm + " …");
      openIt(path, "");
    });
  }

  function toFileURL(p) {
    var s = String(p).replace(/\\/g, "/");
    s = s.split("/").map(function (seg) { return seg === "" ? "" : encodeURIComponent(seg); }).join("/");
    if (/^[A-Za-z]:/.test(s)) { return "file:///" + s; }
    if (s.charAt(0) === "/") { return "file://" + s; }
    return "file:///" + s;
  }

  // ---------------- LUT 3D 网格（Node 直读 .cube/.3dl，一次解析、缓存） ----------------
  // R2：真三维网格（N×N×N×3，索引 (b,g,r)）+ 四面体插值，前端不再靠 1D 灰轴曲线猜颜色。
  //   轴序不靠规范猜：三种铺法各算一遍「同一行相邻节点的输出跳变」，取最平滑的那种
  //   （.cube 一般是 R 最快；Adobe 自带的 Picture Instruments .3dl 实测是 B 最快）。
  var lut3dCache = {}, lutFitCache = {};
  function parseLutText(txt, isCube) {
    var lines = String(txt).split(/\r?\n/), size = 0, maxV = 0, nums = [], i;
    for (i = 0; i < lines.length; i++) {
      var s = lines[i].trim();
      if (!s || s.charAt(0) === "#") { continue; }
      if (isCube) {
        var m;
        if ((m = /^LUT_3D_SIZE\s+(\d+)/i.exec(s))) { size = Number(m[1]); continue; }
        if (/^DOMAIN_/i.test(s)) { continue; }
        if (/^TITLE/i.test(s)) { continue; }
      }
      var p = s.split(/\s+/);
      if (p.length !== 3) { continue; }
      var a = Number(p[0]), b = Number(p[1]), c = Number(p[2]);
      if (!isFinite(a) || !isFinite(b) || !isFinite(c)) { continue; }
      nums.push(a, b, c);
      if (a > maxV) { maxV = a; } if (b > maxV) { maxV = b; } if (c > maxV) { maxV = c; }
    }
    var n = nums.length / 3;
    if (!size) { size = Math.round(Math.pow(n, 1 / 3)); }
    var scale = (maxV > 1.5) ? 255 / maxV : 255;
    return { size: size, raw: nums, scale: scale, maxV: maxV };
  }
  function chooseOrder(raw) {
    // 轴序判定（用户指出的 bug 修复）：原实现循环没用到 oi，三轮算同一句 → 永远返回 rfb。
    // 正确做法：stride=1 看相邻两个节点（只差最快的那个轴一档），统计输出 R/G/B 哪一维跳变最大：
    //   输出 R 变化最大 → 文件是 R 最快（.cube 规范）；输出 B 最大 → B 最快（Adobe 部分 .3dl）。
    var d = [0, 0, 0], n = 0, i;
    for (i = 0; i + 5 < raw.length; i += 3) {
      d[0] += Math.abs(raw[i + 3] - raw[i]);
      d[1] += Math.abs(raw[i + 4] - raw[i + 1]);
      d[2] += Math.abs(raw[i + 5] - raw[i + 2]);
      n++;
    }
    var mx = 0;
    for (i = 1; i < 3; i++) { if (d[i] > d[mx]) { mx = i; } }
    return { key: ["rfb", "gfast", "bfast"][mx], avg: d.map(function (x) { return n ? x / n : 0; }), dim: mx };
  }
  function buildGrid(raw, size, scale, orderKey) {
    var data = new Float32Array(size * size * size * 3), idx, o, r0, g0, b0;
    for (idx = 0; idx < size * size * size; idx++) {
      var fdx = idx % size, mdx = Math.floor(idx / size) % size, sdx = Math.floor(idx / (size * size));
      if (orderKey === "rfb") { r0 = fdx; g0 = mdx; b0 = sdx; }
      else if (orderKey === "gfast") { g0 = fdx; r0 = mdx; b0 = sdx; }
      else { b0 = fdx; g0 = mdx; r0 = sdx; }   // 修复：B 最快时是为了 g 居中、r 最慢（原来写反了）
      o = ((b0 * size + g0) * size + r0) * 3;
      data[o] = raw[idx * 3] * scale;
      data[o + 1] = raw[idx * 3 + 1] * scale;
      data[o + 2] = raw[idx * 3 + 2] * scale;
    }
    return data;
  }
  function tetraAt(g, r, gg, b, out) {
    var n = g.size, d = g.data, mx = n - 1;
    var fr = clampNum(r, 0, 255) / 255 * mx, fg = clampNum(gg, 0, 255) / 255 * mx, fb = clampNum(b, 0, 255) / 255 * mx;
    var i0 = Math.min(mx - 1, Math.floor(fr)), j0 = Math.min(mx - 1, Math.floor(fg)), k0 = Math.min(mx - 1, Math.floor(fb));
    var dr = fr - i0, dg = fg - j0, db = fb - k0;
    /* 缺陷 13：off() 原来每个像素都重建一次闭包，已提到模块级 */
    var o000 = offIdx(n, i0, j0, k0), o111 = offIdx(n, i0 + 1, j0 + 1, k0 + 1);
    var oA = o000, oB, oC, oD = o111, wA, wB, wC, wD;
    if (dr >= dg) {
      if (dg >= db) { oB = offIdx(n, i0 + 1, j0, k0); oC = offIdx(n, i0 + 1, j0 + 1, k0); wA = 1 - dr; wB = dr - dg; wC = dg - db; wD = db; }
      else if (dr >= db) { oB = offIdx(n, i0 + 1, j0, k0); oC = offIdx(n, i0 + 1, j0, k0 + 1); wA = 1 - dr; wB = dr - db; wC = db - dg; wD = dg; }
      else { oB = offIdx(n, i0, j0, k0 + 1); oC = offIdx(n, i0 + 1, j0, k0 + 1); wA = 1 - db; wB = db - dr; wC = dr - dg; wD = dg; }
    } else {
      if (db >= dg) { oB = offIdx(n, i0, j0, k0 + 1); oC = offIdx(n, i0, j0 + 1, k0 + 1); wA = 1 - db; wB = db - dg; wC = dg - dr; wD = dr; }
      else if (db >= dr) { oB = offIdx(n, i0, j0 + 1, k0); oC = offIdx(n, i0, j0 + 1, k0 + 1); wA = 1 - dg; wB = dg - db; wC = db - dr; wD = dr; }
      else { oB = offIdx(n, i0, j0 + 1, k0); oC = offIdx(n, i0 + 1, j0 + 1, k0); wA = 1 - dg; wB = dg - dr; wC = dr - db; wD = db; }
    }
    out[0] = wA * d[oA] + wB * d[oB] + wC * d[oC] + wD * d[oD];
    out[1] = wA * d[oA + 1] + wB * d[oB + 1] + wC * d[oC + 1] + wD * d[oD + 1];
    out[2] = wA * d[oA + 2] + wB * d[oB + 2] + wC * d[oC + 2] + wD * d[oD + 2];
    return out;
  }
  function loadLut3D(path) {
    if (!fsNode || !/\.(cube|3dl)$/i.test(path || "")) { return null; }
    if (lut3dCache[path]) { return lut3dCache[path]; }
    var fsp = String(path);
    if (fsp.indexOf("file://") === 0) { fsp = decodeURIComponent(fsp.slice(7)); }
    else { try { fsp = decodeURIComponent(fsp); } catch (e0) {} }
    try {
      var txt = fsNode.readFileSync(fsp, "utf8");
      var p = parseLutText(txt, /\.cube$/i.test(path));
      if (!p.size || p.raw.length < 24) { return null; }
      var od = chooseOrder(p.raw, p.size);
      var g = { size: p.size, data: buildGrid(p.raw, p.size, p.scale, od.key), order: od.key, orderAvg: od.avg };
      lut3dCache[path] = g;
      return g;
    } catch (e) { return null; }
  }
  // 拟合：矩阵（3×3+常数）+ 三通道残差曲线 —— 与 host.jsx 的 flLutFit 一一对应
  function fitLut3D(g) {
    var i, j, c, s = [], kg = 9;
    var satOf = function (r, gg, b) {
      r /= 255; gg /= 255; b /= 255;
      var mx = Math.max(r, gg, b), mn = Math.min(r, gg, b), L = (mx + mn) / 2, d = mx - mn;
      if (d < 1e-5) { return 0; }
      return L > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
    };
    for (var bi = 0; bi < kg; bi++) for (var gi = 0; gi < kg; gi++) for (var ri = 0; ri < kg; ri++) {
      var r = ri / (kg - 1) * 255, gg = gi / (kg - 1) * 255, b = bi / (kg - 1) * 255;
      var y = tetraAt(g, r, gg, b, [0, 0, 0]);
      s.push([r / 255, gg / 255, b / 255, y[0] / 255, y[1] / 255, y[2] / 255]);
    }
    var XtX = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];
    var XtY = [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for (i = 0; i < s.length; i++) {
      var x = [s[i][0], s[i][1], s[i][2], 1];
      // 权重：饱和的彩色点权重更高，灰轴交给第 3 层曲线兜底（否则低饱和点会把矩阵拉向「整体压暗」，红/肤色跟着掉）
      var wt = 1;
      for (j = 0; j < 4; j++) {
        for (c = 0; c < 4; c++) { XtX[j][c] += wt * x[j] * x[c]; }
        for (c = 0; c < 3; c++) { XtY[j][c] += wt * x[j] * s[i][3 + c]; }
      }
    }
    var lam = 0.06;
    for (j = 0; j < 3; j++) { XtX[j][j] += lam; }
    XtX[3][3] += lam * 0.02;
    var B = [[], [], [], []], A = [[], [], []];
    for (c = 0; c < 3; c++) {
      var M = [], yv = [];
      for (j = 0; j < 4; j++) { M.push(XtX[j].slice()); yv.push(XtY[j][c]); }
      for (var col = 0; col < 4; col++) {
        var piv = col, rr;
        for (rr = col + 1; rr < 4; rr++) { if (Math.abs(M[rr][col]) > Math.abs(M[piv][col])) { piv = rr; } }
        var tmp = M[col]; M[col] = M[piv]; M[piv] = tmp;
        var ty = yv[col]; yv[col] = yv[piv]; yv[piv] = ty;
        for (rr = col + 1; rr < 4; rr++) {
          var f2 = M[rr][col] / (M[col][col] || 1e-9);
          for (var cc = col; cc < 4; cc++) { M[rr][cc] -= f2 * M[col][cc]; }
          yv[rr] -= f2 * yv[col];
        }
      }
      var w = [0, 0, 0, 0];
      for (j = 3; j >= 0; j--) {
        var acc = yv[j];
        for (var cc2 = j + 1; cc2 < 4; cc2++) { acc -= M[j][cc2] * w[cc2]; }
        w[j] = acc / (M[j][j] || 1e-9);
      }
      for (j = 0; j < 4; j++) { B[j][c] = w[j]; }
    }
    for (j = 0; j < 3; j++) { A[j] = [B[0][j], B[1][j], B[2][j], B[3][j]]; }

    var applyM = function (r, gg, b) {
      var x2 = [r / 255, gg / 255, b / 255, 1], o2 = [0, 0, 0];
      for (var q = 0; q < 3; q++) { o2[q] = (A[q][0] * x2[0] + A[q][1] * x2[1] + A[q][2] * x2[2] + A[q][3]) * 255; }
      return o2;
    };
    // ---------- 第 2 层：6 色分色残差（分带 ΔH/ΔS/ΔL，写成 PS HStr 的 6 组 Adjs） ----------
    // PS 27.4 的 HStr 必须带 LclR + 4 个色相边界，否则一律按 Master 处理（见 host.jsx 的 flHueSatBands）
    // 对称 60° 分带（用户 2026-11-25 指定）：Rd 330–30 / Yllw 30–90 / Grn 90–150 / Cyn 150–210 / Bl 210–270 / Mgnt 270–330
    var BANDS = [
      { c: "Rd  ", h0: 330, h1: 30 }, { c: "Yllw", h0: 30, h1: 90 }, { c: "Grn ", h0: 90, h1: 150 },
      { c: "Cyn ", h0: 150, h1: 210 }, { c: "Bl  ", h0: 210, h1: 270 }, { c: "Mgnt", h0: 270, h1: 330 }
    ];
    function bandOf(hd) {
      for (var bi2 = 0; bi2 < BANDS.length; bi2++) {
        var bd = BANDS[bi2];
        if (bd.h1 > bd.h0) { if (hd >= bd.h0 && hd < bd.h1) { return bd; } }
        else { if (hd >= bd.h0 || hd < bd.h1) { return bd; } }
      }
      return null;
    }
    function hslOf(r, gg, b) {
      r /= 255; gg /= 255; b /= 255;
      var mx = Math.max(r, gg, b), mn = Math.min(r, gg, b), L = (mx + mn) / 2, S = 0, H = 0, d = mx - mn;
      if (d > 1e-5) {
        S = L > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
        if (mx === r) { H = ((gg - b) / d) % 6; } else if (mx === gg) { H = (b - r) / d + 2; } else { H = (r - gg) / d + 4; }
        H /= 6; if (H < 0) { H += 1; }
      }
      return [H, S, L];
    }
    function rgbOfHsl(H, S, L) {
      if (S <= 0) { var vv = L * 255; return [vv, vv, vv]; }
      var q = L < 0.5 ? L * (1 + S) : L + S - L * S, pp = 2 * L - q;
      function hue(t) {
        if (t < 0) { t += 1; } if (t > 1) { t -= 1; }
        if (t < 1 / 6) { return pp + (q - pp) * 6 * t; }
        if (t < 1 / 2) { return q; }
        if (t < 2 / 3) { return pp + (q - pp) * (2 / 3 - t) * 6; }
        return pp;
      }
      return [hue(H + 1 / 3) * 255, hue(H) * 255, hue(H - 1 / 3) * 255];
    }
    var accB = {};
    for (i = 0; i < BANDS.length; i++) { accB[BANDS[i].c] = { dh: 0, ds: 0, dl: 0, n: 0 }; }
    for (i = 0; i < s.length; i++) {
      var mB = applyM(s[i][0] * 255, s[i][1] * 255, s[i][2] * 255);
      if (mB[0] < 1 || mB[1] < 1 || mB[2] < 1 || mB[0] > 254 || mB[1] > 254 || mB[2] > 254) { continue; }
      var hc = hslOf(mB[0], mB[1], mB[2]), ht2 = hslOf(s[i][3] * 255, s[i][4] * 255, s[i][5] * 255);
      if (hc[1] < 0.18) { continue; }
      var bnd = bandOf(hc[0] * 360);
      if (!bnd) { continue; }
      var dh2 = (ht2[0] - hc[0]) * 360;
      if (dh2 > 180) { dh2 -= 360; } if (dh2 < -180) { dh2 += 360; }
      var ab = accB[bnd.c];
      ab.dh += dh2; ab.ds += (ht2[1] - hc[1]); ab.dl += (ht2[2] - hc[2]); ab.n++;
    }
    var hstr = [];
    for (i = 0; i < BANDS.length; i++) {
      var ab2 = accB[BANDS[i].c];
      if (!ab2.n) { continue; }
      // 色相位移一律给 0：PS 的 6 个色带在边界处有 ±30° 的过渡斜坡（如 Cyn 165-195 与 Bl 195-285 在 195~225 之间叠着），
      // 写 H 会把相邻色带一起带走（实测 400h+1.3dl 的蓝被 Cyn/Bl 重叠区抬了 +46 绿）。只保留 S/L 修正更安全。
      hstr.push({
        c: BANDS[i].c,
        h: 0,
        s: clampNum(ab2.ds / ab2.n * 98, -45, 45),
        l: clampNum(ab2.dl / ab2.n * 196, -35, 35)
      });
    }
    // 模拟「PS 里矩阵层 + 分色层」在某个像素上的结果（灰轴曲线就是在这一层之后拟合的）
    var applyBand = function (rgb) {
      var h3 = hslOf(rgb[0], rgb[1], rgb[2]);
      if (h3[1] < 0.10) { return rgb; }
      var bd2 = bandOf(h3[0] * 360);
      if (!bd2) { return rgb; }
      var eb = null;
      for (var ii = 0; ii < hstr.length; ii++) { if (hstr[ii].c === bd2.c) { eb = hstr[ii]; } }
      if (!eb) { return rgb; }
      return rgbOfHsl(((h3[0] + eb.h / 360) % 1 + 1) % 1, clampNum(h3[1] + eb.s / 98, 0, 1), clampNum(h3[2] + eb.l / 196, 0, 1));
    };
    // 第 3 层：灰轴残差曲线（用户指出的 bug 修复）
    // 原来把 729 个彩色点全塞进 16 个桶求平均，强风格化 LUT（Candlelight）的高饱和偏色点把灰轴平均歪 →
    // 灰 128 偏 ΔE 16.8。现在只用灰轴 (v,v,v)：x = 矩阵+分色后的实际值，y = tetraAt(v,v,v)，灰轴残差直接压到 0~1。
    var pairs = [[[], []], [[], []], [[], []]];
    for (i = 0; i <= 255; i += 8) {
      var mm = applyBand(applyM(i, i, i)), tt = tetraAt(g, i, i, i, [0, 0, 0]);
      for (c = 0; c < 3; c++) { pairs[c][0].push(clampNum(mm[c], 0, 255)); pairs[c][1].push(clampNum(tt[c], 0, 255)); }
    }
    function fitCurve(px, py) {
      // 灰轴专用：点本来就是 (x=M(v,v,v) → y=target) 的一一对应，直接按 x 排序、同 x 取均值、单向不打结
      var i2, pairs2 = [];
      for (i2 = 0; i2 < px.length; i2++) { pairs2.push([px[i2], py[i2]]); }
      pairs2.sort(function (a, b) { return a[0] - b[0]; });
      var merged = [], curX = -1, sum = 0, cnt = 0;
      for (i2 = 0; i2 < pairs2.length; i2++) {
        var xx = Math.round(pairs2[i2][0]);
        if (curX >= 0 && xx !== curX) { merged.push([curX, sum / cnt]); curX = xx; sum = 0; cnt = 0; }
        if (curX < 0) { curX = xx; }
        sum += pairs2[i2][1]; cnt++;
      }
      if (curX >= 0) { merged.push([curX, sum / cnt]); }
      var pts = [], last = -1;
      for (i2 = 0; i2 < merged.length; i2++) {
        var v = merged[i2][1];
        if (last >= 0 && v < last) { v = last; }
        last = v;
        pts.push([Math.round(merged[i2][0]), Math.round(v)]);
      }
      if (pts.length < 2) { return [[0, 0], [128, 128], [255, 255]]; }
      if (pts[0][0] > 0) { pts.unshift([0, pts[0][1]]); }
      var lp = pts[pts.length - 1];
      if (lp[0] < 255) { pts.push([255, lp[1]]); }
      return pts;
    }
    return { m: A, hstr: hstr, curves: { r: fitCurve(pairs[0][0], pairs[0][1]), g: fitCurve(pairs[1][0], pairs[1][1]), b: fitCurve(pairs[2][0], pairs[2][1]) } };
  }
  function lutFitOf(path) {
    if (!path) { return null; }
    if (lutFitCache[path] !== undefined) { return lutFitCache[path]; }
    var g = loadLut3D(path);
    if (!g) { lutFitCache[path] = null; return null; }
    try { lutFitCache[path] = fitLut3D(g); } catch (e) { lutFitCache[path] = null; }
    return lutFitCache[path];
  }

  // ---------------- LUT 曲线（一次读、缓存成 256 级） ----------------
  function interp256(samples) {
    var out = new Float32Array(256), i, j;
    for (i = 0; i < 256; i++) {
      j = Math.min(32, Math.floor(i / 8));
      var t = (i - j * 8) / 8;
      var a = samples[j], b = samples[Math.min(32, j + 1)];
      out[i] = a + (b - a) * t;
    }
    return out;
  }
  function ensureLut(path, cb) {
    if (!path) { FilmCanvas.clearLut(); FilmCanvas.clearLut3D(); if (cb) { cb(false); } return; }
    var g3 = loadLut3D(path);
    if (g3) { FilmCanvas.setLut3D(g3); FilmCanvas.clearLut(); if (cb) { cb(true); } return; }
    if (thumbCur[path]) { FilmCanvas.setLut(thumbCur[path]); FilmCanvas.clearLut3D(); if (cb) { cb(true); } return; }
    call("flLutAx(" + JSON.stringify(path) + ")", function (data) {
      if (!data) { FilmCanvas.clearLut(); FilmCanvas.clearLut3D(); if (cb) { cb(false); } return; }
      var c = { r: interp256(data.r), g: interp256(data.g), b: interp256(data.b) };
      thumbCur[path] = c;
      FilmCanvas.clearLut3D();
      FilmCanvas.setLut(c);
      if (cb) { cb(true); }
    }, true);
  }

  // ---------------- 实时渲染 ----------------
  // 对比模式：单图 / 分屏拉杆 / 并排；zoom 控制 1:1
  var cmpMode = "single", zoomOn = false, splitPos = 0.5, fxCanvas = null;

  function ensureFx(w, h) {
    if (!fxCanvas) { fxCanvas = document.createElement("canvas"); }
    fxCanvas.width = w; fxCanvas.height = h;
    return fxCanvas;
  }
  function composeSplit() {
    var c = $("pvCanvas"), base = FilmCanvas.getBase();
    if (!c || !base || !fxCanvas) { return; }
    var w = c.width, h = c.height, cut = Math.round(w * splitPos);
    var x = c.getContext("2d");
    x.clearRect(0, 0, w, h);
    x.drawImage(base, 0, 0, w, h, 0, 0, w, h);
    if (cut < w) { x.drawImage(fxCanvas, cut, 0, w - cut, h, cut, 0, w - cut, h); }
    x.strokeStyle = "rgba(255,220,200,.85)";
    x.lineWidth = 2;
    x.beginPath(); x.moveTo(cut, 0); x.lineTo(cut, h); x.stroke();
  }
  function setSplitLine(show) {
    var sl = $("splitLine");
    if (!sl) { return; }
    sl.className = "splitline" + (show ? " on" : "");
    if (show) { sl.style.left = (splitPos * 100).toFixed(2) + "%"; }
  }
  function renderNow(force) {
    var canvas = $("pvCanvas"), canvasB = $("pvCanvasB"), img = $("pvImg"), empty = $("pvEmpty");
    if (!baseReady) {
      if (empty) { empty.style.display = "flex"; }
      if (canvas) { canvas.className = ""; }
      if (canvasB) { canvasB.className = ""; }
      if (img) { img.className = ""; }
      setSplitLine(false);
      return;
    }
    if (empty) { empty.style.display = "none"; }
    if (img) { img.className = ""; }
    if (viewMode === "orig") {
      FilmCanvas.drawBase(canvas);
      canvas.className = "on";
      if (canvasB) { canvasB.className = ""; }
      setSplitLine(false);
      $("stageNote").textContent = "原图（未套胶片） · 按 O 回试印";
      updateDiag(); return;
    }
    var o = opts();
    if (!selected) { FilmCanvas.clearLut(); FilmCanvas.setCalib(null); }
    else {
      if (thumbCur[selected.path]) { FilmCanvas.setLut(thumbCur[selected.path]); }
      FilmCanvas.setCalib(calibFor(selected.path));
    }
    var w = baseMeta ? baseMeta.w : 0, h = baseMeta ? baseMeta.h : 0;
    var ms = 0;
    if (cmpMode === "side") {
      canvas.width = w; canvas.height = h;
      canvasB.width = w; canvasB.height = h;
      FilmCanvas.drawBase(canvas);
      FilmCanvas.render(canvasB, o);
      canvas.className = "on half"; canvasB.className = "on half";
      setSplitLine(false);
      $("stageNote").textContent = "并排：左原图 / 右试印 " + w + "×" + h;
    } else if (cmpMode === "split") {
      var fx = ensureFx(w, h);
      ms = FilmCanvas.render(fx, o);
      canvas.width = w; canvas.height = h;
      canvas.className = "on";
      if (canvasB) { canvasB.className = ""; }
      setSplitLine(true); composeSplit();
      $("stageNote").textContent = "分屏：左原图 / 右试印 · 拖中间竖线（" + (ms > 0 ? Math.round(ms) + "ms" : "<1ms") + "）";
    } else {
      canvas.width = w; canvas.height = h;
      ms = FilmCanvas.render(canvas, o);
      canvas.className = "on";
      if (canvasB) { canvasB.className = ""; }
      setSplitLine(false);
      $("stageNote").textContent = "预演 " + w + "×" + h + " · 前端合成 " + (ms > 0 ? Math.round(ms) + "ms" : "<1ms") + " · 原图未动";
    }
    updateHint();
    updateDiag(ms);
  }
  function setCmp(mode) {
    cmpMode = mode;
    $("btnCmpSingle").className = "mini" + (mode === "single" ? " on" : "");
    $("btnCmpSplit").className = "mini" + (mode === "split" ? " on" : "");
    $("btnCmpSide").className = "mini" + (mode === "side" ? " on" : "");
    renderNow(false);
  }
  function setZoom(on) {
    zoomOn = !!on;
    var fr = $("frame");
    if (fr) { fr.className = "frame" + (zoomOn ? " zoom" : ""); }
    $("btnZoom").textContent = zoomOn ? "适应" : "100%";
    $("btnZoom").className = "mini" + (zoomOn ? " on" : "");
  }  function scheduleRender() {
    if (renderRaf) { return; }
    renderRaf = (window.requestAnimationFrame || function (f) { return setTimeout(f, 16); })(function () {
      renderRaf = null;
      renderNow(false);
    });
  }

  // ---------------- 卡片小样（前端生成 + 落盘缓存） ----------------
  function paramSig(o) {
    return [o.lutOpacity, o.tone, o.halation, o.halRadius, (o.halTint || []).join("."),
            o.grain, o.grainMono ? 1 : 0, o.grainStyle, o.crop, o.diffusion, o.lutExact ? 1 : 0, o.vignette, o.vigRadius, o.vigFeather,
            o.vigCenterX, o.vigCenterY, o.vigRound, o.temp, o.tint, o.exposure, o.shadow, o.highlight,
            o.fade, o.leak, (o.leakRGB || []).join("."), o.leakX, o.leakY, o.leakR, o.leakAng, o.strength, o.contrast, o.white, o.black, o.dehaze, o.vibrance, o.saturation,
            o.colorChrome, o.clarity, o.useSplit ? 1 : 0, o.shdCR, o.shdBY, o.hiCR, o.hiBY,
            o.useDarkroom ? 1 : 0, o.bwFilter, o.bwTone, o.bwGrade, o.vigBurn ? 1 : 0].join("~");
  }
  function thumbKey(l, o) { return String(l.path) + "|" + paramSig(o); }
  function hashKey(k) {
    var h = 0, i, c;
    for (i = 0; i < k.length; i++) { c = k.charCodeAt(i); h = ((h << 5) - h + c) | 0; }
    return "t" + (h >>> 0).toString(16);
  }

  var diskFiles = null;
  function ensureDiskIndex() {
    if (diskFiles !== null || !fsNode) { return; }
    diskFiles = {};
    try {
      if (!fsNode.existsSync(DISK_DIR)) { return; }
      var files = fsNode.readdirSync(DISK_DIR), i;
      for (i = 0; i < files.length; i++) { diskFiles[files[i]] = 1; }
    } catch (e) { }
  }
  function diskLoad(key) {
    if (!fsNode) { return null; }
    try {
      ensureDiskIndex();
      var fname = hashKey(key) + ".jpg";
      if (!diskFiles || !diskFiles[fname]) { return null; }
      return toFileURL(DISK_DIR + "/" + fname);
    } catch (e) { return null; }
  }
  function diskSave(key, dataURL) {
    if (!fsNode) { return false; }
    try {
      if (!fsNode.existsSync(DISK_DIR)) { ensureDirDeep(DISK_DIR); }   // ★ R8：E:/.../thumbs 首次写时逐级建
      var fname = hashKey(key) + ".jpg";
      var b64 = String(dataURL).split(",")[1] || "";
      fsNode.writeFileSync(DISK_DIR + "/" + fname, b64, "base64");
      if (!diskFiles) { diskFiles = {}; }
      diskFiles[fname] = 1;
      return true;
    } catch (e) { return false; }
  }

  function getThumb(l, o) {
    var k = thumbKey(l, o);
    if (thumbCache[k]) { return thumbCache[k]; }
    var d = diskLoad(k);
    if (d) { thumbCache[k] = d; return d; }
    return null;
  }
  function putThumb(l, o, url) {
    var k = thumbKey(l, o);
    thumbCache[k] = url;
    if (!diskSave(k, url)) {
      // 没 Node 就退到 localStorage（小样很小，几十张也放得下）
      var arr = memGet(THUMB_STORE) || {};
      arr[hashKey(k)] = url;
      try { window.localStorage.setItem(THUMB_STORE, JSON.stringify(arr)); } catch (e) { }
    }
  }
  function paintCard(l) {
    var o = optsFor(l);
    var url = getThumb(l, o);
    var cards = $("lutList").getElementsByClassName("card");
    for (var i = 0; i < cards.length; i++) {
      if (cards[i].getAttribute("data-path") !== l.path) { continue; }
      var im = cards[i].getElementsByClassName("thumb")[0];
      if (!im) { continue; }
      if (url) {
        im.src = url; im.style.display = "block";
        if (cards[i].className.indexOf("hasthumb") < 0) { cards[i].className += " hasthumb"; }
      }
    }
  }

  function pumpThumbs() {
    if (thumbBusy || !thumbQueue.length) { return; }
    var l = thumbQueue.shift();
    var o = optsFor(l);
    if (getThumb(l, o)) { paintCard(l); thumbDone++; thumbTick(); setTimeout(pumpThumbs, 0); return; }
    thumbBusy = true;
    ensureLut(l.path, function () {
      var url = null;
      var prevCal = FilmCanvas.getCalib ? FilmCanvas.getCalib() : null;
      try {
        FilmCanvas.setCalib(calibFor(l.path));
        url = FilmCanvas.thumb(o, THUMB_EDGE);
      } catch (e) { url = null; }
      FilmCanvas.setCalib(prevCal);
      if (url) { putThumb(l, o, url); paintCard(l); }
      thumbBusy = false;
      thumbDone++;
      thumbTick();
      setTimeout(pumpThumbs, 0);
    });
  }
  function thumbTick() {
    if (!thumbTotal) { return; }
    if ($("btnThumbs")) { $("btnThumbs").textContent = "小样 " + thumbDone + "/" + thumbTotal; }
    if (thumbDone >= thumbTotal) {
      var d = thumbDone;
      thumbTotal = 0; thumbDone = 0;
      if ($("btnThumbs")) { $("btnThumbs").textContent = "小样缓存"; }
      status("小样缓存完成（" + d + " 张，" + (fsNode ? "已落盘 " + DISK_DIR : "存内存（无 Node）") + "）", "ok");
      updateDiag();
    }
  }
  function queueBatch(list, cap) {
    if (!baseReady) { status("还没有底图：先点「刷新底图」", "err"); return; }
    var n = 0;
    for (var i = 0; i < list.length && n < (cap || THUMB_BATCH); i++) {
      if (getThumb(list[i], optsFor(list[i]))) { paintCard(list[i]); continue; }
      thumbQueue.push(list[i]);
      n++;
    }
    thumbDone = 0; thumbTotal = n;
    if (!n) { status("当前这批卡片都已经有小样了"); return; }
    status("排队生成 " + n + " 张小样（前端合成，不切文档）");
    pumpThumbs();
  }

  // ---------------- 胶片库 ----------------
  function loadLuts(forceRebuild) {
    if (!IN_CEP) { return mockLuts(); }
    status("对光 · 扫描底片库…");
    call("flListLuts()", function (data) {
      if (!data) { return; }
      allLuts = data.items || [];
      for (var i = 0; i < allLuts.length; i++) { allLuts[i].style = styleOf(allLuts[i]); }
      afterLoaded(!!forceRebuild);
      status("对光 · 已装片 " + allLuts.length + " 支", "ok");
    });
  }
  function mockLuts() {
    var demo = [
      ["Portra 400 ++", "Kodak"], ["Portra 160 NC-", "Kodak"], ["Ektachrome 64Cool", "Kodak"],
      ["Ektar 100", "Kodak"], ["Gold 200", "Kodak"], ["Ultramax 400", "Kodak"],
      ["Fuji 400H+1", "Fuji"], ["Provia 100F++", "Fuji"], ["Velvia 50", "Fuji"],
      ["Astia 100F", "Fuji"], ["Superia 400", "Fuji"], ["Acros 100", "Fuji"],
      ["VSCO M6 Fade", "VSCO"], ["VSCO Portra 400", "VSCO"], ["VSCO Fuji 800Z", "VSCO"],
      ["Ilford HP5 400", "Ilford"], ["Delta 3200", "Ilford"], ["Pan F Plus 50", "Ilford"],
      ["Polaroid 600", "Polaroid"], ["Agfa Vista 200", "Agfa"]
    ];
    allLuts = demo.map(function (d, i) {
      var it = { name: d[0], brand: d[1], path: "demo/" + i + ".3dl", ext: ".3dl" };
      it.style = styleOf(it);
      return it;
    });
    afterLoaded(false);
    $("lutCount").textContent = "预览数据（真机 703 支）";
    status("预览模式：底图与 PS 实样都不会跑");
  }

  function afterLoaded(forceRebuild) {
    buildCurated(!!forceRebuild);
    var s = memGet(MEM.sel);
    var hit = null, i;
    if (s) {
      for (i = 0; i < allLuts.length && !hit; i++) { if (allLuts[i].path === s.path) { hit = allLuts[i]; } }
      for (i = 0; i < allLuts.length && !hit; i++) { if (allLuts[i].name === s.name) { hit = allLuts[i]; } }
      if (hit && curatedOn && curatedReady) {
        var inCur = false;
        for (i = 0; i < curatedLuts.length; i++) { if (curatedLuts[i].path === hit.path) { inCur = true; break; } }
        if (!inCur) { curatedLuts.push(hit); }
      }
      if (hit && !passes(hit, filter)) { filter = { brand: "all", style: "", fam: "", scene: "" }; }
    }
    fillChips(); render(); renderRecipes();
    if (!s) { memBadge("没有上次记忆", false); }
    else if (!hit) { memBadge("上次那支没找到", false); }
    else {
      selectLut(hit, true);
      var o = opts();
      memBadge("已恢复：" + hit.name + " · 强度 " + o.strength + " · 颗粒 " + o.grain, true);
    }
    if (IN_CEP) {
      setTimeout(function () { if (!baseReady && !baseBusy) { loadBaseline(false); } }, 80);
    }
  }

  function checkActiveDoc() {
    if (!IN_CEP || baseBusy) { return; }
    call("(function(){try{var d=app.activeDocument;return JSON.stringify({ok:true,id:String(d.id),name:String(d.name)});}catch(e){return JSON.stringify({ok:false,msg:'no doc'});}})()",
      function (data) {
        if (!data) { return; }
        var changed = (docId && data.id && data.id !== docId);
        docId = data.id; docName = data.name;
        if (changed) { loadBaseline(true); }
        else { updateDiag(); }
      }, true);
  }
  function askDocId() { checkActiveDoc(); }
  var docId = "", docName = "";

  function selectLut(l, quiet) {
    selected = { path: l.path, name: l.name, brand: l.brand, style: styleOf(l) };
    var cards = $("lutList").getElementsByClassName("card");
    for (var i = 0; i < cards.length; i++) {
      var on = cards[i].getAttribute("data-path") === l.path;
      var cls = cards[i].className.replace(/(^|\s)on($|\s)/, " ");
      cards[i].className = cls + (on ? " on" : "");
    }
    var st = selected.style;
    $("pvName").textContent = selected.name;
    $("pvStyle").textContent = st.tag;
    $("pvStyle").className = "tag on";
    $("pvDesc").textContent = st.film ? (st.film + " · " + st.note) : (st.desc + " · " + st.scene);
    $("pvTraits").textContent = "调性 " + st.tone + " ｜ 反差 " + st.contrast + " ｜ 饱和 " + st.sat +
      " ｜ 场景 " + ((st.scenes && st.scenes.length) ? st.scenes.join(" / ") : st.scene);
    memSet(MEM.sel, { path: l.path, name: l.name, brand: l.brand });
    updateHint(); renderRecipes();
    FilmCanvas.setCalib(calibFor(l.path));
    ensureLut(l.path, function () { renderNow(false); });
    if (!quiet) { status("装片：" + selected.name + "（" + st.tag + "）· 前端预演"); }
    if (baseReady && !getThumb(l, opts())) { queueBatch([l], 1); }
  }

  var lastCardCount = 0;
  function optsForBase(baseO, l) {
    var o = {}, k;
    for (k in baseO) { if (baseO.hasOwnProperty(k)) { o[k] = baseO[k]; } }
    o.name = l.name; o.lut = l.path;
    return o;
  }

  function render() {
    qText = $("search").value.trim().toLowerCase();
    var list = $("lutList");
    var items = visible();
    var baseO = opts();
    var frag = document.createDocumentFragment();
    var count = 0;
    list.innerHTML = "";
    for (var i = 0; i < items.length && i < CARD_MAX; i++) {
      var l = items[i], st = l.style;
      var url = getThumb(l, optsForBase(baseO, l));
      var card = document.createElement("div");
      card.className = "card" + (selected && selected.path === l.path ? " on" : "") + (url ? " hasthumb" : "");
      card.title = l.name + "\n" + st.tag + " · " + st.traits + "\n" + (st.note || st.desc) +
                   "\n场景：" + (st.scenes || []).join(" / ");
      card.setAttribute("data-path", l.path); card.setAttribute("data-name", l.name); card.setAttribute("data-brand", l.brand);

      var sw = document.createElement("div");
      sw.className = "swatch"; sw.style.background = styleCss(st);
      var im = document.createElement("img");
      im.className = "thumb"; im.alt = ""; im.loading = "lazy";
      if (url) { im.src = url; im.style.display = "block"; } else { im.style.display = "none"; }
      sw.appendChild(im);
      var tn = document.createElement("span");
      tn.className = "sw-tone"; tn.textContent = st.tone;
      sw.appendChild(tn);
      card.appendChild(sw);

      var body = document.createElement("div"); body.className = "cbody";
      var nm = document.createElement("div"); nm.className = "cname"; nm.textContent = l.name; nm.title = l.name;
      body.appendChild(nm);
      var crow = document.createElement("div"); crow.className = "crow";
      var tg = document.createElement("span"); tg.className = "tag"; tg.textContent = st.tag || "—"; crow.appendChild(tg);
      var tr = document.createElement("span"); tr.className = "ctraits"; tr.textContent = st.tone + "·" + st.contrast + "反差"; crow.appendChild(tr);
      body.appendChild(crow);
      var note = document.createElement("div"); note.className = "cnote"; note.textContent = st.note || st.scene || st.desc || "";
      body.appendChild(note);
      card.appendChild(body);
      frag.appendChild(card);
      count++;
    }
    list.appendChild(frag);
    lastCardCount = count;
    if (items.length === 0) { $("lutCount").textContent = "无匹配"; }
    else {
      $("lutCount").textContent = (items.length > CARD_MAX
        ? "前 " + CARD_MAX + " / " + items.length + " 支"
        : items.length + " / " + allLuts.length + " 支");
    }
    updateDiag();
  }

  $("lutList").addEventListener("click", function (e) {
    var row = e.target.closest ? e.target.closest(".card") : null;
    if (!row) { return; }
    selectLut({ path: row.getAttribute("data-path"), name: row.getAttribute("data-name"), brand: row.getAttribute("data-brand") }, false);
  });

  // ---------------- 参数 ----------------
  var grainStyle = "fine_100", crop = "135";
  function paintGrainPicks() {
    var btns = document.querySelectorAll("#grainStyles .tint"), i;
    for (i = 0; i < btns.length; i++) { if (btns[i].getAttribute("data-g") === grainStyle) { btns[i].classList.add("on"); } else { btns[i].classList.remove("on"); } }
    var cb = document.querySelectorAll("#cropBtns .tint");
    for (i = 0; i < cb.length; i++) { if (cb[i].getAttribute("data-c") === crop) { cb[i].classList.add("on"); } else { cb[i].classList.remove("on"); } }
  }
  function bindGrainPicks() {
    var btns = document.querySelectorAll("#grainStyles .tint"), i;
    for (i = 0; i < btns.length; i++) {
      (function (b) { b.addEventListener("click", function () { grainStyle = b.getAttribute("data-g"); paintGrainPicks(); saveOpts(); updateHint(); if (baseReady) { renderNow(); } }); })(btns[i]);
    }
    var cb = document.querySelectorAll("#cropBtns .tint");
    for (i = 0; i < cb.length; i++) {
      (function (b) { b.addEventListener("click", function () { crop = b.getAttribute("data-c"); paintGrainPicks(); saveOpts(); updateHint(); if (baseReady) { renderNow(); } }); })(cb[i]);
    }
  }
  var bwFilter = "none", bwTone = "neutral";
  var skinTier = 0;   // R7：肤质档位（0=手动；1 留肌理；2 商业清透；3 质感男士）
  var SPLIT_PRESETS = {
    vsco: { shdCR: -8, shdBY: 12, hiCR: -6, hiBY: 4 },
    fuji: { shdCR: -4, shdBY: 6, hiCR: 8, hiBY: -4 },
    kodak: { shdCR: 10, shdBY: 6, hiCR: 16, hiBY: 10 },
    teal: { shdCR: -16, shdBY: 18, hiCR: 20, hiBY: -14 }
  };
  function readExtra() {
    var v = function (id, d) { return $(id) ? Number($(id).value) : d; };
    return {
      colorChrome: v("colorChrome", 0), clarity: v("clarity", 0),
      shdCR: v("shdCR", 0), shdBY: v("shdBY", 0), hiCR: v("hiCR", 0), hiBY: v("hiBY", 0),
      bwGrade: v("bwGrade", 0)
    };
  }
  function applyExtra(o) {
    if (!o) { return; }
    setRange("colorChrome", o.colorChrome); setRange("clarity", o.clarity);
    setRange("shdCR", o.shdCR); setRange("shdBY", o.shdBY);
    setRange("hiCR", o.hiCR); setRange("hiBY", o.hiBY);
    setRange("bwGrade", o.bwGrade);
    if (o.useSplit !== undefined && $("useSplit")) { $("useSplit").checked = !!o.useSplit; }
    if (o.useDarkroom !== undefined && $("useDarkroom")) { $("useDarkroom").checked = !!o.useDarkroom; }
    setRange("sonyFix", o.sonyFix);
    setRange("skinSmooth", o.skinSmooth); setRange("skinBright", o.skinBright); setRange("eyeSharp", o.eyeSharp);
    if (o.skinTier !== undefined) { skinTier = Math.round(Number(o.skinTier) || 0); }
    if (o.usePortrait !== undefined && $("usePortrait")) { $("usePortrait").checked = !!o.usePortrait; }
    if (o.rawAutoMeter !== undefined && $("rawAutoMeter")) { $("rawAutoMeter").checked = !!o.rawAutoMeter; }
    if (o.bwFilter) { bwFilter = String(o.bwFilter); }
    if (o.bwTone) { bwTone = String(o.bwTone); }
    if (o.vigBurn !== undefined && $("vigBurn")) { $("vigBurn").checked = !!o.vigBurn; }
    paintBwPicks(); paintSplitPresets(); syncDrawerOff(); paintPortraitTiers();   // 档位放在最后刷，免得前面任何一步把它冲掉
  }
  function paintSplitPresets() {
    var on = $("useSplit") ? $("useSplit").checked : false;
    var btns = document.querySelectorAll("#splitPresets .tint"), i;
    for (i = 0; i < btns.length; i++) { btns[i].className = "tint" + (on ? "" : " dim"); }
  }
  function paintBwPicks() {
    var i, bs = document.querySelectorAll("#bwFilters .tint");
    for (i = 0; i < bs.length; i++) { bs[i].className = "tint" + (bs[i].getAttribute("data-b") === bwFilter ? " on" : ""); }
    var ts = document.querySelectorAll("#bwTones .tint");
    for (i = 0; i < ts.length; i++) { ts[i].className = "tint" + (ts[i].getAttribute("data-t") === bwTone ? " on" : ""); }
  }
  // R7 任务4：肤质档位按钮的选中态（skinTier=0 表示手动，三颗都不亮）
  function paintPortraitTiers() {
    var bs = document.querySelectorAll("#portraitTiers .tint");
    for (var i = 0; i < bs.length; i++) {
      bs[i].className = "tint" + (Number(bs[i].getAttribute("data-pt")) === skinTier ? " on" : "");
    }
  }
  // 档位只动内部权重；为让滑杆读数与档位一致，点击时把三根滑杆套到预设值
  var PORTRAIT_TIERS = {
    1: { skinSmooth: 35, skinBright: 25, eyeSharp: 20 },
    2: { skinSmooth: 70, skinBright: 55, eyeSharp: 30 },
    3: { skinSmooth: 45, skinBright: 15, eyeSharp: 38 }
  };
  function bindExtraPicks() {
    var i, bs = document.querySelectorAll("#bwFilters .tint");
    for (i = 0; i < bs.length; i++) { (function (b) {
      b.addEventListener("click", function () {
        bwFilter = b.getAttribute("data-b"); if ($("useDarkroom")) { $("useDarkroom").checked = true; }
        paintBwPicks(); syncDrawerOff(); saveOpts(); if (baseReady) { renderNow(); }
      });
    })(bs[i]); }
    var ts = document.querySelectorAll("#bwTones .tint");
    for (i = 0; i < ts.length; i++) { (function (b) {
      b.addEventListener("click", function () {
        bwTone = b.getAttribute("data-t"); if ($("useDarkroom")) { $("useDarkroom").checked = true; }
        paintBwPicks(); syncDrawerOff(); saveOpts(); if (baseReady) { renderNow(); }
      });
    })(ts[i]); }
    var ps = document.querySelectorAll("#splitPresets .tint");
    for (i = 0; i < ps.length; i++) { (function (b) {
      b.addEventListener("click", function () {
        var v = SPLIT_PRESETS[b.getAttribute("data-s")]; if (!v) { return; }
        if ($("useSplit")) { $("useSplit").checked = true; }
        setRange("shdCR", v.shdCR); setRange("shdBY", v.shdBY); setRange("hiCR", v.hiCR); setRange("hiBY", v.hiBY);
        paintSplitPresets(); syncDrawerOff(); saveOpts(); if (baseReady) { renderNow(); }
      });
    })(ps[i]); }
    var pt = document.querySelectorAll("#portraitTiers .tint");
    for (i = 0; i < pt.length; i++) { (function (b) {
      b.addEventListener("click", function () {
        var t = Number(b.getAttribute("data-pt")) || 0, pr = PORTRAIT_TIERS[t]; if (!pr) { return; }
        skinTier = t;
        if ($("usePortrait")) { $("usePortrait").checked = true; }
        setRange("skinSmooth", pr.skinSmooth); setRange("skinBright", pr.skinBright); setRange("eyeSharp", pr.eyeSharp);
        refreshLabels(); paintPortraitTiers(); syncDrawerOff(); saveOpts(); if (baseReady) { renderNow(); }
      });
    })(pt[i]); }
  }
  function opts() {
    var tOn = $("useTone") ? $("useTone").checked : true;
    var v = function (id, def) { return Number($(id) ? $(id).value : def); };
    return {
      name: selected ? selected.name : "无 LUT",
      lut: selected ? selected.path : "",
      lutFit: (selected && selected.path) ? lutFitOf(selected.path) : null,
      lutOpacity: v("lutOpacity", 100),
      tone: v("tone", 2),
      halation: $("useHal").checked ? v("halation", 35) : 0,
      halRadius: v("halRadius", 32),
      halTint: tint,
      lutExact: ($("lutExact") ? !!$("lutExact").checked : false),
      diffusion: v("diffusion", 0),
      grainStyle: grainStyle,
      crop: crop,
      colorChrome: v("colorChrome", 0),
      clarity: v("clarity", 0),
      useSplit: $("useSplit") ? !!$("useSplit").checked : false,
      shdCR: v("shdCR", 0), shdBY: v("shdBY", 0), hiCR: v("hiCR", 0), hiBY: v("hiBY", 0),
      useDarkroom: $("useDarkroom") ? !!$("useDarkroom").checked : false,
      bwFilter: bwFilter, bwTone: bwTone,
      bwGrade: v("bwGrade", 0),
      vigBurn: $("vigBurn") ? !!$("vigBurn").checked : false,
      fastFlat: $("fastFlat") ? !!$("fastFlat").checked : false,
      grain: $("useGrain") && !$("useGrain").checked ? 0 : v("grain", 12),
      grainMono: $("grainMono").checked,
      vignette: $("useVig") && !$("useVig").checked ? 0 : v("vignette", 32),
      vigRadius: v("vigRadius", 46) / 100,
      vigFeather: v("vigFeather", 18) / 100,
      vigCenterX: v("vigCenterX", 50) / 100,
      vigCenterY: v("vigCenterY", 50) / 100,
      vigRound: v("vigRound", 0),
      temp: tOn ? v("temp", 0) : 0,
      tint: tOn ? v("tint", 0) : 0,
      exposure: tOn ? v("exposure", 0) / 10 : 0,
      contrast: tOn ? v("contrast", 0) : 0,
      shadow: tOn ? v("shadow", 0) : 0,
      highlight: tOn ? v("highlight", 0) : 0,
      white: tOn ? v("white", 0) : 0,
      black: tOn ? v("black", 0) : 0,
      dehaze: tOn ? v("dehaze", 0) : 0,
      vibrance: tOn ? v("vibrance", 0) : 0,
      saturation: tOn ? v("saturation", 0) : 0,
      fade: tOn ? v("fade", 0) : 0,
      toeAmt: tOn ? v("toeAmt", 0) : 0,
      toeB: tOn ? v("toeB", 0) : 0,
      // ★ R8 S5：高光退彩入口已隐藏（PS 图层链无法落地，见 wb/index.html 注释）→ 一律 0，
      //   避免「预览算了、PS 成片没算」的假功能；纯数学实现保留在 fl_grade / filmCanvas。
      hiDesat: 0,
      haloEdge: v("haloEdge", 100),
      leak: $("useLeak").checked ? v("leak", 45) : 0,
      leakRGB: leakRGB,
      leakX: v("leakX", 82) / 100,
      leakY: v("leakY", 28) / 100,
      leakR: v("leakR", 55) / 100,
      leakAng: v("leakAng", 20),
      sonyFix: v("sonyFix", 0),
      rawAutoMeter: !!($("rawAutoMeter") && $("rawAutoMeter").checked),
      rawMeter: rawMeter,
      usePortrait: !!($("usePortrait") && $("usePortrait").checked),
      skinSmooth: v("skinSmooth", 0),
      skinBright: v("skinBright", 0),
      eyeSharp: v("eyeSharp", 0),
      skinTier: skinTier,
      strength: v("strength", 100),
      bw: selected ? isBW(selected) : false
    };
  }

  function optsFor(l) { var o = opts(); o.name = l.name; o.lut = l.path; return o; }

  // ---------------- 原图/试印切换（按 O 或点按钮，不用一直按住） ----------------
  var viewMode = "film";                 // film | orig
  function setToggleUI() {
    var b = $("btnToggle"); if (!b) { return; }
    b.textContent = viewMode === "film" ? "切到原图" : "切到试印";
    b.className = "ghost" + (viewMode === "orig" ? " active" : "");
  }
  function toggleView() {
    showView(viewMode === "film" ? "orig" : "film");
  }
  function showView(m) {
    if (!baseReady) { status("还没有底图：先点「刷新底图」", "err"); return; }
    if (viewMode === m) { return; }
    viewMode = m;
    setToggleUI();
    if (viewMode === "orig") {
      var c = $("pvCanvas");
      FilmCanvas.drawBase(c);
      c.className = "on";
      $("stageNote").textContent = "原图（未套胶片） · 再按 O / 空格 回试印";
      updateDiag(); return;
    }
    renderNow(false);
  }

  // ---------------- PS 真成片校准（每支片算一次，存本地） ----------------
  var CALIB = "fl.wb.calib";
  var calibStore = memGet(CALIB) || {};
  function calibFor(path) { return path ? (calibStore[path] || null) : null; }
  function saveCalibStore() { memSet(CALIB, calibStore); }
  function clampNum(v, a, b) { return v < a ? a : (v > b ? b : v); }

  function statsFromData(d) {
    var n = 0, s = [0, 0, 0], q = [0, 0, 0], i, c;
    for (i = 0; i < d.length; i += 16) {          // 每 4 个像素抽 1 个
      s[0] += d[i]; s[1] += d[i + 1]; s[2] += d[i + 2];
      q[0] += d[i] * d[i]; q[1] += d[i + 1] * d[i + 1]; q[2] += d[i + 2] * d[i + 2];
      n++;
    }
    if (!n) { return null; }
    var m = [], sd = [];
    for (c = 0; c < 3; c++) {
      var mean = s[c] / n;
      var varr = Math.max(1, q[c] / n - mean * mean);
      m.push(mean); sd.push(Math.sqrt(varr));
    }
    return { mean: m, std: sd };
  }
  function statsOfImage(img) {
    var w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
    var c = document.createElement("canvas"); c.width = w; c.height = h;
    var x = c.getContext("2d"); x.drawImage(img, 0, 0, w, h);
    return statsFromData(x.getImageData(0, 0, w, h).data);
  }
  function statsOfCanvas(canvas) {
    return statsFromData(canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data);
  }

  function sampleOpts(load) {
    var o = opts();
    o.strength = Math.max(0, Math.min(100, o.strength * load));
    o.halation = Math.max(0, Math.min(100, o.halation * load));
    o.grain = Math.max(0, Math.min(50, o.grain * load));
    o.vignette = Math.max(0, Math.min(100, o.vignette * load));
    o.leak = Math.max(0, Math.min(100, o.leak * load));
    o.fade = Math.max(0, Math.min(100, o.fade * load));
    return o;
  }
  function measureOne(o, cb) {
    var scratch = document.createElement("canvas");
    scratch.width = baseMeta.w; scratch.height = baseMeta.h;
    FilmCanvas.render(scratch, o);
    var cur = statsOfCanvas(scratch);
    call("flPreview(" + JSON.stringify(JSON.stringify(o)) + ", 780)", function (data) {
      if (!data || !data.path) { cb(null); return; }
      var img = new Image();
      img.onload = function () {
        var ps = statsOfImage(img);
        if (!ps || !cur) { cb(null); return; }
        var gain = [], off = [], dm = [], c;
        for (c = 0; c < 3; c++) {
          var g = clampNum(ps.std[c] / Math.max(1, cur.std[c]), 0.70, 1.40);
          var o2 = clampNum(ps.mean[c] - cur.mean[c] * g, -45, 45);
          gain.push(Math.round(g * 1000) / 1000);
          off.push(Math.round(o2 * 10) / 10);
          dm.push(Math.round((ps.mean[c] - cur.mean[c]) * 10) / 10);
        }
        cb({ w: Math.round(FilmCanvas.weightOf(o) * 1000) / 1000, gain: gain, off: off, d: dm });
      };
      img.onerror = function () { cb(null); };
      img.src = toFileURL(data.path) + "?t=" + data.ts;
    });
  }
  function calibrate() {
    if (!IN_CEP) { status("校准只能在 PS 里跑", "err"); return; }
    if (!baseReady) { status("还没有底图：先点刷新底图", "err"); return; }
    if (!selected) { status("先选一支胶片再校准", "err"); return; }
    if (viewMode !== "film") { viewMode = "film"; setToggleUI(); renderNow(false); }
    var levels = [0.35, 1.0, 1.9], got = [], idx = 0;
    status("三点校准 · 轻/中/重各跑一次真样张（原图会闪三下）…");
    function next() {
      if (idx >= levels.length) {
        got.sort(function (a, b) { return a.w - b.w; });
        calibStore[selected.path] = { points: got, ts: Date.now(), name: selected.name, sig: paramSig(opts()) };
        saveCalibStore();
        FilmCanvas.setCalib({ points: got });
        renderNow(false);
        var mid = got[Math.floor(got.length / 2)];
        status("三点校准完成：" + selected.name + " · 轻 " + fmtDelta(got[0].d[0]) + " / 中 " + fmtDelta(mid.d[0]) +
               " / 重 " + fmtDelta(got[got.length - 1].d[0]) + "（拖动滑杆按档位插值）", "ok");
        return;
      }
      var o = sampleOpts(levels[idx]);
      measureOne(o, function (pt) {
        if (pt) { got.push(pt); }
        idx++;
        setTimeout(next, 60);
      });
    }
    next();
  }  function fmtDelta(v) { return (v > 0 ? "+" : "") + v; }

  // ---------------- 批量冲洗文件夹 ----------------
  var batchRunning = false, batchStop = false, batchTotal = 0;
  function pickFolder(which) {
    var title = which === "in" ? "选择要冲洗的输入文件夹" : "选择导出到的输出文件夹";
    call("flPickFolder(" + JSON.stringify(title) + ")", function (data) {
      if (!data || !data.path) { return; }
      $(which === "in" ? "batchIn" : "batchOut").value = data.path;
      status("已选" + (which === "in" ? "输入" : "输出") + "：" + data.path);
    });
  }
  // R6 缺陷 7：RAW 批量。逐张 decodeRaw → flBatchRawOne → 立刻删临时 TIFF，
  // 磁盘上任何时刻最多只有 1 张解码产物（60MB 级），不会攒满 %TEMP%。
  function rawBatchStart(inDir, outDir, o) {
    var pm = getPhotoMod();
    if (!pm || !pm.decodeRaw) { status("RAW 批量需要 fl_photo.js 的 decodeRaw（LibRaw 解码器）", "err"); return; }
    if (!fsNode) { status("当前环境没有文件系统权限，无法解码 RAW", "err"); return; }
    var RAW_RE = /\.(arw|dng|cr2|cr3|nef|raf|orf|rw2)$/i;
    var names;
    try { names = fsNode.readdirSync(inDir); } catch (e) { status("读不了输入文件夹：" + e.message, "err"); return; }
    names = names.filter(function (nm) { return RAW_RE.test(nm); });
    if (!names.length) { status("这个文件夹里没有 RAW", "err"); return; }
    batchRunning = true; batchStop = false; batchTotal = names.length;
    $("btnBatch").disabled = true; $("btnBatchStop").disabled = false;
    if ($("btnBatchSkip")) { $("btnBatchSkip").disabled = true; }
    $("batchBar").style.width = "0%";
    var optsJson = JSON.stringify(o), i = 0, ok = 0, fail = 0, skip = 0, fails = [];
    // 中间产物目录不再硬编码：decodeRaw 会把「实际成功的可写目录」放在 dec.dir 回传，
    //   这里每张都跟着它走（dcraw 只能写与 exe 同盘，C 盘运行时就落在插件 _bin 旁的 flmlab_tmp）。
    var WORK = null;
    function rmOne(p) { try { if (p && fsNode && fsNode.existsSync(p)) { fsNode.unlinkSync(p); } } catch (eRm) { } }
    status("RAW 批量：共 " + names.length + " 张（逐张解码 → 前处理/烘焙 → 冲洗 → 立即删临时 TIFF）");
    function step() {
      if (!batchRunning) { return; }
      if (batchStop) { finishBatch("已停止：" + ok + " 张成功" + (skip ? "，" + skip + " 张已存在" : "") + (fail ? "，" + fail + " 张失败" : "")); return; }
      if (i >= names.length) { finishBatch("完成：" + ok + " 张成功" + (skip ? "，" + skip + " 张已存在跳过" : "") + (fail ? "，" + fail + " 张失败（" + fails.join(" | ") + "）" : "")); return; }
      var nm = names[i++];
      var origBase = nm.replace(RAW_RE, "");
      var src = inDir.replace(/[\\/]$/, "") + "/" + nm;
      $("batchBar").style.width = Math.round(i / names.length * 100) + "%";
      // 先看同名 JPG 在不在：在就跳，别为一张不需要的片子白解码 2.7 秒
      try {
        if (fsNode && fsNode.existsSync(outDir.replace(/[\\/]$/, "") + "/" + origBase + ".jpg")) {
          skip++;
          status("RAW " + i + "/" + names.length + "：" + origBase + ".jpg 已存在，跳过（不解码）");
          setTimeout(step, 40); return;
        }
      } catch (eSk) { }
      status("RAW " + i + "/" + names.length + "：" + nm + " 解码中…");
      var dec = null;
      try { dec = pm.decodeRaw(src); } catch (e) { fail++; fails.push(nm + ":" + e.message); setTimeout(step, 60); return; }
      var tmp = dec.path, made = [tmp];
      WORK = String(dec.dir || "").replace(/[\\/]$/, "") || "C:/WINDOWS/TEMP/flmlab";
      // 每张用独立 opts 副本，前处理/烘焙字段不会串到下一张
      var oo = {};
      for (var kk in o) { if (Object.prototype.hasOwnProperty.call(o, kk)) { oo[kk] = o[kk]; } }
      status("RAW " + i + "/" + names.length + "：" + nm + " 解码 " + dec.ms + "ms → 前处理/烘焙…");
      try {
        var hasPortrait = oo.usePortrait && (Number(oo.skinSmooth) || Number(oo.skinBright) || Number(oo.eyeSharp));
        var wantPre = (oo.rawAutoMeter || Number(oo.sonyFix) > 0) && !oo.fastFlat;
        var pixelSrc = tmp;
        if (wantPre && pm.prefaceFile) {
          var prePath = WORK + "/_flpre_" + origBase + ".tif";
          var pr = pm.prefaceFile(tmp, prePath, oo);
          made.push(prePath);
          oo.prefacePath = prePath; oo.prefaced = 1; oo.exposure = 0;
          oo.rawAutoMeter = false; oo.rawMeter = null;
          oo.highlight = Number(oo.highlight || 0) + Number(pr.hi || 0);
          oo.portraitPath = null;
          pixelSrc = prePath;
        } else if (hasPortrait && pm.portraitFile) {
          var poPath = WORK + "/_flpor_" + origBase + ".tif";
          pm.portraitFile(tmp, poPath, oo);
          made.push(poPath); oo.portraitPath = poPath; pixelSrc = poPath;
        }
        if (oo.fastFlat && pm.bakeAll) {
          var baked = WORK + "/_flbake_" + origBase + ".tif";
          pm.bakeAll(pixelSrc, baked, oo);
          made.push(baked); oo.bakedPath = baked;
        } else if (pm.run && (oo.lutExact || oo.grain > 0 || oo.halation > 0 || oo.diffusion > 0)) {
          var rr = pm.run(pixelSrc, WORK, {
            lut: (oo.lutExact && oo.lut) ? oo.lut : null,
            halation: oo.halation, halRadius: oo.halRadius, knee: 190,
            diffusion: oo.diffusion, grain: oo.grain, grainStyle: oo.grainStyle,
            grainMono: oo.grainMono, crop: oo.crop
          });
          if (rr && rr.files) {
            oo.plates = rr.files;
            if (rr.files.exact) { oo.exactPath = rr.files.exact; made.push(rr.files.exact); }
            if (rr.files.grain) { made.push(rr.files.grain); }
            if (rr.files.light) { made.push(rr.files.light); }
            if (rr.files.glowIn) { made.push(rr.files.glowIn); }
            if (rr.files.glowSoft) { made.push(rr.files.glowSoft); }
          }
        }
      } catch (ePre) {
        for (var mm = 0; mm < made.length; mm++) { rmOne(made[mm]); }
        fail++; fails.push(nm + ":" + ePre.message);
        setTimeout(step, 60); return;
      }
      call("flBatchRawOne(" + JSON.stringify(JSON.stringify(tmp)) + "," + JSON.stringify(outDir) + "," +
           JSON.stringify(JSON.stringify(oo)) + "," + JSON.stringify(JSON.stringify(origBase)) + ")", function (data) {
        for (var mi = 0; mi < made.length; mi++) { rmOne(made[mi]); }
        if (!data || !data.ok) { fail++; fails.push(nm + ":" + ((data && data.msg) || "冲洗失败")); }
        else if (data.status !== "skip") { ok++; }
        else { status("RAW " + i + "/" + names.length + "：" + nm + " 已存在同名 JPG，跳过"); }
        setTimeout(step, 60);
      });
    }
    setTimeout(step, 0);
  }

  function batchStart() {
    if (batchRunning) { return; }
    if (!IN_CEP) { status("批量冲洗只能在 PS 里跑", "err"); return; }
    var inDir = $("batchIn").value.trim(), outDir = $("batchOut").value.trim();
    if (!inDir || !outDir) { status("先选输入和输出文件夹", "err"); return; }
    batchRunning = true; batchStop = false; batchTotal = 0;
    $("btnBatch").disabled = true; $("btnBatchStop").disabled = false;
    if ($("btnBatchSkip")) { $("btnBatchSkip").disabled = false; }
    $("batchBar").style.width = "0%";
    var o = opts();
    var fmt = ($("batchFmt") ? $("batchFmt").value : "all");
    if (fmt === "raw") { rawBatchStart(inDir, outDir, o); return; }
    // R6 收口：选「全部支持格式」时，如果文件夹里只有 RAW（相机卡直接丢进来最常见），
    //   原来会直接报「没有可冲洗的图」——格式下拉在某些面板里不好点，这条兜底让 RAW 也能一键跑。
    if (fmt === "all" && fsNode) {
      var onlyRaw = false;
      try {
        var ls = fsNode.readdirSync(inDir);
        var nPic = 0, nRaw = 0;
        for (var li = 0; li < ls.length; li++) {
          if (/\.(jpg|jpeg|png|tif|tiff|psd)$/i.test(ls[li])) { nPic++; }
          if (/\.(arw|dng|cr2|cr3|nef|raf|orf|rw2)$/i.test(ls[li])) { nRaw++; }
        }
        onlyRaw = (nPic === 0 && nRaw > 0);
      } catch (eLs) { onlyRaw = false; }
      if (onlyRaw) {
        status("这个文件夹里只有 RAW（" + fmt + " 模式下自动走 RAW 批量）");
        rawBatchStart(inDir, outDir, o);
        return;
      }
    }
    call("flBatchStart(" + JSON.stringify(inDir) + "," + JSON.stringify(outDir) + "," +
         JSON.stringify(JSON.stringify(o)) + "," + JSON.stringify(fmt) + ")", function (data) {
      if (!data) { finishBatch("启动失败（看状态栏错误）"); return; }
      batchTotal = Number(data.total) || 0;
      if (!batchTotal) { finishBatch("这个文件夹里没有可冲洗的图（jpg/png/tif/psd）"); return; }
      status("开始冲洗 " + batchTotal + " 张 → " + data.out);
      batchStep();
    });
  }
  function batchStep() {
    if (!batchRunning) { return; }
    if (batchStop) { finishBatch("已停止"); return; }
    call("flBatchStep()", function (data) {
      if (!data) { finishBatch("中途报错，已停下（看状态栏）"); return; }
      var done = Number(data.done) || 0, total = Number(data.total) || batchTotal;
      $("batchBar").style.width = (total ? Math.round(done / total * 100) : 0) + "%";
      $("batchNote").textContent = done + "/" + total + " · 成功 " + (data.doneOk || 0) +
        " 跳过 " + (data.skipped || 0) + " 失败 " + (data.failed || 0) +
        (data.name ? " · " + data.name + " " + (data.status === "skip" ? "（已存在，跳过）" : (data.status === "skip-user" ? "（手动跳过）" : (data.status === "fail" ? "（失败）" : ""))) : "");
      if (data.finished) {
        finishBatch("冲洗完成：成功 " + (data.doneOk || 0) + " · 跳过 " + (data.skipped || 0) + " · 失败 " + (data.failed || 0) +
                    (data.errors ? "｜" + data.errors : ""));
        return;
      }
      setTimeout(batchStep, 30);
    }, true);
  }
  function finishBatch(msg) {
    batchRunning = false; batchStop = false;
    if ($("btnBatch")) { $("btnBatch").disabled = false; }
    if ($("btnBatchStop")) { $("btnBatchStop").disabled = true; }
    if ($("btnBatchSkip")) { $("btnBatchSkip").disabled = true; }
    status(msg, "ok");
    if ($("batchNote")) { $("batchNote").textContent = msg; }
    setTimeout(function () { if ($("batchBar") && !batchRunning) { $("batchBar").style.width = "0%"; } }, 1500);
  }

  var pairs = [
    ["strength", "vStrength"], ["lutOpacity", "vLut"], ["tone", "vTone"],
    ["halation", "vHal"], ["halRadius", "vHalR"], ["diffusion", "vDiffusion"],
    ["grain", "vGrain"], ["vignette", "vVig"],
    ["vigRadius", "vVigR"], ["vigFeather", "vVigF"],
    ["vigCenterX", "vVigCX"], ["vigCenterY", "vVigCY"], ["vigRound", "vVigRound"],
    ["temp", "vTemp"], ["tint", "vTint"], ["exposure", "vExp"],
    ["shadow", "vShadow"], ["highlight", "vHigh"], ["fade", "vFade"],
    // ★ R8 S2 补绑：四根新滑杆原来只在 opts() 里读值，没进 pairs → 数字不刷新、--pct 不画、不存盘、不触发实时预览
    ["toeAmt", "vToe"], ["toeB", "vToeB"], ["hiDesat", "vHiDesat"], ["haloEdge", "vHaloEdge"],
    ["contrast", "vContrast"], ["white", "vWhite"], ["black", "vBlack"],
    ["dehaze", "vDehaze"], ["vibrance", "vVib"], ["saturation", "vSat"],
    ["colorChrome", "vChrome"], ["clarity", "vClarity"],
    ["shdCR", "vShdCR"], ["shdBY", "vShdBY"], ["hiCR", "vHiCR"], ["hiBY", "vHiBY"],
    ["bwGrade", "vBwGrade"],
    ["leak", "vLeak"], ["leakR", "vLeakR"], ["leakX", "vLeakX"], ["leakY", "vLeakY"], ["leakAng", "vLeakAng"],
    ["sonyFix", "vSonyFix"],
    ["skinSmooth", "vSkinSmooth"], ["skinBright", "vSkinBright"], ["eyeSharp", "vEyeSharp"]
  ];
  function syncSliderUI(el) {
    if (!el) { return; }
    var min = Number(el.min), max = Number(el.max), val = Number(el.value);
    if (!isFinite(min) || !isFinite(max) || max <= min) { return; }
    var pct = ((val - min) / (max - min)) * 100;
    el.style.setProperty("--pct", pct.toFixed(1) + "%");
    if (el.parentNode && el.parentNode.className && el.parentNode.className.indexOf("bipolar") >= 0) {
      el.style.setProperty("--bi-lo", Math.min(50, pct).toFixed(1) + "%");
      el.style.setProperty("--bi-hi", Math.max(50, pct).toFixed(1) + "%");
    }
  }
  function syncDrawerOff() {
    var map = { useTone: "tone", useHal: "hal", useGrain: "grain", useLeak: "leak", useVig: "vig", useSplit: "split", useDarkroom: "darkroom", usePortrait: "portrait" };
    for (var id in map) {
      if (!map.hasOwnProperty(id)) { continue; }
      var cb = $(id), dw = document.querySelector('.drawer[data-dw="' + map[id] + '"]');
      if (!cb || !dw) { continue; }
      var off = !cb.checked;
      var cls = dw.className.replace(/\s*dw-off/g, "");
      dw.className = cls + (off ? " dw-off" : "");
    }
  }
  var _saveTimer = null;
  function saveOptsSoon() {
    if (_saveTimer) { clearTimeout(_saveTimer); }
    _saveTimer = setTimeout(function () { _saveTimer = null; saveOpts(); }, 250);
  }
  pairs.forEach(function (p) {
    var el = $(p[0]); if (!el) { return; }
    el.addEventListener("input", function () {
      $(p[1]).textContent = labelFor(p[0], el.value);
      // R7 任务4：手拖三根人像滑杆 = 回到手动，档位按钮全部熄灭
      if ((p[0] === "skinSmooth" || p[0] === "skinBright" || p[0] === "eyeSharp") && skinTier !== 0) {
        skinTier = 0; paintPortraitTiers();
      }
      syncSliderUI(el);
      saveOptsSoon();
      scheduleRender();           // ★ 只在前端重画，不碰 PS；落盘与提示防抖处理
    });
    el.addEventListener("change", function () {
      if (_saveTimer) { clearTimeout(_saveTimer); _saveTimer = null; saveOpts(); }
      updateHint();
      // 松手后清掉小样排队（参数变了，卡片小样也该重算）
      thumbQueue = []; thumbDone = 0; thumbTotal = 0;
      if ($("btnThumbs")) { $("btnThumbs").textContent = "小样缓存"; }
    });
    el.addEventListener("dblclick", function () {
      var def = el.getAttribute("data-def");
      el.value = (def !== null && def !== undefined) ? def : 0;
      $(p[1]).textContent = labelFor(p[0], el.value);
      if ((p[0] === "skinSmooth" || p[0] === "skinBright" || p[0] === "eyeSharp") && skinTier !== 0) {
        skinTier = 0; paintPortraitTiers();
      }
      syncSliderUI(el);
      saveOpts(); updateHint();
      if (baseReady) { renderNow(false); }
      status("已复位单项滑杆");
    });
  });

  var tintBtns = document.getElementsByClassName("tint");
  for (var ti = 0; ti < tintBtns.length; ti++) {
    (function (btn) {
      if (btn.getAttribute("data-pt")) { return; }  // 人像档位按钮由 bindExtraPicks 自己绑定
      btn.addEventListener("click", function () {
        tint = [Number(btn.dataset.r), Number(btn.dataset.g), Number(btn.dataset.b)];
        paintTint(); saveOpts(); updateHint(); scheduleRender();
      });
    })(tintBtns[ti]);
  }
  function paintLeak() {
    for (var q = 0; q < leakBtns.length; q++) {
      var b = leakBtns[q];
      var on = Number(b.dataset.r) === leakRGB[0] && Number(b.dataset.g) === leakRGB[1] && Number(b.dataset.b) === leakRGB[2];
      b.className = "leakbt" + (on ? " on" : "");
    }
  }
  var leakBtns = document.getElementsByClassName("leakbt");
  for (var li = 0; li < leakBtns.length; li++) {
    (function (btn) {
      btn.addEventListener("click", function () {
        leakRGB = [Number(btn.dataset.r), Number(btn.dataset.g), Number(btn.dataset.b)];
        setRange("leakR", btn.dataset.rad);
        paintLeak(); refreshLabels(); saveOpts(); updateHint(); scheduleRender();
        status("漏光样式：" + btn.textContent);
      });
    })(leakBtns[li]);
  }
  // R6 缺陷 1：useSplit / useDarkroom / usePortrait / rawAutoMeter / vigBurn / lutExact / fastFlat
  // 之前全都没有 change 监听（点完不重绘、不存盘、不更新抽屉灰态）。统一到一处。
  var SWITCH_NAMES = {
    useHal: "光晕", useLeak: "漏光", useGrain: "颗粒", useVig: "暗角",
    useSplit: "分离色调", useDarkroom: "暗房黑白", usePortrait: "人像精修",
    rawAutoMeter: "RAW 智能测光", vigBurn: "暗房烧边", lutExact: "精确 LUT", fastFlat: "极速单层出片"
  };
  Object.keys(SWITCH_NAMES).forEach(function (id) {
    var el = $(id); if (!el) { return; }
    el.addEventListener("change", function () {
      syncDrawerOff();
      paintBwPicks(); paintSplitPresets();
      saveOpts(); updateHint(); scheduleRender();
      status((el.checked ? "开启 " : "关闭 ") + SWITCH_NAMES[id]);
    });
  });
  function paintTint() {
    for (var j = 0; j < tintBtns.length; j++) {
      var b = tintBtns[j];
      // ★ 2026-11-26：人像档位按钮也带 class="tint"（复用样式），但它们没有 data-r/g/b。
      //   之前这里一律按调色按钮刷 className，会把档位灯的 on 抹掉（配方套用后档位不亮）。
      if (b.getAttribute("data-pt")) { continue; }
      var on = Number(b.dataset.r) === tint[0] && Number(b.dataset.g) === tint[1] && Number(b.dataset.b) === tint[2];
      b.className = "tint" + (on ? " on" : "");
    }
  }

  // ---------------- 记忆 ----------------
  function saveOpts() {
    var o = opts();
    memSet(MEM.opts, {
      strength: o.strength, lutOpacity: o.lutOpacity, tone: o.tone, toneOn: $("useTone").checked,
      halation: o.halation, halRadius: o.halRadius, tint: tint.slice(0),
      grain: o.grain, grainMono: o.grainMono,
      diffusion: Number($("diffusion").value), grainStyle: grainStyle, crop: crop,
      lutExact: !!($("lutExact") && $("lutExact").checked),
      colorChrome: Number($("colorChrome").value), clarity: Number($("clarity").value),
      useSplit: !!($("useSplit") && $("useSplit").checked),
      shdCR: Number($("shdCR").value), shdBY: Number($("shdBY").value),
      hiCR: Number($("hiCR").value), hiBY: Number($("hiBY").value),
      useDarkroom: !!($("useDarkroom") && $("useDarkroom").checked),
      bwFilter: bwFilter, bwTone: bwTone, bwGrade: Number($("bwGrade").value),
      vigBurn: !!($("vigBurn") && $("vigBurn").checked),
      fastFlat: !!($("fastFlat") && $("fastFlat").checked),
      sonyFix: Number($("sonyFix") ? $("sonyFix").value : 0),
      rawAutoMeter: !!($("rawAutoMeter") && $("rawAutoMeter").checked),
      usePortrait: !!($("usePortrait") && $("usePortrait").checked),
      skinSmooth: Number($("skinSmooth") ? $("skinSmooth").value : 0),
      skinBright: Number($("skinBright") ? $("skinBright").value : 0),
      eyeSharp: Number($("eyeSharp") ? $("eyeSharp").value : 0),
      skinTier: skinTier,
      vignette: o.vignette, vigRadius: Number($("vigRadius").value), vigFeather: Number($("vigFeather").value),
      vigCenterX: Number($("vigCenterX").value), vigCenterY: Number($("vigCenterY").value),
      vigRound: Number($("vigRound").value),
      temp: Number($("temp").value), tintv: Number($("tint").value), exposure: Number($("exposure").value),
      shadow: Number($("shadow").value), highlight: Number($("highlight").value), contrast: Number($("contrast").value), white: Number($("white").value), black: Number($("black").value), dehaze: Number($("dehaze").value), vibrance: Number($("vibrance").value), saturation: Number($("saturation").value), fade: Number($("fade").value), toeAmt: Number($("toeAmt").value), toeB: Number($("toeB").value), hiDesat: 0, haloEdge: Number($("haloEdge").value),
      leakOn: $("useLeak").checked, leak: Number($("leak").value), leakR: Number($("leakR").value),
      leakX: Number($("leakX").value), leakY: Number($("leakY").value), leakAng: Number($("leakAng").value), leakRGB: leakRGB.slice(0),
      useHal: $("useHal").checked,
      autoPreview: $("autoPreview").checked, bigPreview: $("bigPreview").checked
    });
  }
  function setRange(id, v) {
    var el = $(id);
    if (!el || v === undefined || v === null) { return; }
    var n = Number(v); if (!isFinite(n)) { return; }
    var min = Number(el.min), max = Number(el.max);
    if (isFinite(min) && n < min) { n = min; }
    if (isFinite(max) && n > max) { n = max; }
    el.value = n;
  }
  function restoreOpts() {
    var s = memGet(MEM.opts);
    if (s) {
      applyExtra(s);
      setRange("strength", s.strength); setRange("lutOpacity", s.lutOpacity); setRange("tone", s.tone);
      setRange("halation", s.halation); setRange("halRadius", s.halRadius);
      setRange("grain", s.grain); setRange("vignette", s.vignette);
      setRange("vigRadius", s.vigRadius); setRange("vigFeather", s.vigFeather);
      setRange("vigCenterX", s.vigCenterX); setRange("vigCenterY", s.vigCenterY);
      setRange("vigRound", s.vigRound);
      setRange("temp", s.temp); setRange("tint", s.tintv); setRange("exposure", s.exposure);
      setRange("shadow", s.shadow); setRange("highlight", s.highlight); setRange("contrast", s.contrast); setRange("white", s.white); setRange("black", s.black); setRange("dehaze", s.dehaze); setRange("vibrance", s.vibrance); setRange("saturation", s.saturation); setRange("fade", s.fade); setRange("toeAmt", s.toeAmt || 0); setRange("toeB", s.toeB || 0); setRange("hiDesat", s.hiDesat || 0); if (s.haloEdge !== undefined) { setRange("haloEdge", s.haloEdge); }
      setRange("leak", s.leak); setRange("leakR", s.leakR); setRange("leakX", s.leakX); setRange("leakY", s.leakY); setRange("leakAng", s.leakAng);
      if (s.leakRGB && s.leakRGB.length === 3) { leakRGB = [Number(s.leakRGB[0]), Number(s.leakRGB[1]), Number(s.leakRGB[2])]; }
      if (typeof s.leakOn === "boolean") { $("useLeak").checked = s.leakOn; }
      if (typeof s.toneOn === "boolean") { $("useTone").checked = s.toneOn; }
      if (typeof s.useHal === "boolean") { $("useHal").checked = s.useHal; }
      if (s.tint && s.tint.length === 3) { tint = [Number(s.tint[0]), Number(s.tint[1]), Number(s.tint[2])]; }
      if (typeof s.grainMono === "boolean") { $("grainMono").checked = s.grainMono; }
      setRange("diffusion", s.diffusion);
      if (s.grainStyle) { grainStyle = s.grainStyle; }
      if (s.crop) { crop = s.crop; }
      if (typeof s.lutExact === "boolean" && $("lutExact")) { $("lutExact").checked = s.lutExact; }
      paintGrainPicks();
      if (typeof s.autoPreview === "boolean") { $("autoPreview").checked = s.autoPreview; }
      if (typeof s.bigPreview === "boolean") { $("bigPreview").checked = s.bigPreview; }
    }
    refreshLabels();
  }
  function labelFor(id, v) {
    if (id === "exposure") { return (Number(v) / 10).toFixed(1) + " EV"; }
    if (id === "leakAng") { return Math.round(Number(v)) + "°"; }
    return String(v);
  }
  function refreshLabels() {
    pairs.forEach(function (p) {
      if ($(p[0]) && $(p[1])) {
        $(p[1]).textContent = labelFor(p[0], $(p[0]).value);
        syncSliderUI($(p[0]));
      }
    });
    paintTint(); paintLeak(); paintGrainPicks(); syncDrawerOff();
  }
  function restoreFilter() {
    var s = memGet(MEM.filt);
    if (!s) { return; }
    filter.brand = s.brand || "all"; filter.style = s.style || "";
    filter.fam = s.fam || ""; filter.scene = s.scene || "";
  }

  // ---------------- 我的配方 ----------------
  function recipes() { var r = memGet(MEM.recipes); return (r && r.length) ? r : []; }
  function saveRecipes(arr) { memSet(MEM.recipes, arr); renderRecipes(); }
  function currentRecipe() {
    var o = opts();
    return {
      name: "", lut: selected ? { path: selected.path, name: selected.name, brand: selected.brand } : null,
      opts: {
        strength: o.strength, lutOpacity: o.lutOpacity, tone: o.tone,
        halation: o.halation, halRadius: o.halRadius, tint: tint.slice(0),
        grain: o.grain, grainMono: o.grainMono,
        sonyFix: o.sonyFix, rawAutoMeter: o.rawAutoMeter ? 1 : 0,
        usePortrait: o.usePortrait ? 1 : 0, skinSmooth: o.skinSmooth, skinBright: o.skinBright, eyeSharp: o.eyeSharp, skinTier: o.skinTier,
        toneOn: $("useTone") ? !!$("useTone").checked : true,
        useHal: $("useHal") ? !!$("useHal").checked : true,
        fastFlat: o.fastFlat ? 1 : 0,
        diffusion: o.diffusion, grainStyle: o.grainStyle, crop: o.crop, lutExact: o.lutExact,
        colorChrome: o.colorChrome, clarity: o.clarity,
        useSplit: o.useSplit ? 1 : 0, shdCR: o.shdCR, shdBY: o.shdBY, hiCR: o.hiCR, hiBY: o.hiBY,
        useDarkroom: o.useDarkroom ? 1 : 0, bwFilter: o.bwFilter, bwTone: o.bwTone, bwGrade: o.bwGrade, vigBurn: o.vigBurn ? 1 : 0,
        vignette: o.vignette, vigRadius: Number($("vigRadius").value), vigFeather: Number($("vigFeather").value),
        vigCenterX: Number($("vigCenterX").value), vigCenterY: Number($("vigCenterY").value),
        vigRound: Number($("vigRound").value),
        temp: Number($("temp").value), tintv: Number($("tint").value), exposure: Number($("exposure").value),
        shadow: Number($("shadow").value), highlight: Number($("highlight").value), contrast: Number($("contrast").value), white: Number($("white").value), black: Number($("black").value), dehaze: Number($("dehaze").value), vibrance: Number($("vibrance").value), saturation: Number($("saturation").value), fade: Number($("fade").value), toeAmt: Number($("toeAmt").value), toeB: Number($("toeB").value), hiDesat: 0, haloEdge: Number($("haloEdge").value),
        leakOn: $("useLeak").checked, leak: Number($("leak").value), leakR: Number($("leakR").value),
        leakX: Number($("leakX").value), leakY: Number($("leakY").value), leakAng: Number($("leakAng").value), leakRGB: leakRGB.slice(0)
      }
    };
  }
  // ★ R8 S3.3：清掉 R7 真机测试时存进 localStorage 的「R7档位测试」配方残留
  //   （cdp_r7.js / cdp_r7b.js 曾用 recipeName 存过同名配方；只删这一类测试名，用户自己存的配方不动）
  function purgeTestRecipes() {
    try {
      var arr = recipes(), kept = [], n = 0, i;
      for (i = 0; i < arr.length; i++) {
        var nm = String((arr[i] && arr[i].name) || "");
        if (/^R7档位测试/.test(nm)) { n++; continue; }
        kept.push(arr[i]);
      }
      if (n > 0) { saveRecipes(kept); }
      return n;
    } catch (e) { return 0; }
  }
  function renderRecipes() {
    var box = $("recipeList"); if (!box) { return; }
    var arr = recipes();
    box.innerHTML = "";
    if (!arr.length) {
      var em = document.createElement("span");
      em.className = "recipe-empty";
      em.textContent = "还没有配方：挑好胶片和参数后，点「存配方」";
      box.appendChild(em);
      return;
    }
    // ★ R8 S5：收藏置顶 + 最近使用置顶（纯 localStorage，不改核心管线）
    //   排序：★ 的永远在前；同组内按 used 倒序（最近套用过的靠前），再按名字。
    arr = arr.slice(0).sort(function (a, b) {
      var sa = a.star ? 1 : 0, sb = b.star ? 1 : 0;
      if (sa !== sb) { return sb - sa; }
      var ua = Number(a.used) || 0, ub = Number(b.used) || 0;
      if (ua !== ub) { return ub - ua; }
      return String(a.name) < String(b.name) ? -1 : 1;
    });
    for (var i = 0; i < arr.length; i++) {
      (function (r) {
        var el = document.createElement("span");
        el.className = "recipe" + (isRecipeActive(r) ? " on" : "");
        var st = document.createElement("i");
        st.textContent = r.star ? "★" : "☆";
        st.title = r.star ? "取消收藏（取消置顶）" : "收藏这个配方（置顶显示）";
        st.style.cssText = "cursor:pointer;font-style:normal;margin-right:3px;" + (r.star ? "color:#e8c14a;" : "color:#8a8a8a;");
        st.addEventListener("click", function (ev) {
          ev.stopPropagation();
          // 注意：recipes() 每次都从 localStorage 重新解析，直接改 r.star 再 saveRecipes(recipes()) 会写回旧值
          var now = recipes(), idx = -1, q;
          for (q = 0; q < now.length; q++) { if (now[q].name === r.name) { idx = q; } }
          if (idx < 0) { return; }
          now[idx].star = now[idx].star ? 0 : 1;
          saveRecipes(now);
          status(now[idx].star ? ("已收藏并置顶：" + now[idx].name) : ("已取消收藏：" + now[idx].name));
        });
        el.appendChild(st);
        var nm = document.createElement("b"); nm.textContent = r.name; el.appendChild(nm);
        var sm = document.createElement("em"); sm.textContent = r.lut ? r.lut.name : "无胶片"; el.appendChild(sm);
        el.title = (r.lut ? r.lut.name : "无胶片") + " · 强度 " + r.opts.strength + " · 颗粒 " + r.opts.grain +
                   (r.used ? (" · 上次使用 " + new Date(r.used).toLocaleDateString()) : "");
        el.addEventListener("click", function () { applyRecipe(r); });
        var del = document.createElement("button");
        del.className = "rdel"; del.textContent = "×"; del.title = "删除这个配方";
        del.addEventListener("click", function (ev) {
          ev.stopPropagation();
          saveRecipes(recipes().filter(function (x) { return x.name !== r.name; }));
          status("已删除配方：" + r.name);
        });
        el.appendChild(del);
        box.appendChild(el);
      })(arr[i]);
    }
  }
  function isRecipeActive(r) {
    if (!selected || !r.lut || r.lut.path !== selected.path) { return false; }
    var o = opts();
    return o.strength === r.opts.strength && o.lutOpacity === r.opts.lutOpacity &&
           o.grain === r.opts.grain && o.vignette === r.opts.vignette;
  }
  function applyRecipe(r) {
    // ★ R8 S5：记一次「最近使用」，让下次打开面板时它排在同组最前（纯 localStorage）
    //   同样要「重新取一份、按名字改」——recipes() 每次解析出的都是新对象。
    try {
      var nowR = recipes(), j;
      for (j = 0; j < nowR.length; j++) { if (nowR[j].name === r.name) { nowR[j].used = Date.now(); } }
      saveRecipes(nowR);
    } catch (eU) { }
    if (r.lut) {
      var hit = null, i;
      for (i = 0; i < allLuts.length && !hit; i++) { if (allLuts[i].path === r.lut.path) { hit = allLuts[i]; } }
      for (i = 0; i < allLuts.length && !hit; i++) { if (allLuts[i].name === r.lut.name) { hit = allLuts[i]; } }
      if (hit) {
        if (!passes(hit, filter)) { filter = { brand: "all", style: "", fam: "", scene: "" }; fillChips(); render(); }
        selectLut(hit, true);
      }
    }
    var o = r.opts || {};
    applyExtra(o);
    if (typeof o.toneOn === "boolean" && $("useTone")) { $("useTone").checked = o.toneOn; }
    if (typeof o.useHal === "boolean" && $("useHal")) { $("useHal").checked = o.useHal; }
    if (o.fastFlat !== undefined && $("fastFlat")) { $("fastFlat").checked = !!o.fastFlat; }
    setRange("strength", o.strength); setRange("lutOpacity", o.lutOpacity); setRange("tone", o.tone);
    setRange("halation", o.halation); setRange("halRadius", o.halRadius);
    setRange("grain", o.grain); setRange("vignette", o.vignette);
    setRange("vigRadius", o.vigRadius); setRange("vigFeather", o.vigFeather);
    setRange("vigCenterX", o.vigCenterX); setRange("vigCenterY", o.vigCenterY);
    setRange("vigRound", o.vigRound);
    setRange("temp", o.temp); setRange("tint", o.tintv); setRange("exposure", o.exposure);
    setRange("shadow", o.shadow); setRange("highlight", o.highlight); setRange("contrast", o.contrast); setRange("white", o.white); setRange("black", o.black); setRange("dehaze", o.dehaze); setRange("vibrance", o.vibrance); setRange("saturation", o.saturation); setRange("fade", o.fade); setRange("toeAmt", o.toeAmt || 0); setRange("toeB", o.toeB || 0); setRange("hiDesat", o.hiDesat || 0); if (o.haloEdge !== undefined) { setRange("haloEdge", o.haloEdge); }
    setRange("leak", o.leak); setRange("leakR", o.leakR); setRange("leakX", o.leakX); setRange("leakY", o.leakY); setRange("leakAng", o.leakAng);
    if (typeof o.leakOn === "boolean") { $("useLeak").checked = o.leakOn; }
    if (o.leakRGB && o.leakRGB.length === 3) { leakRGB = o.leakRGB.slice(0); }
    if (o.tint && o.tint.length === 3) { tint = [Number(o.tint[0]), Number(o.tint[1]), Number(o.tint[2])]; }
    if (typeof o.grainMono === "boolean") { $("grainMono").checked = o.grainMono; }
    setRange("diffusion", o.diffusion);
    if (typeof o.lutExact === "boolean" && $("lutExact")) { $("lutExact").checked = o.lutExact; }
    if (o.grainStyle) { grainStyle = o.grainStyle; }
    if (o.crop) { crop = o.crop; }
    // 档位最后再钉一次：配方里带了 skinTier 就一定能回亮（applyExtra 之后还有一堆 setRange，别被冲掉）
    if (o.skinTier !== undefined) { skinTier = Math.round(Number(o.skinTier) || 0); paintPortraitTiers(); }
    paintGrainPicks();
    refreshLabels(); paintPortraitTiers(); saveOpts(); updateHint(); renderRecipes();   // 档位再刷一次，refreshLabels 里任何刷 class 的路径都冲不掉它
    ensureLut(r.lut ? r.lut.path : null, function () { renderNow(false); });
    status("套用配方：" + r.name + " · 前端预演");
  }
  $("btnSaveRecipe").addEventListener("click", function () {
    var nm = ($("recipeName").value || "").trim();
    if (!nm) { nm = (selected ? selected.name + " · " + selected.style.tag : "无胶片") + " / 强" + $("strength").value; }
    var r = currentRecipe(); r.name = nm;
    var arr = recipes().filter(function (x) { return x.name !== nm; });
    arr.push(r); saveRecipes(arr); $("recipeName").value = "";
    status("已存配方：" + nm, "ok");
  });
  $("recipeName").addEventListener("keydown", function (e) { if (e.key === "Enter") { $("btnSaveRecipe").click(); } });

  // ---------------- 可见度估算 ----------------
  function effectInfo(o) {
    var st = Number(o.strength) || 0;
    var lutP = o.lut ? (Number(o.lutOpacity) || 0) : 0;
    var hal = Number(o.halation) || 0, grain = Number(o.grain) || 0, vig = Number(o.vignette) || 0, tone = Number(o.tone) || 0;
    var temp = Math.abs(Number(o.temp) || 0), tintv = Math.abs(Number(o.tint) || 0);
    var evv = Math.abs(Number(o.exposure) || 0);
    var tone2 = (Number(o.shadow) || 0) * 0.25 + (Number(o.highlight) || 0) * 0.25 + (Number(o.fade) || 0) * 0.6 +
               Math.abs(Number(o.contrast) || 0) * 0.22 + Math.abs(Number(o.white) || 0) * 0.18 + Math.abs(Number(o.black) || 0) * 0.2 +
               (Number(o.dehaze) || 0) * 0.3 + Math.abs(Number(o.saturation) || 0) * 0.15 + Math.abs(Number(o.vibrance) || 0) * 0.12;
    var leak = Number(o.leak) || 0;
    var eff = (lutP * 0.55 + hal * 0.45 + grain * 1.05 + vig * 0.5 + tone * 6 +
               (temp + tintv) * 0.12 + evv * 18 + tone2 + leak * 0.55) * st / 100;
    var level = eff >= 90 ? "强烈" : (eff >= 55 ? "明显" : (eff >= 25 ? "轻微" : "几乎看不出"));
    var cls = eff >= 55 ? "ok" : (eff >= 25 ? "info" : "warn");
    var parts = [];
    if (lutP > 0) { parts.push("LUT"); }
    if (hal >= 8) { parts.push("光晕"); }
    if (grain >= 3) { parts.push("颗粒"); }
    if (vig >= 8) { parts.push("暗角"); }
    if (temp >= 8 || tintv >= 8) { parts.push("色温/色调"); }
    if (evv >= 0.15) { parts.push("曝光"); }
    if (tone2 >= 6) { parts.push("影调恢复"); }
    if (leak >= 8) { parts.push("漏光"); }
    var tips = [];
    if (!o.lut) { tips.push("没选胶片，只有光晕/颗粒/暗角在干活"); }
    else if (lutP > 0 && lutP < 12) { tips.push("LUT 不透明度只有 " + lutP + "%，片味基本没上来"); }
    if (st < 25) { tips.push("整体强度只有 " + st + "%"); }
    return { score: eff, level: level, cls: cls, parts: parts, tips: tips };
  }
  // ★ R8 S1.4：试印台底改中性暗灰。旧底 #060606 死黑 + inset 36px 黑阴影会让暗部判断被四周纯黑带偏，
  //   所以用内联 style 覆盖（不动 css/workbench.css，MD5 保持 5289A3BC）。
  function stageNeutral() {
    var fr = $("frame");
    if (!fr) { return; }
    fr.style.background = "#171717";
    fr.style.boxShadow = "inset 0 0 10px rgba(0,0,0,.55)";
  }
  function updateHint() {    var el = $("pvHint"); if (!el) { return; }
    var inf = effectInfo(opts());
    var txt = "预计可见度 · " + inf.level + (inf.parts.length ? "（" + inf.parts.join("+") + "）" : "（无任何一项在起作用）");
    if (inf.score < 25 && inf.tips.length) { txt = "⚠ " + inf.level + "：" + inf.tips[0]; }
    el.textContent = txt; el.className = "pv-hint " + inf.cls;
    el.title = txt + (inf.tips.length > 1 ? " ｜ " + inf.tips.slice(1).join("；") : "");
    updateLeakWarn();
  }

  // ★ R8 S3.4：漏光醒目条 —— 漏光开着且强度>0 时，在 #pvHint 正下方挂一条高对比提示 + 「一键关漏光」。
  //   放在 pv-meta 里（始终可见）；不碰 #pvEmpty（选片后会隐藏）、不动筛选芯片计数；样式全内联，CSS 零改动。
  function updateLeakWarn() {
    var host = $("pvHint");
    if (!host || !host.parentNode) { return; }
    var on = $("useLeak") ? !!$("useLeak").checked : false;
    var amt = $("leak") ? (Number($("leak").value) || 0) : 0;
    var ws = $("leakWarn");
    if (!(on && amt > 0)) {
      if (ws && ws.parentNode) { ws.parentNode.removeChild(ws); }
      return;
    }
    if (!ws) {
      ws = document.createElement("div");
      ws.id = "leakWarn";
      ws.style.cssText = "display:flex;align-items:center;gap:8px;margin:6px 0 0;padding:5px 8px;" +
        "border-radius:6px;background:rgba(255,150,60,.16);border:1px solid rgba(255,150,60,.6);" +
        "color:#ffd9a8;font-size:11px;line-height:1.45;";
      var sp = document.createElement("span");
      sp.id = "leakWarnTxt";
      sp.style.cssText = "flex:1 1 auto;";
      ws.appendChild(sp);
      var btn = document.createElement("button");
      btn.id = "btnLeakOff";
      btn.type = "button";
      btn.textContent = "一键关漏光";
      btn.title = "关掉漏光开关（强度值保留，下次想开还是原值）";
      btn.style.cssText = "flex:0 0 auto;padding:2px 8px;border-radius:5px;cursor:pointer;" +
        "background:rgba(255,150,60,.22);border:1px solid rgba(255,150,60,.75);color:#ffe8cc;font-size:11px;";
      btn.addEventListener("click", function () {
        var el2 = $("useLeak");
        if (el2) { el2.checked = false; }
        syncDrawerOff(); saveOpts(); updateHint(); scheduleRender();
        status("漏光已关闭（强度 " + (Number($("leak").value) || 0) + " 已保留）", "ok");
      });
      ws.appendChild(btn);
      host.parentNode.insertBefore(ws, host.nextSibling);
    }
    var txt2 = $("leakWarnTxt");
    if (txt2) {
      txt2.textContent = "⚠ 漏光已开 " + amt + "%——每张都会有一块偏暖的漏光，别当初修图跑偏";
    }
  }

  function calibText() {
    if (!selected) { return "校准 —"; }
    var c = calibFor(selected.path);
    if (!c) { return "校准 未做（点三点校准）"; }
    var stale = c.sig && c.sig !== paramSig(opts());
    var mid = c;
    if (c.points && c.points.length) { mid = c.points[Math.floor(c.points.length / 2)]; }
    return (c.points ? "三点校准✓(" + c.points.length + "档) " : "校准✓ ") +
      "增益 " + mid.gain.join("/") + " 偏差 " + mid.d.map(fmtDelta).join("/") +
      (stale ? "（参数已变，可再校准）" : "");
  }

  // ---------------- 自诊断 ----------------
  var _cssChecked = false, _cssOK = false;
  function updateDiag(msOverride) {
    var el = $("diag"); if (!el) { return; }
    if (!_cssChecked) {
      try {
        var grid = $("lutList");
        _cssOK = !!(grid && window.getComputedStyle(grid).display === "flex");
        if (_cssOK) { _cssChecked = true; }
      } catch (e) { _cssOK = false; }
    }
    var thumbs = 0, k;
    for (k in thumbCache) { if (thumbCache.hasOwnProperty(k)) { thumbs++; } }
    if (diskFiles) { for (k in diskFiles) { if (diskFiles.hasOwnProperty(k)) { thumbs++; } } }
    var ms = (msOverride !== undefined) ? Math.round(msOverride) : (typeof FilmCanvas !== "undefined" && FilmCanvas.lastMs ? Math.round(FilmCanvas.lastMs()) : 0);
    el.innerHTML = "<b>" + APP_VER + "</b> · 样式" + (_cssOK ? "OK" : "缺失!") +
      " · 底图" + (baseReady ? " " + (baseMeta ? baseMeta.w + "×" + baseMeta.h : "OK") : " 未取") +
      " · 画布 <b>" + (ms > 0 ? ms + "ms" : "<1ms") + "</b> · 卡片 " + lastCardCount +
      " · 小样 " + thumbs + (fsNode ? " · 落盘" : " · 内存") +
      " · " + calibText() +
      (docId ? " · 文档#" + docId : "");
  }

  // ---------------- 应用 / 移除 / 对比 / PS 实样 ----------------
  // 应用：先把「要算像素的部分」（精确 LUT / 双层光晕 / 柔焦 / 颗粒）交给面板内的 Node 模块，
  // 再一次性让 PS 落层。全程没有临时文档、没有全尺寸高斯模糊。
  function applyViaNode(o, inf) {
    var t0 = Date.now();
    status("导出底图（无损 TIFF）…");
    call("flExportBase()", function (exp) {
      if (!exp || !exp.path) { $("btnApply").disabled = false; cleanTempDirs(0); status("导出底图失败（见 PS 报错）", "err"); return; }
      var tExp = Date.now();
      var dir = exp.path.replace(/[^\/]+$/, "").replace(/\/$/, "");
      var pm = getPhotoMod();
      var hasPortrait = o.usePortrait && (Number(o.skinSmooth) || Number(o.skinBright) || Number(o.eyeSharp));
      // R6 缺陷 7：sonyFix / 智能测光 / 人像磨皮都是「必须算像素」的前置动作。多层模式也要做，
      //   但只做一次、只置入一次：Node 出一张 base_proc.tif，PS 放组底，后续调整层全压在上面。
      //   曝光/测光在底图里兑现后从 opts 里扣掉，并打 prefaced 标记 → host.jsx 不再算第二遍。
      var wantPre = (o.rawAutoMeter || Number(o.sonyFix) > 0) && !o.fastFlat;
      // R6 收口（第 7 条串台坑）：前处理之后，LUT / 光晕 / 颗粒的「输入底图」必须换成 base_proc，
      //   否则 Node 是在「原始底图」上算 LUT 片，PS 却把这张片压在「前处理底图」上 → 两层各算一遍，
      //   实测 24MP 成片均值比 Node 单张烘焙暗 25.4、maxΔ255（PS 95.8 vs Node 117.5）。
      var pixelSrc = exp.path;
      if (wantPre && pm && pm.prefaceFile) {
        try {
          var prePath = dir + "/base_proc.tif";
          var pr = pm.prefaceFile(exp.path, prePath, o);
          o.prefacePath = prePath;
          o.prefaced = 1;
          o.exposure = 0;
          o.rawAutoMeter = false;
          o.rawMeter = null;
          o.highlight = Number(o.highlight || 0) + Number(pr.hi || 0);
          o.portraitPath = null;
          pixelSrc = pr.path || prePath;      // ★ 后续像素计算一律以它为输入
          status("前处理底图就绪（Node " + pr.ms.total + "ms · 去黄绿 " + (pr.ms.sonyFix || 0) +
                 "ms / 测光 " + (pr.ms.meter || 0) + "ms / 磨皮 " + (pr.ms.portrait || 0) + "ms）…");
        } catch (ePre) {
          status("前处理底图失败：" + String((ePre && ePre.message) || ePre), "err");
        }
      } else if (hasPortrait && pm && pm.portraitFile) {
        // 没有前处理需求时，人像单独走老通道（仍只导一次底图）
        try {
          var poPath = dir + "/portrait.tif";
          var poRes = pm.portraitFile(exp.path, poPath, o);
          o.portraitPath = poPath;
          pixelSrc = poPath;                  // ★ 同理：LUT 片必须是人像处理后的底
          status("人像高低频就绪（Node " + poRes.ms + "ms）…");
        } catch (eP) { status("人像精修失败：" + String((eP && eP.message) || eP), "err"); }
      }
      var r = null, err = null;
      // R5 fastFlat：勾了「极速单层出片」→ Node 一步烘成单张 TIFF，PS 端只做 1 次置入
      if (o.fastFlat && pm && pm.bakeAll) {
        var baked = dir + "/baked.tif";
        try {
          r = pm.bakeAll(pixelSrc, baked, o);
          o.bakedPath = baked;
        } catch (e) { err = String((e && e.message) || e); }
        if (!err) {
          var tBake = Date.now();
          status("极速成片就绪（烘焙 " + (tBake - tExp) + "ms），落层…");
          call("flApply(" + JSON.stringify(JSON.stringify(o)) + ")", function (data) {
            $("btnApply").disabled = false;
            cleanTempBig(dir, 0);
            if (!data) { return; }
            appliedGroup = data.group;
            var total = Date.now() - t0;
            lastApplyMs = total;
            status("极速定影完成：" + data.group + "（" + data.layers + " 层）· 导出 " + (tExp - t0) +
              "ms + 烘焙 " + (tBake - tExp) + "ms + 置入 " + (Date.now() - tBake) + "ms = 共 " + total + "ms",
              total > 4500 ? "info" : "ok");
            updateHint(); updateDiag();
          });
          return;
        }
        $("btnApply").disabled = false; cleanTempBig(dir, 0); status("极速烘焙失败：" + err, "err"); return;
      }
      if (o.lutExact || o.grain > 0 || o.halation > 0 || o.diffusion > 0) {
        if (!pm || !pm.run) { $("btnApply").disabled = false; cleanTempBig(dir, 0); status("Node 像素引擎不可用（fl_photo.js 未加载）", "err"); return; }
        try {
          r = pm.run(pixelSrc, dir, {
            lut: (o.lutExact && o.lut) ? o.lut : null,
            halation: o.halation, halRadius: o.halRadius, knee: 190,
            diffusion: o.diffusion, grain: o.grain, grainStyle: o.grainStyle,
            grainMono: o.grainMono, crop: o.crop,
            // ★ R8 S5：把 PS 文档的真实宽高/朝向交给 fl_photo —— 颗粒板必须与文档同尺寸同向，
            //   否则 placeEvent 会把 6000×3376 的横置板缩着塞进 3376×6000 的竖文档，
            //   高频噪点被重采样抹平（S4 实测 Δstd 从 8.2 掉到 0.3 的根因）。
            docW: exp.w, docH: exp.h
          });
        } catch (e) { err = String((e && e.message) || e); }
        if (err) { $("btnApply").disabled = false; cleanTempBig(dir, 0); status("Node 像素引擎失败：" + err, "err"); return; }
        if (r && r.files) { o.plates = r.files; }
      }
      var tNode = Date.now();
      status("像素产物就绪（Node " + (tNode - tExp) + "ms），落层…");
      call("flApply(" + JSON.stringify(JSON.stringify(o)) + ")", function (data) {
        $("btnApply").disabled = false;
        cleanTempBig(dir, 0);
        if (!data) { return; }
        appliedGroup = data.group;
        var total = Date.now() - t0;
        lastApplyMs = total;
        var detail = "导出 " + (tExp - t0) + "ms + Node " + (tNode - tExp) + "ms + 落层 " + (Date.now() - tNode) + "ms";
        status("定影完成：" + data.group + "（" + data.layers + " 层）· " + detail + " = 共 " + total + "ms", total > 4000 ? "info" : "ok");
        updateHint(); updateDiag();
      });
    });
  }
  $("btnApply").addEventListener("click", function () {
    var o = opts(), inf = effectInfo(o);
    $("btnApply").disabled = true;
    var hasPortrait = o.usePortrait && (o.skinSmooth > 0 || o.skinBright > 0 || o.eyeSharp > 0);
    // R6 收口（真 Bug）：原来漏判 rawAutoMeter / sonyFix —— 颗粒/光晕/人像全关、只开「去黄绿」或
    //   「智能测光」时走的是 flApply 直连分支，prefaceFile 根本不跑 → 这两个开关等于假开关。
    //   前处理必须算像素，这里必须进 applyViaNode。
    var wantsPixels = (o.lutExact && o.lut) || o.grain > 0 || o.halation > 0 || o.diffusion > 0 || o.fastFlat || hasPortrait ||
      !!o.rawAutoMeter || Number(o.sonyFix) > 0;
    if (getPhotoMod() && fsNode && wantsPixels) {
      status("显影中（极速引擎：Node 算像素 → PS 只置入）· 预计可见度 " + inf.level);
      applyViaNode(o, inf);
      return;
    }
    status("显影中…（整幅像素，别动）· 预计可见度 " + inf.level);
    call("flApply(" + JSON.stringify(JSON.stringify(o)) + ")", function (data) {
      $("btnApply").disabled = false;
      if (!data) { return; }
      appliedGroup = data.group;
      var head = "定影完成：" + data.group + "（" + data.layers + " 层" + (data.knee ? "，光晕阈值 " + data.knee : "") + "）";
      status(head + " · 可见度 " + inf.level, inf.score < 25 ? "err" : "ok");
      updateHint();
    });
  });
  $("btnRemove").addEventListener("click", function () {
    call("flRemoveApplied()", function (data) {
      if (!data) { return; }
      appliedGroup = null;
      status(data.removed > 0 ? "已冲掉 " + data.removed + " 个胶片组" : "当前文档没有胶片组", data.removed > 0 ? "ok" : "");
    });
  });
  $("btnCompare").addEventListener("mousedown", function () {
    if (!appliedGroup) { status("先在原图应用一次再对比", "err"); return; }
    call("flGroupVisible(false)");
  });
  ["mouseup", "mouseleave"].forEach(function (ev) {
    $("btnCompare").addEventListener(ev, function () { if (appliedGroup) { call("flGroupVisible(true)"); } });
  });

  $("btnPs").addEventListener("click", function () {
    if (!selected) { status("先选一支胶片", "err"); return; }
    status("PS 实样：用真实 LUT 跑一次（会短暂切一下文档）…");
    call("flPreview(" + JSON.stringify(JSON.stringify(opts())) + ", 780)", function (data) {
      if (!data || !data.path) { return; }
      var canvas = $("pvCanvas");
      if (canvas) { canvas.className = ""; }
      var im = $("pvImg");
      im.src = toFileURL(data.path) + "?t=" + data.ts;
      im.className = "on";
      $("pvEmpty").style.display = "none";
      $("stageNote").textContent = "PS 实样 " + data.w + "×" + data.h + " · 真实 LUT";
      status("PS 实样已出：" + data.w + "×" + data.h, "ok");
      updateDiag();
    });
  });

  // ---------------- 其余控件 ----------------
  // ---------------- 抽屉：折叠 / 开关 / 单节复位 ----------------
  function resetDrawer(kind) {
    var d = {
      tone: { temp: 0, tint: 0, exposure: 0, contrast: 0, highlight: 0, shadow: 0, white: 0, black: 0, dehaze: 0, vibrance: 0, saturation: 0, fade: 0, toeAmt: 0, toeB: 0, hiDesat: 0, haloEdge: 100, colorChrome: 0, clarity: 0 },
      split: { shdCR: 0, shdBY: 0, hiCR: 0, hiBY: 0 },
      darkroom: { bwGrade: 0 },
      film: { strength: 100, lutOpacity: 100, tone: 2 },
      hal: { halation: 35, halRadius: 32, diffusion: 0 },
      grain: { grain: 12 },
      leak: { leak: 45, leakR: 55, leakX: 82, leakY: 28, leakAng: 20 },
      vig: { vignette: 32, vigRadius: 46, vigFeather: 18, vigRound: 0, vigCenterX: 50, vigCenterY: 50 }
    };
    var vals = d[kind];
    if (vals) {
      for (var k in vals) { if (vals.hasOwnProperty(k)) { setRange(k, vals[k]); } }
      if (kind === "grain") { grainStyle = "fine_100"; crop = "135"; paintGrainPicks(); if ($("grainMono")) { $("grainMono").checked = true; } }
      if (kind === "film" && $("lutExact")) { $("lutExact").checked = false; }
      if (kind === "hal") { tint = [255, 90, 30]; paintTint(); }
      // R6 缺陷 4：单节复位必须把挂在同一节上的开关一起复位，否则「复位了但还在生效」
      if (kind === "tone") {
        setRange("sonyFix", 0);
        if ($("rawAutoMeter")) { $("rawAutoMeter").checked = false; }
        if ($("useTone")) { $("useTone").checked = true; }
      }
      if (kind === "vig" && $("vigBurn")) { $("vigBurn").checked = false; }
      if (kind === "split" && $("useSplit")) { $("useSplit").checked = false; }
      if (kind === "darkroom") {
        bwFilter = "none"; bwTone = "neutral";
        if ($("useDarkroom")) { $("useDarkroom").checked = false; }
        paintBwPicks();
      }
      paintSplitPresets(); syncDrawerOff();
      refreshLabels(); saveOpts(); updateHint();
      if (baseReady) { renderNow(); }
      status("已复位：" + kind);
      return;
    }
    if (kind === "portrait") {
      setRange("skinSmooth", 0); setRange("skinBright", 0); setRange("eyeSharp", 0);
      skinTier = 0; paintPortraitTiers();
      if ($("usePortrait")) { $("usePortrait").checked = false; }
      refreshLabels(); saveOpts(); if (baseReady) { renderNow(); }
      status("已复位：人像精修");
      return;
    }
    if (kind === "batch") {
      $("batchIn").value = ""; $("batchOut").value = "";
      if ($("batchFmt")) { $("batchFmt").value = "all"; }
      status("已清空批量路径");
    }
  }
  (function initDrawers() {
    var dws = document.getElementsByClassName("drawer");
    for (var i = 0; i < dws.length; i++) {
      (function (dw) {
        var head = dw.getElementsByClassName("dw-head")[0];
        if (head) {
          head.addEventListener("click", function (e) {
            var t = e.target || e.srcElement;
            if (t && t.closest && (t.closest(".sw") || t.closest(".dw-reset"))) { return; }
            if (dw.className.indexOf("collapsed") >= 0) { dw.className = dw.className.replace(/\s*collapsed/g, ""); }
            else { dw.className = dw.className + " collapsed"; }
          });
        }
        var rst = dw.getElementsByClassName("dw-reset")[0];
        if (rst) {
          rst.addEventListener("click", function (e) {
            if (e) { e.stopPropagation(); }
            resetDrawer(dw.getAttribute("data-dw"));
          });
        }
      })(dws[i]);
    }
  })();
  if ($("useTone")) {
    $("useTone").addEventListener("change", function () { syncDrawerOff(); saveOpts(); updateHint(); if (baseReady) { renderNow(); } });
  }
  $("btnCmpSingle").addEventListener("click", function () { setCmp("single"); });
  $("btnCmpSplit").addEventListener("click", function () { setCmp("split"); });
  $("btnCmpSide").addEventListener("click", function () { setCmp("side"); });
  $("btnZoom").addEventListener("click", function () { setZoom(!zoomOn); });

  var dragSplit = false, panning = false;
  var panX0 = 0, panY0 = 0, panStartL = 0, panStartT = 0;
  var frameEl = $("frame");
  function moveSplit(e) {
    var r = frameEl.getBoundingClientRect();
    var p = (e.clientX - r.left) / r.width;
    splitPos = Math.max(0.02, Math.min(0.98, p));
    setSplitLine(true); composeSplit();
  }
  frameEl.addEventListener("mousedown", function (e) {
    if (!baseReady) { return; }
    if (zoomOn) {
      panning = true; panX0 = e.clientX; panY0 = e.clientY;
      panStartL = frameEl.scrollLeft; panStartT = frameEl.scrollTop;
      frameEl.className = "frame zoom grabbing";
      return;
    }
    if (cmpMode === "split") { dragSplit = true; moveSplit(e); }
  });
  window.addEventListener("mousemove", function (e) {
    if (dragSplit) { moveSplit(e); return; }
    if (panning) {
      frameEl.scrollLeft = panStartL - (e.clientX - panX0);
      frameEl.scrollTop = panStartT - (e.clientY - panY0);
    }
  });
  window.addEventListener("mouseup", function () {
    dragSplit = false;
    if (panning) { panning = false; frameEl.className = "frame zoom"; }
  });

  $("btnToggle").addEventListener("click", toggleView);
  $("btnCalib").addEventListener("click", calibrate);
  $("btnVigCenter").addEventListener("click", function () {
    setRange("vigCenterX", 50); setRange("vigCenterY", 50);
    refreshLabels(); saveOpts(); scheduleRender();
    status("暗角已居中（50 / 50）");
  });
  $("btnPickIn").addEventListener("click", function () { pickFolder("in"); });
  $("btnPickOut").addEventListener("click", function () { pickFolder("out"); });
  $("btnBatch").addEventListener("click", batchStart);
  $("btnBatchSkip").addEventListener("click", function () {
    if (!batchRunning) { return; }
    call("flBatchSkip()", function (data) {
      if ($("batchNote") && data) { $("batchNote").textContent = "下一张将被跳过（已标记）"; }
    }, true);
  });
  $("btnBatchStop").addEventListener("click", function () {
    batchStop = true;
    call("flBatchCancel()", function (data) {
      finishBatch("已停止" + (data && data.stoppedAt ? "（处理到第 " + data.stoppedAt + " 张）" : ""));
    }, true);
  });
  function stepLut(delta) {
    var items = visible(), len = Math.min(items.length, CARD_MAX);
    if (!len) { return; }
    var cur = -1, i;
    if (selected) {
      for (i = 0; i < len; i++) { if (items[i].path === selected.path) { cur = i; break; } }
    }
    var next = (cur < 0) ? 0 : (cur + delta + len) % len;
    selectLut(items[next], false);
    var cards = $("lutList").getElementsByClassName("card");
    if (cards[next] && cards[next].scrollIntoView) {
      try { cards[next].scrollIntoView({ block: "nearest" }); } catch (e) {}
    }
  }
  var spaceHeld = false;
  document.addEventListener("keydown", function (e) {
    var tag = e.target && e.target.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") { return; }
    if (e.key === "o" || e.key === "O") { e.preventDefault(); toggleView(); }
    else if (e.key === " " && !spaceHeld) { e.preventDefault(); spaceHeld = true; showView("orig"); }   // 按住空格看原图
    else if (e.key === "f" || e.key === "F") { e.preventDefault(); setZoom(!zoomOn); }                  // F = 100% 细节
    else if (e.key === "c" || e.key === "C") { e.preventDefault(); if ($("btnVigCenter")) { $("btnVigCenter").click(); } }
    else if (e.key === "ArrowUp" || e.key === "ArrowLeft") { e.preventDefault(); stepLut(-1); }
    else if (e.key === "ArrowDown" || e.key === "ArrowRight") { e.preventDefault(); stepLut(1); }
  });
  document.addEventListener("keyup", function (e) {
    if (e.key === " " && spaceHeld) { spaceHeld = false; showView("film"); }
  });

  $("btnRefresh").addEventListener("click", function () { hostPrimed = false; loadLuts(true); });
  $("btnCurated").addEventListener("click", function () {
    curatedOn = !curatedOn;
    try { window.localStorage.setItem("fl.wb.curated", curatedOn ? "1" : "0"); } catch (e) { }
    $("btnCurated").className = "mini" + (curatedOn ? " solid" : "");
    $("lutCount").textContent = curatedOn
      ? ("精选 " + curatedLuts.length + " / 全部 " + allLuts.length)
      : (allLuts.length + " 支 · 全部");
    fillChips(); render(); updateDiag();
    status(curatedOn ? ("精选模式：只显示 " + curatedLuts.length + " 支有辨识度的") : ("全部模式：" + allLuts.length + " 支，LUT 文件一张没动"));
  });
  $("btnBase").addEventListener("click", function () { loadBaseline(true); });

  // ---------------- R8 S5：直接打开图片（普通图交给 PS / RAW 先静默解码成干净 TIFF） ----------------
  var OPEN_FILTERS = ["jpg", "jpeg", "png", "tif", "tiff", "psd", "webp", "arw", "dng", "cr2", "cr3", "nef", "raf", "orf", "rw2", "srf", "sr2"];
  var RAW_RE_UI = /\.(arw|dng|cr2|cr3|nef|raf|orf|rw2|srf|sr2)$/i;
  function baseName(p) { var s = String(p || "").replace(/\\/g, "/"); return s.substring(s.lastIndexOf("/") + 1); }
  function pickImageFile(cb) {
    // 首选 CEP 原生对话框（能拿到真实本地路径，中文目录也稳）
    try {
      if (window.cep && cep.fs && typeof cep.fs.showOpenDialog === "function") {
        var r = cep.fs.showOpenDialog(false, false, "打开图片（JPG / TIFF / RAW）", "", OPEN_FILTERS);
        if (r && r.err === 0 && r.data && r.data.length) { cb(r.data[0]); }
        else if (r && r.err === 0) { status("已取消打开"); }
        return;
      }
    } catch (eD) { }
    // 兜底：HTML file input（CEP 里 File 对象带 nativePath）
    var inp = document.createElement("input");
    inp.type = "file"; inp.style.display = "none";
    inp.addEventListener("change", function () {
      var f = inp.files && inp.files[0];
      var p = f && (f.nativePath || f.path);
      if (inp.parentNode) { inp.parentNode.removeChild(inp); }
      if (p) { cb(p); } else { status("拿不到本地路径：请用 CEP 原生对话框", "err"); }
    });
    document.body.appendChild(inp);
    inp.click();
  }
  function openImageFile(p) {
    if (!IN_CEP) { status("未运行在 PS 里：打开图片只在 PS 面板里可用", "err"); return; }
    var raw = RAW_RE_UI.test(p);
    var tgt = p;
    if (raw) {
      var pm = getPhotoMod && getPhotoMod();
      if (!pm || !pm.decodeRaw) { status("RAW 解码器不可用（fl_photo.js 未加载）", "err"); return; }
      status("RAW 静默解码中… " + baseName(p));
      try {
        var rr = pm.decodeRaw(p, {});
        tgt = rr && rr.path;
        status("RAW 已解码成干净 TIFF（" + Math.round((rr && rr.ms) || 0) + "ms）→ 交给 PS 打开", "ok");
      } catch (eR) {
        status("RAW 解码失败：" + String((eR && eR.message) || eR), "err");
        return;
      }
    }
    call("flOpenPath(" + JSON.stringify(tgt) + ")", function (data) {
      if (!data) { status("打开失败（详见上方提示）", "err"); return; }
      status("已打开 " + data.name + " · " + data.w + "×" + data.h + (data.raw ? "（RAW 文档）" : "") + "，正在刷新试印台…", "ok");
      baseReady = false;
      loadBaseline(true);
    });
  }
  if ($("btnOpenImg")) { $("btnOpenImg").addEventListener("click", function () { pickImageFile(openImageFile); }); }
  var _searchTimer = null;
  $("search").addEventListener("input", function () {
    if (_searchTimer) { clearTimeout(_searchTimer); }
    _searchTimer = setTimeout(function () { _searchTimer = null; fillChips(); render(); }, 90);
  });
  $("autoPreview").addEventListener("change", function () {
    autoPreview = $("autoPreview").checked; saveOpts();
  });
  $("bigPreview").addEventListener("change", saveOpts);
  $("grainMono").addEventListener("change", function () { saveOpts(); scheduleRender(); });

  $("brandChips").addEventListener("click", onChipClick);
  $("styleChips").addEventListener("click", onChipClick);
  $("famChips").addEventListener("click", onChipClick);
  $("sceneChips").addEventListener("click", onChipClick);
  (function initFilterFold() {
    var box = $("filterBox"), btn = $("btnFilterFold");
    if (!box || !btn) { return; }
    var folded = false;
    try { folded = (window.localStorage.getItem("fl.wb.filtFold") === "1"); } catch (e) {}
    var applyFold = function () {
      box.className = "filter-box" + (folded ? " folded" : "");
      btn.textContent = folded ? "展开筛选" : "收起筛选";
    };
    applyFold();
    btn.addEventListener("click", function () {
      folded = !folded;
      try { window.localStorage.setItem("fl.wb.filtFold", folded ? "1" : "0"); } catch (e) {}
      applyFold();
    });
  })();
  $("btnClearFilter").addEventListener("click", function () {
    filter = { brand: "all", style: "", fam: "", scene: "" };
    $("search").value = ""; qText = "";
    memSet(MEM.filt, filter);
    fillChips(); render(); status("筛选已清空");
  });
  $("btnThumbs").addEventListener("click", function () {
    queueBatch(visible(), THUMB_BATCH);
  });

  $("btnClose").addEventListener("click", function () {
    if (!batchRunning) { try { cleanTempDirs(0); } catch (eTC) { } }
    if (IN_CEP) { try { cs.closeExtension(); return; } catch (e) { } }
    window.close();
  });

  if (IN_CEP && window.__adobe_cep__ && window.__adobe_cep__.resizeContent) {
    try { window.__adobe_cep__.resizeContent(1280, 860); } catch (e) { }
  }

  window.addEventListener("beforeunload", function () {
    if (_saveTimer) { clearTimeout(_saveTimer); _saveTimer = null; saveOpts(); }
    if (!batchRunning) { try { cleanTempDirs(0); } catch (eTC2) { } }
  });

  // ---------------- 启动 ----------------
  try { purgeTestRecipes(); } catch (ePR) { }   // ★ R8 S3.3：先清 R7 测试配方残留，再刷列表
  restoreFilter(); bindExtraPicks(); restoreOpts(); bindDrop(); bindGrainPicks(); paintGrainPicks(); paintBwPicks(); paintSplitPresets(); paintPortraitTiers(); setToggleUI(); setZoom(false); setCmp("single"); stageNeutral();
  var bootTip = $("bootTip"); if (bootTip && bootTip.parentNode) { bootTip.parentNode.removeChild(bootTip); }
  updateHint();
  updateDiag();
  status("就绪 · 大暗房（菜单直开 · 前端实时预演）");
  // R6 缺陷 14：启动清超过 1 小时的大图 + 限制小样缓存上限，必须「延后 2 秒 + 异步」，
  // 绝不能在首屏同步扫盘（50MB×N 的目录一次 readdir+stat 足以卡住首绘）。
  setTimeout(function () {
    try { cleanTempDirs(3600000); pruneThumbCache(400); } catch (eTC) { }
  }, 2000);
  (window.requestAnimationFrame || function (f) { return setTimeout(f, 16); })(function () {
    loadLuts(false);
  });
})();

function offIdx(n, i, j, k) { return ((k * n + j) * n + i) * 3; }
