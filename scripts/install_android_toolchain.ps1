param(
    [string]$SdkRoot = "E:\dsh-workspace\_tools\android-sdk",
    [string]$JdkHome = "C:\Program Files\Microsoft\jdk-17.0.9.8-hotspot"
)

$ErrorActionPreference = "Stop"
$toolsRoot = Split-Path -Parent $SdkRoot
$downloads = Join-Path $toolsRoot "_downloads"
$gradleRoot = Join-Path $toolsRoot "gradle-8.7"
$pluginRoot = Split-Path -Parent $PSScriptRoot
$androidRoot = Join-Path $pluginRoot "android"
$wrapperSeed = Join-Path $toolsRoot "gradle-wrapper-seed"

New-Item -ItemType Directory -Force -Path $downloads | Out-Null

if (-not (Test-Path -LiteralPath (Join-Path $JdkHome "bin\java.exe"))) {
    throw "JDK17 not found: $JdkHome"
}
$env:JAVA_HOME = $JdkHome
$env:PATH = (Join-Path $JdkHome "bin") + ";" + $env:PATH

$cmdZip = Join-Path $downloads "commandlinetools.zip"
if (-not (Test-Path -LiteralPath $cmdZip)) {
    & curl.exe -L --fail --retry 3 --connect-timeout 20 -o $cmdZip "https://dl.google.com/android/repository/commandlinetools-win-11076708_latest.zip"
    if ($LASTEXITCODE -ne 0) { throw "commandlinetools download failed: $LASTEXITCODE" }
}

$gradleZip = Join-Path $downloads "gradle-8.7-bin.zip"
if (-not (Test-Path -LiteralPath $gradleZip)) {
    & curl.exe -L --fail --retry 3 --connect-timeout 20 -o $gradleZip "https://services.gradle.org/distributions/gradle-8.7-bin.zip"
    if ($LASTEXITCODE -ne 0) { throw "gradle download failed: $LASTEXITCODE" }
}

$cmdlineLatest = Join-Path $SdkRoot "cmdline-tools\latest"
if (-not (Test-Path -LiteralPath (Join-Path $cmdlineLatest "bin\sdkmanager.bat"))) {
    $tmp = Join-Path $toolsRoot ".tmp-cmdline"
    if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Recurse -Force }
    Expand-Archive -LiteralPath $cmdZip -DestinationPath $tmp -Force
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $cmdlineLatest) | Out-Null
    Move-Item -LiteralPath (Join-Path $tmp "cmdline-tools") -Destination $cmdlineLatest
    Remove-Item -LiteralPath $tmp -Recurse -Force
}

if (-not (Test-Path -LiteralPath (Join-Path $gradleRoot "bin\gradle.bat"))) {
    Expand-Archive -LiteralPath $gradleZip -DestinationPath $toolsRoot -Force
}

$sdkmanager = Join-Path $cmdlineLatest "bin\sdkmanager.bat"
$env:ANDROID_HOME = $SdkRoot
$env:ANDROID_SDK_ROOT = $SdkRoot

$licenseAnswers = ((1..30) | ForEach-Object { "y" }) -join "`n"
$licenseAnswers | & $sdkmanager --sdk_root=$SdkRoot --licenses
if ($LASTEXITCODE -ne 0) { Write-Output "WARN: sdkmanager --licenses exit=$LASTEXITCODE" }

& $sdkmanager --sdk_root=$SdkRoot --install "platform-tools" "platforms;android-34" "build-tools;34.0.0"
if ($LASTEXITCODE -ne 0) { throw "sdkmanager install failed: $LASTEXITCODE" }

New-Item -ItemType Directory -Force -Path $wrapperSeed | Out-Null
Set-Content -LiteralPath (Join-Path $wrapperSeed "settings.gradle") -Value "" -Encoding ascii
$gradleBat = Join-Path $gradleRoot "bin\gradle.bat"
& $gradleBat -p $wrapperSeed wrapper --gradle-version 8.7 --distribution-type bin
if ($LASTEXITCODE -ne 0) { throw "gradle wrapper generation failed: $LASTEXITCODE" }

foreach ($rel in @("gradle", "gradlew", "gradlew.bat")) {
    $src = Join-Path $wrapperSeed $rel
    $dst = Join-Path $androidRoot $rel
    if (Test-Path -LiteralPath $src) {
        if (Test-Path -LiteralPath $dst) { Remove-Item -LiteralPath $dst -Recurse -Force }
        Copy-Item -LiteralPath $src -Destination $dst -Recurse -Force
    }
}

Write-Output "SDK_ROOT=$SdkRoot"
Write-Output "JDK_HOME=$JdkHome"
Write-Output "GRADLE_HOME=$gradleRoot"
& (Join-Path $JdkHome "bin\java.exe") -version
& (Join-Path $SdkRoot "platform-tools\adb.exe") version
& (Join-Path $SdkRoot "build-tools\34.0.0\apksigner.bat") --version
