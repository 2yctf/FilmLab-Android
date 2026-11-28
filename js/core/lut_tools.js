/**
 * FilmLab Core · 3D LUT 工具与仿色匹配引擎（零 PS、零 Node、零 DOM 依赖）
 * -------------------------------------------------------------------------
 * 涵盖：
 * 1. .cube / .3dl 解析、三轴自动识别（rfb/gfast/bfast）、标准化网格构建
 * 2. Kang 六分支四面体插值（tetraAt）与 WebGL1 2D-Strip（N²×N）纹理打包
 * 3. 双 LUT Cross-Lab 混釀（均匀 / 暗部A高光B分段）与高精度 .cube 导出
 * 4. Reinhard lαβ 参考图仿色合成（17³ 网格）与本地 LUT 库 TOP 3 相似度检索
 * 5. 便携配方码编解码（支持 FL2- 与兼容 SS1- Base64Url 格式）
 */
(function (root) {
  "use strict";

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  function smoothstep(e0, e1, x) {
    var t = clamp((x - e0) / (e1 - e0), 0, 1);
    return t * t * (3 - 2 * t);
  }

  // ---------------- 1. LUT 解析与网格构建 ----------------

  /**
   * 解析 .cube 或 .3dl 文本，返回 { title, size, raw, scale }。
   */
  function parseLutText(txt, isCube) {
    var lines = String(txt || "").split(/\r?\n/);
    var size = 0;
    var maxV = 0;
    var title = "";
    var nums = [];
    var i, m, p, a, b, c;

    for (i = 0; i < lines.length; i++) {
      var s = lines[i].trim();
      if (!s || s.charAt(0) === "#") { continue; }
      if (isCube || /^LUT_3D_SIZE\b/i.test(s) || /^TITLE\b/i.test(s) || /^DOMAIN_/i.test(s)) {
        if ((m = /^LUT_3D_SIZE\s+(\d+)/i.exec(s))) { size = +m[1]; continue; }
        if ((m = /^TITLE\s+"([^"]+)"/i.exec(s))) { title = m[1]; continue; }
        if (/^(DOMAIN_|TITLE)/i.test(s)) { continue; }
      }
      p = s.split(/\s+/);
      if (p.length !== 3) { continue; }
      a = +p[0]; b = +p[1]; c = +p[2];
      if (!isFinite(a) || !isFinite(b) || !isFinite(c)) { continue; }
      nums.push(a, b, c);
      if (a > maxV) { maxV = a; }
      if (b > maxV) { maxV = b; }
      if (c > maxV) { maxV = c; }
    }

    var n = nums.length / 3;
    if (!size && n > 0) { size = Math.round(Math.pow(n, 1 / 3)); }
    if (!size || size * size * size !== n) {
      throw new Error("无效的 3D LUT 数据（点数 " + n + " 与尺寸 " + size + " 不匹配）");
    }
    return {
      title: title,
      size: size,
      raw: nums,
      scale: (maxV > 1.5) ? (255 / maxV) : 255
    };
  }

  /**
   * 根据相邻条目沿 R/G/B 跳变幅度自动判断 3D LUT 轴序（rfb / gfast / bfast）。
   */
  function chooseOrder(raw) {
    var d = [0, 0, 0], i, mx = 0;
    for (i = 0; i + 5 < raw.length; i += 3) {
      d[0] += Math.abs(raw[i + 3] - raw[i]);
      d[1] += Math.abs(raw[i + 4] - raw[i + 1]);
      d[2] += Math.abs(raw[i + 5] - raw[i + 2]);
    }
    for (i = 1; i < 3; i++) {
      if (d[i] > d[mx]) { mx = i; }
    }
    return ["rfb", "gfast", "bfast"][mx];
  }

  /**
   * 将原始 LUT 数组归一为标准网格 { size, data: Float32Array(0..255) }，
   * 内存布局固定为：R 最快、G 次之、B 最慢 -> ((b * N + g) * N + r) * 3。
   */
  function buildGrid(raw, size, scale, orderKey) {
    var key = orderKey || chooseOrder(raw);
    var total = size * size * size;
    var data = new Float32Array(total * 3);
    var idx, f, m, s, r0, g0, b0, o;

    for (idx = 0; idx < total; idx++) {
      f = idx % size;
      m = Math.floor(idx / size) % size;
      s = Math.floor(idx / (size * size));
      if (key === "rfb") { r0 = f; g0 = m; b0 = s; }
      else if (key === "gfast") { g0 = f; r0 = m; b0 = s; }
      else { b0 = f; g0 = m; r0 = s; }
      o = ((b0 * size + g0) * size + r0) * 3;
      data[o] = raw[idx * 3] * scale;
      data[o + 1] = raw[idx * 3 + 1] * scale;
      data[o + 2] = raw[idx * 3 + 2] * scale;
    }
    return { size: size, data: data };
  }

  function parseLutToGrid(txt, isCube) {
    var parsed = parseLutText(txt, isCube);
    var grid = buildGrid(parsed.raw, parsed.size, parsed.scale);
    grid.title = parsed.title || "";
    return grid;
  }

  // ---------------- 2. Kang 六分支四面体插值 & 2D-Strip 打包 ----------------

  function offIdx(n, i, j, k) {
    return ((k * n + j) * n + i) * 3;
  }

  /**
   * 3D LUT Kang 六分支四面体插值（输入输出域均在 0..255）。
   */
  function tetraAt(grid, r, g, b, out) {
    var n = grid.size, d = grid.data, mx = n - 1;
    var fr = clamp(r, 0, 255) / 255 * mx;
    var fg = clamp(g, 0, 255) / 255 * mx;
    var fb = clamp(b, 0, 255) / 255 * mx;
    var i0 = Math.min(mx - 1, Math.floor(fr));
    var j0 = Math.min(mx - 1, Math.floor(fg));
    var k0 = Math.min(mx - 1, Math.floor(fb));
    var dr = fr - i0, dg = fg - j0, db = fb - k0;
    var A = offIdx(n, i0, j0, k0);
    var D = offIdx(n, i0 + 1, j0 + 1, k0 + 1);
    var B, C, wA, wB, wC, wD;

    if (dr >= dg) {
      if (dg >= db) {
        B = offIdx(n, i0 + 1, j0, k0); C = offIdx(n, i0 + 1, j0 + 1, k0);
        wA = 1 - dr; wB = dr - dg; wC = dg - db; wD = db;
      } else if (dr >= db) {
        B = offIdx(n, i0 + 1, j0, k0); C = offIdx(n, i0 + 1, j0, k0 + 1);
        wA = 1 - dr; wB = dr - db; wC = db - dg; wD = dg;
      } else {
        B = offIdx(n, i0, j0, k0 + 1); C = offIdx(n, i0 + 1, j0, k0 + 1);
        wA = 1 - db; wB = db - dr; wC = dr - dg; wD = dg;
      }
    } else {
      if (db >= dg) {
        B = offIdx(n, i0, j0, k0 + 1); C = offIdx(n, i0, j0 + 1, k0 + 1);
        wA = 1 - db; wB = db - dg; wC = dg - dr; wD = dr;
      } else if (db >= dr) {
        B = offIdx(n, i0, j0 + 1, k0); C = offIdx(n, i0, j0 + 1, k0 + 1);
        wA = 1 - dg; wB = dg - db; wC = db - dr; wD = dr;
      } else {
        B = offIdx(n, i0, j0 + 1, k0); C = offIdx(n, i0 + 1, j0 + 1, k0);
        wA = 1 - dg; wB = dg - dr; wC = dr - db; wD = db;
      }
    }

    var res = out || [0, 0, 0];
    res[0] = d[A] * wA + d[B] * wB + d[C] * wC + d[D] * wD;
    res[1] = d[A + 1] * wA + d[B + 1] * wB + d[C + 1] * wC + d[D + 1] * wD;
    res[2] = d[A + 2] * wA + d[B + 2] * wB + d[C + 2] * wC + d[D + 2] * wD;
    return res;
  }

  /**
   * 将标准 Float32Array 网格转换为 WebGL1 2D-Strip 纹理（宽 N*N，高 N，Uint8Array）。
   * 纹理排布：x = b * N + r，y = g（需配合 UNPACK_FLIP_Y_WEBGL = false 上传）。
   */
  function gridToStrip(grid) {
    var N = grid.size, src = grid.data, rowStride = N * N;
    var strip = new Uint8Array(N * N * N * 3);
    var b, g, r, sIdx, dIdx;

    for (b = 0; b < N; b++) {
      for (g = 0; g < N; g++) {
        for (r = 0; r < N; r++) {
          sIdx = ((b * N + g) * N + r) * 3;
          dIdx = (b * N + r + g * rowStride) * 3;
          strip[dIdx] = Math.round(clamp(src[sIdx], 0, 255));
          strip[dIdx + 1] = Math.round(clamp(src[sIdx + 1], 0, 255));
          strip[dIdx + 2] = Math.round(clamp(src[sIdx + 2], 0, 255));
        }
      }
    }
    return { size: N, strip: strip };
  }

  /**
   * 从紧凑 Uint8 原始数据（例如打包的 base64 RGB 字节流，R-fastest）转为标准化 Float32 网格。
   */
  function uint8RgbToGrid(u8, size) {
    var total = size * size * size;
    if (!u8 || u8.length !== total * 3) {
      throw new Error("Uint8 LUT 长度与尺寸 " + size + " 不匹配");
    }
    var data = new Float32Array(total * 3);
    for (var i = 0; i < data.length; i++) { data[i] = u8[i]; }
    return { size: size, data: data };
  }

  // ---------------- 3. 双 LUT Cross-Lab 混釀与高精度 .cube 导出 ----------------

  /**
   * 双 LUT Cross-Lab 混釀：支持均匀混合（mix）与暗部 A / 高光 B 分段混合（split）。
   * 相比简单最近邻取样，统一使用 tetraAt 四面体插值后再采样输出。
   */
  function blendDualGrid(gridA, gridB, opts) {
    opts = opts || {};
    var N = opts.size || Math.min(33, Math.max(gridA.size, gridB.size));
    var mixAmt = clamp(opts.mix === undefined ? 0.5 : Number(opts.mix), 0, 1);
    var splitMode = opts.mode === "split";
    var out = new Float32Array(N * N * N * 3);
    var cA = [0, 0, 0], cB = [0, 0, 0];
    var bi, gi, ri, r, g, b, lum, w2, idx = 0;

    for (bi = 0; bi < N; bi++) {
      b = bi * 255 / (N - 1);
      for (gi = 0; gi < N; gi++) {
        g = gi * 255 / (N - 1);
        for (ri = 0; ri < N; ri++) {
          r = ri * 255 / (N - 1);
          tetraAt(gridA, r, g, b, cA);
          tetraAt(gridB, r, g, b, cB);
          w2 = mixAmt;
          if (splitMode) {
            lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
            w2 = smoothstep(0.18, 0.82, lum) * Math.min(1, mixAmt * 1.4);
          }
          out[idx++] = cA[0] * (1 - w2) + cB[0] * w2;
          out[idx++] = cA[1] * (1 - w2) + cB[1] * w2;
          out[idx++] = cA[2] * (1 - w2) + cB[2] * w2;
        }
      }
    }
    return { size: N, data: out };
  }

  /**
   * 将任意标准 3D 网格（或 33³ 烘焙网格）序列化为标准 Adobe .cube 文本。
   */
  function exportCubeText(grid, title) {
    var N = grid.size, d = grid.data;
    var lines = [
      "# Generated by FilmLab Core (Tetrahedral Baked)",
      "TITLE \"" + String(title || "FilmLab_Custom").replace(/"/g, "'") + "\"",
      "LUT_3D_SIZE " + N,
      "DOMAIN_MIN 0.0 0.0 0.0",
      "DOMAIN_MAX 1.0 1.0 1.0"
    ];
    for (var i = 0; i < d.length; i += 3) {
      lines.push(
        clamp(d[i] / 255, 0, 1).toFixed(5) + " " +
        clamp(d[i + 1] / 255, 0, 1).toFixed(5) + " " +
        clamp(d[i + 2] / 255, 0, 1).toFixed(5)
      );
    }
    return lines.join("\n") + "\n";
  }

  // ---------------- 4. Reinhard lαβ 参考图仿色与 TOP 3 胶片匹配 ----------------

  function srgbToLin(c) {
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }

  function linToSrgb(c) {
    var x = clamp(c, 0, 1);
    return x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
  }

  function rgbToLab(r, g, b) {
    var rl = srgbToLin(r), gl = srgbToLin(g), bl = srgbToLin(b);
    var L = Math.max(1e-4, 0.3811 * rl + 0.5783 * gl + 0.0402 * bl);
    var M = Math.max(1e-4, 0.1967 * rl + 0.7244 * gl + 0.0782 * bl);
    var S = Math.max(1e-4, 0.0241 * rl + 0.1288 * gl + 0.8444 * bl);
    var l = Math.log(L) / Math.LN10;
    var m = Math.log(M) / Math.LN10;
    var s = Math.log(S) / Math.LN10;
    return [
      0.57735027 * (l + m + s),
      0.40824829 * (l + m - 2 * s),
      0.70710678 * (l - m)
    ];
  }

  function labToRgb(l, a, b) {
    var ll = 0.57735027 * l + 0.40824829 * a + 0.70710678 * b;
    var mm = 0.57735027 * l + 0.40824829 * a - 0.70710678 * b;
    var ss = 0.57735027 * l - 0.81649658 * a;
    var L = Math.pow(10, ll), M = Math.pow(10, mm), S = Math.pow(10, ss);
    var rl = 4.4679 * L - 3.5873 * M + 0.1193 * S;
    var gl = -1.2186 * L + 2.3809 * M - 0.1624 * S;
    var bl = 0.0497 * L - 0.2439 * M + 1.2045 * S;
    return [linToSrgb(rl), linToSrgb(gl), linToSrgb(bl)];
  }

  /**
   * 对采样图（推荐 96×96 RGBA Uint8Array）统计 lαβ 均值/标准差、p05/p95 与 5 档影调色板。
   */
  function analyzeRgbaStats(rgba, pixelCount) {
    var n = pixelCount;
    var ls = new Float32Array(n), as = new Float32Array(n), bs = new Float32Array(n);
    var lumas = new Float32Array(n);
    var buckets = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];
    var s0 = 0, s1 = 0, s2 = 0, i, r, g, b, lab, lum, bi;

    for (i = 0; i < n; i++) {
      r = rgba[i * 4] / 255;
      g = rgba[i * 4 + 1] / 255;
      b = rgba[i * 4 + 2] / 255;
      lab = rgbToLab(r, g, b);
      ls[i] = lab[0]; as[i] = lab[1]; bs[i] = lab[2];
      s0 += lab[0]; s1 += lab[1]; s2 += lab[2];
      lum = 0.299 * r + 0.587 * g + 0.114 * b;
      lumas[i] = lum;
      bi = Math.min(4, Math.floor(lum * 5));
      buckets[bi][0] += r; buckets[bi][1] += g; buckets[bi][2] += b; buckets[bi][3] += 1;
    }

    var m0 = s0 / n, m1 = s1 / n, m2 = s2 / n;
    var v0 = 0, v1 = 0, v2 = 0;
    for (i = 0; i < n; i++) {
      v0 += (ls[i] - m0) * (ls[i] - m0);
      v1 += (as[i] - m1) * (as[i] - m1);
      v2 += (bs[i] - m2) * (bs[i] - m2);
    }

    var sortedL = Array.prototype.slice.call(lumas).sort(function (x, y) { return x - y; });
    var swatches = buckets.map(function (bk) {
      if (!bk[3]) { return "rgb(30,28,26)"; }
      return "rgb(" + Math.round(bk[0] / bk[3] * 255) + "," +
        Math.round(bk[1] / bk[3] * 255) + "," + Math.round(bk[2] / bk[3] * 255) + ")";
    });

    return {
      mean: [m0, m1, m2],
      std: [Math.sqrt(v0 / n), Math.sqrt(v1 / n), Math.sqrt(v2 / n)],
      p05: sortedL[Math.floor(n * 0.05)] || 0,
      p95: sortedL[Math.floor(n * 0.95)] || 1,
      swatches: swatches
    };
  }

  /**
   * 按源图与参考图的 lαβ 统计特性合成 17³ 仿色 3D LUT（返回标准 0..255 Float32 网格）。
   */
  function synthesizeMatchedGrid(srcStats, refStats, gridSize) {
    var N = gridSize || 17;
    var data = new Float32Array(N * N * N * 3);
    var r0 = clamp(refStats.std[0] / Math.max(srcStats.std[0], 0.08), 0.55, 1.75);
    var r1 = clamp(refStats.std[1] / Math.max(srcStats.std[1], 0.025), 0.0, 1.85);
    var r2 = clamp(refStats.std[2] / Math.max(srcStats.std[2], 0.025), 0.0, 1.85);
    var isMono = refStats.std[1] < 0.022 && refStats.std[2] < 0.022;
    var blackFloor = clamp(refStats.p05 - 0.02, 0, 0.14);
    var idx = 0, bi, gi, ri, r, g, b, lab, nl, na, nb, rgb;

    for (bi = 0; bi < N; bi++) {
      b = bi / (N - 1);
      for (gi = 0; gi < N; gi++) {
        g = gi / (N - 1);
        for (ri = 0; ri < N; ri++) {
          r = ri / (N - 1);
          lab = rgbToLab(r, g, b);
          nl = (lab[0] - srcStats.mean[0]) * (1 + (r0 - 1) * 0.72) +
               srcStats.mean[0] + (refStats.mean[0] - srcStats.mean[0]) * 0.78;
          na = isMono ? refStats.mean[1] : (lab[1] - srcStats.mean[1]) * r1 + refStats.mean[1];
          nb = isMono ? refStats.mean[2] : (lab[2] - srcStats.mean[2]) * r2 + refStats.mean[2];
          rgb = labToRgb(nl, na, nb);
          if (blackFloor > 0.005) {
            rgb[0] = rgb[0] * (1 - blackFloor) + blackFloor;
            rgb[1] = rgb[1] * (1 - blackFloor) + blackFloor;
            rgb[2] = rgb[2] * (1 - blackFloor) + blackFloor;
          }
          data[idx++] = clamp(rgb[0], 0, 1) * 255;
          data[idx++] = clamp(rgb[1], 0, 1) * 255;
          data[idx++] = clamp(rgb[2], 0, 1) * 255;
        }
      }
    }
    return { size: N, data: data, blackFloor: blackFloor, isMono: isMono };
  }

  var MATCH_PROBES = [
    [0.12, 0.12, 0.14], [0.25, 0.22, 0.20], [0.50, 0.50, 0.50],
    [0.78, 0.74, 0.70], [0.90, 0.88, 0.86], [0.76, 0.56, 0.44],
    [0.24, 0.48, 0.26], [0.22, 0.44, 0.72], [0.72, 0.26, 0.22]
  ];

  /**
   * 对目标 LUT 网格与候选 LUT 库（每项需能经 getGrid(item) 取回标准网格）计算 9 探针欧氏距离并返回 Top K。
   */
  function findTopArchiveMatches(targetGrid, archiveItems, getGrid, topK) {
    var kMax = topK || 3;
    var targets = MATCH_PROBES.map(function (pr) {
      return tetraAt(targetGrid, pr[0] * 255, pr[1] * 255, pr[2] * 255);
    });
    var scored = [], probeOut = [0, 0, 0];

    for (var i = 0; i < archiveItems.length; i++) {
      var item = archiveItems[i];
      var g = getGrid(item);
      if (!g || !g.data) { continue; }
      var dist = 0;
      for (var k = 0; k < MATCH_PROBES.length; k++) {
        var pr = MATCH_PROBES[k];
        tetraAt(g, pr[0] * 255, pr[1] * 255, pr[2] * 255, probeOut);
        var dr = (probeOut[0] - targets[k][0]) / 255;
        var dg = (probeOut[1] - targets[k][1]) / 255;
        var db = (probeOut[2] - targets[k][2]) / 255;
        dist += Math.sqrt(dr * dr + dg * dg + db * db);
      }
      var avgDist = dist / MATCH_PROBES.length;
      var sim = Math.max(40, Math.min(99, Math.round((1 - avgDist / 0.75) * 100)));
      scored.push({ item: item, dist: avgDist, sim: sim });
    }
    scored.sort(function (a, b) { return a.dist - b.dist; });
    return scored.slice(0, kMax);
  }

  /**
   * 取目标网格的 9 探针指纹（RGB 0..255），用于和 lut_index.js 里的库指纹直接比对。
   */
  function probeVector(targetGrid) {
    var out = [], c = [0, 0, 0];
    for (var k = 0; k < MATCH_PROBES.length; k++) {
      var pr = MATCH_PROBES[k];
      tetraAt(targetGrid, pr[0] * 255, pr[1] * 255, pr[2] * 255, c);
      out.push([c[0], c[1], c[2]]);
    }
    return out;
  }

  /**
   * 本地库指纹索引 TOP K（index 条目形如 { n: 名称, p: [[r,g,b],...] }）。
   * 评分口径与 findTopArchiveMatches 一致，sim 落在 40..99。
   */
  function rankIndex(vec, index, topK) {
    var list = [], kMax = topK || 3;
    for (var i = 0; i < index.length; i++) {
      var e = index[i];
      if (!e || !e.p || e.p.length !== vec.length) { continue; }
      var dist = 0;
      for (var k = 0; k < vec.length; k++) {
        var dr = (e.p[k][0] - vec[k][0]) / 255;
        var dg = (e.p[k][1] - vec[k][1]) / 255;
        var db = (e.p[k][2] - vec[k][2]) / 255;
        dist += Math.sqrt(dr * dr + dg * dg + db * db);
      }
      var avg = dist / vec.length;
      list.push({ name: e.n, dist: avg, sim: Math.max(40, Math.min(99, Math.round((1 - avg / 0.75) * 100))) });
    }
    list.sort(function (a, b) { return a.dist - b.dist; });
    return list.slice(0, kMax);
  }

  // ---------------- 5. 便携配方码（FL2- / 兼容 SS1-） ----------------

  function utf8ToB64Url(str) {
    var encoded = unescape(encodeURIComponent(str));
    var b64 = (typeof btoa === "function")
      ? btoa(encoded)
      : Buffer.from(encoded, "binary").toString("base64");
    return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function b64UrlToUtf8(b64) {
    var s = String(b64).replace(/-/g, "+").replace(/_/g, "/");
    while (s.length % 4) { s += "="; }
    var bin = (typeof atob === "function")
      ? atob(s)
      : Buffer.from(s, "base64").toString("binary");
    return decodeURIComponent(escape(bin));
  }

  function encodeRecipe(payload, prefix) {
    return (prefix || "FL2-") + utf8ToB64Url(JSON.stringify(payload));
  }

  function decodeRecipe(rawCode) {
    var m = String(rawCode || "").trim().match(/(FL2|SS1)-[A-Za-z0-9_-]+/);
    if (!m) { throw new Error("无效配方码前缀（需 FL2- 或 SS1- 开头）"); }
    var data = JSON.parse(b64UrlToUtf8(m[0].slice(4)));
    if (!data || typeof data !== "object") { throw new Error("配方码载荷损坏"); }
    return { format: m[1], data: data };
  }

  var API = {
    parseLutText: parseLutText,
    chooseOrder: chooseOrder,
    buildGrid: buildGrid,
    parseLutToGrid: parseLutToGrid,
    tetraAt: tetraAt,
    gridToStrip: gridToStrip,
    uint8RgbToGrid: uint8RgbToGrid,
    blendDualGrid: blendDualGrid,
    exportCubeText: exportCubeText,
    analyzeRgbaStats: analyzeRgbaStats,
    synthesizeMatchedGrid: synthesizeMatchedGrid,
    findTopArchiveMatches: findTopArchiveMatches,
    probeVector: probeVector,
    rankIndex: rankIndex,
    encodeRecipe: encodeRecipe,
    decodeRecipe: decodeRecipe
  };

  if (typeof module !== "undefined" && module.exports) { module.exports = API; }
  if (root) { root.FLLutTools = API; }
})(typeof window !== "undefined" ? window : (typeof global !== "undefined" ? global : this));
