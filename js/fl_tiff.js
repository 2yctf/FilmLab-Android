// 极简无损 TIFF I/O（只做 PS 会写的 8-bit RGB chunky、无压缩、单/多 strip）
// 选 TIFF 而不是 BMP：20MP 导出实测 TIFF 213ms vs BMP 1211ms，置入也更快。
var fs = require("fs");

function readTiff(path) {
  var b = fs.readFileSync(path);
  var le = b.toString("ascii", 0, 2) === "II";
  if (!le && b.toString("ascii", 0, 2) !== "MM") { throw new Error("不是合法 TIFF"); }
  var r16 = function (o) { return le ? b.readUInt16LE(o) : b.readUInt16BE(o); };
  var r32 = function (o) { return le ? b.readUInt32LE(o) : b.readUInt32BE(o); };
  var ifd = r32(4), n = r16(ifd);
  var tags = {}, i, p, tag, typ, cnt, val;
  for (i = 0; i < n; i++) {
    p = ifd + 2 + i * 12;
    tag = r16(p); typ = r16(p + 2);
    cnt = r32(p + 4); val = r32(p + 8);
    tags[tag] = { typ: typ, cnt: cnt, val: val, pos: p };
  }
  function num(t) { return tags[t] ? tags[t].val : 0; }
  function nums(t) {
    var e = tags[t]; if (!e) { return []; }
    if (e.cnt === 1) { return [e.val]; }
    var arr = [], off = e.val, sz = e.typ === 3 ? 2 : 4, j;
    for (j = 0; j < e.cnt; j++) { arr.push(sz === 2 ? r16(off + j * 2) : r32(off + j * 4)); }
    return arr;
  }
  var w = num(256), h = num(257);
  var comp = num(259), photo = num(262), spp = num(277) || 3, planar = num(284) || 1;
  if (comp !== 1) { throw new Error("TIFF 必须是未压缩（compression=1），拿到 " + comp); }
  if (planar !== 1) { throw new Error("只支持 chunky TIFF"); }
  if (photo !== 2 && photo !== 1) { throw new Error("只支持 RGB/灰度 TIFF（photometric=" + photo + "）"); }
  var strips = nums(273), counts = nums(279), rowsPer = num(278) || h;
  var px = new Uint8Array(w * h * 3), y, x, si, di, src, row, c;
  var yOff = 0;
  for (si = 0; si < strips.length; si++) {
    src = strips[si];
    row = Math.min(rowsPer, h - yOff);
    for (y = 0; y < row; y++) {
      for (x = 0; x < w; x++) {
        di = ((yOff + y) * w + x) * 3;
        var o = src + (y * w + x) * spp;
        if (spp >= 3) { px[di] = b[o]; px[di + 1] = b[o + 1]; px[di + 2] = b[o + 2]; }
        else { px[di] = px[di + 1] = px[di + 2] = b[o]; }
      }
    }
    yOff += row;
  }
  return { w: w, h: h, px: px };
}

function writeTiff(path, w, h, px) {
  var need = 8;
  var entries = 13;
  var ifdSize = 2 + entries * 12 + 4;
  var extra = 8;                 // bits per sample ×3
  var pixelOff = 8 + ifdSize + extra;
  var total = pixelOff + w * h * 3;
  var b = Buffer.alloc(total);
  b.write("II", 0, "ascii");
  b.writeUInt16LE(42, 2);
  b.writeUInt32LE(8, 4);
  b.writeUInt16LE(entries, 8);
  var p = 10, extras = [];
  function ent(tag, typ, cnt, val) {
    b.writeUInt16LE(tag, p); b.writeUInt16LE(typ, p + 2);
    b.writeUInt32LE(cnt, p + 4); b.writeUInt32LE(val, p + 8);
    p += 12;
  }
  ent(254, 4, 1, 0);
  ent(256, 4, 1, w);
  ent(257, 4, 1, h);
  ent(258, 3, 3, 8 + ifdSize);            // bits per sample 指针
  ent(259, 3, 1, 1);
  ent(262, 3, 1, 2);
  ent(273, 4, 1, pixelOff);
  ent(274, 3, 1, 1);
  ent(277, 3, 1, 3);
  ent(278, 4, 1, h);
  ent(279, 4, 1, w * h * 3);
  ent(284, 3, 1, 1);
  ent(296, 3, 1, 2);
  b.writeUInt32LE(0, p);                   // next IFD
  var bitsPos = 8 + ifdSize;
  b.writeUInt16LE(8, bitsPos); b.writeUInt16LE(8, bitsPos + 2); b.writeUInt16LE(8, bitsPos + 4);
  var i;
  for (i = 0; i < w * h; i++) {
    b[pixelOff + i * 3] = px[i * 3];
    b[pixelOff + i * 3 + 1] = px[i * 3 + 1];
    b[pixelOff + i * 3 + 2] = px[i * 3 + 2];
  }
  fs.writeFileSync(path, b);
  return total;
}

// 自动识别 BMP / TIFF
function readImage(path, bmpReader) {
  var head = fs.readFileSync(path, { flag: "r" });
  var isTiff = head.length > 2 && head.toString("ascii", 0, 2) === "II";
  if (isTiff) { return readTiff(path); }
  if (!bmpReader) { throw new Error("需要 BMP reader"); }
  return bmpReader(path);
}

module.exports = { readTiff: readTiff, writeTiff: writeTiff, readImage: readImage };
