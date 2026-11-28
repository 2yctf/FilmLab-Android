/* FilmLab Core · R11-S3 CEP iframe 宿主协议
 * 只在被 cep_v2.html 嵌入时接消息；普通 standalone 打开时不触发。
 */
(function () {
  "use strict";
  if (window.parent === window) { return; }
  function post(type, data) {
    try { window.parent.postMessage(Object.assign({ type: type }, data || {}), "*"); } catch (e) {}
  }
  function ready() {
    return !!(window.__fl && window.__fl.openAsync);
  }
  window.addEventListener("message", function (e) {
    var d = e.data || {};
    if (d.type === "FLV2_LOAD" && d.url) {
      if (!ready()) { post("FLV2_ERROR", { error: "内核未就绪" }); return; }
      post("FLV2_BUSY", { text: "解码 PS 图…" });
      window.__fl.openAsync(d.url).then(function (r) {
        post("FLV2_LOADED", { w: r && r.w, h: r && r.h });
      }).catch(function (err) {
        post("FLV2_ERROR", { error: (err && err.message) || String(err) });
      });
      return;
    }
    if (d.type === "FLV2_EXPORT") {
      if (!ready()) { post("FLV2_ERROR", { error: "内核未就绪" }); return; }
      post("FLV2_BUSY", { text: "导出成品…" });
      try {
        var r = window.__fl.export50(null, false, d.tile || 2048);
        var cv = window.__lastFrame || document.getElementById("glCanvas");
        if (!r || !cv) { post("FLV2_ERROR", { error: "导出没有返回画布" }); return; }
        post("FLV2_RESULT", { dataUrl: cv.toDataURL("image/jpeg", 0.95), w: cv.width, h: cv.height, ms: r.total });
      } catch (err) {
        post("FLV2_ERROR", { error: (err && err.message) || String(err) });
      }
    }
  });
  // 页面加载完再广播，父级可能比 iframe 晚绑定 message
  var tries = 0;
  var t = setInterval(function () {
    tries++;
    if (ready()) { clearInterval(t); post("FLV2_READY", { w: document.getElementById("glCanvas") && document.getElementById("glCanvas").width }); }
    if (tries > 40) { clearInterval(t); }
  }, 250);
})();
