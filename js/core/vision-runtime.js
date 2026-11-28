/* FilmLab Core · R11-S4 共享 MediaPipe Vision runtime
 * 人脸与皮肤共用同一个 vision_bundle + FilesetResolver，避免第二次再拉 9.4MB wasm。
 */
(function (root) {
  "use strict";
  var promise = null;
  var mem = {};
  var rawFetch = root.fetch ? root.fetch.bind(root) : null;
  var loaderBlob = null, scriptPatched = false;

  // ★ R11-S4fix：MediaPipe 每建一个 task 都 new 一个 <script src=...vision_wasm_internal.js>，
  //   fetch 缓存拦不住 script 注入，于是 210KB 会重复拉一次。
  //   这里在 import 之前把 JS 文本取一次，做成 blob URL，并只在设 src 时替换成 blob；
  //   每个 task 仍然各自执行一份新 ModuleFactory，但网络请求只有 1 次（冷启动按需 1 次，不重复）。
  function patchScriptSrc() {
    var proto = root.HTMLScriptElement && root.HTMLScriptElement.prototype;
    if (!proto || scriptPatched) { return; }
    var d = Object.getOwnPropertyDescriptor(proto, "src");
    if (!d || !d.set || !d.get) { return; }
    Object.defineProperty(proto, "src", {
      configurable: true,
      enumerable: d.enumerable,
      get: d.get,
      set: function (v) {
        try {
          if (loaderBlob && /vision_wasm_internal\.js(?:\?|$)/.test(String(v))) { v = loaderBlob; }
        } catch (e) {}
        return d.set.call(this, v);
      }
    });
    scriptPatched = true;
  }

  function preloadLoader() {
    if (!rawFetch || loaderBlob) { return Promise.resolve(); }
    return rawFetch("./js/core/vendor/mediapipe/vision_wasm_internal.js").then(function (r) {
      if (!r || !r.ok) { throw new Error("wasm loader preload failed"); }
      return r.text();
    }).then(function (txt) {
      if (root.URL && root.URL.createObjectURL && root.Blob) {
        loaderBlob = root.URL.createObjectURL(new root.Blob([txt], { type: "text/javascript" }));
        patchScriptSrc();
      }
    });
  }

  // MediaPipe 每建一个 task 都会重新 fetch 同一份 wasm/js；这里把这三件套的
  // Response 留在内存里，第二个人脸/皮肤 task 直接 clone 复用，避免再拉 9.4MB。
  if (rawFetch) {
    root.fetch = function (input, init) {
      var url = typeof input === "string" ? input : (input && input.url) || "";
      if (/vision_bundle\.mjs|vision_wasm_internal\.(js|wasm)(?:$|\?)/.test(url)) {
        if (mem[url]) { return Promise.resolve(mem[url].clone()); }
        return rawFetch(input, init).then(function (r) {
          if (r && r.ok) { try { mem[url] = r.clone(); } catch (e) {} }
          return r;
        });
      }
      return rawFetch(input, init);
    };
  }

  function get() {
    if (!promise) {
      promise = preloadLoader().catch(function () { return null; }).then(function () {
        return import(new URL('./js/core/vendor/mediapipe/vision_bundle.mjs', document.baseURI).href);
      }).then(function (mod) {
        return mod.FilesetResolver.forVisionTasks(new URL('./js/core/vendor/mediapipe', document.baseURI).href).then(function (fileset) {
          return { mod: mod, fileset: fileset };
        });
      }).catch(function (e) {
        promise = null;
        throw e;
      });
    }
    return promise;
  }

  root.FLVisionRuntime = { get: get };
})(window);
