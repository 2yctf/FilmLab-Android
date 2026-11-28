/**
 * FilmLab Core · 一键模板包与新手预设（R9-S2）
 * -------------------------------------------------------------------------
 * - TEMPLATES：14 套「一键成片」模板（LUT + 全套参数 + 边框 + 印记；含 R11-S8 五套高人气预设）
 * - pack()/unpack()：把模板导出成 .flpack（JSON，UTF-8），可离线分发、双击导入即用
 */
(function (root) {
  "use strict";

  var ZERO = (root.FLSharedDefaults ? root.FLSharedDefaults.create({}) : {
    strength: 100, lutOpacity: 100, exposure: 0, fade: 0, toeAmt: 0, toeB: 0,
    hiDesat: 0, colorChrome: 0, vibrance: 0, contrast: 0, clarity: 0,
    halation: 0, haloEdge: 100, diffusion: 0, grain: 12, grainMono: true,
    vignette: 32, leak: 0, leakStyle: 0, dust: 0, chromatic: 0,
    dualEnabled: false, dualMix: 0.5, dualMode: "lab", seed: 20261127,
    dehaze: 0, hsl: null, wheels: null, curves: null, linearMode: 0, linKnee: 0.82,
    cineS: 0, masks: null,
    temp: 0, tint: 0, highlight: 0, shadow: 0, white: 0, black: 0, saturation: 0,
    sharpAmt: 0, sharpRadius: 1.0, sharpMask: 0, nrLuma: 0, nrChroma: 0,
    vigRadius: 0.46, vigRound: 50, vigFeather: 0.18, vigCenterX: 0.5, vigCenterY: 0.5,
    halRadius: 40, grainScale: 1.0, grainStyle: "fine_100", crop: "135",
    bwGrade: 0, useDarkroom: false, bwFilter: "none", bwTone: "neutral",
    useSplit: false, tone: 2
  });

  function merge(base, over) {
    var o = {};
    for (var k in base) { if (Object.prototype.hasOwnProperty.call(base, k)) { o[k] = base[k]; } }
    for (var j in over) { if (Object.prototype.hasOwnProperty.call(over, j)) { o[j] = over[j]; } }
    return o;
  }

  var TEMPLATES = [
    {
      id: "film_teal_orange", name: "电影青橙", tag: "三原色校准 + 阴影染色",
      desc: "含阴影染色（shTint=80）：蓝原色负偏 + 红原色正偏，冷暖对撞；纯底层校准，不套 LUT。",
      lutId: null,
      frame: "none", stamp: { on: false, color: "#e9dcc0", pos: "br", scale: 2 },
      opts: { camBH: -100, camBS: 60, camRH: 30, camRS: 10, shTint: 80 }
    },
    {
      id: "black_gold", name: "黑金都市", tag: "HSL 抽色 + 暖金高光",
      desc: "黑位压深、蓝绿青紫大幅抽色，只留橙黄金属与暖金高光；阴影微冷蓝。HSL + 色轮 + 分离染色，无 LUT。",
      lutId: null,
      frame: "none", stamp: { on: false, color: "#e9dcc0", pos: "br", scale: 2 },
      opts: {
        black: -52, shadow: -40, highlight: -12, white: -5, contrast: 20, clarity: 24,
        vibrance: -10, saturation: -22, temp: 2, tint: 0,
        toeAmt: 30, toeB: -18, grain: 24, grainScale: 1.2, grainStyle: "fine_100",
        vignette: 34, halation: 8, halThr: 78, emulsionSoft: 6, baseFog: 2, dyeDensity: 14, blackMist: 10,
        useSplit: true, splitAmt: 45, shdCR: -18, shdBY: -10, hiCR: 18, hiBY: 12,
        camRH: 6, camRS: 12, camGH: -8, camGS: -12, camBH: -12, camBS: -20,
        hsl: [
          { h: 0, s: 6, l: -6 }, { h: -4, s: 38, l: 6 }, { h: 4, s: 45, l: 4 }, { h: 12, s: -72, l: -22 },
          { h: 0, s: -85, l: -25 }, { h: 0, s: -82, l: -32 }, { h: 0, s: -68, l: -20 }, { h: -4, s: -55, l: -10 }
        ],
        wheels: { sh: { h: 210, s: 9, l: -3 }, mid: { h: 38, s: 4, l: -1 }, hi: { h: 45, s: 18, l: 4 }, bal: -8 }
      }
    },
    {
      id: "wong_neon", name: "王家卫港风", tag: "霓虹绿红 + 橙红 Halation",
      desc: "高对比、抬黑灰雾：绿往翡翠青、红往深绯红，暗部微绿，高光橙红，配中重银盐颗粒。纯校准 + HSL + 色轮。",
      lutId: null,
      frame: "none", stamp: { on: false, color: "#ff5a3c", pos: "br", scale: 2 },
      opts: {
        exposure: -0.12, contrast: 38, fade: 32, highlight: -10, shadow: 8, white: -5, black: 8,
        saturation: 12, vibrance: 6, clarity: 6, temp: 6, tint: 5,
        grain: 24, grainScale: 1.4, grainStyle: "fine_100", vignette: 42,
        halation: 38, halThr: 65, halHue: -30, halRadius: 34, diffusion: 12, emulsionSoft: 18,
        baseFog: 22, dyeDensity: 18, blackMist: 8,
        useSplit: true, splitAmt: 55, shdCR: -22, shdBY: -12, hiCR: 28, hiBY: -8,
        camRH: -10, camRS: 10, camGH: 12, camGS: 8, camBH: -18, camBS: -10,
        hsl: [
          { h: -14, s: 38, l: -5 }, { h: -8, s: 26, l: -3 }, { h: -6, s: 14, l: -8 }, { h: 20, s: 32, l: -12 },
          { h: 6, s: 18, l: -10 }, { h: -4, s: -22, l: -16 }, { h: 8, s: 22, l: -8 }, { h: 10, s: 18, l: -6 }
        ],
        wheels: { sh: { h: 115, s: 12, l: -2 }, mid: { h: 25, s: 7, l: 0 }, hi: { h: 12, s: 18, l: 2 }, bal: 8 }
      }
    },
    {
      id: "jp_airy", name: "日系滨田风", tag: "轻曝光 + 清透青蓝",
      desc: "轻提曝光、降对比、抬阴影压高光；橙红肤色提亮微降饱和，绿蓝往清透青蓝偏。低颗粒、微褪色。",
      lutId: null,
      frame: "none", stamp: { on: false, color: "#e9dcc0", pos: "br", scale: 2 },
      opts: {
        exposure: 0.42, contrast: -18, highlight: -28, shadow: 38, white: 12, black: 18,
        saturation: -8, vibrance: 5, clarity: -12, temp: 3, tint: -2, fade: 12,
        grain: 14, grainScale: 0.9, grainStyle: "fine_100", vignette: 10,
        halation: 6, halThr: 85, diffusion: 8, emulsionSoft: 8, baseFog: 8, blackMist: 12,
        useSplit: false, splitAmt: 100, shdCR: 0, shdBY: 0, hiCR: 0, hiBY: 0,
        camRH: -4, camRS: -2, camGH: 4, camGS: -4, camBH: 5, camBS: 6,
        hsl: [
          { h: 2, s: -12, l: 12 }, { h: 4, s: -14, l: 16 }, { h: 8, s: -22, l: 10 }, { h: 14, s: -18, l: 8 },
          { h: -4, s: 10, l: 8 }, { h: -6, s: 6, l: 10 }, { h: 0, s: -24, l: 4 }, { h: 2, s: -18, l: 4 }
        ],
        wheels: { sh: { h: 200, s: 5, l: 2 }, mid: { h: 40, s: 3, l: 2 }, hi: { h: 50, s: 6, l: 4 }, bal: 0 }
      }
    },
    {
      id: "maillard", name: "美拉德秋日", tag: "焦糖橙黄 + 古铜阴影",
      desc: "暖色温，橙黄焦糖饱和增强，绿蓝杂色大幅压低；高光暖黄、阴影古铜棕，柔和微颗粒。",
      lutId: null,
      frame: "none", stamp: { on: false, color: "#e9dcc0", pos: "br", scale: 2 },
      opts: {
        temp: 24, tint: 6, exposure: 0.06, contrast: -6, highlight: -14, shadow: 14, white: -4, black: -18,
        saturation: 12, vibrance: 8, clarity: 4, fade: 6,
        grain: 24, grainScale: 1.3, grainStyle: "fine_100", vignette: 28,
        halation: 10, halThr: 75, diffusion: 6, emulsionSoft: 10, baseFog: 10, dyeDensity: 20, blackMist: 15,
        useSplit: true, splitAmt: 40, shdCR: 12, shdBY: 14, hiCR: 10, hiBY: 12,
        camRH: 4, camRS: 12, camGH: -4, camGS: -10, camBH: 0, camBS: -16,
        hsl: [
          { h: -2, s: 18, l: 2 }, { h: -8, s: 40, l: 4 }, { h: -6, s: 42, l: 2 }, { h: -16, s: -65, l: -14 },
          { h: 0, s: -60, l: -12 }, { h: 4, s: -68, l: -18 }, { h: 0, s: -42, l: -8 }, { h: -4, s: -32, l: -4 }
        ],
        wheels: { sh: { h: 30, s: 12, l: -3 }, mid: { h: 35, s: 8, l: 0 }, hi: { h: 43, s: 16, l: 4 }, bal: -6 }
      }
    },
    {
      id: "black_ice", name: "黑冰冷战", tag: "铁青冷调 + 金属蓝",
      desc: "冷峻铁青色温、深黑与减色密度；整体降饱和但保留冷蓝金属质感，略增清晰度。",
      lutId: null,
      frame: "none", stamp: { on: false, color: "#dceaf0", pos: "br", scale: 2 },
      opts: {
        temp: -26, tint: -6, contrast: 34, highlight: 4, shadow: -28, black: -38, white: -6,
        saturation: -30, vibrance: -12, clarity: 28, fade: 2,
        grain: 20, grainScale: 1.0, grainStyle: "fine_100", vignette: 30,
        halation: 8, halThr: 80, diffusion: 0, emulsionSoft: 4, baseFog: 0, dyeDensity: 10, blackMist: 4,
        useSplit: false, splitAmt: 100, shdCR: 0, shdBY: 0, hiCR: 0, hiBY: 0,
        camRH: -8, camRS: -6, camGH: -4, camGS: -8, camBH: -6, camBS: 10,
        hsl: [
          { h: 0, s: -35, l: -8 }, { h: 0, s: -40, l: -10 }, { h: 0, s: -48, l: -8 }, { h: 8, s: -58, l: -12 },
          { h: 6, s: 16, l: -4 }, { h: -4, s: 28, l: -6 }, { h: 0, s: -22, l: -4 }, { h: 0, s: -28, l: -4 }
        ],
        wheels: { sh: { h: 215, s: 14, l: -4 }, mid: { h: 205, s: 7, l: -2 }, hi: { h: 195, s: 10, l: 2 }, bal: 0 }
      }
    },
    {
      id: "tokyo_night", name: "东京夜行", tag: "Classic Neg + 强光晕",
      desc: "霓虹街头、便利店灯箱：冷青暗部 + 橙红高光，颗粒中等。",
      lutId: "custom_fuji_classic_neg",
      frame: "filmstrip", stamp: { on: false, color: "#ff7a1a", pos: "br", scale: 2 },
      opts: { halation: 42, halRadius: 30, grain: 45, vignette: 26, clarity: 8, hiDesat: 45, contrast: 12, fade: 6 }
    },
    {
      id: "warm_portrait", name: "暖调人像", tag: "Nostalgic Neg + 柔焦",
      desc: "室内柔光人像/漫展：琥珀高光、皮肤通透，降一点清晰度更柔。",
      lutId: "custom_fuji_nostalgic_neg",
      frame: "white", stamp: { on: false, color: "#ff7a1a", pos: "br", scale: 2 },
      opts: { diffusion: 18, hiDesat: 30, clarity: -12, vibrance: 8, fade: 8, grain: 22, vignette: 12 }
    },
    {
      id: "street_ricoh", name: "街拍正片", tag: "Ricoh Positive + 硬颗粒",
      desc: "白天扫街：黑位扎实、深蓝砖红更艳，单色颗粒加重。",
      lutId: "custom_ricoh_positive",
      frame: "cropmarks", stamp: { on: false, color: "#ff7a1a", pos: "br", scale: 2 },
      opts: { contrast: 16, grain: 55, grainMono: true, vignette: 34, clarity: 22, toeAmt: 20, toeB: -20 }
    },
    {
      id: "chrome_editorial", name: "杂志纪实", tag: "Classic Chrome + 微反差",
      desc: "低饱和但不脏：红橙收住、蓝天带青灰，适合人文记录。",
      lutId: "custom_fuji_classic_chrome",
      frame: "doubleline", stamp: { on: false, color: "#ff7a1a", pos: "br", scale: 2 },
      opts: { clarity: 18, contrast: 6, grain: 28, vignette: 16, colorChrome: 20 }
    },
    {
      id: "soft_room", name: "室内柔光", tag: "HNCS + 大柔焦",
      desc: "弱光室内、漫展白棚：高光宽容、肤色干净、轻褪色。",
      lutId: "custom_hasselblad_hncs",
      frame: "rounded", stamp: { on: false, color: "#ff7a1a", pos: "br", scale: 2 },
      opts: { diffusion: 30, fade: 20, vibrance: 6, grain: 18, vignette: 10, clarity: -8 }
    },
    {
      id: "night_neon", name: "夜色电影", tag: "CineStill 800T + 漏光",
      desc: "夜景灯光：冷青阴影 + 暖橘灯，叠烧片漏光更有味道。",
      lutId: "custom_cinestill_800t",
      frame: "letterbox", stamp: { on: false, color: "#ff5a3c", pos: "br", scale: 2 },
      opts: { halation: 55, halRadius: 36, leak: 22, leakStyle: 1, grain: 38, vignette: 30, contrast: 8 }
    },
    {
      id: "archive_kodak", name: "档案克罗姆", tag: "Kodachrome 64 + 年代感",
      desc: "老画报质感：红黄厚重、暗部铁青，配双线边框与日期印记。",
      lutId: "custom_kodachrome_64",
      frame: "paper", stamp: { on: true, color: "#ff7a1a", pos: "br", scale: 2 },
      opts: { grain: 32, vignette: 24, contrast: 10, useSplit: true, shdCR: -6, shdBY: 10, hiCR: -4, hiBY: 4 }
    },
    {
      id: "mono_acros", name: "银盐黑白", tag: "Acros +Ye + 重颗粒",
      desc: "黄镜黑白：天鹅绒黑位、平滑灰阶，颗粒 60 但高光不死。",
      lutId: "custom_fuji_acros_ye",
      frame: "matte", stamp: { on: true, color: "#e8e2d4", pos: "br", scale: 2 },
      opts: { grain: 60, grainMono: true, contrast: 15, vignette: 22, clarity: 10, fade: 4 }
    }
  ];

  function templateById(id) {
    for (var i = 0; i < TEMPLATES.length; i++) { if (TEMPLATES[i].id === id) { return TEMPLATES[i]; } }
    return TEMPLATES[0];
  }

  /** 生成完整参数：基础默认 + 模板覆盖 */
  function optsOf(tpl, base) {
    var o = merge(merge(ZERO, base || {}), tpl.opts || {});
    return root.FLSharedDefaults ? root.FLSharedDefaults.normalize(o) : o;
  }

  /** 打包成 .flpack 文本 */
  function pack(tpl, extra) {
    var payload = {
      app: "FilmLab", v: 2, kind: "template",
      id: tpl.id, name: tpl.name, tag: tpl.tag, desc: tpl.desc,
      lutId: tpl.lutId, lutIdB: tpl.lutIdB || null, frame: tpl.frame, stamp: tpl.stamp,
      opts: tpl.opts,
      lutName: (extra && extra.lutName) || null,
      lutNameB: (extra && extra.lutNameB) || null,
      created: (extra && extra.created) || new Date().toISOString().slice(0, 10)
    };
    return JSON.stringify(payload, null, 1);
  }

  function unpack(text) {
    var d = JSON.parse(text);
    if (!d || d.kind !== "template") { throw new Error("不是 FilmLab 模板包（缺 kind=template）"); }
    return {
      id: d.id || "imported", name: d.name || "导入模板", tag: d.tag || "导入",
      desc: d.desc || "", lutId: d.lutId || null, lutIdB: d.lutIdB || null,
      frame: d.frame || "none",
      stamp: d.stamp || { on: false }, opts: d.opts || {}
    };
  }

  var API = {
    ZERO: ZERO,
    TEMPLATES: TEMPLATES,
    templateById: templateById,
    optsOf: optsOf,
    pack: pack,
    unpack: unpack,
    merge: merge
  };
  if (typeof module !== "undefined" && module.exports) { module.exports = API; }
  if (root) { root.FLPresetPack = API; }
})(typeof window !== "undefined" ? window : (typeof global !== "undefined" ? global : this));
