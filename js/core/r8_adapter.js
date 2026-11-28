/* FilmLab Core · R8 Adapter
 * 唯一允许碰 R8 旧符号约定的地方；业务层一律用「向右=更亮 / 向右=更黑」。
 * R8 fl_grade 的 highlight / black 是「负=提亮」旧约定（实测 +100 变暗 19.4），
 * 这里只做符号翻转，不改 fl_grade.js 一字节。
 */
(function (root) {
  "use strict";
  function clone(o) { var r = {}; for (var k in o) { if (Object.prototype.hasOwnProperty.call(o, k)) { r[k] = o[k]; } } return r; }

  function prepareGrade(opts, linear) {
    var need = Number(opts.highlight) || Number(opts.black) || linear;
    if (!need) { return opts; }
    var o = clone(opts);
    if (linear) { o.exposure = 0; }                       // 线性工作流 EV 走 uLinGain，曲线表里清零
    o.highlight = -(Number(opts.highlight) || 0);
    o.black = -(Number(opts.black) || 0);
    return o;
  }

  function normalizeRaw(opts) {
    // R8 同时存在 rawAutoMeter / rawAuto 两个字段；统一成 rawAuto，保留旧字段只读
    var o = opts;
    if (o.rawAuto === undefined && o.rawAutoMeter !== undefined) { o.rawAuto = o.rawAutoMeter; }
    if (o.rawAutoMeter === undefined && o.rawAuto !== undefined) { o.rawAutoMeter = o.rawAuto; }
    return o;
  }

  root.FLR8Adapter = { prepareGrade: prepareGrade, normalizeRaw: normalizeRaw };
})(window);
