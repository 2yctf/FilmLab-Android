/* FilmLab Core · R11-S3 模型懒加载器
 * 首屏只加载普通 JS；mediapipe runtime / task / tflite 只在用户触发人脸或皮肤功能时 import。
 */
(function (root) {
  "use strict";
  var state = {
    face: { status: "idle", error: null, startedAt: 0, readyAt: 0, promise: null },
    skin: { status: "idle", error: null, startedAt: 0, readyAt: 0, promise: null }
  };
  var listeners = [];

  function emit(kind) {
    listeners.forEach(function (fn) { try { fn(kind, state[kind]); } catch (e) {} });
  }
  function onChange(fn) { if (typeof fn === "function") { listeners.push(fn); } }

  function apiOf(kind) {
    if (kind === "face") { return root.FLFace; }
    if (kind === "skin") { return root.FLSkin; }
    return null;
  }

  function ensure(kind) {
    var s = state[kind];
    if (!s) { return Promise.reject(new Error("unknown model " + kind)); }
    if (s.status === "ready") { return Promise.resolve(true); }
    if (s.promise) { return s.promise; }
    var api = apiOf(kind);
    if (!api || !api.init) {
      s.status = "failed"; s.error = "module missing";
      emit(kind);
      return Promise.reject(new Error(kind + " module missing"));
    }
    s.status = "loading"; s.error = null; s.startedAt = performance.now();
    emit(kind);
    s.promise = api.init().then(function () {
      s.status = "ready"; s.readyAt = performance.now();
      emit(kind);
      return true;
    }).catch(function (e) {
      s.status = "failed"; s.error = e && e.message ? e.message : String(e);
      s.promise = null;
      emit(kind);
      throw e;
    });
    return s.promise;
  }

  function status(kind) {
    var s = state[kind];
    if (!s) { return null; }
    return {
      status: s.status, error: s.error,
      elapsedMs: s.startedAt ? Math.round((s.readyAt || performance.now()) - s.startedAt) : 0
    };
  }

  function resources() {
    var out = [];
    if (!performance.getEntriesByType) { return out; }
    performance.getEntriesByType("resource").forEach(function (r) {
      var n = r.name || "";
      if (n.indexOf("vendor/mediapipe") < 0) { return; }
      out.push({ name: n.split("/").pop(), bytes: r.transferSize || r.encodedBodySize || 0, ms: +r.duration.toFixed(1) });
    });
    return out;
  }

  function summary() {
    var res = resources();
    return {
      face: status("face"), skin: status("skin"),
      requests: res.length,
      bytes: res.reduce(function (a, r) { return a + (r.bytes || 0); }, 0),
      resources: res
    };
  }

  root.FLModelLoader = {
    ensure: ensure,
    status: status,
    onChange: onChange,
    summary: summary,
    reset: function () {
      Object.keys(state).forEach(function (k) { state[k] = { status: "idle", error: null, startedAt: 0, readyAt: 0, promise: null }; });
    }
  };
})(window);
