// FilmLab · 真 3D LUT 精确层（Node 侧全图四面体插值）
// 用途：CEP 面板里 require 本模块，在面板进程内同步跑 20MP ≈ 0.5–1s，
//      输入/输出都是 PS 存的 24-bit BI_RGB BMP（无损、无第三方库）。
// 严禁把整图 base64 传回 PS；文件是唯一的传输通道。
var fs = require("fs");
var TIFF = require("./fl_tiff.js");

function parseLutText(txt, isCube) {
  var lines = String(txt).split(/\r?\n/), size = 0, maxV = 0, nums = [], i;
  for (i = 0; i < lines.length; i++) {
    var s = lines[i].trim();
    if (!s || s.charAt(0) === "#") { continue; }
    if (isCube) {
      var m;
      if ((m = /^LUT_3D_SIZE\s+(\d+)/i.exec(s))) { size = +m[1]; continue; }
      if (/^DOMAIN_/i.test(s) || /^TITLE/i.test(s)) { continue; }
    }
    var p = s.split(/\s+/);
    if (p.length !== 3) { continue; }
    var a = +p[0], b = +p[1], c = +p[2];
    if (!isFinite(a) || !isFinite(b) || !isFinite(c)) { continue; }
    nums.push(a, b, c);
    if (a > maxV) { maxV = a; } if (b > maxV) { maxV = b; } if (c > maxV) { maxV = c; }
  }
  var n = nums.length / 3;
  if (!size) { size = Math.round(Math.pow(n, 1 / 3)); }
  return { size: size, raw: nums, scale: (maxV > 1.5) ? 255 / maxV : 255 };
}

// 轴序：stride=1 相邻节点只差最快轴一档 → 看输出 R/G/B 哪一维跳变最大
function chooseOrder(raw) {
  var d = [0, 0, 0], n = 0, i;
  for (i = 0; i + 5 < raw.length; i += 3) {
    d[0] += Math.abs(raw[i + 3] - raw[i]);
    d[1] += Math.abs(raw[i + 4] - raw[i + 1]);
    d[2] += Math.abs(raw[i + 5] - raw[i + 2]);
    n++;
  }
  var mx = 0; for (i = 1; i < 3; i++) { if (d[i] > d[mx]) { mx = i; } }
  return ["rfb", "gfast", "bfast"][mx];
}

function buildGrid(raw, size, scale, key) {
  var data = new Float32Array(size * size * size * 3), idx, o, r0, g0, b0;
  for (idx = 0; idx < size * size * size; idx++) {
    var f = idx % size, m = Math.floor(idx / size) % size, s = Math.floor(idx / (size * size));
    if (key === "rfb") { r0 = f; g0 = m; b0 = s; }
    else if (key === "gfast") { g0 = f; r0 = m; b0 = s; }
    else { b0 = f; g0 = m; r0 = s; }
    o = ((b0 * size + g0) * size + r0) * 3;
    data[o] = raw[idx * 3] * scale;
    data[o + 1] = raw[idx * 3 + 1] * scale;
    data[o + 2] = raw[idx * 3 + 2] * scale;
  }
  return data;
}

// ---------------- BMP 24-bit BI_RGB ----------------
function readBmp(path) {
  var buf = fs.readFileSync(path);
  var off = buf.readUInt32LE(10), w = buf.readInt32LE(18), hRaw = buf.readInt32LE(22);
  var bpp = buf.readUInt16LE(28), comp = buf.readUInt32LE(30);
  if (bpp !== 24 || comp !== 0) { throw new Error("只支持 24-bit BI_RGB BMP（拿到 " + bpp + "bpp comp=" + comp + "）"); }
  var h = Math.abs(hRaw), bottomUp = hRaw > 0;
  var rowBytes = ((w * 3 + 3) >> 2) << 2;
  var px = new Uint8Array(w * h * 3), x, y, srcRow, dstRow, si, di;
  for (y = 0; y < h; y++) {
    srcRow = off + (bottomUp ? (h - 1 - y) : y) * rowBytes;
    dstRow = y * w * 3;
    for (x = 0; x < w; x++) {
      si = srcRow + x * 3; di = dstRow + x * 3;
      px[di] = buf[si + 2]; px[di + 1] = buf[si + 1]; px[di + 2] = buf[si];
    }
  }
  return { w: w, h: h, px: px };
}

function writeBmp(path, w, h, px) {
  var rowBytes = ((w * 3 + 3) >> 2) << 2;
  var size = 54 + rowBytes * h;
  var buf = Buffer.alloc(size);
  buf.write("BM", 0, "ascii");
  buf.writeUInt32LE(size, 2); buf.writeUInt32LE(54, 10);
  buf.writeUInt32LE(40, 14); buf.writeInt32LE(w, 18); buf.writeInt32LE(h, 22);
  buf.writeUInt16LE(1, 26); buf.writeUInt16LE(24, 28);
  buf.writeUInt32LE(0, 30); buf.writeUInt32LE(rowBytes * h, 34);
  buf.writeInt32LE(2835, 38); buf.writeInt32LE(2835, 42);
  var x, y, si, di;
  for (y = 0; y < h; y++) {
    di = 54 + (h - 1 - y) * rowBytes;
    si = y * w * 3;
    for (x = 0; x < w; x++) {
      buf[di + x * 3] = px[si + x * 3 + 2];
      buf[di + x * 3 + 1] = px[si + x * 3 + 1];
      buf[di + x * 3 + 2] = px[si + x * 3];
    }
  }
  fs.writeFileSync(path, buf);
  return size;
}

function offIdx(n, i, j, k) { return ((k * n + j) * n + i) * 3; }

// ---------------- 四面体插值（Kang 六分支） ----------------
function tetraAt(g, r, gg, b, out) {
  var n = g.size, d = g.data, mx = n - 1;
  var fr = Math.min(255, Math.max(0, r)) / 255 * mx,
      fg = Math.min(255, Math.max(0, gg)) / 255 * mx,
      fb = Math.min(255, Math.max(0, b)) / 255 * mx;
  var i0 = Math.min(mx - 1, Math.floor(fr)), j0 = Math.min(mx - 1, Math.floor(fg)), k0 = Math.min(mx - 1, Math.floor(fb));
  var dr = fr - i0, dg = fg - j0, db = fb - k0;
  var A = ((k0 * n + j0) * n + i0) * 3, D = (((k0 + 1) * n + j0 + 1) * n + i0 + 1) * 3;
  var B, C, wA, wB, wC, wD;
  /* 缺陷 13：off() 原来每个像素都重建一次闭包，已提到模块级 */
  if (dr >= dg) {
    if (dg >= db) { B = offIdx(n, i0 + 1, j0, k0); C = offIdx(n, i0 + 1, j0 + 1, k0); wA = 1 - dr; wB = dr - dg; wC = dg - db; wD = db; }
    else if (dr >= db) { B = offIdx(n, i0 + 1, j0, k0); C = offIdx(n, i0 + 1, j0, k0 + 1); wA = 1 - dr; wB = dr - db; wC = db - dg; wD = dg; }
    else { B = offIdx(n, i0, j0, k0 + 1); C = offIdx(n, i0 + 1, j0, k0 + 1); wA = 1 - db; wB = db - dr; wC = dr - dg; wD = dg; }
  } else {
    if (db >= dg) { B = offIdx(n, i0, j0, k0 + 1); C = offIdx(n, i0, j0 + 1, k0 + 1); wA = 1 - db; wB = db - dg; wC = dg - dr; wD = dr; }
    else if (db >= dr) { B = offIdx(n, i0, j0 + 1, k0); C = offIdx(n, i0, j0 + 1, k0 + 1); wA = 1 - dg; wB = dg - db; wC = db - dr; wD = dr; }
    else { B = offIdx(n, i0, j0 + 1, k0); C = offIdx(n, i0 + 1, j0 + 1, k0); wA = 1 - dg; wB = dg - dr; wC = dr - db; wD = db; }
  }
  for (var q = 0; q < 3; q++) {
    out[q] = wA * d[A + q] + wB * d[B + q] + wC * d[C + q] + wD * d[D + q];
  }
  return out;
}

// 主入口：lutPath + 输入 BMP → 输出 BMP，返回 {ms,w,h,order}
function exact(lutPath, inPath, outPath) {
  var t0 = Date.now();
  var txt = fs.readFileSync(lutPath, "utf8");
  var isCube = /\.cube$/i.test(lutPath);
  var p = parseLutText(txt, isCube);
  var order = chooseOrder(p.raw);
  var g = { size: p.size, data: buildGrid(p.raw, p.size, p.scale, order) };
  var img = /\.tiff?$/i.test(inPath) ? TIFF.readTiff(inPath) : readBmp(inPath);
  var px = img.px, i, o = [0, 0, 0], n = img.w * img.h;
  for (i = 0; i < n; i++) {
    var b = i * 3;
    tetraAt(g, px[b], px[b + 1], px[b + 2], o);
    px[b] = o[0] < 0 ? 0 : (o[0] > 255 ? 255 : o[0] + 0.5);
    px[b + 1] = o[1] < 0 ? 0 : (o[1] > 255 ? 255 : o[1] + 0.5);
    px[b + 2] = o[2] < 0 ? 0 : (o[2] > 255 ? 255 : o[2] + 0.5);
  }
  if (/\.tiff?$/i.test(outPath)) { TIFF.writeTiff(outPath, img.w, img.h, px); } else { writeBmp(outPath, img.w, img.h, px); }
  return { ms: Date.now() - t0, w: img.w, h: img.h, order: order, size: p.size };
}

module.exports = { exact: exact, parseLutText: parseLutText, chooseOrder: chooseOrder, buildGrid: buildGrid, tetraAt: tetraAt, readBmp: readBmp, writeBmp: writeBmp };
