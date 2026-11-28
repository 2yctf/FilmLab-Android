/* FilmLab Core · R12-M6 · 纯 JS JPEG EXIF 解析
 * 只读 APP1/TIFF 的 IFD0 + ExifIFD；无外部库，失败返回 null，绝不阻塞导入。
 */
(function (root) {
  "use strict";

  function readAscii(dv, off, len) {
    var s = "";
    for (var i = 0; i < len; i++) {
      var c = dv.getUint8(off + i);
      if (!c) { break; }
      s += String.fromCharCode(c);
    }
    return s.replace(/\0+$/g, "").trim();
  }
  function readValue(dv, base, entryOff, le) {
    var type = dv.getUint16(entryOff + 2, le);
    var count = dv.getUint32(entryOff + 4, le);
    var valOff = entryOff + 8;
    var unit = type === 1 || type === 2 || type === 6 || type === 7 ? 1 : type === 3 ? 2 : type === 4 || type === 9 ? 4 : type === 5 || type === 10 ? 8 : 0;
    if (!unit) { return null; }
    var bytes = unit * count;
    var off = bytes <= 4 ? valOff : base + dv.getUint32(valOff, le);
    if (off < 0 || off + bytes > dv.byteLength) { return null; }
    if (type === 2) { return readAscii(dv, off, count); }
    if (type === 1 || type === 7) { return count === 1 ? dv.getUint8(off) : dv.getUint8(off); }
    if (type === 3) { return count === 1 ? dv.getUint16(off, le) : dv.getUint16(off, le); }
    if (type === 4) { return count === 1 ? dv.getUint32(off, le) : dv.getUint32(off, le); }
    if (type === 5 || type === 10) {
      var num = type === 5 ? dv.getUint32(off, le) : dv.getInt32(off, le);
      var den = type === 5 ? dv.getUint32(off + 4, le) : dv.getInt32(off + 4, le);
      return den ? num / den : 0;
    }
    if (type === 9) { return dv.getInt32(off, le); }
    return null;
  }
  function parseTiff(buf, tiffStart) {
    var dv = new DataView(buf);
    if (tiffStart + 8 > buf.byteLength) { return null; }
    var le = dv.getUint16(tiffStart, true) === 0x4949;
    if (dv.getUint16(tiffStart + 2, le) !== 42) { return null; }
    var ifd0 = tiffStart + dv.getUint32(tiffStart + 4, le);
    if (ifd0 + 2 > buf.byteLength) { return null; }
    var out = {};
    function readIfd(off) {
      if (off < tiffStart || off + 2 > buf.byteLength) { return {}; }
      var n = dv.getUint16(off, le), vals = {}, exifOff = 0;
      for (var i = 0; i < n; i++) {
        var e = off + 2 + i * 12;
        if (e + 12 > buf.byteLength) { break; }
        var tag = dv.getUint16(e, le);
        var v = readValue(dv, tiffStart, e, le);
        if (v == null) { continue; }
        vals[tag] = v;
        if (tag === 0x8769 && typeof v === "number") { exifOff = tiffStart + v; }
      }
      return { vals: vals, exifOff: exifOff };
    }
    var a = readIfd(ifd0);
    var b = a.exifOff ? readIfd(a.exifOff) : { vals: {} };
    var all = Object.assign({}, a.vals, b.vals);
    out.make = all[0x010F] || "";
    out.model = all[0x0110] || "";
    out.lens = all[0xA434] || "";
    out.focalLength = all[0x920A] || null;
    out.fNumber = all[0x829D] || null;
    out.exposureTime = all[0x829A] || null;
    out.iso = all[0x8827] || all[0x8828] || null;
    out.date = all[0x9003] || all[0x0132] || "";
    out.orientation = all[0x0112] || 1;
    out.width = all[0xA002] || all[0x0100] || null;
    out.height = all[0xA003] || all[0x0101] || null;
    return out;
  }

  function parseJpeg(buffer) {
    if (!buffer || buffer.byteLength < 4) { return null; }
    var dv = new DataView(buffer);
    if (dv.getUint16(0) !== 0xFFD8) { return null; }
    var off = 2;
    while (off + 4 <= buffer.byteLength) {
      if (dv.getUint8(off) !== 0xFF) { off++; continue; }
      var marker = dv.getUint8(off + 1);
      if (marker === 0xD8 || marker === 0x01 || (marker >= 0xD0 && marker <= 0xD7)) { off += 2; continue; }
      if (marker === 0xDA) { break; }
      var len = dv.getUint16(off + 2);
      if (len < 2) { break; }
      if (marker === 0xE1 && len >= 8) {
        var p = off + 4;
        var tag = readAscii(dv, p, 6);
        if (tag.indexOf("Exif") === 0) { return parseTiff(buffer, p + 6); }
      }
      off += 2 + len;
    }
    return null;
  }

  function fmtFocal(v) { return v ? Math.round(v) + "mm" : ""; }
  function fmtF(v) { return v ? "f/" + (Math.round(v * 10) / 10) : ""; }
  function fmtShutter(v) {
    if (!v) { return ""; }
    if (v >= 1) { return (Math.round(v * 10) / 10) + "s"; }
    return "1/" + Math.round(1 / v) + "s";
  }
  function fmtDate(s) {
    var m = String(s || "").match(/(\d{4})[:\-](\d{2})[:\-](\d{2})/);
    return m ? m[1] + "-" + m[2] + "-" + m[3] : "";
  }
  function format(ex) {
    if (!ex) { return null; }
    var brand = String(ex.make || "").trim();
    var model = String(ex.model || "").trim();
    var lowB = brand.toLowerCase(), lowM = model.toLowerCase();
    var camera = (brand && model && lowM.indexOf(lowB) === 0) ? model : [brand, model].filter(Boolean).join(" ");
    var params = [fmtFocal(ex.focalLength), fmtF(ex.fNumber), fmtShutter(ex.exposureTime), ex.iso ? "ISO " + ex.iso : ""].filter(Boolean).join(" · ");
    return {
      make: ex.make || "", model: ex.model || "", lens: ex.lens || "", camera: camera,
      date: fmtDate(ex.date), focal: fmtFocal(ex.focalLength), f: fmtF(ex.fNumber),
      shutter: fmtShutter(ex.exposureTime), iso: ex.iso || "", params: params,
      line: [camera, params].filter(Boolean).join(" · ")
    };
  }
  function readFile(file) {
    if (!file || !/jpe?g$/i.test(file.name || "")) { return Promise.resolve(null); }
    return new Promise(function (res) {
      var rd = new FileReader();
      rd.onload = function () {
        try { res(format(parseJpeg(rd.result))); } catch (e) { res(null); }
      };
      rd.onerror = function () { res(null); };
      rd.readAsArrayBuffer(file.slice ? file.slice(0, 256 * 1024) : file);
    });
  }

  root.FLExif = { parseJpeg: parseJpeg, parseTiff: parseTiff, readFile: readFile, format: format };
})(window);
