/* FilmLab Mobile · R12-M8 · 接触印样胶片库
 * 结构：紧凑顶栏 / 搜索 + 筛选 / 精选·收藏·全部·筛选 / 配方与 LUT 入口 /
 *       压缩试色条 / 当前照片试色网格（默认 3 列，首屏至少两行）。
 */
(function (root) {
  "use strict";
  var FAV = "fl_film_favs_v1";
  var state = {
    open: false, view: "top", brand: "all", style: "all", q: "", cols: 3,
    preview: null, applied: null, filtersOpen: false
  };
  var host = null, gridObs = null, backPushed = false, previewToken = 0;

  function $(id) { return document.getElementById(id); }
  function h(s) { return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); }
  function entries() { try { return (root.__fl && root.__fl.mobileEntries) ? root.__fl.mobileEntries() : []; } catch (e) { return []; } }
  function favs() { try { return JSON.parse(root.localStorage.getItem(FAV) || "[]"); } catch (e) { return []; } }
  function saveFavs(a) { try { root.localStorage.setItem(FAV, JSON.stringify(a)); } catch (e) { } }
  function isFav(n) { return favs().indexOf(n) >= 0; }
  function toggleFav(n, b) {
    var a = favs(), i = a.indexOf(n);
    if (i >= 0) { a.splice(i, 1); } else { a.push(n); }
    saveFavs(a);
    if (b) {
      b.classList.toggle("on", i < 0);
      b.textContent = i < 0 ? "★" : "☆";
      b.setAttribute("aria-label", (i < 0 ? "取消收藏 " : "收藏 ") + n);
    }
  }
  function brandOf(e) {
    var cat = String((e && e.cat) || "").trim();
    if (!cat) { return "其他"; }
    if (cat.indexOf("柯达") >= 0) { return "柯达"; }
    if (cat.indexOf("富士") >= 0) { return "富士"; }
    if (cat.indexOf("VSCO") >= 0) { return "VSCO 模拟"; }
    if (cat.indexOf("宝丽来") >= 0) { return "拍立得"; }
    if (cat.indexOf("爱克发") >= 0 || cat.indexOf("伊尔福") >= 0) { return "Agfa / 伊尔福"; }
    if (cat.indexOf("电影") >= 0 || cat.indexOf("Cine") >= 0) { return "CineStill"; }
    if (cat.indexOf("徕卡") >= 0) { return "徕卡"; }
    if (cat.indexOf("Lomo") >= 0) { return "Lomo"; }
    if (cat.indexOf("自研") >= 0) { return "自研"; }
    return cat.split(/\s+/)[0] || "其他";
  }
  function styleOf(e) { return String((e && (e.fam || e.tag)) || "其他").trim() || "其他"; }
  function same(a, b) {
    if (!a || !b) { return false; }
    if (a.id && b.id && a.id === b.id) { return true; }
    return !!a.name && a.name === b.name;
  }
  function match(e) {
    if (state.view === "fav" && !isFav(e.name)) { return false; }
    if (state.brand !== "all" && brandOf(e) !== state.brand) { return false; }
    if (state.style !== "all" && styleOf(e) !== state.style) { return false; }
    var q = String(state.q || "").trim().toLowerCase();
    if (!q) { return true; }
    return [e.name, e.cat, e.fam, e.tag, e.desc].join(" ").toLowerCase().indexOf(q) >= 0;
  }
  function selectedList() {
    var all = entries();
    if (state.view === "top") {
      var top = ["Portra 160", "Portra 400", "Fuji 400H_", "Fujii Velvia 50", "Kodak Tri X320", "VSCOX KG2 Kodak Gold 200", "Ilford HP5", "Kodak Portra 100t", "VSCO M4 Fade", "LateSunset", "Moonlight", "Fuji Classic Neg (经典负片)", "Fuji Classic Chrome (经典正片)", "CineStill 800T (灯光电影卷)"];
      var out = [];
      top.forEach(function (n) { all.forEach(function (e) { if (e.name === n) { out.push(e); } }); });
      if (out.length < 14) { all.forEach(function (e) { if (out.length < 14 && out.indexOf(e) < 0) { out.push(e); } }); }
      return out.filter(match);
    }
    return all.filter(match);
  }
  function brandGroup() {
    var all = entries(), counts = {};
    all.forEach(function (e) { var b = brandOf(e); counts[b] = (counts[b] || 0) + 1; });
    return Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; }).map(function (b) { return { id: b, n: counts[b] }; });
  }
  function styleGroup() {
    var all = entries(), counts = {};
    if (root.FilmStyles && root.FilmStyles.styles) { Object.keys(root.FilmStyles.styles).forEach(function (k) { counts[k] = 0; }); }
    all.forEach(function (e) { var s = styleOf(e); counts[s] = (counts[s] || 0) + 1; });
    return Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; }).map(function (s) { return { id: s, n: counts[s] }; });
  }
  function customList() { try { return (root.__fl && root.__fl.customLuts) ? root.__fl.customLuts() : []; } catch (e) { return []; } }
  function recipeList() { try { return (root.__fl && root.__fl.recipes) ? root.__fl.recipes() : []; } catch (e) { return []; } }
  function filterCount() { return (state.brand !== "all" ? 1 : 0) + (state.style !== "all" ? 1 : 0); }
  function countText() {
    if (state.view === "recipes") { return "我的配方 · " + recipeList().length + " 条"; }
    if (state.view === "custom") { return "自定义 LUT · " + customList().length + " 支"; }
    var n = selectedList().length, bits = [];
    if (state.brand !== "all") { bits.push(state.brand); }
    if (state.style !== "all") { bits.push(styleOf({ fam: state.style })); }
    if (state.view === "fav") { bits.push("收藏"); }
    if (state.q) { bits.push("搜索「" + state.q + "」"); }
    var prefix = bits.length ? bits.join(" · ") + " · " : "";
    return prefix + n + " 支胶卷";
  }

  function build() {
    if (host) { return; }
    host = document.createElement("div");
    host.id = "flmLibrary";
    host.className = "flm-lib2";
    host.setAttribute("role", "dialog");
    host.setAttribute("aria-label", "胶片库");
    host.innerHTML =
      '<div class="flm-lib2-head">' +
        '<button type="button" class="flm-lib2-back" id="flmLibBack" aria-label="返回暗房">←</button>' +
        '<div class="flm-lib2-title"><b>胶片库</b><span id="flmLibCount" aria-live="polite">216 支胶卷</span></div>' +
        '<button type="button" class="flm-lib2-apply" id="flmLibApply">应用并返回</button>' +
      '</div>' +
      '<div class="flm-lib2-tools">' +
        '<div class="flm-lib2-searchwrap"><input id="flmLibQ" type="search" placeholder="搜索胶卷、品牌或风格" autocomplete="off" aria-label="搜索胶卷"><button id="flmLibQClear" type="button" aria-label="清空搜索">✕</button></div>' +
        '<button type="button" class="flm-lib2-cols" id="flmLibCols" aria-label="切换列数">▦ 4</button>' +
      '</div>' +
      '<div class="flm-lib2-views" role="tablist" aria-label="胶片视图">' +
        '<button type="button" data-view="top">精选</button>' +
        '<button type="button" data-view="fav">收藏</button>' +
        '<button type="button" data-view="all">全部</button>' +
        '<button type="button" class="flm-lib2-filter" id="flmLibFilter" aria-expanded="false">筛选<span id="flmLibFilterN"></span></button>' +
      '</div>' +
      '<div class="flm-lib2-filterpanel" id="flmLibFilterPanel" hidden></div>' +
      '<div class="flm-lib2-utility">' +
        '<button type="button" id="flmLibRecipes">我的配方 <small id="flmLibRecipeN">0</small></button>' +
        '<button type="button" id="flmLibCustom">自定义 LUT <small id="flmLibCustomN">0</small></button>' +
        '<button type="button" id="flmLibImportLut">导入 LUT</button>' +
      '</div>' +
      '<div class="flm-lib2-modebar" id="flmLibModeBar" hidden></div>' +
      '<div class="flm-lib2-preview" id="flmLibPreviewWrap">' +
        '<div class="flm-lib2-preview-thumb" id="flmLibPreviewThumb"><span>试色</span></div>' +
        '<div class="flm-lib2-preview-info"><em>试色预览</em><b id="flmLibPreviewName">选择一支胶卷</b><i id="flmLibPreviewMeta">同一张照片 · 不同胶卷</i></div>' +
        '<button type="button" class="flm-lib2-use" id="flmLibUse">应用这支</button>' +
      '</div>' +
      '<div class="flm-lib2-gridhead"><span id="flmLibSheetTitle">接触印样</span><small id="flmLibSheetSub">点缩略图试色 · 双击应用</small></div>' +
      '<div class="flm-lib2-grid" id="flmLibGrid"></div>' +
      '<input type="file" id="flmLibLutFile" accept=".cube,.3dl" hidden>';

    document.body.appendChild(host);
    Array.prototype.forEach.call(host.querySelectorAll(".flm-lib2-views [data-view]"), function (b) {
      b.onclick = function () {
        state.view = b.dataset.view;
        state.filtersOpen = false;
        render();
        host.scrollTop = 0;
      };
    });
    $("flmLibBack").onclick = function () { close(); };
    $("flmLibApply").onclick = function () { applySelected(); };
    $("flmLibUse").onclick = function () { applySelected(); };
    $("flmLibQ").oninput = function () { state.q = this.value; render(); };
    $("flmLibQClear").onclick = function () { state.q = ""; $("flmLibQ").value = ""; render(); };
    $("flmLibCols").onclick = function () {
      state.cols = state.cols === 3 ? 4 : 3;
      $("flmLibCols").textContent = state.cols === 4 ? "▦ 3" : "▦ 4";
      render();
    };
    $("flmLibFilter").onclick = function () { state.filtersOpen = !state.filtersOpen; render(); };
    $("flmLibRecipes").onclick = function () { state.view = "recipes"; render(); };
    $("flmLibCustom").onclick = function () { state.view = "custom"; render(); };
    $("flmLibImportLut").onclick = function () { $("flmLibLutFile").click(); };
    $("flmLibLutFile").onchange = function (ev) {
      var f = ev.target.files && ev.target.files[0]; ev.target.value = "";
      if (!f) { return; }
      var rd = new FileReader();
      rd.onload = function () {
        try {
          var ok = root.__fl && root.__fl.importLutText ? root.__fl.importLutText(String(rd.result), f.name) : null;
          if (ok) {
            state.view = "custom"; state.brand = "all"; state.style = "all";
            render();
            if (root.FLMobileUI && root.FLMobileUI.toast) { root.FLMobileUI.toast("已导入 " + f.name, 1800); }
          } else if (root.FLMobileUI && root.FLMobileUI.toast) { root.FLMobileUI.toast("LUT 解析失败", 2000); }
        } catch (e) { if (root.FLMobileUI && root.FLMobileUI.toast) { root.FLMobileUI.toast("LUT 解析失败", 2000); } }
      };
      rd.readAsText(f);
    };

    root.addEventListener("popstate", function () { if (state.open) { close(true); } });
    root.addEventListener("keydown", function (e) { if (state.open && e.key === "Escape") { close(); } });

    var pull = null;
    host.addEventListener("touchstart", function (ev) {
      if (ev.touches.length !== 1) { pull = null; return; }
      if (ev.target.closest && ev.target.closest("input, textarea, select")) { pull = null; return; }
      if (host.scrollTop > 2) { pull = null; return; }
      pull = { x: ev.touches[0].clientX, y: ev.touches[0].clientY };
    }, { passive: true });
    host.addEventListener("touchmove", function (ev) {
      if (!pull || ev.touches.length !== 1) { return; }
      var dx = ev.touches[0].clientX - pull.x, dy = ev.touches[0].clientY - pull.y;
      if (dy < -8) { pull = null; return; }
      if (dy > 12 && Math.abs(dy) > Math.abs(dx) * 1.30) {
        ev.preventDefault();
        if (dy > 56) { pull = null; close(); }
      }
    }, { passive: false });
    host.addEventListener("touchend", function () { pull = null; }, { passive: true });
    host.addEventListener("touchcancel", function () { pull = null; }, { passive: true });
  }

  function renderFilters() {
    var panel = $("flmLibFilterPanel");
    if (!panel) { return; }
    if (!state.filtersOpen || state.view === "recipes" || state.view === "custom") {
      panel.hidden = true;
      $("flmLibFilter").setAttribute("aria-expanded", "false");
      return;
    }
    var brands = brandGroup(), styles = styleGroup();
    var active = filterCount();
    panel.hidden = false;
    $("flmLibFilter").setAttribute("aria-expanded", "true");
    $("flmLibFilterN").textContent = active ? String(active) : "";
    panel.innerHTML =
      '<div class="flm-lib2-frow"><label>品牌</label><div class="flm-lib2-fchips">' +
        '<button type="button" data-brand="all" class="' + (state.brand === "all" ? "on" : "") + '">全部</button>' +
        brands.map(function (b) { return '<button type="button" data-brand="' + h(b.id) + '" class="' + (state.brand === b.id ? "on" : "") + '">' + h(b.id) + '<small>' + b.n + '</small></button>'; }).join("") +
      '</div></div>' +
      '<div class="flm-lib2-frow"><label>风格</label><div class="flm-lib2-fchips">' +
        '<button type="button" data-style="all" class="' + (state.style === "all" ? "on" : "") + '">全部</button>' +
        styles.map(function (s) { return '<button type="button" data-style="' + h(s.id) + '" class="' + (state.style === s.id ? "on" : "") + '">' + h(s.id) + '<small>' + s.n + '</small></button>'; }).join("") +
      '</div></div>' +
      '<div class="flm-lib2-fclear"><span>' + (active ? "已组合 " + active + " 项筛选" : "品牌 + 风格可组合") + '</span><button type="button" id="flmLibFilterClear"' + (active ? "" : " disabled") + '>清除筛选</button></div>';
    Array.prototype.forEach.call(panel.querySelectorAll("[data-brand]"), function (b) {
      b.onclick = function () { state.brand = b.dataset.brand; render(); };
    });
    Array.prototype.forEach.call(panel.querySelectorAll("[data-style]"), function (b) {
      b.onclick = function () { state.style = b.dataset.style; render(); };
    });
    var clear = $("flmLibFilterClear");
    if (clear) { clear.onclick = function () { state.brand = "all"; state.style = "all"; render(); }; }
  }

  function noPhoto() {
    try {
      var q = root.__fl && root.__fl.queueInfo;
      var info = q ? q() : null;
      return !info || !info.n;
    } catch (err) { return true; }
  }

  function renderPreview() {
    var thumb = $("flmLibPreviewThumb"), name = $("flmLibPreviewName"), meta = $("flmLibPreviewMeta"), use = $("flmLibUse");
    var e = state.preview, noImg = noPhoto();
    if (!e) {
      thumb.innerHTML = '<span>试色</span>'; name.textContent = "选择一支胶卷";
      meta.textContent = "同一张照片 · 不同胶卷";
      use.textContent = "应用这支"; use.disabled = true;
      return;
    }
    var applied = same(e, state.applied);
    name.textContent = e.name || "未命名胶卷";
    meta.textContent = brandOf(e) + " · " + (styleOf(e) || "风格") + (noImg ? " · 还没有照片" : "");
    if (applied) {
      use.textContent = "已应用";
      use.disabled = true;
      meta.textContent += noImg ? " · 导入后生效" : " · 已应用";
    } else {
      use.textContent = "应用这支";
      use.disabled = false;
    }
    thumb.innerHTML = '<span>试色</span>';
    var token = ++previewToken;
    var maker = root.__fl && (root.__fl.mobilePreview || root.__fl.mobileThumb);
    if (maker) {
      Promise.resolve(maker(e, 420)).then(function (url) {
        if (token !== previewToken || !state.open || state.preview !== e || !url) { return; }
        thumb.innerHTML = '<img src="' + url + '" alt="' + h(e.name || "试色") + '">';
      }).catch(function () { });
    }
  }

  function releaseCardThumb(card) {
    if (!card) { return; }
    card.__thumbGen = (card.__thumbGen || 0) + 1;
    card.dataset.loaded = "";
    var th = card.querySelector(".ft");
    var img = th && th.querySelector("img");
    if (img) {
      try { img.src = "data:image/gif;base64,R0lGODlhAQABAAAAACw="; } catch (e) { }
      if (img.parentNode) { img.parentNode.removeChild(img); }
    }
    if (th && !th.querySelector(".ph")) {
      var ph = document.createElement("span");
      ph.className = "ph";
      ph.textContent = "—";
      th.insertBefore(ph, th.firstChild);
    }
  }
  function releaseAllThumbs() {
    if (!host) { return; }
    Array.prototype.forEach.call(host.querySelectorAll(".flm-lib2-card"), releaseCardThumb);
  }
  function thumbFor(card, e) {
    var gen = card.__thumbGen = (card.__thumbGen || 0) + 1;
    var maker = root.__fl && (root.__fl.mobilePreview || root.__fl.mobileThumb);
    var p = maker ? maker(e, state.cols === 4 ? 220 : 300) : Promise.resolve(null);
    Promise.resolve(p).then(function (url) {
      if (url) { return url; }
      return root.__fl && root.__fl.mobileThumb ? root.__fl.mobileThumb(e, 220) : null;
    }).then(function (url) {
      if (!url || card.__thumbGen !== gen || !card.isConnected || card.dataset.loaded !== "1") { return; }
      var th = card.querySelector(".ft");
      var ph = th && th.querySelector(".ph");
      if (ph) { ph.parentNode.removeChild(ph); }
      if (th && !th.querySelector("img")) {
        th.insertAdjacentHTML("afterbegin", '<img src="' + url + '" alt="' + h(e.name || "试色") + '">');
      }
    }).catch(function () { });
  }

  function paintSelection() {
    Array.prototype.forEach.call($("flmLibGrid").querySelectorAll(".flm-lib2-card[data-name]"), function (c) {
      var e = c.__entry;
      if (!e) { return; }
      c.classList.toggle("is-preview", same(e, state.preview));
      c.classList.toggle("is-applied", same(e, state.applied));
      var badge = c.querySelector(".badge");
      if (badge) {
        var pv = same(e, state.preview), ap = same(e, state.applied);
        badge.textContent = ap && pv ? "已应用 · 试色" : ap ? "已应用" : pv ? "试色中" : "";
        badge.className = "badge" + (ap ? " applied" : pv ? " preview" : " none");
      }
    });
    renderPreview();
  }

  function select(e) {
    state.preview = e;
    paintSelection();
  }

  function clearSearchFilters() {
    state.q = ""; state.brand = "all"; state.style = "all"; state.view = "top";
    var q = $("flmLibQ"); if (q) { q.value = ""; }
    render();
  }

  function renderListGrid(mode) {
    var items = mode === "recipes" ? recipeList() : customList();
    var grid = $("flmLibGrid");
    if (!items.length) {
      grid.innerHTML = '<div class="flm-lib2-empty"><b>' + (mode === "recipes" ? "还没有保存的配方" : "还没有自定义 LUT") + '</b>' +
        '<span>' + (mode === "recipes" ? "在编辑器里保存当前配方后，这里会列出来。" : "导入 .cube 或 .3dl，试色与导出都可使用。") + '</span>' +
        (mode === "custom" ? '<button type="button" id="flmLibEmptyImport">导入 LUT</button>' : '') +
        '<button type="button" id="flmLibEmptyBack">回到胶卷</button></div>';
      var back = $("flmLibEmptyBack"); if (back) { back.onclick = function () { state.view = "top"; render(); }; }
      var imp = $("flmLibEmptyImport"); if (imp) { imp.onclick = function () { $("flmLibLutFile").click(); }; }
      return;
    }
    grid.innerHTML = items.map(function (e, i) {
      if (mode === "recipes") {
        return '<button type="button" class="flm-lib2-card recipe" data-recipe="' + i + '"><div class="rt">' +
          (e.thumb ? '<img src="' + e.thumb + '" alt="" style="width:100%;height:100%;object-fit:cover">' : 'RC') +
          '</div><div class="fb"><b>' + h(e.name || "未命名配方") + '</b><small>配方</small></div></button>';
      }
      return '<button type="button" class="flm-lib2-card" data-custom="' + i + '" data-name="' + h(e.name || "") + '">' +
        '<div class="ft"><span class="ph">LUT</span><i class="fav' + (isFav(e.name) ? " on" : "") + '" data-fav="' + i + '">' + (isFav(e.name) ? "★" : "☆") + '</i><em class="badge none"></em></div>' +
        '<div class="fb"><b>' + h(e.name || "自定义 LUT") + '</b><small>3D LUT</small></div></button>';
    }).join("");
    if (mode === "recipes") {
      Array.prototype.forEach.call(grid.querySelectorAll("[data-recipe]"), function (b, i) {
        b.onclick = function () {
          var r = items[i];
          if (!r || !root.__fl || !root.__fl.applyRecipeById) { return; }
          try {
            var ok = root.__fl.applyRecipeById(r.id);
            if (!ok) { if (root.FLMobileUI && root.FLMobileUI.toast) { root.FLMobileUI.toast("配方已失效", 1800); } return; }
            if (root.FLMobileUI && root.FLMobileUI.toast) { root.FLMobileUI.toast("已套用 " + (r.name || "配方"), 1400); }
            if (root.FLMobileUI && root.FLMobileUI.notifyImage) { root.FLMobileUI.notifyImage(); }
            close();
          } catch (err) { if (root.FLMobileUI && root.FLMobileUI.toast) { root.FLMobileUI.toast("配方套用失败", 1800); } }
        };
      });
      return;
    }
    Array.prototype.forEach.call(grid.querySelectorAll("[data-custom]"), function (b, i) {
      var e = items[i]; b.__entry = e;
      b.onclick = function () { select(e); };
      b.ondblclick = function () { select(e); applySelected(); };
      var fav = b.querySelector(".fav");
      if (fav) { fav.onclick = function (ev) { ev.preventDefault(); ev.stopPropagation(); toggleFav(e.name, fav); }; }
      thumbFor(b, e);
    });
  }

  function render() {
    if (!host) { return; }
    var all = entries();
    var mode = state.view === "recipes" || state.view === "custom";
    host.classList.toggle("mode-list", mode);
    $("flmLibCount").textContent = countText();
    $("flmLibPreviewWrap").hidden = mode;
    $("flmLibApply").hidden = mode;
    $("flmLibModeBar").hidden = !mode;
    $("flmLibFilter").hidden = mode;
    $("flmLibCols").hidden = mode;
    $("flmLibQ").closest(".flm-lib2-searchwrap").hidden = mode;
    $("flmLibRecipeN").textContent = String(recipeList().length);
    $("flmLibCustomN").textContent = String(customList().length);
    $("flmLibFilterN").textContent = filterCount() ? String(filterCount()) : "";
    Array.prototype.forEach.call(host.querySelectorAll("[data-view]"), function (b) {
      b.classList.toggle("on", state.view === b.dataset.view);
      b.setAttribute("aria-selected", state.view === b.dataset.view ? "true" : "false");
    });
    $("flmLibFilter").classList.toggle("on", filterCount() > 0);
    if (mode) {
      $("flmLibModeBar").innerHTML = '<b>' + (state.view === "recipes" ? "我的配方" : "自定义 LUT") + '</b><button type="button" id="flmLibModeBack">返回胶卷</button>';
      $("flmLibModeBack").onclick = function () { state.view = "top"; render(); };
      $("flmLibSheetTitle").textContent = state.view === "recipes" ? "已保存配方" : "自定义 LUT";
      $("flmLibSheetSub").textContent = state.view === "recipes" ? "轻点立即套用" : "点缩略图试色 · 双击应用";
    } else {
      $("flmLibSheetTitle").textContent = "接触印样";
      $("flmLibSheetSub").textContent = noPhoto() ? "还没有照片 · 缩略图为占位，导入后生成试色" : "点缩略图试色 · 双击应用";
    }
    renderFilters();

    if (mode) { renderListGrid(state.view); return; }

    var l = selectedList();
    var grid = $("flmLibGrid");
    grid.className = "flm-lib2-grid cols-" + state.cols;
    if (!l.length) {
      var favOnly = state.view === "fav";
      grid.innerHTML = '<div class="flm-lib2-empty"><b>' + (favOnly ? "还没有收藏的胶卷" : "没有命中的胶卷") + '</b>' +
        '<span>' + (favOnly ? "在缩略图右上角点 ☆ 就会出现在这里。" : "长卷名、品牌和风格都可搜索；也可以清除筛选后看全部 " + all.length + " 支。") + '</span>' +
        '<button type="button" id="flmLibEmptyClear">' + (favOnly ? "去全部胶卷" : "清除搜索与筛选") + '</button></div>';
      var ec = $("flmLibEmptyClear");
      if (ec) {
        ec.onclick = favOnly ? function () { state.view = "all"; state.q = ""; state.brand = "all"; state.style = "all"; $("flmLibQ").value = ""; render(); }
          : clearSearchFilters;
      }
      return;
    }
    grid.innerHTML = l.map(function (e) {
      var pv = same(e, state.preview), ap = same(e, state.applied);
      var badge = ap && pv ? "已应用 · 试色" : ap ? "已应用" : pv ? "试色中" : "";
      return '<button type="button" class="flm-lib2-card' + (pv ? " is-preview" : "") + (ap ? " is-applied" : "") + '" data-name="' + h(e.name) + '">' +
        '<div class="ft"><span class="ph">—</span><i class="fav' + (isFav(e.name) ? " on" : "") + '" data-fav="' + h(e.name) + '" aria-label="' + (isFav(e.name) ? "取消收藏 " : "收藏 ") + h(e.name) + '">' + (isFav(e.name) ? "★" : "☆") + '</i><em class="badge ' + (ap ? "applied" : pv ? "preview" : "none") + '">' + badge + '</em></div>' +
        '<div class="fb"><b>' + h(e.name) + '</b><small>' + h(brandOf(e)) + ' · ' + h(styleOf(e)) + '</small></div></button>';
    }).join("");

    Array.prototype.forEach.call(grid.querySelectorAll(".fav"), function (f) {
      f.onclick = function (ev) { ev.preventDefault(); ev.stopPropagation(); toggleFav(f.dataset.fav, f); if (state.view === "fav") { render(); } };
    });
    Array.prototype.forEach.call(grid.querySelectorAll(".flm-lib2-card"), function (b) {
      var e = l.filter(function (x) { return x.name === b.dataset.name; })[0]; b.__entry = e;
      b.setAttribute("aria-label", "试色 " + (e ? e.name : "胶卷"));
      b.onclick = function () { select(e); };
      b.ondblclick = function () { select(e); applySelected(); };
    });

    if (gridObs) { try { gridObs.disconnect(); } catch (e) { } }
    gridObs = root.IntersectionObserver ? new IntersectionObserver(function (items) {
      items.forEach(function (it) {
        var card = it.target;
        // ★ R12-M9：离开可视区（含 220px 预取带）立即回收缩略图，
        // 只保留文字卡片；避免滚一遍 216 支胶卷后几百张解码位图全留在渲染进程。
        if (!it.isIntersecting) { releaseCardThumb(card); return; }
        if (card.dataset.loaded === "1") { return; }
        card.dataset.loaded = "1";
        if (card.__entry) { thumbFor(card, card.__entry); }
      });
    }, { root: host, rootMargin: "220px", threshold: .04 }) : null;
    Array.prototype.forEach.call(grid.querySelectorAll(".flm-lib2-card"), function (b) {
      if (gridObs) { gridObs.observe(b); } else if (b.__entry) { thumbFor(b, b.__entry); }
    });
    paintSelection();
  }

  function applySelected() {
    var e = state.preview;
    if (!e) {
      if (root.FLMobileUI && root.FLMobileUI.toast) { root.FLMobileUI.toast("先点一支胶卷试色", 1600); }
      return;
    }
    if (!root.__fl || !root.__fl.applyEntry) { close(); return; }
    Promise.resolve(root.__fl.applyEntry(e)).then(function (r) {
      state.applied = r || e;
      if (root.FLMobileUI && root.FLMobileUI.notifyImage) { root.FLMobileUI.notifyImage(); }
      close();
    }).catch(function () {
      if (root.FLMobileUI && root.FLMobileUI.toast) { root.FLMobileUI.toast("胶卷加载失败", 1800); }
    });
  }

  function open() {
    build();
    if (state.open) { return; }
    state.open = true;
    state.preview = null;
    if (!state.q) { state.view = "top"; state.brand = "all"; state.style = "all"; state.filtersOpen = false; }
    document.documentElement.classList.add("flm-lib-open");
    if (!backPushed) { try { history.pushState({ flmLib: 1 }, ""); backPushed = true; } catch (e) { } }
    var act = root.__fl && root.__fl.activeLut ? root.__fl.activeLut() : null;
    var es = entries(), cur = null;
    if (act) {
      for (var i = 0; i < es.length; i++) {
        if (es[i].id === act.id || es[i].name === act.name) { cur = es[i]; state.applied = es[i]; break; }
      }
    }
    render();
    if (cur) { select(cur); }
    else if (es.length) { select(selectedList()[0] || es[0]); }
    host.scrollTop = 0;
    // ★ R12-M9：先建卡再挂 .on。否则首次打开时同步渲染几百张缩略图会把 240ms
    // 过渡整段吃掉，用户看到的是“瞬间切屏”而不是底部抽屉上滑。
    host.classList.add("on");
  }

  function close(fromPop) {
    if (!host || !state.open) { return; }
    state.open = false;
    host.classList.remove("on");
    host.classList.remove("mode-list");
    setTimeout(function () { if (!state.open) { releaseAllThumbs(); } }, 280);
    if (gridObs) { try { gridObs.disconnect(); gridObs = null; } catch (e) { } }
    document.documentElement.classList.remove("flm-lib-open");
    if (backPushed && !fromPop) { backPushed = false; try { history.back(); } catch (e) { } }
    else { backPushed = false; }
    if (root.__fl && root.__fl.draw) { root.__fl.draw(); }
  }

  root.FLFilmLibrary = {
    open: open,
    close: close,
    isOpen: function () { return state.open; },
    render: render,
    state: state,
    filterCount: filterCount
  };
})(window);
