/*
 * 胶片模拟 —— CEP 面板的宿主脚本（ExtendScript, 运行在 Photoshop 内部）
 *
 * 面板通过 CSInterface.evalScript 调用：
 *   flListLuts()                  -> JSON 字符串，LUT 清单
 *   flApply(optsJson)             -> JSON 字符串，执行结果
 *   flSelfTest()                  -> JSON 字符串，自检（新建测试文档跑完整条链路）
 *
 * 设计原则：
 *   1. 全部非破坏：所有效果落在「胶片模拟 · 片名」图层组里，随时可关。
 *   2. Color Lookup 走 ActionManager（ExtendScript 的 LayerKind 里没有 ColorLookup）。
 *   3. 颗粒用 Add Noise + 50% 灰 + Overlay，不用逐像素 JS（太慢）。
 *   4. 光晕在线性感觉上做：模糊高光副本 + 曲线压暗中间调 + 橙色叠色 + 线性光混合。
 */

// ---------------------------------------------------------------- 常量
var LUT_DIR = "D:\\Adobe 2024\\Adobe Photoshop 2026\\Presets\\3DLUTs";
var GROUP_PREFIX = "胶片模拟";
// ★ 插件生成的层统一加一个「零宽空格」前缀：面板里看起来还是「颗粒」「暗角」，
//   但脚本能靠 charCodeAt(0)===8203 认出是自己人，清理时不会误删用户的同名图层。
var MARK = "\u200B";
function flMark(layer, displayName) {
    layer.name = MARK + displayName;
    return layer;
}
function flIsMine(layer) {
    return layer.name.charCodeAt(0) === 8203;
}

// ---------------------------------------------------------------- 小工具
function esc(s) {
    s = String(s);
    s = s.replace(/\\/g, "\\\\").replace(/"/g, "\\\"").replace(/\r/g, "\\r").replace(/\n/g, "\\n");
    return s;
}
function jstr(s) { return "\"" + esc(s) + "\""; }
function jnum(n) { return String(Math.round(Number(n) * 1000) / 1000); }
function jbool(b) { return b ? "true" : "false"; }
function jarr(a) {
    var out = [], i;
    for (i = 0; i < a.length; i++) { out.push(a[i]); }
    return "[" + out.join(",") + "]";
}
function jfail(msg) { return "{\"ok\":false,\"msg\":" + jstr(msg) + "}"; }
function jok(extra) { return "{\"ok\":true" + (extra ? "," + extra : "") + "}"; }

function hasDoc() { return app.documents.length > 0; }
function doc() { return app.activeDocument; }
// ★ 不能假设每张图都有「背景」层：PNG/JPG 打开时常是普通层「图层 1」，
//   取 backgroundLayer 会报「没有这种元素」。统一取最底下那一层。
function flBase() {
    var ls = doc().layers;
    return ls[ls.length - 1];
}

// ---------------------------------------------------------------- LUT 清单
function flBrandOf(name) {
    var s = name.toLowerCase();
    if (s.indexOf("portra") >= 0 || s.indexOf("kodak") >= 0 || s.indexOf("ektachrome") >= 0 ||
        s.indexOf("tri-x") >= 0 || s.indexOf("trix") >= 0 || s.indexOf("ektar") >= 0) { return "Kodak"; }
    if (s.indexOf("fuji") >= 0 || s.indexOf("provia") >= 0 || s.indexOf("superia") >= 0 ||
        s.indexOf("400h") >= 0 || s.indexOf("800z") >= 0 || s.indexOf("velvia") >= 0) { return "Fuji"; }
    if (s.indexOf("agfa") >= 0 || s.indexOf("optima") >= 0 || s.indexOf("rsx") >= 0) { return "Agfa"; }
    if (s.indexOf("ilford") >= 0 || s.indexOf("hp5") >= 0 || s.indexOf("delta") >= 0 ||
        s.indexOf("panf") >= 0 || s.indexOf("fp4") >= 0) { return "Ilford"; }
    if (s.indexOf("vsco") >= 0) { return "VSCO"; }
    if (s.indexOf("polaroid") >= 0) { return "Polaroid"; }
    return "其他";
}

function flListLuts() {
    var f = new Folder(LUT_DIR);
    if (!f.exists) { return jfail("LUT 目录不存在: " + LUT_DIR); }
    var all = f.getFiles();
    var items = [], i, name, base, ext;
    for (i = 0; i < all.length; i++) {
        if (!(all[i] instanceof File)) { continue; }
        name = all[i].name;
        ext = name.substring(name.lastIndexOf(".")).toLowerCase();
        if (ext !== ".3dl" && ext !== ".cube" && ext !== ".look") { continue; }
        base = name.substring(0, name.lastIndexOf("."));
        items.push("{\"name\":" + jstr(base) +
                   ",\"brand\":" + jstr(flBrandOf(base)) +
                   ",\"path\":" + jstr(all[i].fsName) + ",\"ext\":" + jstr(ext) + "}");
    }
    return "{\"ok\":true,\"count\":" + items.length + ",\"items\":[" + items.join(",") + "]}";
}

// ---------------------------------------------------------------- 图层组
function flFindGroup(name) {
    var i, l;
    for (i = 0; i < doc().layerSets.length; i++) {
        if (doc().layerSets[i].name === name) { return doc().layerSets[i]; }
    }
    return null;
}
function flGroup(name) {
    var g = flFindGroup(name);
    if (g) { g.remove(); }
    g = doc().layerSets.add();
    g.name = name;
    return g;
}

// ---------------------------------------------------------------- Color Lookup
// ★ 2026-11-25 实测：`make adjustmentLayer` 里直接塞 LUT3DFileName 只会建出一个「空的」
//   Color Lookup 层（kind 对、表为空、图像一个像素都不变）。必须两步走：
//   ① make 一个空 colorLookup；② 用 `setd` 把 3D LUT 的「文件内容 + 格式」写进去。
function flAddColorLookup(path) {
    var f = new File(String(path));
    if (!f.exists) { throw new Error("LUT 不存在: " + path); }
    var fsName = f.fsName;

    // ① 空层
    var makeDesc = new ActionDescriptor();
    var ref = new ActionReference();
    ref.putClass(stringIDToTypeID("adjustmentLayer"));
    makeDesc.putReference(stringIDToTypeID("null"), ref);
    var using = new ActionDescriptor();
    using.putClass(stringIDToTypeID("type"), stringIDToTypeID("colorLookup"));
    makeDesc.putObject(stringIDToTypeID("using"), stringIDToTypeID("adjustmentLayer"), using);
    executeAction(stringIDToTypeID("make"), makeDesc, DialogModes.NO);
    var layer = doc().activeLayer;

    // ② 灌表
    var raw = "";
    try {
        f.encoding = "BINARY";
        f.open("r");
        raw = f.read();
        f.close();
    } catch (e) {
        throw new Error("LUT 读取失败: " + e.message);
    }
    var ext = fsName.toLowerCase();
    var fmt = ext.lastIndexOf(".cube") === ext.length - 5 ? "LUTFormatCUBE"
            : (ext.lastIndexOf(".look") === ext.length - 5 ? "LUTFormatLOOK" : "LUTFormat3DL");

    var setDesc = new ActionDescriptor();
    var ref2 = new ActionReference();
    ref2.putEnumerated(charIDToTypeID("AdjL"), charIDToTypeID("Ordn"), charIDToTypeID("Trgt"));
    setDesc.putReference(charIDToTypeID("null"), ref2);
    var to = new ActionDescriptor();
    to.putEnumerated(stringIDToTypeID("lookupType"), stringIDToTypeID("colorLookupType"), stringIDToTypeID("3DLUT"));
    to.putString(charIDToTypeID("Nm  "), fsName);
    to.putEnumerated(stringIDToTypeID("LUTFormat"), stringIDToTypeID("LUTFormatType"), stringIDToTypeID(fmt));
    to.putData(stringIDToTypeID("LUT3DFileData"), raw);
    to.putString(stringIDToTypeID("LUT3DFileName"), fsName);
    setDesc.putObject(charIDToTypeID("T   "), stringIDToTypeID("colorLookup"), to);
    executeAction(charIDToTypeID("setd"), setDesc, DialogModes.NO);
    return layer;
}

// ---------------------------------------------------------------- 曲线（调整层）
// ★ PS 27 实测教训：`layer.kind = LayerKind.CURVES` 会报「您只能将图层的类型更改为文本或正常」，
//   新建的普通图层改不了 kind。调整层只能用 ActionManager 的 make adjustmentLayer 建。
function flAddCurves(points, name, clip) {
    var desc = new ActionDescriptor();
    var ref = new ActionReference();
    ref.putClass(stringIDToTypeID("adjustmentLayer"));
    desc.putReference(stringIDToTypeID("null"), ref);
    var using = new ActionDescriptor();
    using.putString(stringIDToTypeID("name"), name || "曲线");
    var typeD = new ActionDescriptor();
    typeD.putEnumerated(stringIDToTypeID("presetKind"),
                        stringIDToTypeID("presetKindType"),
                        stringIDToTypeID("presetKindDefault"));
    using.putObject(stringIDToTypeID("type"), stringIDToTypeID("curves"), typeD);
    desc.putObject(stringIDToTypeID("using"), stringIDToTypeID("adjustmentLayer"), using);
    executeAction(stringIDToTypeID("make"), desc, DialogModes.NO);

    var l = doc().activeLayer;
    // ★ 2026-11-25 实测：PS 27 里 `layer.curves = pts` 只是把点记下来，画面一点没变
    //   （读回 .curves 有 3 个点、flatten 后像素还是原值）。必须走 AM 的 setd 才真的生效。
    flSetCurves(l, points);
    if (clip) { l.grouped = true; }
    return l;
}

// 用 ActionManager 真正写入曲线点（layer.curves 在 27.4 里不生效）
function flSetCurves(layer, points) {
    flSetCurvesCh([{ id: "Cmps", pts: points }]);
}
// ★ 2026-11-26 实测：PS 27.4 的曲线 AM 一次最多认 14 个控制点。3D LUT 灰阶拟合会给到 40+ 点，
//   直接 setd 报「非法参数」并让整条应用链中断（组里缺曲线层、面板报「执行失败」）。
//   所有曲线写入统一在这里降采样：末点锚在原始最后一点的 x（不硬写 255）、x 严格递增。
function flDecPts(pts, maxN) {
    var n = pts.length, out = [], i, k, p, lastX = -1, step, lastOrigX, cap;
    lastOrigX = Number(pts[n - 1][0]);
    if (n <= maxN) {
        for (i = 0; i < n; i++) { out.push([Number(pts[i][0]), Number(pts[i][1])]); }
        return out;
    }
    step = (n - 1) / (maxN - 1);
    for (i = 0; i < maxN; i++) {
        k = Math.round(i * step);
        if (k > n - 1) { k = n - 1; }
        p = [Number(pts[k][0]), Number(pts[k][1])];
        // 末点用原始末点 x 作为锚；中间每点上限 = 末点x - 剩余点数，保证后面还有位置、绝不重复 x
        cap = (i === maxN - 1) ? lastOrigX : (lastOrigX - (maxN - 1 - i));
        if (p[0] > cap) { p[0] = cap; }
        if (p[0] <= lastX) { p[0] = lastX + 1; }
        lastX = p[0];
        out.push(p);
    }
    return out;
}
// 多通道曲线（Rd/Grn/Bl）：用于 3D LUT 的曲线近似
function flSetCurvesCh(channels) {
    var ref = new ActionReference();
    ref.putEnumerated(charIDToTypeID("AdjL"), charIDToTypeID("Ordn"), charIDToTypeID("Trgt"));
    var desc = new ActionDescriptor();
    desc.putReference(charIDToTypeID("null"), ref);
    var c = new ActionDescriptor();
    c.putEnumerated(stringIDToTypeID("presetKind"), stringIDToTypeID("presetKindType"), stringIDToTypeID("presetKindCustom"));
    var adjList = new ActionList();
    for (var k = 0; k < channels.length; k++) {
        var chan = new ActionDescriptor();
        var chRef = new ActionReference();
        chRef.putEnumerated(charIDToTypeID("Chnl"), charIDToTypeID("Chnl"), charIDToTypeID(channels[k].id));
        chan.putReference(charIDToTypeID("Chnl"), chRef);
        var ptList = new ActionList();
        var pts = flDecPts(channels[k].pts, 14), i;
        for (i = 0; i < pts.length; i++) {
            var pt = new ActionDescriptor();
            pt.putDouble(charIDToTypeID("Hrzn"), Number(pts[i][0]));
            pt.putDouble(charIDToTypeID("Vrtc"), Number(pts[i][1]));
            ptList.putObject(charIDToTypeID("Pnt "), pt);
        }
        chan.putList(charIDToTypeID("Crv "), ptList);
        adjList.putObject(charIDToTypeID("CrvA"), chan);
    }
    c.putList(charIDToTypeID("Adjs"), adjList);
    desc.putObject(charIDToTypeID("T   "), charIDToTypeID("Crvs"), c);
    try {
        executeAction(charIDToTypeID("setd"), desc, DialogModes.NO);
    } catch (eD) {
        var dump = [];
        for (var q = 0; q < channels.length; q++) {
            dump.push(channels[q].id + "×" + (channels[q].pts ? channels[q].pts.length : 0) + "点");
        }
        throw new Error("曲线写入失败（" + dump.join("; ") + "）：" + eD.message);
    }
}

// ---------------------------------------------------------------- 混色模式的兜底写法
// ★ ExtendScript 的 BlendMode 枚举在 PS 27 里缺 COLOR（「颜色」混合），只能走 ActionManager。
//   实测 "BlnM"/"color" 可用，比 HUE 更接近真实染色：保留底层的明暗，只换色相与饱和。
function flSetBlend(layer, blendString) {
    var d = new ActionDescriptor();
    var r = new ActionReference();
    r.putEnumerated(charIDToTypeID("Lyr "), charIDToTypeID("Ordn"), charIDToTypeID("Trgt"));
    d.putReference(charIDToTypeID("null"), r);
    d.putEnumerated(charIDToTypeID("Md  "), charIDToTypeID("BlnM"), stringIDToTypeID(blendString));
    executeAction(charIDToTypeID("set"), d, DialogModes.NO);
}

// ---------------------------------------------------------------- 颗粒
// ★ 关键：噪点必须按「画幅比例」生成，不然 12000px 的图上一格 1px 噪点在 Fit 视图里根本看不见。
//   做法：造一张 tile×tile 的临时文档 → 加噪 → 复制进目标文档 → 放大到画布尺寸，
//   每一粒噪点正好等于 cell 像素（cell 随长边缩放）。
// v2.8：真实胶片颗粒是「暗部粗、亮部细」。PS 里做不出像素级亮度遮罩（没有图层蒙版 API），
//   改用两层叠加的等效做法：
//   1) 主颗粒：50% 灰噪点 + OVERLAY，负责中间调的细颗粒；
//   2) 暗部颗粒：深灰(26)噪点 + SCREEN，只抬暗部（240 的亮部 screen 只加 2 级，几乎不可见），
//      于是暗部颗粒明显、高光干净。
function flNoiseLayer(target, tag, fillGray, amount, mono) {
    var w = target.width.value, h = target.height.value;
    var longEdge = Math.max(w, h);
    var cell = Math.max(1.2, longEdge * 0.00025);           // 12000px → 3px 一粒
    var tile = Math.round(longEdge / cell);
    if (tile < 64) { tile = 64; }
    if (tile > 3000) { tile = 3000; }                        // 性能闸门

    var tmp = app.documents.add(UnitValue(tile, "px"), UnitValue(tile, "px"), 72,
                                "FilmLabNoise", NewDocumentMode.RGB, DocumentFill.TRANSPARENT);
    var nl = tmp.artLayers.add();
    nl.name = tag;
    tmp.activeLayer = nl;
    var c = new SolidColor();
    c.rgb.red = fillGray; c.rgb.green = fillGray; c.rgb.blue = fillGray;
    tmp.selection.selectAll();
    tmp.selection.fill(c);
    tmp.selection.deselect();
    nl.applyAddNoise(Number(amount) * 0.6, NoiseDistribution.GAUSSIAN, !!mono);

    nl.duplicate(target, ElementPlacement.INSIDE);
    tmp.close(SaveOptions.DONOTSAVECHANGES);

    // ★ 只按名字在顶层图层里找（target.layers[0] 可能拿到整个组）
    var g = null, i;
    for (i = 0; i < target.artLayers.length; i++) {
        if (target.artLayers[i].name === tag) { g = target.artLayers[i]; break; }
    }
    if (!g) { g = target.artLayers[0]; }

    var sc = (longEdge / tile) * 100; g.resize(sc, sc, AnchorPosition.MIDDLECENTER);
    var bw = Math.round(g.bounds[2].as("px") - g.bounds[0].as("px"));
    var bh = Math.round(g.bounds[3].as("px") - g.bounds[1].as("px"));
    if (bw < w || bh < h) { var sc2 = Math.max(w / bw, h / bh) * 100; g.resize(sc2, sc2, AnchorPosition.MIDDLECENTER); }
    // ★ resize 的“居中”锚点不可靠，按实际边界挪到画布正中
    var bb = g.bounds;
    var cx = (bb[0].as("px") + bb[2].as("px")) / 2;
    var cy = (bb[1].as("px") + bb[3].as("px")) / 2;
    g.translate(UnitValue(w / 2 - cx, "px"), UnitValue(h / 2 - cy, "px"));
    return g;
}

function flGrain(amount, mono, grp) {
    var target = app.activeDocument;
    var amt = Number(amount);

    // v3.0 三段阶调颗粒（更贴真实底片）：
    //   深暗部：SCREEN 提亮式噪点 → 暗部颗粒最粗（真实底片阴影银盐最易显）
    //   中间调：OVERLAY 50% 灰 → 主体颗粒，密度跟随 amt
    //   亮部：MULTIPLY 近白噪点 → 只在高光起作用，压得很轻，保留高光干净
    // ★ R8 S5：这三层叠起来实测比前端预览重 3.1 倍（真机 grain=60 时 Δstd 24 vs 预览 7.4，
    //   肉眼是彩色噪点而不是胶片颗粒）→ 三个不透明度统一乘 0.31，把回退路径拉回同一量级。
    //   判断依据：S4-D 600×600 平缓区 5×5 高通残差（24.08/22.68/24.10 vs 7.70/7.40/7.09）。
    var CAL_G = 0.31;
    var gs = flNoiseLayer(target, "flnoiseSh", 22, amt * 0.85, !!mono);
    gs.blendMode = BlendMode.SCREEN;
    gs.opacity = Math.min(100, amt * 0.42 * CAL_G);
    flMark(gs, "颗粒·暗部");

    var g = flNoiseLayer(target, "flnoise", 128, amt, !!mono);
    g.blendMode = BlendMode.OVERLAY;
    g.opacity = Math.min(100, amt * 0.95 * CAL_G);
    flMark(g, "颗粒");

    var gh = flNoiseLayer(target, "flnoiseHi", 238, amt * 0.55, !!mono);
    gh.blendMode = BlendMode.MULTIPLY;
    gh.opacity = Math.min(100, amt * 0.16 * CAL_G);
    flMark(gh, "颗粒·亮部");

    if (grp) {
        gh.move(grp, ElementPlacement.INSIDE);
        g.move(grp, ElementPlacement.INSIDE);
        gs.move(grp, ElementPlacement.INSIDE);
        // 剪切曲线：主颗粒两端更克制（暗部不糊、高光不脏）
        var gc = flAddCurves([[0, 0], [28, 25], [64, 60], [128, 128],
                              [192, 216], [236, 241], [255, 250]], "颗粒·明暗", false);
        gc.move(grp, ElementPlacement.INSIDE);
        gc.grouped = true;
        flMark(gc, "颗粒·明暗");
    }
    return 3;
}

// ---------------------------------------------------------------- 光晕 halation
// 参考 hertze/Halation（PS 脚本插件）与 mossein/iphone-to-film 的做法：
//   取高光 → 模糊 → **相加**叠回；暖色来自「红通道穿透最深」的物理特性，不是盖一层橙色。
// PS 里没有着色器，用三步等价：复制底图 / 曲线压掉其余 → 模糊 → 线性减淡；
// 再用「颜色」混合的纯色层把光晕统一成红橙（颜色混合保留明暗，只换色相）。
function flHalation(grp, strength, tintRGB, radius, knee, lutMap, gain) {
    var w = doc().width.value, h = doc().height.value;
    // 半径按画幅比例：面板给 0–100，按长边的 0–0.8% 换算（12000px 图对应 0–96px）
    var pct = Number(radius);
    var r = (pct > 0 ? pct : 32) / 100 * Math.max(w, h) * 0.0045;
    if (r < 2) { r = 2; }

    // ★ 高光起点用「合成后直方图的 95 分位」而不是写死 190：
    //   LUT 把高光压暗时 knee 会自动下移，光晕不会凭空消失；亮场景也不会把整幅当高光。
    var k = Number(knee);
    if (!(k > 0)) { k = 190; }
    if (k > 246) { k = 246; }
    if (k < 120) { k = 120; }
    // ★ 2026-11-25 实测：5 点陡曲线在 PS 27.4 里会被样条过冲毁掉（knee=246 时 128 灰直接变 255，整幅泛白）。
    //   改成 3 点直线：knee 以下全压 0、knee→255 线性抬到白，实测 k 取 220/240/246 都不炸。
    var pts = [[0, 0], [k, 0], [255, 255]];

    // ★ 高光从「调色前」的绝对亮度里提（浊光散射取决于场景实际亮度），
    //   再由 gain（调色后高光亮度比）决定光晕该有多亮 —— 见 flApply 第 3 步。
    // 1) 高光提取：复制底图，用自适应曲线把中暗调压死，只留真正的高光
    var glow = flBase().duplicate();
    flMark(glow, "光晕·源");
    glow.move(grp, ElementPlacement.INSIDE);
    glow.adjustCurves(pts);

    // 2) 扩散：半径按画幅算，12000px 的图用 30px 是看不见的
    glow.applyGaussianBlur(r);

    // 3) 叠回：线性减淡（相加）
    glow.blendMode = BlendMode.LINEARDODGE;
    // ★ 强度随「调色后的高光绝对亮度」走：夜调 LUT 把高光压到很暗时，光晕不该比原图还亮；
    //   但线性减淡叠加保证它永远存在（不会像正片叠底那样被压没）。
    var g = Number(gain);
    if (!(g > 0)) { g = 1; }
    if (g > 1) { g = 1; }
    if (g < 0.25) { g = 0.25; }
    glow.opacity = Math.min(92, Number(strength) * g);

    // 4) 色相：纯色层 + 剪切 + 正片叠底（PS 27.4 设不了「颜色」混合，见 README 第 6 节）
    var t = doc().artLayers.add();
    flMark(t, "光晕·色相");
    var col = new SolidColor();
    col.rgb.red = tintRGB[0]; col.rgb.green = tintRGB[1]; col.rgb.blue = tintRGB[2];
    doc().selection.selectAll();
    doc().selection.fill(col);
    doc().selection.deselect();
    t.move(grp, ElementPlacement.INSIDE);
    t.grouped = true;          // 剪切到「光晕·源」
    t.blendMode = BlendMode.MULTIPLY;
    t.opacity = 100;
    return 2;
}

// ExtendScript 的 Selection 没有 selectEllipse，用多边形逼近椭圆
function flEllipsePoints(cx, cy, rx, ry, n) {
    var pts = [], i, a;
    for (i = 0; i < n; i++) {
        a = 2 * Math.PI * i / n;
        pts.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
    }
    return pts;
}

// ---------------------------------------------------------------- 暗角
// ★ 修 2026-11-25 的 bug：原来是「填黑 → 反选 → 清除」，结果清掉了四角、留下中间一个黑圆。
//   正确做法：先铺黑，再把椭圆选区里填成白色，中间不动、四角压暗，羽化来自选区本身。
// R5：暗角几何（椭圆中心 / 半径 / 羽化 / 圆度）——暗角与烧边共用同一套参数，保证严丝合缝
function flVigGeo(radius, featherPct, centerY, centerX, round) {
    var w = doc().width.value, h = doc().height.value;
    var r = Number(radius);   if (!(r > 0)) { r = 0.46; }
    if (r < 0.28) { r = 0.28; } if (r > 0.62) { r = 0.62; }
    var fp = Number(featherPct); if (!(fp > 0)) { fp = 0.18; }
    if (fp < 0.04) { fp = 0.04; } if (fp > 0.36) { fp = 0.36; }
    var cy = Number(centerY); if (!(cy > 0)) { cy = 0.5; }
    if (cy < 0.3) { cy = 0.3; } if (cy > 0.7) { cy = 0.7; }
    var cx = Number(centerX); if (!(cx > 0)) { cx = 0.5; }
    if (cx < 0.3) { cx = 0.3; } if (cx > 0.7) { cx = 0.7; }
    var rnd = Number(round); if (!(rnd > 0)) { rnd = 0; }
    if (rnd > 100) { rnd = 100; }
    var k = rnd / 100;
    var ryPx = h * r * (1 - k) + w * r * k;      // 圆度 100 = 正圆（半径按长边）
    var feather = Math.min(w, h) * fp;
    return { x: w * cx, y: h * cy, rx: w * r, ry: ryPx, feather: feather,
             pts: flEllipsePoints(w * cx, h * cy, w * r, ryPx, 96) };
}

// R5：暗房烧边（四角烧，中心不动）
function flVigBurn(radius, featherPct, centerY, centerX, round) {
    var l = doc().artLayers.add();
    flMark(l, "暗房烧边");
    doc().activeLayer = l;

    var mid = new SolidColor();
    mid.rgb.red = 128; mid.rgb.green = 128; mid.rgb.blue = 128;
    doc().selection.selectAll();
    doc().selection.fill(mid);

    var g = flVigGeo(radius, featherPct, centerY, centerX, round);
    doc().selection.select(g.pts, SelectionType.REPLACE, g.feather, true);
    doc().selection.invert();
    var burn = new SolidColor();
    burn.rgb.red = 24; burn.rgb.green = 24; burn.rgb.blue = 24;
    doc().selection.fill(burn);
    doc().selection.deselect();

    try { l.blendMode = BlendMode.SOFTLIGHT; } catch (e1) { flSetBlend(l, "softLight"); }
    l.opacity = 35;
    return l;
}

function flVignette(amount, radius, featherPct, centerY, centerX, round) {
    var l = doc().artLayers.add();
    flMark(l, "暗角");
    doc().activeLayer = l;
    var black = new SolidColor();
    black.rgb.red = 0; black.rgb.green = 0; black.rgb.blue = 0;
    doc().selection.selectAll();
    doc().selection.fill(black);

    var white = new SolidColor();
    white.rgb.red = 255; white.rgb.green = 255; white.rgb.blue = 255;

    var w = doc().width.value, h = doc().height.value;
    // 可调：半径（0.30–0.60 占画幅比例）、羽化（0.05–0.35 短边）、中心纵向位置（0–1）
    var r = Number(radius);   if (!(r > 0)) { r = 0.46; }
    if (r < 0.28) { r = 0.28; } if (r > 0.62) { r = 0.62; }
    var fp = Number(featherPct); if (!(fp > 0)) { fp = 0.18; }
    if (fp < 0.04) { fp = 0.04; } if (fp > 0.36) { fp = 0.36; }
    var cy = Number(centerY); if (!(cy > 0)) { cy = 0.5; }
    if (cy < 0.3) { cy = 0.3; } if (cy > 0.7) { cy = 0.7; }
    var cx = Number(centerX); if (!(cx > 0)) { cx = 0.5; }
    if (cx < 0.3) { cx = 0.3; } if (cx > 0.7) { cx = 0.7; }

    var g = flVigGeo(radius, featherPct, centerY, centerX, round);
    doc().selection.select(g.pts, SelectionType.REPLACE, g.feather, true);
    doc().selection.fill(white);
    doc().selection.deselect();

    l.blendMode = BlendMode.MULTIPLY;
    l.opacity = Number(amount);
    return l;
}

// ---------------------------------------------------------------- 基础影调（色温 / 色调 / 曝光 / 阴影高光）
// 全部是曲线调整层：不依赖 BlendMode、不改像素、可放进同一个胶片组
function flCurve9(fn) {
    var pts = [], i;
    for (i = 0; i <= 255; i += 32) {
        var v = fn(i);
        pts.push([i, v < 0 ? 0 : (v > 255 ? 255 : Math.round(v))]);
    }
    if (pts[pts.length - 1][0] !== 255) { pts.push([255, 255]); }
    return pts;
}

// R1：白平衡改成锚定黑/白的乘性弧形 —— 纯黑(0)永远 0，纯白(255)永远 255，
//   只有中间调按 sin(pi*v/255) 的权重偏色（旧版线性加减会把纯黑抬成 (18,0,0) 死红）
function flWhiteBalance(grp, temp, tint) {
    var t = Number(temp) || 0, ti = Number(tint) || 0;
    if (!t && !ti) { return null; }
    var l = flAddCurves([[0, 0], [255, 255]], "白平衡", false);
    flMark(l, "白平衡");
    var aR = t * 0.0022 + ti * 0.0012, aG = -ti * 0.0018, aB = -t * 0.0022 + ti * 0.0012;
    flSetCurvesCh([
        { id: "Rd  ", pts: flCurve9(function (v) { return v * (1 + aR * Math.sin(Math.PI * v / 255)); }) },
        { id: "Grn ", pts: flCurve9(function (v) { return v * (1 + aG * Math.sin(Math.PI * v / 255)); }) },
        { id: "Bl  ", pts: flCurve9(function (v) { return v * (1 + aB * Math.sin(Math.PI * v / 255)); }) }
    ]);
    l.move(grp, ElementPlacement.INSIDE);
    return l;
}

function flExposureCurve(grp, ev) {
    var e = Number(ev) || 0;
    if (!e) { return null; }
    var g = Math.pow(2, e);
    var l = flAddCurves(flCurve9(function (v) { return v * g; }), "曝光", false);
    flMark(l, "曝光");
    l.move(grp, ElementPlacement.INSIDE);
    return l;
}

// v2.8：阴影恢复 / 高光恢复拆成两条独立曲线层，回 PS 能单独开关、单独调不透明度
function flShadowLift(grp, shadow) {
    var s = Number(shadow) || 0;
    if (!(s > 0)) { return null; }
    var lift = s * 0.22;                 // 最多 22 级
    var l = flAddCurves([
        [0, Math.round(lift)],
        [32, Math.round(32 + lift * 0.55)],
        [96, Math.round(96 + lift * 0.22)],
        [160, Math.round(160 + lift * 0.06)],
        [255, 255]
    ], "阴影恢复", false);
    flMark(l, "阴影恢复");
    l.move(grp, ElementPlacement.INSIDE);
    return l;
}

function flHighlightRoll(grp, highlight) {
    var h = Number(highlight) || 0;
    if (!(h > 0)) { return null; }
    var l = flAddCurves([
        [0, 0],
        [128, 128],
        [176, Math.round(176 - h * 0.18)],
        [210, Math.round(210 - h * 0.6)],
        [255, Math.round(255 - h * 1.1)]
    ], "高光恢复", false);
    flMark(l, "高光恢复");
    l.move(grp, ElementPlacement.INSIDE);
    return l;
}

// 暗部褪色（哑光空气感）：抬黑位，同时轻收白点，像老镜头
// ★ R8 S2.4：趾部底灰（与 fl_grade.toeChan 同一公式）——趾部曲线只动最暗端，三通道不等
function flToeCurve(grp, amt, tint) {
    var a = Number(amt) || 0;
    if (a <= 0) { return null; }
    var tb = Number(tint) || 0;
    var K = tb >= 0 ? [0.84, 0.60, 0.36] : [0.24, 0.56, 1.00];
    var l = flAddCurves([[0, 0], [255, 255]], "趾部底灰", false);
    flMark(l, "趾部底灰");
    function pts(ch) {
        // ★ 控制点固定 12 个（0/8/16/24/32/40/48/56/64/96/160/255）：
        //   原来步长 16 到 255 是 17 点，超过 AM 单次 14 点上限会被 flDecPts 抽稀，暗端反被抽掉
        var X = [0, 8, 16, 24, 32, 40, 48, 56, 64, 96, 160, 255], out = [], i2;
        for (i2 = 0; i2 < X.length; i2++) {
            var v = X[i2];
            var t = 1 - Math.min(1, v / 56);
            var d = (a / 100) * 10.5 * t * t * K[ch];
            out.push([v, Math.min(255, Math.round(v + d))]);
        }
        return out;
    }
    try {
        flSetCurvesCh([{ id: "Rd  ", pts: pts(0) }, { id: "Grn ", pts: pts(1) }, { id: "Bl  ", pts: pts(2) }]);
    } catch (e1) { }
    l.move(grp, ElementPlacement.INSIDE);
    return l;
}

// ★ R8 S2.1：高光退彩（多层路径近似层）——用 Selective Color 的 Whites 区间压黄/品/青。
//   PS 27.4 没有像素级亮度蒙版 API，这里只做「白点去彩」，失败就静默跳过（不影响整次套用）。
function flHiDesat(grp, amt) {
    var a = Number(amt) || 0;
    if (a <= 0) { return null; }
    try {
        var md = new ActionDescriptor();
        var r = new ActionReference(); r.putClass(stringIDToTypeID("adjustmentLayer"));
        md.putReference(stringIDToTypeID("null"), r);
        var u = new ActionDescriptor(); u.putString(stringIDToTypeID("name"), "高光退彩");
        var t = new ActionDescriptor();
        t.putEnumerated(stringIDToTypeID("presetKind"), stringIDToTypeID("presetKindType"), stringIDToTypeID("presetKindDefault"));
        u.putObject(stringIDToTypeID("type"), stringIDToTypeID("selectiveColor"), t);
        md.putObject(stringIDToTypeID("using"), stringIDToTypeID("adjustmentLayer"), u);
        executeAction(stringIDToTypeID("make"), md, DialogModes.NO);
        var l = doc().activeLayer;
        var sd = new ActionDescriptor();
        var ar = new ActionReference();
        ar.putEnumerated(charIDToTypeID("AdjL"), charIDToTypeID("Ordn"), charIDToTypeID("Trgt"));
        sd.putReference(charIDToTypeID("null"), ar);
        var sc = new ActionDescriptor();
        sc.putEnumerated(stringIDToTypeID("presetKind"), stringIDToTypeID("presetKindType"), stringIDToTypeID("presetKindCustom"));
        // ★ 2026-11-26 真机实测：这里不能放 colorCorrection 布尔（会和下面的 colorCorrection* 列表键打架，setd 直接报「常规 PS 错误」）
        var list = new ActionList();
        var cw = new ActionDescriptor();
        cw.putEnumerated(stringIDToTypeID("colors"), stringIDToTypeID("colors"), stringIDToTypeID("whites"));
        var v4 = new ActionList();
        // 值必须是整数（putDouble 会让 setd 报错）；C/M/Y/K 四项依次
        v4.putInteger(Math.round(-a * 0.85));
        v4.putInteger(Math.round(-a * 0.55));
        v4.putInteger(Math.round(-a * 0.85));
        v4.putInteger(0);
        cw.putList(stringIDToTypeID("values"), v4);
        // ★ 列表里每一项的键是 "colorCorrection"（不是 "colorCorrectionModel"）
        list.putObject(stringIDToTypeID("colorCorrection"), cw);
        sc.putList(stringIDToTypeID("colorCorrectionModel"), list);
        // ★ 键必须是 4 字符 "T   "（T + 3 空格）；写成 "T "（2 字符）会直接抛错 → 掉 catch → 空层留在组外
        sd.putObject(charIDToTypeID("T   "), stringIDToTypeID("selectiveColor"), sc);
        executeAction(charIDToTypeID("setd"), sd, DialogModes.NO);
        flMark(l, "高光退彩");
        l.move(grp, ElementPlacement.INSIDE);
        return l;
    } catch (e2) {
        // setd 失败时把新建出来的空层收掉，别留一个没参数、没入组的「高光退彩」
        try {
            var badL = doc().activeLayer;
            if (badL && badL.name === "高光退彩") { badL.remove(); }
        } catch (e3) { }
        return null;
    }
}

function flFadeCurve(grp, fade) {
    var f = Number(fade) || 0;
    if (f <= 0) { return null; }
    var amt = f * 0.32;                  // 最多 +32 级
    var l = flAddCurves([
        [0, Math.round(amt)],
        [64, Math.round(64 + amt * 0.72)],
        [160, Math.round(160 + amt * 0.22)],
        [255, Math.round(255 - amt * 0.35)]
    ], "褪色", false);
    flMark(l, "褪色");
    l.move(grp, ElementPlacement.INSIDE);
    return l;
}

// ---------------------------------------------------------------- 漏光（Light Leak）
// v2.8：不再是单个光斑。按角度排出三层光斑（主光 + 两个副光），叠在同一透明层上，
//   核心亮、边缘暗，滤色后不会糊成一整片死白。
//   做法：透明层 → 三个椭圆选区（大羽化）→ 分别填亮暗不同的同色系 → 滤色叠回，强度=不透明度
function flLightLeak(grp, strength, rgb, px, py, radiusPct, angle) {
    var s = Number(strength) || 0;
    if (s <= 0) { return null; }
    var w = doc().width.value, h = doc().height.value;
    var l = doc().artLayers.add();
    flMark(l, "漏光");
    doc().activeLayer = l;
    var cx = w * (Number(px) || 0.82), cy = h * (Number(py) || 0.28);
    var r = Math.max(w, h) * (Number(radiusPct) || 0.55);
    var ang = (Number(angle) || 0) * Math.PI / 180;
    var ux = Math.cos(ang), uy = Math.sin(ang);
    var feather = Math.min(w, h) * 0.14;

    // 主光斑 + 沿角度方向的两个副光斑（偏移、半径、亮度系数）
    var blobs = [
        [0, 0, 1.00, 1.00],
        [r * 0.55, r * 0.18, 0.62, 0.62],
        [-r * 0.42, -r * 0.12, 0.48, 0.45]
    ];
    var i;
    for (i = 0; i < blobs.length; i++) {
        var bx = cx + ux * blobs[i][0] - uy * blobs[i][1];
        var by = cy + uy * blobs[i][0] + ux * blobs[i][1];
        var br = r * blobs[i][2];
        var k = blobs[i][3];
        var col = new SolidColor();
        col.rgb.red = Math.min(255, rgb[0] * k + 255 * (1 - k) * 0.25);
        col.rgb.green = Math.min(255, rgb[1] * k + 255 * (1 - k) * 0.25);
        col.rgb.blue = Math.min(255, rgb[2] * k + 255 * (1 - k) * 0.25);
        // v3.0：沿漏光方向拉长的椭圆（斜入光真实形态），不再是正圆一团
        var ex0 = br * (0.86 + 0.46 * Math.abs(Math.cos(ang)));
        var ey0 = br * (0.94 - 0.26 * Math.abs(Math.sin(ang)));
        var pts = [], np = 96, t2;
        for (t2 = 0; t2 < np; t2++) {
            var a2 = 2 * Math.PI * t2 / np;
            var px2 = ex0 * Math.cos(a2), py2 = ey0 * Math.sin(a2);
            pts.push([bx + px2 * ux - py2 * uy, by + px2 * uy + py2 * ux]);
        }
        doc().selection.select(pts, SelectionType.REPLACE, feather * blobs[i][2], true);
        doc().selection.fill(col);
    }
    doc().selection.deselect();
    l.blendMode = BlendMode.SCREEN;       // 滤色：只提亮不压暗，不会毁暗部
    l.opacity = s;
    l.move(grp, ElementPlacement.INSIDE);
    return l;
}

// ---------------------------------------------------------------- 亮度分布
// ★ 光晕阈值不能写死 190：LUT 把高光压暗时，190 以上几乎没有像素，光晕就"消失"了。
//   doc.histogram 是**合成后**的 256 级直方图（含 LUT / 曲线调整层的效果），
//   在这里取 95 分位当"高光起点"，LUT 无论压暗还是提亮都能自适应。
// ★ doc().histogram 只统计「像素层」的合成，不含 LUT / 曲线这类调整层（实测：挂上 LUT 后 p95 一点没变）。
//   所以要让光晕阈值反映「调色之后」的高光，就把 LUT 的对角线（灰阶响应）自己读出来：
//   ① 用它在基图直方图上算「调色后」的 95 分位；② 在光晕源副本上先压一条等效曲线再提阈值。
var _flLutCache = {};
var _flLutAxCache = {};
function flLutDiag(path) {
    if (!path) { return null; }
    var key = String(path);
    try { key = decodeURIComponent(key); } catch (e) {}
    if (_flLutCache[key]) { return _flLutCache[key]; }
    var f = new File(key);
    if (!f.exists) { return null; }
    var ext = key.toLowerCase();
    var isCube = ext.lastIndexOf(".cube") === ext.length - 5;
    if (!isCube && ext.lastIndexOf(".3dl") !== ext.length - 4) { return null; }   // .look 是二进制，跳过
    var txt = "";
    try { f.encoding = "UTF8"; f.open("r"); txt = f.read(); f.close(); } catch (e) { return null; }
    if (!txt) { return null; }
    var lines = txt.split("\n"), i, t, line, tk, size = 0, nums = [], maxV = 0, vals;
    for (i = 0; i < lines.length; i++) {
        line = lines[i];
        if (!line || line.charAt(0) === "#") { continue; }
        if (/^LUT_3D_SIZE/.test(line)) { size = parseInt(line.split(" ")[1], 10) || 0; continue; }
        if (/^[A-Za-z]/.test(line)) { continue; }
        tk = line.split(/[\s,]+/);                       // 有的 .3dl 用逗号分隔
        vals = [];
        for (t = 0; t < tk.length; t++) {
            if (!tk[t]) { continue; }
            var v = parseFloat(tk[t]);
            if (isNaN(v)) { continue; }
            vals.push(v);
        }
        if (vals.length !== 3) { continue; }             // 表头量程行（0,64,…,256）不是数据
        nums.push(vals[0]); nums.push(vals[1]); nums.push(vals[2]);
        if (vals[0] > maxV) { maxV = vals[0]; }
        if (vals[1] > maxV) { maxV = vals[1]; }
        if (vals[2] > maxV) { maxV = vals[2]; }
    }
    var total = nums.length / 3;
    var n0 = size || Math.round(Math.pow(total, 1 / 3));
    if (!n0 || Math.abs(n0 * n0 * n0 - total) > 0.001) { return null; }
    var scale = isCube ? (maxV <= 1.001 ? 255 : 1) : (maxV <= 255 ? 1 : (maxV <= 1023 ? 255 / 1023 : 255 / 65535));
    var map = [], step = n0 - 1, node, off, lum;
    for (i = 0; i < 256; i++) {
        node = Math.round(i / 255 * step);
        off = ((node * n0 + node) * n0 + node) * 3;
        lum = Math.round((nums[off] + nums[off + 1] + nums[off + 2]) / 3 * scale);
        map.push(lum < 0 ? 0 : (lum > 255 ? 255 : lum));
    }
    _flLutCache[key] = map;
    // 顺手把「灰轴」的三通道响应也记下来（(i,i,i) 处 R/G/B 各自的输出），
    // 用来把 3D LUT 近似成 R/G/B 三根曲线，见 flAddLutCurves。
    var ax = { r: [], g: [], b: [] }, ri;
    for (i = 0; i < 256; i++) {
        node = Math.round(i / 255 * step);
        ri = ((node * n0 + node) * n0 + node) * 3;
        ax.r.push(clamp255(nums[ri] * scale));
        ax.g.push(clamp255(nums[ri + 1] * scale));
        ax.b.push(clamp255(nums[ri + 2] * scale));
    }
    _flLutAxCache[key] = ax;
    return map;
}
function clamp255(v) { v = Math.round(v); return v < 0 ? 0 : (v > 255 ? 255 : v); }

// v3.0：批量取「曲线签名」用来做近似去重。
//   传进来的是换行分隔的路径串（ExtendScript 没有 JSON 解析，别传 JSON 数组）；
//   返回每支的 {p:路径, s:[81 个数], c:彩度}，前端按 81 维距离做聚类。
//   s = 灰轴三通道每 10 级采一点（26 组）+ 最高端 3 个数；c = 三通道平均分离度（越大越"有颜色"）
function flLutSigs(pathsJoined) {
    var arr = String(pathsJoined || "").split("\n");
    var items = [], i, k, p, key, ax, s, sep, ch;
    for (i = 0; i < arr.length; i++) {
        p = arr[i];
        if (!p) { continue; }
        flLutDiag(p);
        key = String(p);
        try { key = decodeURIComponent(key); } catch (e) {}
        ax = _flLutAxCache[key];
        if (!ax) { continue; }
        s = [];
        for (k = 0; k < 256; k += 10) { s.push(ax.r[k]); s.push(ax.g[k]); s.push(ax.b[k]); }
        s.push(ax.r[255]); s.push(ax.g[255]); s.push(ax.b[255]);
        sep = 0;
        for (k = 0; k < 256; k += 4) {
            sep += Math.abs(ax.r[k] - ax.g[k]) + Math.abs(ax.g[k] - ax.b[k]) + Math.abs(ax.r[k] - ax.b[k]);
        }
        ch = Math.round(sep / 64 / 3);
        items.push("{\"p\":" + jstr(p) + ",\"c\":" + ch + ",\"s\":[" + s.join(",") + "]}");
    }
    return "{\"ok\":true,\"items\":[" + items.join(",") + "]}";
}

// ★ PS 27.4 实测：用 AM 把 LUT 文件塞进 Color Lookup 层，层建出来了 but 表是空的（像素一点没变）。
//   所以先用「R/G/B 三根曲线 + 复合亮度曲线」近似这支 LUT —— 曲线写入是已经验证有效的路径。
function flAddLutCurves(path, map) {
    var key = String(path);
    try { key = decodeURIComponent(key); } catch (e) {}
    var ax = _flLutAxCache[key];
    var l = flAddCurves([[0, 0], [255, 255]], "LUT", false);
    if (!ax) { return l; }
    var mk = function (arr) {
        var pts = [], i;
        for (i = 0; i <= 255; i += 32) { pts.push([i, arr[i]]); }
        pts.push([255, arr[255]]);
        return pts;
    };
    var comp = mk(map);
    flSetCurvesCh([
        { id: "Rd  ", pts: mk(ax.r) },
        { id: "Grn ", pts: mk(ax.g) },
        { id: "Bl  ", pts: mk(ax.b) }
    ]);
    return l;
}
// ------------------------------------------------ R2：3D LUT 的三层串联拟合
// ★ PS 27.4 真机实测（2026-11-25）：
//   ChnM 调整层 AM 可写且真的改像素（矩阵 ×100 的整数，含 Cnst 常数项）；
//   HStr 一次 setd 里塞多组 Adjs 只认「最后一项」——所以 6 色必须拆成 6 个单色层，
//   每个层只放一项 Adjs（单色写入实测有效：Rd  Strt+40 → 200,50,50 变 249,1,1）。
//   顺序固定：矩阵 → 6 色相/饱和/明度 → 灰轴残差曲线，进组自下而上，任何一步都能二次精修。
function flChnMLayer(matrix, name) {
    var mk1 = new ActionDescriptor();
    var r1 = new ActionReference(); r1.putClass(charIDToTypeID("AdjL"));
    mk1.putReference(charIDToTypeID("null"), r1);
    var u1 = new ActionDescriptor();
    var l1 = new ActionDescriptor();
    l1.putClass(charIDToTypeID("Lyr "), charIDToTypeID("AdjL"));
    u1.putClass(charIDToTypeID("Type"), charIDToTypeID("ChnM"));
    u1.putObject(charIDToTypeID("Usng"), charIDToTypeID("AdjL"), l1);
    mk1.putObject(charIDToTypeID("Usng"), charIDToTypeID("AdjL"), u1);
    executeAction(charIDToTypeID("Mk  "), mk1, DialogModes.NO);
    var l = doc().activeLayer;
    l.name = name || "3D LUT·串色矩阵";

    var sd = new ActionDescriptor();
    var rr = new ActionReference(); rr.putEnumerated(charIDToTypeID("AdjL"), charIDToTypeID("Ordn"), charIDToTypeID("Trgt"));
    sd.putReference(charIDToTypeID("null"), rr);
    var tt = new ActionDescriptor();
    var keys = ["Rd  ", "Grn ", "Bl  "], ik = ["Rd  ", "Grn ", "Bl  ", "Cnst"];
    for (var ci = 0; ci < 3; ci++) {
        var co = new ActionDescriptor();
        for (var cj = 0; cj < 4; cj++) {
            var v = Number(matrix[ci][cj]) || 0;
            co.putInteger(charIDToTypeID(ik[cj]), Math.round(v * 100));   // 百分数整数
        }
        tt.putObject(charIDToTypeID(keys[ci]), charIDToTypeID(keys[ci]), co);
    }
    sd.putObject(charIDToTypeID("T   "), charIDToTypeID("ChnM"), tt);
    executeAction(charIDToTypeID("setd"), sd, DialogModes.NO);
    return l;
}

// 单色 Hue/Saturation 层（一层只放一项 Adjs —— 多放只有最后一项生效，27.4 实测）
function flHueSatOne(chnl, hueDeg, sat, light, name) {
    var md = new ActionDescriptor();
    var r = new ActionReference(); r.putClass(stringIDToTypeID("adjustmentLayer"));
    md.putReference(stringIDToTypeID("null"), r);
    var u = new ActionDescriptor();
    u.putString(stringIDToTypeID("name"), name || ("分色·" + chnl));
    var t = new ActionDescriptor();
    t.putEnumerated(stringIDToTypeID("presetKind"), stringIDToTypeID("presetKindType"), stringIDToTypeID("presetKindDefault"));
    u.putObject(stringIDToTypeID("type"), stringIDToTypeID("hueSaturation"), t);
    md.putObject(stringIDToTypeID("using"), stringIDToTypeID("adjustmentLayer"), u);
    executeAction(stringIDToTypeID("make"), md, DialogModes.NO);
    var l = doc().activeLayer;

    var sd = new ActionDescriptor();
    var ar = new ActionReference(); ar.putEnumerated(charIDToTypeID("AdjL"), charIDToTypeID("Ordn"), charIDToTypeID("Trgt"));
    sd.putReference(charIDToTypeID("null"), ar);
    var hs = new ActionDescriptor();
    hs.putEnumerated(stringIDToTypeID("presetKind"), stringIDToTypeID("presetKindType"), stringIDToTypeID("presetKindCustom"));
    var list = new ActionList();
    var a = new ActionDescriptor();
    var cr = new ActionReference(); cr.putEnumerated(charIDToTypeID("Chnl"), charIDToTypeID("Chnl"), charIDToTypeID(chnl));
    a.putReference(charIDToTypeID("Chnl"), cr);
    a.putInteger(charIDToTypeID("H   "), Math.round(Number(hueDeg) || 0));
    a.putInteger(charIDToTypeID("Strt"), Math.round(Number(sat) || 0));
    a.putInteger(charIDToTypeID("Lght"), Math.round(Number(light) || 0));
    list.putObject(charIDToTypeID("Hst2"), a);
    hs.putList(charIDToTypeID("Adjs"), list);
    sd.putObject(charIDToTypeID("T   "), charIDToTypeID("HStr"), hs);
    executeAction(charIDToTypeID("setd"), sd, DialogModes.NO);
    return l;
}

// 真·6 色分色：一个色相/饱和度层里放 N 组 Adjs，每组必须带 LclR(1~6) + 4 个色相边界，
// 否则 PS 27.4 一律按 Master（0~360° 全色域）处理 —— 这正是早前「多组互相覆盖 / 单色变全局」的真正原因。
var FL_BAND = {
    "Rd  ": [1, 315, 345, 15, 45],
    "Yllw": [2, 15, 45, 75, 105],
    "Grn ": [3, 75, 105, 135, 165],
    "Cyn ": [4, 135, 165, 195, 225],
    "Bl  ": [5, 195, 225, 255, 285],
    "Mgnt": [6, 255, 285, 315, 345]
};
function flHueSatBands(items, name) {
    var md = new ActionDescriptor();
    var r = new ActionReference(); r.putClass(stringIDToTypeID("adjustmentLayer"));
    md.putReference(stringIDToTypeID("null"), r);
    var u = new ActionDescriptor();
    u.putString(stringIDToTypeID("name"), name || "3D LUT·6 色分色");
    var t = new ActionDescriptor();
    t.putEnumerated(stringIDToTypeID("presetKind"), stringIDToTypeID("presetKindType"), stringIDToTypeID("presetKindDefault"));
    u.putObject(stringIDToTypeID("type"), stringIDToTypeID("hueSaturation"), t);
    md.putObject(stringIDToTypeID("using"), stringIDToTypeID("adjustmentLayer"), u);
    executeAction(stringIDToTypeID("make"), md, DialogModes.NO);
    var l = doc().activeLayer;

    var sd = new ActionDescriptor();
    var ar = new ActionReference(); ar.putEnumerated(charIDToTypeID("AdjL"), charIDToTypeID("Ordn"), charIDToTypeID("Trgt"));
    sd.putReference(charIDToTypeID("null"), ar);
    var hs = new ActionDescriptor();
    hs.putEnumerated(stringIDToTypeID("presetKind"), stringIDToTypeID("presetKindType"), stringIDToTypeID("presetKindCustom"));
    var list = new ActionList();
    for (var i = 0; i < items.length; i++) {
        var e = items[i], bd = FL_BAND[e.c];
        if (!bd) { continue; }
        var a = new ActionDescriptor();
        var cr = new ActionReference(); cr.putEnumerated(charIDToTypeID("Chnl"), charIDToTypeID("Chnl"), charIDToTypeID(e.c));
        a.putReference(charIDToTypeID("Chnl"), cr);
        a.putInteger(charIDToTypeID("LclR"), bd[0]);
        a.putInteger(charIDToTypeID("BgnR"), bd[1]);
        a.putInteger(charIDToTypeID("BgnS"), bd[2]);
        a.putInteger(charIDToTypeID("EndS"), bd[3]);
        a.putInteger(charIDToTypeID("EndR"), bd[4]);
        a.putInteger(charIDToTypeID("H   "), Math.round(Number(e.h) || 0));
        a.putInteger(charIDToTypeID("Strt"), Math.round(Number(e.s) || 0));
        a.putInteger(charIDToTypeID("Lght"), Math.round(Number(e.l) || 0));
        list.putObject(charIDToTypeID("Hst2"), a);
    }
    hs.putList(charIDToTypeID("Adjs"), list);
    sd.putObject(charIDToTypeID("T   "), charIDToTypeID("HStr"), hs);
    executeAction(charIDToTypeID("setd"), sd, DialogModes.NO);
    return l;
}

// 把 Node 算好的拟合参数落到组里（顺序：矩阵 → 6 色 → 灰轴曲线）
function flLutFit(grp, fit, pct) {
    var p = Number(pct === undefined ? 100 : pct) / 100;
    // 修复：原来写成 if (!(p > 0)) { p = 1; }，把 lutOpacity = 0 反向变成 100% 满强度
    if (!(p > 0)) { return 0; }
    if (p > 1) { p = 1; }
    var made = [];
    if (fit.m && fit.m.length === 3) {
        var M = [];
        for (var i = 0; i < 3; i++) {
            // lutOpacity 用「向单位阵 + 零常数收敛」表达，比给三层各设不透明度语义正确
            var row = [];
            for (var j = 0; j < 3; j++) {
                var base = (j === i) ? 1 : 0;
                row.push(base + (Number(fit.m[i][j]) - base) * p);
            }
            row.push(Number(fit.m[i][3]) * p);
            M.push(row);
        }
        made.push(flChnMLayer(M, "3D LUT·串色矩阵"));
    }
    if (fit.hstr && fit.hstr.length) {
        var items = [];
        for (var h = 0; h < fit.hstr.length; h++) {
            var e = fit.hstr[h];
            if (Math.abs(e.s) < 1 && Math.abs(e.h) < 1 && Math.abs(e.l) < 1) { continue; }
            items.push({ c: e.c, h: Number(e.h) * p, s: Number(e.s) * p, l: Number(e.l) * p });
        }
        if (items.length) { made.push(flHueSatBands(items, "3D LUT·6 色分色")); }
    }
    if (fit.curves) {
        var mk = function (arr) {
            var pts = [], i;
            for (i = 0; i < arr.length; i++) { pts.push([Number(arr[i][0]), Number(arr[i][1])]); }
            return pts;
        };
        var cl = flAddCurves([[0, 0], [255, 255]], "3D LUT·灰轴残差", false);
        flSetCurvesCh([
            { id: "Rd  ", pts: mk(fit.curves.r) },
            { id: "Grn ", pts: mk(fit.curves.g) },
            { id: "Bl  ", pts: mk(fit.curves.b) }
        ]);
        made.push(cl);
    }
    for (var k = 0; k < made.length; k++) {
        flMark(made[k], made[k].name);
        made[k].move(grp, ElementPlacement.INSIDE);
    }
    return made.length;
}
// 用 LUT 的灰阶映射把基图直方图搬到「调色后」空间，再取 95 分位
function flMappedKnee(map) {
    if (!map || !map.length) { return 0; }
    var h, i, tot = 0, acc = 0, c = [], m, p50 = 0;
    try { h = doc().histogram; } catch (e) { return 0; }
    if (!h || h.length !== 256) { return 0; }
    for (i = 0; i < 256; i++) { c.push(0); }
    for (i = 0; i < 256; i++) { m = map[i]; c[m] = c[m] + h[i]; tot += h[i]; }
    if (tot <= 0) { return 0; }
    var half = tot * 0.5, got50 = false;
    for (i = 0; i < 256; i++) {
        acc += c[i];
        if (!got50 && acc >= half) { p50 = i; got50 = true; }
        if (acc >= tot * 0.95) { break; }
    }
    // 下限随「调色后的中间调」走：很暗的 LUT 不会把整幅当高光，很亮的 LUT 也不会一像素都不发光
    var lo = p50 > 24 ? p50 : 24;
    if (i > 246) { i = 246; }
    if (i < lo) { i = lo; }
    return i;
}

function flLumaKnee(fallback) {
    var def = fallback || 190;
    var h;
    try { h = doc().histogram; } catch (e) { return def; }
    if (!h || h.length !== 256) { return def; }
    var total = 0, i, acc = 0;
    for (i = 0; i < 256; i++) { total += h[i]; }
    if (total <= 0) { return def; }
    for (i = 0; i < 256; i++) {
        acc += h[i];
        if (acc >= total * 0.95) { break; }
    }
    // 95 分位落在过曝端（纯白图）时给个下限，免得整幅都当高光
    if (i > 246) { i = 246; }
    if (i < 120) { i = 120; }
    return i;
}

// ★ 清理：组按「胶片模拟」前缀；散层只看「零宽前缀」标记，绝不按名字删用户图层。
//   兼容 2026-11-25 之前生成的旧层（它们没有标记），只删「名字 + 紧邻我们组」的残留。
function flCleanup() {
    var i, hadGroup = 0;
    // 1) 组：按前缀
    for (i = doc().layerSets.length - 1; i >= 0; i--) {
        if (doc().layerSets[i].name.indexOf(GROUP_PREFIX) === 0) { doc().layerSets[i].remove(); hadGroup++; }
    }
    // 2) 散层：带零宽标记的一律删（标记只有插件会写，用户几乎不可能撞上）
    for (i = doc().artLayers.length - 1; i >= 0; i--) {
        if (flIsMine(doc().artLayers[i])) { doc().artLayers[i].remove(); }
    }
    // 3) 绝不按「颗粒 / 暗角」这类裸名删层：宁可留一两个旧孤儿，也不误删用户自己的图层
    return true;
}
// ------------------------------------------------ R2.5：真 3D LUT 精确层（PS 只做「导出/置入」）
// ★ 严禁在 JSX 里逐像素跑 20MP（太慢），也严禁 evalScript 传整图 base64。
//   走文件：PS 导无压缩 24-bit BMP → CEP 面板里的 Node 模块做四面体插值 → PS 置入。
function flBlendOf(s) {
    if (!s) { return BlendMode.NORMAL; }
    // R6 收口（真 Bug）：原来缺 linearlight，全部逃逸到 NORMAL ——
    //   颗粒层调 flPlacePlate(..., "linearlight", …) 实际落成了「正常」混合，
    //   R6 把颗粒从 OVERLAY 换线性光的修法等于没生效（还会把颗粒整层不透明地糊上去）。
    var map = { normal: "NORMAL", screen: "SCREEN", overlay: "OVERLAY", multiply: "MULTIPLY", softlight: "SOFTLIGHT", lineardodge: "LINEARDODGE", linearlight: "LINEARLIGHT", hardlight: "HARDLIGHT", vividlight: "VIVIDLIGHT", linearburn: "LINEARBURN", difference: "DIFFERENCE", color: "COLOR" };
    var k = map[String(s).toLowerCase()];
    if (!k) { return BlendMode.NORMAL; }
    try { return BlendMode[k]; } catch (e) { return BlendMode.NORMAL; }
}


var _flPatFail = {};
// 颗粒走 PS 原生图案填充：首次 definePattern（512px 小图，~0.2s），之后 0 次 placeEvent、0 次 58MB 写盘
function flGrainPattern(tilePath, crop, opacityPct, group) {
    var f = new File(tilePath);
    if (!f.exists) { return null; }
    if (_flPatFail[f.name]) { return null; }        // 本会话已证实这条链不可用 → 不再每次白花 2.9s
    var patName = "flgrain_" + crop + "_" + f.name.replace(/[^A-Za-z0-9_]/g, "");
    // 1) 登记图案（同一次脚本里先开小图 → 定义 → 关闭；失败即回退）
    var tgt = doc();
    try {
        var _ddP = app.displayDialogs; app.displayDialogs = DialogModes.NO;
    var tmp = app.open(f);
    app.displayDialogs = _ddP;
        executeAction(stringIDToTypeID("definePattern"), new ActionDescriptor(), DialogModes.NO);
        tmp.close(SaveOptions.DONOTSAVECHANGES);
        doc(); tgt.activeLayer = tgt.layers[0];
    } catch (e) { try { if (tmp) { tmp.close(SaveOptions.DONOTSAVECHANGES); } } catch (e0) { } return null; }
    // 2) 新建图层 + 图案填充（AM：FlCn/Ptrn）
    try {
        var l = tgt.artLayers.add();
        l.name = String.fromCharCode(8203) + "颗粒·银盐";
        var d = new ActionDescriptor();
        var pn = new ActionDescriptor(); pn.putString(charIDToTypeID("Nm  "), patName);
        var cnt = new ActionDescriptor(); cnt.putObject(charIDToTypeID("Ptrn"), charIDToTypeID("Ptrn"), pn);
        d.putObject(charIDToTypeID("Usng"), charIDToTypeID("FlCn"), cnt);
        d.putEnumerated(charIDToTypeID("FlMd"), charIDToTypeID("FlMd"), charIDToTypeID("Ptrn"));
        d.putUnitDouble(charIDToTypeID("Opct"), charIDToTypeID("#Prc"), 100);
        d.putBoolean(charIDToTypeID("PrsT"), true);
        executeAction(charIDToTypeID("Fl  "), d, DialogModes.NO);
        // 与「置入颗粒片」同口径：线性光（加性噪声），不透明度按 0.75*grain 标定
        try { l.blendMode = BlendMode.LINEARLIGHT; } catch (e1) { }
        l.opacity = Math.min(100, Math.max(0, Number(opacityPct)));
        if (group) { l.move(group, ElementPlacement.INSIDE); }
        return l;
    } catch (e) { try { if (l) { l.remove(); } } catch (e2) { } _flPatFail[f.name] = true; return null; }
}

// 置入一张「像素产物」（TIFF）：按画布尺寸 100% 拉伸、指定混合与不透明度

// ---------------------------------------------------------------- R3-B 富士清透感
// 色彩密度：单个 HStr 层压 Grn/Cyn/Bl/Rd 彩度（0 额外置入）
function flColorChrome(grp, amount) {
    var a = Math.max(0, Math.min(100, Number(amount) || 0));
    if (a <= 0) { return null; }
    // R5：Color Chrome 的物理特性是「压明度让高饱和色更厚重、保留油润感」，
    // 不是降彩度（降彩度会让绿植发灰，与前端 filmCanvas 压明度也不一致）。
    var items = [
        { c: "Grn ", l: -Math.round(28 * a / 100), s: Math.round(4 * a / 100) },
        { c: "Cyn ", l: -Math.round(24 * a / 100), s: Math.round(2 * a / 100) },
        { c: "Bl  ", l: -Math.round(26 * a / 100), s: Math.round(2 * a / 100) },
        { c: "Rd  ", l: -Math.round(16 * a / 100) },
        { c: "Yllw", l: -Math.round(8 * a / 100) }
    ];
    var l = flHueSatBands(items, "色彩密度");
    if (l) { flMark(l, "色彩密度"); if (grp) { l.move(grp, ElementPlacement.INSIDE); } }
    return l;
}

// 显影液微反差：轻量中间调 S 曲线（清透感，避开两端防 HDR 边）
function flClarity(grp, clarity) {
    var c = Number(clarity) || 0;
    if (Math.abs(c) < 1) { return null; }
    var k = c / 100;
    var pts = [
        [0, 0],
        [32, Math.round(32 - 10 * k)],
        [96, Math.round(96 - 7 * k)],
        [128, 128],
        [160, Math.round(160 + 7 * k)],
        [224, Math.round(224 + 10 * k)],
        [255, 255]
    ];
    var l = flAddCurves(pts, "显影液微反差", false);
    flMark(l, "显影液微反差");
    l.opacity = Math.min(100, 45 + 40 * Math.abs(k));
    if (grp) { l.move(grp, ElementPlacement.INSIDE); }
    return l;
}

// ---------------------------------------------------------------- R4 三段分离色调
// 阴影/高光按亮度权重染青红与黄蓝，落成 1 个三通道曲线层（零置入）
function flSplitTone(grp, o) {
    var sCR = Number(o.shdCR) || 0, sBY = Number(o.shdBY) || 0;
    var hCR = Number(o.hiCR) || 0, hBY = Number(o.hiBY) || 0;
    if (!sCR && !sBY && !hCR && !hBY) { return null; }
    var vs = [0, 32, 64, 96, 128, 160, 192, 224, 255], pr = [], pg = [], pb = [];
    for (var i = 0; i < vs.length; i++) {
        var v = vs[i];
        var wS = Math.pow(Math.max(0, 1 - v / 145), 1.6);
        var wH = Math.pow(Math.max(0, (v - 110) / 145), 1.6);
        var dCR = wS * sCR * 0.9 + wH * hCR * 0.9;     // 正=红暖，负=青冷
        var dBY = wS * sBY + wH * hBY;                  // 正=黄暖，负=蓝冷
        var r = v + dCR + dBY * 0.55;
        var g = v + dBY * 0.85 - Math.abs(dBY) * 0.12;
        var b = v - dCR - dBY * 0.55;
        pr.push([v, Math.round(Math.max(0, Math.min(255, r)))]);
        pg.push([v, Math.round(Math.max(0, Math.min(255, g)))]);
        pb.push([v, Math.round(Math.max(0, Math.min(255, b)))]);
    }
    var l = flAddCurves([[0, 0], [128, 128], [255, 255]], "分离色调", false);
    flMark(l, "分离色调");
    flSetCurvesCh([{ id: "Rd  ", pts: pr }, { id: "Grn ", pts: pg }, { id: "Bl  ", pts: pb }]);
    l.opacity = 100;
    if (grp) { l.move(grp, ElementPlacement.INSIDE); }
    return l;
}

// ---------------------------------------------------------------- R4 暗房放大机黑白
var FL_BWFILTER = {
    none: [0.30, 0.59, 0.11, 0],
    yellow: [0.42, 0.50, 0.08, 0],
    orange: [0.55, 0.40, 0.05, 0],
    red: [0.72, 0.25, 0.03, 0],
    green: [0.25, 0.62, 0.13, 0]
};
function flDarkroomBw(grp, o) {
    var fk = FL_BWFILTER[String(o.bwFilter || "none")] || FL_BWFILTER.none;
    // 1) 光学滤色镜：三行同一权重 → 单层 ChnM 就完成黑白转换
    var mat = [[fk[0], fk[1], fk[2], 0], [fk[0], fk[1], fk[2], 0], [fk[0], fk[1], fk[2], 0]];
    var lf = flChnMLayer(mat, "暗房滤色镜");
    if (lf) { flMark(lf, "暗房滤色镜"); if (grp) { lf.move(grp, ElementPlacement.INSIDE); } }
    // 2) 相纸反差 + 药水：合成 1 个三通道曲线
    var g = (Number(o.bwGrade) || 0) / 50;      // -1(00号软) … +1(5号硬)
    var tone = String(o.bwTone || "neutral");
    var tR = 0, tG = 0, tB = 0;
    if (tone === "selenium") { tR = 4; tG = -2; tB = 8; }
    else if (tone === "warm") { tR = 9; tG = 4; tB = -6; }
    else if (tone === "sepia") { tR = 14; tG = 7; tB = -10; }
    else if (tone === "cyan") { tR = -6; tG = 4; tB = 10; }
    function gradePts(chShift) {
        var out = [], vs = [0, 32, 64, 96, 128, 160, 192, 224, 255];
        for (var i = 0; i < vs.length; i++) {
            var v = vs[i];
            var t0 = v / 255;
            var t1 = 0.5 + (t0 - 0.5) * (1 + 0.55 * g) + (t0 - 0.5) * Math.abs(t0 - 0.5) * 0.35 * g;
            if (t1 < 0) { t1 = 0; } if (t1 > 1) { t1 = 1; }
            var val = t1 * 255 + chShift * Math.pow(1 - t0, 1.2);
            out.push([v, Math.round(Math.max(0, Math.min(255, val)))]);
        }
        return out;
    }
    var lp = flAddCurves([[0, 0], [128, 128], [255, 255]], "暗房相纸", false);
    flMark(lp, "暗房相纸");
    flSetCurvesCh([{ id: "Rd  ", pts: gradePts(tR) }, { id: "Grn ", pts: gradePts(tG) }, { id: "Bl  ", pts: gradePts(tB) }]);
    if (grp) { lp.move(grp, ElementPlacement.INSIDE); }
    return { filter: lf, paper: lp };
}

function flPlacePlate(path, layerName, blendStr, opacityPct, group) {
    var f = new File(path);
    if (!f.exists) { return null; }
    var tgt = doc();
    var desc = new ActionDescriptor();
    desc.putPath(charIDToTypeID("null"), f);
    desc.putEnumerated(charIDToTypeID("FTcs"), charIDToTypeID("QCSt"), charIDToTypeID("Qcsa"));
    executeAction(stringIDToTypeID("placeEvent"), desc, DialogModes.NO);   // 直接置入为智能对象，省掉 open/close
    var l = tgt.activeLayer;
    l.name = String.fromCharCode(8203) + layerName;
    // ★ R8 S5：置入必须 1:1、不缩放、不偏移 —— 盘与文档不同尺寸/不同向时 placeEvent 会等比缩放+居中，
    //   高频颗粒被重采样直接抹平（S4 真机实测过 std 8.2 → 0.3 这种塌陷）。
    //   这里只做「尺寸对齐」的兜底：宽差 >1px 就按宽度还原到 100%，再左上对齐。
    try {
        var bb = l.bounds, bw = bb[2].value - bb[0].value, bh = bb[3].value - bb[1].value;
        var dw = tgt.width.value, dh = tgt.height.value;
        if (bw > 0 && Math.abs(bw - dw) > 1) {
            var kk = dw / bw * 100;
            l.resize(kk, kk, AnchorPosition.TOPLEFT);
        }
        bb = l.bounds;
        var dx = -bb[0].value, dy = -bb[1].value;
        if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
            l.translate(new UnitValue(dx, "px"), new UnitValue(dy, "px"));
        }
    } catch (eFit) { }
    if (blendStr) { try { l.blendMode = flBlendOf(blendStr); } catch (e2) { } }
    l.opacity = Math.min(100, Math.max(0, Number(opacityPct)));
    if (group) { l.move(group, ElementPlacement.INSIDE); }
    return l;
}
// 静默包装：flOpenPath 结束时会恢复 DialogModes.ALL，若调用方忘了再设 NO，
// saveAs(asCopy=true) 就会弹「存储副本」并卡死主线程 → 这两个导出入口各自强制 NO。
function flExportBase() {
    var prev = app.displayDialogs;
    app.displayDialogs = DialogModes.NO;
    try { return flExportBaseCore(); } finally { try { app.displayDialogs = prev; } catch (eDD) { } }
}
function flSnapshot(maxEdge) {
    var prevS = app.displayDialogs;
    app.displayDialogs = DialogModes.NO;
    try { return flSnapshotCore(maxEdge); } finally { try { app.displayDialogs = prevS; } catch (eDD2) { } }
}
// R6 收口：导出一张「含胶片模拟组」的合成 TIFF（给像素实测用，不做像素对比就不能证明叠加有没有翻倍）。
// ★ R8 S3.1：PS 端中间大图缓存从 C 盘（Folder.temp）迁到 E 盘工作区，别把 C 盘塞满。
//   E 盘不在 / 无权限 → 逐级回落到原来的 Folder.temp/flmlab，出图功能绝不因换盘失败。
var FL_CACHE_ROOT = "E:/dsh-workspace/_tmp/flmlab_cache";
function flEnsureFolder(p) {
    var f = new Folder(p);
    if (f.exists) { return true; }
    try {
        var par = f.parent;
        if (par && !par.exists) { if (!flEnsureFolder(par.fsName)) { return false; } }
        f.create();
    } catch (e) { }
    return f.exists;
}
function flCacheDir(sub) {
    var p = FL_CACHE_ROOT + "/" + sub;
    try { if (flEnsureFolder(p)) { return new Folder(p); } } catch (e1) { }
    var q = Folder.temp.fsName.replace(/\\/g, "/") + "/flmlab";
    try { if (flEnsureFolder(q)) { return new Folder(q); } } catch (e2) { }
    return new Folder(Folder.temp.fsName);
}

// 用与 flExportBaseCore 完全同一条已验证过的通道：displayDialogs=NO + 源文档 saveAs(asCopy,layer=false)，
// 不复制文档、不展平真实文档（2026-11-26 实测：duplicate+flatten 方案会卡死主线程，已弃）。
function flExportFlat() {
    if (!hasDoc()) { return jfail("没有打开的文档"); }
    var prevD = app.displayDialogs;
    app.displayDialogs = DialogModes.NO;
    var src = doc();
    var dir = flCacheDir("work");   // ★ R8 S3.1：中间大图落 E 盘缓存，失败自动回落 Folder.temp/flmlab
    var f = new File(dir.fsName + "/flat_" + (new Date().getTime()) + ".tif");
    var o = new TiffSaveOptions(); o.alphaChannels = false; o.compression = 1; o.byteOrder = ByteOrder.IBM; o.layers = false;
    var w = Math.round(src.width.value), h = Math.round(src.height.value);
    var ok = true, msg = "";
    try { src.saveAs(f, o, true); } catch (eF) { ok = false; msg = eF.message; }
    try { app.displayDialogs = prevD; } catch (eD2) { }
    if (!ok) { return jfail("导出合成失败: " + msg); }
    return jok("\"path\":" + jstr(f.fsName) + ",\"w\":" + w + ",\"h\":" + h);
}

function flExportBaseCore() {
    if (!hasDoc()) { return jfail("没有打开的文档"); }
    var src = doc();
    // ★ 不复制整幅文档（20MP 复制+展平要 1.7s）：把「胶片模拟」组临时关掉，
    //   直接以「合成后的可见结果」存一张无压缩 TIFF（layers=false → 只存拼合结果，213ms）。
    var hid = [], i;
    for (i = 0; i < src.layers.length; i++) {
        var nm = String(src.layers[i].name);
        if (nm.indexOf(GROUP_PREFIX) === 0 && src.layers[i].visible) { src.layers[i].visible = false; hid.push(src.layers[i]); }
    }
    var dir = flCacheDir("work");   // ★ R8 S3.1：中间大图落 E 盘缓存，失败自动回落 Folder.temp/flmlab
    var f = new File(dir.fsName + "/base_" + (new Date().getTime()) + ".tif");
    var o = new TiffSaveOptions(); o.alphaChannels = false; o.compression = 1; o.byteOrder = ByteOrder.IBM; o.layers = false;
    var w = Math.round(src.width.value), h = Math.round(src.height.value);
    var ok = true, msg = "";
    // R6：ACR 直出的 RAW 文档存储一律走「存储副本」，即使 displayDialogs=NO 也会弹窗 → 直接走副本分支
    var isRaw = /\.(arw|dng|cr2|cr3|nef|raf|orf|rw2)$/i.test(String(src.name));
    if (isRaw) {
        // R6 实测（2026-11-25，PS 27.4）：ACR 派生的文档做 saveAs / duplicate / documents.add
        //   必弹「存储副本」「存储为」「复制图像」「新建」模态框，displayDialogs=NO 无效；
        //   弹窗期间所有 DoJavaScript 一律 RPC_E_SERVERCALL_RETRYLATER（PS 主线程被锁死）。
        //   → 这里不做任何存储尝试，直接失败并把下一步交给用户，绝不把 PS 卡住。
        for (i = 0; i < hid.length; i++) { hid[i].visible = true; }
        return jfail("RAW 文档无法脚本导出：ACR 派生文档另存必弹模态框（存储副本/存储为）。请先手动另存为 TIFF 再重试。");
    }
    try { src.saveAs(f, o, true); } catch (e1) { ok = false; msg = e1.message; }
    for (i = 0; i < hid.length; i++) { hid[i].visible = true; }
    if (!ok) { return jfail("导出底图失败: " + msg); }
    return jok("\"path\":" + jstr(f.fsName) + ",\"w\":" + w + ",\"h\":" + h);
}

function flPlaceBmp(path, pct, layerName) {
    var f = new File(path);
    if (!f.exists) { return null; }
    var tgt = doc();          // 目标文档必须在打开贴图前捕获，否则 doc() 指向刚打开的文件
    var _ddP = app.displayDialogs; app.displayDialogs = DialogModes.NO;
    var tmp = app.open(f);
    app.displayDialogs = _ddP;
    var l = tmp.activeLayer.duplicate(tgt, ElementPlacement.INSIDE);
    tmp.close(SaveOptions.DONOTSAVECHANGES);
    var w = doc().width.value, h = doc().height.value;
    var bw = l.bounds[2].as("px") - l.bounds[0].as("px");
    var bh = l.bounds[3].as("px") - l.bounds[1].as("px");
    if (Math.abs(bw - w) > 0.5 || Math.abs(bh - h) > 0.5) {
        l.resize(w / bw * 100, h / bh * 100, AnchorPosition.TOPLEFT);
    }
    var bb = l.bounds;
    l.translate(UnitValue(-bb[0].as("px"), "px"), UnitValue(-bb[1].as("px"), "px"));
    l.name = String.fromCharCode(8203) + (layerName || "3D LUT·精确");
    l.opacity = Math.min(100, Math.max(0, Number(pct === undefined ? 100 : pct)));
    l.blendMode = BlendMode.NORMAL;
    return l;
}
// ---------------------------------------------------------------- 主流程
// v2.9：对比度 / 白色 / 黑色 / 去灰 / 饱和度 / 自然饱和度（全部曲线层，零破坏）
function flC255(v) { v = Math.round(v); return v < 0 ? 0 : (v > 255 ? 255 : v); }
function flContrast(grp, contrast) {
    var c = Number(contrast) || 0;
    if (!c) { return null; }
    var k = 1 + (c / 100) * 0.85;                 // ±0.85 的斜率
    var l = flAddCurves(flCurve9(function (v) { return 128 + (v - 128) * k; }), "对比度", false);
    flMark(l, "对比度");
    l.move(grp, ElementPlacement.INSIDE);
    return l;
}

function flBlackPoint(grp, black) {
    var b = Number(black) || 0;
    if (!b) { return null; }
    var lift = b * 0.55;                          // 负=压黑、正=抬黑
    var l = flAddCurves([
        [0, flC255(lift > 0 ? lift : 0)],
        [32, flC255(32 + lift * 0.7)],
        [96, flC255(96 + lift * 0.18)],
        [160, 160],
        [255, 255]
    ], "黑色", false);
    flMark(l, "黑色");
    l.move(grp, ElementPlacement.INSIDE);
    return l;
}

function flWhitePoint(grp, white) {
    var w = Number(white) || 0;
    if (!w) { return null; }
    var tail = w < 0 ? flC255(255 + w * 0.45) : 255;
    var l = flAddCurves([
        [0, 0],
        [128, 128],
        [200, flC255(200 + w * 0.30)],
        [235, flC255(235 + w * 0.32)],
        [255, tail]
    ], "白色", false);
    flMark(l, "白色");
    l.move(grp, ElementPlacement.INSIDE);
    return l;
}

function flDehaze(grp, dehaze) {
    var d = Number(dehaze) || 0;
    if (!(d > 0)) { return null; }
    var k = d / 100;
    var l = flAddCurves([
        [0, Math.round(2 + k * 6)],
        [40, Math.round(40 - k * 10)],
        [128, 128],
        [200, Math.round(200 + k * 8)],
        [255, 255]
    ], "去灰通透", false);
    flMark(l, "去灰通透");
    l.move(grp, ElementPlacement.INSIDE);
    return l;
}

// ------------------------------------------------------------ 饱和度 / 自然饱和度（R1 原生层）
// ★ 2026-11-25 真机实测（PS 27.4）：AM 建 hueSaturation 层 + `T: HStr {Adjs:[{Chnl:Cmps, Strt:-100}]}`
//   能把 (200,50,50) 变 (125,125,125)，黑场 0 不动 —— 这才是「饱和度」；
//   旧写法「R/G/B 三条相同曲线围绕 128 缩放」只是变相改对比度，-100 会把画面压成一片灰。
function flHueSatLayer(grp, sat) {
    var s = Math.round(Number(sat) || 0);
    if (!s) { return null; }
    if (s > 100) { s = 100; } if (s < -100) { s = -100; }
    var md = new ActionDescriptor();
    var r = new ActionReference();
    r.putClass(stringIDToTypeID("adjustmentLayer"));
    md.putReference(stringIDToTypeID("null"), r);
    var u = new ActionDescriptor();
    u.putString(stringIDToTypeID("name"), "饱和度");
    var t = new ActionDescriptor();
    t.putEnumerated(stringIDToTypeID("presetKind"), stringIDToTypeID("presetKindType"), stringIDToTypeID("presetKindDefault"));
    u.putObject(stringIDToTypeID("type"), stringIDToTypeID("hueSaturation"), t);
    md.putObject(stringIDToTypeID("using"), stringIDToTypeID("adjustmentLayer"), u);
    executeAction(stringIDToTypeID("make"), md, DialogModes.NO);
    var l = doc().activeLayer;

    var sd = new ActionDescriptor();
    var ar = new ActionReference();
    ar.putEnumerated(charIDToTypeID("AdjL"), charIDToTypeID("Ordn"), charIDToTypeID("Trgt"));
    sd.putReference(charIDToTypeID("null"), ar);
    var hs = new ActionDescriptor();
    hs.putEnumerated(stringIDToTypeID("presetKind"), stringIDToTypeID("presetKindType"), stringIDToTypeID("presetKindCustom"));
    var list = new ActionList();
    var a = new ActionDescriptor();
    var cr = new ActionReference();
    cr.putEnumerated(charIDToTypeID("Chnl"), charIDToTypeID("Chnl"), charIDToTypeID("Cmps"));
    a.putReference(charIDToTypeID("Chnl"), cr);
    a.putInteger(charIDToTypeID("H   "), 0);
    a.putInteger(charIDToTypeID("Strt"), s);
    a.putInteger(charIDToTypeID("Lght"), 0);
    list.putObject(charIDToTypeID("HStr"), a);
    hs.putList(charIDToTypeID("Adjs"), list);
    sd.putObject(charIDToTypeID("T   "), charIDToTypeID("HStr"), hs);
    executeAction(charIDToTypeID("setd"), sd, DialogModes.NO);

    flMark(l, "饱和度");
    l.move(grp, ElementPlacement.INSIDE);
    return l;
}

// ★ 实测：`type: vibrance` + `T: vibrance {vibrance: 80}` 有效 —— 低饱和(120,140,120)→(107,143,107)，
//   高饱和(200,50,50)只动一点点，黑场 0 不动。这才是「自然饱和度」。
function flVibranceLayer(grp, amount) {
    var v = Math.round(Number(amount) || 0);
    if (!v) { return null; }
    if (v > 100) { v = 100; } if (v < -100) { v = -100; }
    var md = new ActionDescriptor();
    var r = new ActionReference();
    r.putClass(stringIDToTypeID("adjustmentLayer"));
    md.putReference(stringIDToTypeID("null"), r);
    var u = new ActionDescriptor();
    u.putString(stringIDToTypeID("name"), "自然饱和度");
    var t = new ActionDescriptor();
    t.putEnumerated(stringIDToTypeID("presetKind"), stringIDToTypeID("presetKindType"), stringIDToTypeID("presetKindDefault"));
    u.putObject(stringIDToTypeID("type"), stringIDToTypeID("vibrance"), t);
    md.putObject(stringIDToTypeID("using"), stringIDToTypeID("adjustmentLayer"), u);
    executeAction(stringIDToTypeID("make"), md, DialogModes.NO);
    var l = doc().activeLayer;

    var sd = new ActionDescriptor();
    var ar = new ActionReference();
    ar.putEnumerated(charIDToTypeID("AdjL"), charIDToTypeID("Ordn"), charIDToTypeID("Trgt"));
    sd.putReference(charIDToTypeID("null"), ar);
    var vd = new ActionDescriptor();
    vd.putInteger(stringIDToTypeID("vibrance"), v);
    sd.putObject(charIDToTypeID("T   "), stringIDToTypeID("vibrance"), vd);
    executeAction(charIDToTypeID("setd"), sd, DialogModes.NO);

    flMark(l, "自然饱和度");
    l.move(grp, ElementPlacement.INSIDE);
    return l;
}

function flSaturation(grp, sat, vib) {
    flHueSatLayer(grp, sat);
    flVibranceLayer(grp, vib);
}

// v3.1（R1）：高光保护改成「通透软肩」—— 只把 208 以上柔收（255→250），
//   保留干净洁白的高光，不再把雪景/白纱整体压成 241 的灰
function flHighlightGuard(grp) {
    var l = flAddCurves([[0, 0], [128, 128], [208, 207], [236, 232], [255, 250]], "高光保护", false);
    flMark(l, "高光保护");
    l.move(grp, ElementPlacement.INSIDE);
    return l;
}

var _FL_BW_RE = /(tri[- ]?x|hp5|fp4|acros|delta|pan ?f|tmax|bw|black.?white|mono|silver|neopan|xp2|apx|400tx)/i;
function flIsBW(o, lutMap) {
    // R6 收口（前后端分叉）：黑白判定只认前端给的口径 o.bw（workbench 的 isBW：片名/风格标签），
    //   这里不再自己用「灰轴三通道是否重合」猜一遍。
    //   原因（2026-11-26 实测）：那条灰轴判据假定 .cube 是 R 最快，碰到 G 最快的铺法
    //   （axis-test.cube 这类）会把 (i,i,i) 读成白色节点 → sep≈0 → 误判黑白，
    //   于是 PS 多塞「暗房相纸/暗房滤色镜」两层，而前端预览和 Node bakeAll 都没有 → 成片变灰。
    //   单一事实源：前端说 bw=true 才落暗房层；没给这个字段的老配方退回片名正则。
    if (typeof o.bw === "boolean") { return o.bw; }
    if (_FL_BW_RE.test(String(o.name || ""))) { return true; }
    return false;
}

function flApplyCore(optsJson) {
    if (!hasDoc()) { return jfail("没有打开的文档"); }
    var o = eval("(" + optsJson + ")");
    var name = o.name || "look";
    var r = {};
    try {
        flCleanup();
        var grp = flGroup(GROUP_PREFIX + " · " + name);
        // R6 缺陷 7：前处理底图（sonyFix + 测光 EV + 人像磨皮都在 Node 里烘好了）
        //   先落组内最底层，后续所有调整层压在上面；o.prefaced=1 表示曝光已在底图兑现，
        //   flExposureCurve 必须跳过，绝不能再算一次。
        if (o.prefacePath) {
            var prL = flPlacePlate(o.prefacePath, "\u200B底图·前处理", "normal", 100, grp);
            if (prL) { prL.name = "\u200B底图·前处理"; }
            r.preface = 1;
        }
        // R6 人像精修：磨皮底图先落组内最底层（LUT / 色彩 / 颗粒都在它上面）
        if (o.portraitPath) {
            var poL = flPlacePlate(o.portraitPath, "\u200B人像精修·高低频", "normal", 100, grp);
            if (poL) { poL.name = "\u200B人像精修·高低频"; }
            r.portrait = 1;
        }
        doc().activeLayer = flBase();

        // R5 fastFlat：Node 已把整条链路烘成单张 baked.tif → PS 只做 1 次 placeEvent
        if (o.bakedPath) {
            var bakeL = flPlacePlate(o.bakedPath, "极速成片", "normal", 100, grp);
            if (bakeL) { flMark(bakeL, "极速成片"); }
            grp.opacity = Number(o.strength === undefined ? 100 : o.strength);
            r.layers = grp.layers.length;
            r.group = grp.name;
            r.fastFlat = 1;
            return jok("\"group\":" + jstr(r.group) + ",\"layers\":" + r.layers + ",\"fastFlat\":1");
        }

        // 0) 基础校色：色温 / 色调（在 LUT 之前，先把白平衡摆正）
        flWhiteBalance(grp, o.temp, o.tint);

        // 1) LUT（可以不带 LUT，只做颗粒/光晕）
        var lutMap = null;
        if (o.lut) {
            lutMap = flLutDiag(o.lut);                 // 灰阶响应表，供光晕用
            var lutPct = Number(o.lutOpacity === undefined ? 100 : o.lutOpacity);
            if (o.exactPath) {
                // R2.5：真 3D 精确层（全分辨率四面体，1:1 还原 LUT）
                var ex = (/\.tif$/i.test(o.exactPath) ? flPlacePlate(o.exactPath, "3D LUT·精确", "normal", lutPct, null) : flPlaceBmp(o.exactPath, lutPct, "3D LUT·精确"));
                if (ex) { ex.move(grp, ElementPlacement.INSIDE); r.exact = 1; }
            } else if (o.lutFit) {
                // R2：串联残差解耦拟合（ChnM 矩阵 → 6×单色 HStr → 灰轴残差曲线）
                flLutFit(grp, o.lutFit, lutPct);
            } else {
                var lutLayer = flAddLutCurves(o.lut, lutMap);
                flMark(lutLayer, "LUT");
                lutLayer.opacity = lutPct;
                lutLayer.move(grp, ElementPlacement.INSIDE);
            }
        }

        // 2) 高光压缩 / 趾部（2026-11-25 调柔和：原来暗部被压死、反差过重）
        //   新曲线：黑位轻抬（暗部保留细节）+ 中间调略提 + 肩部轻压 + 白点轻收，整体更通透
        if (o.tone > 0) {
            var k = Number(o.tone);
            var tp = flAddCurves([
                [0, Math.round(1 + k * 1.2)],
                [64, Math.round(64 + k * 1.5)],
                [192, Math.round(192 - k * 2.2)],
                [255, Math.round(255 - k * 1.6)]
            ], "高光压缩", false);
            flMark(tp, "高光压缩");
            tp.move(grp, ElementPlacement.INSIDE);
        }
        // 2b) 曝光补偿 + 阴影/高光恢复（各自一条曲线层）
        if (!o.prefaced) { flExposureCurve(grp, o.exposure); }   // 缺陷 7：曝光已在底图兑现，别算第二遍
        flShadowLift(grp, o.shadow);
        flHighlightRoll(grp, o.highlight);
        // 2c) 对比度 / 白色 / 黑色 / 去灰 / 饱和度 / 自然饱和度（v2.9）
        flContrast(grp, o.contrast);
        flWhitePoint(grp, o.white);
        flBlackPoint(grp, o.black);
        flDehaze(grp, o.dehaze);
        flSaturation(grp, o.saturation, o.vibrance);

        // R3-B 富士清透：色彩密度（1 个 HStr）+ 显影液微反差（1 条 S 曲线），零额外置入
        if (Number(o.colorChrome) > 0) { if (flColorChrome(grp, o.colorChrome)) { r.chrome = 1; } }
        if (Number(o.clarity)) { flClarity(grp, o.clarity); }

        // R4：暗房黑白在底、自定义分离色调在上（R5 修正顺序：与前端 drOn → spOn 100% 一致）
        var bw = flIsBW(o, lutMap);
        if (o.useDarkroom || bw === true) { var dr = flDarkroomBw(grp, o); r.darkroom = dr ? 1 : 0; }
        if (o.useSplit) { if (flSplitTone(grp, o)) { r.split = 1; } }

        // 3) 光晕：遮罩从「调色前」的高光提（散射看场景实际亮度），量级按「调色后」高光亮度打折
        if (o.plates && (o.plates.glowIn || o.plates.light)) {
            // R3：双层光谱光晕（Node 在 ≤1024 上算好，PS 只置入 + 缩放，零全尺寸模糊）
            // Screen 可结合：绯红核 + 琥珀晕⊕柔焦 已合成一张 → 1 次置入
            if (o.plates.light) { flPlacePlate(o.plates.light, "光晕·柔焦", "screen", 100, grp); }
            else { flPlacePlate(o.plates.glowIn, "光晕·绯红核", "lineardodge", Math.min(92, Number(o.halation) * 0.9), grp); }
            r.plates = 1;
        } else if (o.halation > 0) {
            doc().activeLayer = flBase();
            var knee = flMappedKnee(lutMap) || flLumaKnee(190);   // 调色后的高光起点
            var kv = flLumaKnee(190);                              // 调色前的绝对高光亮度
            var gain = 1;
            if (lutMap) { gain = lutMap[kv] / (kv > 0 ? kv : 1); } // 夜调/压暗型 LUT → 光晕跟着收
            flHalation(grp, o.halation, bw ? [255, 255, 255] : (o.halTint || [255, 90, 30]), o.halRadius, kv, null, gain);
            r.knee = knee;
            r.gain = Math.round(gain * 1000) / 1000;
            r.lutMap = (lutMap ? 1 : 0);
        }

        // 4) 颗粒（H&D 高光包络已烘进 grain.tif；图案填充成功则 0 次置入）
        if (o.grain > 0) {
            if (o.plates && (o.plates.grain || o.plates.tile)) {
                var gl = null;
                if (o.plates.tile && o.grainPattern === true) { gl = flGrainPattern(o.plates.tile, o.crop || "135", Math.min(100, Number(o.grain) * 1.5), grp); }
                if (gl) { r.grainPattern = 1; }
                else if (o.plates.grain) {
                    // R6 收口（前后端分叉）：颗粒改用「线性光 31.5% 口径」而不是 OVERLAY 84%。
                    //   Node/前端是「加性噪声」：out = a + (plate-128)*grain/100*1.5。
                    //   Linear Light 的混合式是 a + 2*(b-128)，再乘不透明度 k → k = 0.75*grain/100 时
                    //   两边数学等价（grain=42 时 31.5%，Δ=2k*(b-128)=0.63*(b-128) 与 Node 完全同式）。
                    //   原来 OVERLAY 是乘性混合：同一点实测亮度差 -11~+10、色相差 mean 4.0/6.0，
                    //   换成线性光后 PS 多层与 Node 单张应当收敛到 <1。
                    gl = flPlacePlate(o.plates.grain, "颗粒·银盐", "linearlight", Math.min(100, Number(o.grain) * 0.75), grp);
                    if (gl && o.grainEnv === false) {
                        var gcur = flAddCurves([[0, 0], [30, 26], [64, 60], [128, 128], [192, 214], [236, 240], [255, 250]], "颗粒·明暗", false);
                        gcur.move(grp, ElementPlacement.INSIDE); gcur.grouped = true; flMark(gcur, "颗粒·明暗");
                    }
                    r.grainPlates = 1;
                }
            } else {
                flGrain(o.grain, o.grainMono !== false, grp);
            }
        }
        // 4b) 漏光（可选模块）；黑白银盐不掺彩色漏光，纯黑白层次不被暖色污染
        if (o.leak > 0 && !bw) {
            flLightLeak(grp, o.leak, o.leakRGB || [255, 90, 40], o.leakX, o.leakY, o.leakR, o.leakAng);
        }
        // 4b2) 高光保护：光晕或漏光在场时再兜一层，顶部不死白
        if (o.halation > 0 || (o.leak > 0 && !bw)) {
            flHighlightGuard(grp);
        }

        // 4c) 暗部褪色（哑光空气感，可选模块）
        flFadeCurve(grp, o.fade);
        // ★ R8 S2：高光退彩（白点去彩）+ 趾部底灰（分通道垫底），紧接 fade 之后、暗角之前
        // ★ R8 S5：高光退彩在 PS 图层链上写不进参数（setd 被静默丢弃，真机 ΔC*=0），入口已在面板隐藏；
        //   这里直接跳过，绝不留「看着有层、其实没效果」的空壳层。数学实现保留（前端/烘焙仍在用同一套公式）。
        if (o.hiDesat > 0 && !bw && o.hiDesatLegacy === true) { flHiDesat(grp, o.hiDesat); }
        if (o.toeAmt > 0) { flToeCurve(grp, o.toeAmt, o.toeB); }

        // 5) 暗角（半径 / 羽化 / 中心位置 / 圆度可调）
        if (o.vignette > 0) {
            var vl = flVignette(o.vignette, o.vigRadius, o.vigFeather, o.vigCenterY, o.vigCenterX, o.vigRound);
            vl.move(grp, ElementPlacement.INSIDE);
        }
        // R6 缺陷 8：烧边原来被关在 if (o.vignette > 0) 里 → vignette=0 时勾了「暗房烧边」什么都不发生
        if (o.vigBurn) {
            // 全铺 50% 中灰（SOFTLIGHT 下对中心完全隐形），椭圆反选羽化只把四角填炭灰
            var vb = flVigBurn(o.vigRadius, o.vigFeather, o.vigCenterY, o.vigCenterX, o.vigRound);
            if (vb) { vb.move(grp, ElementPlacement.INSIDE); }
        }

        // 组整体不透明度 = 强度
        grp.opacity = Number(o.strength === undefined ? 100 : o.strength);
        r.layers = grp.layers.length;
        r.group = grp.name;
        return jok("\"group\":" + jstr(r.group) + ",\"layers\":" + r.layers +
                   (r.knee ? ",\"knee\":" + r.knee : "") +
                   (r.gain !== undefined ? ",\"gain\":" + jnum(r.gain) : "") +
                   (r.lutMap ? ",\"lutMap\":" + r.lutMap : "") + (r.exact ? ",\"exact\":1" : ""));
    } catch (e) {
        return jfail("执行失败: " + e.message + "  (line " + e.line + ")");
    }
}

// ---------------------------------------------------------------- 预览
// 预览 = 直接开关「胶片模拟」组的可见性（不改任何像素），适合按住对比
function flGroupVisible(on) {
    if (!hasDoc()) { return jfail("没有打开的文档"); }
    var i, g = null;
    for (i = 0; i < doc().layerSets.length; i++) {
        if (doc().layerSets[i].name.indexOf(GROUP_PREFIX) === 0) { g = doc().layerSets[i]; break; }
    }
    if (!g) { return jfail("当前文档没有胶片组"); }
    g.visible = !!on;
    return jok("\"group\":" + jstr(g.name));
}

// 把当前选中的胶片组拉到 100% 适配窗口，方便看颗粒与光晕
function flFitScreen() {
    if (!hasDoc()) { return jfail("没有打开的文档"); }
    var d = new ActionDescriptor();
    executeAction(stringIDToTypeID("fitOnScreen"), d, DialogModes.NO);
    return jok("\"ok\":1");
}

// ---------------------------------------------------------------- 小图预览（代打样）
// ★ 手感关键：滑杆 / 换片时**不重跑原图**，而是复制一个最长边 420px 的代理文档，
//   在代理上跑同一条 flApply（同算法、同层结构），存成 JPEG 回传给面板。
//   成本 ≈ 原图的 1/800，12000×6752 的图上一次约 1–2 秒；原图只在你点「应用」时才动。
function flPreview(optsJson, maxEdge) {
    if (!hasDoc()) { return jfail("没有打开的文档"); }
    var src = doc();
    var max = Number(maxEdge) || 420;
    var outPath = flCacheDir("work").fsName.replace(/\\/g, "/") + "/filmlab-preview.jpg";   // ★ R8 S3.1
    var dup = null;
    try {
        var lw = src.width.value, lh = src.height.value;
        dup = src.duplicate("FilmLabPreview");
        app.activeDocument = dup;
        var scale = max / Math.max(lw, lh);
        var nw = Math.round(lw * scale), nh = Math.round(lh * scale);
        dup.resizeImage(UnitValue(nw, "px"), UnitValue(nh, "px"), 72, ResampleMethod.BICUBIC);
        var res = flApply(optsJson);
        if (res.indexOf("\"ok\":true") < 0) {
            var msg = res.replace(/^.*"msg":"?/, "").replace(/"?}?$/, "");
            throw new Error(msg);
        }
        var jo = new JPEGSaveOptions();
        jo.quality = 8;
        jo.embedColorProfile = false;
        dup.saveAs(new File(outPath), jo, true, Extension.LOWERCASE);
        dup.close(SaveOptions.DONOTSAVECHANGES);
        dup = null;
        return "{\"ok\":true,\"path\":" + jstr(outPath.replace(/\\/g, "/")) +
               ",\"w\":" + nw + ",\"h\":" + nh + ",\"ts\":" + (new Date()).getTime() + "}";
    } catch (e) {
        if (dup) { try { dup.close(SaveOptions.DONOTSAVECHANGES); } catch (e2) { } }
        if (app.documents.length > 0) { app.activeDocument = src; }
        return jfail("预览失败: " + e.message);
    }
}

// ---------------------------------------------------------------- 基准小图（给前端 Canvas 实时预演用）
// 与 flPreview 的区别：**不套任何 LUT**，只把原图缩到 780px 存一张 JPEG。
// 面板只在「打开窗口 / 换文档 / 手动刷新底图」时调一次，滑杆拖动全部在前端算，不再抢占 PS 视口。
function flSnapshotCore(maxEdge) {
    if (!hasDoc()) { return jfail("没有打开的文档"); }
    if (/\.(arw|dng|cr2|cr3|nef|raf|orf|rw2)$/i.test(String(doc().name))) {
        // 同上：RAW 文档 duplicate → 「复制图像」模态框，预览同样拿不出来
        return jfail("RAW 文档无法生成预览：ACR 派生文档复制会弹「复制图像」。请先另存为 TIFF/JPG 再拖入。");
    }
    var src = doc();
    var max = Number(maxEdge) || 780;
    var outPath = flCacheDir("work").fsName.replace(/\\/g, "/") + "/filmlab-base.jpg";   // ★ R8 S3.1
    var dup = null;
    try {
        var lw = src.width.value, lh = src.height.value;
        dup = src.duplicate("FilmLabBase");
        app.activeDocument = dup;
        var scale = max / Math.max(lw, lh);
        var nw = Math.round(lw * scale), nh = Math.round(lh * scale);
        dup.resizeImage(UnitValue(nw, "px"), UnitValue(nh, "px"), 72, ResampleMethod.BICUBIC);
        var jo = new JPEGSaveOptions();
        jo.quality = 9;
        jo.embedColorProfile = false;
        dup.saveAs(new File(outPath), jo, true, Extension.LOWERCASE);
        dup.close(SaveOptions.DONOTSAVECHANGES);
        dup = null;
        app.activeDocument = src;
        return "{\"ok\":true,\"path\":" + jstr(String(outPath).replace(/\\/g, "/")) +
               ",\"w\":" + nw + ",\"h\":" + nh + ",\"ts\":" + (new Date()).getTime() + "}";
    } catch (e) {
        if (dup) { try { dup.close(SaveOptions.DONOTSAVECHANGES); } catch (e2) { } }
        if (app.documents.length > 0) { try { app.activeDocument = src; } catch (e3) { } }
        return jfail("取底图失败: " + e.message);
    }
}

// 给前端 Canvas 用的 LUT 三通道曲线采样（每 8 级一个点），一次调用、后面全在 JS 里算
function flLutAx(path) {
    var map = flLutDiag(path);
    if (!map) { return jfail("LUT 读不出来（只支持 .3dl / .cube）"); }
    var key = String(path);
    try { key = decodeURIComponent(key); } catch (e) {}
    var ax = _flLutAxCache[key];
    if (!ax) { return jfail("LUT 曲线缓存缺失"); }
    var names = ["r", "g", "b"], parts = [], ch, arr, vals, i;
    for (ch = 0; ch < 3; ch++) {
        arr = ax[names[ch]];
        vals = [];
        for (i = 0; i <= 255; i += 8) { vals.push(arr[i]); }
        vals.push(arr[255]);
        parts.push("\"" + names[ch] + "\":[" + vals.join(",") + "]");
    }
    return jok(parts.join(","));
}

// ---------------------------------------------------------------- 移除
function flRemoveApplied() {
    if (!hasDoc()) { return jfail("没有打开的文档"); }
    var n = 0, i;
    for (i = doc().layerSets.length - 1; i >= 0; i--) {
        if (doc().layerSets[i].name.indexOf(GROUP_PREFIX) === 0) {
            doc().layerSets[i].remove();
            n++;
        }
    }
    return jok("\"removed\":" + n);
}

// ---------------------------------------------------------------- 自检
function flSelfTest() {
    var log = [];
    try {
        app.documents.add(UnitValue(1200, "px"), UnitValue(800, "px"), 72, "FilmLabTest", NewDocumentMode.RGB, DocumentFill.WHITE);
        // 造图：50% 灰底 + 中间一块高光，方便看出肩部压缩与光晕
        var g = doc().artLayers.add();
        g.name = "灰底+高光";
        doc().activeLayer = g;
        var c1 = new SolidColor();
        c1.rgb.red = 128; c1.rgb.green = 128; c1.rgb.blue = 128;
        doc().selection.selectAll();
        doc().selection.fill(c1);
        var w = doc().width.value, h = doc().height.value;
        var pts = flEllipsePoints(w / 2, h / 2, w * 0.20, h * 0.28, 64);
        doc().selection.select(pts, SelectionType.REPLACE, Math.min(w, h) * 0.03, true);
        var c2 = new SolidColor();
        c2.rgb.red = 255; c2.rgb.green = 255; c2.rgb.blue = 255;
        doc().selection.fill(c2);
        doc().selection.deselect();
        log.push("doc created");

        // 找一支 400H 的 LUT
        var f = new Folder(LUT_DIR).getFiles("400h+1.3dl");
        var lut = f.length ? f[0].fsName : null;
        if (!lut) { return jfail("找不到 400h+1.3dl"); }
        log.push("lut=" + lut);

        var res = flApply("{\"name\":\"400H\",\"lut\":" + jstr(lut) +
            ",\"lutOpacity\":100,\"tone\":3,\"halation\":70,\"halRadius\":30," +
            "\"grain\":18,\"grainMono\":true,\"vignette\":60,\"strength\":100}");
        log.push("apply -> " + res);
        if (res.indexOf("\"ok\":true") < 0) { return "{\"ok\":false,\"log\":" + jstr(log.join(" | ")) + "}"; }

        // 组内图层类型统计，确认 Color Lookup 真的建出来了
        var grp = doc().layerSets[0];
        var kinds = [], i;
        for (i = 0; i < grp.layers.length; i++) { kinds.push(grp.layers[i].name + ":" + grp.layers[i].kind); }
        log.push("layers=" + kinds.join(", "));
        return "{\"ok\":true,\"log\":" + jstr(log.join(" | ")) + "}";
    } catch (e) {
        return "{\"ok\":false,\"msg\":" + jstr(e.message + " line " + e.line) + ",\"log\":" + jstr(log.join(" | ")) + "}";
    }
}

// ---------------------------------------------------------------- 批量冲洗（一次一张，可中断）
// 设计：flBatchStart 只列清单；flBatchStep 处理一张就返回进度。
// 这样 CEP 的 evalScript 不会长时间阻塞，面板能显示进度、也能点「停止」。
var _flBatch = null;

function flPickFolder(title) {
    var f = Folder.selectDialog(title || "选择文件夹");
    if (!f) { return jfail("已取消"); }
    return jok("\"path\":" + jstr(String(f.fsName).replace(/\\/g, "/")));
}

// R6：拖拽/静默打开任意图（含 RAW）。PS 27.4 实测：displayDialogs=NO 下 app.open(.ARW)
// 不弹 Camera Raw 对话框、约 1.4s 出 RGB/8 文档，高光未提前压死（p95≈238）
function flOpenPath(pathStr) {
    if (!pathStr) { return jfail("没有路径"); }
    var f = new File(pathStr);
    if (!f.exists) { return jfail("文件不存在: " + pathStr); }
    var raw = /\.(arw|dng|cr2|cr3|nef|raf|orf|rw2|srf|sr2)$/i.test(String(pathStr));
    var d = null;
    try {
        app.displayDialogs = DialogModes.NO;
        d = app.open(f, raw ? OpenDocumentType.CAMERARAW : OpenDocumentType.ANY);
    } catch (e1) {
        try { d = app.open(f); } catch (e2) { app.displayDialogs = DialogModes.ALL; return jfail("打不开: " + e2.message); }
    } finally {
        app.displayDialogs = DialogModes.ALL;
    }
    if (!d) { return jfail("打不开（RAW 需要 ACR 插件）"); }
    app.activeDocument = d;
    // LibRaw(dcraw_emu) 产出的 TIFF 带 "sRGB gamma 2.222 toe slope 4.5" 私有 ICC，
    // PS 27.4 存 TIFF 时会因此弹「存储副本」→ 解码图先指派标准 sRGB（像素不变，只换标记）
    if (String(d.name).indexOf("flraw_") === 0) {
        // 指派 sRGB 必须静默做，否则 PS 会弹「指定配置文件」模态框
        try { app.displayDialogs = DialogModes.NO; } catch (eD) { }
        try { d.colorProfileName = "sRGB IEC61966-2.1"; } catch (eP) { }
        try { app.displayDialogs = DialogModes.ALL; } catch (eD2) { }
    }
    return jok("\"name\":" + jstr(d.name) + ",\"w\":" + d.width.value + ",\"h\":" + d.height.value +
               ",\"raw\":" + (raw ? 1 : 0) + ",\"path\":" + jstr(String(f.fsName).replace(/\\/g, "/")));
}

function flBatchStart(inDir, outDir, optsJson, fmt) {
    if (!inDir || !outDir) { return jfail("输入/输出文件夹没填"); }
    var fin = new Folder(inDir), fout = new Folder(outDir);
    if (!fin.exists) { return jfail("输入文件夹不存在: " + inDir); }
    if (String(fin.fsName).toLowerCase() === String(fout.fsName).toLowerCase()) {
        return jfail("输出不能和输入同一个目录（会覆盖原图）");
    }
    if (!fout.exists) { if (!fout.create()) { return jfail("建不了输出文件夹"); } }
    // v2.8：格式筛选（all / jpg / png / tif / psd），只处理匹配的文件
    var okRe;
    if (fmt === "jpg") { okRe = /\.(jpe?g)$/i; }
    else if (fmt === "png") { okRe = /\.png$/i; }
    else if (fmt === "tif") { okRe = /\.(tif|tiff)$/i; }
    else if (fmt === "psd") { okRe = /\.psd$/i; }
    else if (fmt === "raw") { okRe = /\.(arw|dng|cr2|cr3|nef|raf|orf|rw2)$/i; }
    else { okRe = /\.(jpe?g|png|tiff?|psd)$/i; }
    var files = fin.getFiles(), list = [], i;
    for (i = 0; i < files.length; i++) {
        if (!(files[i] instanceof File)) { continue; }
        if (!okRe.test(files[i].name)) { continue; }
        list.push(String(files[i].fsName));
    }
    _flBatch = { list: list, i: 0, out: String(fout.fsName), opts: optsJson,
                 ok: 0, skip: 0, fail: 0, errors: [] };
    return jok("\"total\":" + list.length + ",\"out\":" + jstr(String(fout.fsName).replace(/\\/g, "/")));
}

// R6 缺陷 7：RAW 批量。Panel 侧先用 fl_photo.decodeRaw 把 ARW 解成干净的 8bit TIFF（无 ICC），
//   这里只负责「开图 → 调色 → 存 JPG → 关图」，每张跑完由 Panel 立刻删掉临时 TIFF。
function flBatchRawOne(pathJson, outDir, optsJson, origBaseJson) {
    var src = eval("(" + pathJson + ")");
    if (!src) { return jfail("没有文件路径"); }
    var f = new File(src);
    if (!f.exists) { return jfail("解码后的文件不存在: " + src); }
    // R6 收口（真 Bug）：输出名必须用**原 RAW 文件名**，不能拿解码临时文件名（flraw_时间戳）。
    //   原来只从 f.name 取 base → 批量出来一堆 flraw_1795….jpg，且重跑时同名判断永远不命中、无法跳过。
    var origBase = "";
    try { origBase = String(eval("(" + origBaseJson + ")")); } catch (eOB) { origBase = ""; }
    // ExtendScript 的正则字面量里不能出现引号（`/[\\/:*?"<>|]/` 会直接报「应为: )」），
    // 所以拆两步清非法字符。
    var base = origBase.replace(/[\\\/:*?<>|]/g, "").replace(/"/g, "").replace(/\.(arw|dng|cr2|cr3|nef|raf|orf|rw2)$/i, "");
    if (!base) { base = String(f.name).replace(/\.[^.\/]*$/, ""); }
    var outDirF = new Folder(outDir);
    if (!outDirF.exists) { if (!outDirF.create()) { return jfail("建不了输出文件夹"); } }
    var outPath = String(outDirF.fsName) + "/" + base + ".jpg";
    if (new File(outPath).exists) {
        return jok("\"status\":\"skip\",\"name\":" + jstr(base));
    }
    var d = null;
    try {
        app.displayDialogs = DialogModes.NO;
        d = app.open(f);
        if (!d) { throw new Error("打不开解码后的 TIFF"); }
        // R6 收口：这里原来对解码 TIFF 执行 `d.colorProfileName = "sRGB IEC61966-2.1"`（指定配置文件）。
        //   实测在 PS 27.4 批量里会连带触发「某些文件属性可能无法写入」+「TIFF 选项」两个模态框，
        //   把整批卡死；解码器（decodeRaw）写出的 TIFF 本身已是 sRGB，这里不再重复指定。
        app.activeDocument = d;
        var ar = flApply(optsJson);
        if (String(ar).indexOf("\"ok\":true") < 0) { throw new Error("调色失败 " + String(ar).slice(0, 60)); }
        // R6 收口（真 Bug）：saveAs(asCopy=true) 会弹「存储副本 / 某些文件属性可能无法写入」，
        //   批量里一张一套对话框，等于把批次卡死（实测第一张就停在警告框上）。
        //   改用「导出为 Web 所用格式」写 JPEG：不改文档、无任何对话框、同名文件直接覆盖（跳过逻辑已在上面拦）。
        var jo = new ExportOptionsSaveForWeb();
        jo.format = SaveDocumentType.JPEG;
        jo.quality = 90;
        jo.includeProfile = true;
        app.displayDialogs = DialogModes.NO;
        d.exportDocument(new File(outPath), ExportType.SAVEFORWEB, jo);
        // 关键 1：先关文档再恢复 DialogModes。反过来的话（先恢复 ALL 再 close），
        //   带改动的文档 close 会弹 PSDialogBox 模态框（实测整批卡在第一张，3 分钟不动）。
        // 关键 2（R6 复验新增）：exportDocument(SAVEFORWEB) 收尾会把 app.displayDialogs
        //   还原成调用前的值（ALL），于是 close 时又变成 ALL → 仍弹「要在关闭之前保存…吗」。
        //   实测：所以必须在 export 之后再压一次 NO，close 才不会弹。
        app.displayDialogs = DialogModes.NO;
        d.close(SaveOptions.DONOTSAVECHANGES);
        app.displayDialogs = DialogModes.ALL;
        return jok("\"status\":\"ok\",\"name\":" + jstr(base) + ",\"out\":" + jstr(String(outPath).replace(/\\/g, "/")));
    } catch (e) {
        // 失败分支同样「先 close 再恢复 ALL」，否则错误也被保存确认框二次卡住。
        try { app.displayDialogs = DialogModes.NO; } catch (eD0) { }
        try { if (d) { d.close(SaveOptions.DONOTSAVECHANGES); } } catch (e2) { }
        try { app.displayDialogs = DialogModes.ALL; } catch (eD) { }
        return jfail("冲洗失败: " + e.message);
    }
}

function flBatchSkip() {
    if (!_flBatch) { return jfail("没有进行中的批次"); }
    _flBatch.skipNext = true;
    return jok("\"pending\":1");
}
function flBatchStep() {
    if (!_flBatch) { return jfail("没有进行中的批次"); }
    var b = _flBatch;
    if (b.i >= b.list.length) {
        var doneMsg = "\"done\":" + b.i + ",\"total\":" + b.list.length +
                      ",\"doneOk\":" + b.ok + ",\"skipped\":" + b.skip + ",\"failed\":" + b.fail +
                      ",\"finished\":1,\"errors\":" + jstr(b.errors.join(" | "));
        _flBatch = null;
        return jok(doneMsg);
    }
    var src = b.list[b.i]; b.i++;
    if (b.skipNext) {
        b.skipNext = false; b.skip++;
        return jok("\"done\":" + b.i + ",\"total\":" + b.list.length +
                   ",\"doneOk\":" + b.ok + ",\"skipped\":" + b.skip + ",\"failed\":" + b.fail +
                   ",\"name\":" + jstr(String(src).replace(/^.*[\\\/]/, "")) + ",\"status\":\"skip-user\"");
    }
    var base = src.replace(/^.*[\\\/]/, "").replace(/\.[^.\/]*$/, "");
    var outPath = b.out + "/" + base + ".jpg";
    var status = "ok", msg = "", d = null;
    if (new File(outPath).exists) {
        b.skip++; status = "skip";
        return jok("\"done\":" + b.i + ",\"total\":" + b.list.length +
                   ",\"doneOk\":" + b.ok + ",\"skipped\":" + b.skip + ",\"failed\":" + b.fail +
                   ",\"name\":" + jstr(base) + ",\"status\":" + jstr(status));
    }
    try {
        app.displayDialogs = DialogModes.NO;
        d = app.open(new File(src));
        if (!d) { throw new Error("打不开文件"); }
        app.activeDocument = d;
        var ar = flApply(b.opts);
        if (String(ar).indexOf("\"ok\":true") < 0) {
            throw new Error("调色失败 " + String(ar).slice(0, 80));
        }
        var jo = new JPEGSaveOptions();
        jo.quality = 10;
        jo.embedColorProfile = true;
        d.saveAs(new File(outPath), jo, true, Extension.LOWERCASE);
        d.close(SaveOptions.DONOTSAVECHANGES);
        d = null;
        b.ok++;
    } catch (e) {
        b.fail++; status = "fail"; msg = e.message;
        if (b.errors.length < 8) { b.errors.push(base + ": " + e.message); }
        if (d) { try { d.close(SaveOptions.DONOTSAVECHANGES); } catch (e2) { } }
    } finally {
        app.displayDialogs = DialogModes.ALL;
    }
    return jok("\"done\":" + b.i + ",\"total\":" + b.list.length +
               ",\"doneOk\":" + b.ok + ",\"skipped\":" + b.skip + ",\"failed\":" + b.fail +
               ",\"name\":" + jstr(base) + ",\"status\":" + jstr(status) +
               (msg ? ",\"msg\":" + jstr(msg) : ""));
}

function flBatchCancel() {
    var had = (_flBatch ? _flBatch.i : 0);
    _flBatch = null;
    return jok("\"stoppedAt\":" + had);
}

// ---------------------------------------------------------------- 目录
function flLutDir() { return LUT_DIR; }

// —— 单步撤销包裹：PS 27.4 支持 suspendHistory，整组一次 Ctrl+Z —— 
var _flApplyJson = null, _flResult = null;
function flApplySuspended() {
    try { _flResult = flApplyCore(_flApplyJson); } catch (e) { _flResult = jfail("执行失败: " + e.message); }
    return _flResult;
}
function flGroupDump() {
    // 返回「胶片模拟」组内真实层序（PS 索引 0 = 最上层），供真机验收核对
    if (!hasDoc()) { return jfail("没有打开的文档"); }
    var grp = null, i;
    for (i = 0; i < doc().layers.length; i++) {
        var L = doc().layers[i];
        var nm = String(L.name);
        if (nm.indexOf(GROUP_PREFIX) === 0 && L.typename === "LayerSet") { grp = L; break; }
    }
    if (!grp) { return jfail("没找到「胶片模拟」组"); }
    var arr = [], j;
    for (j = 0; j < grp.layers.length; j++) {
        arr.push("{\"i\":" + j + ",\"name\":" + jstr(String(grp.layers[j].name)) +
                 ",\"kind\":\"" + String(grp.layers[j].typename) + "\"" +
                 ",\"opacity\":" + Math.round(Number(grp.layers[j].opacity)) +
                 ",\"blend\":\"" + String(grp.layers[j].blendMode) + "\"}");
    }
    return jok("\"group\":" + jstr(String(grp.name)) + ",\"count\":" + grp.layers.length +
               ",\"topToBottom\":[" + arr.join(",") + "]");
}

function flApply(optsJson) {
    if (!hasDoc()) { return jfail("没有打开的文档"); }
    // R6：flOpenPath 收尾会把 displayDialogs 恢复成 ALL，之后 layerSets.add() 会弹「新建组」，
    //   模态框一起，DoJavaScript 全挂（报「用户取消了操作」）。这里强制静默，结束时还原。
    var _ddA = app.displayDialogs;
    app.displayDialogs = DialogModes.NO;
    try {
        _flApplyJson = optsJson; _flResult = null;
        try {
            doc().suspendHistory("胶片模拟", "flApplySuspended()");
        } catch (e) {
            return flApplyCore(optsJson);          // 不支持 → 回退直调
        }
        return _flResult || jfail("没有返回结果");
    } finally {
        try { app.displayDialogs = _ddA; } catch (eDD) { }
    }
}