# FilmLab · 离线安卓胶片暗房（R12-M9）

> 一款纯手机本机离线运行、零会员内购、不传云端的胶片暗房与相纸装裱应用。  
> 从 WebGL 胶片渲染内核、交互重构到 Android APK 打包，全程由提示词驱动 **豆包工作** 协助构建与迭代。

<p align="center">
  <img src="小红书宣传图_R12M9/01-封面海报.png" width="46%" alt="FilmLab Cover" />
  <img src="小红书宣传图_R12M9/04-高定装裱四连展.png" width="46%" alt="FilmLab 9 Frames" />
</p>

## 核心亮点

- **216 支实拍接触印样胶卷库**：编辑器底部向上轻扫直接展开全屏胶片库，所有缩略图基于当前导入照片实时试色预览；支持 8 大品牌 × 9 类风格交叉筛选、收藏夹与外部 `.cube / .3dl` LUT 导入。
- **物理胶片光学质感**：支持 WebGL 实时渲染高光红晕（Halation）、3 档银盐颗粒、琥珀/双色光学漏光、褪色与暗角微尘；保留极简中性炭灰暗房界面与可收折的 **200px 防误触曲线 / 刻度尺微调**。
- **9 款高定相纸与底片装裱**：自带 `135 齿孔底片`、`120`、`拍立得` 与全新 4 款画册级装裱（`电影宽幅 2.39:1`、`美术馆卡纸 ED. 1/1`、`暗房印样 400TX`、`Mini 拍立得`），自动读取 EXIF 并支持橙色 LED 日期喷码及离线字体。
- **多图连片拼版与纯离线隐私**：支持舞台横滑切底片统一调色，一键导出 135 四连片或拍立得四宫格；支持 `JPG / PNG / WebP / DNG` 全分辨率本机出片与 `.flpack` 配方分享。

## 安装与体验

- **直接下载安装包**：前往本仓库右侧 **[Releases · R12-M9](../../releases/latest)** 下载 `FilmLab-android.apk`（约 `74.8 MB`）即可在安卓手机离线安装使用。
- **自行本地编译 APK**：
  ```powershell
  .\scripts\build_apk.ps1
  ```
  编译脚本会自动同步前端核心资源到 `android/app/src/main/assets` 并生成签名后的 `dist/FilmLab-android.apk`。

## 仓库目录结构

- `standalone.html` / `css/` / `js/core/`：离线暗房前端核心、WebGL 渲染引擎与胶片库逻辑
- `android/`：纯原生 Android WebView + Camera2 壳工程（零 AndroidX 依赖）
- `assets/` / `luts_custom/`：内置试片、物理颗粒纹理、离线字体与自定义 LUT 资源
- `scripts/`：APK 打包与资源同步脚本
- `小红书宣传图_R12M9/`：产品功能展示海报
- `R12-M9-移动端手势崩溃修复与装裱扩展-实施与实测报告.md`：R12-M9 实测验收报告

---

## 历史版本档案（Photoshop CEP 大暗房插件）

本仓库同时保留了早期面向 Photoshop 2026 / 27.4 的 CEP 扩展源码（`CSXS/`、`wb/`、`jsx/`、`index.html`、`cep_v2.html`），完整技术实现可查阅 [`技术说明.md`](./技术说明.md) 与 [`技术说明-当前版-v3.0.md`](./技术说明-当前版-v3.0.md)。
