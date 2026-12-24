param(
  [string]$Notes = "",
  [string]$NotesFile = "",
  [switch]$Publish,
  [switch]$SkipBuild,
  [string]$GiteeToken = $env:GITEE_TOKEN,
  [string]$GitHubToken = $env:GITHUB_TOKEN,
  [string]$Proxy = "http://127.0.0.1:7897"
)

[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$conf = Get-Content "src-tauri/tauri.conf.json" -Raw -Encoding UTF8 | ConvertFrom-Json
$version = $conf.version
$tag = "v$version"
$keyPath = Join-Path $env:USERPROFILE ".tauri\opennavicat-updater.key"
if (-not (Test-Path $keyPath)) {
  throw "未找到更新签名私钥：$keyPath"
}

foreach ($f in @("splash.html", "src/components/AboutModal.tsx")) {
  $text = [System.IO.File]::ReadAllText($f, [System.Text.Encoding]::UTF8)
  $text = [System.Text.RegularExpressions.Regex]::Replace($text, "版本 \d+\.\d+\.\d+", "版本 $version")
  [System.IO.File]::WriteAllText($f, $text, (New-Object System.Text.UTF8Encoding($false)))
}

$env:TAURI_SIGNING_PRIVATE_KEY = $keyPath
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = ""
$env:TAURI_BUNDLER_TOOLS_GITHUB_MIRROR = "https://gh-proxy.com/https://github.com"
if (-not $env:HTTPS_PROXY) { $env:HTTPS_PROXY = $Proxy }
if (-not $env:HTTP_PROXY) { $env:HTTP_PROXY = $Proxy }

if (-not $SkipBuild) {
  pnpm tauri build --bundles nsis
  if ($LASTEXITCODE -ne 0) { throw "打包失败（exit code $LASTEXITCODE）" }
}

$nsisDir = "src-tauri/target/release/bundle/nsis"
$setupName = "openNavicat_${version}_x64-setup.exe"
$setupExe = Join-Path $nsisDir $setupName
$sigPath = "$setupExe.sig"
if (-not (Test-Path $setupExe) -or -not (Test-Path $sigPath)) {
  throw "未找到安装包或签名文件：$setupExe / $sigPath"
}

$signature = (Get-Content $sigPath -Raw).Trim()
$pubDate = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
if ($NotesFile -and (Test-Path $NotesFile)) {
  $Notes = [System.IO.File]::ReadAllText((Resolve-Path $NotesFile), [System.Text.Encoding]::UTF8).Trim()
}
$notesText = if ($Notes) { $Notes } else { "版本 $version 更新" }
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

$urls = @{
  "github" = "https://github.com/Cyc1215/openNavicat/releases/download/$tag/$setupName"
  "gitee"  = "https://gitee.com/cyclone12/open-navicat/releases/download/$tag/$setupName"
}

foreach ($key in $urls.Keys) {
  $outDir = "src-tauri/target/release-artifacts/$key"
  if (Test-Path $outDir) { Remove-Item (Join-Path $outDir "*") -Force }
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

Write-Host "已生成发布文件：" -ForegroundColor Green
Write-Host "  GitHub: src-tauri/target/release-artifacts/github/latest.json + $setupName"
Write-Host "  Gitee:  src-tauri/target/release-artifacts/gitee/latest.json + $setupName"

if (-not $Publish) {
  Write-Host "如需自动发布到 GitHub 与 Gitee Release，请加参数 -Publish -GiteeToken <令牌>" -ForegroundColor Yellow
  return
}

# 推送 master 与当前 tag 到两个远程（非强制，远程不一致时会报错而不是覆盖）
if (-not (git tag --list $tag)) {
  git tag $tag
  if ($LASTEXITCODE -ne 0) { throw "创建本地 tag $tag 失败" }
}
$ghRepoUrl = "https://github.com/Cyc1215/openNavicat.git"
$gtRepoUrl = "https://gitee.com/cyclone12/open-navicat.git"
$originUrl = (git remote get-url origin 2>$null)
if ($originUrl -eq $ghRepoUrl) {
  git -c http.proxy=$Proxy push origin master $tag
  if ($LASTEXITCODE -ne 0) { throw "推送 GitHub master/tag 失败" }
} else {
  git -c http.proxy=$Proxy push $ghRepoUrl master $tag
  if ($LASTEXITCODE -ne 0) { throw "推送 GitHub master/tag 失败" }
}
$giteeRemoteUrl = (git remote get-url gitee 2>$null)
if ($giteeRemoteUrl) {
  git push gitee master $tag
} else {
  git push $gtRepoUrl master $tag
}
if ($LASTEXITCODE -ne 0) { throw "推送 Gitee master/tag 失败" }

function Invoke-Curl {
  param([string[]]$CurlArgs)
  $ErrorActionPreference = "Continue"
  $output = & curl.exe @CurlArgs 2>&1 | Out-String
  $code = $LASTEXITCODE
  $ErrorActionPreference = "Stop"
  if ($code -ne 0) {
    $masked = $CurlArgs | ForEach-Object { if ($_.Length -gt 40 -and $_ -notmatch '^https?://') { '<redacted>' } else { $_ } }
    throw "curl.exe 请求失败（exit $code）：$output`n参数：$($masked -join ' | ')"
  }
  return $output.Trim()
}

# ---------------- GitHub ----------------
$ghToken = $GitHubToken
if (-not $ghToken) {
  $lines = "protocol=https`nhost=github.com`n`n" | git credential fill 2>$null
  foreach ($line in $lines) {
    if ($line.StartsWith("password=")) { $ghToken = $line.Substring("password=".Length) }
  }
}
if (-not $ghToken) { throw "未获取到 GitHub 凭据，请传 -GitHubToken 或先执行一次 git push" }

$ghAuth = @("-s", "-x", $Proxy, "-H", "Authorization: Bearer $ghToken", "-H", "Accept: application/vnd.github+json", "--max-time", "60")
$ghApi = "https://api.github.com/repos/Cyc1215/openNavicat"
$ghUpload = "https://uploads.github.com/repos/Cyc1215/openNavicat"

$ghRelJson = Invoke-Curl ($ghAuth + @("$ghApi/releases/tags/$tag"))
$ghRelease = $null
try { $ghRelease = $ghRelJson | ConvertFrom-Json } catch {}
if (-not $ghRelease.id) {
  $bodyObj = [ordered]@{ tag_name = $tag; target_commitish = "master"; name = "openNavicat $tag"; body = $notesText }
  $bodyFile = Join-Path $env:TEMP "opennavicat-gh-release-body.json"
  [System.IO.File]::WriteAllText($bodyFile, ($bodyObj | ConvertTo-Json -Depth 5), $utf8NoBom)
  $ghRelJson = Invoke-Curl ($ghAuth + @("-H", "Content-Type: application/json; charset=utf-8", "--data-binary", "@$bodyFile", "-X", "POST", "$ghApi/releases"))
  Remove-Item $bodyFile -Force -ErrorAction SilentlyContinue
  $ghRelease = $ghRelJson | ConvertFrom-Json
}
if (-not $ghRelease.id) { throw "GitHub 创建/查询 Release 失败：$ghRelJson" }
if ($Notes -or $NotesFile) {
  $patchObj = [ordered]@{ name = "openNavicat $tag"; body = $notesText }
  $patchFile = Join-Path $env:TEMP "opennavicat-gh-release-patch.json"
  [System.IO.File]::WriteAllText($patchFile, ($patchObj | ConvertTo-Json -Depth 5), $utf8NoBom)
  Invoke-Curl ($ghAuth + @("-H", "Content-Type: application/json; charset=utf-8", "--data-binary", "@$patchFile", "-X", "PATCH", "$ghApi/releases/$($ghRelease.id)")) | Out-Null
  Remove-Item $patchFile -Force -ErrorAction SilentlyContinue
}

foreach ($item in @(@{ path = "src-tauri/target/release-artifacts/github/latest.json"; name = "latest.json"; type = "application/json" }, @{ path = "src-tauri/target/release-artifacts/github/$setupName"; name = $setupName; type = "application/octet-stream" })) {
  $assetsJson = Invoke-Curl ($ghAuth + @("$ghApi/releases/$($ghRelease.id)/assets"))
  $assets = $assetsJson | ConvertFrom-Json
  foreach ($a in $assets) {
    if ($null -ne $a -and $a.name -eq $item.name) {
      Invoke-Curl ($ghAuth + @("-X", "DELETE", "$ghApi/releases/assets/$($a.id)")) | Out-Null
    }
  }
  $upJson = Invoke-Curl ($ghAuth + @("-H", "Content-Type: $($item.type)", "--max-time", "300", "--data-binary", "@$($item.path)", "-X", "POST", "$ghUpload/releases/$($ghRelease.id)/assets?name=$($item.name)"))
  $up = $upJson | ConvertFrom-Json
  if (-not $up.browser_download_url) { throw "GitHub 上传 $($item.name) 失败：$upJson" }
  Write-Host "GitHub 已上传：$($up.browser_download_url)" -ForegroundColor Green
}

# ---------------- Gitee ----------------
if (-not $GiteeToken) {
  throw "未提供 Gitee 令牌：请传 -GiteeToken <令牌> 或设置环境变量 GITEE_TOKEN（如只需重发 GitHub 可在 Gitee 网页手动传附件）"
}
$gtApi = "https://gitee.com/api/v5/repos/cyclone12/open-navicat"
$gtEncNotes = [uri]::EscapeDataString($notesText)
$gtEncName = [uri]::EscapeDataString("openNavicat $tag")

$gtRelJson = Invoke-Curl (@("-s", "--max-time", "30", "$gtApi/releases/tags/$tag"))
$gtRelease = $null
try { $gtRelease = $gtRelJson | ConvertFrom-Json } catch {}
if (-not $gtRelease.id) {
  $gtRelJson = Invoke-Curl (@("-s", "--max-time", "30", "-X", "POST", "-d", "access_token=$GiteeToken&tag_name=$tag&target_commitish=master&name=$gtEncName&body=$gtEncNotes", "$gtApi/releases"))
  $gtRelease = $gtRelJson | ConvertFrom-Json
}
if (-not $gtRelease.id) { throw "Gitee 创建/查询 Release 失败：$gtRelJson" }
if ($Notes -or $NotesFile) {
  Invoke-Curl (@("-s", "--max-time", "30", "-X", "PATCH", "-H", "Content-Type: application/x-www-form-urlencoded; charset=UTF-8", "-d", "access_token=$GiteeToken&tag_name=$tag&target_commitish=master&name=$gtEncName&body=$gtEncNotes", "$gtApi/releases/$($gtRelease.id)")) | Out-Null
}

$gtFiles = @(
  @{ path = "src-tauri/target/release-artifacts/gitee/latest.json"; name = "latest.json" },
  @{ path = "src-tauri/target/release-artifacts/gitee/$setupName"; name = $setupName }
)
foreach ($item in $gtFiles) {
  $listJson = Invoke-Curl (@("-s", "--max-time", "30", "$gtApi/releases/$($gtRelease.id)/attach_files?access_token=$GiteeToken"))
  $files = $listJson | ConvertFrom-Json
  foreach ($f in $files) {
    if ($null -ne $f -and $f.name -eq $item.name) {
      Invoke-Curl (@("-s", "--max-time", "30", "-X", "DELETE", "$gtApi/releases/$($gtRelease.id)/attach_files/$($f.id)?access_token=$GiteeToken")) | Out-Null
    }
  }
  $upJson = Invoke-Curl (@("-s", "--max-time", "300", "-X", "POST", "-H", "Accept: application/json", "-F", "access_token=$GiteeToken", "-F", "file=@$($item.path)", "$gtApi/releases/$($gtRelease.id)/attach_files"))
  $up = $upJson | ConvertFrom-Json
  if (-not $up.browser_download_url) { throw "Gitee 上传 $($item.name) 失败：$upJson" }
  Write-Host "Gitee 已上传：$($up.browser_download_url)" -ForegroundColor Green
}

Write-Host "全部发布完成：$tag" -ForegroundColor Green
