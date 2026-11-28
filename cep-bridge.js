/* FilmLab v2 · CEP 入口桥
 * 不碰 R8 的 panel/workbench 入口；新内核走 cep_v2.html + host_v2.jsx。
 */
(function () {
  "use strict";
  var frame = document.getElementById("flv2Frame");
  var statusEl = document.getElementById("flv2Status");
  var btnGet = document.getElementById("flv2Get");
  var btnPush = document.getElementById("flv2Push");
  var lastResult = null, frameReady = false, pending = null;
  var cs = null;
  try { cs = window.CSInterface ? new CSInterface() : null; } catch (e) { cs = null; }

  function status(txt, bad) {
    if (!statusEl) { return; }
    statusEl.textContent = txt;
    statusEl.style.color = bad ? "#ff9478" : "rgba(235,220,200,.78)";
  }
  function isCep() { return !!(cs && window.__adobe_cep__); }

  function evalJs(script, cb) {
    if (!cs) { cb("ERR:no CSInterface"); return; }
    cs.evalScript(script, function (r) { cb(String(r == null ? "" : r)); });
  }

  function nodeFs() {
    try {
      if (window.cep_node && window.cep_node.fs) { return window.cep_node.fs; }
      if (typeof require === "function") { return require("fs"); }
    } catch (e) {}
    return null;
  }
  function nodePath() {
    try {
      if (window.cep_node && window.cep_node.path) { return window.cep_node.path; }
      if (typeof require === "function") { return require("path"); }
    } catch (e) {}
    return null;
  }
  function tmpDir() {
    try {
      if (window.cep_node && window.cep_node.os) { return window.cep_node.os.tmpdir(); }
      if (typeof process !== "undefined" && process.env) { return process.env.TEMP || process.env.TMP; }
    } catch (e) {}
    return null;
  }

  function postLoad(url) {
    if (!frameReady) { pending = url; status("面板加载中，图先挂着…"); return; }
    try {
      frame.contentWindow.postMessage({ type: "FLV2_LOAD", url: url }, "*");
      status("已送进新内核，正在解码…");
    } catch (e) { status("送图失败：" + e.message, true); }
  }

  function pathToDataUrl(p) {
    var fs = nodeFs();
    if (!fs) { return "file:///" + encodeURI(p.replace(/\\/g, "/")); }
    try {
      var buf = fs.readFileSync(p);
      var head = "data:image/png;base64,";
      if (/\.jpg|\.jpeg/i.test(p)) { head = "data:image/jpeg;base64,"; }
      return head + Buffer.from(buf).toString("base64");
    } catch (e) { return null; }
  }

  btnGet && (btnGet.onclick = function () {
    if (!isCep()) { status("当前是浏览器预览：没有 Photoshop 宿主。请从 PS「窗口 > 扩展」打开 v2 面板。", true); return; }
    status("正在从 PS 取当前文档…");
    evalJs("FLV2_getActiveDocumentData()", function (r) {
      if (r.indexOf("OK:") !== 0) { status("PS 取图失败：" + r, true); return; }
      var p = r.slice(3);
      var url = pathToDataUrl(p);
      if (!url) { status("取到路径但读不了文件：" + p, true); return; }
      postLoad(url);
      status("已取到 " + p.split(/[\\/]/).pop());
    });
  });

  function pushResult(dataUrl) {
    var fs = nodeFs(), path = nodePath(), dir = tmpDir();
    if (!fs || !path || !dir) { status("回传失败：CEP 没有 Node 文件写盘能力。", true); return; }
    var p = path.join(dir, "filmlab_v2_" + Date.now() + ".jpg");
    try { fs.writeFileSync(p, Buffer.from(dataUrl.split(",")[1], "base64")); }
    catch (e) { status("写临时图失败：" + e.message, true); return; }
    evalJs("FLV2_placeResult(" + JSON.stringify(p) + ")", function (r) {
      if (r.indexOf("OK:") === 0) { status("已回传 PS：" + r.slice(3)); }
      else { status("PS 置入失败：" + r, true); }
    });
  }

  btnPush && (btnPush.onclick = function () {
    if (!isCep()) { status("当前是浏览器预览：没有 Photoshop 宿主。", true); return; }
    status("正在让新内核导出成品…");
    try { frame.contentWindow.postMessage({ type: "FLV2_EXPORT", tile: 2048 }, "*"); }
    catch (e) { status("导出请求失败：" + e.message, true); }
  });

  window.addEventListener("message", function (e) {
    var d = e.data || {};
    if (d.type === "FLV2_READY") { frameReady = true; status("新内核已就绪。"); if (pending) { var u = pending; pending = null; postLoad(u); } }
    else if (d.type === "FLV2_LOADED") { status("取图完成：" + (d.w || "?") + "×" + (d.h || "?")); if (btnPush) { btnPush.disabled = false; } }
    else if (d.type === "FLV2_RESULT") { lastResult = d; if (btnPush) { btnPush.disabled = false; } pushResult(d.dataUrl); }
    else if (d.type === "FLV2_ERROR") { status("新内核报错：" + (d.error || "unknown"), true); }
    else if (d.type === "FLV2_BUSY") { status(d.text || "处理中…"); }
  });

  if (frame) {
    frame.onload = function () { frameReady = true; status("新内核页面已载入。"); if (pending) { var u = pending; pending = null; postLoad(u); } };
  }
  if (!isCep()) { status("浏览器预览模式：可看 UI，但取图/回传要进 PS 的 CEP 面板。"); }
})();
