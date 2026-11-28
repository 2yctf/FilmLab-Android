/* =========================================================================
   FilmLab Mobile UI · R12-M1 · 初版高级感全适配
   声明式接口 window.FLMobileUI：
   setTheme / setLayout / registerAction / removeAction /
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
    { id: "polaroid", label: "拍立得", glyph: "polaroid" }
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

  var el = {};
  var stageMain = null, stageHome = null, stageNext = null;
  var asideRight = null, asideHome = null, asideNext = null;
  var mounted = false, initialized = false, stepList = [], customTabs = [], tabOrder = [];
  var actions = { top: [], stage: [], stepbar: [] };
  var state = { step: 0, tab: null, cap: "conc", filter: "top", detailed: false, saving: false, q: "", view: "strip", exportMode: "1440" };
  var DEFAULT_TOP = { camera: true, open: true, history: true, peek: true, reset: false };
  var config = { theme: "silver-amber", tokens: {}, layout: { flow: "stepper", workspace: "drawer", hand: "right", density: "roomy", filmView: "strip", top: DEFAULT_TOP, barHeight: 44, radius: 14, blur: 18, gap: 10 } };
  var frameTimer = null, toastTimer = null;
  var lastResultUrl = "", lastResultName = "", lastSavedUri = "";
  var gesture = null, lastTap = 0;

  function $(id) { return document.getElementById(id); }
  function h(s) { return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); }
  function n(v, d) { var x = Number(v); return isFinite(x) ? x : d; }
  function nowDate() { var d = new Date(); return d.getFullYear() + "-" + ("0" + (d.getMonth() + 1)).slice(-2) + "-" + ("0" + d.getDate()).slice(-2); }
  function apiReady() { return !!(root.__fl && root.FLLutFrames); }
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
      }
    } catch (e) { }
    state.view = config.layout.filmView;
  }
  function saveConfig() {
    try {
      root.localStorage.setItem(STORE, JSON.stringify({ theme: config.theme, tokens: config.tokens, layout: config.layout, tabOrder: tabOrder }));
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
        '<button class="flm-film-pill" id="flmFilmPill" type="button" aria-label="当前胶卷，点击选卷"><span id="flmFilmPillName">未选胶卷</span><i>▾</i></button>' +
        '<div class="flm-quick" id="flmQuick">' +
          '<button class="icon" id="flmCamera" data-quick="camera" aria-label="胶片相机" title="胶片相机">◉</button>' +
          '<button class="icon" id="flmOpen" data-quick="open" aria-label="换图" title="从相册换图"><svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2" fill="none" stroke="currentColor" stroke-width="1.4"/><circle cx="8.2" cy="9.2" r="1.6" fill="currentColor"/><path d="M4 17l5.2-5.2 4.1 4.1 2.7-2.7L20 17" fill="none" stroke="currentColor" stroke-width="1.4"/></svg></button>' +
          '<button class="icon" id="flmUndo" data-quick="history" aria-label="撤销" title="撤销">↶</button>' +
          '<button class="icon" id="flmRedo" data-quick="history" aria-label="重做" title="重做">↷</button>' +
          '<button class="icon" id="flmPeek" data-quick="peek" aria-label="原图对比" title="按住看原图"><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M2.5 12s3.4-6 9.5-6 9.5 6 9.5 6-3.4 6-9.5 6S2.5 12 2.5 12z" fill="none" stroke="currentColor" stroke-width="1.4"/><circle cx="12" cy="12" r="2.5" fill="none" stroke="currentColor" stroke-width="1.4"/></svg></button>' +
          '<button class="icon" id="flmReset" data-quick="reset" aria-label="重置" title="重置参数">⟲</button>' +
        '</div>' +
        '<div class="flm-top-actions" id="flmTopActions"></div>' +
        '<button class="icon flm-gear" id="flmGear" aria-label="设置">⚙</button>' +
      '</header>' +
      '<section class="flm-stage" id="flmStage">' +
        '<div class="flm-stage-host" id="flmStageHost"></div>' +
        '<canvas class="flm-stage-preview" id="flmStagePreview" aria-label="装裱预览"></canvas>' +
        '<div class="flm-empty" id="flmEmpty">' +
          '<div class="flm-empty-inner">' +
            '<div class="flm-empty-brand"><b>FILMLAB</b><span>DARKROOM</span></div>' +
            '<div class="flm-empty-art" aria-hidden="true">' +
              '<div class="flm-35mm">' +
                '<div class="flm-perf top"></div>' +
                '<div class="flm-film-gate"><span>35</span><i></i></div>' +
                '<div class="flm-perf bottom"></div>' +
              '</div>' +
              '<div class="flm-canister"><i></i><b>400</b></div>' +
              '<div class="flm-gate-corner tl"></div><div class="flm-gate-corner tr"></div>' +
              '<div class="flm-gate-corner bl"></div><div class="flm-gate-corner br"></div>' +
            '</div>' +
            '<div class="flm-empty-eyebrow">35MM · SILVER HALIDE</div>' +
            '<h1>暗房启动台</h1>' +
            '<p>放进一张底片，或直接用胶片相机拍一张。<br>先选片，再挑胶卷。</p>' +
            '<div class="flm-empty-actions">' +
              '<button class="primary" id="flmEmptyCamera" type="button">📷 胶片相机实拍</button>' +
              '<button id="flmEmptyImport" type="button">🖼 从相册导入底片</button>' +
            '</div>' +
            '<div class="flm-empty-quick">' +
              '<button id="flmEmptyStudio" type="button">王牌胶卷 · 14 卷 <i>›</i></button>' +
              '<button id="flmEmptySettings" type="button">⚙ 外观与布局</button>' +
            '</div>' +
            '<div class="flm-empty-note">支持 JPG / PNG / WebP / DNG · 全程本机处理</div>' +
          '</div>' +
        '</div>' +
        '<div class="flm-stage-actions" id="flmStageActions"></div>' +
        '<div class="flm-hold-tip">长按看原图 · 拖动平移 · 双指缩放 · 双击复位</div>' +
      '</section>' +
      '<section class="flm-sheet" id="flmSheet">' +
        '<button class="flm-drawer-handle" id="flmDrawerHandle" type="button" aria-label="展开或收起底部面板"><span></span></button>' +
        '<nav class="flm-steps" id="flmSteps" aria-label="暗房步骤"></nav>' +
        '<div class="flm-stepbar-actions" id="flmStepActions"></div>' +
        '<div class="flm-body" id="flmBody"></div>' +
        '<div class="flm-foot"><button class="flm-confirm primary" id="flmConfirm">确认生成</button></div>' +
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
            '<label><input type="checkbox" data-topicon="camera">相机</label>' +
            '<label><input type="checkbox" data-topicon="open">换图</label>' +
            '<label><input type="checkbox" data-topicon="history">撤销重做</label>' +
            '<label><input type="checkbox" data-topicon="peek">原图对比</label>' +
            '<label><input type="checkbox" data-topicon="reset">重置</label>' +
          '</div></div>' +
          '<div class="flm-set-group"><div class="flm-switch"><span>详细暗房模式<small style="display:block;color:var(--flm-muted);font-size:10px;font-weight:400;">按需展开曲线 / HSL / 色轮</small></span><input id="flmSetDetailed" type="checkbox"></div></div>' +
          '<div class="flm-set-group"><label>恢复</label><div class="flm-row"><button class="ghost" id="flmSetReset">恢复默认设置</button></div></div>' +
          '<div class="flm-note" id="flmSetNote">全部设置写入本机 localStorage；切换立即作用于当前工作台。</div>' +
        '</div>' +
      '</div></div>' +
      '<div class="flm-overlay" id="flmPreset"><div class="flm-sheet-lg" id="flmPresetSheet">' +
        '<div class="flm-modal-head"><b>王牌胶卷 · 预设预览</b><button class="icon ghost" id="flmPresetClose" aria-label="关闭">✕</button></div>' +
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
    ["topActions", "gear", "stage", "stageHost", "stagePreview", "filmChip", "modeChip", "stageActions", "steps", "stepActions", "body", "confirm", "open", "undo", "redo", "reset", "settings", "settingsSheet", "setClose", "themes", "setDetailed", "setNote", "detail", "detailSheet", "detailClose", "detailHost", "result", "resultImg", "resultDl", "resultClose", "toast"].forEach(function (k) {
      el[k] = $( "flm" + k.charAt(0).toUpperCase() + k.slice(1));
    });
    el.root = div;
    // 上述 id 映射里 stageHost 的 id 是 flmStageHost，补一次
    el.stageHost = $("flmStageHost");
    el.stage = $("flmStage");
    el.sheet = $("flmSheet");
    el.setReset = $("flmSetReset");
    el.camera = $("flmCamera");
    el.empty = $("flmEmpty");
    el.emptyCamera = $("flmEmptyCamera");
    el.emptyImport = $("flmEmptyImport");
    el.drawerHandle = $("flmDrawerHandle");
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
      root.dispatchEvent(new Event("resize"));
      if (root.__fl.draw) { root.__fl.draw(); }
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
    el.root.dataset.flow = config.layout.flow;
    el.root.dataset.workspace = config.layout.workspace;
    el.root.dataset.hand = config.layout.hand;
    el.root.dataset.density = config.layout.density;
    el.root.dataset.filmview = config.layout.filmView;
    el.root.style.setProperty("--flm-bar", Math.max(44, Math.min(64, n(config.layout.barHeight, 44))) + "px");
    el.root.style.setProperty("--flm-radius", Math.max(0, Math.min(28, n(config.layout.radius, 14))) + "px");
    el.root.style.setProperty("--flm-blur", Math.max(0, Math.min(32, n(config.layout.blur, 18))) + "px");
    el.root.style.setProperty("--flm-gap", Math.max(4, Math.min(18, n(config.layout.gap, 10))) + "px");
    if (config.layout.workspace === "immersive") { el.root.dataset.drawer = "collapsed"; }
    else if (el.root.dataset.drawer === "collapsed") { delete el.root.dataset.drawer; }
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
    var tall = (!state.tab && state.step === 1);
    el.root.dataset.sheet = tall ? "tall" : "normal";
    el.sheet.classList.toggle("grid-mode", state.view === "grid" && tall);
    el.root.classList.toggle("sheet-grid", state.view === "grid" && tall);
    syncEmpty();
  }
  function toggleDrawer() {
    if (!el.root || !currentImg()) { return; }
    if (el.root.dataset.drawer === "collapsed") { delete el.root.dataset.drawer; }
    else { el.root.dataset.drawer = "collapsed"; }
    if (el.immersiveTip) {
      el.immersiveTip.style.display = (config.layout.workspace === "immersive" && el.root.dataset.drawer === "collapsed") ? "block" : "none";
    }
    setTimeout(function () { root.dispatchEvent(new Event("resize")); }, 80);
  }
  function updateChrome() {
    if (!el.root) { return; }
    if (el.filmPillName) { el.filmPillName.textContent = activeName(); }
    if (el.setDetailed) { el.setDetailed.checked = !!state.detailed; }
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
      { id: "step1", no: 1, short: "测光", title: "选片 & 测光", render: renderStep1 },
      { id: "step2", no: 2, short: "胶卷", title: "挑胶卷 / 氛围", render: renderStep2 },
      { id: "step3", no: 3, short: "显影", title: "轻显影微调", render: renderStep3 },
      { id: "step4", no: 4, short: "装裱", title: "装裱 & 署名", render: renderStep4 },
      { id: "step5", no: 5, short: "出片", title: "出片保存", render: renderStep5 }
    ];
  }
  function allSteps() { return stepList.length ? stepList : builtInSteps(); }
  function renderStepper() {
    if (!el.steps) { return; }
    var steps = allSteps();
    var html = steps.map(function (s, i) {
      var on = !state.tab && state.step === i;
      var done = !state.tab && state.step > i;
      return '<button class="flm-step' + (on ? " on" : "") + (done ? " done" : "") + '" data-step="' + i + '"><i>' + ("0" + (s.no || (i + 1))).slice(-2) + '</i><span>' + h(s.short || s.title || "步骤") + '</span></button>';
    }).join("");
    if (config.layout.flow === "tabs") {
      html += customTabs.map(function (t) {
        return '<button class="flm-step custom' + (state.tab === t.id ? " on" : "") + '" data-tab="' + h(t.id) + '"><i>✦</i><span>' + h(t.short || t.title || t.id) + '</span></button>';
      }).join("");
    }
    el.steps.innerHTML = html;
    Array.prototype.forEach.call(el.steps.querySelectorAll("[data-step]"), function (b) {
      b.onclick = function () { goStep(Number(b.dataset.step)); };
    });
    Array.prototype.forEach.call(el.steps.querySelectorAll("[data-tab]"), function (b) {
      b.onclick = function () { openTab(b.dataset.tab); };
    });
  }
  function renderAll() {
    renderStepper(); renderCurrent(); updateChrome(); renderActions();
  }
  function renderCurrent() {
    if (!el.body) { return; }
    if (state.filmObs && (state.tab || state.step !== 1)) {
      try { state.filmObs.disconnect(); } catch (e) { }
      state.filmObs = null;
    }
    if (el.sheet && (state.tab || state.step !== 1)) {
      el.sheet.classList.remove("grid-mode");
      if (el.root) { el.root.classList.remove("sheet-grid"); }
    }
    if (el.root) { el.root.classList.remove("sheet-text"); }
    el.body.innerHTML = "";
    el.body.scrollTop = 0;
    var steps = allSteps();
    var step = state.tab ? null : steps[state.step];
    if (state.tab) {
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
  }
  function updateFoot() {
    if (!el.confirm) { return; }
    el.confirm.disabled = !currentImg() || !!state.saving;
    el.confirm.textContent = state.saving ? "生成中…" : "确认生成";
  }
  function goStep(i) {
    var steps = allSteps();
    state.tab = null;
    state.step = Math.max(0, Math.min(steps.length - 1, Number(i) || 0));
    renderCurrent();
    syncStagePreview();
    if (state.step === 4) { setTimeout(refreshSavePreview, 80); }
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

  // ---------------- 动作插槽 ----------------
  function renderActions() {
    renderActionSlot("top", el.topActions);
    renderActionSlot("stage", el.stageActions);
    renderActionSlot("stepbar", el.stepActions);
    if (el.stageActions) { el.stageActions.style.display = actions.stage.length ? "flex" : "none"; }
    if (el.stepActions) { el.stepActions.classList.toggle("has", !!actions.stepbar.length); }
  }
  function renderActionSlot(slot, host) {
    if (!host) { return; }
    host.innerHTML = "";
    (actions[slot] || []).forEach(function (a) {
      var b = document.createElement("button");
      b.type = "button";
      b.dataset.actionId = a.id; b.id = "flma_" + a.id;
      b.className = a.icon ? "icon" : "ghost";
      b.textContent = a.label || a.icon || a.id;
      b.title = a.label || a.id;
      b.onclick = function (ev) {
        try { if (typeof a.onClick === "function") { a.onClick(ev, API); } }
        catch (e) { toast("动作失败：" + e.message, 2200); }
      };
      host.appendChild(b);
    });
  }

  // ---------------- Step 1 ----------------
  function renderStep1(body) {
    var im = currentImg();
    var info = im ? ((im.naturalWidth || im.width) + " × " + (im.naturalHeight || im.height) + " · " + (im.__raw ? "RAW" : "JPG/TIFF")) : "尚未放入底片";
    body.innerHTML =
      '<div class="flm-note">先在暗房里放一张底片。导入后按「一键智能测光」，再到顶部胶卷胶囊挑卷。</div>' +
      '<div class="flm-row" style="margin-top:6px;">' +
        '<button class="primary grow" id="flmImport">' + (im ? "换一张底片" : "导入底片") + '</button>' +
        '<button class="grow" id="flmSmart">一键智能测光</button>' +
      '</div>' +
      '<div class="flm-note" style="margin-top:6px;" id="flmStep1Info">' + h(info) + '</div>';
    var imp = $("flmImport"), smart = $("flmSmart");
    if (imp) {
      imp.onclick = function () { pickImage(); };
    }
    if (smart) {
      smart.onclick = function () {
        var b = $("btnSmartMeter");
        if (b) { b.click(); toast("已执行智能测光", 1600); }
        else { toast("测光入口未就绪", 1600); }
      };
    }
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
  function filterEntries(filter) {
    var all = entries();
    if (filter === "all") { return all.filter(matchesQuery); }
    if (filter === "top") {
      var out = [];
      TOP14.forEach(function (name) {
        var hit = all.filter(function (e) { return e.name === name; })[0];
        if (hit) { out.push(hit); }
      });
      if (out.length < 14) { all.forEach(function (e) { if (out.length < 14 && out.indexOf(e) < 0) { out.push(e); } }); }
      return out.slice(0, 14).filter(matchesQuery);
    }
    if (filter === "self") { return all.filter(function (e) { return !!e.self && matchesQuery(e); }); }
    if (filter === "bw") { return all.filter(function (e) { return e.fam === "黑白银盐" && matchesQuery(e); }); }
    if (filter === "cine") { return all.filter(function (e) { return String(e.cat || "").indexOf("电影") >= 0 && matchesQuery(e); }); }
    if (filter === "kodak") { return all.filter(function (e) { return String(e.cat || "").indexOf("柯达") >= 0 && matchesQuery(e); }); }
    if (filter === "fuji") { return all.filter(function (e) { return String(e.cat || "").indexOf("富士") >= 0 && matchesQuery(e); }); }
    return all.filter(matchesQuery);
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
    if (count) { count.textContent = "当前 " + list.length + " 张 · 整库 " + all.length + " 张（206 精选 + 10 自研）"; }
    if (!list.length) { strip.innerHTML = '<div class="flm-note">没有匹配的胶片。试试「富士」「柯达」或清空搜索。</div>'; return; }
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
    var filters = [
      ["top", "王牌 14"], ["all", "全部 " + all.length], ["recipes", "我的配方"], ["kodak", "柯达"], ["fuji", "富士"],
      ["cine", "电影"], ["bw", "黑白"], ["self", "自研"]
    ];
    body.innerHTML =
      '<div class="flm-cap-row" id="flmFilmFilters">' + filters.map(function (f) {
        return '<button class="flm-cap ' + (state.filter === f[0] ? "on" : "") + '" data-filter="' + f[0] + '">' + h(f[1]) + '</button>';
      }).join("") + '</div>' +
      '<div class="flm-search-row">' +
        '<input id="flmFilmSearch" type="text" autocomplete="off" placeholder="🔍 搜富士 / 柯达 / 负片 / 我的配方" value="' + h(state.q) + '">' +
        '<button id="flmFilmView" class="flm-view-btn' + (state.view === "grid" ? " on" : "") + '">' + (state.view === "grid" ? "☰ 横滑" : "▦ 网格") + '</button>' +
      '</div>' +
      '<div class="flm-filmstrip" id="flmFilmStrip"></div>' +
      '<div class="flm-note" id="flmFilmCount" style="margin-top:2px;"></div>';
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
      '<div class="flm-cap-row" id="flmCaps">' + CAPS.map(function (c) {
        return '<button class="flm-cap ' + (state.cap === c.k ? "on" : "") + '" data-cap="' + c.k + '">' + c.label + '</button>';
      }).join("") + '</div>' +
      '<div class="flm-panel" id="flmCapPanel"></div>' +
      '<div id="flmDetailBtnWrap"></div>';
    Array.prototype.forEach.call(body.querySelectorAll("[data-cap]"), function (b) {
      b.onclick = function () {
        state.cap = b.dataset.cap;
        Array.prototype.forEach.call(body.querySelectorAll("[data-cap]"), function (x) { x.classList.toggle("on", x === b); });
        renderCapPanel();
      };
    });
    renderCapPanel();
    if (state.detailed) {
      var wrap = $("flmDetailBtnWrap");
      if (wrap) {
        wrap.innerHTML = '<div class="flm-row" style="margin-top:3px;"><button class="grow" id="flmOpenDetail">详细暗房 · 曲线 / HSL / 色轮</button></div>';
        $("flmOpenDetail").onclick = openDetail;
      }
    }
  }
  function renderCapPanel() {
    var panel = $("flmCapPanel");
    if (!panel) { return; }
    var c = CAPS.filter(function (x) { return x.k === state.cap; })[0] || CAPS[0];
    var pc = $(c.id);
    var cur = pc ? pc.value : (c.k === "exp" ? 0 : (c.k === "grain" || c.k === "vig" ? 22 : (c.k === "conc" ? 100 : 0)));
    panel.innerHTML =
      '<div class="flm-slider-box">' +
        '<div class="flm-bubble" id="flmBubble"></div>' +
        '<div class="flm-slider-top"><span>' + c.label + '</span><b id="flmCapVal">' + c.fmt(cur) + '</b></div>' +
        '<input id="flmCapRange" type="range" min="' + c.min + '" max="' + c.max + '" step="1" value="' + cur + '" aria-label="' + c.label + '">' +
      '</div>';
    var input = $("flmCapRange"), bubble = $("flmBubble"), lab = $("flmCapVal");
    function show(v, force) {
      var txt = c.fmt(v);
      if (lab) { lab.textContent = txt; }
      if (bubble) {
        bubble.textContent = txt;
        var pct = ((Number(v) - c.min) / (c.max - c.min)) * 100;
        bubble.style.left = Math.max(7, Math.min(93, pct)) + "%";
        if (force) { bubble.classList.add("on"); }
      }
    }
    show(cur, false);
    if (input) {
      input.addEventListener("pointerdown", function () { if (bubble) { bubble.classList.add("on"); } });
      input.addEventListener("input", function () {
        var v = Number(input.value);
        show(v, true);
        if (pc) {
          pc.value = String(v);
          pc.dispatchEvent(new Event("input", { bubbles: true }));
        }
      });
      function commitCap() {
        var v = Number(input.value);
        if (pc) {
          pc.value = String(v);
          pc.dispatchEvent(new Event("change", { bubbles: true }));
        }
        if (root.__fl && root.__fl.commitHistory) {
          try { root.__fl.commitHistory(); } catch (e) { }
        }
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
            '<select id="flmTextFont" style="min-width:126px;">' +
              [["serif","衬线 Serif"],["sans","无衬线 Sans"],["mono","等宽 Mono"],["script","手写 Script"]].map(function (f) { return '<option value="' + f[0] + '"' + (font === f[0] ? " selected" : "") + '>' + f[1] + '</option>'; }).join("") +
            '</select>' +
          '</div>' +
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
    if (fontEl) { fontEl.onchange = function () { fire("textFont", "change", fontEl.value); scheduleFramePreview(); }; }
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
  function downloadUrl(url, fname) {
    if (!url) { return; }
    if (root.FLMobileBridge && typeof root.FLMobileBridge.saveImage === "function") {
      try {
        var r = root.FLMobileBridge.saveImage(url, fname || "Filmlab.jpg", "image/jpeg");
        Promise.resolve(r).then(function (res) {
          if (!bridgeAccepted(res)) { throw new Error("native rejected"); }
        }).catch(function () { toast("原生保存失败，请长按图片保存", 2200); });
        return;
      } catch (e) { }
    }
    fallbackDownload(url, fname || "Filmlab.jpg");
  }

  // ---------------- Step 5 ----------------
  function renderStep5(body) {
    body.innerHTML =
      '<div class="flm-save-card">' +
        '<div class="flm-save-meta"><b id="flmSaveName">' + h(activeName()) + '</b><small id="flmSaveHint">' + (state.exportMode === "original" ? "原图全分辨率 · 分片写入" : "长边 1440px · JPG 92%") + '</small></div>' +
        '<div class="flm-export-opts" id="flmExportOpts">' +
          '<label><input type="radio" name="flmExport" value="1440"' + (state.exportMode !== "original" ? ' checked' : '') + '><b>高清 1440px</b><i>体积小，适合分享</i></label>' +
          '<label><input type="radio" name="flmExport" value="original"' + (state.exportMode === "original" ? ' checked' : '') + '><b>原图全分辨率</b><i>按原图长边导出</i></label>' +
        '</div>' +
      '</div>' +
      '<div class="flm-save-status" id="flmSaveStatus">中央大图就是成片效果；点下方「确认生成」出片。</div>';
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
    try { return JSON.parse(String(out)); } catch (e2) { return { ok: true, uri: "", raw: out }; }
  }
  function savePhoto() {
    if (!root.__fl) { return; }
    if (!currentImg()) { toast("先导入一张照片", 1600); return; }
    if (state.saving) { toast("正在出片，稍等…", 1200); return; }
    state.saving = true;
    updateFoot();
    var status = $("flmSaveStatus");
    var original = state.exportMode === "original";
    var edge = original ? Math.max(1440, Number((currentImg() && currentImg().naturalWidth) || 1440)) : 1440;
    if (status) { status.textContent = original ? "正在按原图长边 " + edge + "px 渲染，随后分片写入相册…" : "正在 1024 分块渲染并编码 1440px 长边…"; }
    setTimeout(function () {
      var url = null;
      try { url = root.__fl.fullExportPreview(edge, original ? 2048 : 1024); } catch (e) { url = null; }
      if (!url) {
        try { url = root.__fl.composeSmall(edge).toDataURL("image/jpeg", 0.92); } catch (e2) { url = null; }
      }
      if (!url) { state.saving = false; updateFoot(); if (status) { status.textContent = "出片失败：渲染没有返回画布"; } toast("出片失败", 1800); return; }
      var fname = "Filmlab_" + safeName(activeName()) + "_" + nowDate().replace(/-/g, "") + (original ? "_Full" : "") + ".jpg";
      var meta = { name: fname, mime: "image/jpeg", longEdge: edge, tile: original ? 2048 : 1024, film: activeName(), date: nowDate(), full: original };
      try {
        var saved = chunkedSave(url, fname, meta);
        if (saved) {
          state.saving = false; updateFoot();
          lastSavedUri = saved.uri || "";
          if (status) { status.textContent = "已存至系统相册 Pictures/FilmLab · " + fname; }
          showResult(url, fname, saved);
          toast("已存至系统相册 Pictures/FilmLab", 2200);
          return;
        }
      } catch (e3) {
        state.saving = false; updateFoot();
        if (status) { status.textContent = "原生分片写入失败：" + (e3.message || e3); }
        toast("原生写入失败，已回退成片卡", 2200);
        showResult(url, fname);
        return;
      }
      state.saving = false;
      updateFoot();
      if (status) { status.textContent = "已生成 · " + fname + " · 长按大图可存相册"; }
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
    asideRight = document.querySelector(".app aside.right");
    if (!asideRight || !el.detailHost) { toast("详细面板未就绪", 1600); return; }
    asideHome = asideRight.parentNode; asideNext = asideRight.nextSibling;
    el.detailHost.appendChild(asideRight);
    el.detail.classList.add("on");
  }
  function closeDetail() {
    if (el.detail) { el.detail.classList.remove("on"); }
    if (asideRight && asideHome) { asideHome.insertBefore(asideRight, asideNext); }
    asideRight = null; asideHome = null; asideNext = null;
  }
  function setDetailed(on) {
    state.detailed = !!on;
    if (!state.detailed) { closeDetail(); }
    if (el.setDetailed) { el.setDetailed.checked = state.detailed; }
    updateChrome();
    if (state.step === 2 && !state.tab) { renderCurrent(); }
  }
  function setTheme(id) {
    if (!THEMES[id]) { return false; }
    config.theme = id; config.tokens = {};
    applyTheme(); saveConfig(); renderThemeButtons();
    toast(THEMES[id].label + " · 已换肤", 1300);
    return true;
  }
  function openPreset() {
    renderPresetList();
    if (el.preset) { el.preset.classList.add("on"); }
  }
  function closePreset() {
    if (el.preset) { el.preset.classList.remove("on"); }
  }
  function renderPresetList() {
    if (!el.presetGrid) { return; }
    var all = entries();
    var list = TOP14.map(function (name) { return all.filter(function (e) { return e.name === name; })[0]; }).filter(Boolean);
    if (list.length < 14) { all.forEach(function (e) { if (list.length < 14 && list.indexOf(e) < 0) { list.push(e); } }); }
    el.presetGrid.innerHTML = list.map(function (e) {
      return '<button type="button" class="flm-preset-card' + (e.name === activeName() ? " on" : "") + '" data-preset="' + h(e.name) + '"><b>' + h(e.name) + '</b><i>' + h(e.fam || e.cat || "王牌胶卷") + '</i></button>';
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
    renderThemeButtons(); renderLayoutButtons(); applyTopIcons();
    el.settings.classList.add("on");
  }
  function closeSettings() { el.settings.classList.remove("on"); }

  // ---------------- 舞台手势 ----------------
  function resetStageView() {
    var w = $("stageWrap");
    if (w) { w.style.transform = "translate(0px,0px) scale(1)"; }
    var tag = $("zoomTag"); if (tag) { tag.style.display = "none"; }
  }
  function setStageView(panX, panY, zoom) {
    var w = $("stageWrap");
    if (!w) { return; }
    w.style.transform = "translate(" + panX + "px," + panY + "px) scale(" + zoom + ")";
    var tag = $("zoomTag");
    if (tag) { tag.textContent = Math.round(zoom * 100) + "%"; tag.style.display = zoom !== 1 ? "block" : "none"; }
  }
  function bindGestures() {
    if (!el.stage) { return; }
    var pointers = {};
    var count = 0;
    var start = null;
    var pinch0 = 0, zoom0 = 1, pan0 = { x: 0, y: 0 };
    var holdTimer = null, holdOn = false;
    var tapStart = 0, tapX = 0, tapY = 0;

    function currentTransform() {
      var w = $("stageWrap");
      if (!w) { return { x: 0, y: 0, z: 1 }; }
      var tr = w.style.transform || "";
      var m = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)\s*scale\(([-\d.]+)\)/.exec(tr);
      return m ? { x: Number(m[1]), y: Number(m[2]), z: Number(m[3]) } : { x: 0, y: 0, z: 1 };
    }
    function pt(ev) { return { x: ev.clientX, y: ev.clientY }; }
    function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }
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
        tapStart = performance.now(); tapX = ev.clientX; tapY = ev.clientY;
        clearHold();
        holdTimer = setTimeout(function () { if (count === 1) { peekOn(); toast("原图对比", 900); } }, 460);
      } else if (count === 2) {
        clearHold();
        var a = Object.keys(pointers).map(function (k) { return pointers[k]; });
        pinch0 = dist(a[0], a[1]);
        var t2 = currentTransform(); zoom0 = t2.z; pan0 = { x: t2.x, y: t2.y };
      }
      try { el.stage.setPointerCapture(ev.pointerId); } catch (e) { }
    }, { passive: false });
    el.stage.addEventListener("pointermove", function (ev) {
      if (!pointers[ev.pointerId]) { return; }
      pointers[ev.pointerId] = pt(ev);
      if (count === 1 && start) {
        var dx = ev.clientX - start.p.x, dy = ev.clientY - start.p.y;
        if (Math.hypot(dx, dy) > 5) { clearHold(); }
        if (start.z > 1 || Math.hypot(dx, dy) > 5) {
          ev.preventDefault();
          setStageView(start.x + dx, start.y + dy, start.z);
        }
      } else if (count === 2) {
        var a = Object.keys(pointers).map(function (k) { return pointers[k]; });
        if (a.length >= 2 && pinch0 > 8) {
          ev.preventDefault();
          var z = Math.max(1, Math.min(4, zoom0 * dist(a[0], a[1]) / pinch0));
          setStageView(pan0.x, pan0.y, z);
        }
      }
    }, { passive: false });
    function up(ev) {
      if (!pointers[ev.pointerId]) { return; }
      delete pointers[ev.pointerId]; count = Math.max(0, count - 1);
      clearHold(); peekOff();
      if (count === 0) {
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
      el.filmPill.onclick = function () {
        if (currentImg()) { goStep(1); }
        else { openPreset(); }
      };
    }
    if (el.emptyStudio) { el.emptyStudio.onclick = openPreset; }
    if (el.emptySettings) { el.emptySettings.onclick = openSettings; }
    if (el.presetClose) { el.presetClose.onclick = closePreset; }
    if (el.preset) { el.preset.onclick = function (ev) { if (ev.target === el.preset) { closePreset(); } }; }
    if (el.confirm) { el.confirm.onclick = savePhoto; }
    if (el.open) { el.open.onclick = pickImage; }
    if (el.camera) { el.camera.onclick = openCamera; }
    if (el.emptyCamera) { el.emptyCamera.onclick = openCamera; }
    if (el.emptyImport) { el.emptyImport.onclick = pickImage; }
    if (el.peek) {
      var peekHeld = false;
      var peekOn = function () {
        if (peekHeld) { return; }
        peekHeld = true;
        if (el.stage) { el.stage.classList.add("peeking"); }
        var b = $("btnPeek2");
        if (b) { b.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: 1, clientY: 1 })); }
        toast("原图对比", 900);
      };
      var peekOff = function () {
        if (!peekHeld) { return; }
        peekHeld = false;
        if (el.stage) { el.stage.classList.remove("peeking"); }
        root.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
      };
      el.peek.addEventListener("pointerdown", function (ev) { ev.preventDefault(); peekOn(); });
      el.peek.addEventListener("pointerup", peekOff);
      el.peek.addEventListener("pointercancel", peekOff);
      el.peek.addEventListener("pointerleave", peekOff);
    }
    if (el.drawerHandle) {
      var swipeY = 0, swiped = false;
      el.drawerHandle.onclick = function () {
        if (swiped) { swiped = false; return; }
        toggleDrawer();
      };
      el.drawerHandle.addEventListener("pointerdown", function (ev) {
        swipeY = ev.clientY; swiped = false;
        try { el.drawerHandle.setPointerCapture(ev.pointerId); } catch (e) { }
      });
      el.drawerHandle.addEventListener("pointerup", function (ev) {
        var dy = ev.clientY - swipeY;
        if (Math.abs(dy) < 18) { return; }
        swiped = true;
        if (dy < 0 && el.root.dataset.drawer === "collapsed") { delete el.root.dataset.drawer; }
        else if (dy > 0 && el.root.dataset.drawer !== "collapsed") { el.root.dataset.drawer = "collapsed"; }
      });
    }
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
    if (el.setReset) {
      el.setReset.onclick = function () {
        config = { theme: "silver-amber", tokens: {}, layout: { flow: "stepper", workspace: "drawer", hand: "right", density: "roomy", filmView: "strip", top: Object.assign({}, DEFAULT_TOP), barHeight: 44, radius: 14, blur: 18, gap: 10 } };
        state.detailed = false; state.filter = "top"; state.cap = "conc"; state.view = "strip";
        saveConfig(); applyTheme(); applyLayout(); renderAll(); toast("已恢复默认", 1400);
      };
    }
    if (el.settings) {
      Array.prototype.forEach.call(el.settings.querySelectorAll("[data-workspace]"), function (b) {
        b.onclick = function () { setLayout({ workspace: b.dataset.workspace }); };
      });
      Array.prototype.forEach.call(el.settings.querySelectorAll("[data-hand]"), function (b) {
        b.onclick = function () { setLayout({ hand: b.dataset.hand }); toast(b.dataset.hand === "left" ? "左手 · 全界面已镜像" : "右手 · 全界面已复位", 1300); };
      });
      Array.prototype.forEach.call(el.settings.querySelectorAll("[data-density]"), function (b) {
        b.onclick = function () { setLayout({ density: b.dataset.density }); toast(b.dataset.density === "compact" ? "紧凑 · 32dvh" : "舒展 · 48dvh", 1200); };
      });
      Array.prototype.forEach.call(el.settings.querySelectorAll("[data-filmview]"), function (b) {
        b.onclick = function () { setLayout({ filmView: b.dataset.filmview }); };
      });
      Array.prototype.forEach.call(el.settings.querySelectorAll("[data-topicon]"), function (c) {
        c.onchange = function () {
          config.layout.top[c.dataset.topicon] = !!c.checked;
          applyTopIcons(); saveConfig();
          toast(c.checked ? "顶栏已显示" : "顶栏已隐藏", 900);
        };
      });
    }
    var f = $("inpImg");
    if (f) {
      f.addEventListener("change", function () {
        setTimeout(function () {
          var im = currentImg();
          if (im) { toast("底片已进暗房", 1400); }
          if (state.step === 0 && !state.tab) { renderStep1(el.body); }
          updateChrome();
        }, 500);
      });
    }
    bindGestures();
  }

  // ---------------- 对外 API ----------------
  var API = {
    version: "R12-M5",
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
    setLayout: function (cfg) {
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
      applyLayout(); saveConfig(); renderCurrent(); applySheetMode();
      setTimeout(function () { if (el.stage) { root.dispatchEvent(new Event("resize")); } }, 60);
      return true;
    },
    registerAction: function (slot, def) {
      if (!def || !def.id || !actions[slot]) { return false; }
      actions[slot] = actions[slot].filter(function (a) { return a.id !== def.id; });
      actions[slot].push(Object.assign({}, def));
      renderActions(); return true;
    },
    removeAction: function (id) {
      var removed = false;
      Object.keys(actions).forEach(function (slot) {
        var len = actions[slot].length;
        actions[slot] = actions[slot].filter(function (a) { return a.id !== id; });
        if (actions[slot].length !== len) { removed = true; }
      });
      renderActions(); return removed;
    },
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
      if (state.step === 0 && !state.tab) { renderStep1(el.body); }
      applySheetMode();
      syncStagePreview();
      return true;
    },
    openSettings: openSettings,
    closeSettings: closeSettings,
    openDetail: openDetail,
    closeDetail: closeDetail,
    setDetailed: setDetailed,
    resetStageView: resetStageView,
    getState: function () {
      return { step: state.step, tab: state.tab, detailed: state.detailed, flow: config.layout.flow, workspace: config.layout.workspace, hand: config.layout.hand, density: config.layout.density, filmView: config.layout.filmView, theme: config.theme, mounted: mounted, actions: Object.keys(actions).reduce(function (o, k) { o[k] = actions[k].length; return o; }, {}) };
    },
    isMobile: isMobileViewport
  };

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
    // 视口变化只切换外壳，不重载照片与参数
    var t = null;
    root.addEventListener("resize", function () {
      if (t) { clearTimeout(t); }
      t = setTimeout(function () {
        switchViewport();
        if (mounted) { root.dispatchEvent(new Event("resize")); }
      }, 150);
    });
    setTimeout(updateChrome, 900);
  }

  if (document.readyState === "loading") { document.addEventListener("DOMContentLoaded", init, { once: true }); }
  else { init(); }
})(window);
