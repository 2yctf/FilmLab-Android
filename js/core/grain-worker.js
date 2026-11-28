/* R11-S2 grain-worker.js — 把 512×512 银盐颗粒场从主线程搬到 Worker。
 * 主线程只在换 grainStyle / grainMono 时取一次缓存；拖拽渲染帧内不再跑 3 octave 噪声 + 锐化 + 归一化。
 * 协议：postMessage({styles:[...]}) -> 每算好一支回 {style, mono, bytes:ArrayBuffer}
 * 纯 ASCII 源，避免 PS 5.1 代码页问题。
 */
var GRAIN_PRESETS = {
  fine_100: { oct: [0.45, 0.35, 0.20], sharp: 1.0 },
  soft_400: { oct: [0.55, 0.30, 0.15], sharp: 0.62 },
  push_800: { oct: [0.30, 0.40, 0.30], sharp: 0.85 },
  push_1600: { oct: [0.16, 0.28, 0.56], sharp: 0.98 },
  push_3200: { oct: [0.22, 0.36, 0.42], sharp: 0.72 },
  portrait_400: { oct: [0.40, 0.38, 0.22], sharp: 0.58 },
  gritty_1600: { oct: [0.22, 0.36, 0.42], sharp: 0.72 }
};
function mulberry32(a) {
  return function () {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    var t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
function build(style, color) {
  var cfg = GRAIN_PRESETS[style] || GRAIN_PRESETS.fine_100;
  var S = 512, octs = [1, 2, 4];
  var out = new Uint8Array(S * S * 4);
  var cCount = color ? 3 : 1;
  var WMono = cfg.oct;
  var WPColor = [[0.45, 0.35, 0.20], [0.66, 0.24, 0.10], [0.22, 0.34, 0.44]];
  var sharpC = [0.6, 1.0, 0.12];
  var chData = [];
  var y, x, cc, oi, i;
  for (cc = 0; cc < cCount; cc++) {
    var rnd = mulberry32(20261125 + (color ? 7919 * cc : 0));
    var base = new Float32Array(S * S);
    var W = color ? WPColor[cc] : WMono;
    for (oi = 0; oi < 3; oi++) {
      var cell = octs[oi], gw = S / cell, gh = S / cell;
      var lat = new Float32Array(gw * gh);
      for (var k = 0; k < lat.length; k++) { lat[k] = (rnd() - 0.5) * 2; }
      for (y = 0; y < S; y++) {
        var fy = y / cell, y0 = Math.floor(fy), ty = fy - y0, ya = ((y0 % gh) + gh) % gh, yb = (ya + 1) % gh;
        for (x = 0; x < S; x++) {
          var fx = x / cell, x0 = Math.floor(fx), tx = fx - x0, xa = ((x0 % gw) + gw) % gw, xb = (xa + 1) % gw;
          var v = (lat[ya * gw + xa] * (1 - tx) + lat[ya * gw + xb] * tx) * (1 - ty) +
                  (lat[yb * gw + xa] * (1 - tx) + lat[yb * gw + xb] * tx) * ty;
          base[y * S + x] += v * W[oi];
        }
      }
    }
    var sh = new Float32Array(S * S), shp = cfg.sharp * (color ? sharpC[cc] : 1);
    var mean = 0, std = 0;
    for (y = 0; y < S; y++) {
      for (x = 0; x < S; x++) {
        var c0 = base[y * S + x];
        sh[y * S + x] = c0 * (1 + 4 * shp) - shp * (
          base[((y - 1 + S) % S) * S + x] + base[((y + 1) % S) * S + x] +
          base[y * S + ((x - 1 + S) % S)] + base[y * S + ((x + 1) % S)]
        );
      }
    }
    for (i = 0; i < sh.length; i++) { mean += sh[i]; }
    mean /= sh.length;
    for (i = 0; i < sh.length; i++) { var d = sh[i] - mean; std += d * d; }
    std = Math.sqrt(std / sh.length) || 1e-6;
    var kk = 0.26 / std;
    for (i = 0; i < sh.length; i++) { sh[i] = (sh[i] - mean) * kk; }
    chData.push(sh);
  }
  for (var p = 0; p < S * S; p++) {
    var r = chData[0][p], g = color ? chData[1][p] : r, b = color ? chData[2][p] : r;
    out[p * 4] = clamp(Math.round(128 + r * 127), 0, 255);
    out[p * 4 + 1] = clamp(Math.round(128 + g * 127), 0, 255);
    out[p * 4 + 2] = clamp(Math.round(128 + b * 127), 0, 255);
    out[p * 4 + 3] = 255;
  }
  return out;
}
self.onmessage = function (ev) {
  var styles = (ev.data && ev.data.styles) || Object.keys(GRAIN_PRESETS);
  for (var i = 0; i < styles.length; i++) {
    var st = styles[i];
    var bytes = build(st, false);
    self.postMessage({ style: st, mono: true, bytes: bytes.buffer }, [bytes.buffer]);
  }
};
