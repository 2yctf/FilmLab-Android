/* FilmLab Core · R11-S2 UI 绑定层
 * 控件只负责发信号：任何 input/change 都把状态树标脏，下一帧统一 collect 一次。
 * 视图同步仍由 standalone 的 applyOpts 负责；此层不反向写参数。
 */
(function (root) {
  "use strict";
  var bound = false;
  function bind(rootEl) {
    if (bound) { return; }
    bound = true;
    rootEl = rootEl || document;
    rootEl.addEventListener("input", function (e) {
      if (e && e.target && e.target.id === "splitLine") { return; }
      root.FLAppState.markDirty("input:" + (e.target && e.target.id || ""));
    }, true);
    rootEl.addEventListener("change", function (e) {
      root.FLAppState.markDirty("change:" + (e.target && e.target.id || ""));
    }, true);
  }
  function setMode(mode) {
    root.FLAppState.tree.ui.mode = mode || "easy";
    root.FLAppState.markDirty("mode");
  }
  function noteImage(src, w, h) {
    root.FLAppState.tree.ui.image = { src: String(src || ""), w: w || 0, h: h || 0 };
  }
  root.FLUI = { bind: bind, setMode: setMode, noteImage: noteImage };
})(window);
