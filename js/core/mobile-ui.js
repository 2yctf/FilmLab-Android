/* =========================================================================
   FilmLab Mobile UI · R12-M1 · 初版高级感全适配
   声明式接口 window.FLMobileUI：
   setTheme / setLayout /
   registerStep / registerTab / setTabOrder
   —— 默认简略 5 步暗房引导；详细暗房从 ⚙ 设置按需开启。
   ========================================================================= */
(function (root) {
  "use strict";

  var STORE = "fl_mobile_ui_v1";
  var THEMES = {
    "silver-amber": { label: "银盐琥珀", swatch: "#D89B52", tokens: {} },
    "leica-cool": {
      label: "徕卡冷银",
      swatch: "#D93829",
      tokens: {
        bg: "#0D0F12", surface: "rgba(18,22,26,.90)", surface2: "rgba(24,30,35,.95)",
        ink: "#E2E6EC", muted: "#96A3AD", accent: "#D93829",
        accentSoft: "rgba(217,56,41,.15)", line: "rgba(226,230,236,.16)"
      }
    },
    "kodak-copper": {
      label: "柯达暖铜", swatch: "#E0A866",
      tokens: {
        bg: "#18130F", surface: "rgba(30,23,18,.90)", surface2: "rgba(39,30,23,.95)",
        ink: "#F2E7D7", muted: "#A99A87", accent: "#E0A866",
        accentSoft: "rgba(224,168,102,.16)", line: "rgba(242,231,215,.14)"
      }
    }  };
  var TOP14 = [
    "Portra 160", "Portra 400", "Fuji 400H_", "Fujii Velvia 50",
    "Kodak Tri X320", "VSCOX KG2 Kodak Gold 200", "Ilford HP5", "Kodak Portra 100t",
    "VSCO M4 Fade", "LateSunset", "Moonlight",
    "Fuji Classic Neg (经典负片)", "Fuji Classic Chrome (经典正片)", "CineStill 800T (灯光电影卷)"
  ];
  var FRAME5 = [
    { id: "none", label: "无框", glyph: "none" }, { id: "white", label: "白边", glyph: "white" },
    { id: "film135", label: "135", glyph: "g135" }, { id: "film120", label: "120", glyph: "g120" },
    { id: "polaroid", label: "拍立得", glyph: "polaroid" },
    { id: "cinewide", label: "电影宽幅", glyph: "cinewide" },
    { id: "minipolaroid", label: "Mini 拍立得", glyph: "minipolaroid" },
    { id: "museum", label: "美术馆卡纸", glyph: "museum" },
    { id: "darkroom", label: "暗房印样", glyph: "darkroom" }
  ];
  var COLORS = [
    { k: "ivory", label: "象牙白", sw: "#efe7d8" }, { k: "black", label: "曜石黑", sw: "#11100e" },
    { k: "orange", label: "复古橙红", sw: "#d45d2a" }, { k: "amber", label: "琥珀金", sw: "#d89b52" }
  ];
  var CAPS = [
    { k: "conc", label: "浓度", id: "ezLut", min: 0, max: 100, fmt: function (v) { return String(v); } },
    { k: "exp", label: "曝光", id: "ezExp", min: -20, max: 20, fmt: function (v) { return (Number(v) / 10).toFixed(1); } },
    { k: "grain", label: "颗粒", id: "ezGrain", min: 0, max: 100, fmt: function (v) { return String(v); } },
    { k: "hal", label: "红晕", id: "ezHal", min: 0, max: 100, fmt: function (v) { return String(v); } },
    { k: "fade", label: "褪色", id: "ezFade", min: 0, max: 100, fmt: function (v) { return String(v); } },
    { k: "vig", label: "暗角", id: "ezVig", min: 0, max: 100, fmt: function (v) { return String(v); } }
  ];
  function rangeScale(c) {
    var bipolar = c.min < 0;
    var marks = bipolar ? [0, 25, 50, 75, 100] : [0, 50, 100];
    return '<div class="flm-scale' + (bipolar ? "" : " rail-only") + '" aria-hidden="true">' + marks.map(function (pct) {
      var v = c.min + ((c.max - c.min) * pct / 100);
      var z = (bipolar && pct === 50) ? " zero" : "";
      return '<span class="flm-scale-tick' + z + '" style="left:' + pct + '%"><i></i><span>' + h(c.fmt(Math.round(v))) + '</span></span>';
    }).join("") + '</div>';
  }
  // R12-M5.3：Lightroom 风格底部模块。每个模块只把“当前一个参数”放进 96px 薄条里，
  // 其余参数做成上方横向胶囊，避免 6~8 条滑杆叠成厚抽屉。
  function sfmt(v) { var x = Number(v); return (x > 0 ? "+" : "") + (Math.abs(x) < 10 ? x : x); }
  var PRO = {
    light: [
      { k: "exp", label: "曝光", id: "exposure", min: -20, max: 20, fmt: function (v) { return (Number(v) / 10).toFixed(1); } },
      { k: "con", label: "对比", id: "contrast", min: -100, max: 100, fmt: sfmt },
      { k: "hi", label: "高光", id: "highlight", min: -100, max: 100, fmt: sfmt },
      { k: "sh", label: "阴影", id: "shadow", min: -100, max: 100, fmt: sfmt },
      { k: "wh", label: "白色阶", id: "white", min: -100, max: 100, fmt: sfmt },
      { k: "bk", label: "黑色阶", id: "black", min: -100, max: 100, fmt: sfmt }
    ],
    color: [
      { k: "temp", label: "色温", id: "temp", min: -100, max: 100, fmt: sfmt, grad: "temp" },
      { k: "tint", label: "色调", id: "tint", min: -100, max: 100, fmt: sfmt, grad: "tint" },
      { k: "sat", label: "饱和", id: "saturation", min: -100, max: 100, fmt: sfmt },
      { k: "vib", label: "自然饱和", id: "vibrance", min: -100, max: 100, fmt: sfmt },
      { k: "deh", label: "去朦胧", id: "dehaze", min: 0, max: 100, fmt: function (v) { return String(v); } }
    ],
    fx: [
      { k: "grain", label: "颗粒", id: "grain", min: 0, max: 100, fmt: function (v) { return String(v); } },
      { k: "hal", label: "光晕", id: "halation", min: 0, max: 100, fmt: function (v) { return String(v); } },
      { k: "fade", label: "褪色", id: "fade", min: 0, max: 100, fmt: function (v) { return String(v); } },
      { k: "leak", label: "漏光", id: "leak", min: 0, max: 100, fmt: function (v) { return String(v); } },
      { k: "dust", label: "划痕", id: "dust", min: 0, max: 100, fmt: function (v) { return String(v); } },
      { k: "vig", label: "暗角", id: "vignette", min: 0, max: 100, fmt: function (v) { return String(v); } },
      { k: "clarity", label: "清晰度", id: "clarity", min: -100, max: 100, fmt: sfmt }
    ],
    detail: [
      { k: "sha", label: "锐化量", id: "sharpAmt", min: 0, max: 100, fmt: function (v) { return String(v); } },
      { k: "shr", label: "锐化半径", id: "sharpRadius", min: 4, max: 60, fmt: function (v) { return (Number(v) / 10).toFixed(1); } },
      { k: "shm", label: "细节遮罩", id: "sharpMask", min: 0, max: 100, fmt: function (v) { return String(v); } },
      { k: "nrl", label: "明度降噪", id: "nrLuma", min: 0, max: 100, fmt: function (v) { return String(v); } },
      { k: "nrc", label: "色彩降噪", id: "nrChroma", min: 0, max: 100, fmt: function (v) { return String(v); } }
    ]
  };

  var el = {};
  var stageMain = null, stageHome = null, stageNext = null;
  var asideRight = null, asideHome = null, asideNext = null;
  var mounted = false, initialized = false, stepList = [], customTabs = [], tabOrder = [];
  var state = { step: 0, tab: null, cap: "conc", module: null, proCap: null, inlineSec: null, filter: "top", brand: "all", style: "all", detailed: false, saving: false, q: "", view: "strip", exportMode: "1440", geomTab: "crop", moreOpen: false };
  var DEFAULT_TOP = { camera: true, open: true, history: true, peek: true, reset: false };
  var config = { theme: "silver-amber", tokens: {}, hist: false, layout: { flow: "stepper", workspace: "drawer", hand: "right", density: "roomy", filmView: "strip", top: DEFAULT_TOP, barHeight: 44, radius: 14, blur: 18, gap: 10 },
    sheet: { dock: "bottom", h: 44, micro: false, folded: false, fx: 0.06, fy: 0.40, w: 0.88, lrHeight: 0 } };
  var frameTimer = null, toastTimer = null;
  var lastResultUrl = "", lastResultName = "", lastSavedUri = "";
  var gesture = null, lastTap = 0;

  function $(id) { return document.getElementById(id); }
  function h(s) { return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); }
  function n(v, d) { var x = Number(v); return isFinite(x) ? x : d; }
  function sheetCfg() {
    if (!config.sheet || typeof config.sheet !== "object") {
      config.sheet = { dock: "bottom", h: 44, micro: false, folded: false, fx: 0.06, fy: 0.40, w: 0.88 };
    }
    return config.sheet;
  }
  function nowDate() { var d = new Date(); return d.getFullYear() + "-" + ("0" + (d.getMonth() + 1)).slice(-2) + "-" + ("0" + d.getDate()).slice(-2); }
  function apiReady() { return !!(root.__fl && root.FLLutFrames); }
  root.FLHistOn = function () { return !!config.hist; };
  function isMobileViewport() {
    if (root.innerWidth <= 900) { return true; }
    return !!(root.matchMedia && root.matchMedia("(pointer: coarse)").matches && root.innerHeight > root.innerWidth && root.innerWidth <= 1180);
  }

  function loadConfig() {
    try {
      var c = JSON.parse(root.localStorage.getItem(STORE) || "{}");
      if (c && typeof c === "object") {
        if (c.theme && THEMES[c.theme]) { config.theme = c.theme; }
        if (c.tokens && typeof c.tokens === "object") { config.tokens = c.tokens; }
        config.hist = !!c.hist;
        if (c.layout && typeof c.layout === "object") {
          config.layout.flow = c.layout.flow === "tabs" ? "tabs" : "stepper";
          config.layout.workspace = c.layout.workspace === "immersive" ? "immersive" : "drawer";
          config.layout.hand = c.layout.hand === "left" ? "left" : "right";
          config.layout.density = c.layout.density === "compact" ? "compact" : "roomy";
          config.layout.filmView = c.layout.filmView === "grid" ? "grid" : "strip";
          if (c.layout.top && typeof c.layout.top === "object") {
            config.layout.top = Object.assign({}, DEFAULT_TOP, c.layout.top);
          }
          config.layout.barHeight = n(c.layout.barHeight, 44);
          config.layout.radius = n(c.layout.radius, 14);
          config.layout.blur = n(c.layout.blur, 18);
          config.layout.gap = n(c.layout.gap, 10);
        }
        if (Array.isArray(c.tabOrder)) { tabOrder = c.tabOrder.slice(); }
        if (c.sheet && typeof c.sheet === "object") {
          var sh = c.sheet;
          config.sheet.dock = (sh.dock === "top" || sh.dock === "float") ? sh.dock : "bottom";
          config.sheet.h = n(sh.h, 44);
          config.sheet.lrHeight = n(sh.lrHeight, 0);
          config.sheet.micro = !!sh.micro;
          config.sheet.folded = !!sh.folded;
          config.sheet.fx = n(sh.fx, 0.06);
          config.sheet.fy = n(sh.fy, 0.40);
          config.sheet.w = n(sh.w, 0.88);
        }
        state.detailed = !!c.detailed;
      }
    } catch (e) { }
    // M5.3：新底栏只做单行横滑，旧的 3D 网格/上浮停靠不再生效。
    state.view = "strip";
    config.layout.filmView = "strip";
    config.sheet.dock = "bottom";
    config.sheet.micro = false;
  }
  function saveConfig() {
    try {
      root.localStorage.setItem(STORE, JSON.stringify({ theme: config.theme, tokens: config.tokens, hist: !!config.hist, layout: config.layout, sheet: config.sheet, detailed: !!state.detailed, tabOrder: tabOrder }));
    } catch (e) { }
  }

  function toast(msg, ms) {
    if (!el.toast) { return; }
    el.toast.textContent = msg || "";
    el.toast.classList.add("on");
    if (toastTimer) { clearTimeout(toastTimer); }
    toastTimer = setTimeout(function () { el.toast.classList.remove("on"); }, ms || 1800);
  }
  function fire(id, type, value) {
    var e = $(id); if (!e) { return; }
    if (e.type === "checkbox") { e.checked = !!value; }
    else if (value !== undefined) { e.value = String(value); }
    e.dispatchEvent(new Event(type || "change", { bubbles: true }));
    setTimeout(syncQuick, 0);
  }
  function currentImg() { return root.__fl && root.__fl.img ? root.__fl.img() : null; }
  function activeName() {
    var a = root.__fl && root.__fl.activeLut ? root.__fl.activeLut() : null;
    return a && a.name ? a.name : "未选胶卷";
  }

  function createRoot() {
    if (el.root) { return; }
    var div = document.createElement("div");
    div.className = "flm-root";
    div.id = "flmRoot";
    div.dataset.theme = config.theme;
    div.innerHTML =
      '<header class="flm-top">' +
        '<div class="flm-brand"><b>FILMLAB</b></div>' +
        '<div class="flm-quick" id="flmQuick">' +
          '<button class="icon" id="flmOpen" data-quick="open" aria-label="换图 / 导入" title="从相册换图"><svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2" fill="none" stroke="currentColor" stroke-width="1.4"/><circle cx="8.2" cy="9.2" r="1.6" fill="currentColor"/><path d="M4 17l5.2-5.2 4.1 4.1 2.7-2.7L20 17" fill="none" stroke="currentColor" stroke-width="1.4"/></svg></button>' +
          '<button class="icon" id="flmUndo" data-quick="history" aria-label="撤销" title="撤销">↶</button>' +
          '<button class="icon" id="flmRedo" data-quick="history" aria-label="重做" title="重做">↷</button>' +
          '<button class="icon" id="flmPeek" data-quick="peek" aria-label="原图对比：按住看原图，轻点锁定" title="按住实时看原图 / 轻点锁定对比"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M2.5 12s3.4-6 9.5-6 9.5 6 9.5 6-3.4 6-9.5 6S2.5 12 2.5 12z" fill="none" stroke="currentColor" stroke-width="1.4"/><circle cx="12" cy="12" r="2.5" fill="none" stroke="currentColor" stroke-width="1.4"/></svg></button>' +
        '</div>' +
        '<button class="icon flm-top-export" id="flmTopExport" aria-label="导出保存" title="导出保存">↗</button>' +
        '<button class="icon flm-gear" id="flmGear" aria-label="设置">⚙</button>' +
      '</header>' +
      '<section class="flm-stage" id="flmStage">' +
        '<div class="flm-gesture-layer" id="flmGestureLayer">' +
          '<div class="flm-stage-host" id="flmStageHost"></div>' +
          '<canvas class="flm-stage-preview" id="flmStagePreview" aria-label="装裱预览"></canvas>' +
        '</div>' +
        '<button class="flm-film-pill" id="flmFilmPill" type="button" aria-label="当前胶卷，点击选卷"><span id="flmFilmPillName">未选胶卷</span><i>▾</i></button>' +
        '<div class="flm-hist" id="flmHist" aria-hidden="true"><canvas id="flmHistCv" width="132" height="46"></canvas><small id="flmHistClip">0% / 0%</small></div>' +
        '<div class="flm-queue-strip" id="flmQueueStrip"><button class="flm-queue-toggle" id="flmQueueToggle" type="button">底片 1/1 <i>▾</i></button><div class="flm-queue-list" id="flmQueueList"></div></div>' +
        '<div class="flm-recipe-bar" id="flmRecipeBar"><button type="button" id="flmCopyRecipe">复制当前配方</button><button type="button" id="flmPasteRecipe">粘贴到本张</button><button type="button" id="flmAllRecipe">全部套用</button><label><input type="checkbox" id="flmKeepGeom" checked>保留各图构图</label></div>' +
        '<div class="flm-empty" id="flmEmpty">' +
          '<div class="flm-empty-inner">' +
            '<div class="flm-home-hero">' +
              '<img src="./assets/samples/hq-portrait.jpg" alt="自然光人像试片" decoding="async">' +
              '<div class="flm-home-hero-copy"><em>FILMLAB · DARKROOM</em><h1>把照片洗成胶片</h1><p>先选一张照片，再挑一支胶卷。</p></div>' +
            '</div>' +
            '<div class="flm-home-actions">' +
              '<button class="primary flm-empty-main" id="flmEmptyImport" type="button"><svg class="flm-empty-icon" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><rect x="3" y="4.5" width="18" height="15" rx="2" fill="none" stroke="currentColor" stroke-width="1.4"/><circle cx="8.2" cy="9.4" r="1.6" fill="currentColor"/><path d="M4 17l5.2-5.2 4.1 4.1 2.7-2.7L20 17" fill="none" stroke="currentColor" stroke-width="1.4"/></svg><span>导入照片</span></button>' +
              '<button class="secondary" id="flmEmptyTrySample" type="button">用样片试试</button>' +
            '</div>' +
            '<div class="flm-empty-samples flm-home-samples" id="flmEmptySamples">' +
              '<div class="flm-home-samples-head"><b>试片</b><span>2400×1600 · 本机处理</span></div>' +
              '<div class="flm-home-sample-grid">' +
                [["snow","雪山高光"],["portrait","自然光人像"],["neon","雨夜霓虹"],["arch","强透视建筑"]].map(function (x) {
                  return '<button type="button" class="flm-home-sample" data-sample="' + x[0] + '"><img src="./assets/samples/thumb-' + x[0] + '.jpg" alt="' + x[1] + '" loading="lazy" decoding="async"><b>' + x[1] + '</b><em>' + x[0] + '</em></button>';
                }).join("") +
              '</div>' +
              '<div class="flm-home-samples-foot"><button type="button" id="flmEmptySampleAll">四张一起载入</button><span>也可逐张试</span></div>' +
            '</div>' +
            '<div class="flm-home-foot"><small>支持 JPG / PNG / WebP / DNG · 全程本机处理</small><button id="flmEmptySettings" type="button">外观设置</button></div>' +
          '</div>' +
        '</div>' +
        '<div class="flm-hold-tip">长按看原图 · 拖动平移 · 双指缩放 · 双击复位</div>' +
      '</section>' +
      '<section class="flm-sheet" id="flmSheet">' +
        '<button class="flm-drawer-handle" id="flmDrawerHandle" type="button" aria-label="拖动调整面板高度；轻点展开或收起"><span></span></button>' +
        '<div class="flm-sheet-tools" id="flmSheetTools" role="toolbar" aria-label="折叠">' +
          '<button type="button" id="flmSheetFold" title="收起为角落小胶囊看全屏原图" aria-label="折叠面板">▾</button>' +
        '</div>' +
        '<button class="flm-sheet-capsule" id="flmSheetCapsule" type="button" aria-label="展开暗房面板"><b>暗房</b><span>展开</span></button>' +
        '<span class="flm-sheet-resize" id="flmSheetResize" aria-hidden="true"></span>' +
        '<div class="flm-body" id="flmBody"></div>' +
        '<div class="flm-detail-inline" id="flmDetailInline"></div>' +
        '<nav class="flm-steps" id="flmSteps" aria-label="暗房工具"></nav>' +
        '<div class="flm-foot" style="display:none;"><button class="flm-confirm primary" id="flmConfirm">确认生成</button></div>' +
        '<div class="flm-immersive-tip" id="flmImmersiveTip">沉浸模式 · 点把手展开暗房</div>' +
      '</section>' +
      '<div class="flm-overlay" id="flmSettings"><div class="flm-sheet-lg" id="flmSettingsSheet">' +
        '<div class="flm-modal-head"><b>暗房设置</b><button class="icon ghost" id="flmSetClose" aria-label="关闭">✕</button></div>' +
        '<div class="flm-modal-body">' +
          '<div class="flm-set-group"><label>主题换肤 · 全屏实时生效</label><div class="flm-theme-row" id="flmThemes"></div></div>' +
          '<div class="flm-set-group"><label>工作区模式 · 改变结构</label><div class="flm-row" id="flmWorkspaceRow"><button class="ghost" data-workspace="drawer">经典抽屉</button><button class="ghost" data-workspace="immersive">极简沉浸</button></div></div>' +
          '<div class="flm-set-group"><label>单手握持 · 全界面左右镜像</label><div class="flm-row" id="flmHandRow"><button class="ghost" data-hand="left">左手</button><button class="ghost" data-hand="right">右手</button></div></div>' +
          '<div class="flm-set-group"><label>空间密度 · 真实拉开高度</label><div class="flm-row" id="flmDensityRow"><button class="ghost" data-density="compact">紧凑 32dvh</button><button class="ghost" data-density="roomy">舒展 48dvh</button></div></div>' +
          '<div class="flm-set-group"><label>胶片默认视图</label><div class="flm-row" id="flmViewRow"><button class="ghost" data-filmview="strip">横向胶卷带</button><button class="ghost" data-filmview="grid">3 列网格</button></div></div>' +
          '<div class="flm-set-group"><label>顶栏快捷键</label><div class="flm-check-grid" id="flmTopIconRow">' +
            '<label><input type="checkbox" data-topicon="open">换图</label>' +
            '<label><input type="checkbox" data-topicon="history">撤销重做</label>' +
            '<label><input type="checkbox" data-topicon="peek">原图对比</label>' +
          '</div></div>' +
          '<div class="flm-set-group"><div class="flm-switch"><span>详细暗房模式<small style="display:block;color:var(--flm-muted);font-size:10px;font-weight:400;">按需展开曲线 / HSL / 色轮</small></span><input id="flmSetDetailed" type="checkbox"></div></div>' +
          '<div class="flm-set-group"><div class="flm-switch"><span>舞台实时直方图 / 溢出警戒<small style="display:block;color:var(--flm-muted);font-size:10px;font-weight:400;">右上角轻薄 RGB + 亮度微窗，拖动滑杆时暂停统计</small></span><input id="flmSetHist" type="checkbox"></div></div>' +
          '<div class="flm-set-group"><label>恢复</label><div class="flm-row"><button class="ghost" id="flmSetReset">恢复默认设置</button></div></div>' +
          '<div class="flm-note" id="flmSetNote">全部设置写入本机 localStorage；切换立即作用于当前工作台。</div>' +
        '</div>' +
      '</div></div>' +
      '<div class="flm-overlay" id="flmPreset"><div class="flm-sheet-lg" id="flmPresetSheet">' +
        '<div class="flm-modal-head"><b>精选胶片 · 预设预览</b><button class="icon ghost" id="flmPresetClose" aria-label="关闭">✕</button></div>' +
        '<div class="flm-modal-body"><div class="flm-preset-grid" id="flmPresetGrid"></div><div class="flm-note">点击一卷即设为当前胶卷；导入底片后直接以该卷显影。</div></div>' +
      '</div></div>' +
      '<div class="flm-overlay" id="flmDetail"><div class="flm-sheet-lg" id="flmDetailSheet">' +
        '<div class="flm-modal-head"><b>详细暗房 · 按需展开</b><button class="icon ghost" id="flmDetailClose" aria-label="关闭">✕</button></div>' +
        '<div class="flm-modal-body flm-detail-body" id="flmDetailHost"></div>' +
      '</div></div>' +
      '<div class="flm-overlay" id="flmResult"><div class="flm-result-card">' +
        '<div class="flm-modal-head"><b id="flmResultTitle">成片已生成</b><button class="icon ghost" id="flmResultClose" aria-label="关闭">✕</button></div>' +
        '<div class="flm-result-body"><img id="flmResultImg" alt="成片预览"><div class="flm-result-tip" id="flmResultTip">长按图片保存到手机相册</div></div>' +
        '<div class="flm-result-actions"><button id="flmResultShare" class="primary" type="button">一键分享</button><button id="flmResultDl" type="button">下载到本机</button></div>' +
      '</div></div>' +
      '<div class="flm-toast" id="flmToast"></div>';
    document.body.appendChild(div);
    el.root = div;
    ["gear", "stage", "gestureLayer", "stageHost", "stagePreview", "filmChip", "modeChip", "steps", "body", "confirm", "open", "undo", "redo", "reset", "settings", "settingsSheet", "setClose", "themes", "setDetailed", "setHist", "setNote", "detail", "detailSheet", "detailClose", "detailHost", "result", "resultImg", "resultDl", "resultClose", "toast", "hist", "histCv", "histClip", "queueStrip", "queueList", "queueToggle", "recipeBar", "copyRecipe", "pasteRecipe", "allRecipe", "keepGeom"].forEach(function (k) {
      el[k] = $( "flm" + k.charAt(0).toUpperCase() + k.slice(1));
    });
    el.root = div;
    // 上述 id 映射里 stageHost 的 id 是 flmStageHost，补一次
    el.stageHost = $("flmStageHost");
    el.stage = $("flmStage");
    el.sheet = $("flmSheet");
    el.setReset = $("flmSetReset");
    el.setHist = $("flmSetHist");
    el.camera = $("flmCamera");
    el.empty = $("flmEmpty");
    el.emptyCamera = $("flmEmptyCamera");
    el.emptyImport = $("flmEmptyImport");
    el.drawerHandle = $("flmDrawerHandle");
    el.sheetTools = $("flmSheetTools");
    el.sheetFold = $("flmSheetFold");
    el.sheetCapsule = $("flmSheetCapsule");
    el.sheetResize = $("flmSheetResize");
    el.stageMain = $("stageMain");
    el.detailInline = $("flmDetailInline");
    el.topExport = $("flmTopExport");
    el.emptyNote = $("flmEmptyNote");
    el.resultShare = $("flmResultShare");
    el.resultTitle = $("flmResultTitle");
    el.resultTip = $("flmResultTip");
    el.holdTip = div.querySelector(".flm-hold-tip");
    el.filmPill = $("flmFilmPill");
    el.filmPillName = $("flmFilmPillName");
    el.peek = $("flmPeek");
    el.quick = $("flmQuick");
    el.emptyStudio = $("flmEmptyStudio");
    el.emptySettings = $("flmEmptySettings");
    el.emptySamples = $("flmEmptySamples");
    el.preset = $("flmPreset");
    el.presetGrid = $("flmPresetGrid");
    el.presetClose = $("flmPresetClose");
    el.immersiveTip = $("flmImmersiveTip");
  }

  function mount() {
    if (mounted || !isMobileViewport() || !root.__fl) { return; }
    stageMain = $("stageMain");
    if (!stageMain || !el.stageHost) { return; }
    stageHome = stageMain.parentNode;
    stageNext = stageMain.nextSibling;
    el.stageHost.appendChild(stageMain);
    document.body.classList.add("fl-mobile");
    mounted = true;
    setTimeout(function () {
      refreshMobileLayout();
      updateChrome();
    }, 80);
  }
  function unmount() {
    if (!mounted) { return; }
    closeDetail();
    if (stageHome && stageMain) { stageHome.insertBefore(stageMain, stageNext); }
    document.body.classList.remove("fl-mobile");
    mounted = false;
  }
  function switchViewport() {
    if (isMobileViewport()) { if (!mounted) { mount(); renderAll(); } }
    else { unmount(); }
  }
  function refreshMobileLayout() {
    if (!mounted) { return; }
    applyLayout();
    applySheetMode();
    syncStagePreview();
    // 步骤切换/抽屉高度变化后，按当前手势状态重算：zoom=1 强制归位居中，
    // 放大状态则重新钳制到新舞台边界，避免照片飘到右上角或被顶栏遮住。
    var t = stageTransform();
    if (t.z <= 1.001) { resetStageView(); }
    else { setStageView(t.x, t.y, t.z); }
    if (root.__fl && typeof root.__fl.draw === "function") {
      try { root.__fl.draw(); } catch (e) { }
    }
  }

  function stageTransform() {
    var w = gestureLayer();
    if (!w) { return { x: 0, y: 0, z: 1 }; }
    var m = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)\s*scale\(([-\d.]+)\)/.exec(w.style.transform || "");
    return m ? { x: Number(m[1]), y: Number(m[2]), z: Number(m[3]) } : { x: 0, y: 0, z: 1 };
  }

  function applyTheme() {
    if (!el.root) { return; }
    el.root.dataset.theme = config.theme === "custom" ? "custom" : config.theme;
    var t = config.tokens || {};
    var map = { bg: "--flm-bg", surface: "--flm-surface", surface2: "--flm-surface-2", ink: "--flm-ink", muted: "--flm-muted", accent: "--flm-accent", accentSoft: "--flm-accent-soft", line: "--flm-line", radius: "--flm-radius", blur: "--flm-blur", gap: "--flm-gap" };
    Object.keys(map).forEach(function (k) { el.root.style.removeProperty(map[k]); });
    if (config.theme === "leica-cool") {
      var cold = THEMES["leica-cool"].tokens;
      Object.keys(cold).forEach(function (k) { if (map[k]) { el.root.style.setProperty(map[k], cold[k]); } });
    } else if (config.theme === "kodak-copper") {
      var copper = THEMES["kodak-copper"].tokens;
      Object.keys(copper).forEach(function (k) { if (map[k]) { el.root.style.setProperty(map[k], copper[k]); } });
    } else if (config.theme === "custom") {
      Object.keys(t).forEach(function (k) {
        if (map[k] && t[k] != null) { el.root.style.setProperty(map[k], String(t[k])); }
      });
    }
    renderThemeButtons();
  }
  function applyLayout() {
    if (!el.root) { return; }
    var prevWorkspace = el.root.dataset.workspace;
    el.root.dataset.flow = config.layout.flow;
    el.root.dataset.workspace = config.layout.workspace;
    el.root.dataset.hand = config.layout.hand;
    el.root.dataset.density = config.layout.density;
    el.root.dataset.filmview = config.layout.filmView;
    el.root.style.setProperty("--flm-bar", Math.max(44, Math.min(64, n(config.layout.barHeight, 44))) + "px");
    el.root.style.setProperty("--flm-radius", Math.max(0, Math.min(28, n(config.layout.radius, 14))) + "px");
    el.root.style.setProperty("--flm-blur", Math.max(0, Math.min(32, n(config.layout.blur, 18))) + "px");
    el.root.style.setProperty("--flm-gap", Math.max(4, Math.min(18, n(config.layout.gap, 10))) + "px");
    // 只在切进沉浸模式那一刻放下抽屉；用户手动展开后不能被 refresh 立即折叠。
    if (config.layout.workspace === "immersive" && prevWorkspace !== "immersive") {
      el.root.dataset.drawer = "collapsed";
    } else if (config.layout.workspace !== "immersive") {
      delete el.root.dataset.drawer;
    }
    applyTopIcons();
    renderLayoutButtons();
  }
  function applyTopIcons() {
    if (!el.quick) { return; }
    Array.prototype.forEach.call(el.quick.querySelectorAll("[data-quick]"), function (b) {
      var group = b.dataset.quick;
      b.style.display = config.layout.top[group] === false ? "none" : "";
    });
    var any = Array.prototype.some.call(el.quick.querySelectorAll("[data-quick]"), function (b) {
      return b.style.display !== "none";
    });
    el.quick.style.display = any ? "" : "none";
  }
  function renderThemeButtons() {
    if (!el.themes) { return; }
    el.themes.innerHTML = Object.keys(THEMES).map(function (id) {
      return '<button class="' + (config.theme === id ? "on" : "") + '" data-theme="' + id + '"><i class="flm-theme-dot" style="background:' + THEMES[id].swatch + '"></i>' + h(THEMES[id].label) + '</button>';
    }).join("");
    Array.prototype.forEach.call(el.themes.querySelectorAll("button"), function (b) {
      b.onclick = function () { setTheme(b.dataset.theme); };
    });
  }
  function renderLayoutButtons() {
    if (!el.settings) { return; }
    Array.prototype.forEach.call(el.settings.querySelectorAll("[data-workspace]"), function (b) { b.classList.toggle("on", b.dataset.workspace === config.layout.workspace); });
    Array.prototype.forEach.call(el.settings.querySelectorAll("[data-hand]"), function (b) { b.classList.toggle("on", b.dataset.hand === config.layout.hand); });
    Array.prototype.forEach.call(el.settings.querySelectorAll("[data-density]"), function (b) { b.classList.toggle("on", b.dataset.density === config.layout.density); });
    Array.prototype.forEach.call(el.settings.querySelectorAll("[data-filmview]"), function (b) { b.classList.toggle("on", b.dataset.filmview === config.layout.filmView); });
    Array.prototype.forEach.call(el.settings.querySelectorAll("[data-topicon]"), function (c) { c.checked = config.layout.top[c.dataset.topicon] !== false; });
  }
  function setLayoutConfig(cfg) {
    if (!cfg || typeof cfg !== "object") { return false; }
    if (cfg.flow === "stepper" || cfg.flow === "tabs") { config.layout.flow = cfg.flow; }
    if (cfg.workspace === "drawer" || cfg.workspace === "immersive") { config.layout.workspace = cfg.workspace; }
    if (cfg.hand === "left" || cfg.hand === "right") { config.layout.hand = cfg.hand; }
    if (cfg.barHeight != null) { config.layout.barHeight = Math.max(44, Math.min(64, n(cfg.barHeight, 44))); }
    if (cfg.density === "compact" || cfg.density === "roomy") { config.layout.density = cfg.density; }
    if (cfg.filmView === "strip" || cfg.filmView === "grid") { config.layout.filmView = cfg.filmView; state.view = cfg.filmView; }
    if (cfg.top && typeof cfg.top === "object") { config.layout.top = Object.assign({}, config.layout.top, cfg.top); }
    if (cfg.radius != null) { config.layout.radius = n(cfg.radius, 14); }
    if (cfg.blur != null) { config.layout.blur = n(cfg.blur, 18); }
    if (cfg.gap != null) { config.layout.gap = n(cfg.gap, 10); }
    applyLayout(); saveConfig();
    if (mounted) { renderCurrent(); applySheetMode(); refreshMobileLayout(); }
    return true;
  }

  function historyInfo() {
    try {
      if (root.__fl && root.__fl.historyState) { return root.__fl.historyState(); }
    } catch (e) { }
    var u = $("btnUndo"), r = $("btnRedo");
    return { canUndo: !!(u && !u.disabled), canRedo: !!(r && !r.disabled) };
  }
  function syncQuick() {
    var st = historyInfo();
    if (el.undo) { el.undo.disabled = !st.canUndo; }
    if (el.redo) { el.redo.disabled = !st.canRedo; }
    if (el.open) { el.open.disabled = !$("inpImg"); }
    if (el.topExport) { el.topExport.disabled = !currentImg(); }
    if (el.camera) { el.camera.disabled = !root.FLMobileBridge || typeof root.FLMobileBridge.openCamera !== "function"; }
  }
  function syncEmpty() {
    if (!el.empty) { return; }
    var has = !!currentImg();
    el.empty.classList.toggle("hide", has);
    if (el.root) { el.root.classList.toggle("no-image", !has); }
    if (el.sheet) { el.sheet.classList.toggle("is-hidden", !has); }
    if (el.holdTip) { el.holdTip.style.display = has ? "" : "none"; }
    if (el.immersiveTip) {
      el.immersiveTip.style.display = (has && config.layout.workspace === "immersive" && el.root.dataset.drawer === "collapsed") ? "block" : "none";
    }
  }
  function applySheetMode() {
    if (!el.root) { return; }
    // M5.3：不再有 30/44/58dvh 三段“叠罗汉”；底部只保留一条固定薄栏 + 一条 96px 调节条。
    el.root.dataset.sheet = "normal";
    el.sheet.classList.remove("grid-mode");
    el.sheet.classList.toggle("preset-shelf", !state.module && !state.tab && state.step === 1);
    el.root.classList.remove("sheet-grid");
    el.root.dataset.lrModule = state.module || (state.inlineSec ? "inline" : "core");
    el.root.dataset.inlineDetail = state.inlineSec ? "1" : "0";
    applySheetStyle();
    syncEmpty();
  }

  function defaultSheetHeight() {
    if (state.inlineSec) { return state.inlineSec === "secCurve" ? 396 : (state.inlineSec === "secGrade" ? 280 : 238); }
    if (state.module) { return state.module === "geometry" ? 360 : (state.module === "ai" ? 420 : (state.module === "collage" ? 460 : (state.module === "fx" ? 286 : (state.module === "color" ? 214 : 178)))); }
    if (state.step === 3 && state.detailed) { return 390; } // 详细装裱：相框 + 日期 + 文字/字体整行
    if (state.step === 1) { return 224; }  // 预设：提示头 46 + 精选实拍横滑缩略图带
    if (state.step === 2) { return 220; }   // 调色：当前参数优先，6 个薄胶囊仍完整可点
    if (state.step === 4) { return 286; }   // 导出：选项 + 生成成片 + 批量 / flpack
    return 166;                               // 装裱
  }
  function cfgHeightPx() {
    var H = root.innerHeight || 800;
    var sh = sheetCfg();
    if (sh.folded) { return 56; }
    if (sh.micro) { return 64; }
    var want = n(sh.lrHeight, 0) > 0 ? n(sh.lrHeight, 0) : defaultSheetHeight();
    var cap = H * 0.40;
    if (state.module === "ai") { cap = H * 0.50; }
    else if (state.module === "collage") { cap = H * 0.52; }
    else if (state.module === "geometry" || state.module === "fx") { cap = H * (state.module === "fx" ? 0.52 : 0.43); }
    else if (state.step === 3 && state.detailed) { cap = H * 0.55; }
    else if (state.inlineSec === "secCurve") { cap = H * 0.48; }
    var px = Math.max(56, Math.min(Math.round(cap), Math.round(want)));
    // 曲线画板 200px + 返回条/标题/四通道工具条，低于 396px 必被底栏截断。
    if (state.inlineSec === "secCurve") { px = Math.max(396, px); }
    // 旧版把「调色」存成 150px，M8 的当前参数尺 + 6 个参数入口在 150px 下会被底栏切掉。
    if (state.step === 2 && !state.module && !state.inlineSec) { px = Math.max(220, px); }
    return px;
  }
  function applySheetStyle() {
    if (!el.root || !el.sheet) { return; }
    var sh = sheetCfg();
    // 只允许底停靠；老的 top/float 配置在 loadConfig 里已被强制回收。
    el.root.dataset.sheetDock = "bottom";
    el.root.dataset.sheetCollapsed = sh.folded ? "1" : "0";
    el.root.dataset.sheetMicro = "0";
    el.root.style.setProperty("--flm-sheet-h", cfgHeightPx() + "px");
    el.sheet.style.height = "";
    el.sheet.style.left = "";
    el.sheet.style.top = "";
    el.sheet.style.width = "";
  }

  function clampSheet(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function snapSheetHeight(px) {
    var H = root.innerHeight || 800;
    var opts = [64, 150, 196, 238];
    var best = opts[0], gap = 1e9;
    opts.forEach(function (o) { var d = Math.abs(o - px); if (d < gap) { gap = d; best = o; } });
    config.sheet.micro = best <= 64;
    config.sheet.folded = false;
    config.sheet.lrHeight = best;
    saveConfig();
    applySheetStyle();
    refreshMobileLayout();
    return best;
  }
  function setSheetDock(mode) {
    // M5.3 已取消顶/浮停靠；保留函数只是让旧设置按钮不报错。
    config.sheet.dock = "bottom";
    config.sheet.micro = false;
    config.sheet.folded = false;
    config.sheet.lrHeight = 0;
    saveConfig();
    applySheetStyle();
    refreshMobileLayout();
  }
  function toggleSheetCollapsed() {
    config.sheet.folded = !config.sheet.folded;
    saveConfig();
    applySheetStyle();
    refreshMobileLayout();
  }

  function bindSheetGestures() {
    if (!el.drawerHandle || !el.sheet) { return; }
    var drag = null;
    function down(ev) {
      if (ev.button != null && ev.button !== 0) { return; }
      var h = el.sheet.getBoundingClientRect();
      drag = { id: ev.pointerId, y: ev.clientY, x: ev.clientX, h: h.height,
        left: h.left, top: h.top, moved: false, float: config.sheet.dock === "float" };
      try { el.drawerHandle.setPointerCapture(ev.pointerId); } catch (e) { }
      el.sheet.style.transition = "none";
      ev.preventDefault();
    }
    function move(ev) {
      if (!drag || drag.id !== ev.pointerId) { return; }
      var dy = ev.clientY - drag.y, dx = ev.clientX - drag.x;
      if (Math.abs(dy) + Math.abs(dx) > 5) { drag.moved = true; }
      if (!drag.moved) { return; }
      if (!drag.float && state.step === 1 && !state.module && el.sheet.classList.contains("preset-shelf") && dy < -42 && Math.abs(dy) > Math.abs(dx) * 1.35) {
        var id0 = drag.id; drag = null;
        el.sheet.style.transition = "";
        try { el.drawerHandle.releasePointerCapture(id0); } catch (e) { }
        openFilmLibrary();
        toast("展开全部胶卷", 1200);
        return;
      }
      var H = root.innerHeight || 800;
      if (drag.float) {
        var nx = clampSheet(drag.left + dx, 6, Math.max(6, root.innerWidth - el.sheet.offsetWidth - 6));
        var ny = clampSheet(drag.top + dy, 52, Math.max(52, H - el.sheet.offsetHeight - 12));
        config.sheet.fx = nx / root.innerWidth;
        config.sheet.fy = ny / H;
        el.sheet.style.left = nx + "px";
        el.sheet.style.top = ny + "px";
        return;
      }
      var topDock = config.sheet.dock === "top";
      var nh = topDock ? drag.h + dy : drag.h - dy;
      nh = clampSheet(nh, 60, H * 0.74);
      drag.nh = Math.round(nh);
      el.root.style.setProperty("--flm-sheet-h", Math.round(nh) + "px");
      el.sheet.style.height = Math.round(nh) + "px";
    }
    function up(ev) {
      if (!drag || drag.id !== ev.pointerId) { return; }
      var wasMoved = drag.moved;
      var lastH = drag.nh || el.sheet.getBoundingClientRect().height;
      drag = null;
      el.sheet.style.transition = "";
      try { el.drawerHandle.releasePointerCapture(ev.pointerId); } catch (e) { }
      if (!wasMoved) { toggleSheetCollapsed(); return; }
      if (config.sheet.dock === "float") {
        saveConfig();
      } else {
        snapSheetHeight(lastH);
      }
    }
    el.drawerHandle.addEventListener("pointerdown", down);
    el.drawerHandle.addEventListener("pointermove", move);
    el.drawerHandle.addEventListener("pointerup", up);
    el.drawerHandle.addEventListener("pointercancel", up);

    if (el.sheetResize) {
      var rz = null;
      el.sheetResize.addEventListener("pointerdown", function (ev) {
        if (config.sheet.dock !== "float") { return; }
        rz = { id: ev.pointerId, x: ev.clientX, y: ev.clientY,
          w: el.sheet.offsetWidth, h: el.sheet.offsetHeight, left: el.sheet.offsetLeft, top: el.sheet.offsetTop };
        try { el.sheetResize.setPointerCapture(ev.pointerId); } catch (e) { }
        ev.preventDefault(); ev.stopPropagation();
      });
      el.sheetResize.addEventListener("pointermove", function (ev) {
        if (!rz || rz.id !== ev.pointerId) { return; }
        var w = clampSheet(rz.w + (ev.clientX - rz.x), root.innerWidth * 0.62, root.innerWidth - rz.left - 6);
        var h = clampSheet(rz.h + (ev.clientY - rz.y), 64, root.innerHeight - rz.top - 12);
        el.sheet.style.width = Math.round(w) + "px";
        el.root.style.setProperty("--flm-sheet-h", Math.round(h) + "px");
        config.sheet.w = w / root.innerWidth;
        config.sheet.h = (h / root.innerHeight) * 100;
        ev.preventDefault();
      });
      el.sheetResize.addEventListener("pointerup", function (ev) {
        if (!rz || rz.id !== ev.pointerId) { return; }
        rz = null; saveConfig(); applySheetStyle();
      });
    }
  }

  function toggleDrawer() {
    if (!el.root || !currentImg()) { return; }
    if (el.root.dataset.drawer === "collapsed") { delete el.root.dataset.drawer; }
    else { el.root.dataset.drawer = "collapsed"; }
    if (el.immersiveTip) {
      el.immersiveTip.style.display = (config.layout.workspace === "immersive" && el.root.dataset.drawer === "collapsed") ? "block" : "none";
    }
    refreshMobileLayout();
  }
  function updateChrome() {
    if (!el.root) { return; }
    if (el.filmPillName) { el.filmPillName.textContent = activeName(); }
    if (el.filmPill) {
      var hasFilm = activeName() !== "未选胶卷";
      var presetShelfOpen = !state.module && !state.tab && state.step === 1 && !config.sheet.folded;
      el.filmPill.style.display = (hasFilm && !config.sheet.folded && !presetShelfOpen) ? "inline-flex" : "none";
    }
    if (el.setDetailed) { el.setDetailed.checked = !!state.detailed; }
    if (el.setHist) { el.setHist.checked = !!config.hist; }
    syncQuick();
    syncEmpty();
    updateFoot();
  }
  function pickImage() {
    var bridge = root.FLMobileBridge;
    if (bridge && typeof bridge.pickImage === "function") {
      try {
        var r = bridge.pickImage();
        if (bridgeAccepted(r)) { return true; }
      } catch (e) { }
    }
    var f = $("inpImg");
    if (!f) { toast("当前页面没有导入入口", 1600); return false; }
    try { f.value = ""; f.click(); return true; }
    catch (e2) { toast("系统没有可用的相册选择器", 1800); return false; }
  }
  function openCamera() {
    var bridge = root.FLMobileBridge;
    if (!bridge || typeof bridge.openCamera !== "function") {
      toast("胶片相机只在 Android 壳内可用", 2000);
      return false;
    }
    try {
      var payload = root.__fl && root.__fl.cameraPayload ? root.__fl.cameraPayload() : "{}";
      var r = bridge.openCamera(payload);
      if (!bridgeAccepted(r)) { toast("相机没有启动，检查 CAMERA 权限", 2200); return false; }
      return true;
    } catch (e) {
      toast("相机启动失败", 1800);
      return false;
    }
  }

  // ---------------- 步骤 / 页签 ----------------
  function builtInSteps() {
    return [
      { id: "step1", no: 1, short: "预设", title: "精选胶卷 · 上滑展开", render: renderStep1 },
      { id: "step2", no: 2, short: "预设", title: "精选胶卷 · 上滑展开", render: renderStep1 },
      { id: "step3", no: 3, short: "显影", title: "轻显影微调", render: renderStep3 },
      { id: "step4", no: 4, short: "装裱", title: "装裱 & 署名", render: renderStep4 },
      { id: "step5", no: 5, short: "出片", title: "出片保存", render: renderStep5 }
    ];
  }
  function allSteps() { return stepList.length ? stepList : builtInSteps(); }
  function toolDefs() {
    if (!state.detailed) {
      return [
        { key: "preset", label: "预设", glyph: "▦", step: 1, title: "精选胶卷 · 上滑展开全部" },
        { key: "adjust", label: "调色", glyph: "◐", step: 2, title: "6 个胶片核心参数" },
        { key: "geom", label: "构图", glyph: "⌗", module: "geometry", title: "裁剪 / 拉直 / 透视 / 翻转" },
        { key: "frame", label: "装裱", glyph: "▣", step: 3, title: "相框 / 日期 / 文字" },
        { key: "export", label: "导出", glyph: "↗", step: 4, title: "高清或原图出片" }
      ];
    }
    return [
      { key: "preset", label: "预设", glyph: "▦", step: 1, title: "精选胶卷 · 上滑展开全部" },
      { key: "adjust", label: "调色", glyph: "◐", step: 2, title: "6 个胶片核心参数" },
      { key: "geom", label: "构图", glyph: "⌗", module: "geometry", title: "裁剪 / 拉直 / 透视 / 翻转" },
      { key: "light", label: "光效", glyph: "☀", module: "light", title: "曝光 / 对比 / 高光 / 阴影 / 黑白阶" },
      { key: "fx", label: "效果", glyph: "✦", module: "fx", title: "颗粒 / 红晕 / 褪色 / 漏光 / 划痕 / 暗角 / 清晰" }
    ];
  }
  function moreToolDefs() {
    return [
      { key: "color", label: "颜色", glyph: "◒", module: "color", title: "色温 / 色调 / 饱和 / HSL / 色轮" },
      { key: "curve", label: "曲线", glyph: "∿", module: "curve", title: "内嵌曲线，不遮大图" },
      { key: "detail", label: "细节", glyph: "⌕", module: "detail", title: "锐化 / 降噪" },
      { key: "ai", label: "AI 暗房", glyph: "◎", module: "ai", title: "离线人像精修 / 智能蒙版" },
      { key: "collage", label: "拼图", glyph: "▤", module: "collage", title: "2–4 图电影拼版工坊" },
      { key: "frame", label: "装裱", glyph: "▣", step: 3, title: "相框 / 日期 / 文字 / 离线字体" },
      { key: "export", label: "导出", glyph: "↗", step: 4, title: "高清或原图出片" }
    ];
  }
  function toolActive(t) {
    if (t.module) { return state.module === t.module; }
    return !state.module && state.step === t.step;
  }
  function moreActive() {
    var list = moreToolDefs();
    for (var i = 0; i < list.length; i++) { if (toolActive(list[i])) { return true; } }
    return false;
  }
  function renderStepper() {
    if (!el.steps) { return; }
    var tools = toolDefs();
    var oldMenu = $("flmMoreMenu"); if (oldMenu && oldMenu.parentNode) { oldMenu.parentNode.removeChild(oldMenu); }
    function btn(t, more) {
      var attr = t.lib ? ' data-lib="1"' : (t.module ? ' data-module="' + t.module + '"' : ' data-step="' + t.step + '"');
      return '<button class="flm-step' + (toolActive(t) ? " on" : "") + (more ? " flm-step-more" : "") + '"' + attr + ' title="' + h(t.title || t.label) + '"><i>' + t.glyph + '</i><span>' + h(t.label) + '</span></button>';
    }
    el.steps.innerHTML = tools.map(function (t) { return btn(t, false); }).join("") +
      (state.detailed ? '<button class="flm-step flm-more-toggle' + (moreActive() && !state.moreOpen ? " on" : "") + '" id="flmMoreToggle" title="更多专业工具"><i>⋯</i><span>更多</span></button>' : "");
    Array.prototype.forEach.call(el.steps.querySelectorAll("[data-lib]"), function (b) {
      b.onclick = function () { state.moreOpen = false; openFilmLibrary(); };
    });
    Array.prototype.forEach.call(el.steps.querySelectorAll("[data-step]"), function (b) {
      b.onclick = function () { state.moreOpen = false; goStep(Number(b.dataset.step)); };
    });
    Array.prototype.forEach.call(el.steps.querySelectorAll("[data-module]"), function (b) {
      b.onclick = function () { state.moreOpen = false; openModule(b.dataset.module); };
    });
    var tog = $("flmMoreToggle");
    if (tog) { tog.onclick = function () { state.moreOpen = !state.moreOpen; renderStepper(); }; }
    if (state.moreOpen && state.detailed && el.sheet) {
      var menu = document.createElement("div");
      menu.id = "flmMoreMenu"; menu.className = "flm-more-menu";
      menu.innerHTML = moreToolDefs().map(function (t) { return btn(t, true); }).join("");
      (el.sheet).appendChild(menu);
      Array.prototype.forEach.call(menu.querySelectorAll("[data-step]"), function (b) {
        b.onclick = function () { state.moreOpen = false; goStep(Number(b.dataset.step)); };
      });
      Array.prototype.forEach.call(menu.querySelectorAll("[data-module]"), function (b) {
        b.onclick = function () { state.moreOpen = false; openModule(b.dataset.module); };
      });
      Array.prototype.forEach.call(menu.querySelectorAll("[data-lib]"), function (b) {
        b.onclick = function () { state.moreOpen = false; openFilmLibrary(); };
      });
    }
  }
  function renderAll() {
    renderStepper(); renderCurrent(); updateChrome();
  }
  function renderCurrent() {
    if (!el.body) { return; }
    if (state.filmObs && (state.tab || state.step !== 1)) {
      try { state.filmObs.disconnect(); } catch (e) { }
      state.filmObs = null;
    }
    if (el.sheet) { el.sheet.classList.remove("grid-mode"); }
    if (el.root) { el.root.classList.remove("sheet-grid", "sheet-text"); }
    if (state.module && state.module !== "curve") { closeDetail(); }
    el.body.innerHTML = "";
    el.body.scrollTop = 0;
    el.body.dataset.panel = state.module || (state.tab ? "tab" : ["start", "preset", "adjust", "frame", "export"][state.step] || "start");
    var steps = allSteps();
    var step = state.tab ? null : steps[state.step];
    if (state.module) {
      renderModule(el.body, state.module);
    } else if (state.tab) {
      var tab = customTabs.filter(function (t) { return t.id === state.tab; })[0];
      if (tab && typeof tab.render === "function") { tab.render(el.body, API); }
      else { el.body.innerHTML = '<div class="flm-note">自定义页面 ' + h(state.tab) + ' 暂无渲染函数。</div>'; }
    } else if (step) {
      if (typeof step.render === "function") { step.render(el.body, API); }
      else { el.body.innerHTML = '<div class="flm-note">自定义步骤 ' + h(step.id) + ' 暂无渲染函数。</div>'; }
    }
    updateFoot();
    renderStepper();
    updateChrome();
    applySheetMode();
    syncStagePreview();
    updateQueueStrip();
  }
  function updateFoot() {
    if (!el.confirm) { return; }
    el.confirm.disabled = !currentImg() || !!state.saving;
    el.confirm.textContent = state.saving ? "生成中…" : "确认生成";
  }
  function unfoldSheet() {
    if (!config.sheet.folded) { return; }
    config.sheet.folded = false;
    saveConfig();
    applySheetStyle();
    updateChrome();
  }
  function foldSheet() {
    removeCropOverlay();
    closeDetail();
    if (!config.sheet.folded) { toggleSheetCollapsed(); }
    updateChrome();
  }
  function goStep(i) {
    var steps = allSteps();
    var same = !state.module && !state.tab && state.step === (Math.max(0, Math.min(steps.length - 1, Number(i) || 0)));
    if (same) {
      if (config.sheet.folded) { unfoldSheet(); }
      else { foldSheet(); }
      return;
    }
    unfoldSheet();
    state.tab = null;
    state.module = null;
    removeCropOverlay();
    closeDetail();
    config.sheet.lrHeight = 0;
    state.step = Math.max(0, Math.min(steps.length - 1, Number(i) || 0));
    renderCurrent();
    syncStagePreview();
    if (state.step === 4) { setTimeout(refreshSavePreview, 80); }
  }
  function openModule(key) {
    if (key !== "geometry" && !state.detailed) { toast("先在 ⚙ 设置里开启「详细暗房模式」", 2200); openSettings(); return; }
    if (key !== "geometry" && key !== "ai" && key !== "collage" && !PRO[key] && key !== "curve") { return; }
    if (state.module === key && !state.tab) {
      if (config.sheet.folded) { unfoldSheet(); }
      else { foldSheet(); }
      return;
    }
    unfoldSheet();
    state.tab = null;
    state.module = key;
    removeCropOverlay();
    config.sheet.lrHeight = 0;
    state.proCap = key === "geometry" ? null : (key === "curve" ? null : (PRO[key] ? (state.proCap || PRO[key][0].k) : null));
    if (!PRO[key]) { state.proCap = null; }
    renderCurrent();
    syncStagePreview();
  }

  // ---------------- Lightroom 式薄条模块 ----------------
  function renderGeometryModule(body) {
    var g = (root.__fl && root.__fl.geometry()) || { ratio: "orig", straight: 0, perspV: 0, perspH: 0, rotate90: 0 };
    var tab = state.geomTab === "persp" ? "persp" : "crop";
    var ratios = [["orig", "原比例"], ["free", "自由"], ["1:1", "1:1"], ["3:2", "3:2"], ["4:3", "4:3"], ["4:5", "4:5"], ["16:9", "16:9"]];
    var head = '<div class="flm-geom-head"><b>构图</b><small id="flmGeomStat">' + (g.ratio || "orig") + ' · ' + n(g.straight, 0).toFixed(1) + '° · V' + n(g.perspV, 0) + ' H' + n(g.perspH, 0) + '</small></div>' +
      '<div class="flm-geom-tabs"><button type="button" data-gtab="crop"' + (tab === "crop" ? ' class="on"' : '') + '>比例裁切</button>' +
      '<button type="button" data-gtab="persp"' + (tab === "persp" ? ' class="on"' : '') + '>拉直与透视</button></div>';
    if (tab === "crop") {
      body.innerHTML = head +
        '<div class="flm-geom-ratios">' + ratios.map(function (r) {
          return '<button type="button" class="flm-geom-ratio' + (g.ratio === r[0] ? " on" : "") + '" data-ratio="' + r[0] + '">' + r[1] + '</button>';
        }).join("") + '<button type="button" class="flm-geom-swap" id="flmGeomSwap" title="横竖互换">⇄ 横竖</button></div>' +
        '<div class="flm-geom-crop-hint">拖动四角／四边贴边裁切；松手才写入构图。角线为三分构图辅助线。</div>' +
        '<div class="flm-geom-btns"><button type="button" data-gact="reset" class="danger">重置构图</button>' +
        '<button type="button" data-gact="fit">裁切框贴齐画面</button></div>';
    } else {
      body.innerHTML = head +
        '<div class="flm-geom-row"><label>拉直 <b id="flmStraightVal">' + n(g.straight, 0).toFixed(1) + '°</b></label>' +
          '<input type="range" id="flmStraight" min="-45" max="45" step="0.1" value="' + n(g.straight, 0) + '"></div>' +
        '<div class="flm-geom-row"><label>垂直透视 <b id="flmPvVal">' + n(g.perspV, 0) + '</b></label>' +
          '<input type="range" id="flmPv" min="-45" max="45" step="1" value="' + n(g.perspV, 0) + '"></div>' +
        '<div class="flm-geom-row"><label>水平透视 <b id="flmPhVal">' + n(g.perspH, 0) + '</b></label>' +
          '<input type="range" id="flmPh" min="-45" max="45" step="1" value="' + n(g.perspH, 0) + '"></div>' +
        '<div class="flm-geom-btns four">' +
          '<button type="button" data-gact="rotL">⟲ 90°</button><button type="button" data-gact="rotR">⟳ 90°</button>' +
          '<button type="button" data-gact="flipH">⇄ 翻转</button><button type="button" data-gact="flipV">⇅ 翻转</button></div>' +
        '<div class="flm-geom-foot"><button type="button" data-gact="reset" class="danger">重置构图</button>' +
          '<span class="flm-geom-tip">0.1° 微调；垂直/水平透视独立可调</span></div>';
    }
    Array.prototype.forEach.call(body.querySelectorAll("[data-gtab]"), function (b) {
      b.onclick = function () {
        state.geomTab = b.dataset.gtab;
        renderCurrent();
      };
    });
    if (tab === "crop") {
      Array.prototype.forEach.call(body.querySelectorAll("[data-ratio]"), function (b) {
        b.onclick = function () {
          root.__fl.setGeometry({ ratio: b.dataset.ratio });
          Array.prototype.forEach.call(body.querySelectorAll("[data-ratio]"), function (x) { x.classList.toggle("on", x === b); });
          var st = $("flmGeomStat"); if (st) { st.textContent = b.dataset.ratio + " · " + n((root.__fl.geometry() || {}).straight, 0).toFixed(1) + "°"; }
        };
      });
      var sw = $("flmGeomSwap"); if (sw) { sw.onclick = function () {
        var map = { "3:2": "2:3", "2:3": "3:2", "4:3": "3:4", "3:4": "4:3", "4:5": "5:4", "5:4": "4:5", "16:9": "9:16", "9:16": "16:9" };
        var cur = (root.__fl.geometry() || {}).ratio;
        root.__fl.setGeometry({ ratio: map[cur] || cur });
        renderCurrent();
      }; }
      installCropOverlay();
    } else {
      function bindRange(id, key, outId, suffix) {
        var r = $(id); if (!r) { return; }
        r.oninput = function () {
          var p = {}; p[key] = Number(r.value);
          root.__fl.setGeometry(p);
          var o = $(outId); if (o) { o.textContent = Number(r.value).toFixed(suffix ? 1 : 0) + (suffix || ""); }
          var st = $("flmGeomStat"), gg = root.__fl.geometry() || {};
          if (st) { st.textContent = (gg.ratio || "orig") + " · " + n(gg.straight, 0).toFixed(1) + "° · V" + n(gg.perspV, 0) + " H" + n(gg.perspH, 0); }
        };
      }
      bindRange("flmStraight", "straight", "flmStraightVal", "°");
      bindRange("flmPv", "perspV", "flmPvVal", "");
      bindRange("flmPh", "perspH", "flmPhVal", "");
      removeCropOverlay();
    }
    Array.prototype.forEach.call(body.querySelectorAll("[data-gact]"), function (b) {
      b.onclick = function () {
        var cur = root.__fl.geometry() || {};
        var act = b.dataset.gact;
        if (act === "rotL") { root.__fl.setGeometry({ rotate90: (cur.rotate90 || 0) + 1 }); }
        else if (act === "rotR") { root.__fl.setGeometry({ rotate90: (cur.rotate90 || 0) + 3 }); }
        else if (act === "flipH") { root.__fl.setGeometry({ flipH: !cur.flipH }); }
        else if (act === "flipV") { root.__fl.setGeometry({ flipV: !cur.flipV }); }
        else if (act === "reset") { root.__fl.resetGeometry(); state.geomTab = "crop"; renderCurrent(); }
        else if (act === "fit") { root.__fl.setGeometry({ ratio: "free", free: { x: 0, y: 0, w: 1, h: 1 } }); renderCurrent(); }
      };
    });
  }
  function cropTargetRect() {
    var cv = $("glCanvas"), host = $("stageWrap") || el.stage || el.stageHost;
    if (!cv || !host) { return null; }
    var cr = cv.getBoundingClientRect(), hr = host.getBoundingClientRect();
    if (!cr.width || !cr.height) { return null; }
    return { host: host, left: cr.left - hr.left, top: cr.top - hr.top, width: cr.width, height: cr.height };
  }
  function positionCropLayer(layer) {
    var r = cropTargetRect(); if (!layer || !r) { return null; }
    layer.style.left = r.left + "px"; layer.style.top = r.top + "px";
    layer.style.width = r.width + "px"; layer.style.height = r.height + "px";
    return r;
  }
  function installCropOverlay() {
    var r0 = cropTargetRect();
    if (!r0) { return; }
    var old = $("flmCropLayer"); if (old && old.parentNode) { old.parentNode.removeChild(old); }
    var layer = document.createElement("div");
    layer.id = "flmCropLayer";
    layer.innerHTML = '<div class="flm-crop-box"><div class="flm-crop-grid"><i class="v1"></i><i class="v2"></i><i class="h1"></i><i class="h2"></i></div>' +
      '<span data-h="nw"><b></b><u></u></span><span data-h="n"><b></b><u></u></span><span data-h="ne"><b></b><u></u></span>' +
      '<span data-h="w"><b></b><u></u></span><span data-h="e"><b></b><u></u></span>' +
      '<span data-h="sw"><b></b><u></u></span><span data-h="s"><b></b><u></u></span><span data-h="se"><b></b><u></u></span></div>';
    r0.host.appendChild(layer);
    positionCropLayer(layer);
    var box = layer.firstChild;
    var rect = r0;
    var ro = null;
    function sync() { rect = positionCropLayer(layer) || rect; }
    if (root.ResizeObserver) {
      ro = new ResizeObserver(function () { sync(); });
      ro.observe($("glCanvas"));
      ro.observe(r0.host);
    }
    root.addEventListener("resize", sync);
    layer.__sync = sync; layer.__ro = ro;
    var base = { x: 0, y: 0, w: 1, h: 1 };
    (function () {
      var g = root.__fl.geometry() || {};
      if (g.ratio === "free" && g.free) { base = { x: n(g.free.x, 0), y: n(g.free.y, 0), w: n(g.free.w, 1), h: n(g.free.h, 1) }; }
    })();
    function paint(fp) {
      box.style.left = (fp.x * 100) + "%";
      box.style.top = (fp.y * 100) + "%";
      box.style.width = (fp.w * 100) + "%";
      box.style.height = (fp.h * 100) + "%";
      var st = $("flmGeomStat");
      if (st) { st.textContent = "裁剪 " + Math.round(fp.w * 100) + "% × " + Math.round(fp.h * 100) + "% · 松手提交"; }
    }
    Array.prototype.forEach.call(box.querySelectorAll("[data-h]"), function (hEl) {
      hEl.addEventListener("pointerdown", function (ev) {
        if (ev.button != null && ev.button !== 0) { return; }
        ev.preventDefault(); ev.stopPropagation();
        var dir = hEl.dataset.h, sx = ev.clientX, sy = ev.clientY;
        var last = { x: 0, y: 0, w: 1, h: 1 };
        function calc(e2) {
          var dx = (e2.clientX - sx) / Math.max(1, rect.width);
          var dy = (e2.clientY - sy) / Math.max(1, rect.height);
          var f = { x: 0, y: 0, w: 1, h: 1 };
          if (dir.indexOf("w") >= 0) { f.x = clampN(dx, 0, 0.92); f.w = 1 - f.x; }
          if (dir.indexOf("e") >= 0) { f.w = clampN(1 + dx, 0.08, 1); }
          if (dir.indexOf("n") >= 0) { f.y = clampN(dy, 0, 0.92); f.h = 1 - f.y; }
          if (dir.indexOf("s") >= 0) { f.h = clampN(1 + dy, 0.08, 1); }
          f.w = Math.max(0.08, Math.min(1 - f.x, f.w));
          f.h = Math.max(0.08, Math.min(1 - f.y, f.h));
          last = f;
          paint(f);
        }
        function move(e2) { e2.preventDefault(); calc(e2); }
        function up() {
          window.removeEventListener("pointermove", move, true);
          window.removeEventListener("pointerup", up, true);
          window.removeEventListener("pointercancel", up, true);
          var fr = { x: base.x + last.x * base.w, y: base.y + last.y * base.h, w: last.w * base.w, h: last.h * base.h };
          root.__fl.setGeometry({ ratio: "free", free: fr });
          setTimeout(function () {
            var st = $("flmGeomStat");
            if (st) { var gg = root.__fl.geometry() || {}; st.textContent = "自由 · " + n(gg.straight, 0).toFixed(1) + "° · V" + n(gg.perspV, 0) + " H" + n(gg.perspH, 0); }
            installCropOverlay();
          }, 24);
        }
        window.addEventListener("pointermove", move, true);
        window.addEventListener("pointerup", up, true);
        window.addEventListener("pointercancel", up, true);
      });
    });
  }
  function removeCropOverlay() {
    var old = $("flmCropLayer");
    if (old) {
      if (old.__ro) { try { old.__ro.disconnect(); } catch (e) { } }
      if (old.__sync) { root.removeEventListener("resize", old.__sync); }
      if (old.parentNode) { old.parentNode.removeChild(old); }
    }
  }
  function clampN(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function aiStatusLine() {
    var s = root.__fl && root.__fl.modelSummary && root.__fl.modelSummary();
    if (!s) { return "引擎未初始化"; }
    var k = s.skin || {};
    return "分割 " + (k.status || "idle") + (k.elapsedMs ? " · " + k.elapsedMs + "ms" : "");
  }
  function renderAiModule(body) {
    var tab = state.aiTab === "mask" ? "mask" : "face";
    body.innerHTML = '<div class="flm-ai-head"><b>AI 暗房</b><small id="flmAiStat">' + h(aiStatusLine()) + '</small></div>' +
      '<div class="flm-ai-tabs"><button type="button" data-aitab="face"' + (tab === "face" ? ' class="on"' : '') + '>AI 自然磨皮</button>' +
      '<button type="button" data-aitab="mask"' + (tab === "mask" ? ' class="on"' : '') + '>AI 智能选区</button></div>';
    if (tab === "face") {
      body.innerHTML += '<div class="flm-ai-note">移动端已暂停 478 点人脸网格美型（不加载 face_landmarker / 位移网），只保留轻量肤质平滑；调色不再被模型拖慢。</div>' +
        '<div class="flm-ai-hero"><button class="primary" id="flmAiOne">一键自然磨皮</button><span>先分割皮肤，再以 45 / 70 的保守参数平滑，保留毛孔与光影。</span></div>' +
        '<div class="flm-ai-actions"><button id="flmAiSkinToggle">肤质保护：' + (($("skinOn") && $("skinOn").checked) ? "开" : "关") + '</button><button id="flmAiSkinSeg">重新分割肤质</button></div>' +
        '<div class="flm-ai-row"><label>磨皮量 <b id="flmAiSkinAmtV">' + (($("skinAmt") && $("skinAmt").value) || 0) + '</b></label><input type="range" min="0" max="100" step="1" value="' + (($("skinAmt") && $("skinAmt").value) || 0) + '" id="flmAiSkinAmt"></div>' +
        '<div class="flm-ai-row"><label>细节保留 <b id="flmAiSkinDetailV">' + (($("skinDetail") && $("skinDetail").value) || 0) + '</b></label><input type="range" min="0" max="100" step="1" value="' + (($("skinDetail") && $("skinDetail").value) || 0) + '" id="flmAiSkinDetail"></div>' +
        '<div class="flm-ai-tip" id="flmAiFaceTip">' + (aiStatusLine()) + ' · 未加载人脸模型</div>';
    } else {
      var classes = (root.FLSkin && FLSkin.info()) ? FLSkin.info().classes : null;
      body.innerHTML += '<div class="flm-ai-note">用 6 类语义分割（背景 / 头发 / 身体皮肤 / 面部皮肤 / 衣物 / 配饰）生成可编辑遮罩，直接烘焙进 8 层蒙版。</div>' +
        '<div class="flm-ai-kinds">' +
        [["subject", "人像主体"], ["background", "背景环境"], ["skin", "人物皮肤"], ["hair", "头发"]].map(function (k) {
          return '<button type="button" class="flm-ai-kind' + (state.aiKind === k[0] ? " on" : "") + '" data-akind="' + k[0] + '">' + k[1] + '</button>';
        }).join("") + '</div>' +
        '<div class="flm-ai-actions"><button class="primary" id="flmAiMaskRun">生成 AI 选区并烘焙</button></div>' +
        '<label class="flm-ai-check"><input type="checkbox" id="flmAiAutoEv" checked> 生成后自动局部提亮 / 压暗背景（可再改）</label>' +
        '<div class="flm-ai-tip" id="flmAiMaskStat">' + (classes ? "已分割 · 背景 " + classes[0] + " / 头发 " + classes[1] + " / 身体皮肤 " + classes[2] + " / 面部皮肤 " + classes[3] : "尚未分割，点按钮后首次加载约 16MB 模型") + '</div>' +
        '<div class="flm-ai-tip">烘焙后可在「调色 → 局部蒙版」里继续用画笔/线性/径向叠加。</div>';
    }
    Array.prototype.forEach.call(body.querySelectorAll("[data-aitab]"), function (b) {
      b.onclick = function () { state.aiTab = b.dataset.aitab; renderCurrent(); };
    });
    if (tab === "face") {
      var one = $("flmAiOne"); if (one) { one.onclick = function () {
        one.disabled = true; one.textContent = "分割 / 平滑中…";
        var tip = $("flmAiFaceTip"); if (tip) { tip.textContent = "首次分割约 16MB 模型，之后会缓存…"; }
        Promise.resolve(root.__fl.skinSegment("skin")).then(function () {
          function setHid(id, v, evType) {
            var e = $(id); if (!e) { return; }
            e.value = String(v);
            try { e.dispatchEvent(new Event(evType || "input", { bubbles: true })); } catch (err) { }
          }
          setHid("skinAmt", 45);
          setHid("skinDetail", 70);
          var on = $("skinOn"); if (on && !on.checked) {
            on.checked = true;
            try { on.dispatchEvent(new Event("change", { bubbles: true })); } catch (err) { }
          }
          setHid("skinAmt", 45, "change");
          var amtR = $("flmAiSkinAmt"), detR = $("flmAiSkinDetail");
          if (amtR) { amtR.value = "45"; }
          if (detR) { detR.value = "70"; }
          var amtV = $("flmAiSkinAmtV"), detV = $("flmAiSkinDetailV");
          if (amtV) { amtV.textContent = "45"; }
          if (detV) { detV.textContent = "70"; }
          var tg = $("flmAiSkinToggle"); if (tg) { tg.textContent = "肤质保护：开"; }
          if (tip) { tip.textContent = "已套用自然磨皮 · 45 / 细节 70 · " + aiStatusLine(); }
          var st = $("flmAiStat"); if (st) { st.textContent = aiStatusLine(); }
        }).catch(function (e) {
          if (tip) { tip.textContent = "磨皮失败：" + (e && e.message ? e.message : e); }
        }).then(function () { one.disabled = false; one.textContent = "一键自然磨皮"; });
      }; }
      var skt = $("flmAiSkinToggle"); if (skt) { skt.onclick = function () {
        var hd = $("skinOn"); if (!hd) { return; }
        hd.checked = !hd.checked;
        try { hd.dispatchEvent(new Event("change", { bubbles: true })); } catch (e) { }
        skt.textContent = "肤质保护：" + (hd.checked ? "开" : "关");
      }; }
      var sks = $("flmAiSkinSeg"); if (sks) { sks.onclick = function () {
        sks.disabled = true; sks.textContent = "分割中…";
        root.__fl.skinSegment("skin").then(function (m) {
          var st = $("flmAiFaceTip"); if (st) { st.textContent = m ? "皮肤遮罩 " + m.w + "×" + m.h + " · 覆盖 " + m.pct + "% · " + aiStatusLine() : "分割失败"; }
          var s2 = $("flmAiStat"); if (s2) { s2.textContent = aiStatusLine(); }
        }).catch(function (e) { var st = $("flmAiFaceTip"); if (st) { st.textContent = "分割失败：" + (e && e.message ? e.message : e); } })
          .then(function () { sks.disabled = false; sks.textContent = "重新分割肤质"; });
      }; }
      function bindSkin(id, vid, hid) {
        var r = $(id); if (!r) { return; }
        r.oninput = function () {
          var hd = $(hid); if (hd) { hd.value = r.value; try { hd.dispatchEvent(new Event("input", { bubbles: true })); } catch (e) { } }
          var lb = $(vid); if (lb) { lb.textContent = r.value; }
        };
      }
      bindSkin("flmAiSkinAmt", "flmAiSkinAmtV", "skinAmt");
      bindSkin("flmAiSkinDetail", "flmAiSkinDetailV", "skinDetail");
    } else {
      Array.prototype.forEach.call(body.querySelectorAll("[data-akind]"), function (b) {
        b.onclick = function () {
          state.aiKind = b.dataset.akind;
          Array.prototype.forEach.call(body.querySelectorAll("[data-akind]"), function (x) { x.classList.toggle("on", x === b); });
        };
      });
      var run = $("flmAiMaskRun"); if (run) { run.onclick = function () {
        var kind = state.aiKind || "subject";
        var autoEv = $("flmAiAutoEv") ? $("flmAiAutoEv").checked : true;
        run.disabled = true; run.textContent = "分割 / 烘焙中…";
        var adj = autoEv ? (kind === "background" ? { ev: -0.45 } : { ev: 0.55 }) : null;
        root.__fl.aiMask(kind, adj ? { adj: adj } : {}).then(function (m) {
          var st = $("flmAiMaskStat");
          if (st) {
            st.textContent = m ? "AI 选区已烘焙 · " + kind + " · " + m.w + "×" + m.h + " · 覆盖 " + m.pct + "% · 第 " + (m.index + 1) + " 层" +
              (adj ? " · 已局部 " + (adj.ev > 0 ? "提亮 +" : "压暗 ") + adj.ev + "EV" : "") : "没有生成选区";
            }
          var s2 = $("flmAiStat"); if (s2) { s2.textContent = aiStatusLine(); }
        }).catch(function (e) {
          var st = $("flmAiMaskStat"); if (st) { st.textContent = "AI 选区失败：" + (e && e.message ? e.message : e); }
        }).then(function () { run.disabled = false; run.textContent = "生成 AI 选区并烘焙"; });
      }; }
    }
  }
  function renderCollageModule(body) {
    if (!root.FLCollage) { body.innerHTML = '<div class="flm-ai-tip">拼版模块未加载</div>'; return; }
    if (!state.collage) { state.collage = { tpl: "cine3", gap: 16, bg: "#080807", date: true, mode: "queue", count: 3 }; }
    var c = state.collage;
    var collageCache = null;
    var q = (root.__fl && root.__fl.collageQueue) ? root.__fl.collageQueue() : [];
    var count = Math.max(2, Math.min(4, c.mode === "color" ? c.count : (q.length || 2)));
    function tplCard(t) {
      return '<button type="button" class="flm-col-tpl' + (c.tpl === t.id ? " on" : "") + '" data-col-tpl="' + t.id + '">' +
        '<span class="flm-col-thumb col-' + t.id + '"><i></i><i></i><i></i><i></i></span>' +
        '<b>' + h(t.name) + '</b><em>' + h(t.desc) + '</em></button>';
    }
    body.innerHTML =
      '<div class="flm-col-head"><b>胶片拼版工坊</b><span>' + (q.length > 1 ? "队列 " + q.length + " 张" : "单图可用") + ' · 高清离线</span></div>' +
      '<div class="flm-col-tpls">' + Object.keys(FLCollage.TPL).map(function (id) { return tplCard(FLCollage.TPL[id]); }).join("") + '</div>' +
      '<div class="flm-col-sec"><label>素材模式</label><div class="flm-col-chips">' +
        '<button type="button" class="flm-col-chip' + (c.mode === "queue" ? " on" : "") + '" data-col-mode="queue">多图连拍</button>' +
        '<button type="button" class="flm-col-chip' + (c.mode === "color" ? " on" : "") + '" data-col-mode="color">同图多配色</button>' +
      '</div></div>' +
      '<div class="flm-col-sec" id="flmColCountRow"' + (c.mode === "color" ? '' : ' style="display:none"') + '><label>配色格数</label><div class="flm-col-chips">' +
        [2, 3, 4].map(function (n) { return '<button type="button" class="flm-col-chip' + (count === n ? " on" : "") + '" data-col-count="' + n + '">' + n + ' 格</button>'; }).join("") +
      '</div></div>' +
      '<div class="flm-col-sec"><label>间距</label><input type="range" min="0" max="48" step="1" value="' + c.gap + '" id="flmColGap"><b id="flmColGapV">' + c.gap + '</b></div>' +
      '<div class="flm-col-sec"><label>底色</label><div class="flm-col-bgs">' +
        [["#080807", "黑场"], ["#efe8da", "米白"], ["#1b2429", "深青"], ["#2a1512", "暗红"]].map(function (x) {
          return '<button type="button" class="flm-col-bg' + (c.bg === x[0] ? " on" : "") + '" data-col-bg="' + x[0] + '" style="--c:' + x[0] + '"><i></i>' + h(x[1]) + '</button>';
        }).join("") +
      '</div></div>' +
      '<div class="flm-col-sec"><label>日期</label><button type="button" class="flm-col-chip' + (c.date ? " on" : "") + '" id="flmColDate">写入片边日期</button></div>' +
      '<div class="flm-col-preview"><canvas id="flmColPrev"></canvas><span id="flmColStat">' + count + ' 格 · 预览待生成</span></div>' +
      '<div class="flm-col-actions"><button type="button" class="flm-col-prev" id="flmColPrevBtn">刷新预览</button>' +
        '<button type="button" class="flm-col-go" id="flmColGo">生成高清拼版</button></div>';

    function sync() {
      Array.prototype.forEach.call(body.querySelectorAll("[data-col-tpl]"), function (b) { b.classList.toggle("on", b.dataset.colTpl === c.tpl); });
      Array.prototype.forEach.call(body.querySelectorAll("[data-col-mode]"), function (b) { b.classList.toggle("on", b.dataset.colMode === c.mode); });
      Array.prototype.forEach.call(body.querySelectorAll("[data-col-count]"), function (b) { b.classList.toggle("on", Number(b.dataset.colCount) === count); });
      Array.prototype.forEach.call(body.querySelectorAll("[data-col-bg]"), function (b) { b.classList.toggle("on", b.dataset.colBg === c.bg); });
      var row = $("flmColCountRow"); if (row) { row.style.display = c.mode === "color" ? "" : "none"; }
      var dt = $("flmColDate"); if (dt) { dt.classList.toggle("on", !!c.date); }
    }
    function dateStr() {
      if (!c.date) { return ""; }
      var d = new Date();
      return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
    }
    function sources(maxW) {
      if (!root.__fl || !root.__fl.collageSources) { return []; }
      if (c.mode === "color") {
        var cur = root.__fl.composeSmall ? root.__fl.composeSmall(1600) : null;
        return cur ? [{ canvas: cur, name: "当前底片" }] : [];
      }
      if (collageCache && collageCache.mode === c.mode && maxW <= 1300) { return collageCache.list; }
      var all = root.__fl.collageSources(maxW || 1800).slice(0, 4);
      if (maxW <= 1300) { collageCache = { mode: c.mode, list: all }; }
      return all;
    }
    var previewTimer = 0;
    function preview() {
      clearTimeout(previewTimer);
      previewTimer = setTimeout(function () {
        try {
          var src = sources(1200);
          if (!src.length) { $("flmColStat").textContent = "请先导入照片"; return; }
          var sc = 640 / FLCollage.template(c.tpl).w;
          var cv = FLCollage.compose(c.tpl, src, { gap: c.gap, bg: c.bg, date: dateStr(), colorway: c.mode === "color", colorwayCount: count, scale: sc });
          var out = $("flmColPrev"); out.width = cv.width; out.height = cv.height;
          out.getContext("2d").drawImage(cv, 0, 0);
          var t = FLCollage.template(c.tpl);
          if ($("flmColStat")) { $("flmColStat").textContent = src.length + " 格 · " + t.w + "×" + t.h + " 输出"; }
        } catch (e) { if ($("flmColStat")) { $("flmColStat").textContent = "预览失败：" + (e.message || e); } }
      }, 120);
    }
    Array.prototype.forEach.call(body.querySelectorAll("[data-col-tpl]"), function (b) {
      b.onclick = function () { c.tpl = b.dataset.colTpl; sync(); preview(); };
    });
    Array.prototype.forEach.call(body.querySelectorAll("[data-col-mode]"), function (b) {
      b.onclick = function () { c.mode = b.dataset.colMode; count = Math.max(2, Math.min(4, c.mode === "color" ? (c.count || 3) : ((root.__fl && root.__fl.collageQueue().length) || 2))); sync(); preview(); };
    });
    Array.prototype.forEach.call(body.querySelectorAll("[data-col-count]"), function (b) {
      b.onclick = function () { c.count = Number(b.dataset.colCount); count = c.count; sync(); preview(); };
    });
    Array.prototype.forEach.call(body.querySelectorAll("[data-col-bg]"), function (b) {
      b.onclick = function () { c.bg = b.dataset.colBg; sync(); preview(); };
    });
    var gap = $("flmColGap");
    if (gap) { gap.oninput = function () { c.gap = Number(gap.value); if ($("flmColGapV")) { $("flmColGapV").textContent = String(c.gap); } preview(); }; }
    var dt = $("flmColDate"); if (dt) { dt.onclick = function () { c.date = !c.date; sync(); preview(); }; }
    var pb = $("flmColPrevBtn"); if (pb) { pb.onclick = preview; }
    var go = $("flmColGo");
    if (go) {
      go.onclick = function () {
        go.disabled = true;
        if ($("flmColStat")) { $("flmColStat").textContent = "正在渲染高清拼版…"; }
        setTimeout(function () {
          try {
            var src = sources(2200);
            if (!src.length) { throw new Error("没有可拼版的底片"); }
            var cv = FLCollage.compose(c.tpl, src, { gap: c.gap, bg: c.bg, date: dateStr(), colorway: c.mode === "color", colorwayCount: count, scale: 1 });
            var ds = dateStr();
            var url = FLCollage.withExifDataUrl ? FLCollage.withExifDataUrl(cv.toDataURL("image/jpeg", 0.95), ds) : cv.toDataURL("image/jpeg", 0.95);
            var fname = "FilmLab-" + c.tpl + "-" + (ds || "nodate").replace(/-/g, "") + ".jpg";
            downloadUrl(url, fname);
            showResult(url, fname, true);
            if ($("flmColStat")) { $("flmColStat").textContent = "已生成 " + cv.width + "×" + cv.height; }
          } catch (e) {
            if ($("flmColStat")) { $("flmColStat").textContent = "生成失败：" + (e.message || e); }
            toast("拼版失败：" + (e.message || e), 1800);
          } finally { go.disabled = false; }
        }, 60);
      };
    }
    sync();
    preview();
  }
  var FX_ITEMS = [
    { k: "grain", label: "颗粒", id: "grain", tex: "grainAmt", kind: "grain", min: 0, max: 100, fmt: function (v) { return String(v); } },
    { k: "hal", label: "光晕", id: "halation", min: 0, max: 100, fmt: function (v) { return String(v); } },
    { k: "fade", label: "褪色", id: "fade", min: 0, max: 100, fmt: function (v) { return String(v); } },
    { k: "leak", label: "漏光", id: "leak", tex: "leakAmt", kind: "leak", min: 0, max: 100, fmt: function (v) { return String(v); } },
    { k: "dust", label: "划痕", id: "dust", tex: "dust", kind: "dust", min: 0, max: 100, fmt: function (v) { return String(v); } },
    { k: "vig", label: "暗角", id: "vignette", tex: "vignette", kind: "vignette", min: 0, max: 100, fmt: function (v) { return String(v); } },
    { k: "clarity", label: "清晰", id: "clarity", min: -100, max: 100, fmt: sfmt },
    { k: "strength", label: "材质", tex: "strength", kind: "strength", min: 0, max: 100, fmt: function (v) { return String(v); } }
  ];
  var FX_GRAIN = [["none", "无"], ["grain_fine", "细"], ["grain_medium", "中"], ["grain_coarse", "粗"]];
  var FX_LEAK = [["none", "无"], ["leak_amber", "琥珀"], ["leak_red", "红边"], ["leak_cyan", "冷青"], ["leak_dual", "双色"]];
  function fxItem(k) { return FX_ITEMS.filter(function (x) { return x.k === k; })[0] || FX_ITEMS[0]; }
  function fxValue(item) {
    var c = root.FLTexturePack ? FLTexturePack.config() : {};
    var hd = $(item.id), hv = hd ? Number(hd.value) || 0 : 0;
    if (item.tex) {
      var tv = Number(c[item.tex]);
      if (item.tex === "strength") { return isFinite(tv) ? tv : 100; }
      if (isFinite(tv) && tv > 0) { return tv; }
      return hv;
    }
    return hv;
  }
  function applyFxValue(item, raw) {
    var v = Math.max(item.min, Math.min(item.max, Number(raw) || 0));
    if (item.tex && root.FLTexturePack) {
      var c = FLTexturePack.config(), patch = {};
      patch[item.tex] = v;
      if (item.kind === "grain" && v > 0 && (!c.grain || c.grain === "none")) { patch.grain = "grain_fine"; }
      if (item.kind === "leak" && v > 0 && (!c.leak || c.leak === "none")) { patch.leak = "leak_amber"; }
      FLTexturePack.set(patch);
    }
    item.ids = item.ids || (item.id ? [item.id] : []);
    item.ids.forEach(function (id) {
      var hd = $(id); if (!hd) { return; }
      hd.value = String(v);
      try { hd.dispatchEvent(new Event("input", { bubbles: true })); } catch (e) { }
    });
    if (root.FLTexturePack) { syncTexturePreview(); }
    if (state.currentTab) { refreshMini(); }
    return v;
  }
  function fxTypeHtml(item, c) {
    if (item.kind !== "grain" && item.kind !== "leak") { return ""; }
    var arr = item.kind === "grain" ? FX_GRAIN : FX_LEAK;
    var cur = item.kind === "grain" ? (c.grain || "none") : (c.leak || "none");
    return '<div class="flm-fx-type"><span>' + (item.kind === "grain" ? "银盐" : "漏光") + '</span><div class="flm-fx-chips">' +
      arr.map(function (x) { return '<button type="button" class="flm-tex-chip' + (cur === x[0] ? " on" : "") + '" data-fx-' + item.kind + '="' + x[0] + '">' + h(x[1]) + '</button>'; }).join("") +
      '</div></div>';
  }
  function renderFxParam(body, item) {
    var wrap = $("flmFxParam");
    if (!wrap) { return; }
    var c = root.FLTexturePack ? FLTexturePack.config() : {};
    var v = fxValue(item);
    var zero = item.kind === "strength" ? 100 : 0;
    wrap.innerHTML = fxTypeHtml(item, c) +
      '<div class="flm-pro-panel flm-fx-panel" id="flmProPanel"><div class="flm-slider-box' + (v === zero ? " at-zero" : "") + '" id="flmProBox">' +
        '<div class="flm-slider-top"><span>' + h(item.label) + '</span><b id="flmProVal">' + item.fmt(v) + '</b><button type="button" class="flm-capreset" id="flmProReset" aria-label="' + h(item.label) + '复位">复位</button></div>' +
        '<input id="flmProRange" type="range" min="' + item.min + '" max="' + item.max + '" step="1" value="' + v + '" aria-label="' + h(item.label) + '">' +
        '<div class="flm-scale' + (item.min < 0 ? "" : " rail-only") + '" aria-hidden="true">' +
          (item.min < 0 ? [[0, "0"], [50, "0"], [100, "0"]] : [[0, "0"], [50, "50"], [100, "100"]]).map(function (p) {
            return '<span class="flm-scale-tick' + (item.min < 0 && p[0] === 50 ? " zero" : "") + '" style="left:' + p[0] + '%"><i></i><span>' + p[1] + '</span></span>';
          }).join("") +
        '</div></div></div>';
    Array.prototype.forEach.call(wrap.querySelectorAll("[data-fx-grain],[data-fx-leak]"), function (b) {
      b.onclick = function () {
        if (!root.FLTexturePack) { return; }
        var g = b.dataset.fxGrain, l = b.dataset.fxLeak, patch = {};
        if (g != null) { patch.grain = g; } else { patch.leak = l; }
        FLTexturePack.set(patch);
        var chosen = g != null ? g : l;
        if (chosen && chosen !== "none") { applyFxValue(item, Math.max(55, fxValue(item))); }
        renderFxParam(body, item);
      };
    });
    var r = $("flmProRange");
    function show(vv) {
      var lb = $("flmProVal"); if (lb) { lb.textContent = item.fmt(vv); }
      var box = $("flmProBox"); if (box) { box.classList.toggle("at-zero", Number(vv) === zero); }
    }
    if (r) {
      r.oninput = function () { show(applyFxValue(item, r.value)); };
      r.onchange = function () { applyFxValue(item, r.value); };
    }
    var reset = $("flmProReset");
    if (reset) { reset.onclick = function () {
      var v2 = applyFxValue(item, zero); if (r) { r.value = String(v2); }
      show(v2); renderFxParam(body, item);
    }; }
  }
  function renderFxCompact(body) {
    var sel = FX_ITEMS.filter(function (x) { return x.k === state.fxSel; })[0] || FX_ITEMS[0];
    state.fxSel = sel.k;
    body.innerHTML = '<div class="flm-cap-row flm-pro-caps flm-fx-caps" id="flmFxCaps">' +
      FX_ITEMS.map(function (c) {
        return '<button type="button" class="flm-cap' + (c.k === sel.k ? " on" : "") + '" data-fxcap="' + c.k + '">' + h(c.label) + '</button>';
      }).join("") + '</div><div class="flm-fx-param" id="flmFxParam"></div>';
    Array.prototype.forEach.call(body.querySelectorAll("[data-fxcap]"), function (b) {
      b.onclick = function () {
        state.fxSel = b.dataset.fxcap;
        Array.prototype.forEach.call(body.querySelectorAll("[data-fxcap]"), function (x) { x.classList.toggle("on", x === b); });
        var row = $("flmFxCaps");
        if (row) { row.scrollLeft = Math.max(0, b.offsetLeft - row.clientWidth / 2 + b.offsetWidth / 2); }
        renderFxParam(body, fxItem(state.fxSel));
      };
    });
    renderFxParam(body, sel);
  }

  function renderModule(body, key) {
    if (key === "geometry") { renderGeometryModule(body); return; }
    if (key === "ai") { renderAiModule(body); return; }
    if (key === "collage") { renderCollageModule(body); return; }
    if (key === "fx") { renderFxCompact(body); return; }
    if (key === "curve") {
      body.innerHTML = "";
      showInlineAside("secCurve");
      setupCurveMobileTools();
      return;
    }
    closeDetail();
    var list = PRO[key] || [];
    var cur = list.filter(function (c) { return c.k === state.proCap; })[0] || list[0];
    state.proCap = cur.k;
    var extra = "";
    if (key === "color") {
      extra = '<div class="flm-pro-jumps">' +
        '<button type="button" data-jump="secHsl">HSL 混色</button>' +
        '<button type="button" data-jump="secGrade">三向色轮</button>' +
        '<button type="button" data-jump="secCal">三原色</button></div>';
    }
    if (key === "fx") { extra = texturePanelHtml(root.FLTexturePack ? FLTexturePack.config() : {}); }
    body.innerHTML =
      '<div class="flm-cap-row flm-pro-caps">' + list.map(function (c) {
        return '<button type="button" class="flm-cap' + (c.k === cur.k ? " on" : "") + '" data-procap="' + c.k + '">' + h(c.label) + '</button>';
      }).join("") + '</div>' + extra +
      '<div class="flm-pro-panel" id="flmProPanel"></div>';
    Array.prototype.forEach.call(body.querySelectorAll("[data-procap]"), function (b) {
      b.onclick = function () {
        state.proCap = b.dataset.procap;
        renderModule(body, key);
      };
    });
    Array.prototype.forEach.call(body.querySelectorAll("[data-jump]"), function (b) {
      b.onclick = function () { showInlineAside(b.dataset.jump); };
    });
    renderProPanel($("flmProPanel"), cur);
    if (key === "fx") { bindTexturePanel(body); }
  }

  function texturePanelHtml(c) {
    var grain = [["none", "无"], ["grain_fine", "细颗粒"], ["grain_medium", "中颗粒"], ["grain_coarse", "粗颗粒"]];
    var leak = [["none", "无"], ["leak_amber", "琥珀"], ["leak_red", "红边"], ["leak_cyan", "冷青"], ["leak_dual", "双色"]];
    function chips(arr, cur, act) {
      return '<div class="flm-tex-chips">' + arr.map(function (x) {
        return '<button type="button" class="flm-tex-chip' + (cur === x[0] ? " on" : "") + '" data-tex-' + act + '="' + x[0] + '">' + h(x[1]) + '</button>';
      }).join("") + '</div>';
    }
    return '<div class="flm-tex-panel">' +
      '<div class="flm-tex-head"><b>高清物理材质</b><span>2048px · 程序生成</span></div>' +
      '<div class="flm-tex-row"><label>银盐颗粒</label>' + chips(grain, c.grain || "none", "grain") + '</div>' +
      '<div class="flm-tex-row"><label>光学漏光</label>' + chips(leak, c.leak || "none", "leak") + '</div>' +
      '<div class="flm-tex-sliders">' +
        texSlider("grainAmt", "颗粒强度", c.grainAmt == null ? 55 : c.grainAmt) +
        texSlider("leakAmt", "漏光强度", c.leakAmt == null ? 55 : c.leakAmt) +
        texSlider("dust", "微尘划痕", c.dust || 0) +
        texSlider("vignette", "光学暗角", c.vignette || 0) +
        texSlider("strength", "材质总强度", c.strength == null ? 100 : c.strength) +
      '</div></div>';
  }
  function texSlider(k, label, v) {
    return '<div class="flm-tex-s"><span>' + h(label) + '</span><input type="range" min="0" max="100" step="1" value="' + v + '" data-tex-range="' + k + '"><b>' + v + '</b></div>';
  }
  function bindTexturePanel(body) {
    if (!root.FLTexturePack) { return; }
    function apply(patch) {
      FLTexturePack.set(patch);
      var c = FLTexturePack.config();
      Array.prototype.forEach.call(body.querySelectorAll("[data-tex-grain]"), function (b) {
        b.classList.toggle("on", b.dataset.texGrain === c.grain);
      });
      Array.prototype.forEach.call(body.querySelectorAll("[data-tex-leak]"), function (b) {
        b.classList.toggle("on", b.dataset.texLeak === c.leak);
      });
      Array.prototype.forEach.call(body.querySelectorAll("[data-tex-range]"), function (r) {
        var v = Number(c[r.dataset.texRange] || 0);
        r.value = String(v);
        var s = r.parentElement && r.parentElement.querySelector("b");
        if (s) { s.textContent = String(v); }
      });
      syncTexturePreview();
      if (state.currentTab) { refreshMini(); }
    }
    Array.prototype.forEach.call(body.querySelectorAll("[data-tex-grain],[data-tex-leak]"), function (b) {
      b.onclick = function () {
        var g = b.dataset.texGrain, l = b.dataset.texLeak;
        if (g != null) { apply({ grain: g }); } else { apply({ leak: l }); }
      };
    });
    Array.prototype.forEach.call(body.querySelectorAll("[data-tex-range]"), function (r) {
      r.oninput = function () {
        var patch = {}; patch[r.dataset.texRange] = Number(r.value); apply(patch);
      };
    });
  }

  function renderProPanel(panel, c) {
    if (!panel || !c) { return; }
    var pc = $(c.id);
    var cur = pc ? Number(pc.value) : 0;
    if (!isFinite(cur)) { cur = 0; }
    var zero = c.min < 0 ? 0 : c.min;
    panel.innerHTML =
      '<div class="flm-slider-box' + (c.grad ? " grad-" + c.grad : "") + (Math.abs(cur - zero) < 1e-6 ? " at-zero" : "") + '" id="flmProBox">' +
        '<div class="flm-slider-top"><span>' + h(c.label) + '</span><b id="flmProVal">' + c.fmt(cur) + '</b><button type="button" class="flm-capreset" id="flmProReset" aria-label="' + h(c.label) + '复位">复位</button></div>' +
        '<input id="flmProRange" type="range" min="' + c.min + '" max="' + c.max + '" step="1" value="' + cur + '" aria-label="' + h(c.label) + '" data-zero="' + zero + '">' +
        rangeScale(c) +
      '</div>';
    var input = $("flmProRange"), lab = $("flmProVal"), box = $("flmProBox");
    var lastTap = 0;
    function show(v) {
      if (lab) { lab.textContent = c.fmt(v); }
      if (input) { input.setAttribute("aria-valuetext", c.fmt(v)); }
      if (box) { box.classList.toggle("at-zero", Math.abs(Number(v) - zero) < 1e-6); }
    }
    function resetZero() {
      if (!input) { return; }
      input.value = String(zero);
      applyValue(zero, true);
      if (box) {
        box.classList.add("zero-hit");
        setTimeout(function () { box.classList.remove("zero-hit"); }, 330);
      }
      toast(c.label + " 归零", 900);
    }
    function applyValue(v, commit) {
      var x = Number(v);
      // 0 点轻微吸附：只吸 1 格，不抢用户对 1~2 的细调。
      if (c.min < 0 && Math.abs(x) <= 1) { x = 0; }
      show(x);
      if (pc) {
        pc.value = String(x);
        pc.dispatchEvent(new Event("input", { bubbles: true }));
        if (commit) { pc.dispatchEvent(new Event("change", { bubbles: true })); }
      }
      if (commit && root.__fl && root.__fl.commitHistory) {
        try { root.__fl.commitHistory(); } catch (e) { }
      }
    }
    if (input) {
      input.addEventListener("input", function () { applyValue(input.value, false); });
      input.addEventListener("change", function () { applyValue(input.value, true); scheduleFramePreview(); });
      input.addEventListener("pointerup", function () { applyValue(input.value, true); scheduleFramePreview(); });
    }
    if (box) {
      box.ondblclick = function (ev) { ev.preventDefault(); resetZero(); };
      var resetBtn = $("flmProReset");
      if (resetBtn) {
        resetBtn.onclick = function (ev) { ev.preventDefault(); ev.stopPropagation(); resetZero(); };
      }
      var top = box.querySelector(".flm-slider-top");
      if (top) {
        top.addEventListener("pointerdown", function (ev) {
          if (ev.target && ev.target.closest && ev.target.closest('input[type="range"], button')) { return; }
          var t = performance.now();
          if (t - lastTap < 330) { ev.preventDefault(); resetZero(); lastTap = 0; }
          else { lastTap = t; }
        });
      }
    }
  }

  // ---------------- 详细暗房：内嵌，不遮大图 ----------------
  function showInlineAside(sectionId) {
    var target = document.querySelector(".main aside.right") || document.querySelector("aside.right");
    if (!target || !el.detailInline) { toast("详细面板未就绪", 1600); return; }
    closeDetail();
    asideRight = target; asideHome = target.parentNode; asideNext = target.nextSibling;
    el.detailInline.innerHTML = '<button type="button" class="flm-inline-back" id="flmInlineBack">‹ 返回模块</button>';
    el.detailInline.appendChild(asideRight);
    asideRight.classList.add("flm-inline-aside");
    var secs = asideRight.querySelectorAll("section.acc");
    Array.prototype.forEach.call(secs, function (s) {
      var on = s.id === sectionId;
      s.classList.toggle("flm-inline-on", on);
      if (on) { s.classList.add("open"); }
    });
    ["histoBox", "coreBox", "easyBox"].forEach(function (k) {
      var n2 = document.getElementById(k);
      if (n2) { n2.classList.add("flm-inline-hide"); }
    });
    state.inlineSec = sectionId;
    var back = $("flmInlineBack");
    if (back) { back.onclick = function () { closeDetail(); renderCurrent(); }; }
    if (el.root) { el.root.dataset.inlineDetail = "1"; }
    applySheetMode();
    refreshMobileLayout();
  }
  function setupCurveMobileTools() {
    var sec = $("secCurve"), pad = $("curvePad");
    if (!sec || !pad) { return; }
    var tools = sec.querySelector(".flm-curve-tools");
    var chans = [["rgb", "RGB"], ["r", "红"], ["g", "绿"], ["b", "蓝"]];
    if (!tools) {
      tools = document.createElement("div");
      tools.className = "flm-curve-tools";
      tools.innerHTML = '<div class="flm-curve-tabs">' +
        chans.map(function (c) { return '<button type="button" data-curch="' + c[0] + '">' + c[1] + '</button>'; }).join("") +
        '</div><div class="flm-curve-ops"><button type="button" data-curop="delete">删除选中点</button><button type="button" data-curop="undo">撤销一点</button><button type="button" data-curop="zero">归零</button></div>';
      pad.parentNode.insertBefore(tools, pad);
    }
    var sel = $("selCurCh");
    function syncTabs() {
      var cur = sel ? sel.value : "rgb";
      Array.prototype.forEach.call(tools.querySelectorAll("[data-curch]"), function (b) { b.classList.toggle("on", b.dataset.curch === cur); });
    }
    Array.prototype.forEach.call(tools.querySelectorAll("[data-curch]"), function (b) {
      b.onclick = function () {
        if (!sel) { return; }
        sel.value = b.dataset.curch;
        try { sel.dispatchEvent(new Event("change", { bubbles: true })); } catch (e) { }
        syncTabs();
      };
    });
    Array.prototype.forEach.call(tools.querySelectorAll("[data-curop]"), function (b) {
      b.onclick = function () {
        var op = b.dataset.curop;
        if (op === "zero") {
          var reset = $("btnCurReset"); if (reset) { reset.click(); }
          return;
        }
        var r = root.__fl && root.__fl.curveEdit ? root.__fl.curveEdit(op) : { ok: false, reason: "曲线接口未就绪" };
        if (!r || !r.ok) { toast((r && r.reason) || "操作失败", 1600); } else { toast(op === "delete" ? "已删除选中点" : "已撤销一点", 1300); }
      };
    });
    if (sel && !sel.__flmCurveM9) {
      sel.__flmCurveM9 = true;
      sel.addEventListener("change", syncTabs);
    }
    syncTabs();
  }
  function closeDetail() {
    if (el.detail) { el.detail.classList.remove("on"); }
    if (asideRight) {
      asideRight.classList.remove("flm-inline-aside");
      var secs = asideRight.querySelectorAll("section.acc");
      Array.prototype.forEach.call(secs, function (s) { s.classList.remove("flm-inline-on"); });
      ["histoBox", "coreBox", "easyBox"].forEach(function (k) {
        var n2 = document.getElementById(k);
        if (n2) { n2.classList.remove("flm-inline-hide"); }
      });
      if (asideHome) { asideHome.insertBefore(asideRight, asideNext); }
    }
    asideRight = null; asideHome = null; asideNext = null;
    state.inlineSec = null;
    if (el.detailInline) { el.detailInline.innerHTML = ""; }
    if (el.root) { el.root.dataset.inlineDetail = "0"; }
  }
  function next() {
    if (state.tab) { goStep(state.step); return; }
    var steps = allSteps();
    if (state.step >= steps.length - 1) { savePhoto(); return; }
    goStep(state.step + 1);
  }
  function skip() {
    if (state.tab) { goStep(state.step); return; }
    if (state.step >= allSteps().length - 1) { goStep(state.step - 1); return; }
    goStep(state.step + 1);
  }
  function openTab(id) {
    if (!customTabs.some(function (t) { return t.id === id; })) { return; }
    state.tab = id;
    renderCurrent();
  }

  // ---------------- Step 1 ----------------
  function bindPresetSwipe(node) {
    if (!node) { return; }
    var sw = null;
    node.addEventListener("pointerdown", function (ev) {
      if (ev.pointerType === "mouse" && ev.button !== 0) { return; }
      if (ev.target.closest && ev.target.closest("#flmPresetShelfStrip, input, textarea, select")) { return; }
      sw = { id: ev.pointerId, x: ev.clientX, y: ev.clientY };
      try { node.setPointerCapture(ev.pointerId); } catch (e) { }
    }, { passive: false });
    node.addEventListener("pointermove", function (ev) {
      if (!sw || sw.id !== ev.pointerId) { return; }
      var dx = ev.clientX - sw.x, dy = ev.clientY - sw.y;
      if (dy < -42 && Math.abs(dy) > Math.abs(dx) * 1.35) {
        var id = sw.id; sw = null;
        try { node.releasePointerCapture(id); } catch (e) { }
        ev.preventDefault();
        openFilmLibrary();
        toast("展开全部胶卷", 1200);
      }
    }, { passive: false });
    function end(ev) {
      if (!sw || sw.id !== ev.pointerId) { return; }
      var id = sw.id; sw = null;
      try { node.releasePointerCapture(id); } catch (e) { }
    }
    node.addEventListener("pointerup", end);
    node.addEventListener("pointercancel", end);
  }
  function renderStep1(body) {
    var all = entries();
    var list = filterEntries("top");
    var headName = activeName();
    body.innerHTML =
      '<div class="flm-preset-shelf">' +
        '<button class="flm-preset-shelf-head" id="flmPresetShelfHead" type="button" aria-label="展开全部胶卷">' +
          '<b id="flmPresetHeadName">' + h(headName) + '</b>' +
          '<span class="flm-preset-shelf-more">全部 ' + all.length + ' 卷 <i>›</i></span>' +
        '</button>' +
        '<div class="flm-preset-shelf-strip" id="flmPresetShelfStrip" aria-label="精选胶卷"></div>' +
      '</div>';
    var strip = $("flmPresetShelfStrip");
    var head = $("flmPresetShelfHead");
    var shelf = body.querySelector(".flm-preset-shelf");
    if (head) { head.onclick = function () { openFilmLibrary(); }; }
    bindPresetSwipe(shelf);
    if (!strip) { return; }
    // 胶片条上竖向轻扫也要能开片库；横向滑动仍交给原生滚动，不抢指针。
    (function () {
      var sw = null;
      strip.addEventListener("pointerdown", function (ev) {
        if (ev.pointerType === "mouse" && ev.button !== 0) { return; }
        sw = { id: ev.pointerId, x: ev.clientX, y: ev.clientY };
      }, { passive: true });
      strip.addEventListener("pointermove", function (ev) {
        if (!sw || sw.id !== ev.pointerId) { return; }
        var dx = ev.clientX - sw.x, dy = ev.clientY - sw.y;
        if (dy < -42 && Math.abs(dy) > Math.abs(dx) * 1.35) {
          sw = null;
          ev.preventDefault();
          openFilmLibrary();
          toast("展开全部胶卷", 1200);
        }
      }, { passive: false });
      function end(ev) { if (sw && sw.id === ev.pointerId) { sw = null; } }
      strip.addEventListener("pointerup", end);
      strip.addEventListener("pointercancel", end);
    })();
    if (!list.length) {
      strip.innerHTML = '<div class="flm-note">胶片清单还在载入，稍后再试或点上滑展开全部。</div>';
      return;
    }
    function fillThumb(card, ent) {
      var p = (root.__fl && root.__fl.mobilePreview) ? root.__fl.mobilePreview(ent, 220) : null;
      Promise.resolve(p).then(function (url) {
        if (url) { return url; }
        return root.__fl && root.__fl.mobileThumb ? root.__fl.mobileThumb(ent, 160) : null;
      }).then(function (url) {
        if (!url) { return; }
        var th = card.querySelector(".thumb");
        if (th) { th.innerHTML = '<img src="' + url + '" alt="' + h(ent.name) + '">'; }
      }).catch(function () { });
    }
    var obs = null;
    if (root.IntersectionObserver) {
      obs = new IntersectionObserver(function (items) {
        items.forEach(function (it) {
          if (!it.isIntersecting) { return; }
          var card = it.target;
          if (card.dataset.loaded === "1") { return; }
          card.dataset.loaded = "1";
          var ent = card.__flEntry;
          if (!ent) { return; }
          fillThumb(card, ent);
          try { obs.unobserve(card); } catch (e) { }
        });
      }, { root: strip, rootMargin: "48px", threshold: .10 });
    }
    list.forEach(function (e) {
      var card = document.createElement("button");
      card.type = "button";
      card.className = "flm-preset-card" + (e.name === headName ? " on" : "");
      card.innerHTML = '<div class="thumb"><span class="ph">—</span></div><b>' + h(e.name) + '</b><em>' + h(e.fam || e.cat || "精选胶片") + '</em>';
      card.__flEntry = e;
      card.onclick = function () {
        Array.prototype.forEach.call(strip.querySelectorAll(".flm-preset-card"), function (x) { x.classList.remove("on"); });
        card.classList.add("on");
        applyFilm(e, null);
        var hn = $("flmPresetHeadName");
        if (hn) { hn.textContent = e.name; }
      };
      strip.appendChild(card);
      if (obs) { obs.observe(card); }
      else { fillThumb(card, e); }
    });
    state.filmObs = obs;
  }

  // ---------------- Step 2 ----------------
  function entries() {
    try { return (root.__fl && root.__fl.mobileEntries) ? root.__fl.mobileEntries() : []; }
    catch (e) { return []; }
  }
  function matchesQuery(e) {
    var q = String(state.q || "").trim().toLowerCase();
    if (!q) { return true; }
    var hay = [e && e.name, e && e.cat, e && e.fam, e && e.tag, e && e.desc].join(" ").toLowerCase();
    return q.split(/\s+/).every(function (part) { return !part || hay.indexOf(part) >= 0; });
  }
  function entryBrand(e) {
    var cat = String((e && e.cat) || "").trim();
    if (!cat) { return "其他"; }
    if (cat.indexOf("柯达") >= 0) { return "柯达"; }
    if (cat.indexOf("富士") >= 0) { return "富士"; }
    if (cat.indexOf("VSCO") >= 0) { return "VSCO 模拟"; }
    if (cat.indexOf("宝丽来") >= 0) { return "拍立得"; }
    if (cat.indexOf("爱克发") >= 0 || cat.indexOf("伊尔福") >= 0) { return "Agfa / 伊尔福"; }
    if (cat.indexOf("电影") >= 0 || cat.indexOf("Cine") >= 0) { return "CineStill"; }
    if (cat.indexOf("徕卡") >= 0) { return "徕卡"; }
    if (cat.indexOf("Lomo") >= 0 || cat.indexOf("Lomography") >= 0) { return "Lomo"; }
    if (cat.indexOf("自研") >= 0) { return "自研"; }
    return cat.split(/\s+/)[0] || "其他";
  }
  function brandList() {
    var counts = {};
    entries().forEach(function (e) {
      var b = entryBrand(e);
      counts[b] = (counts[b] || 0) + 1;
    });
    return Object.keys(counts).sort(function (a, b) {
      if (a === "自研") { return 1; }
      if (b === "自研") { return -1; }
      return counts[b] - counts[a];
    }).map(function (b) { return { id: b, label: b, n: counts[b] }; });
  }
  var STYLE_LABELS = {
    "暖调复古": "复古暖调", "冷调清透": "冷调通透", "日系淡雅": "日系清透",
    "浓郁反转": "反转正片", "黑白银盐": "黑白银盐", "暗调夜景": "电影感暗夜",
    "褪色空气": "褪色空气", "青橙电影": "电影感青橙"
  };
  function entryStyle(e) {
    var fam = String((e && (e.fam || e.tag)) || "").trim();
    return fam || "其他";
  }
  function styleList() {
    var counts = {};
    entries().forEach(function (e) {
      var s = entryStyle(e);
      if (s === "自研" || s === "其他" || s === "") { return; }
      counts[s] = (counts[s] || 0) + 1;
    });
    return Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; })
      .map(function (s) { return { id: s, label: STYLE_LABELS[s] || s, n: counts[s] }; });
  }
  function matchesBrandStyle(e) {
    if (state.brand !== "all" && entryBrand(e) !== state.brand) { return false; }
    if (state.style !== "all" && entryStyle(e) !== state.style) { return false; }
    return true;
  }
  function filterEntries(filter) {
    var all = entries();
    var out;
    if (filter === "all" || filter === "recipes") { out = all.slice(); }
    else if (filter === "top") {
      out = [];
      TOP14.forEach(function (name) {
        var hit = all.filter(function (e) { return e.name === name; })[0];
        if (hit) { out.push(hit); }
      });
      if (out.length < 14) { all.forEach(function (e) { if (out.length < 14 && out.indexOf(e) < 0) { out.push(e); } }); }
      out = out.slice(0, 14);
    } else if (filter === "self") { out = all.filter(function (e) { return !!e.self; }); }
    else if (filter === "bw") { out = all.filter(function (e) { return e.fam === "黑白银盐"; }); }
    else if (filter === "cine") { out = all.filter(function (e) { return String(e.cat || "").indexOf("电影") >= 0; }); }
    else { out = all.slice(); }
    return out.filter(matchesBrandStyle).filter(matchesQuery);
  }
  function recipes() {
    try { return (root.__fl && root.__fl.recipes) ? (root.__fl.recipes() || []) : []; }
    catch (e) { return []; }
  }
  function paintFilmStrip() {
    var strip = $("flmFilmStrip");
    if (!strip) { return; }
    if (el.sheet) {
      el.sheet.classList.toggle("grid-mode", state.view === "grid");
      if (el.root) { el.root.classList.toggle("sheet-grid", state.view === "grid"); }
    }
    if (state.filmObs) { try { state.filmObs.disconnect(); } catch (e) { } state.filmObs = null; }
    strip.innerHTML = "";
    strip.classList.toggle("grid", state.view === "grid");
    var viewBtn = $("flmFilmView");
    if (viewBtn) { viewBtn.textContent = state.view === "grid" ? "☰ 横滑" : "▦ 网格"; viewBtn.classList.toggle("on", state.view === "grid"); }
    var all = entries();
    var count = $("flmFilmCount");
    if (state.filter === "recipes") {
      var rl = recipes().filter(function (r) { return matchesQuery({ name: r.name, cat: "我的配方", fam: "", tag: r.at || "" }); });
      if (count) { count.textContent = "我的配方 " + rl.length + " 条 · 整库 " + all.length + " 张"; }
      if (!rl.length) { strip.innerHTML = '<div class="flm-note">还没有保存的配方。调好一张后，在电脑端「我的配方」点保存。</div>'; return; }
      rl.forEach(function (r) {
        var card = document.createElement("button");
        card.type = "button"; card.className = "flm-film flm-recipe";
        card.innerHTML = '<div class="thumb">' + (r.thumb ? '<img src="' + h(r.thumb) + '" alt="">' : '<span class="ph">RC</span>') + '</div><b>' + h(r.name || "未命名") + '</b>';
        card.onclick = function () { applyRecipeCard(r, card); };
        strip.appendChild(card);
      });
      return;
    }
    var list = filterEntries(state.filter);
    var scope = [];
    if (state.brand !== "all") { scope.push(state.brand); }
    if (state.style !== "all") { scope.push(STYLE_LABELS[state.style] || state.style); }
    if (count) {
      count.textContent = (scope.length ? scope.join(" · ") + " · " : "") +
        "当前 " + list.length + " 张 · 整库 " + all.length + " 张";
    }
    if (!list.length) { strip.innerHTML = '<div class="flm-note">没有匹配的胶片。点一下已选品牌或风格取消筛选，或清空搜索。</div>'; return; }
    var px = state.view === "grid" ? 120 : 72;
    var obs = null;
    if (root.IntersectionObserver) {
      obs = new IntersectionObserver(function (items) {
        items.forEach(function (it) {
          if (!it.isIntersecting) { return; }
          var card = it.target;
          if (card.dataset.loaded === "1") { obs.unobserve(card); return; }
          card.dataset.loaded = "1";
          var e = card.__flEntry;
          if (!e) { return; }
          var p = (root.__fl.mobileThumb ? root.__fl.mobileThumb(e, px) : Promise.resolve(null));
          Promise.resolve(p).then(function (url) {
            if (!url) { return; }
            var ph = card.querySelector(".ph");
            if (ph) { ph.outerHTML = '<img src="' + url + '" alt="' + h(e.name) + '">'; }
          });
        });
      }, { root: strip, rootMargin: "80px", threshold: .06 });
    }
    list.forEach(function (e) {
      var card = document.createElement("button");
      card.type = "button";
      card.className = "flm-film" + (e.name === activeName() ? " on" : "");
      card.innerHTML = '<div class="thumb"><span class="ph">—</span></div><b>' + h(e.name) + '</b>';
      card.__flEntry = e;
      card.onclick = function () { applyFilm(e, card); };
      strip.appendChild(card);
      if (obs) { obs.observe(card); }
      else {
        (function (c, ent) {
          (root.__fl.mobileThumb ? root.__fl.mobileThumb(ent, px) : Promise.resolve(null)).then(function (url) {
            if (url) { c.querySelector(".thumb").innerHTML = '<img src="' + url + '" alt="">'; }
          });
        })(card, e);
      }
    });
    state.filmObs = obs;
  }
  function renderStep2(body) {
    var all = entries();
    var filters = [["top", "精选 14"], ["all", "全部 " + all.length], ["recipes", "我的配方"]];
    var brands = brandList();
    var styles = styleList();
    body.innerHTML =
      '<div class="flm-cap-row flm-cap-scroll flm-film-filters" id="flmFilmFilters">' + filters.map(function (f) {
        return '<button class="flm-cap ' + (state.filter === f[0] ? "on" : "") + '" data-filter="' + f[0] + '">' + h(f[1]) + '</button>';
      }).join("") +
        '<span class="flm-filter-sep">品牌</span>' +
        brands.map(function (b) {
          return '<button class="flm-cap flm-brand' + (state.brand === b.id ? " on" : "") + '" data-brand="' + h(b.id) + '">' + h(b.label) + '</button>';
        }).join("") +
        '<span class="flm-filter-sep">风格</span>' +
        '<button class="flm-cap flm-style' + (state.style === "all" ? " on" : "") + '" data-style="all">全部</button>' +
        styles.map(function (s) {
          return '<button class="flm-cap flm-style' + (state.style === s.id ? " on" : "") + '" data-style="' + h(s.id) + '">' + h(s.label) + '</button>';
        }).join("") + '</div>' +
      '<div class="flm-filmstrip" id="flmFilmStrip"></div>' +
      '<div class="flm-note" id="flmFilmCount" style="display:none;"></div>';
    Array.prototype.forEach.call(body.querySelectorAll("[data-filter]"), function (b) {
      b.onclick = function () {
        state.filter = b.dataset.filter;
        if (state.filter === "recipes") {
          state.q = "";
          var sb = $("flmFilmSearch");
          if (sb) { sb.value = ""; }
        }
        Array.prototype.forEach.call(body.querySelectorAll("[data-filter]"), function (x) { x.classList.toggle("on", x === b); });
        paintFilmStrip();
      };
    });
    Array.prototype.forEach.call(body.querySelectorAll("[data-brand]"), function (b) {
      b.onclick = function () {
        state.brand = state.brand === b.dataset.brand ? "all" : b.dataset.brand;
        Array.prototype.forEach.call(body.querySelectorAll("[data-brand]"), function (x) { x.classList.toggle("on", x.dataset.brand === state.brand); });
        paintFilmStrip();
      };
    });
    Array.prototype.forEach.call(body.querySelectorAll("[data-style]"), function (b) {
      b.onclick = function () {
        state.style = b.dataset.style;
        Array.prototype.forEach.call(body.querySelectorAll("[data-style]"), function (x) { x.classList.toggle("on", x === b); });
        paintFilmStrip();
      };
    });
    var qEl = $("flmFilmSearch");
    if (qEl) {
      qEl.oninput = function () { state.q = qEl.value; paintFilmStrip(); };
      qEl.onkeydown = function (ev) { if (ev.key === "Escape") { state.q = ""; qEl.value = ""; paintFilmStrip(); } };
    }
    var vBtn = $("flmFilmView");
    if (vBtn) {
      vBtn.onclick = function () {
        state.view = state.view === "grid" ? "strip" : "grid";
        paintFilmStrip();
      };
    }
    paintFilmStrip();
  }
  function applyRecipeCard(r, card) {
    if (!r || !root.__fl || !root.__fl.applyRecipeById) { return; }
    toast("套用配方 · " + (r.name || "未命名"), 1400);
    try {
      var ok = root.__fl.applyRecipeById(r.id);
      if (!ok) { toast("配方已失效", 1600); return; }
      Array.prototype.forEach.call((el.body || document).querySelectorAll(".flm-recipe"), function (b) { b.classList.remove("on"); });
      if (card) { card.classList.add("on"); }
      updateChrome();
      if (state.step === 3) { refreshFramePreview(); }
      if (state.step === 4) { refreshSavePreview(); }
      toast("已套用 " + (r.name || "配方"), 1400);
    } catch (e) { toast("套用失败：" + (e && e.message ? e.message : e), 2000); }
  }
  function applyFilm(e, card) {
    if (!e || !root.__fl) { return; }
    toast("显影中 · " + e.name, 1600);
    Promise.resolve(root.__fl.applyEntry(e)).then(function (res) {
      if (res) {
        Array.prototype.forEach.call((el.body || document).querySelectorAll(".flm-film"), function (b) { b.classList.remove("on"); });
        if (card) { card.classList.add("on"); }
        toast("已选 " + res.name, 1400);
        updateChrome();
        if (state.step === 4) { setTimeout(refreshSavePreview, 50); }
      } else { toast("该胶片加载失败", 1800); }
    }).catch(function (err) { toast("加载失败：" + (err && err.message ? err.message : err), 2000); });
  }

  // ---------------- Step 3 ----------------
  function renderStep3(body) {
    body.innerHTML =
      '<div class="flm-panel" id="flmCapPanel"></div>' +
      '<div class="flm-cap-row" id="flmCaps" role="tablist" aria-label="显影参数">' + CAPS.map(function (c) {
        return '<button class="flm-cap ' + (state.cap === c.k ? "on" : "") + '" data-cap="' + c.k + '" role="tab" aria-selected="' + (state.cap === c.k ? "true" : "false") + '">' + c.label + '</button>';
      }).join("") + '</div>';
    Array.prototype.forEach.call(body.querySelectorAll("[data-cap]"), function (b) {
      b.onclick = function () {
        state.cap = b.dataset.cap;
        Array.prototype.forEach.call(body.querySelectorAll("[data-cap]"), function (x) {
          var on = x === b;
          x.classList.toggle("on", on);
          x.setAttribute("aria-selected", on ? "true" : "false");
        });
        renderCapPanel();
      };
    });
    renderCapPanel();
  }
  function renderCapPanel() {
    var panel = $("flmCapPanel");
    if (!panel) { return; }
    var c = CAPS.filter(function (x) { return x.k === state.cap; })[0] || CAPS[0];
    var pc = $(c.id);
    var cur = pc ? pc.value : (c.k === "exp" ? 0 : (c.k === "grain" || c.k === "vig" ? 22 : (c.k === "conc" ? 100 : 0)));
    var zero = c.min < 0 ? 0 : c.min;
    panel.innerHTML =
      '<div class="flm-slider-box' + (Math.abs(Number(cur) - zero) < 1e-6 ? " at-zero" : "") + '" id="flmCapBox">' +
        '<div class="flm-bubble" id="flmBubble"></div>' +
        '<div class="flm-slider-top"><span>' + c.label + '</span><b id="flmCapVal">' + c.fmt(cur) + '</b><button type="button" class="flm-capreset" id="flmCapReset" aria-label="' + c.label + '复位">复位</button></div>' +
        '<input id="flmCapRange" type="range" min="' + c.min + '" max="' + c.max + '" step="1" value="' + cur + '" aria-label="' + c.label + '" data-zero="' + zero + '">' +
        rangeScale(c) +
      '</div>';
    var input = $("flmCapRange"), bubble = $("flmBubble"), lab = $("flmCapVal"), box = $("flmCapBox");
    var lastTap = 0;
    function show(v, force) {
      var txt = c.fmt(v);
      if (lab) { lab.textContent = txt; }
      if (input) { input.setAttribute("aria-valuetext", txt); }
      if (box) { box.classList.toggle("at-zero", Math.abs(Number(v) - zero) < 1e-6); }
      if (bubble) {
        bubble.textContent = txt;
        var pct = ((Number(v) - c.min) / (c.max - c.min)) * 100;
        bubble.style.left = Math.max(7, Math.min(93, pct)) + "%";
        if (force) { bubble.classList.add("on"); }
      }
    }
    function applyValue(v, commit, force) {
      var x = Number(v);
      if (c.min < 0 && Math.abs(x) <= 1) { x = 0; }
      show(x, force);
      if (pc) {
        pc.value = String(x);
        pc.dispatchEvent(new Event("input", { bubbles: true }));
        if (commit) { pc.dispatchEvent(new Event("change", { bubbles: true })); }
      }
      if (commit && root.__fl && root.__fl.commitHistory) {
        try { root.__fl.commitHistory(); } catch (e) { }
      }
    }
    function resetZero() {
      if (!input) { return; }
      input.value = String(zero);
      applyValue(zero, true, true);
      if (box) {
        box.classList.add("zero-hit");
        setTimeout(function () { box.classList.remove("zero-hit"); }, 330);
      }
      setTimeout(syncQuick, 0); scheduleFramePreview();
      toast(c.label + " 归零", 900);
    }
    show(cur, false);
    if (input) {
      input.addEventListener("pointerdown", function () { if (bubble) { bubble.classList.add("on"); } });
      input.addEventListener("input", function () { applyValue(input.value, false, true); });
      input.addEventListener("keydown", function (ev) {
        var dir = (ev.key === "ArrowRight" || ev.key === "ArrowUp") ? 1 : (ev.key === "ArrowLeft" || ev.key === "ArrowDown") ? -1 : 0;
        if (!dir) { return; }
        ev.preventDefault();
        var step = ev.shiftKey ? 10 : 1;
        var next = Math.max(c.min, Math.min(c.max, Math.round(Number(input.value) + dir * step)));
        input.value = String(next);
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
      });
      function commitCap() {
        applyValue(input.value, true, true);
        setTimeout(syncQuick, 0);
        scheduleFramePreview();
      }
      input.addEventListener("change", function () {
        commitCap();
        if (bubble) { setTimeout(function () { bubble.classList.remove("on"); }, 700); }
      });
      input.addEventListener("pointerup", function () {
        commitCap();
        if (bubble) { setTimeout(function () { bubble.classList.remove("on"); }, 600); }
      });
    }
    if (box) {
      box.ondblclick = function (ev) { ev.preventDefault(); resetZero(); };
      var resetBtn = $("flmCapReset");
      if (resetBtn) {
        resetBtn.onclick = function (ev) { ev.preventDefault(); ev.stopPropagation(); resetZero(); };
      }
      var top = box.querySelector(".flm-slider-top");
      if (top) {
        top.addEventListener("pointerdown", function (ev) {
          if (ev.target && ev.target.closest && ev.target.closest('input[type="range"], button')) { return; }
          var t = performance.now();
          if (t - lastTap < 330) { ev.preventDefault(); resetZero(); lastTap = 0; }
          else { lastTap = t; }
        });
      }
    }
  }

  // ---------------- Step 4 ----------------
  function pcFrameId() {
    var on = $("frameOn") ? $("frameOn").checked : false;
    var id = $("selFrame") ? $("selFrame").value : "none";
    return on ? id : "none";
  }
  function renderStep4(body) {
    var frame = pcFrameId();
    var stamp = $("stampOn") ? $("stampOn").checked : false;
    var textOn = $("textOn") ? $("textOn").checked : false;
    // ★ R12-M9：字体按需加载。没开文字时不把整套大字体吃进渲染进程；
    //   只有「文字已启用」才加载选中的正文字体，日期章单独加载 date 字体。
    if (root.FLFontPack) {
      if (textOn) { FLFontPack.ensureUsed($("textFont") ? $("textFont").value : "sans", stamp).then(function () { scheduleFramePreview(); }); }
      else if (stamp) { FLFontPack.ensure("date").then(function () { scheduleFramePreview(); }); }
    }
    var textVal = $("textVal") ? $("textVal").value : "";
    var pos = $("textPos") ? $("textPos").value : "br";
    var font = $("textFont") ? $("textFont").value : "sans";
    var color = $("textColor") ? $("textColor").value : "ivory";
    var size = $("textSize") ? $("textSize").value : 50;
    var opacity = $("textOpacity") ? $("textOpacity").value : 82;
    var frameLabel = (FRAME5.filter(function (f) { return f.id === frame; })[0] || { label: "无框" }).label;
    body.innerHTML =
      '<div class="flm-frame-row" id="flmFrames">' + FRAME5.map(function (f) {
        return '<button class="' + (frame === f.id ? "on" : "") + '" data-frame="' + f.id + '"><span class="flm-frame-glyph ' + f.glyph + '"></span><em>' + f.label + '</em></button>';
      }).join("") + '</div>' +
      '<details class="flm-more" id="flmFrameMore"><summary>边框与日期 <span class="flm-more-state">' + h(frameLabel) + (stamp ? " · 日期" : "") + '</span></summary>' +
        '<div class="flm-more-body">' +
          '<label class="flm-switch" style="min-height:44px;"><span>日期印记</span><input id="flmStampOn" type="checkbox"' + (stamp ? " checked" : "") + '></label>' +
        '</div>' +
      '</details>' +
      '<details class="flm-more" id="flmTextMore"><summary>自定义文字 · 位置 / 字体 / 颜色 <span class="flm-more-state">' + (textOn ? "已启用" : "未启用") + '</span></summary>' +
        '<div class="flm-more-body">' +
          '<label class="flm-switch" style="min-height:44px;"><span>文字水印</span><input id="flmTextOn" type="checkbox"' + (textOn ? " checked" : "") + '></label>' +
          '<textarea id="flmTextVal" placeholder="署名 / 拍摄地 / 器材；可用 {FILM} 与 {DATE}"' + (textOn ? "" : " disabled") + '>' + h(textVal) + '</textarea>' +
          '<div class="flm-quick-words" id="flmQuickWords">' +
            '<button type="button" data-exif="camera">读取相机型号</button>' +
            '<button type="button" data-exif="params">参数全显</button>' +
            '<button type="button" data-word="Shot on Film · {DATE}">Shot on Film · {DATE}</button>' +
            '<button type="button" data-word="FilmLab · {FILM}">FilmLab · {FILM}</button>' +
            '<button type="button" data-word="{FILM} · 安阳">{FILM} · 安阳</button>' +
          '</div>' +
          '<div class="flm-cap-row" style="padding-top:4px;">' +
            '<button class="flm-cap" data-insert="{FILM}">+ {FILM}</button>' +
            '<button class="flm-cap" data-insert="{DATE}">+ {DATE}</button>' +
            '<select id="flmTextPos" style="min-width:132px;">' +
              ['br','bl','tr','tl','bc','frameBottom'].map(function (p) { return '<option value="' + p + '"' + (pos === p ? " selected" : "") + '>' + ({br:"右下",bl:"左下",tr:"右上",tl:"左上",bc:"底部居中",frameBottom:"相框底边"})[p] + '</option>'; }).join("") +
            '</select>' +
          '</div>' +
          '<select id="flmTextFont" style="width:100%;min-height:40px;margin:0 0 4px;">' +
              [["serif","人文宋体 Serif"],["sans","现代无衬线 Sans"],["geo","几何无衬线 Geo"],["mono","机械等宽 Mono"],["date","数码管日期 Date"]].map(function (f) { return '<option value="' + f[0] + '"' + (font === f[0] ? " selected" : "") + '>' + f[1] + '</option>'; }).join("") +
          '</select>' +
          '<div class="flm-swatches" id="flmTextColors">' + COLORS.map(function (c) {
            return '<button class="flm-swatch ' + (color === c.k ? " on" : "") + '" data-color="' + c.k + '" style="--sw:' + c.sw + '" title="' + c.label + '"></button>';
          }).join("") + '<input id="flmTextCustom" type="color" value="' + h(($("textCustom") ? $("textCustom").value : "#efe7d8")) + '" title="自定义色" style="width:44px;min-height:44px;padding:2px;border-radius:8px;"></div>' +
          '<div class="flm-slider-box" style="margin-top:5px;"><div class="flm-slider-top"><span>字号</span><b id="flmTextSizeLab">' + size + '</b></div><input id="flmTextSize" type="range" min="10" max="110" step="1" value="' + size + '"></div>' +
          '<div class="flm-slider-box"><div class="flm-slider-top"><span>透明度</span><b id="flmTextOpacityLab">' + opacity + '</b></div><input id="flmTextOpacity" type="range" min="0" max="100" step="1" value="' + opacity + '"></div>' +
        '</div>' +
      '</details>';
    Array.prototype.forEach.call(body.querySelectorAll("[data-frame]"), function (b) {
      b.onclick = function () {
        var id = b.dataset.frame;
        Array.prototype.forEach.call(body.querySelectorAll("[data-frame]"), function (x) { x.classList.toggle("on", x === b); });
        if (id === "none") { fire("frameOn", "change", false); }
        else { fire("frameOn", "change", true); fire("selFrame", "change", id); }
        var fm = $("flmFrameMore");
        var fs = fm ? fm.querySelector(".flm-more-state") : null;
        if (fs) { fs.textContent = b.textContent + (($("flmStampOn") && $("flmStampOn").checked) ? " · 日期" : ""); }
        scheduleFramePreview();
      };
    });
    var stampOn = $("flmStampOn");
    if (stampOn) { stampOn.onchange = function () { fire("stampOn", "change", stampOn.checked); var fm = $("flmFrameMore"); var fs = fm ? fm.querySelector(".flm-more-state") : null; var on = document.querySelector("#flmFrames .on"); if (fs) { fs.textContent = (on ? on.textContent : "无框") + (stampOn.checked ? " · 日期" : ""); } scheduleFramePreview(); }; }
    var tOn = $("flmTextOn");
    var more = $("flmTextMore");
    var frameMore = $("flmFrameMore");
    // 互斥手风琴：只展开一块；相框选择行独立吸顶，不会被另一块顶出视野。
    if (frameMore && more) {
      var syncTextBox = function () {
        if (el.sheet) { el.sheet.classList.toggle("text-open", !!more.open); }
        if (el.root) { el.root.classList.toggle("sheet-text", !!more.open); }
      };
      frameMore.addEventListener("toggle", function () { if (frameMore.open && more.open) { more.open = false; } syncTextBox(); });
      more.addEventListener("toggle", function () { if (more.open && frameMore.open) { frameMore.open = false; } syncTextBox(); });
      if (textOn) { more.open = true; frameMore.open = false; }
      else if (stamp) { frameMore.open = true; more.open = false; }
      syncTextBox();
    }
    if (tOn) {
      tOn.onchange = function () {
        fire("textOn", "change", tOn.checked);
        var txt = $("flmTextVal");
        if (txt) { txt.disabled = !tOn.checked; }
        if (more) {
          if (tOn.checked) { more.open = true; if (frameMore) { frameMore.open = false; } }
          var st = more.querySelector(".flm-more-state"); if (st) { st.textContent = tOn.checked ? "已启用" : "未启用"; }
        }
        scheduleFramePreview();
      };
    }
    var txt = $("flmTextVal");
    if (txt) {
      txt.oninput = function () { fire("textVal", "change", txt.value); scheduleFramePreview(); };
      txt.onchange = function () { fire("textVal", "change", txt.value); scheduleFramePreview(); };
    }
    Array.prototype.forEach.call(body.querySelectorAll("[data-insert]"), function (b) {
      b.onclick = function () {
        if (!txt) { return; }
        txt.value = (txt.value || "") + b.dataset.insert;
        fire("textVal", "change", txt.value);
        txt.focus();
        scheduleFramePreview();
      };
    });
    Array.prototype.forEach.call(body.querySelectorAll("[data-exif]"), function (b) {
      b.onclick = function () {
        var im = currentImg();
        var ex = im && im.__exif;
        if (!ex) { toast("这张照片没有可读的 EXIF（非 JPEG 或已剥离）", 2000); return; }
        if (!txt) { return; }
        if (tOn && !tOn.checked) { tOn.checked = true; fire("textOn", "change", true); txt.disabled = false; }
        if (more) { more.open = true; if (frameMore) { frameMore.open = false; } }
        txt.value = b.dataset.exif === "camera" ? (ex.camera || ex.model || ex.make || "未知机身") : (ex.line || [ex.camera, ex.params].filter(Boolean).join(" · "));
        fire("textVal", "change", txt.value);
        var sd = $("stampDate");
        if (sd && ex.date) { sd.value = ex.date; fire("stampDate", "change", ex.date); }
        scheduleFramePreview();
        toast(b.dataset.exif === "camera" ? "已填入相机型号" : "已填入 EXIF 参数", 1200);
      };
    });
    Array.prototype.forEach.call(body.querySelectorAll("[data-word]"), function (b) {
      b.onclick = function () {
        if (!txt) { return; }
        if (tOn && !tOn.checked) {
          tOn.checked = true;
          fire("textOn", "change", true);
          txt.disabled = false;
        }
        if (more) {
          more.open = true;
          if (frameMore) { frameMore.open = false; }
          var st = more.querySelector(".flm-more-state"); if (st) { st.textContent = "已启用"; }
        }
        txt.value = b.dataset.word;
        fire("textVal", "change", txt.value);
        try { txt.focus({ preventScroll: true }); } catch (e) { }
        scheduleFramePreview();
        toast("已填入快捷词", 1200);
      };
    });
    var posEl = $("flmTextPos"), fontEl = $("flmTextFont");
    if (posEl) { posEl.onchange = function () { fire("textPos", "change", posEl.value); scheduleFramePreview(); }; }
    if (fontEl) { fontEl.onchange = function () { fire("textFont", "change", fontEl.value); if (root.FLFontPack) { FLFontPack.ensure(fontEl.value).then(function () { scheduleFramePreview(); }); } else { scheduleFramePreview(); } }; }
    Array.prototype.forEach.call(body.querySelectorAll("[data-color]"), function (b) {
      b.onclick = function () {
        Array.prototype.forEach.call(body.querySelectorAll("[data-color]"), function (x) { x.classList.toggle("on", x === b); });
        fire("textColor", "change", b.dataset.color);
        scheduleFramePreview();
      };
    });
    var custom = $("flmTextCustom");
    if (custom) { custom.oninput = function () { fire("textColor", "change", "custom"); fire("textCustom", "change", custom.value); scheduleFramePreview(); }; }
    var sizeEl = $("flmTextSize"), sizeLab = $("flmTextSizeLab");
    if (sizeEl) {
      sizeEl.oninput = function () {
        if (sizeLab) { sizeLab.textContent = sizeEl.value; }
        fire("textSize", "change", sizeEl.value);
        scheduleFramePreview();
      };
    }
    var opEl = $("flmTextOpacity"), opLab = $("flmTextOpacityLab");
    if (opEl) {
      opEl.oninput = function () {
        if (opLab) { opLab.textContent = opEl.value; }
        fire("textOpacity", "change", opEl.value);
        scheduleFramePreview();
      };
    }
    setTimeout(refreshFramePreview, 30);
  }
  function framePreviewWanted() {
    if (state.tab) { return false; }
    return state.step === 3 || state.step === 4;
  }
  function syncStagePreview() {
    var cv = el.stagePreview;
    syncTexturePreview();
    if (!cv) { return; }
    var want = framePreviewWanted() && !!currentImg();
    if (want) {
      cv.classList.add("on");
      if (el.stage) { el.stage.classList.add("has-preview"); }
      scheduleFramePreview();
    } else {
      cv.classList.remove("on");
      if (el.stage) { el.stage.classList.remove("has-preview"); }
    }
  }
  function scheduleFramePreview() {
    if (frameTimer) { clearTimeout(frameTimer); }
    frameTimer = setTimeout(refreshFramePreview, 140);
  }
  function syncTexturePreview() {
    if (!root.FLTexturePack) { return null; }
    var cv = $("glCanvas");
    if (!cv || !currentImg()) { FLTexturePack.hidePreview(); return null; }
    return FLTexturePack.preview(cv, FLTexturePack.config());
  }
  function refreshFramePreview() {
    var cv = el.stagePreview;
    if (!cv || !root.__fl || !root.__fl.composeSmall) { return; }
    if (!framePreviewWanted() || !currentImg()) { cv.classList.remove("on"); if (el.stage) { el.stage.classList.remove("has-preview"); } return; }
    try {
      var host = el.stageHost || el.stage;
      var base = (host && host.clientWidth) || (el.stage && el.stage.clientWidth) || 390;
      var width = Math.max(640, Math.min(1200, Math.round(base) * 2));
      var src = root.__fl.composeSmall(width);
      if (!src) { cv.classList.remove("on"); if (el.stage) { el.stage.classList.remove("has-preview"); } return; }
      cv.width = src.width; cv.height = src.height;
      var ctx = cv.getContext("2d");
      ctx.clearRect(0, 0, cv.width, cv.height);
      ctx.drawImage(src, 0, 0);
      cv.classList.add("on");
      if (el.stage) { el.stage.classList.add("has-preview"); }
    } catch (e) { cv.classList.remove("on"); if (el.stage) { el.stage.classList.remove("has-preview"); } }
  }
  function showResult(url, name, saved) {
    if (!el.result || !url) { return false; }
    lastResultUrl = url;
    lastResultName = name || lastResultName || "Filmlab.jpg";
    lastSavedUri = (saved && saved.uri) || "";
    if (el.resultImg) { el.resultImg.src = url; }
    if (el.resultTitle) { el.resultTitle.textContent = lastSavedUri ? "已存至系统相册" : "成片已生成"; }
    if (el.resultTip) {
      el.resultTip.textContent = lastSavedUri
        ? "Pictures/FilmLab · 可直接分享或再次下载"
        : "长按图片保存到手机相册";
    }
    if (el.resultShare) {
      var canShare = !!(lastSavedUri && root.FLMobileBridge && typeof root.FLMobileBridge.shareImage === "function");
      el.resultShare.style.display = canShare ? "" : "none";
    }
    el.result.classList.add("on");
    return true;
  }
  function hideResult() {
    if (el.result) { el.result.classList.remove("on"); }
  }
  function bridgeAccepted(res) {
    if (res == null) { return true; }
    if (typeof res === "object") { return res.ok !== false; }
    var s = String(res);
    try { var o = JSON.parse(s); return !o || o.ok !== false; } catch (e) { }
    return s.indexOf('"ok":false') < 0 && s.indexOf("ERROR") !== 0;
  }
  function bridgeObject(res) {
    if (res && typeof res === "object") { return res; }
    try { return JSON.parse(String(res)) || null; } catch (e) { return null; }
  }
  function applySavedUri(savedUri, name) {
    if (!savedUri) { return; }
    lastSavedUri = savedUri;
    if (el.resultTitle) { el.resultTitle.textContent = "已存至系统相册"; }
    if (el.resultTip) { el.resultTip.textContent = "Pictures/FilmLab · 可直接分享或再次下载"; }
    if (el.resultShare) { el.resultShare.style.display = ""; }
    if (name) { lastResultName = name; }
  }
  function downloadUrl(url, fname) {
    if (!url) { return; }
    if (root.FLMobileBridge && typeof root.FLMobileBridge.saveImage === "function") {
      try {
        var r = root.FLMobileBridge.saveImage(url, fname || "Filmlab.jpg", "image/jpeg");
        Promise.resolve(r).then(function (res) {
          if (!bridgeAccepted(res)) { throw new Error("native rejected"); }
          var o = bridgeObject(res);
          if (o && o.uri) { applySavedUri(o.uri, fname); }
          else if (lastResultUrl) { showResult(lastResultUrl, lastResultName || fname, o || {}); }
          toast("已存至系统相册 Pictures/FilmLab", 1800);
        }).catch(function () { toast("原生保存失败，请长按图片保存", 2200); });
        return;
      } catch (e) { }
    }
    fallbackDownload(url, fname || "Filmlab.jpg");
  }

  // ---------------- Step 5 ----------------
  function saveUrlToAlbum(url, name) {
    return new Promise(function (resolve) {
      try {
        var r = chunkedSave(url, name || "Filmlab.jpg", { source: "filmlab-m6-batch" });
        resolve(!!r);
      } catch (e) { resolve(false); }
    });
  }
  function setBatchProgress(done, total) {
    var st = $("flmSaveStatus");
    if (st) { st.textContent = "批量导出 " + done + " / " + total + " · 已完成"; }
    var b = $("flmBatchExport");
    if (b) { b.textContent = "批量导出全部（" + total + "张） · " + done + "/" + total; }
  }
  function renderStep5(body) {
    body.innerHTML =
      '<div class="flm-save-card">' +
        '<div class="flm-save-meta"><b id="flmSaveName">' + h(activeName()) + '</b><small id="flmSaveHint">' + (state.exportMode === "original" ? "原图全分辨率 · 分片写入" : "长边 1440px · JPG 92%") + '</small></div>' +
        '<div class="flm-export-opts" id="flmExportOpts">' +
          '<label><input type="radio" name="flmExport" value="1440"' + (state.exportMode !== "original" ? ' checked' : '') + '><b>高清 1440px</b><i>体积小，适合分享</i></label>' +
          '<label><input type="radio" name="flmExport" value="original"' + (state.exportMode === "original" ? ' checked' : '') + '><b>原图全分辨率</b><i>按原图长边导出</i></label>' +
        '</div>' +
      '</div>' +
      '<div class="flm-save-status" id="flmSaveStatus">中央大图就是成片效果；点「生成成片」出片。</div>' +
      '<button class="primary flm-save-now" id="flmSaveNow" type="button">生成成片</button>' +
      '<button class="flm-batch-export" id="flmBatchExport" type="button" style="display:' + ((root.__fl && root.__fl.queueInfo && root.__fl.queueInfo().n > 1) ? "block" : "none") + ';">批量导出全部（' + ((root.__fl && root.__fl.queueInfo) ? root.__fl.queueInfo().n : 1) + '张）</button>' +
      '<div class="flm-pack-row"><button type="button" id="flmPackOut">导出 .flpack 配方</button><button type="button" id="flmPackIn">导入 .flpack</button></div>' +
      '<input type="file" id="flmPackFile" accept=".flpack,.json" style="display:none;">';
    var bExp = $("flmBatchExport");
    if (bExp) { bExp.onclick = function () { if (root.__fl && root.__fl.exportQueueNow) { root.__fl.exportQueueNow(); } }; }
    var po = $("flmPackOut");
    if (po) { po.onclick = function () {
      try {
        var txt = root.__fl.packCurrentText();
        var a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob([txt], { type: "application/json" }));
        a.download = "FilmLab-" + nowDate() + ".flpack";
        document.body.appendChild(a); a.click();
        setTimeout(function () { if (a.parentNode) { a.parentNode.removeChild(a); } URL.revokeObjectURL(a.href); }, 900);
        toast("已导出 .flpack 配方", 1400);
      } catch (e) { toast("配方导出失败：" + e.message, 2200); }
    }; }
    var pi = $("flmPackIn"), pf = $("flmPackFile");
    if (pi && pf) { pi.onclick = function () { pf.click(); }; pf.onchange = function () {
      var f = pf.files && pf.files[0]; if (!f) { return; }
      var rd = new FileReader();
      rd.onload = function () { try { root.__fl.applyPack(rd.result); toast("已恢复 .flpack 配方", 1600); renderCurrent(); } catch (e) { toast("配方文件无效", 2200); } };
      rd.readAsText(f);
      pf.value = "";
    }; }
    var now = $("flmSaveNow");
    if (now) { now.onclick = savePhoto; }
    var opts = $("flmExportOpts");
    if (opts) {
      Array.prototype.forEach.call(opts.querySelectorAll('input[name="flmExport"]'), function (r) {
        r.onchange = function () {
          if (!r.checked) { return; }
          state.exportMode = r.value;
          var hint = $("flmSaveHint");
          if (hint) { hint.textContent = state.exportMode === "original" ? "原图全分辨率 · 分片写入" : "长边 1440px · JPG 92%"; }
        };
      });
    }
    setTimeout(refreshSavePreview, 40);
  }
  function refreshSavePreview() {
    if (!root.__fl || !currentImg()) { return; }
    var nm = $("flmSaveName"); if (nm) { nm.textContent = activeName(); }
    syncStagePreview();
  }
  function safeName(s) { return String(s || "FilmLab").replace(/[\\/:*?"<>|]+/g, "").replace(/\s+/g, "_").slice(0, 42) || "FilmLab"; }
  function dataUrlParts(url) {
    var m = /^data:([^;,]+);base64,([\s\S]+)$/.exec(String(url || ""));
    if (!m) { throw new Error("not a base64 data url"); }
    return { mime: m[1], b64: m[2].replace(/\s+/g, "") };
  }
  function chunkedSave(url, fname, meta) {
    var bridge = root.FLMobileBridge;
    if (!bridge || typeof bridge.beginSave !== "function" || typeof bridge.appendSaveChunk !== "function" || typeof bridge.commitSave !== "function") { return null; }
    var parts = dataUrlParts(url);
    var id = bridge.beginSave(fname, parts.mime || "image/jpeg", JSON.stringify(meta || {}));
    if (!bridgeAccepted(id)) { throw new Error("beginSave rejected"); }
    id = String(id);
    var committed = false;
    try {
      var chunkChars = 256 * 1024;
      for (var i = 0; i < parts.b64.length; i += chunkChars) {
        var s = parts.b64.slice(i, Math.min(parts.b64.length, i + chunkChars));
        if (!bridgeAccepted(bridge.appendSaveChunk(id, s))) { throw new Error("appendSaveChunk rejected"); }
      }
      var out = bridge.commitSave(id);
      if (!bridgeAccepted(out)) {
        var msg = "commitSave rejected";
        try { msg = (JSON.parse(String(out)) || {}).error || msg; } catch (e) { }
        throw new Error(msg);
      }
      committed = true;
      try { return JSON.parse(String(out)); } catch (e2) { return { ok: true, uri: "", raw: out }; }
    } finally {
      // 分片中断/MediaStore 拒绝时必须释放原生 SaveSession 与 temp，避免 B02 残留。
      if (!committed && typeof bridge.abortSave === "function") {
        try { bridge.abortSave(id); } catch (e3) { }
      }
    }
  }
  function savePhoto() {
    if (!root.__fl) { return; }
    if (!currentImg()) { toast("先导入一张照片", 1600); return; }
    if (state.saving) { toast("正在出片，稍等…", 1200); return; }
    state.saving = true;
    updateFoot();
    var status = $("flmSaveStatus");
    var original = state.exportMode === "original";
    var srcW = Number((currentImg() && currentImg().naturalWidth) || 1440);
    var srcH = Number((currentImg() && currentImg().naturalHeight) || 1440);
    var gs = root.__fl.geometryStats ? root.__fl.geometryStats() : null;
    if (gs && gs.outW && gs.outH) { srcW = gs.outW; srcH = gs.outH; }
    var srcMax = Math.max(srcW, srcH);
    // 真正按长边计算：高清模式最多 1440，原图模式就是原图长边；两者都不上采样小图。
    var targetEdge = original ? srcMax : Math.min(1440, srcMax);
    if (status) { status.textContent = "正在按长边 " + targetEdge + "px 渲染，JPG 92%…"; }
    setTimeout(function () {
      var url = null, info = null, degraded = false;
      try {
        var exp = root.__fl.fullExportPreview(targetEdge, original ? 2048 : 1024);
        if (exp && exp.url) { url = exp.url; info = exp; }
      } catch (e) { url = null; }
      if (!url) {
        try {
          var fallbackW = Math.max(1, Math.round(srcW * Math.min(1, targetEdge / srcMax)));
          var cv = root.__fl.composeSmall(fallbackW);
          url = cv.toDataURL("image/jpeg", 0.92);
          info = { w: cv.width, h: cv.height, degraded: true };
          degraded = true;
        } catch (e2) { url = null; }
      }
      if (!url) { state.saving = false; updateFoot(); if (status) { status.textContent = "出片失败：渲染没有返回画布"; } toast("出片失败", 1800); return; }
      var actualW = Number((info && info.w) || 0), actualH = Number((info && info.h) || 0);
      var actualMax = Math.max(actualW, actualH);
      // 伪报“原图成功”的根因：只看是否抛异常，不看真实输出尺寸。这里以实际长边
      // 与目标长边的比值判定降级（允许 1px 取整误差），原图/高清同一口径。
      if (actualMax > 0 && actualMax < targetEdge - 1) { degraded = true; }
      var shortMsg = original && degraded
        ? "原图受限 · 实际 " + actualW + "×" + actualH + "（目标长边 " + targetEdge + "）"
        : degraded
          ? "受限降级 · 实际 " + actualW + "×" + actualH
          : "完整尺寸 · " + actualW + "×" + actualH;
      var fname = "Filmlab_" + safeName(activeName()) + "_" + nowDate().replace(/-/g, "") + (original ? "_Full" : "") + ".jpg";
      var meta = { name: fname, mime: "image/jpeg", quality: 92, longEdge: targetEdge, actualW: actualW, actualH: actualH, actualMaxEdge: actualMax, tile: original ? 2048 : 1024, film: activeName(), date: nowDate(), full: original, degraded: degraded };
      try {
        var saved = chunkedSave(url, fname, meta);
        if (saved) {
          state.saving = false; updateFoot();
          lastSavedUri = saved.uri || "";
          if (status) {
            status.textContent = "已存至系统相册 Pictures/FilmLab · " + fname + " · " + shortMsg + " · JPG 92%";
          }
          showResult(url, fname, saved);
          toast((original ? "原图已存" : "高清已存") + " · " + shortMsg, 2200);
          return;
        }
      } catch (e3) {
        state.saving = false; updateFoot();
        if (status) { status.textContent = "原生分片写入失败：" + (e3.message || e3) + " · 已回退成片卡"; }
        toast("原生写入失败，已回退成片卡", 2200);
        showResult(url, fname);
        return;
      }
      state.saving = false;
      updateFoot();
      if (status) { status.textContent = "已生成 · " + fname + " · " + shortMsg + " · 长按大图可存相册"; }
      showResult(url, fname);
      toast("成片已生成 " + fname, 1800);
    }, 32);
  }
  function fallbackDownload(url, name) {
    var href = url, obj = null;
    try {
      if (url.indexOf("data:") === 0) {
        var comma = url.indexOf(",");
        var mime = url.slice(5, url.indexOf(";")) || "image/jpeg";
        var bin = atob(url.slice(comma + 1));
        var buf = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) { buf[i] = bin.charCodeAt(i); }
        obj = URL.createObjectURL(new Blob([buf], { type: mime }));
        href = obj;
      }
    } catch (e) { href = url; }
    var a = document.createElement("a");
    a.href = href; a.download = name; a.rel = "noopener";
    document.body.appendChild(a); a.click();
    setTimeout(function () {
      if (a.parentNode) { a.parentNode.removeChild(a); }
      if (obj) { try { URL.revokeObjectURL(obj); } catch (e2) { } }
    }, 1200);
  }

  // ---------------- 详细暗房 ----------------
  function openDetail() {
    if (!state.detailed) { toast("先在 ⚙ 设置里开启「详细暗房模式」", 2200); openSettings(); return; }
    showInlineAside("secCurve");
  }
  function setDetailed(on) {
    state.detailed = !!on;
    if (!state.detailed) { closeDetail(); }
    config.sheet.lrHeight = 0;
    if (el.setDetailed) { el.setDetailed.checked = state.detailed; }
    saveConfig();
    updateChrome();
    renderCurrent();
  }
  function setTheme(id) {
    if (!THEMES[id]) { return false; }
    config.theme = id; config.tokens = {};
    applyTheme(); saveConfig(); renderThemeButtons();
    toast(THEMES[id].label + " · 已换肤", 1300);
    return true;
  }
  function openFilmLibrary() {
    if (!root.FLFilmLibrary) { toast("全屏片库没有加载", 1600); return false; }
    root.FLFilmLibrary.open();
    return true;
  }
  function openPreset() {
    renderPresetList();
    if (el.preset) { el.preset.classList.add("on"); }
  }
  function closePreset() {
    if (el.preset) { el.preset.classList.remove("on"); }
  }
  function updateQueueStrip() {
    if (!el.queueStrip || !root.__fl || !root.__fl.queueInfo) { return; }
    var q = root.__fl.queueInfo();
    var nCount = q && q.n || 0;
    el.queueStrip.style.display = nCount > 1 ? "block" : "none";
    if (el.recipeBar) { el.recipeBar.style.display = nCount > 1 ? "flex" : "none"; }
    var t = el.queueToggle; if (t) { t.innerHTML = "底片 " + ((q && q.i || 0) + 1) + "/" + nCount + ' <i>▾</i>'; }
    if (!el.queueList) { return; }
    el.queueList.innerHTML = (q && q.names || []).map(function (nm, i) {
      return '<button type="button" class="' + (i === q.i ? "on" : "") + '" data-qidx="' + i + '">' + h(nm) + '</button>';
    }).join("");
    Array.prototype.forEach.call(el.queueList.querySelectorAll("[data-qidx]"), function (b) {
      b.onclick = function () { root.__fl.switchQueue(Number(b.dataset.qidx)); updateQueueStrip(); };
    });
  }
  function renderPresetList() {
    if (!el.presetGrid) { return; }
    var all = entries();
    var list = TOP14.map(function (name) { return all.filter(function (e) { return e.name === name; })[0]; }).filter(Boolean);
    if (list.length < 14) { all.forEach(function (e) { if (list.length < 14 && list.indexOf(e) < 0) { list.push(e); } }); }
    el.presetGrid.innerHTML = list.map(function (e) {
      return '<button type="button" class="flm-preset-card' + (e.name === activeName() ? " on" : "") + '" data-preset="' + h(e.name) + '"><b>' + h(e.name) + '</b><i>' + h(e.fam || e.cat || "精选胶片") + '</i></button>';
    }).join("");
    Array.prototype.forEach.call(el.presetGrid.querySelectorAll("[data-preset]"), function (b) {
      b.onclick = function () {
        var e = entries().filter(function (x) { return x.name === b.dataset.preset; })[0];
        if (e) { applyFilm(e, null); closePreset(); }
      };
    });
  }
  function openSettings() {
    if (el.setDetailed) { el.setDetailed.checked = state.detailed; }
    if (el.setHist) { el.setHist.checked = !!config.hist; }
    renderThemeButtons(); renderLayoutButtons(); applyTopIcons();
    el.settings.classList.add("on");
  }
  function closeSettings() { el.settings.classList.remove("on"); }

  // ---------------- 舞台手势 ----------------
  // 装裱/出片的可见预览与 GL 舞台共用同一个变换容器，拖/捏在预览上能直接看到。
  function gestureLayer() { return $("flmGestureLayer"); }
  function resetStageView() {
    var w = gestureLayer();
    if (w) { w.style.transform = "translate(0px,0px) scale(1)"; }
    var tag = $("zoomTag"); if (tag) { tag.style.display = "none"; }
  }
  function clampStagePan(panX, panY, zoom) {
    var host = el.stage || el.stageHost;
    var wrap = $("stageWrap");
    if (!host) { return { x: 0, y: 0 }; }
    var z = Math.max(1, Math.min(4, n(zoom, 1)));
    var pic = (el.stagePreview && el.stagePreview.classList.contains("on")) ? el.stagePreview : $("glCanvas");
    var baseW = pic ? pic.offsetWidth : (wrap ? wrap.offsetWidth : host.clientWidth);
    var baseH = pic ? pic.offsetHeight : (wrap ? wrap.offsetHeight : host.clientHeight);
    if (!baseW || !baseH) {
      baseW = wrap ? wrap.offsetWidth : host.clientWidth;
      baseH = wrap ? wrap.offsetHeight : host.clientHeight;
    }
    var maxX = Math.max(0, (baseW * z - host.clientWidth) / 2);
    var maxY = Math.max(0, (baseH * z - host.clientHeight) / 2);
    return { x: Math.max(-maxX, Math.min(maxX, n(panX, 0))), y: Math.max(-maxY, Math.min(maxY, n(panY, 0))) };
  }
  function setStageView(panX, panY, zoom) {
    var w = gestureLayer();
    if (!w) { return; }
    var z = Math.max(1, Math.min(4, n(zoom, 1)));
    // 默认 zoom=1 必须严格居中；放大后按舞台真实尺寸钳制，照片不会被拖出画布。
    var p = clampStagePan(panX, panY, z);
    if (z <= 1.001) { w.style.transform = "translate(0px,0px) scale(1)"; }
    else { w.style.transform = "translate(" + p.x + "px," + p.y + "px) scale(" + z + ")"; }
    var tag = $("zoomTag");
    if (tag) { tag.textContent = Math.round(z * 100) + "%"; tag.style.display = z > 1.001 ? "block" : "none"; }
  }
  function bindGestures() {
    if (!el.stage) { return; }
    var pointers = {};
    var count = 0;
    var start = null;
    var pinch0 = 0, zoom0 = 1, pan0 = { x: 0, y: 0 }, pinchF0 = { x: 0, y: 0 };
    var holdTimer = null, holdOn = false;
    var tapStart = 0, tapX = 0, tapY = 0;
    var swipe = null;

    function currentTransform() {
      var w = gestureLayer();
      if (!w) { return { x: 0, y: 0, z: 1 }; }
      var tr = w.style.transform || "";
      var m = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)\s*scale\(([-\d.]+)\)/.exec(tr);
      return m ? { x: Number(m[1]), y: Number(m[2]), z: Number(m[3]) } : { x: 0, y: 0, z: 1 };
    }
    function pt(ev) { return { x: ev.clientX, y: ev.clientY }; }
    function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }
    function twoPointers() {
      return Object.keys(pointers).map(function (k) { return pointers[k]; }).slice(0, 2);
    }
    function stageCenter() {
      var host = el.stageHost || el.stage;
      var r = host ? host.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0 };
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }
    // 捏合开始（含“第三指抬起后回到两指”的二次捏合）：记录当前真实倍率/平移，
    // 以及双指中心相对舞台中心的偏移，后续用同一锚点做缩放 + 平移。
    function beginPinch() {
      var a = twoPointers();
      if (a.length < 2) { return; }
      var t = currentTransform(), c = stageCenter();
      var mx = (a[0].x + a[1].x) / 2, my = (a[0].y + a[1].y) / 2;
      pinch0 = Math.max(8, dist(a[0], a[1]));
      zoom0 = t.z; pan0 = { x: t.x, y: t.y };
      pinchF0 = { x: mx - c.x, y: my - c.y };
      start = null;
    }
    // 任一指抬起、只剩一指时，必须拿“剩下这根手指的当前位置 + 当前真实 transform”
    // 重建单指拖动原点；否则会拿捏合前的 start（z 往往还是 1）继续走，画面直接弹回。
    function restartOne() {
      var a = twoPointers();
      if (!a.length) { start = null; return; }
      var t = currentTransform();
      start = { p: { x: a[0].x, y: a[0].y }, x: t.x, y: t.y, z: t.z };
      swipe = null;
      tapStart = 0;
      lastTap = 0;
      clearHold();
    }
    function peekOn() {
      holdOn = true;
      if (el.stage) { el.stage.classList.add("peeking"); }
      var b = $("btnPeek2");
      if (b) { b.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: 1, clientY: 1 })); }
    }
    function peekOff() {
      if (!holdOn) { return; }
      holdOn = false;
      if (el.stage) { el.stage.classList.remove("peeking"); }
      root.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    }
    function clearHold() { if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; } }
    el.stage.addEventListener("pointerdown", function (ev) {
      if (ev.target.closest && ev.target.closest("button")) { return; }
      if (ev.pointerType === "mouse" && ev.button !== 0) { return; }
      pointers[ev.pointerId] = pt(ev); count++;
      if (count === 1) {
        var t = currentTransform();
        start = { p: pt(ev), x: t.x, y: t.y, z: t.z };
        var q0 = (root.__fl && root.__fl.queueInfo) ? root.__fl.queueInfo() : null;
        swipe = (t.z <= 1.01 && !$("flmCropLayer") && q0 && q0.n >= 2) ? { dx: 0, dy: 0, horizontal: false } : null;
        tapStart = performance.now(); tapX = ev.clientX; tapY = ev.clientY;
        clearHold();
        holdTimer = setTimeout(function () { if (count === 1) { peekOn(); toast("原图对比", 900); } }, 460);
      } else if (count >= 2) {
        clearHold();
        swipe = null;
        // ★ R12-M9：绝不 resetStageView()。第二指落下时从当前真实倍率继续捏合。
        beginPinch();
      }
      try { el.stage.setPointerCapture(ev.pointerId); } catch (e) { }
    }, { passive: false });
    el.stage.addEventListener("pointermove", function (ev) {
      if (!pointers[ev.pointerId]) { return; }
      pointers[ev.pointerId] = pt(ev);
      if (count === 1 && start) {
        var dx = ev.clientX - start.p.x, dy = ev.clientY - start.p.y;
        if (Math.hypot(dx, dy) > 5) { clearHold(); }
        if (swipe) {
          swipe.dx = dx; swipe.dy = dy;
          if (!swipe.horizontal && Math.abs(dx) > 14 && Math.abs(dx) > Math.abs(dy) * 1.3) { swipe.horizontal = true; }
          if (swipe.horizontal) {
            ev.preventDefault();
            var w = gestureLayer();
            if (w) { w.style.transform = "translate(" + Math.round(dx * 0.55) + "px,0) scale(1)"; }
            return;
          }
          if (Math.abs(dy) > 16 && Math.abs(dy) > Math.abs(dx) * 1.2) { swipe = null; }
        }
        if (start.z > 1 || Math.hypot(dx, dy) > 5) {
          ev.preventDefault();
          setStageView(start.x + dx, start.y + dy, start.z);
        }
      } else if (count >= 2) {
        var a = twoPointers();
        if (a.length >= 2 && pinch0 > 8) {
          ev.preventDefault();
          var z = Math.max(1, Math.min(4, zoom0 * dist(a[0], a[1]) / pinch0));
          var c = stageCenter();
          var mx = (a[0].x + a[1].x) / 2, my = (a[0].y + a[1].y) / 2;
          var fx = mx - c.x, fy = my - c.y;
          var k = z / zoom0;
          // 以双指中心为锚点：缩放倍率变化与中心位移同时映射到舞台平移，
          // 指腹下的那一点保持不动，避免“只在画面中心缩放”的僵硬感。
          var px = fx - k * (pinchF0.x - pan0.x);
          var py = fy - k * (pinchF0.y - pan0.y);
          setStageView(px, py, z);
        }
      }
    }, { passive: false });
    function up(ev) {
      if (!pointers[ev.pointerId]) { return; }
      delete pointers[ev.pointerId]; count = Math.max(0, count - 1);
      clearHold(); peekOff();
      if (count >= 2) { beginPinch(); return; }
      if (count === 1) { restartOne(); return; }
      if (count === 0) {
        var sw = swipe; swipe = null;
        if (sw && sw.horizontal && Math.abs(sw.dx) > 42 && root.__fl && root.__fl.queueInfo) {
          var q = root.__fl.queueInfo();
          if (q.n >= 2) {
            var dir = sw.dx < 0 ? 1 : -1;
            var next = (q.i + dir + q.n) % q.n;
            resetStageView();
            Promise.resolve(root.__fl.switchQueue(next)).then(function () {
              toast("底片 " + (next + 1) + " / " + q.n, 1200);
            });
            start = null;
            return;
          }
        }
        if (sw && sw.horizontal) { resetStageView(); }
        if (start && performance.now() - tapStart < 300 && Math.hypot(ev.clientX - tapX, ev.clientY - tapY) < 12) {
          var t = performance.now();
          if (t - lastTap < 320) { resetStageView(); lastTap = 0; }
          else { lastTap = t; }
        }
        start = null;
      }
    }
    el.stage.addEventListener("pointerup", up);
    el.stage.addEventListener("pointercancel", up);
  }

  // ---------------- 绑定根事件 ----------------
  function bindRoot() {
    if (el.gear) { el.gear.onclick = openSettings; }
    if (el.filmPill) {
      el.filmPill.onclick = function () { openFilmLibrary(); };
    }
    if (el.emptyStudio) { el.emptyStudio.onclick = openFilmLibrary; }
    if (el.emptySettings) { el.emptySettings.onclick = openSettings; }
    function loadSamples(names) {
      if (!root.__fl || !root.__fl.openSamples) { toast("试片接口未就绪", 1500); return; }
      toast("正在载入内置试片…", 1200);
      root.__fl.openSamples(names.map(function (n) { return "./assets/samples/hq-" + n + ".jpg"; }))
        .then(function (n) { toast("已载入 " + n + " 张内置试片", 1400); })
        .catch(function (e) { toast("试片载入失败：" + (e && e.message ? e.message : e), 1800); });
    }
    Array.prototype.forEach.call(document.querySelectorAll("[data-sample]"), function (b) {
      b.onclick = function () { loadSamples([b.dataset.sample]); };
    });
    var sampleAll = $("flmEmptySampleAll");
    if (sampleAll) { sampleAll.onclick = function () { loadSamples(["snow", "portrait", "neon", "arch"]); }; }
    var trySample = $("flmEmptyTrySample");
    if (trySample) { trySample.onclick = function () { loadSamples(["portrait"]); }; }
    if (el.presetClose) { el.presetClose.onclick = closePreset; }
    if (el.preset) { el.preset.onclick = function (ev) { if (ev.target === el.preset) { closePreset(); } }; }
    if (el.confirm) { el.confirm.onclick = savePhoto; }
    if (el.open) { el.open.onclick = pickImage; }
    if (el.topExport) {
      el.topExport.onclick = function () {
        if (!currentImg()) { toast("先导入一张照片", 1600); return; }
        goStep(allSteps().length - 1);
      };
    }
    if (el.camera) { el.camera.onclick = openCamera; }
    if (el.emptyCamera) { el.emptyCamera.onclick = openCamera; }
    if (el.emptyImport) { el.emptyImport.onclick = pickImage; }
    if (el.peek) {
      var peekHeld = false, peekDownAt = 0, peekDownX = 0, peekDownY = 0, peekSuppress = false;
      var peekOn = function () {
        if (peekHeld) { return; }
        peekHeld = true;
        if (el.stage) { el.stage.classList.add("peeking"); }
        var b = $("btnPeek2");
        if (b) { b.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: 1, clientY: 1 })); }
      };
      var peekOff = function () {
        if (!peekHeld) { return; }
        peekHeld = false;
        if (el.stage) { el.stage.classList.remove("peeking"); }
        root.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
      };
      el.peek.addEventListener("pointerdown", function (ev) {
        ev.preventDefault();
        var info = root.__fl && root.__fl.peekInfo ? root.__fl.peekInfo() : null;
        if (info && info.locked) {
          peekSuppress = true;
          peekHeld = false;
          if (root.__fl.setPeek) { root.__fl.setPeek(false); }
          if (el.stage) { el.stage.classList.remove("peeking"); }
          el.peek.classList.remove("peek-locked");
          toast("已恢复显影效果", 1400);
          return;
        }
        peekSuppress = false;
        peekDownAt = performance.now(); peekDownX = ev.clientX; peekDownY = ev.clientY;
        peekOn();
      });
      el.peek.addEventListener("pointerup", function (ev) {
        if (peekSuppress) { peekSuppress = false; return; }
        if (!peekHeld) { return; }
        var dur = performance.now() - peekDownAt;
        var moved = Math.hypot(ev.clientX - peekDownX, ev.clientY - peekDownY);
        if (dur < 280 && moved < 14) {
          if (root.__fl && root.__fl.lockPeek) { root.__fl.lockPeek(); }
          peekHeld = false;
          el.peek.classList.add("peek-locked");
          toast("原图对比中 · 再点恢复", 2200);
          return;
        }
        peekOff();
      });
      el.peek.addEventListener("pointercancel", function () { peekSuppress = false; peekOff(); });
      el.peek.addEventListener("pointerleave", function () { if (!peekSuppress) { peekOff(); } });
    }
    bindSheetGestures();
    if (el.sheetTools) {
      Array.prototype.forEach.call(el.sheetTools.querySelectorAll("[data-dock]"), function (b) {
        b.onclick = function (ev) { ev.stopPropagation(); setSheetDock(b.dataset.dock); };
      });
    }
    if (el.sheetFold) { el.sheetFold.onclick = function (ev) { ev.stopPropagation(); toggleSheetCollapsed(); }; }
    if (el.sheetCapsule) { el.sheetCapsule.onclick = function (ev) { ev.stopPropagation(); toggleSheetCollapsed(); }; }
    if (el.undo) {
      el.undo.onclick = function () {
        if (!root.__fl || !root.__fl.undo) { return; }
        try { root.__fl.undo(); } catch (e) { }
        renderCurrent();
        syncStagePreview();
        updateChrome();
        toast("已撤销", 1000);
      };
    }
    if (el.redo) {
      el.redo.onclick = function () {
        if (!root.__fl || !root.__fl.redo) { return; }
        try { root.__fl.redo(); } catch (e) { }
        renderCurrent();
        syncStagePreview();
        updateChrome();
        toast("已重做", 1000);
      };
    }
    if (el.reset) {
      el.reset.onclick = function () {
        if (!root.__fl || !root.__fl.resetAll) { return; }
        try { root.__fl.resetAll(); } catch (e) { }
        renderCurrent();
        syncStagePreview();
        updateChrome();
        toast("已重置整卷", 1200);
      };
    }
    if (el.resultClose) { el.resultClose.onclick = hideResult; }
    if (el.result) { el.result.onclick = function (ev) { if (ev.target === el.result) { hideResult(); } }; }
    if (el.resultDl) { el.resultDl.onclick = function () { if (lastResultUrl) { downloadUrl(lastResultUrl, lastResultName); } }; }
    if (el.resultShare) {
      el.resultShare.onclick = function () {
        var bridge = root.FLMobileBridge;
        if (!lastSavedUri || !bridge || typeof bridge.shareImage !== "function") { toast("先保存到相册再分享", 1600); return; }
        try {
          var r = bridge.shareImage(lastSavedUri, lastResultName || "Filmlab.jpg", "image/jpeg");
          if (!bridgeAccepted(r)) { toast("系统没有可分享的应用", 2000); }
        } catch (e) { toast("分享失败", 1800); }
      };
    }
    if (el.setClose) { el.setClose.onclick = closeSettings; }
    if (el.settings) { el.settings.onclick = function (ev) { if (ev.target === el.settings) { closeSettings(); } }; }
    if (el.detailClose) { el.detailClose.onclick = closeDetail; }
    if (el.detail) { el.detail.onclick = function (ev) { if (ev.target === el.detail) { closeDetail(); } }; }
    if (el.setDetailed) { el.setDetailed.onchange = function () { setDetailed(el.setDetailed.checked); saveConfig(); }; }
    if (el.setHist) { el.setHist.onchange = function () { config.hist = !!el.setHist.checked; saveConfig(); updateHistogram(); };}
    if (el.queueToggle) { el.queueToggle.onclick = function () { if (el.queueStrip) { el.queueStrip.classList.toggle("open"); } updateQueueStrip(); }; }
    if (el.copyRecipe) { el.copyRecipe.onclick = function () {
      if (!currentImg()) { toast("先导入照片", 1500); return; }
      var r = root.__fl.copyRecipe();
      toast("已复制当前配方 · " + r.film, 1500);
      if (el.pasteRecipe) { el.pasteRecipe.disabled = false; }
      if (el.allRecipe) { el.allRecipe.disabled = false; }
    }; }
    if (el.pasteRecipe) { el.pasteRecipe.onclick = function () {
      var ok = root.__fl.applyClipCurrent(el.keepGeom ? el.keepGeom.checked : true);
      toast(ok ? "已粘贴配方到本张" : "还没有复制配方", 1500); renderCurrent();
    }; }
    if (el.allRecipe) { el.allRecipe.onclick = function () {
      var keep = el.keepGeom ? el.keepGeom.checked : true;
      var n = root.__fl.applyClipAll(keep);
      toast(n ? ("已套用到 " + n + " 张（构图" + (keep ? "各自保留" : "同步") + "）") : "还没有复制配方", 1800);
      renderCurrent();
    }; }
    if (el.setReset) {
      el.setReset.onclick = function () {
        config = { theme: "silver-amber", tokens: {}, layout: { flow: "stepper", workspace: "drawer", hand: "right", density: "roomy", filmView: "strip", top: Object.assign({}, DEFAULT_TOP), barHeight: 44, radius: 14, blur: 18, gap: 10 },
          sheet: { dock: "bottom", h: 44, micro: false, folded: false, fx: 0.06, fy: 0.40, w: 0.88 } };
        state.detailed = false; state.filter = "top"; state.cap = "conc"; state.view = "strip"; state.brand = "all"; state.style = "all"; state.q = "";
        saveConfig(); applyTheme(); applyLayout(); renderAll(); toast("已恢复默认", 1400);
      };
    }
    if (el.settings) {
      Array.prototype.forEach.call(el.settings.querySelectorAll("[data-workspace]"), function (b) {
        b.onclick = function () { setLayoutConfig({ workspace: b.dataset.workspace }); toast(b.dataset.workspace === "immersive" ? "极简沉浸 · 大图优先" : "经典抽屉 · 工具常驻", 1300); };
      });
      Array.prototype.forEach.call(el.settings.querySelectorAll("[data-hand]"), function (b) {
        b.onclick = function () { setLayoutConfig({ hand: b.dataset.hand }); toast(b.dataset.hand === "left" ? "左手 · 全界面已镜像" : "右手 · 全界面已复位", 1300); };
      });
      Array.prototype.forEach.call(el.settings.querySelectorAll("[data-density]"), function (b) {
        b.onclick = function () { setLayoutConfig({ density: b.dataset.density }); toast(b.dataset.density === "compact" ? "紧凑 · 32dvh" : "舒展 · 48dvh", 1200); };
      });
      Array.prototype.forEach.call(el.settings.querySelectorAll("[data-filmview]"), function (b) {
        b.onclick = function () { setLayoutConfig({ filmView: b.dataset.filmview }); toast(b.dataset.filmview === "grid" ? "胶片视图 · 3 列网格" : "胶片视图 · 横向胶卷带", 1100); };
      });
      Array.prototype.forEach.call(el.settings.querySelectorAll("[data-topicon]"), function (c) {
        c.onchange = function () {
          config.layout.top[c.dataset.topicon] = !!c.checked;
          applyTopIcons(); saveConfig();
          toast(c.checked ? "顶栏已显示" : "顶栏已隐藏", 900);
        };
      });
    }
    if (el.open) { el.open.disabled = !$("inpImg"); }
    bindGestures();
  }

  // ---------------- 对外 API ----------------
  var API = {
    version: "R12-M5.2",
    setTheme: function (themeOrTokens) {
      if (typeof themeOrTokens === "string") {
        if (THEMES[themeOrTokens]) { return setTheme(themeOrTokens); }
        else if (themeOrTokens === "custom") { config.theme = "custom"; }
        else { return false; }
      } else if (themeOrTokens && typeof themeOrTokens === "object") {
        config.theme = "custom"; config.tokens = Object.assign({}, config.tokens, themeOrTokens);
      } else { return false; }
      applyTheme(); saveConfig(); return true;
    },
    setLayout: function (cfg) { return setLayoutConfig(cfg); },
    registerStep: function (def) {
      if (!def || !def.id) { return false; }
      var pos = def.position == null ? stepList.length : Math.max(0, Math.min(stepList.length, Number(def.position)));
      stepList = stepList.filter(function (s) { return s.id !== def.id; });
      stepList.splice(pos, 0, Object.assign({ custom: true, short: def.title || def.short || def.id }, def));
      renderAll(); return true;
    },
    registerTab: function (def) {
      if (!def || !def.id) { return false; }
      customTabs = customTabs.filter(function (t) { return t.id !== def.id; });
      customTabs.push(Object.assign({}, def));
      if (!tabOrder.length) { tabOrder = customTabs.map(function (t) { return t.id; }); }
      renderAll(); return true;
    },
    setTabOrder: function (ids) {
      if (!Array.isArray(ids)) { return false; }
      tabOrder = ids.slice();
      customTabs.sort(function (a, b) {
        var ia = tabOrder.indexOf(a.id), ib = tabOrder.indexOf(b.id);
        if (ia < 0) { ia = 999; } if (ib < 0) { ib = 999; }
        return ia - ib;
      });
      saveConfig(); renderAll(); return true;
    },
    goStep: goStep,
    openTab: openTab,
    next: next,
    skip: skip,
    save: savePhoto,
    pickImage: pickImage,
    openCamera: openCamera,
    notifyImage: function () {
      syncEmpty(); updateChrome();
      if (state.step === 0 && !state.tab && !state.module) { state.step = 1; }
      renderCurrent();
      applySheetMode();
      syncStagePreview();
      setTimeout(function () { saveWorkSession(true); }, 0);
      return true;
    },
    openSettings: openSettings,
    closeSettings: closeSettings,
    openDetail: openDetail,
    closeDetail: closeDetail,
    setDetailed: setDetailed,
    resetStageView: resetStageView,
    getState: function () {
      return { step: state.step, tab: state.tab, detailed: state.detailed, flow: config.layout.flow, workspace: config.layout.workspace, hand: config.layout.hand, density: config.layout.density, filmView: config.layout.filmView, theme: config.theme, hist: !!config.hist, mounted: mounted };
    },
    openFilmLibrary: openFilmLibrary,
    updateQueueStrip: updateQueueStrip,
    updateHistogram: function () { if (root.__fl && root.__fl.histogram) { return root.__fl.histogram(); } },
    setHistogram: function (on) {
      config.hist = !!on;
      if (el.setHist) { el.setHist.checked = !!on; }
      saveConfig();
      if (root.__fl && root.__fl.histogram) { root.__fl.histogram(); }
      return config.hist;
    },
    isMobile: isMobileViewport
  };

  var SESSION_KEY = "fl_mobile_work_v1";
  var sessionTimer = null, sessionRestored = false;
  function saveWorkSession(force) {
    if (!root.__fl || !root.__fl.sessionCapture) { return; }
    if (!force && sessionTimer) { return; }
    if (!force) { sessionTimer = setTimeout(function () { sessionTimer = null; saveWorkSession(true); }, 700); return; }
    try {
      var snap = root.__fl.sessionCapture();
      if (!snap) { return; }
      snap.ui = { step: state.step, tab: state.tab, module: state.module, detailed: state.detailed };
      localStorage.setItem(SESSION_KEY, JSON.stringify(snap));
    } catch (e) { }
  }
  function bootWorkSession() {
    if (sessionRestored || !root.__fl || !root.__fl.sessionRestore) { return; }
    if (!/[?&]restore=1\b/.test(location.search || "")) { return; }
    var snap = null;
    try { snap = JSON.parse(localStorage.getItem(SESSION_KEY) || "null"); } catch (e) { snap = null; }
    if (!snap || !snap.url || !snap.savedAt || Date.now() - snap.savedAt > 12 * 3600 * 1000) { return; }
    sessionRestored = true;
    setTimeout(function () {
      root.__fl.sessionRestore(snap).then(function () {
        var ui = snap.ui || {};
        if (ui.detailed !== undefined) { setDetailed(!!ui.detailed); }
        if (ui.step != null && ui.step > 0) { goStep(ui.step); }
        if (ui.tab != null) { state.tab = ui.tab; renderCurrent(); }
        toast("已恢复工作区", 2200);
      }).catch(function (e) {
        toast("工作区恢复失败：" + (e && e.message ? e.message : e), 2200);
      });
    }, 360);
  }
  function init() {
    if (initialized) { return; }
    if (!apiReady()) { setTimeout(init, 80); return; }
    createRoot();
    loadConfig();
    stepList = builtInSteps();
    bindRoot();
    applyTheme();
    applyLayout();
    mount();
    renderAll();
    switchViewport();
    initialized = true;
    root.FLMobileUI = API;
    root.addEventListener("input", function () { saveWorkSession(false); }, true);
    root.addEventListener("change", function () { saveWorkSession(false); }, true);
    root.addEventListener("pointerup", function () { saveWorkSession(false); }, true);
    root.addEventListener("pagehide", function () { saveWorkSession(true); });
    setInterval(function () { if (root.__fl && root.__fl.queueInfo) { var q = root.__fl.queueInfo(); if (q && q.n) { saveWorkSession(true); } } }, 5000);
    setTimeout(bootWorkSession, 700);
    // 视口变化只切换外壳，不重载照片与参数；禁止在 resize 回调里再派发 resize。
    var t = null;
    root.addEventListener("resize", function () {
      if (t) { clearTimeout(t); }
      t = setTimeout(function () {
        t = null;
        switchViewport();
        if (mounted) { refreshMobileLayout(); }
      }, 150);
    });
    setTimeout(updateChrome, 900);
  }

  if (document.readyState === "loading") { document.addEventListener("DOMContentLoaded", init, { once: true }); }
  else { init(); }
})(window);
