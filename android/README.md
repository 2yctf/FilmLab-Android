# FilmLab Android WebView Shell (R12-M3.1)

This folder is an isolated Android project for the FilmLab standalone page. It does not modify the CEP/R8 sources.

## Runtime model

- **Zero third-party runtime dependencies.** `app/build.gradle` has an empty `dependencies` block; `androidx.webkit` and its transitive `androidx.core:1.1.0` are gone, so there is no `androidx.core.app.CoreComponentFactory` in the merged manifest or dex.
- Loads `https://appassets.androidplatform.net/standalone.html`.
- A pure-native `shouldInterceptRequest` + `AssetManager` server (`AssetServer` + `AssetMime`) serves APK `assets/`. It maps `.html`, `.js`/`.mjs` to `text/javascript`, `.css`, `.json`, `.woff2`/`.woff`/`.ttf`/`.otf`, `.png`/`.jpg`/`.webp`/`.svg`, `.wasm`, audio/video and a binary default.
- No `file:///android_asset/` loading, so workers, WebGL and localStorage stay on one HTTPS origin.
- `window.FLMobileBridge.saveImage(dataUrl, filename, mime)` writes JPEG/PNG/WebP bytes to:
  - Android 10+: `MediaStore.Images` under `Pictures/FilmLab/`.
  - Android 7-9: public `Pictures/FilmLab/` after storage permission, then MediaScanner.
- `WebChromeClient.onShowFileChooser` opens the system image picker for JPEG/PNG/WebP.
- Edge-to-edge is applied **after** `setContentView`, with every system-bar/inset call wrapped in `try/catch`; repeated insets are ignored when unchanged to avoid a layout loop.
- Back key closes result/settings/detail/accordion first, then walks back one step, then requires two presses on step 1 to exit.

## Crash visibility (never a silent black screen)

- `CrashReporter.install(this)` is the first statement in `MainActivity.onCreate`.
- An uncaught Java exception writes `files/last_crash.txt` and launches `CrashActivity` in the separate `:crash` process.
- `CrashActivity` shows a native dark scrollable page: model, API level, release/build/fingerprint, thread, pid, full stack, and a **copy** button. The same page replaces the WebView on `onRenderProcessGone`.
- WebView creation, configuration and `loadUrl` are all inside `try/catch`; main-frame load failures and HTTP errors also show the native page.

## Build

Prerequisites are installed outside the system by:

```powershell
E:\dsh-workspace\我的产出\影像工具\胶片模拟插件\com.dsh.filmlab\scripts\install_android_toolchain.ps1
```

Then build and sign:

```powershell
E:\dsh-workspace\我的产出\影像工具\胶片模拟插件\com.dsh.filmlab\scripts\build_apk.ps1
```

Output: `dist/FilmLab-android.apk`.

The build script re-creates `app/src/main/assets/` from the live web sources on every run. It copies only runtime files and excludes `js/core/vendor/mediapipe/`, docs, tests and source maps. AGP 8 omits v1 at minSdk 24, so the script re-signs the APK once with `apksigner` using `--min-sdk-version 18` to produce v1+v2+v3. The key is the local Android debug key: installable, not a Play Store release key.

## Notes

- The project lives under a Chinese path. AGP's non-ASCII path check is disabled with `android.overridePathCheck=true`; this build has been verified with Gradle 8.7 + AGP 8.5.2 + JDK 17.
- `targetSdk` remains 34, `compileSdk` 34, `minSdk` 24. Android 15/16 edge-to-edge is handled by the post-content inset setup above.
- An emulator or physical device is required for runtime checks of MediaStore, file chooser, back key, WebView insets and the crash page. Compilation, signing, package inventory and static code checks do not prove those runtime paths.
- No Android 16 / vivo OriginOS device was attached to this machine (`adb devices` showed only an API 19 Kindle), so the vivo logcat and cold-start result are still unverified.

