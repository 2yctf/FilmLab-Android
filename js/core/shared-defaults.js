/* FilmLab Core · R11-S2 单一参数真值表
 * 所有默认值 / 类型 / 范围只在这里定义；standalone、preset_pack 与引擎都从这里取。
 * 基准对齐 PS R8 wb/index.html 的物理默认：tone=2, grain=12, vignette=32。
 * ★ R11-S4fix：默认 halation 从 35 改为 0——单选 LUT 不该偷偷加一层柔光糊图；
 *   需要光晕的用户在“光晕 Halation”里自己拉。diffusion/clarity/nr 默认同样全 0。
 * 冷启动不再套 tokyo_night；模板只覆盖明确给出的键。
 */
(function (root) {
  "use strict";

  var BASE = {
    strength: 100, lutOpacity: 100, exposure: 0,
    fade: 0, toeAmt: 0, toeB: 0, hiDesat: 0, colorChrome: 0,
    vibrance: 0, contrast: 0, clarity: 0,
    halation: 0, haloEdge: 100, diffusion: 0, halRadius: 40, knee: 0,
    halThr: 0, halHue: 0, emulsionSoft: 0,
    useSplit: false, splitAmt: 100, shdCR: 0, shdBY: 0, hiCR: 0, hiBY: 0,
    camRH: 0, camRS: 0, camGH: 0, camGS: 0, camBH: 0, camBS: 0, shTint: 0,
    grain: 12, grainMono: true, grainScale: 1.0, grainStyle: "fine_100",
    vignette: 32, vigRadius: 0.46, vigRound: 50, vigFeather: 0.18,
    vigCenterX: 0.5, vigCenterY: 0.5, vigBurn: 0,
    leak: 0, leakStyle: 0, dust: 0, chromatic: 0,
    temp: 0, tint: 0, highlight: 0, shadow: 0, white: 0, black: 0, saturation: 0,
    sharpAmt: 0, sharpRadius: 1.0, sharpMask: 0,
    nrLuma: 0, nrChroma: 0,
    tone: 2, crop: "135",
    dualEnabled: false, dualMix: 0.5, dualMode: "lab",
    linearMode: 0, linKnee: 0.82, cineS: 0,
    useDarkroom: false, bwFilter: "none", bwTone: "neutral", bwGrade: 0,
    dehaze: 0,
    hsl: null, wheels: null, curves: null,
    masks: null, maskDraft: false,
    skinAmt: 0, skinDetail: 55, skinOn: false, meshOn: true,
    pushPull: 0, baseFog: 0, printPaper: "none", printAmt: 60, dyeDensity: 0, blackMist: 0, optVig: 0,
    seed: 20261127
  };

  // 显式 Schema：类型 / 范围 / 步进 / 滑杆标签。currentOpts 与引擎统一按此校验。
  var SCHEMA = {
    strength: { type: "number", min: 0, max: 100, step: 1 },
    lutOpacity: { type: "number", min: 0, max: 100, step: 1 },
    exposure: { type: "number", min: -5, max: 5, step: 0.01 },
    fade: { type: "number", min: 0, max: 100, step: 1 },
    toeAmt: { type: "number", min: 0, max: 100, step: 1 },
    toeB: { type: "number", min: -100, max: 100, step: 1 },
    hiDesat: { type: "number", min: 0, max: 100, step: 1 },
    colorChrome: { type: "number", min: 0, max: 100, step: 1 },
    vibrance: { type: "number", min: -100, max: 100, step: 1 },
    contrast: { type: "number", min: -100, max: 100, step: 1 },
    clarity: { type: "number", min: -100, max: 100, step: 1 },
    halation: { type: "number", min: 0, max: 100, step: 1 },
    haloEdge: { type: "number", min: 0, max: 100, step: 1 },
    halThr: { type: "number", min: 0, max: 100, step: 1 },
    halHue: { type: "number", min: -100, max: 100, step: 1 },
    emulsionSoft: { type: "number", min: 0, max: 100, step: 1 },
    splitAmt: { type: "number", min: 0, max: 100, step: 1 },
    shdCR: { type: "number", min: -100, max: 100, step: 1 },
    shdBY: { type: "number", min: -100, max: 100, step: 1 },
    hiCR: { type: "number", min: -100, max: 100, step: 1 },
    hiBY: { type: "number", min: -100, max: 100, step: 1 },
    camRH: { type: "number", min: -100, max: 100, step: 1 },
    camRS: { type: "number", min: -100, max: 100, step: 1 },
    camGH: { type: "number", min: -100, max: 100, step: 1 },
    camGS: { type: "number", min: -100, max: 100, step: 1 },
    camBH: { type: "number", min: -100, max: 100, step: 1 },
    camBS: { type: "number", min: -100, max: 100, step: 1 },
    shTint: { type: "number", min: -100, max: 100, step: 1 },
    diffusion: { type: "number", min: 0, max: 100, step: 1 },
    halRadius: { type: "number", min: 1, max: 100, step: 1 },
    knee: { type: "number", min: 0, max: 1, step: 0.01 },
    grain: { type: "number", min: 0, max: 100, step: 1 },
    grainScale: { type: "number", min: 0.1, max: 3, step: 0.1 },
    vignette: { type: "number", min: 0, max: 100, step: 1 },
    vigRadius: { type: "number", min: 0.28, max: 0.62, step: 0.01 },
    vigRound: { type: "number", min: 0, max: 100, step: 1 },
    vigFeather: { type: "number", min: 0.04, max: 0.36, step: 0.01 },
    vigCenterX: { type: "number", min: 0, max: 1, step: 0.01 },
    vigCenterY: { type: "number", min: 0, max: 1, step: 0.01 },
    leak: { type: "number", min: 0, max: 100, step: 1 },
    dust: { type: "number", min: 0, max: 100, step: 1 },
    chromatic: { type: "number", min: 0, max: 100, step: 1 },
    temp: { type: "number", min: -100, max: 100, step: 1 },
    tint: { type: "number", min: -100, max: 100, step: 1 },
    highlight: { type: "number", min: -100, max: 100, step: 1 },
    shadow: { type: "number", min: -100, max: 100, step: 1 },
    white: { type: "number", min: -100, max: 100, step: 1 },
    black: { type: "number", min: -100, max: 100, step: 1 },
    saturation: { type: "number", min: -100, max: 100, step: 1 },
    sharpAmt: { type: "number", min: 0, max: 100, step: 1 },
    sharpRadius: { type: "number", min: 0.1, max: 3, step: 0.1 },
    sharpMask: { type: "number", min: 0, max: 100, step: 1 },
    nrLuma: { type: "number", min: 0, max: 100, step: 1 },
    nrChroma: { type: "number", min: 0, max: 100, step: 1 },
    tone: { type: "number", min: 0, max: 4, step: 1 },
    bwGrade: { type: "number", min: 0, max: 100, step: 1 },
    skinAmt: { type: "number", min: 0, max: 100, step: 1 },
    skinDetail: { type: "number", min: 0, max: 100, step: 1 },
    dehaze: { type: "number", min: 0, max: 100, step: 1 },
    pushPull: { type: "number", min: -2, max: 2, step: 0.1 },
    baseFog: { type: "number", min: 0, max: 100, step: 1 },
    printAmt: { type: "number", min: 0, max: 100, step: 1 },
    dyeDensity: { type: "number", min: 0, max: 100, step: 1 },
    blackMist: { type: "number", min: 0, max: 100, step: 1 },
    optVig: { type: "number", min: 0, max: 100, step: 1 },
    grainStyle: { type: "enum", values: ["fine_100", "portrait_400", "gritty_1600"] },
    crop: { type: "enum", values: ["135", "120", "4x5"] },
    dualMode: { type: "enum", values: ["lab", "rgb"] },
    bwFilter: { type: "enum", values: ["none", "yellow", "orange", "red", "green"] },
    bwTone: { type: "enum", values: ["neutral", "selenium", "warm", "sepia", "cyan"] },
    grainMono: { type: "boolean" },
    dualEnabled: { type: "boolean" },
    linearMode: { type: "enum", values: [0, 1, 2] },
    useDarkroom: { type: "boolean" },
    useSplit: { type: "boolean" },
    skinOn: { type: "boolean" },
    meshOn: { type: "boolean" },
    maskDraft: { type: "boolean" }
  };

  var NUMBER_KEYS = Object.keys(SCHEMA).filter(function (k) { return SCHEMA[k].type === "number"; });

  function clamp(v, a, b) { v = Number(v); if (!isFinite(v)) { return a; } return v < a ? a : (v > b ? b : v); }
  function clone(v) {
    if (v === null || typeof v !== "object") { return v; }
    if (Array.isArray(v)) { return v.map(clone); }
    var o = {};
    for (var k in v) { if (Object.prototype.hasOwnProperty.call(v, k)) { o[k] = clone(v[k]); } }
    return o;
  }

  function normalize(input) {
    var o = {}, src = input || {};
    for (var k in BASE) { if (Object.prototype.hasOwnProperty.call(BASE, k)) { o[k] = clone(BASE[k]); } }
    for (var k2 in src) {
      if (!Object.prototype.hasOwnProperty.call(src, k2)) { continue; }
      if (src[k2] === undefined) { continue; }
      o[k2] = clone(src[k2]);
    }
    for (var i = 0; i < NUMBER_KEYS.length; i++) {
      var nk = NUMBER_KEYS[i], s = SCHEMA[nk];
      if (o[nk] === null || o[nk] === undefined || o[nk] === "") { o[nk] = BASE[nk]; }
      o[nk] = clamp(o[nk], s.min, s.max);
    }
    // 枚举兜底
    for (var ek in SCHEMA) {
      var es = SCHEMA[ek];
      if (es.type !== "enum") { continue; }
      var vals = es.values;
      var hit = false;
      for (var vi = 0; vi < vals.length; vi++) { if (o[ek] === vals[vi] || (typeof vals[vi] === "number" && Number(o[ek]) === vals[vi])) { o[ek] = vals[vi]; hit = true; break; } }
      if (!hit) { o[ek] = BASE[ek]; }
    }
    for (var bk in SCHEMA) { if (SCHEMA[bk].type === "boolean") { o[bk] = !!o[bk]; } }
    // 模板迁移：旧版 grainStyle 被误当画幅选择器
    if (o.grainStyle === "135" || o.grainStyle === "120" || o.grainStyle === "4x5") {
      o.crop = o.grainStyle;
      o.grainStyle = "fine_100";
    }
    return o;
  }

    function merge(base, patch) {
    var out = normalize(base || {});
    if (patch) { for (var k in patch) { if (Object.prototype.hasOwnProperty.call(patch, k) && patch[k] !== undefined) { out[k] = clone(patch[k]); } } }
    return normalize(out);
  }

  root.FLSharedDefaults = {
    BASE: BASE,
    SCHEMA: SCHEMA,
    NUMBER_KEYS: NUMBER_KEYS,
    create: function (extra) { return normalize(extra || {}); },
    normalize: normalize,
    merge: merge,
    clone: clone,
    clamp: clamp
  };
})(window);
