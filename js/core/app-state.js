/* FilmLab Core · R11-S2 单向状态树
 * 唯一的参数状态在这里；UI 控件只是视图。currentOpts 不再每帧遍历 DOM：
 * 任何 input/change 只把 dirty 置 true，下一帧才 collect 一次，之后读缓存。
 */
(function (root) {
  "use strict";
  var D = root.FLSharedDefaults;
  var state = {
    rev: 0,
    dirty: true,
    opts: D.create({}),
    ui: { mode: "easy", liqOpen: false, selectedFace: 0, selectedLut: null },
    derived: { lastKnee: 0, lastRenderMs: 0 }
  };
  var collector = null, cache = null;

  function markDirty(reason) {
    state.dirty = true;
    state.rev++;
    try { root.dispatchEvent(new CustomEvent("flstatechange", { detail: { rev: state.rev, reason: reason || "ui" } })); } catch (e) { }
  }
  function setCollector(fn) { collector = fn; markDirty("collector"); }
  function getOpts(fn) {
    // 兜底：调用方即使忘了 setCollector，第一次 getOpts(fn) 也能把采集器装上。
    if (!collector && typeof fn === "function") { collector = fn; state.dirty = true; }
    if (!state.dirty && cache) { return D.clone(cache); }
    var raw = collector ? collector() : state.opts;
    if (!raw) { raw = state.opts; }
    cache = D.normalize(raw);
    state.opts = cache;
    state.dirty = false;
    return D.clone(cache);
  }
  function commit(o, keepMissing) {
    state.opts = keepMissing ? D.merge(state.opts, o || {}) : D.merge(D.BASE, o || {});
    cache = D.clone(state.opts);
    state.dirty = false;
    state.rev++;
    return D.clone(cache);
  }
  function patch(o) {
    state.opts = D.merge(state.opts, o || {});
    cache = D.clone(state.opts);
    state.dirty = false;
    state.rev++;
  }
  function getStored(key, fallback) {
    if (cache && Object.prototype.hasOwnProperty.call(cache, key)) { return cache[key]; }
    if (Object.prototype.hasOwnProperty.call(state.opts, key)) { return state.opts[key]; }
    return fallback;
  }
  function snapshot() { return { rev: state.rev, opts: getOpts(), ui: D.clone(state.ui), derived: D.clone(state.derived) }; }

  root.FLAppState = {
    tree: state,
    setCollector: setCollector,
    markDirty: markDirty,
    getOpts: getOpts,
    commit: commit,
    patch: patch,
    getStored: getStored,
    snapshot: snapshot,
    invalidate: function (reason) { state.dirty = true; state.rev++; }
  };
})(window);
