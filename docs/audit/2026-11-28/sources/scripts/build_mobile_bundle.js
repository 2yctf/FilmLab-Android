/*
 * R12-M1 · 手机端纯离线 LUT Bundle 构建器
 * -------------------------------------------------------------------------
 * 输入：js/core/curated_luts.js 的 206 支精选条目 + Photoshop 3DLUTs 源目录。
 * 输出：js/core/luts_bundle.js（17³ Uint8 RGB base64，206 支，约 4MB）。
 *
 * 只做一次性构建，不进入运行时；源目录可用 FL_LUT_DIR 覆盖。
 */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..");
const LUT_DIR = process.env.FL_LUT_DIR || "D:/Adobe 2024/Adobe Photoshop 2026/Presets/3DLUTs";
const OUT = path.join(ROOT, "js", "core", "luts_bundle.js");
const TOOLS = require(path.join(ROOT, "js", "core", "lut_tools.js"));
const GRID = 17;

function loadCurated() {
  const code = fs.readFileSync(path.join(ROOT, "js", "core", "curated_luts.js"), "utf8");
  const box = { window: {} };
  vm.runInNewContext(code, box, { filename: "curated_luts.js" });
  if (!box.window.FLCuratedLuts || !box.window.FLCuratedLuts.length) { throw new Error("FLCuratedLuts 为空"); }
  return box.window.FLCuratedLuts;
}

function resample(grid, n) {
  const out = new Uint8Array(n * n * n * 3);
  const c = [0, 0, 0];
  let k = 0;
  for (let bi = 0; bi < n; bi++) {
    const b = bi * 255 / (n - 1);
    for (let gi = 0; gi < n; gi++) {
      const g = gi * 255 / (n - 1);
      for (let ri = 0; ri < n; ri++) {
        const r = ri * 255 / (n - 1);
        TOOLS.tetraAt(grid, r, g, b, c);
        out[k++] = Math.max(0, Math.min(255, Math.round(c[0])));
        out[k++] = Math.max(0, Math.min(255, Math.round(c[1])));
        out[k++] = Math.max(0, Math.min(255, Math.round(c[2])));
      }
    }
  }
  return out;
}

function main() {
  const curated = loadCurated();
  const items = [];
  const missing = [];
  for (let i = 0; i < curated.length; i++) {
    const e = curated[i];
    const full = path.join(LUT_DIR, String(e.path || e.file || ""));
    if (!fs.existsSync(full)) { missing.push(e.name + " -> " + full); continue; }
    const txt = fs.readFileSync(full, "utf8");
    const isCube = /\.cube$/i.test(full);
    const grid = TOOLS.parseLutToGrid(txt, isCube);
    const u8 = resample(grid, GRID);
    items.push({
      n: e.name,
      c: e.cat || "其他",
      f: e.fam || "其他色调",
      s: e.style || "",
      co: e.colors || [],
      p: e.p || [],
      d: Buffer.from(u8).toString("base64")
    });
  }
  if (missing.length) {
    console.error("MISSING " + missing.length);
    missing.slice(0, 8).forEach(x => console.error("  " + x));
    if (missing.length > 8) { console.error("  ..."); }
    process.exitCode = 2;
  }
  const payload = {
    version: 1,
    grid: GRID,
    generated: new Date().toISOString(),
    source: "206 curated + 10 self-rendered recipes",
    count: items.length,
    items: items
  };
  fs.writeFileSync(OUT, "window.FLLutBundle = " + JSON.stringify(payload) + ";\n", "utf8");
  const bytes = fs.statSync(OUT).size;
  console.log("OK file=" + OUT);
  console.log("curated=" + curated.length + " bundled=" + items.length + " missing=" + missing.length + " bytes=" + bytes);
  console.log("jsonMB=" + (bytes / 1048576).toFixed(2));
}
main();
