param(
  [string]$Notes = ""
)

[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$conf = Get-Content "src-tauri/tauri.conf.json" -Raw | ConvertFrom-Json
$version = $conf.version

foreach ($f in @("splash.html", "src/components/AboutModal.tsx")) {
  $text = [System.IO.File]::ReadAllText($f, [System.Text.Encoding]::UTF8)
  $text = [System.Text.RegularExpressions.Regex]::Replace($text, "版本 \d+\.\d+\.\d+", "版本 $version")
  [System.IO.File]::WriteAllText($f, $text, (New-Object System.Text.UTF8Encoding($false)))
}
$keyPath = Join-Path $env:USERPROFILE ".tauri\opennavicat-updater.key"
if (-not (Test-Path $keyPath)) {
  throw "未找到更新签名私钥：$keyPath"
}

$env:TAURI_SIGNING_PRIVATE_KEY = $keyPath
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = ""
$env:TAURI_BUNDLER_TOOLS_GITHUB_MIRROR = "https://gh-proxy.com/https://github.com"
if (-not $env:HTTPS_PROXY) { $env:HTTPS_PROXY = "http://127.0.0.1:7897" }
if (-not $env:HTTP_PROXY) { $env:HTTP_PROXY = "http://127.0.0.1:7897" }

pnpm tauri build --bundles nsis
if ($LASTEXITCODE -ne 0) { throw "打包失败（exit code $LASTEXITCODE）" }

$nsisDir = "src-tauri/target/release/bundle/nsis"
$setupName = "openNavicat_${version}_x64-setup.exe"
$setupExe = Join-Path $nsisDir $setupName
$sigPath = "$setupExe.sig"
if (-not (Test-Path $setupExe) -or -not (Test-Path $sigPath)) {
  throw "未找到安装包或签名文件：$setupExe / $sigPath"
}

$signature = (Get-Content $sigPath -Raw).Trim()
$pubDate = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
$notesText = if ($Notes) { $Notes } else { "版本 $version 更新" }
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

$urls = @{
  "github" = "https://github.com/Cyc1215/openNavicat/releases/download/v$version/$setupName"
  "gitee"  = "https://gitee.com/cyclone12/open-navicat/releases/download/v$version/$setupName"
}

foreach ($key in $urls.Keys) {
  $outDir = "src-tauri/target/release-artifacts/$key"
  New-Item -ItemType Directory -Force -Path $outDir | Out-Null
  Copy-Item $setupExe $outDir -Force

  $manifest = [ordered]@{
    version   = $version
    notes     = $notesText
    pub_date  = $pubDate
    platforms = [ordered]@{
      "windows-x86_64" = [ordered]@{
        signature = $signature
        url       = $urls[$key]
      }
    }
  }
  [System.IO.File]::WriteAllText(
    (Join-Path $outDir "latest.json"),
    ($manifest | ConvertTo-Json -Depth 5),
    $utf8NoBom
  )
}

Write-Host ""
Write-Host "已生成发布文件：" -ForegroundColor Green
Write-Host "GitHub Release (tag: v$version) -> 上传 src-tauri/target/release-artifacts/github/ 下的 latest.json 和 $setupName"
Write-Host "Gitee Release  (tag: v$version) -> 上传 src-tauri/target/release-artifacts/gitee/ 下的 latest.json 和 $setupName"
