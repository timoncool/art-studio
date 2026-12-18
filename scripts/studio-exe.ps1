# Local Windows iteration: the production desktop shell, no Vite or separate server.
param([switch]$BuildOnly, [switch]$UiOnly)
$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot -Parent
$desktop = Join-Path $repo 'desktop/src-tauri'
$target = Join-Path $desktop 'target'
$release = Join-Path $target 'release'
$exe = Join-Path $release 'Art-Studio.exe'
$web = Join-Path $repo 'frontend'
$root = if ($env:ART_STUDIO_ROOT) { (Resolve-Path -LiteralPath $env:ART_STUDIO_ROOT).Path } else { $repo }
$port = if ($env:ART_STUDIO_PORT) { [int]$env:ART_STUDIO_PORT } else { 8798 }
$url = "http://127.0.0.1:$port"
function Get-StudioHealth {
    try { $info = Invoke-RestMethod "$url/health" -TimeoutSec 2 } catch { return }
    if ($info.app -ne 'art-studio') { throw "Another service owns $url" }
    return $info
}
if (!$BuildOnly -and !$UiOnly) {
    $running = Get-StudioHealth
    if ($running) { Write-Output "Already running: $url ($($running.service_executable))"; return }
    if (Get-Process -Name Art-Studio,art-studio-desktop,art-server -ErrorAction SilentlyContinue) {
        throw 'Art Studio is already running on another port. No second server started.'
    }
}
New-Item -ItemType Directory -Force -Path $target | Out-Null
$stamp = Join-Path $target 'studio-ui.sha256'
$index = Join-Path $web 'dist/index.html'
Push-Location $repo
try {
    $sources = @(
        Get-ChildItem "$web/src","$web/public" -Recurse -File -ErrorAction SilentlyContinue
        Get-ChildItem $web -File -Force
        Get-Item "$desktop/tauri.conf.json","$repo/CHANGELOG.md"
    ) | Sort-Object FullName
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $lines = foreach ($file in $sources) {
            $file.FullName + ':' + [Convert]::ToBase64String($sha.ComputeHash([IO.File]::ReadAllBytes($file.FullName)))
        }
        $lines += Get-ChildItem Env:VITE_* | Sort-Object Name | ForEach-Object { $_.Name + '=' + $_.Value }
        $digest = [Convert]::ToBase64String($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes(($lines -join '|'))))
    } finally { $sha.Dispose() }
    if (!(Test-Path $index) -or !(Test-Path $stamp) -or (Get-Content $stamp -Raw).Trim() -ne $digest) {
        npm.cmd --prefix frontend run build
        if ($LASTEXITCODE) { throw 'Frontend build failed' }
        Set-Content $stamp $digest -Encoding ascii
    } else { Write-Output 'Frontend cache hit' }
    if ($root -ne $repo) {
        $destination = Join-Path $root 'frontend/dist'
        New-Item -ItemType Directory -Force -Path $destination | Out-Null
        Copy-Item "$web/dist/static" $destination -Recurse -Force
        Copy-Item "$web/dist/*" $destination -Exclude static -Recurse -Force
    }
    if ($UiOnly) { Write-Output "UI ready. Refresh $url"; return }
    cargo build --locked --release --bin art-studio-desktop --manifest-path "$desktop/Cargo.toml" --target-dir $target
    if ($LASTEXITCODE) { throw 'Desktop build failed' }
    $binary = Join-Path $release 'art-studio-desktop.exe'
    if (!(Test-Path $exe) -or (Get-FileHash $exe).Hash -ne (Get-FileHash $binary).Hash) {
        Copy-Item -LiteralPath $binary -Destination $exe -Force
    }
    if ($BuildOnly) { Write-Output $exe; return }
    # Keep native placement and allocation diagnostics even when the parent exports RUST_LOG=warn.
    $env:RUST_LOG = if ($env:RUST_LOG) { "$env:RUST_LOG,sdcpp=info" } else { "info,ort=warn" }
    $env:ART_STUDIO_ROOT = $root
    $process = Start-Process -FilePath $exe -WorkingDirectory $root -WindowStyle Hidden -PassThru
    for ($n = 0; $n -lt 100; $n++) {
        if ($process.HasExited) { throw 'Art Studio exited before startup' }
        $server = Get-StudioHealth
        if ($server) {
            if ($server.service_executable -ne $exe) { throw "Unexpected server at $url" }
            Write-Output "Art Studio PID $($process.Id): $url"
            return
        }
        Start-Sleep -Milliseconds 200
    }
    throw "Art Studio did not become ready at $url"
} finally { Pop-Location }
