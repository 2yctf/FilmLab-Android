param(
    [string]$JdkHome = "C:\Program Files\Microsoft\jdk-17.0.9.8-hotspot",
    [string]$SdkRoot = "E:\dsh-workspace\_tools\android-sdk",
    [string]$GradleHome = "E:\dsh-workspace\_tools\gradle-8.7",
    [string]$DebugKeystore = "C:\Users\asus\.android\debug.keystore"
)

$ErrorActionPreference = "Stop"
$pluginRoot = Split-Path -Parent $PSScriptRoot
$androidRoot = Join-Path $pluginRoot "android"
$distDir = Join-Path $pluginRoot "dist"
$assetsDir = Join-Path $androidRoot "app\src\main\assets"
$logPath = Join-Path $distDir "build_apk.log"

New-Item -ItemType Directory -Force -Path $distDir | Out-Null

try {
    Write-Output "== FilmLab R12-M9 APK build =="
    Write-Output ("PLUGIN_ROOT=" + $pluginRoot)
    Write-Output ("ANDROID_ROOT=" + $androidRoot)
    Write-Output ("SDK_ROOT=" + $SdkRoot)

    if (-not (Test-Path -LiteralPath (Join-Path $JdkHome "bin\java.exe"))) {
        throw "JDK17 not found: $JdkHome"
    }
    if (-not (Test-Path -LiteralPath (Join-Path $SdkRoot "platforms\android-34\android.jar"))) {
        throw "Android 34 platform missing. Run scripts\install_android_toolchain.ps1 first."
    }
    if (-not (Test-Path -LiteralPath (Join-Path $SdkRoot "build-tools\34.0.0\apksigner.bat"))) {
        throw "build-tools 34.0.0 missing."
    }
    if (-not (Test-Path -LiteralPath $DebugKeystore)) {
        throw "Debug keystore not found: $DebugKeystore"
    }
    $gradlew = Join-Path $androidRoot "gradlew.bat"
    if (-not (Test-Path -LiteralPath $gradlew)) {
        throw "gradlew.bat missing. Run scripts\install_android_toolchain.ps1 first."
    }

    $env:JAVA_HOME = $JdkHome
    $env:ANDROID_HOME = $SdkRoot
    $env:ANDROID_SDK_ROOT = $SdkRoot
    $env:GRADLE_USER_HOME = Join-Path (Split-Path -Parent $SdkRoot) "gradle-home"
    $env:PATH = (Join-Path $JdkHome "bin") + ";" + (Join-Path $SdkRoot "platform-tools") + ";" + $env:PATH

    $localProps = Join-Path $androidRoot "local.properties"
    $sdkLine = "sdk.dir=" + ($SdkRoot.Replace("\", "/"))
    [IO.File]::WriteAllText($localProps, $sdkLine + "`r`n", (New-Object Text.UTF8Encoding($false)))

    if (Test-Path -LiteralPath $assetsDir) {
        $item = Get-Item -LiteralPath $assetsDir -Force
        if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.LinkType) {
            throw "Refusing to delete reparse-point assets directory: $assetsDir"
        }
        Remove-Item -LiteralPath $assetsDir -Recurse -Force
    }
    New-Item -ItemType Directory -Force -Path (Join-Path $assetsDir "js\core") | Out-Null
    New-Item -ItemType Directory -Force -Path (Join-Path $assetsDir "css") | Out-Null

    Copy-Item -LiteralPath (Join-Path $pluginRoot "standalone.html") -Destination $assetsDir -Force
    Copy-Item -LiteralPath (Join-Path $pluginRoot "css\mobile.css") -Destination (Join-Path $assetsDir "css") -Force
    Copy-Item -LiteralPath (Join-Path $pluginRoot "css\panel.css") -Destination (Join-Path $assetsDir "css") -Force
    Copy-Item -LiteralPath (Join-Path $pluginRoot "css\workbench.css") -Destination (Join-Path $assetsDir "css") -Force
    Copy-Item -LiteralPath (Join-Path $pluginRoot "js\fl_grade.js") -Destination (Join-Path $assetsDir "js") -Force
    Copy-Item -LiteralPath (Join-Path $pluginRoot "js\filmCanvas.js") -Destination (Join-Path $assetsDir "js") -Force

    $coreRoot = Join-Path $pluginRoot "js\core"
    Get-ChildItem -LiteralPath $coreRoot -Recurse -File | ForEach-Object {
        $rel = $_.FullName.Substring($coreRoot.Length + 1)
        $dst = Join-Path (Join-Path $assetsDir "js\core") $rel
        $parent = Split-Path -Parent $dst
        if (-not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
        Copy-Item -LiteralPath $_.FullName -Destination $dst -Force
    }

    # R12-M7：纹理 / 字体 / 内置试片，全部按原分辨率打包，不做有损压缩。
    foreach ($sub in @("textures", "fonts", "samples")) {
        $src = Join-Path (Join-Path $pluginRoot "assets") $sub
        if (-not (Test-Path -LiteralPath $src)) { throw ("Missing asset folder: assets\" + $sub) }
        $rootDst = Join-Path (Join-Path $assetsDir "assets") $sub
        New-Item -ItemType Directory -Force -Path $rootDst | Out-Null
        Get-ChildItem -LiteralPath $src -Recurse -File | ForEach-Object {
            $rel = $_.FullName.Substring($src.Length + 1)
            $dst = Join-Path $rootDst $rel
            $parent = Split-Path -Parent $dst
            if (-not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
            Copy-Item -LiteralPath $_.FullName -Destination $dst -Force
        }
    }

    $forbidden = Get-ChildItem -LiteralPath $assetsDir -Recurse -Force | Where-Object {
        $_.Name -match "\.(md|map|psd)$" -or $_.Name -match "^test"
    }
    if ($forbidden) {
        throw ("Forbidden assets leaked into APK assets: " + (($forbidden | ForEach-Object { $_.FullName }) -join ", "))
    }

    $required = @(
        "standalone.html",
        "js\core\luts_bundle.js",
        "js\core\grain-worker.js",
        "js\core\mask-worker.js",
        "js\core\texture-pack.js",
        "js\core\collage.js",
        "js\core\font-pack.js",
        "js\core\vendor\mediapipe\face_landmarker.task",
        "js\core\vendor\mediapipe\selfie_multiclass_256x256.tflite",
        "js\core\vendor\mediapipe\vision_wasm_internal.wasm",
        "js\core\vendor\mediapipe\vision_wasm_internal.js",
        "js\core\vendor\mediapipe\vision_bundle.mjs",
        "assets\textures\grain_medium.png",
        "assets\textures\leak_amber.png",
        "assets\textures\dust_scratches.png",
        "assets\fonts\NotoSerifSC-VF.ttf",
        "assets\fonts\NotoSansMono-VF.ttf",
        "assets\fonts\DSEG14ClassicMini-Italic.ttf",
        "assets\samples\hq-portrait.jpg"
    )
    foreach ($rel in $required) {
        $p = Join-Path $assetsDir $rel
        if (-not (Test-Path -LiteralPath $p)) { throw "Required asset missing: $rel" }
    }

    $gradleText = [IO.File]::ReadAllText((Join-Path $androidRoot "app\build.gradle"), [Text.Encoding]::UTF8)
    if ($gradleText -notmatch "noCompress\s*'tflite'\s*,\s*'task'\s*,\s*'wasm'") {
        throw "build.gradle androidResources noCompress for tflite/task/wasm missing"
    }
    if ($gradleText -match "androidx") { throw "build.gradle contains androidx" }
    Write-Output "OK build.gradle noCompress tflite/task/wasm, no androidx"

    $assetFiles = Get-ChildItem -LiteralPath $assetsDir -Recurse -File
    $assetBytes = ($assetFiles | Measure-Object -Property Length -Sum).Sum
    Write-Output ("ASSETS=" + $assetFiles.Count + " files / " + $assetBytes + " bytes")

    $manifest = [ordered]@{
        version = "R12-M9"
        generated = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
        files = $assetFiles.Count
        bytes = $assetBytes
    }
    $manifestPath = Join-Path $assetsDir "asset-manifest.json"
    [IO.File]::WriteAllText($manifestPath, ($manifest | ConvertTo-Json), (New-Object Text.UTF8Encoding($false)))

    Write-Output "== Gradle assembleRelease =="
    & $gradlew -p $androidRoot :app:assembleRelease --no-daemon --stacktrace
    if ($LASTEXITCODE -ne 0) { throw "Gradle assembleRelease failed: $LASTEXITCODE" }

    $srcApk = Join-Path $androidRoot "app\build\outputs\apk\release\app-release.apk"
    if (-not (Test-Path -LiteralPath $srcApk)) { throw "APK not produced: $srcApk" }
    $dstApk = Join-Path $distDir "FilmLab-android.apk"
    Copy-Item -LiteralPath $srcApk -Destination $dstApk -Force

    $apksigner = Join-Path $SdkRoot "build-tools\34.0.0\apksigner.bat"
    $aapt2 = Join-Path $SdkRoot "build-tools\34.0.0\aapt2.exe"
    $zipalign = Join-Path $SdkRoot "build-tools\34.0.0\zipalign.exe"
    $apkanalyzer = Join-Path $SdkRoot "cmdline-tools\latest\bin\apkanalyzer.bat"

    # AGP 8 omits v1 when minSdk >= 24 even with enableV1Signing. Re-sign once with
    # an explicit v1 profile so the artifact carries v1 + v2 + v3. Manifest minSdk
    # stays 24; Android 16 uses v2/v3, older verifiers can still read v1.
    Write-Output "== apksigner re-sign (v1+v2+v3) =="
    $resigned = $dstApk + ".resigned.apk"
    Remove-Item -LiteralPath $resigned -Force -ErrorAction SilentlyContinue
    & $apksigner sign --ks $DebugKeystore --ks-key-alias androiddebugkey `
        --ks-pass pass:android --key-pass pass:android `
        --v1-signing-enabled true --v2-signing-enabled true `
        --v3-signing-enabled true --v4-signing-enabled false `
        --min-sdk-version 18 --out $resigned $dstApk
    if ($LASTEXITCODE -ne 0) { throw "apksigner re-sign failed: $LASTEXITCODE" }
    Copy-Item -LiteralPath $resigned -Destination $dstApk -Force
    Remove-Item -LiteralPath $resigned -Force

    Write-Output "== apksigner verify =="
    $signOut = & $apksigner verify --verbose --min-sdk-version 18 --print-certs $dstApk
    $signOut | ForEach-Object { Write-Output $_ }
    if ($LASTEXITCODE -ne 0) { throw "apksigner verify failed: $LASTEXITCODE" }
    $signOutDefault = & $apksigner verify --verbose $dstApk
    Write-Output "== apksigner verify (default minSdk profile) =="
    $signOutDefault | Select-String -Pattern 'Verified using v1|Verified using v2|Verified using v3' | ForEach-Object { Write-Output $_.Line }
    $v1 = ($signOut | Select-String -Pattern 'Verified using v1 scheme.*: true').Count
    $v2 = ($signOut | Select-String -Pattern 'Verified using v2 scheme.*: true').Count
    $v3 = ($signOut | Select-String -Pattern 'Verified using v3 scheme.*: true').Count
    if ($v1 -lt 1 -or $v2 -lt 1 -or $v3 -lt 1) {
        throw "Signature scheme incomplete: v1=$v1 v2=$v2 v3=$v3"
    }
    Write-Output ("SIGN_SCHEMES=v1:true,v2:true,v3:true")
    & $zipalign -c 4 $dstApk
    if ($LASTEXITCODE -ne 0) { throw "zipalign check failed: $LASTEXITCODE" }
    Write-Output "OK zipalign 4"

    Write-Output "== APK asset inventory =="
    $jar = Join-Path $JdkHome "bin\jar.exe"
    $jarList = & $jar tf $dstApk
    $assetList = $jarList | Where-Object { $_ -like "assets/*" }
    $assetList | Set-Content -LiteralPath (Join-Path $distDir "apk_assets.txt") -Encoding ascii
    Write-Output ("APK_ASSET_ENTRIES=" + $assetList.Count)
    foreach ($needle in @("assets/standalone.html", "assets/js/core/luts_bundle.js", "assets/js/core/grain-worker.js", "assets/js/core/mask-worker.js",
            "assets/js/core/vendor/mediapipe/face_landmarker.task", "assets/js/core/vendor/mediapipe/selfie_multiclass_256x256.tflite",
            "assets/js/core/vendor/mediapipe/vision_wasm_internal.wasm", "assets/js/core/vendor/mediapipe/vision_wasm_internal.js",
            "assets/js/core/vendor/mediapipe/vision_bundle.mjs", "assets/assets/textures/grain_medium.png",
            "assets/assets/fonts/NotoSerifSC-VF.ttf", "assets/assets/samples/hq-portrait.jpg")) {
        if (-not ($assetList -contains $needle)) { throw "APK missing $needle" }
        Write-Output ("OK " + $needle)
    }
    $mediapipe = $jarList | Where-Object { $_ -match "assets/js/core/vendor/mediapipe/" }
    if (-not $mediapipe -or $mediapipe.Count -lt 5) {
        throw ("APK mediapipe bundle incomplete: " + $mediapipe.Count)
    }
    $mediapipe | ForEach-Object { Write-Output ("MEDIAPIPE " + $_) }
    Write-Output ("OK mediapipe assets=" + $mediapipe.Count)

    Write-Output "== APK purity: classes.dex / META-INF =="
    $metaList = $jarList | Where-Object { $_ -like "META-INF/*" }
    $metaList | Set-Content -LiteralPath (Join-Path $distDir "apk_meta.txt") -Encoding ascii
    Write-Output ("META_INF_ENTRIES=" + $metaList.Count)
    $badMeta = $metaList | Select-String -Pattern 'androidx|CoreComponentFactory'
    if ($badMeta) { throw ("META-INF still contains forbidden names: " + (($badMeta | ForEach-Object { $_.Line }) -join ", ")) }
    Write-Output "OK META-INF has no androidx/CoreComponentFactory"
    $dexPackages = & $apkanalyzer dex packages $dstApk
    $badDex = $dexPackages | Select-String -Pattern 'androidx\.core|CoreComponentFactory|androidx\.webkit'
    if ($badDex) {
        throw ("classes.dex still contains forbidden classes: " + (($badDex | ForEach-Object { $_.Line.Trim() }) -join " | "))
    }
    Write-Output "OK classes.dex no androidx.core / CoreComponentFactory / androidx.webkit"
    $dexCheck = & $apkanalyzer dex code --class com.dsh.filmlab.AssetServer $dstApk
    if (-not ($dexCheck -match 'safePath|shouldInterceptRequest')) {
        throw "AssetServer is missing from classes.dex"
    }
    Write-Output "OK AssetServer present in classes.dex"
    $dexIcon = & $apkanalyzer manifest print $dstApk | Select-String -Pattern 'android:icon=|android:roundIcon='
    if (-not $dexIcon -or $dexIcon.Count -lt 2) { throw "AndroidManifest.xml is missing icon/roundIcon attributes" }
    $dexIcon | ForEach-Object { Write-Output ("MANIFEST " + $_.Line.Trim()) }
    $badging = & $aapt2 dump badging $dstApk
    $iconBadging = $badging | Select-String -Pattern 'application-icon'
    if (-not $iconBadging) { throw "aapt2 badging has no application-icon" }
    $iconBadging | Select-Object -First 2 | ForEach-Object { Write-Output ("BADGING " + $_.Line.Trim()) }
    $resDump = & $aapt2 dump resources $dstApk
    $iconRes = $resDump | Select-String -Pattern 'mipmap/ic_launcher'
    if (-not $iconRes -or $iconRes.Count -lt 2) { throw "APK resource table missing mipmap/ic_launcher entries" }
    $iconRes | ForEach-Object { Write-Output ("RES " + $_.Line.Trim()) }

    $apkInfo = Get-Item -LiteralPath $dstApk
    $sha = (Get-FileHash -LiteralPath $dstApk -Algorithm SHA256).Hash
    $info = [ordered]@{
        apk = $dstApk
        bytes = $apkInfo.Length
        sha256 = $sha
        version = "R12-M9"
        assets = $assetFiles.Count
        assetEntries = $assetList.Count
        assetBytes = $assetBytes
        signature = "v1+v2+v3 (debug keystore)"
        icon = "@mipmap/ic_launcher"
        androidx = "none"
        mediapipe = "5 files / 29901115 bytes (noCompress)"
        built = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
    }
    [IO.File]::WriteAllText((Join-Path $distDir "build_info.json"), ($info | ConvertTo-Json), (New-Object Text.UTF8Encoding($false)) )
    Write-Output ("APK=" + $dstApk)
    Write-Output ("APK_BYTES=" + $apkInfo.Length)
    Write-Output ("APK_SHA256=" + $sha)
    Write-Output "BUILD_OK"
}
catch {
    Write-Output ("BUILD_FAILED: " + $_.Exception.Message)
    throw
}
