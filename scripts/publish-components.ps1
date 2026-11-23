<#
Publish the catalogue of models and engine builds: check every new or changed file address (the size and SHA-256
of the bytes actually served), raise the sequence above both the committed and the published catalogue, sign it with
the program's updater key and check the signature with the program's own test. Copied from YuE2 Studio's
publish-components.ps1; the source here is docs/components/1/components.json itself.

  scripts/publish-components.ps1            # check, sign, leave the result for a commit
  scripts/publish-components.ps1 -SkipFetch # sign without downloading (no address changed)

The site serves docs/ of main: the catalogue reaches the programs when the commit is on main.
The key is the one build-release.ps1 signs updates with: %USERPROFILE%\.tauri\art-studio-updater.key and its
.password beside it, or TAURI_SIGNING_PRIVATE_KEY(_PASSWORD).
#>
param([switch]$SkipFetch)
$ErrorActionPreference = 'Stop'
# Windows PowerShell turns a native program's stderr into a terminating error under Stop; its exit code decides instead.
function Invoke-Native([string]$Failure, [scriptblock]$Command) {
    $ErrorActionPreference = 'Continue'
    & $Command 2>&1 | ForEach-Object { Write-Host "$_" }
    if ($LASTEXITCODE -ne 0) { throw "[ERROR] $Failure" }
}

$root = Split-Path -Parent $PSScriptRoot
$relative = 'docs/components/1/components.json'
$catalogue = Join-Path $root $relative
$publishedUrl = 'https://timoncool.github.io/art-studio/components/1/components.json'

$keyFile = Join-Path $env:USERPROFILE '.tauri\art-studio-updater.key'
if ([string]::IsNullOrWhiteSpace($env:TAURI_SIGNING_PRIVATE_KEY) -and (Test-Path $keyFile)) {
    $env:TAURI_SIGNING_PRIVATE_KEY = (Get-Content -Raw $keyFile).Trim()
}
if ([string]::IsNullOrWhiteSpace($env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD) -and (Test-Path "$keyFile.password")) {
    $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = (Get-Content -Raw "$keyFile.password").Trim()
}
foreach ($name in 'TAURI_SIGNING_PRIVATE_KEY', 'TAURI_SIGNING_PRIVATE_KEY_PASSWORD') {
    if ([string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable($name))) { throw "[ERROR] $name is empty" }
}

$committed = git -C $root ls-tree --name-only HEAD -- $relative
$old = if ($committed) { git -C $root show "HEAD:$relative" | Out-String | ConvertFrom-Json } else { $null }
$live = $null
try { $live = Invoke-RestMethod -Uri $publishedUrl -Headers @{ 'Cache-Control' = 'no-cache' } -TimeoutSec 30 } catch {
    $status = $_.Exception.Response.StatusCode.value__
    if ($status -ne 404) { throw "[ERROR] the published catalogue could not be read: $($_.Exception.Message)" }
    Write-Output "[..] nothing is published at $publishedUrl yet"
}

$text = [IO.File]::ReadAllText($catalogue)
$data = $text | ConvertFrom-Json
if ($data.product -ne 'art-studio') { throw "[ERROR] the catalogue is for '$($data.product)', not art-studio" }

# a published release never leaves the catalogue: a build someone holds or went back to must keep loading
foreach ($earlier in @($old, $live) | Where-Object { $_ -and $_.engines }) {
    foreach ($engine in $earlier.engines.PSObject.Properties) {
        $now = @($data.engines.($engine.Name).releases | ForEach-Object { $_.version })
        foreach ($release in $engine.Value.releases) {
            if ($now -notcontains $release.version) { throw "[ERROR] release $($release.version) of $($engine.Name) was published and is gone; keep it (withdrawn: true stops offering it)" }
        }
    }
}

# every downloadable entry, by id: the model files and each engine's builds and runtimes
function Get-Entries($doc) {
    $all = @{}
    if (-not $doc) { return $all }
    foreach ($file in $doc.files) { $all[$file.id] = $file }
    if ($doc.engines) {
        foreach ($engine in $doc.engines.PSObject.Properties) {
            foreach ($release in $engine.Value.releases) { foreach ($build in $release.builds) { $all["$($build.id)@$($release.version)"] = $build } }
            foreach ($runtime in $engine.Value.runtimes) { $all[$runtime.id] = $runtime }
        }
    }
    return $all
}

if (-not $SkipFetch) {
    $before = Get-Entries $old
    $work = Join-Path ([IO.Path]::GetTempPath()) ("art-components-" + [guid]::NewGuid())
    New-Item -ItemType Directory -Path $work | Out-Null
    try {
        foreach ($entry in (Get-Entries $data).GetEnumerator()) {
            $file = $entry.Value
            $was = $before[$entry.Key]
            if ($was -and $was.url -eq $file.url -and $was.sha256 -eq $file.sha256 -and $was.bytes -eq $file.bytes) { continue }
            Write-Output "[..] checking $($entry.Key)"
            $temp = Join-Path $work 'download'
            try {
                Invoke-Native "$($entry.Key): $($file.url) is not reachable" { curl.exe -fsSL --retry 3 -o $temp $file.url }
                $length = (Get-Item $temp).Length
                $sha = (Get-FileHash -Algorithm SHA256 $temp).Hash.ToLowerInvariant()
                if ($length -ne $file.bytes -or $sha -ne $file.sha256) {
                    throw "[ERROR] $($entry.Key): served $length bytes, SHA $sha; the catalogue says $($file.bytes), $($file.sha256)"
                }
            } finally { Remove-Item -LiteralPath $temp -Force -ErrorAction SilentlyContinue }
        }
    } finally { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue }
}

$sequence = 1 + (@(0, $(if ($old) { [int64]$old.sequence } else { 0 }), $(if ($live) { [int64]$live.sequence } else { 0 }), ([int64]$data.sequence - 1)) | Measure-Object -Maximum).Maximum
$today = (Get-Date).ToString('yyyy-MM-dd')
$text = [regex]::Replace($text, '"sequence":\s*\d+', "`"sequence`": $sequence", 1)
$text = [regex]::Replace($text, '"published":\s*"[^"]*"', "`"published`": `"$today`"", 1)
[IO.File]::WriteAllText($catalogue, $text, (New-Object Text.UTF8Encoding $false))
Write-Output "[..] sequence $sequence, published $today"

$tauri = Join-Path $root 'desktop\node_modules\.bin\tauri.cmd'
Push-Location (Join-Path $root 'desktop')
try {
    if (Test-Path $tauri) { Invoke-Native 'signing failed' { & $tauri signer sign $catalogue } }
    else { Invoke-Native 'signing failed' { npx --yes @tauri-apps/cli@2 signer sign $catalogue } }
} finally { Pop-Location }
if (-not (Test-Path "$catalogue.sig")) { throw '[ERROR] no signature was written' }

Push-Location $root
try { Invoke-Native 'the signed catalogue does not pass the program checks' { cargo test -q -p art-server families:: } } finally { Pop-Location }
Write-Output "[OK] $relative is signed (sequence $sequence); commit it with its .sig and push main to publish"
