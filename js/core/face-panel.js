/* FilmLab Core · R11-S3 人像面板
 * 负责：人脸识别按钮、多脸切换、六个美型滑杆/预设、六类皮肤分割与磨皮开关。
 * 模型不在编辑时预加载；首次触发才走 FLModelLoader -> MediaPipe。
 */
(function (root) {
  "use strict";

  var IDS = ["faceSlim", "faceV", "faceEye", "faceNose", "faceHead", "faceSmile"];
  var KEY_BY_ID = { faceSlim: "slim", faceV: "vface", faceEye: "eye", faceNose: "nose", faceHead: "head", faceSmile: "smile" };

  function create(opt) {
    opt = opt || {};
    function $(id) { return document.getElementById(id); }
    function img() { return opt.getImg ? opt.getImg() : null; }
    function tip(txt) { if ($("faceTip")) { $("faceTip").textContent = txt; } }
    function skinTip(txt) { if ($("skinTip")) { $("skinTip").textContent = txt; } }
    function invalidate() { if (opt.invalidateHist) { opt.invalidateHist(); } }
    function draw() { if (opt.draw) { opt.draw(); } }
    function liqRender() { if (opt.liqRender) { opt.liqRender(); } }
    function markDirty() { if (opt.markDirty) { opt.markDirty(); } }
    function view() { return opt.getView ? opt.getView() : { w: 600, h: 400 }; }

    var sliderStarted = false, lastSrc = "";

    function params() {
      return {
        slim: Number($("faceSlim").value) || 0,
        vface: Number($("faceV").value) || 0,
        eye: Number($("faceEye").value) || 0,
        nose: Number($("faceNose").value) || 0,
        head: Number($("faceHead").value) || 0,
        smile: Number($("faceSmile").value) || 0
      };
    }
    function syncVals() {
      var P = params();
      $("vFaceSlim").textContent = P.slim; $("vFaceV").textContent = P.vface;
      $("vFaceEye").textContent = P.eye; $("vFaceNose").textContent = P.nose;
      $("vFaceHead").textContent = P.head; $("vFaceSmile").textContent = P.smile;
    }
    function zeroSliders() {
      IDS.forEach(function (id) { var e = $(id); if (e) { e.value = 0; } });
      syncVals();
    }

    function apply() {
      if (!root.FLWarp || !root.FLFace) { return; }
      if (!root.FLFace.faceCount()) {
        tip("尚未检测到人脸；拖动滑杆会自动识别，点「识别人脸」也可重试。");
        if (opt.eng) { opt.eng.setMeshEnabled(false); }
        return;
      }
      var mesh = root.FLFace.buildMesh(params());
      // ★ R11-S4：faceMeshChk 只控制青色调试线，不再关闭 eng.setMeshEnabled。
      if (mesh && mesh.count) {
        if (root.FLWarp.clearAuto) { root.FLWarp.clearAuto(); }
        if (opt.eng) { opt.eng.setMesh(mesh); opt.eng.setMeshEnabled(true); }
        tip("三角网美型 · " + mesh.tris + " tris / 锚点 " + mesh.anchors + (mesh.moved ? "" : "（参数为 0）"));
        invalidate(); liqRender(); drawOverlay(); draw();
      } else {
        if (opt.eng) { opt.eng.setMeshEnabled(false); if (!mesh || !mesh.count) { opt.eng.setMesh(null, 0); } }
        tip("三角网美型 · 参数为 0（不做变形）");
        invalidate(); liqRender(); drawOverlay(); draw();
      }
    }

    var autoFaceBusy = false, autoSkinBusy = false;
    function ensureFaceThenApply() {
      if (root.FLFace && root.FLFace.faceCount()) { apply(); return; }
      if (autoFaceBusy) { return; }
      autoFaceBusy = true;
      scanFace().finally(function () { autoFaceBusy = false; if (root.FLFace && root.FLFace.faceCount()) { apply(); } });
    }
    function ensureSkinThenApply() {
      if (!root.FLSkin || !root.FLSkin.hasMask()) {
        if (autoSkinBusy) { return; }
        autoSkinBusy = true;
        scanSkin().finally(function () { autoSkinBusy = false; if (root.FLSkin && root.FLSkin.hasMask()) { invalidate(); draw(); } });
        return;
      }
      root.FLSkin.apply(opt.eng); markDirty(); invalidate(); draw();
    }

    function refreshList() {
      var list = $("faceList"); if (!list) { return; }
      list.innerHTML = "";
      var n = root.FLFace ? root.FLFace.faceCount() : 0;
      if (!n) { tip("打开人像后点「识别人脸」；本地模型，不联网。"); return; }
      for (var i = 0; i < n; i++) {
        var b = document.createElement("button");
        b.className = "mini face-btn" + (i === root.FLFace.selected() ? " on" : "");
        b.textContent = "脸 " + (i + 1);
        b.onclick = (function (k) {
          return function () {
            root.FLFace.setSelected(k);
            [].forEach.call(list.querySelectorAll(".face-btn"), function (x, j) { x.classList.toggle("on", j === k); });
            apply(); drawOverlay();
          };
        })(i);
        list.appendChild(b);
      }
      tip("已识别 " + n + " 张脸；当前编辑「脸 " + (root.FLFace.selected() + 1) + "」。关键点/人脸框可关。");
    }

    function loader(kind) {
      if (!root.FLModelLoader) { return Promise.resolve(true); }
      return root.FLModelLoader.ensure(kind);
    }

    async function scanFace() {
      var im = img();
      if (!im) { tip("先打开一张人像。"); return { error: "no image" }; }
      var btn = $("faceScan");
      if (btn) { btn.disabled = true; btn.textContent = "模型加载中…"; }
      tip("模型加载中…（首次识别人脸）");
      try {
        await loader("face");
        if (btn) { btn.textContent = "识别中…"; }
        tip("本地 478 点模型推理中…");
        var r = await root.FLFace.detect(im);
        refreshList();
        if (r && r.count > 0) { apply(); } else { tip("未检测到人脸：请换正面、少遮挡的照片。"); }
        drawOverlay();
        invalidate();
        return r;
      } catch (e) {
        tip("模型加载/识别失败：" + (e && e.message ? e.message : e) + "；可再点按钮重试。");
        if (btn) { btn.textContent = "重试识别"; }
        return { error: e && e.message ? e.message : String(e) };
      } finally {
        if (btn) { btn.disabled = false; if (btn.textContent === "识别中…" || btn.textContent === "模型加载中…") { btn.textContent = "识别人脸"; } }
      }
    }

    function warmFace() {
      if (!root.FLModelLoader) { return; }
      if (root.FLModelLoader.status("face").status === "idle") {
        tip("人脸模型加载中…");
        root.FLModelLoader.ensure("face").then(function () {
          if (root.FLModelLoader.status("face").status === "ready") { tip("人脸模型已就绪，点「识别人脸」。"); }
        }).catch(function () { tip("人脸模型加载失败，可点「识别人脸」重试。"); });
      }
    }

    function drawOverlay() {
      var ov = $("faceOv"); if (!ov) { return; }
      var on = !!(opt.isLiqOpen && opt.isLiqOpen() && root.FLFace && root.FLFace.faceCount());
      if (!on) { ov.style.display = "none"; return; }
      var v = view(), W = Math.max(2, v.w || 600), H = Math.max(2, v.h || 400);
      if (ov.width !== W) { ov.width = W; }
      if (ov.height !== H) { ov.height = H; }
      var c = ov.getContext("2d"); c.clearRect(0, 0, W, H);
      ov.style.display = "block";
      root.FLFace.drawOverlay(c, W, H, $("facePts").checked, $("faceBoxChk").checked);
      if ($("faceMeshChk").checked && root.FLMesh && root.FLMesh.has()) { root.FLMesh.draw(c, W, H, 0.45); }
    }

    function scanSkin() {
      var im = img();
      if (!im || !root.FLSkin) { return { error: "no image" }; }
      var btn = $("skinScan");
      if (btn) { btn.disabled = true; btn.textContent = "模型加载中…"; }
      skinTip("模型加载中…（首次分割皮肤）");
      return loader("skin").then(function () {
        if (btn) { btn.textContent = "分割中…"; }
        skinTip("正在跑六类分割（本地模型，不联网）…");
        return root.FLSkin.segment(im);
      }).then(function (info) {
        if (!info || info.busy) { return info; }
        root.FLSkin.apply(opt.eng);
        var ok = root.FLSkin.hasMask();
        skinTip(ok ? ("皮肤遮罩 " + info.w + "×" + info.h + " · 皮肤占比 " + info.skinPct.toFixed(1) + "%") : "分割失败");
        markDirty();
        if (ok && $("skinOn").checked) { invalidate(); draw(); }
        else { skinTip($("skinTip").textContent + "（勾「启用磨皮」生效）"); }
        return info;
      }).catch(function (e) {
        skinTip("模型加载/分割失败：" + (e && e.message ? e.message : e) + "；可再点「分割皮肤」重试。");
        if (btn) { btn.textContent = "重试分割"; }
        return { error: e && e.message ? e.message : String(e) };
      }).finally(function () {
        if (btn) { btn.disabled = false; if (btn.textContent === "分割中…" || btn.textContent === "模型加载中…") { btn.textContent = "分割皮肤"; } }
      });
    }

    function preset(name) {
      if (!root.FLFace || !root.FLFace.presets[name]) { return; }
      root.FLWarp.pushUndo();
      var P = root.FLFace.presets[name];
      Object.keys(KEY_BY_ID).forEach(function (id) { $(id).value = P[KEY_BY_ID[id]]; });
      syncVals();
      tip("已套用「" + (name === "refined" ? "上镜精致" : "自然微调") + "」；未识别时正在自动找人脸…");
      ensureFaceThenApply();
    }

    function resetForSource(srcKey) {
      if (srcKey === lastSrc) { return; }
      lastSrc = srcKey;
      if (root.FLFace) { root.FLFace.clear(); }
      if (root.FLWarp) { root.FLWarp.clearAuto(); }
      zeroSliders();
      if (root.FLFace) { refreshList(); }
      drawOverlay();
    }

    function bind() {
      if (!$("faceScan")) { return; }
      $("faceScan").onclick = scanFace;
      $("faceClear").onclick = function () {
        root.FLFace.clear();
        if (root.FLWarp) { root.FLWarp.clearAuto(); }
        zeroSliders(); refreshList(); drawOverlay(); liqRender();
      };
      $("facePts").onchange = $("faceBoxChk").onchange = $("faceMeshChk").onchange = drawOverlay;
      if ($("skinScan")) {
        $("skinScan").onclick = scanSkin;
        $("skinOn").onchange = function () {
          invalidate();
          if (this.checked) { ensureSkinThenApply(); }
          else { draw(); }
        };
        ["skinAmt", "skinDetail"].forEach(function (id) {
          var e = $(id); if (!e) { return; }
          e.addEventListener("input", function () {
            $("v" + (id === "skinAmt" ? "SkinAmt" : "SkinDetail")).textContent = e.value;
            if ($("skinOn").checked && id === "skinAmt" && e.value > 0) { ensureSkinThenApply(); }
            else { invalidate(); draw(); }
          });
        });
      }
      IDS.forEach(function (id) {
        var e = $(id); if (!e) { return; }
        e.addEventListener("pointerdown", function () {
          if (!sliderStarted) { if (root.FLWarp) { root.FLWarp.pushUndo(); } sliderStarted = true; }
          warmFace();
        });
        e.addEventListener("input", function () { syncVals(); ensureFaceThenApply(); });
        e.addEventListener("change", function () { sliderStarted = false; invalidate(); });
      });
      $("faceNatural").onclick = function () { preset("natural"); };
      $("faceRefined").onclick = function () { preset("refined"); };
      $("faceZero").onclick = function () {
        if (root.FLWarp) { root.FLWarp.pushUndo(); }
        zeroSliders();
        if (root.FLWarp) { root.FLWarp.clearAuto(); }
        invalidate(); liqRender(); drawOverlay();
      };
      if (root.FLWarp) { root.FLWarp.setAutoResetHook(zeroSliders); }
      if (root.FLModelLoader) {
        root.FLModelLoader.onChange(function (kind, s) {
          if (kind === "face") {
            if (s.status === "loading") { tip("人脸模型加载中…"); }
            else if (s.status === "ready") { tip("人脸模型已就绪，点「识别人脸」。"); }
            else if (s.status === "failed") { tip("人脸模型加载失败：" + (s.error || "") + "；可重试。"); }
          }
          if (kind === "skin") {
            if (s.status === "loading") { skinTip("皮肤模型加载中…"); }
            else if (s.status === "ready" && !root.FLSkin.hasMask()) { skinTip("皮肤模型已就绪，点「分割皮肤」。"); }
            else if (s.status === "failed") { skinTip("皮肤模型加载失败：" + (s.error || "") + "；可重试。"); }
          }
        });
      }
      drawOverlay();
    }

    return {
      bind: bind,
      apply: apply,
      scanFace: scanFace,
      scanSkin: scanSkin,
      drawOverlay: drawOverlay,
      refreshList: refreshList,
      zeroSliders: zeroSliders,
      syncVals: syncVals,
      params: params,
      preset: preset,
      warmFace: warmFace,
      resetForSource: resetForSource
    };
  }

  root.FLFacePanel = { create: create };
})(window);
