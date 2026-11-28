/**
 * FilmLab · 本地 LUT 库索引生成（R9-S2）
 * 扫本地 696 支 .cube/.3dl，按 9 个固定探针算出指纹，产出 js/core/lut_index.js
 * 用法：node tools/gen_lut_index.js
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const LUT = require(path.join(ROOT, 'js/core/lut_tools.js'));

const DIRS = ['D:/Adobe 2024/Adobe Photoshop 2026/Presets/3DLUTs'];
const PROBES = [[0.12, 0.12, 0.14], [0.25, 0.22, 0.20], [0.50, 0.50, 0.50], [0.78, 0.74, 0.70],
  [0.90, 0.88, 0.86], [0.76, 0.56, 0.44], [0.24, 0.48, 0.26], [0.22, 0.44, 0.72], [0.72, 0.26, 0.22]];

function walk(dir, out) {
  let items = [];
  try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return out; }
  for (const it of items) {
    const p = path.join(dir, it.name);
    if (it.isDirectory()) { walk(p, out); }
    else if (/\.(cube|3dl)$/i.test(it.name)) { out.push(p); }
  }
  return out;
}

const files = DIRS.reduce((acc, d) => walk(d, acc), []);
console.log('found ' + files.length + ' lut files');

const entries = [];
let skip = 0;
const tmp = [0, 0, 0];
for (const f of files) {
  let txt;
  try {
    const st = fs.statSync(f);
    if (st.size > 6 * 1024 * 1024) { skip++; continue; }
    txt = fs.readFileSync(f, 'utf8');
  } catch (e) { skip++; continue; }
  let grid;
  try { grid = LUT.parseLutToGrid(txt, /\.cube$/i.test(f)); } catch (e) { skip++; continue; }
  const probes = PROBES.map(pr => {
    LUT.tetraAt(grid, pr[0] * 255, pr[1] * 255, pr[2] * 255, tmp);
    return [Math.round(tmp[0]), Math.round(tmp[1]), Math.round(tmp[2])];
  });
  entries.push({ n: path.basename(f).replace(/\.(cube|3dl)$/i, ''), s: grid.size, p: probes });
}

const js = '/* FilmLab · 本地 LUT 库指纹索引（自动生成，勿手改）\n' +
  ' * 来源：' + DIRS.join(' ; ') + '\n' +
  ' * 条目 ' + entries.length + '，字段 n=名称 s=尺寸 p=9 探针 RGB(0..255) */\n' +
  'window.FLLutIndex = ' + JSON.stringify(entries) + ';\n';
fs.writeFileSync(path.join(ROOT, 'js/core/lut_index.js'), js, 'utf8');
console.log('index -> js/core/lut_index.js  ' + Buffer.byteLength(js) + ' B  entries=' + entries.length + ' skipped=' + skip);
