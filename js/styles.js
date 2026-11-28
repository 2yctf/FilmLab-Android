/* 胶片风格元数据（FilmLab）
 * ------------------------------------------------------------------
 * 703 支 LUT 不可能逐支写文案，所以：**关键词规则 + 品牌兜底 + 人工覆盖**。
 *   1) OVERRIDES 命中 → 直接用（人工精修，优先级最高）
 *   2) RULES 按顺序命中文件名关键词 → 用对应风格
 *   3) 都没命中 → 用品牌兜底（BRAND_FALLBACK）
 * 面板只读 styleFor(name, brand)，返回 {tag, desc, scene, colors}。
 * 想改文案：直接改这里的 STYLES / RULES / OVERRIDES，不用碰 panel.js。
 */
window.FilmStyles = (function () {
  "use strict";

  // ---------- 风格 → 客观特征：调性 / 反差 / 饱和，外加"特征分类"标签 ----------
  // 用来支持「按感觉挑片」：冷调、暖调、清透、浓郁、黑白、褪色、暗调、高宽容度。
  var STYLE_META = {
    "清透日系": { tone: "冷", contrast: "低", sat: "中", fams: ["冷调", "清透"] },
    "浓郁反转": { tone: "中性", contrast: "高", sat: "高", fams: ["浓郁"] },
    "复古暖调": { tone: "暖", contrast: "中", sat: "中", fams: ["暖调"] },
    "褪色胶片": { tone: "中性", contrast: "低", sat: "低", fams: ["褪色"] },
    "黑白银盐": { tone: "去色", contrast: "高", sat: "无", fams: ["黑白"] },
    "冷调通透": { tone: "冷", contrast: "中", sat: "中", fams: ["冷调"] },
    "高宽容度": { tone: "中性", contrast: "低", sat: "中", fams: ["高宽容度"] },
    "暗调浓郁": { tone: "暖", contrast: "高", sat: "高", fams: ["暗调", "浓郁"] }
  };
  var FAMS = ["冷调", "暖调", "清透", "浓郁", "黑白", "褪色", "暗调", "高宽容度"];

  // ---------- 场景分类（第四维度）：按"我要拍什么"挑片 ----------
  var SCENES = ["人像肤色", "风光建筑", "夜景霓虹", "日常逆光", "街拍纪实", "静物情绪"];
  // 个别胶片按"真实用途"改场景（比风格映射更准）
  var SCENE_OVERRIDES = [
    { re: /(800t|night|midnight|neon|nocturne|tungsten)/i, scenes: ["夜景霓虹"] },
    { re: /(portra|400h|astia|portrait|soft ?portrait)/i, scenes: ["人像肤色"] },
    { re: /(velvia|ektar|provia|e100|chrome|slide)/i, scenes: ["风光建筑"] },
    { re: /(gold|ultramax|colorplus|superia|vista|optima|natura)/i, scenes: ["街拍纪实", "日常逆光"] },
    { re: /(tri-?x|hp ?5|delta|t-?max|neopan|acros|pan ?f|fp ?4)/i, scenes: ["街拍纪实"] },
    { re: /(polaroid|sx-?70|instant|fade|expired)/i, scenes: ["静物情绪", "街拍纪实"] }
  ];
  var STYLE_SCENES = {
    "清透日系": ["人像肤色", "日常逆光"],
    "浓郁反转": ["风光建筑"],
    "复古暖调": ["人像肤色", "街拍纪实"],
    "褪色胶片": ["街拍纪实", "静物情绪"],
    "黑白银盐": ["街拍纪实", "风光建筑"],
    "冷调通透": ["风光建筑", "静物情绪"],
    "高宽容度": ["日常逆光", "静物情绪"],
    "暗调浓郁": ["夜景霓虹", "街拍纪实"]
  };

  // ---------- 风格定义（tag 要短，卡片上只有 4–6 个字的位置） ----------
  var STYLES = {
    "清透日系": {
      colors: ["#9fd4d9", "#f2efe2"],
      desc: "低反差、青蓝轻微偏移，肤色干净不发黄。",
      scene: "日系人像 / 阴天街拍 / 天空与海"
    },
    "浓郁反转": {
      colors: ["#0d4a6b", "#e0572a"],
      desc: "反转片式的深饱和与硬肩部，色彩很“正”。",
      scene: "风景 / 建筑 / 硬光下的色彩主体"
    },
    "复古暖调": {
      colors: ["#c98a4b", "#f4e2c6"],
      desc: "暖黄偏红、暗部带一点棕，像旧相册里洗出来的。",
      scene: "人像 / 市井街拍 / 室内暖光"
    },
    "褪色胶片": {
      colors: ["#b9ae9c", "#e8e3d6"],
      desc: "黑位抬起的褪色感，对比低、颗粒明显。",
      scene: "过期胶片 / 记忆感叙事 / 旅拍"
    },
    "黑白银盐": {
      colors: ["#2b2b2b", "#cfcac2"],
      desc: "去色后的厚重层次，暗部扎实、颗粒最有存在感。",
      scene: "纪实 / 建筑几何 / 高反差人像"
    },
    "冷调通透": {
      colors: ["#7fa9c4", "#eaf0f3"],
      desc: "青蓝冷调、暗部干净，画面像被擦过一遍。",
      scene: "雪景 / 阴天 / 科技与产品静物"
    },
    "高宽容度": {
      colors: ["#8f8f8f", "#dfe3e6"],
      desc: "接近 Log 的中性映射，两头留量大，几乎不改色相。",
      scene: "需要再调色的底片 / 视频截帧 / 合成素材"
    },
    "暗调浓郁": {
      colors: ["#1b1f2a", "#6d5a4a"],
      desc: "压暗中间调、暗部染棕，夜景和弱光最有味道。",
      scene: "夜景 / 舞台 / 弱光室内"
    }
  };

  // ---------- 关键词规则（自上而下命中即停） ----------
  // 顺序原则：越"专属"的越靠前；品牌词放最后，避免被品牌兜底吃掉。
  var RULES = [
    { tags: ["黑白银盐"], re: /(tri-?x|t-?max|ilford|hp ?5|delta|pan ?f|fp ?4|acros|bw|black|mono|noir|silver)/i },
    { tags: ["褪色胶片"], re: /(fade|faded|expired|time-?zero|sx-?70|600|instant|washed|lifted)/i },
    { tags: ["浓郁反转"], re: /(velvia|provia|ektachrome|chrome|slide|reversal|r?dp ?iii|sensia|astia)/i },
    { tags: ["清透日系"], re: /(400h|pro ?400h|superia|premium|natura|classic ?chrome|astia|soft ?portrait)/i },
    { tags: ["暗调浓郁"], re: /(night|nocturne|midnight|cinestill|800t|tungsten|neon|dark)/i },
    { tags: ["冷调通透"], re: /(cool|cold|blue|steel|winter|arctic|cyan|teal)/i },
    { tags: ["高宽容度"], re: /(log|linear|rec ?709|cine|arri|alexa|flat|neutral|neutral ?lut|srgb)/i },
    { tags: ["复古暖调"], re: /(portra|gold|ektar|kodak|kodachrome|vintage|retro|warm|sepia|amber|polaroid)/i },
    { tags: ["清透日系"], re: /(fuji|fujifilm|provia|agfa|optima|vista)/i }
  ];

  // ---------- 品牌兜底 ----------
  var BRAND_FALLBACK = {
    "Kodak": "复古暖调",
    "Fuji": "清透日系",
    "Agfa": "复古暖调",
    "Ilford": "黑白银盐",
    "VSCO": "褪色胶片",
    "Polaroid": "褪色胶片"
  };
  var DEFAULT_STYLE = "高宽容度";

  // ---------- 常见胶片「身份证」：认出是哪支真实胶片，给一句人话说明 ----------
  // 只做标注，不改算法；命中后 tag 直接用它（比 RULES 更准），note 进试印窗的说明行。
  var FILMS = [
    { re: /portra\s*160/i,        film: "Kodak Portra 160",      tag: "复古暖调", note: "低反差人像胶，肤色最稳，适合阴天与室内" },
    { re: /portra\s*400\s*nc/i,   film: "Kodak Portra 400NC",    tag: "复古暖调", note: "自然色版，轻暖不发黄，万能人像" },
    { re: /portra\s*400\s*vc/i,   film: "Kodak Portra 400VC",    tag: "复古暖调", note: "高饱和版，暖得更明显，适合日落" },
    { re: /portra\s*400/i,        film: "Kodak Portra 400",      tag: "复古暖调", note: "人像主力，宽容度高、肤色柔" },
    { re: /portra\s*800/i,        film: "Kodak Portra 800",      tag: "复古暖调", note: "高感暖调，弱光人像带一点粗颗粒" },
    { re: /ektar\s*100/i,         film: "Kodak Ektar 100",       tag: "浓郁反转", note: "彩负里最像反转片的一支，红蓝很正" },
    { re: /gold\s*200/i,          film: "Kodak Gold 200",        tag: "复古暖调", note: "廉价阳光胶，金黄感重，日常街拍" },
    { re: /ultramax\s*400/i,      film: "Kodak Ultramax 400",    tag: "复古暖调", note: "暖饱和、颗粒明显，夜景也能用" },
    { re: /colorplus\s*200/i,     film: "Kodak ColorPlus 200",   tag: "复古暖调", note: "最便宜的暖调，偏黄偏软" },
    { re: /e100|ektachrome/i,     film: "Kodak Ektachrome E100", tag: "浓郁反转", note: "正片，色彩干净、反差硬" },
    { re: /e100vs/i,              film: "Kodak E100VS",          tag: "浓郁反转", note: "老正片，饱和夸张，风光利器" },
    { re: /kodachrome/i,          film: "Kodak Kodachrome",      tag: "复古暖调", note: "红棕厚重的老味道，暗部偏暖" },
    { re: /tri-?x/i,              film: "Kodak Tri-X 400",       tag: "黑白银盐", note: "经典街头黑白，颗粒粗、反差硬" },
    { re: /t-?max\s*100/i,        film: "Kodak T-Max 100",       tag: "黑白银盐", note: "极细颗粒，适合风光与静物" },
    { re: /t-?max\s*(400|3200)/i, film: "Kodak T-Max 400/3200",  tag: "黑白银盐", note: "高感黑白，暗部层次好" },
    { re: /velvia\s*50/i,         film: "Fuji Velvia 50",        tag: "浓郁反转", note: "最浓的一支反转，绿红爆表，风光专用" },
    { re: /velvia\s*100/i,        film: "Fuji Velvia 100",       tag: "浓郁反转", note: "比 50 温和一点，仍然很艳" },
    { re: /provia/i,              film: "Fuji Provia 100F",      tag: "浓郁反转", note: "中性正片，色彩准、颗粒细" },
    { re: /astia/i,               film: "Fuji Astia 100F",       tag: "清透日系", note: "柔和正片，人像肤色最讨喜" },
    { re: /400h|pro\s*400h/i,     film: "Fuji Pro 400H",         tag: "清透日系", note: "青绿高光、空气感，婚纱与日系人像" },
    { re: /superia\s*(400|venus)/i, film: "Fuji Superia 400",    tag: "清透日系", note: "消费级青绿，街拍带一点脏感" },
    { re: /superia\s*800|venus\s*800/i, film: "Fuji Superia 800", tag: "清透日系", note: "高感青绿，夜景颗粒" },
    { re: /natura\s*1600/i,       film: "Fuji Natura 1600",      tag: "暗调浓郁", note: "极弱光也能拍，偏青、颗粒大" },
    { re: /acros/i,               film: "Fuji Neopan Acros 100", tag: "黑白银盐", note: "极细颗粒黑白，长曝光也稳" },
    { re: /neopan/i,              film: "Fuji Neopan",           tag: "黑白银盐", note: "日系黑白，反差比 Tri-X 软" },
    { re: /cinestill\s*800t|800t/i, film: "CineStill 800T",      tag: "冷调通透", note: "钨丝灯电影胶，夜景青蓝、红光晕" },
    { re: /cinestill\s*50d|50d/i, film: "CineStill 50D",         tag: "冷调通透", note: "日光电影胶，细颗粒、冷高光" },
    { re: /hp\s*5/i,              film: "Ilford HP5 Plus 400",   tag: "黑白银盐", note: "宽容度极大的黑白，怎么拍都能救" },
    { re: /delta\s*100/i,         film: "Ilford Delta 100",      tag: "黑白银盐", note: "细颗粒、层次干净" },
    { re: /delta\s*3200/i,        film: "Ilford Delta 3200",     tag: "黑白银盐", note: "高感黑白，颗粒就是风格" },
    { re: /pan\s*f/i,             film: "Ilford Pan F Plus 50",  tag: "黑白银盐", note: "超细颗粒低感，风光与建筑" },
    { re: /fp\s*4/i,              film: "Ilford FP4 Plus 125",   tag: "黑白银盐", note: "中速黑白，灰阶最顺" },
    { re: /polaroid|sx-?70|600/i,  film: "Polaroid 600 / SX-70",  tag: "褪色胶片", note: "即时成像，抬黑发青、边缘发虚" },
    { re: /vista/i,               film: "Agfa Vista 200/400",    tag: "复古暖调", note: "便宜的暖红调，港风街拍常用" },
    { re: /optima/i,              film: "Agfa Optima",           tag: "复古暖调", note: "老 Agfa 暖调，红棕明显" },
    { re: /portrait\s*xps/i,      film: "Agfa Portrait XPS",     tag: "复古暖调", note: "专业人像胶，肤色偏粉" }
  ];

  // ---------- 人工覆盖（想精修某支就加一行；key 用列表里显示的 LUT 名，不含扩展名） ----------
  var OVERRIDES = {
    "Portra 400 ++": "复古暖调",
    "Portra 160 NC-": "清透日系",
    "400h+1 Night": "暗调浓郁",
    "TRI-X+3+": "黑白银盐",
    "VSCO M6 Fade": "褪色胶片",
    "Crisp_Warm": "复古暖调"
  };

  function norm(s) { return String(s || "").replace(/\s+/g, " ").trim(); }

  function styleFor(name, brand) {
    var n = norm(name);
    var film = "", note = "";
    // 先认「真实胶片身份证」（只补标签/说明，不改算法）
    for (var f = 0; f < FILMS.length; f++) {
      if (FILMS[f].re.test(n)) { film = FILMS[f].film; note = FILMS[f].note; break; }
    }
    // tag 优先级：人工覆盖 > 胶片身份证 > 关键词规则 > 品牌兜底
    var tag = OVERRIDES[n];
    if (!tag && film) { tag = FILMS[f].tag; }
    if (!tag) {
      for (var i = 0; i < RULES.length; i++) {
        if (RULES[i].re.test(n)) { tag = RULES[i].tags[0]; break; }
      }
    }
    if (!tag) { tag = BRAND_FALLBACK[brand] || DEFAULT_STYLE; }
    var s = STYLES[tag] || STYLES[DEFAULT_STYLE];
    var m = STYLE_META[tag] || STYLE_META[DEFAULT_STYLE];
    return {
      tag: tag, film: film, note: note, desc: s.desc, scene: s.scene, colors: s.colors,
      // 客观特征：卡片小字 + 特征筛选都靠这几个字段
      tone: m.tone, contrast: m.contrast, sat: m.sat, fams: m.fams,
      traits: m.tone + " · " + m.contrast + "反差",
      scenes: sceneForName(n, tag)
    };
  }

  function sceneForName(n, tag) {
    for (var i = 0; i < SCENE_OVERRIDES.length; i++) {
      if (SCENE_OVERRIDES[i].re.test(n)) { return SCENE_OVERRIDES[i].scenes; }
    }
    return STYLE_SCENES[tag] || [];
  }

  function famList() { return FAMS.slice(0); }
  function sceneList() { return SCENES.slice(0); }

  function tagList() {
    var out = [];
    for (var k in STYLES) { if (STYLES.hasOwnProperty(k)) { out.push(k); } }
    return out;
  }

  function css(colors) {
    return "linear-gradient(135deg," + colors[0] + " 0%," + colors[1] + " 100%)";
  }

  return { styleFor: styleFor, tagList: tagList, famList: famList, sceneList: sceneList, css: css, styles: STYLES, meta: STYLE_META, scenes: STYLE_SCENES };
})();
