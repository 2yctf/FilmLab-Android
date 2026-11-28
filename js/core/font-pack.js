/* FilmLab Core · R12-M7 · 离线合法开源装裱字体包（OFL 1.1）
 * 首屏不加载；打开「装裱 / 文字」或首次导出带字画面时按需 FontFace 懒加载。
 */
(function (root) {
  "use strict";
  var DIR = "./assets/fonts/";
  var MAN = {
    serif: { file: "NotoSerifSC-VF.ttf", family: "FLSerifSC", label: "人文宋体 Serif", license: "OFL-NotoSerifSC.txt", weight: "100 900" },
    sans: { file: "NotoSansSC-VF.ttf", family: "FLSansSC", label: "现代无衬线 Sans", license: "OFL-NotoSansSC.txt", weight: "100 900" },
    geo: { file: "Poppins-Medium.ttf", family: "FLGeo", label: "几何无衬线 Geo", license: "OFL-Poppins.txt", weight: "500" },
    mono: { file: "NotoSansMono-VF.ttf", family: "FLMono", label: "等宽机械 Mono", license: "OFL-NotoSansMono.txt", weight: "100 900" },
    date: { file: "DSEG14ClassicMini-Italic.ttf", family: "FLDate", label: "数码管日期 Date", license: "DSEG-LICENSE.txt", weight: "400" }
  };
  var loaded = {}, loading = {};
  var inter = { file: "Inter-VF.ttf", family: "FLInter", label: "Inter", license: "OFL-Inter.txt", weight: "100 900" };

  function ensure(id) {
    if (id === "display") { id = "geo"; }
    var m = MAN[id];
    if (!m) { return Promise.resolve(false); }
    if (loaded[id]) { return Promise.resolve(true); }
    if (loading[id]) { return loading[id]; }
    loading[id] = (async function () {
      try {
        if (!root.FontFace || !document.fonts) { return false; }
        var r = await fetch(DIR + m.file, { cache: "force-cache" });
        if (!r.ok) { throw new Error("HTTP " + r.status); }
        var buf = await r.arrayBuffer();
        var ff = new FontFace(m.family, buf, { weight: m.weight, style: "normal", display: "swap" });
        document.fonts.add(ff);
        await ff.load();
        loaded[id] = true;
        return true;
      } catch (e) {
        console.warn("[FLFontPack] load failed:", id, e && e.message);
        delete loading[id];
        return false;
      }
    })();
    return loading[id];
  }
  function status() {
    return Object.keys(MAN).map(function (id) {
      return { id: id, family: MAN[id].family, label: MAN[id].label, loaded: !!loaded[id] };
    });
  }
  var allPromise = null;
  function ensureAll() {
    if (allPromise) { return allPromise; }
    allPromise = (async function () {
      var ok = 0;
      for (var i = 0; i < Object.keys(MAN).length; i++) {
        var id = Object.keys(MAN)[i];
        if (await ensure(id)) { ok++; }
      }
      return { ok: ok, total: Object.keys(MAN).length };
    })();
    return allPromise;
  }
  function ensureUsed(font, stampDate) {
    var jobs = [];
    if (font === "date") { jobs.push(ensure("date")); }
    else if (font === "mono") { jobs.push(ensure("mono")); }
    else if (font === "geo" || font === "display") { jobs.push(ensure("geo")); }
    else if (font === "serif") { jobs.push(ensure("serif")); }
    else { jobs.push(ensure("sans")); }
    if (stampDate) { jobs.push(ensure("date")); }
    return Promise.all(jobs);
  }
  root.FLFontPack = { MAN: MAN, ensure: ensure, ensureAll: ensureAll, ensureUsed: ensureUsed, status: status };
})(window);
