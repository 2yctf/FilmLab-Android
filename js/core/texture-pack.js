/* FilmLab Core · R12-M7 · 离线物理纹理包
 * 2048px 程序化高分辨率银盐颗粒 / 光学漏光 / 微尘划痕 / 暗角。
 * 预览用 CSS 叠层（mix-blend-mode），导出用 Canvas2D 同一套叠层参数。
 */
(function (root) {
  "use strict";
  var MAN = {
    grain_fine: { file: "grain_fine.png", kind: "grain", name: "细银盐", blend: "overlay" },
    grain_medium: { file: "grain_medium.png", kind: "grain", name: "中银盐", blend: "overlay" },
    grain_coarse: { file: "grain_coarse.png", kind: "grain", name: "粗银盐", blend: "overlay" },
    leak_amber: { file: "leak_amber.png", kind: "leak", name: "琥珀烧片", blend: "screen" },
    leak_red: { file: "leak_red.png", kind: "leak", name: "红边烧片", blend: "screen" },
    leak_cyan: { file: "leak_cyan.png", kind: "leak", name: "冷青烧片", blend: "screen" },
    leak_dual: { file: "leak_dual.png", kind: "leak", name: "双色烧片", blend: "screen" },
    dust: { file: "dust_scratches.png", kind: "dust", name: "微尘划痕", blend: "normal" },
    vignette: { file: "vignette_optical.png", kind: "vignette", name: "光学暗角", blend: "normal" }
  };
  var DIR = "./assets/textures/";
  var imgs = {}, loading = {};
  var DEF = { grain: "none", grainAmt: 55, leak: "none", leakAmt: 55, dust: 0, vignette: 0, strength: 100 };
  var cfg = load();

  function load() {
    try {
      var o = JSON.parse(localStorage.getItem("fl_texture_v1") || "null");
      if (o && typeof o === "object") { return Object.assign({}, DEF, o); }
    } catch (e) { }
    return Object.assign({}, DEF);
  }
  function save() { try { localStorage.setItem("fl_texture_v1", JSON.stringify(cfg)); } catch (e) { } }
  function config() { return Object.assign({}, cfg); }
  function activeId(id, c) {
    c = c || cfg;
    if ((Number(c.strength) || 0) <= 0) { return false; }
    var m = MAN[id];
    if (!m) { return false; }
    if (m.kind === "grain") { return c.grain === id && Number(c.grainAmt) > 0; }
    if (m.kind === "leak") { return c.leak === id && Number(c.leakAmt) > 0; }
    if (m.kind === "dust") { return id === "dust" && Number(c.dust) > 0; }
    if (m.kind === "vignette") { return id === "vignette" && Number(c.vignette) > 0; }
    return false;
  }
  // ★ R12-M9：只保留“当前真正会画出来”的纹理 Image。
  // 选择「无」/强度归零/切换颗粒或漏光型号时，旧贴图立即释放，避免 2048px 解码位图常驻。
  function prune(c) {
    c = c || cfg;
    Object.keys(imgs).forEach(function (id) {
      if (!activeId(id, c)) { delete imgs[id]; }
    });
  }
  function releaseAll() {
    Object.keys(imgs).forEach(function (id) { delete imgs[id]; });
    if (previewEl) { previewEl.innerHTML = ""; previewEl.style.display = "none"; }
  }
  function set(patch) { Object.assign(cfg, patch || {}); prune(cfg); save(); return config(); }
  function on(kind) {
    if (kind === "grain") { return cfg.grain !== "none"; }
    if (kind === "leak") { return cfg.leak !== "none"; }
    if (kind === "dust") { return Number(cfg.dust) > 0; }
    if (kind === "vignette") { return Number(cfg.vignette) > 0; }
    return false;
  }
  function ensure(id) {
    if (!id || id === "none" || imgs[id]) { return Promise.resolve(imgs[id] || null); }
    if (loading[id]) { return loading[id]; }
    var m = MAN[id];
    if (!m) { return Promise.resolve(null); }
    loading[id] = new Promise(function (res, rej) {
      var im = new Image();
      im.onload = function () {
        delete loading[id];
        // 加载期间用户可能已切到「无」，此时不再把解码结果挂回缓存。
        if (activeId(id, cfg)) { imgs[id] = im; }
        res(im);
      };
      im.onerror = function () { delete loading[id]; rej(new Error("texture load failed: " + id)); };
      im.src = DIR + m.file;
    });
    return loading[id];
  }
  function ensureCfg(c) {
    c = c || cfg;
    prune(c);
    var jobs = [];
    if (Number(c.strength) > 0) {
      if (c.grain && c.grain !== "none" && Number(c.grainAmt) > 0) { jobs.push(ensure(c.grain)); }
      if (c.leak && c.leak !== "none" && Number(c.leakAmt) > 0) { jobs.push(ensure(c.leak)); }
      if (Number(c.dust) > 0) { jobs.push(ensure("dust")); }
      if (Number(c.vignette) > 0) { jobs.push(ensure("vignette")); }
    }
    return Promise.all(jobs).catch(function () { return []; });
  }

  function alphaOf(kind, c) {
    var s = Math.max(0, Math.min(100, Number(c.strength) || 0)) / 100;
    if (kind === "grain") { return (Number(c.grainAmt) / 100) * 0.42 * s; }
    if (kind === "leak") { return (Number(c.leakAmt) / 100) * 0.62 * s; }
    if (kind === "dust") { return (Number(c.dust) / 100) * 0.55 * s; }
    if (kind === "vignette") { return (Number(c.vignette) / 100) * 0.72 * s; }
    return 0;
  }

  function fit(ctx, img, W, H, mode) {
    if (mode === "cover") {
      var sc = Math.max(W / img.width, H / img.height);
      var dw = img.width * sc, dh = img.height * sc;
      ctx.drawImage(img, (W - dw) / 2, (H - dh) / 2, dw, dh);
    } else if (mode === "tile") {
      var side = Math.max(512, Math.round(Math.max(W, H) / 3));
      for (var y = 0; y < H; y += side) {
        for (var x = 0; x < W; x += side) { ctx.drawImage(img, x, y, side, side); }
      }
    } else {
      ctx.drawImage(img, 0, 0, W, H);
    }
  }

  function applyToCanvas(cv, c) {
    c = c || cfg;
    if (!cv || typeof document === "undefined") { return { applied: 0 }; }
    var ctx = cv.getContext("2d");
    var applied = 0;
    var stack = [];
    if (c.grain !== "none") { stack.push([c.grain, "overlay", alphaOf("grain", c), "tile"]); }
    if (c.leak !== "none") { stack.push([c.leak, "screen", alphaOf("leak", c), "cover"]); }
    if (Number(c.dust) > 0) { stack.push(["dust", "source-over", alphaOf("dust", c), "tile"]); }
    if (Number(c.vignette) > 0) { stack.push(["vignette", "multiply", alphaOf("vignette", c), "cover"]); }
    stack.forEach(function (it) {
      var img = imgs[it[0]];
      if (!img || it[2] <= 0) { return; }
      ctx.save();
      ctx.globalCompositeOperation = it[1];
      ctx.globalAlpha = Math.max(0, Math.min(1, it[2]));
      fit(ctx, img, cv.width, cv.height, it[3]);
      ctx.restore();
      applied++;
    });
    return { applied: applied, cfg: config() };
  }

  var previewEl = null;
  function preview(cv, c) {
    c = c || cfg;
    if (!cv || !cv.parentElement) { return null; }
    var host = cv.parentElement;
    if (!previewEl || previewEl.parentElement !== host) {
      previewEl = document.createElement("div");
      previewEl.id = "flmTexPreview";
      previewEl.setAttribute("aria-hidden", "true");
      host.appendChild(previewEl);
    }
    var r = cv.getBoundingClientRect(), hr = host.getBoundingClientRect();
    previewEl.style.left = (r.left - hr.left) + "px";
    previewEl.style.top = (r.top - hr.top) + "px";
    previewEl.style.width = r.width + "px";
    previewEl.style.height = r.height + "px";
    function layer(kind, id, amount) {
      if (!id || id === "none" || amount <= 0) { return ""; }
      var m = MAN[id]; if (!m) { return ""; }
      var blend = m.blend === "normal" ? "normal" : m.blend;
      var size = kind === "grain" ? "768px 768px" : (kind === "dust" ? "860px 860px" : "cover");
      var rep = kind === "grain" || kind === "dust" ? "repeat" : "no-repeat";
      return '<i style="background-image:url(' + DIR + m.file + ');background-size:' + size + ';background-repeat:' + rep +
        ';mix-blend-mode:' + blend + ';opacity:' + amount.toFixed(3) + '"></i>';
    }
    previewEl.innerHTML =
      layer("grain", c.grain, alphaOf("grain", c)) +
      layer("leak", c.leak, alphaOf("leak", c)) +
      layer("dust", "dust", c.dust > 0 ? alphaOf("dust", c) : 0) +
      layer("vignette", "vignette", c.vignette > 0 ? alphaOf("vignette", c) : 0);
    previewEl.style.display = previewEl.innerHTML ? "block" : "none";
    if (c.grain !== "none" || c.leak !== "none" || c.dust > 0 || c.vignette > 0) { ensureCfg(c); }
    return { layers: previewEl.children.length, w: r.width, h: r.height };
  }
  function hidePreview() { if (previewEl) { previewEl.style.display = "none"; previewEl.innerHTML = ""; } }

  if (root.ResizeObserver) {
    // 舞台尺寸变化时由宿主调用 preview()；这里只负责卸载
  }

  root.FLTexturePack = {
    MAN: MAN, DIR: DIR, config: config, set: set, ensure: ensure, ensureCfg: ensureCfg,
    on: on, applyToCanvas: applyToCanvas, preview: preview, hidePreview: hidePreview,
    releaseAll: releaseAll, prune: prune
  };
})(window);
