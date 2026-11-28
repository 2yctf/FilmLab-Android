/* FilmLab Core · R11-S4 RAW 16-bit 线性光载入
 * 浏览器走 /api/raw（服务端 dcraw_emu -4 解码 PPM → RGBA16F）；
 * CEP / Node 环境直接用 child_process 跑 _bin/dcraw_emu.exe 兜底。
 */
(function (root) {
  "use strict";
  var MAX = 2048;

  function b64json(s) {
    try { return JSON.parse(atob(s)); } catch (e) { return null; }
  }

  function fetchRaw(file, maxSide) {
    return fetch('/api/raw?max=' + (maxSide || MAX), { method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream' } })
      .then(function (r) {
        if (!r.ok) { throw new Error('RAW 服务失败 HTTP ' + r.status); }
        var meta = b64json(r.headers.get('X-Raw-Meta') || '');
        return r.arrayBuffer().then(function (ab) {
          if (!meta || !meta.w) { throw new Error('RAW 服务未返回尺寸'); }
          return { w: meta.w, h: meta.h, srcW: meta.srcW, srcH: meta.srcH, data: new Uint16Array(ab), format: 'rgba16f', ms: meta.ms, via: 'server' };
        });
      });
  }

  function ppmParse(buf) {
    var i = 0;
    function tok() {
      while (i < buf.length && (buf[i] === 32 || buf[i] === 10 || buf[i] === 13 || buf[i] === 9)) { i++; }
      if (buf[i] === 35) { while (i < buf.length && buf[i] !== 10) { i++; } return tok(); }
      var s = i;
      while (i < buf.length && [32, 10, 13, 9].indexOf(buf[i]) < 0) { i++; }
      return buf.toString('ascii', s, i);
    }
    var magic = tok(), w = +tok(), h = +tok(), max = +tok();
    if (magic !== 'P6' || !w || !h || !max) { throw new Error('PPM 头异常'); }
    i++;
    return { w: w, h: h, max: max, data: buf.subarray(i) };
  }

  var H32 = new Float32Array(1), HU32 = new Uint32Array(H32.buffer);
  function toHalf(v) {
    if (v <= 0) { return 0; }
    // ★ R11-S4fix：原来 v>=1.9999 直接写 0x7c00（+Inf），RAW 高光>2 会变 Inf，
    //   再经 ACES 的 Inf/Inf 变 NaN，画面上就是整块纯白剪影。
    //   half 最大有限值 65504；超过才饱和到 0x7bff，2~65504 之间正常编码。
    if (v > 65504) { return 0x7bff; }
    H32[0] = v;
    var bits = HU32[0], e = (bits >>> 23) & 0xff, m = bits & 0x7fffff;
    if (e <= 112) { return 0; }
    if (e >= 143) { return 0x7bff; }
    return ((e - 112) << 10) | (m >>> 13);
  }

  function ppmToHalf(ppm, maxSide) {
    var W = ppm.w, H = ppm.h, S = ppm.max || 65535;
    var scale = Math.min(1, maxSide / Math.max(W, H));
    var ow = Math.max(2, Math.round(W * scale)), oh = Math.max(2, Math.round(H * scale));
    var out = new Uint16Array(ow * oh * 4);
    var bx = W / ow, by = H / oh;
    for (var y = 0; y < oh; y++) {
      var sy0 = Math.floor(y * by), sy1 = Math.max(sy0 + 1, Math.floor((y + 1) * by));
      for (var x = 0; x < ow; x++) {
        var sx0 = Math.floor(x * bx), sx1 = Math.max(sx0 + 1, Math.floor((x + 1) * bx));
        var r = 0, g = 0, b = 0, n = 0;
        for (var yy = sy0; yy < sy1; yy++) {
          var o = (yy * W + sx0) * 6;
          for (var xx = sx0; xx < sx1; xx++) {
            r += (ppm.data[o] << 8 | ppm.data[o + 1]);
            g += (ppm.data[o + 2] << 8 | ppm.data[o + 3]);
            b += (ppm.data[o + 4] << 8 | ppm.data[o + 5]);
            o += 6; n++;
          }
        }
        var di = (y * ow + x) * 4;
        out[di] = toHalf(r / n / S * 1.6); out[di + 1] = toHalf(g / n / S * 1.6);
        out[di + 2] = toHalf(b / n / S * 1.6); out[di + 3] = 0x3c00;
      }
    }
    return { w: ow, h: oh, data: out };
  }

  function nodeDecode(file, maxSide) {
    var fs = require('fs'), path = require('path'), os = require('os'), cp = require('child_process');
    var exe = (root.FLRawConfig && root.FLRawConfig.exe) || 'E:/dsh-workspace/我的产出/影像工具/胶片模拟插件/com.dsh.filmlab/_bin/dcraw_emu.exe';
    var tmpRoot = 'E:/dsh-workspace/_tmp/raw-srv'; fs.mkdirSync(tmpRoot, { recursive: true }); var tmp = fs.mkdtempSync(path.join(tmpRoot, 'flraw-'));
    return file.arrayBuffer().then(function (ab) {
      var inp = path.join(tmp, 'in.raw');
      fs.writeFileSync(inp, Buffer.from(ab));
      var t0 = Date.now();
      cp.execFileSync(exe, ['-4', '-W', '-q', '1', '-o', '1', '-Z', 'out.ppm', inp], { cwd: tmp, timeout: 90000, stdio: 'pipe' });
      var ppm = ppmParse(fs.readFileSync(path.join(tmp, 'out.ppm')));
      var h = ppmToHalf(ppm, maxSide);
      h.srcW = ppm.w; h.srcH = ppm.h; h.ms = Date.now() - t0; h.via = 'node';
      fs.rmSync(tmp, { recursive: true, force: true });
      return h;
    }).catch(function (e) {
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
      throw e;
    });
  }

  function loadFile(file, o) {
    var maxSide = (o && o.max) || MAX;
    var canNode = (typeof require === 'function' && typeof process !== 'undefined' && root.cep_node);
    if (canNode) { return Promise.resolve(nodeDecode(file, maxSide)); }
    return fetchRaw(file, maxSide);
  }

  function halfToFloat(h) {
    var s = (h & 0x8000) ? -1 : 1, e = (h >> 10) & 0x1f, m = h & 0x3ff;
    if (e === 0) { return s * m * 6.103515625e-5; }
    if (e === 31) { return s * (m ? NaN : Infinity); }
    return s * (1 + m / 1024) * Math.pow(2, e - 15);
  }

  function toCanvas(r, maxW, maxH) {
    var W = r.w, H = r.h, d = r.data;
    var sc = Math.min(1, (maxW || W) / W, (maxH || H) / H);
    var ow = Math.max(1, Math.round(W * sc)), oh = Math.max(1, Math.round(H * sc));
    var cv = document.createElement("canvas"); cv.width = ow; cv.height = oh;
    var ctx = cv.getContext("2d");
    var id = ctx.createImageData(ow, oh), px = id.data;
    for (var y = 0; y < oh; y++) {
      var sy = Math.min(H - 1, Math.round(y / sc));
      for (var x = 0; x < ow; x++) {
        var sx = Math.min(W - 1, Math.round(x / sc));
        var si = (sy * W + sx) * 4, di = (y * ow + x) * 4;
        for (var c = 0; c < 3; c++) {
          var v = Math.min(1, Math.max(0, halfToFloat(d[si + c])));
          px[di + c] = Math.round(Math.pow(v, 1 / 2.2) * 255);
        }
        px[di + 3] = 255;
      }
    }
    ctx.putImageData(id, 0, 0);
    return cv;
  }

  root.FLRaw = { loadFile: loadFile, toCanvas: toCanvas, MAX: MAX, _ppmToHalf: ppmToHalf, _ppmParse: ppmParse };
})(window);
