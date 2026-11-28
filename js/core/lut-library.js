/* FilmLab Core · R11-S2 LUT 片库与指纹匹配
 * - grid/strip 双 LRU：上限 50 支，超出按最近最少使用淘汰，杜绝长会话 OOM。
 * - ./api/luts、./api/lut 统一入口；启动只拉一次索引，接口失败时回落到本地 curated / 指纹索引。
 * - 指纹批量读盘改成 2 并发的小队列，不再开 6 路。
 */
(function (root) {
  "use strict";

  function LRU(limit) {
    var map = new Map();
    return {
      get: function (k) { if (!map.has(k)) { return null; } var v = map.get(k); map.delete(k); map.set(k, v); return v; },
      set: function (k, v) {
        if (map.has(k)) { map.delete(k); }
        map.set(k, v);
        while (map.size > limit) { var old = map.keys().next().value; map.delete(old); }
      },
      has: function (k) { return map.has(k); },
      size: function () { return map.size; },
      clear: function () { map.clear(); },
      keys: function () { return Array.from(map.keys()); }
    };
  }

  function createStore(opts) {
    opts = opts || {};
    var limit = opts.limit || 50;
    var grids = LRU(limit), strips = LRU(limit);
    function getGrid(l) {
      if (!l) { return null; }
      var hit = grids.get(l.id);
      if (hit) { l.grid = hit; return hit; }
      if (!l.grid) {
        if (!l.recipe) { return null; }
        l.grid = root.FLCustomLuts.buildCustomGrid(l.recipe, 33);
      }
      grids.set(l.id, l.grid);
      return l.grid;
    }
    function getStrip(l) {
      var g = getGrid(l);
      if (!g) { return null; }
      var hit = strips.get(l.id);
      if (hit) { return hit; }
      var res = root.FLLutTools.gridToStrip(g);
      strips.set(l.id, res);
      return res;
    }
    function drop(id) { grids.clear(); strips.clear(); }
    return { getGrid: getGrid, getStrip: getStrip, clear: drop, stats: function () { return { grids: grids.size(), strips: strips.size(), limit: limit }; } };
  }

  // ---- R12-M1：纯离线 Bundle（206 精选 × 17³ Uint8 base64）----
  var bundleGrids = new Map();
  var BUNDLE_GRID_MAX = 40;
  function bundleItems() {
    return (root.FLLutBundle && root.FLLutBundle.items) ? root.FLLutBundle.items : [];
  }
  function bundleItem(name) {
    var list = bundleItems();
    for (var i = 0; i < list.length; i++) {
      if (list[i].n === name) { return list[i]; }
    }
    return null;
  }
  function bundleGrid(name) {
    if (bundleGrids.has(name)) { return bundleGrids.get(name); }
    var it = bundleItem(name);
    if (!it || !it.d) { return null; }
    var bin = atob(it.d);
    var u8 = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) { u8[i] = bin.charCodeAt(i); }
    var g = root.FLLutTools.uint8RgbToGrid(u8, root.FLLutBundle.grid || 17);
    if (bundleGrids.size >= BUNDLE_GRID_MAX) { bundleGrids.delete(bundleGrids.keys().next().value); }
    bundleGrids.set(name, g);
    return g;
  }
  function hasBundle() {
    return !!(root.FLLutBundle && root.FLLutBundle.count > 0);
  }

  // 启动只发一次；失败时优先本地 Bundle 的 206 支，其次 curated，最后指纹索引
  function fetchLibraryIndex() {
    return fetch("./api/luts").then(function (r) {
      if (!r.ok) { throw new Error("HTTP " + r.status); }
      return r.json();
    }).then(function (j) { return { list: (j && j.luts) || [], offline: false }; })
      .catch(function () {
        var list = [];
        if (hasBundle() && root.FLCuratedLuts && root.FLCuratedLuts.length) { list = root.FLCuratedLuts; }
        else if (root.FLCuratedLuts && root.FLCuratedLuts.length) { list = root.FLCuratedLuts; }
        else if (root.FLLutIndex && root.FLLutIndex.length) {
          list = root.FLLutIndex.map(function (e, i) {
            return { name: e.n, ext: ".cube", cat: "其他", fam: "其他色调", style: "离线索引", path: "index:" + i, size: e.s, p: e.p };
          });
        }
        return { list: list, offline: true, bundle: hasBundle() };
      });
  }

  function fetchLutText(path) {
    if (!path || path.indexOf("index:") === 0) { return Promise.reject(new Error("离线索引无原始 LUT 文件")); }
    return fetch("./api/lut?p=" + encodeURIComponent(path)).then(function (r) {
      if (!r.ok) { throw new Error("HTTP " + r.status); }
      return r.text();
    });
  }

  function fetchLutGrid(entry) {
    if (entry && entry.self) {
      return Promise.resolve(null);
    }
    if (entry && entry.name) {
      var bg = bundleGrid(entry.name);
      if (bg) { return Promise.resolve(bg); }
    }
    if (!entry || !entry.path || entry.path.indexOf("index:") === 0) {
      return Promise.reject(new Error("离线索引无原始 LUT 文件"));
    }
    return fetch("./api/lut?p=" + encodeURIComponent(entry.path)).then(function (r) {
      if (!r.ok) { throw new Error("HTTP " + r.status); }
      return r.text();
    }).then(function (txt) {
      var g = root.FLLutTools.parseLutToGrid(txt, entry.ext === ".cube");
      if (!g || !g.size || !g.data) { throw new Error("解析失败"); }
      return g;
    });
  }

  // 2 并发探测，给参考图指纹匹配用；没人调用就不启动
  function probeQueue(entries, onOne) {
    var i = 0, active = 0;
    return new Promise(function (resolve) {
      function pull() {
        if (i >= entries.length) { if (active === 0) { resolve(); } return; }
        var e = entries[i++];
        active++;
        fetchLutGrid(e).then(function (g) {
          try { if (g) { onOne(e, g); } } catch (err) { }
        }).catch(function () { }).then(function () {
          active--;
          if (i < entries.length) { pull(); } else if (active === 0) { resolve(); }
        });
      }
      for (var k = 0; k < 2; k++) { pull(); }
    });
  }

  root.FLLutLibrary = {
    createStore: createStore,
    fetchLibraryIndex: fetchLibraryIndex,
    fetchLutText: fetchLutText,
    fetchLutGrid: fetchLutGrid,
    bundleGrid: bundleGrid,
    bundleItem: bundleItem,
    hasBundle: hasBundle,
    probeQueue: probeQueue,
    LRU: LRU
  };
})(window);
