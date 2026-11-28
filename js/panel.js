/* 胶片模拟面板 v2 —— 只做「收参数 + 调宿主 + 显示状态」，所有像素操作在 jsx/host.jsx。
 *
 * 三条体验线：
 *   1) 风格标注：styles.js 给每支 LUT 推「风格 tag + 一句话调性」，卡片与试印窗都显示。
 *   2) 小图预览：滑杆/换片只跑 **代理文档（420px）** 的 flPreview，原图只在「应用」时动。
 *      勾了「大图也跟」才回到旧的整幅 flApply（900ms 防抖，慢但真）。
 *   3) 暗房感：显影/定影/试印的阶段文案 + CSS 安全灯 + 齿孔，纯视觉，不影响对比度。
 */
(function () {
  var cs = new CSInterface();
  var IN_CEP = (typeof window.__adobe_cep__ !== "undefined");

  /* 灰屏修复（v2.9.2）：CEP 浮窗首次显示时偶发不重绘，强推一次合成 */
  function flKickPaint(tag) {
    try {
      var b = document.body;
      if (!b) return;
      b.style.transform = "translateZ(0)";
      void b.offsetHeight;
      requestAnimationFrame(function () { b.style.transform = "none"; });
    } catch (e) {}
  }
  window.addEventListener("load", function () {
    flKickPaint("load");
    setTimeout(function () { flKickPaint("t300"); }, 300);
    setTimeout(function () { flKickPaint("t900"); }, 900);
  });
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden) setTimeout(function () { flKickPaint("visible"); }, 50);
  });
  window.addEventListener("focus", function () { flKickPaint("focus"); });
  var allLuts = [];
  var selected = null;        // {name, path, brand, style}
  var currentBrand = "all";
  var tint = [255, 90, 30];
  var appliedGroup = null;
  var previewTimer = null;
  var previewBusy = false;

  function $(id) { return document.getElementById(id); }

  function status(msg, kind) {
    var el = $("status");
    el.textContent = msg;
    el.className = "status" + (kind ? " " + kind : "");
  }

  // ★ 每次调用前重新 evalFile 宿主脚本：否则面板只在打开时加载一次 host.jsx，
  //   改了 jsx 必须重开面板才生效（这个坑踩过）。文件 18KB，重读代价可以忽略。
  var HOST_JSX = (function () {
    try {
      var base = cs.getSystemPath(SystemPath.EXTENSION);
      return String(base).replace(/\\/g, "/") + "/jsx/host.jsx";
    } catch (e) { return ""; }
  })();

  function call(script, onDone) {
    if (!IN_CEP) {
      status("未运行在 PS 里：仅面板预览，无法执行", "err");
      if (onDone) { onDone(null); }
      return;
    }
    // 缺陷 13：小面板每次 call 都重解析 host.jsx（几十 ms）。已经加载过就不再 eval。
    var pre = HOST_JSX ? ('if (typeof flListLuts !== "function") { $.evalFile("' + HOST_JSX + '"); }') : "";
    cs.evalScript(pre + script, function (raw) {
      if (raw === "EvalScript error." || raw === "" || raw === undefined) {
        status("宿主脚本无响应（PS 里请确认没开着模态对话框）", "err");
        if (onDone) { onDone(null); }
        return;
      }
      var data;
      // ★ PS 2026 的 CEP 会把 evalScript 的返回值整串 URL 编码（空格变 %20），先还原
      try { raw = decodeURIComponent(raw); } catch (e) { /* 不是编码串就原样用 */ }
      try { data = JSON.parse(raw); } catch (e) {
        status("返回异常：" + String(raw).slice(0, 120), "err");
        if (onDone) { onDone(null); }
        return;
      }
      if (!data.ok) { status(data.msg || "执行失败", "err"); }
      if (onDone) { onDone(data.ok ? data : null); }
    });
  }

  // ---------------- 风格 ----------------
  function styleOf(lut) {
    if (!lut) { return null; }
    if (window.FilmStyles) { return window.FilmStyles.styleFor(lut.name, lut.brand); }
    return { tag: "—", desc: "", scene: "", colors: ["#666", "#999"] };
  }
  function styleCss(style) {
    return window.FilmStyles ? window.FilmStyles.css(style.colors) : "linear-gradient(135deg,#666,#999)";
  }

  // ---------------- LUT 清单 ----------------
  function loadLuts() {
    if (!IN_CEP) { return mockLuts(); }
    status("对光 · 扫描底片库…");
    call("flListLuts()", function (data) {
      if (!data) { return; }
      allLuts = data.items || [];
      for (var i = 0; i < allLuts.length; i++) { allLuts[i].style = styleOf(allLuts[i]); }
      $("lutCount").textContent = allLuts.length + " 支 LUT";
      fillBrands();
      render();
      status("对光 · 已装片 " + allLuts.length + " 支", "ok");
    });
  }

  function fillBrands() {
    var counts = {}, i, b;
    for (i = 0; i < allLuts.length; i++) {
      b = allLuts[i].brand;
      counts[b] = (counts[b] || 0) + 1;
    }
    var keys = [];
    for (b in counts) { if (counts.hasOwnProperty(b)) { keys.push(b); } }
    var order = { "Kodak": 1, "Fuji": 2, "Agfa": 3, "Ilford": 4, "VSCO": 5, "Polaroid": 6 };
    keys.sort(function (x, y) {
      var ox = order[x] || 99, oy = order[y] || 99;
      if (ox !== oy) { return ox - oy; }
      return counts[y] - counts[x];
    });

    var box = $("brandChips");
    box.innerHTML = "";
    var all = document.createElement("button");
    all.className = "chip" + (currentBrand === "all" ? " on" : "");
    all.dataset.brand = "all";
    all.textContent = "全部 " + allLuts.length;
    box.appendChild(all);

    for (i = 0; i < keys.length; i++) {
      var chip = document.createElement("button");
      chip.className = "chip" + (currentBrand === keys[i] ? " on" : "");
      chip.dataset.brand = keys[i];
      chip.textContent = keys[i] + " " + counts[keys[i]];
      chip.title = keys[i];
      box.appendChild(chip);
    }
  }

  function mockLuts() {
    var demo = [
      ["Portra 400 ++", "Kodak"], ["Portra 160 NC-", "Kodak"], ["Ektachrome 64Cool", "Kodak"],
      ["400h+1", "Fuji"], ["Fuji Provia 100F++", "Fuji"], ["VSCO M6 Fade", "VSCO"],
      ["Agfa RSX200 II", "Agfa"], ["Ilford Delta 3200++", "Ilford"]
    ];
    allLuts = demo.map(function (d, i) {
      var it = { name: d[0], brand: d[1], path: "demo/" + i + ".3dl", ext: ".3dl" };
      it.style = styleOf(it);
      return it;
    });
    fillBrands();
    render();
    $("lutCount").textContent = "预览数据（真机读到 703 支）";
    status("预览模式：不会真的动 PS");
  }

  function visible() {
    var q = $("search").value.trim().toLowerCase();
    return allLuts.filter(function (l) {
      if (currentBrand !== "all" && l.brand !== currentBrand) { return false; }
      if (q && l.name.toLowerCase().indexOf(q) < 0) { return false; }
      return true;
    });
  }

  function render() {
    var list = $("lutList");
    var items = visible();
    list.innerHTML = "";
    var frag = document.createDocumentFragment();
    var max = 400;   // 一次别塞太多，滚动列表 400 条足够
    for (var i = 0; i < items.length && i < max; i++) {
      var l = items[i];
      var row = document.createElement("div");
      row.className = "item" + (selected && selected.path === l.path ? " on" : "");
      row.title = l.style.scene;

      var sw = document.createElement("span");
      sw.className = "sw";
      sw.style.background = styleCss(l.style);
      row.appendChild(sw);

      var nm = document.createElement("span");
      nm.className = "nm";
      nm.textContent = l.name;
      row.appendChild(nm);

      var tg = document.createElement("span");
      tg.className = "tag";
      tg.textContent = l.style.tag;
      row.appendChild(tg);

      row.dataset.path = l.path;
      row.dataset.name = l.name;
      row.dataset.brand = l.brand;
      frag.appendChild(row);
    }
    list.appendChild(frag);
    if (items.length === 0) {
      $("lutCount").textContent = "没有匹配的胶片，换个关键词试试";
    } else if (items.length > max) {
      $("lutCount").textContent = "显示前 " + max + " / 共 " + items.length + " 支";
    } else {
      $("lutCount").textContent = items.length + " 支（共 " + allLuts.length + "）";
    }
  }

  $("lutList").addEventListener("click", function (e) {
    var row = e.target.closest ? e.target.closest(".item") : null;
    if (!row) { return; }
    selected = {
      path: row.dataset.path,
      name: row.dataset.name,
      brand: row.dataset.brand,
      style: styleOf({ name: row.dataset.name, brand: row.dataset.brand })
    };
    var rows = $("lutList").getElementsByClassName("item");
    for (var i = 0; i < rows.length; i++) { rows[i].className = "item"; }
    row.className = "item on";

    $("pvName").textContent = selected.name;
    $("pvStyle").textContent = selected.style.tag;
    $("pvStyle").className = "tag on";
    $("pvDesc").textContent = selected.style.film
      ? (selected.style.film + " · " + selected.style.note)
      : (selected.style.desc + " · " + selected.style.scene);
    updateHint();
    status("装片：" + selected.name + "（" + selected.style.tag + "）");
    schedulePreview(0);
  });

  // ---------------- 滑杆 ----------------
  var pairs = [
    ["strength", "vStrength"],
    ["lutOpacity", "vLut"],
    ["tone", "vTone"],
    ["halation", "vHal"],
    ["halRadius", "vHalR"],
    ["grain", "vGrain"],
    ["vignette", "vVig"],
    ["vigRadius", "vVigR"],
    ["vigFeather", "vVigF"]
  ];
  function syncSliderUI(el) {
    if (!el) { return; }
    var min = Number(el.min), max = Number(el.max), val = Number(el.value);
    if (!isFinite(min) || !isFinite(max) || max <= min) { return; }
    el.style.setProperty("--pct", (((val - min) / (max - min)) * 100).toFixed(1) + "%");
  }
  pairs.forEach(function (p) {
    var el = $(p[0]);
    if (!el) { return; }
    syncSliderUI(el);
    el.addEventListener("input", function () {
      $(p[1]).textContent = el.value;
      syncSliderUI(el);
      updateHint();              // 纯前端估算，不碰 PS，拖动时不卡
      schedulePreview(900);
    });
    el.addEventListener("dblclick", function () {
      var def = el.getAttribute("data-def");
      el.value = (def !== null && def !== undefined) ? def : 0;
      $(p[1]).textContent = el.value;
      syncSliderUI(el);
      updateHint();
      schedulePreview(200);
    });
  });

  var tintBtns = document.getElementsByClassName("tint");
  for (var ti = 0; ti < tintBtns.length; ti++) {
    (function (btn, idx) {
      btn.addEventListener("click", function () {
        tint = [Number(btn.dataset.r), Number(btn.dataset.g), Number(btn.dataset.b)];
        for (var j = 0; j < tintBtns.length; j++) { tintBtns[j].className = "tint"; }
        btn.className = "tint on";
        updateHint();
        schedulePreview(300);
      });
      if (idx === 0) { btn.className = "tint on"; }
    })(tintBtns[ti], ti);
  }

  // ---------------- 参数 ----------------
  function opts() {
    return {
      name: selected ? selected.name : "无 LUT",
      lut: selected ? selected.path : "",
      lutOpacity: Number($("lutOpacity").value),
      tone: Number($("tone").value),
      halation: Number($("halation").value),
      halRadius: Number($("halRadius").value),
      halTint: tint,
      grain: Number($("grain").value),
      grainMono: $("grainMono").checked,
      vignette: Number($("vignette").value),
      vigRadius: Number($("vigRadius").value) / 100,
      vigFeather: Number($("vigFeather").value) / 100,
      vigCenterY: 0.5,
      strength: Number($("strength").value)
    };
  }

  function toFileURL(p) {
    var s = String(p).replace(/\\/g, "/");
    s = s.split("/").map(function (seg) {
      return seg === "" ? "" : encodeURIComponent(seg);
    }).join("/");
    // Windows：C:/xxx → file:///C:/xxx ；POSIX：/xxx → file:///xxx
    if (/^[A-Za-z]:/.test(s)) { return "file:///" + s; }
    if (s.charAt(0) === "/") { return "file://" + s; }
    return "file:///" + s;
  }

  // ---------------- 可见度估算（纯前端，不碰 PS） ----------------
  // 目的：参数太轻 / 没选 LUT 时，画面上几乎看不出变化，用户会以为"没生效"。
  // 这里只按滑杆数值做一次加总估算，给一句人话，不预测像素（不保证精确，只防误判）。
  function effectInfo(o) {
    var st = Number(o.strength) || 0;
    var lutP = o.lut ? (Number(o.lutOpacity) || 0) : 0;
    var hal = Number(o.halation) || 0;
    var grain = Number(o.grain) || 0;
    var vig = Number(o.vignette) || 0;
    var tone = Number(o.tone) || 0;

    var raw = lutP * 0.55 + hal * 0.45 + grain * 1.05 + vig * 0.5 + tone * 6;
    var eff = raw * st / 100;

    var level, cls;
    if (eff >= 90) { level = "强烈"; cls = "ok"; }
    else if (eff >= 55) { level = "明显"; cls = "ok"; }
    else if (eff >= 25) { level = "轻微"; cls = "info"; }
    else { level = "几乎看不出"; cls = "warn"; }

    var parts = [];
    if (lutP > 0) { parts.push("LUT"); }
    if (hal >= 8) { parts.push("光晕"); }
    if (grain >= 3) { parts.push("颗粒"); }
    if (vig >= 8) { parts.push("暗角"); }

    var tips = [];
    if (!o.lut) { tips.push("没选胶片，只有光晕/颗粒/暗角在干活"); }
    else if (lutP > 0 && lutP < 12) { tips.push("LUT 不透明度只有 " + lutP + "%，片味基本没上来"); }
    if (st < 25) { tips.push("整体强度只有 " + st + "%，所有效果都按这个比例缩水"); }
    if (eff >= 25 && tips.length === 0) {
      if (hal < 8 && grain < 3 && vig < 8) { tips.push("光晕/颗粒/暗角都很轻，主要靠 LUT 调色"); }
    }

    return { score: eff, level: level, cls: cls, parts: parts, tips: tips };
  }

  function updateHint() {
    var el = $("pvHint");
    if (!el) { return; }
    var o = opts();
    var inf = effectInfo(o);
    // 只占一行（面板高度很紧）：标题放完整文本，悬停能看到全部
    var txt = "预计可见度 · " + inf.level;
    if (inf.parts.length) { txt += "（" + inf.parts.join("+") + "）"; }
    else { txt += "（无任何一项在起作用）"; }
    if (inf.score < 25 && inf.tips.length) { txt = "⚠ " + inf.level + "：" + inf.tips[0]; }
    el.textContent = txt;
    el.className = "pv-hint " + inf.cls;
    var full = txt + (inf.tips.length > 1 ? " ｜ " + inf.tips.slice(1).join("；") : "");
    el.title = full;
  }

  // ---------------- 小图预览（代理文档） --------------
  function schedulePreview(delay) {
    if (!IN_CEP) { return; }
    if (!$("autoPreview").checked) { return; }
    if (previewTimer) { clearTimeout(previewTimer); }
    previewTimer = setTimeout(function () {
      previewTimer = null;
      runPreview();
    }, delay === undefined ? 900 : delay);
  }

  function runPreview() {
    if (previewBusy) { return; }
    previewBusy = true;
    var o = opts();
    var inf = effectInfo(o);
    status("试印中…（预计可见度 " + inf.level + "）");
    var wantBig = $("bigPreview").checked;
    var jobsDone = 0, total = wantBig ? 2 : 1;

    call("flPreview(" + JSON.stringify(JSON.stringify(o)) + ", 420)", function (data) {
      if (data && data.path) {
        $("pvImg").src = toFileURL(data.path) + "?t=" + data.ts;
        $("pvImg").className = "on";
        $("pvEmpty").style.display = "none";
        status("试印 " + data.w + "×" + data.h + " · " + inf.level +
               (o.lut ? (" · " + (selected ? selected.style.tag : "")) : " · 无 LUT"),
               inf.cls === "warn" ? "err" : "ok");
      }
      jobsDone++;
      if (jobsDone >= total) { previewBusy = false; }
    });

    if (wantBig) {
      call("flApply(" + JSON.stringify(JSON.stringify(o)) + ")", function (data) {
        if (data) {
          appliedGroup = data.group;
          status("大图已跟：" + data.group + "（高光阈值 " + (data.knee || "?") +
                 " · 可见度 " + inf.level + "）", inf.score < 25 ? "err" : "ok");
        }
        jobsDone++;
        if (jobsDone >= total) { previewBusy = false; }
      });
    }
  }

  // ---------------- 应用 ----------------
  $("btnApply").addEventListener("click", function () {
    var o = opts();
    var inf = effectInfo(o);
    $("btnApply").disabled = true;
    // 先把"这次会很轻"的预期说在前面，避免用户贴上去看不出变化又以为没跑
    status("显影中…（整幅像素，别动）· 预计可见度 " + inf.level +
           (inf.score < 25 ? " —— 参数偏轻，贴上去可能几乎看不出" : ""));
    call("flApply(" + JSON.stringify(JSON.stringify(o)) + ")", function (data) {
      $("btnApply").disabled = false;
      if (!data) { return; }
      appliedGroup = data.group;
      var head = "定影完成：" + data.group + "（" + data.layers + " 层" +
                 (data.knee ? "，光晕阈值 " + data.knee : "") + "）";
      var tail;
      if (inf.score < 25) {
        tail = " · 可见度 " + inf.level + " —— 想看出变化，把整体强度调高或选一支胶片再显影";
        status(head + tail, "err");
      } else {
        tail = " · 可见度 " + inf.level + (inf.parts.length ? "（" + inf.parts.join(" + ") + "）" : "");
        status(head + tail, "ok");
      }
      updateHint();
    });
  });

  $("btnRemove").addEventListener("click", function () {
    call("flRemoveApplied()", function (data) {
      if (!data) { return; }
      status(data.removed > 0 ? "已冲掉 " + data.removed + " 个胶片组" : "当前文档没有胶片组",
             data.removed > 0 ? "ok" : "");
    });
  });

  $("btnRefresh").addEventListener("click", loadLuts);

  // 「大窗」：唤起独立的大暗房工作台（CEP ModelessDialog）。
  // 注意：manifest 只在 PS 启动时读一次，所以第一次点这个按钮前必须重启过 PS。
  $("btnWorkbench").addEventListener("click", function () {
    if (!IN_CEP) { status("大窗只在 PS 里能开（现在是无头预览）", "err"); return; }
    try {
      cs.requestOpenExtension("com.dsh.filmlab.workbench", "");
      status("正在开大暗房窗口…（没反应＝PS 还没重启过）", "ok");
    } catch (e) {
      status("大窗没起来：" + e, "err");
    }
  });
  $("search").addEventListener("input", render);
  $("autoPreview").addEventListener("change", function () {
    if ($("autoPreview").checked) { schedulePreview(200); }
  });

  $("brandChips").addEventListener("click", function (e) {
    var chip = e.target.closest ? e.target.closest(".chip") : null;
    if (!chip) { return; }
    currentBrand = chip.dataset.brand;
    var chips = $("brandChips").getElementsByClassName("chip");
    for (var i = 0; i < chips.length; i++) {
      chips[i].className = "chip" + (chips[i].dataset.brand === currentBrand ? " on" : "");
    }
    render();
    status("药水：" + (currentBrand === "all" ? "全部片基" : currentBrand));
  });

  // 按住对比：松手就恢复
  $("btnCompare").addEventListener("mousedown", function () {
    if (!appliedGroup) { status("先在原图应用一次再对比", "err"); return; }
    call("flGroupVisible(false)");
  });
  $("btnCompare").addEventListener("mouseup", function () {
    if (!appliedGroup) { return; }
    call("flGroupVisible(true)");
  });
  $("btnCompare").addEventListener("mouseleave", function () {
    if (!appliedGroup) { return; }
    call("flGroupVisible(true)");
  });

  loadLuts();
  updateHint();
  status("就绪 · 安全灯已开");
})();
