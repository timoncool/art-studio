<#
Assemble the unsigned Art catalogue from distribution/components-src, verify new and changed download
addresses, and stamp a sequence above HEAD and both published sources. Sign the candidate, then keep it
in docs/ only if the Art client verifies the installed pair.

  scripts/publish-components.ps1            # check, sign, leave the result for a commit
  scripts/publish-components.ps1 -PinnedModelMetadata # verify pinned HF model sizes and LFS digests without fetching weights
  scripts/publish-components.ps1 -SkipFetch # refuse if any download address needs verification

The key is the one build-release.ps1 signs updates with: %USERPROFILE%\.tauri\art-studio-updater.key and its
.password beside it, or TAURI_SIGNING_PRIVATE_KEY(_PASSWORD). Publication takes effect on main.
#>
param([switch]$SkipFetch, [switch]$PinnedModelMetadata)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'components-publish-transaction.ps1')

# Windows PowerShell can report native stderr as a PowerShell error even on exit 0.
function Invoke-Native([string]$Failure, [string]$Command, [string[]]$Arguments) {
    $executable = Get-Command -Name $Command -CommandType Application -ErrorAction Stop | Select-Object -First 1
    $ErrorActionPreference = 'Continue'
    $global:LASTEXITCODE = $null
    & $executable.Path @Arguments 2>&1 | ForEach-Object { Write-Host "$_" }
    if ($global:LASTEXITCODE -ne 0) { throw "[ERROR] $Failure" }
}

# Only immutable Hugging Face GGUF and safetensors files qualify. Neither an
# engine nor an executable download can opt into this path. Installers always
# check the actual bytes against the signed digest before using a file.
function Confirm-PinnedModel($File, [string]$Url) {
    if ($File.role -cnotin 'diffusion','lora' -or $Url -cnotmatch '^https://huggingface\.co/([a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+)/resolve/([a-f0-9]{40})/([^?#]+[.](?:gguf|safetensors))$') {
        throw "[ERROR] $($File.id): immutable model URL required; use full verification for other downloads"
    }
    $repo, $revision, $name = $Matches[1], $Matches[2], [Uri]::UnescapeDataString($Matches[3])
    $data = Invoke-RestMethod -Uri "https://huggingface.co/api/models/$repo/revision/${revision}?blobs=true" -TimeoutSec 45 -UseBasicParsing
    $rows = @($data.siblings | Where-Object { $_.rfilename -ceq $name })
    if ($data.sha -cne $revision -or $rows.Count -ne 1 -or $rows[0].size -ne $File.bytes -or $rows[0].lfs.sha256 -cne $File.sha256) {
        throw "[ERROR] $($File.id): revision, filename, bytes or LFS SHA-256 mismatch"
    }
    # Query the download origin as well. Do not follow or print the signed CDN redirect.
    $headers = & curl.exe --disable -fsSI --max-time 35 --retry 2 $Url
    if ($LASTEXITCODE -ne 0 -or @($headers -match ('^x-linked-size:\s*' + $File.bytes + '\s*$')).Count -ne 1 -or
        @($headers -match ('^x-linked-etag:\s*"' + $File.sha256 + '"\s*$')).Count -ne 1) {
        throw "[ERROR] $($File.id): download metadata does not match its pinned revision"
    }
    Write-Output "[OK] $($File.id): pinned revision, LFS SHA-256 and bytes"
}

function Get-CatalogueSequence($Document, [string]$Source) {
    $value = $Document.sequence
    if ($Document.product -cne 'art-studio' -or $Document.schema_version -ne 1 -or
        ($value -isnot [int] -and $value -isnot [long]) -or $value -le 0 -or $value -gt 9007199254740991L) {
        throw "[ERROR] ${Source}: invalid Art catalogue product, schema or sequence"
    }
    return [long]$value
}

function Get-Entries($Document) {
    $entries = @{}
    foreach ($file in $Document.files) { $entries.Add($file.id, $file) }
    foreach ($engine in $Document.engines.PSObject.Properties) {
        foreach ($release in $engine.Value.releases) {
            foreach ($build in $release.builds) {
                $entries.Add("$($engine.Name)@$($release.version)@$($build.platform)@$($build.id)", $build)
            }
        }
        foreach ($runtime in $engine.Value.runtimes) { $entries.Add($runtime.id, $runtime) }
    }
    return $entries
}

$root = Split-Path -Parent $PSScriptRoot
$relative = 'docs/components/1/components.json'
$catalogue = Join-Path $root $relative
$catalogueDirectory = Split-Path -Parent $catalogue
$publishedUrls = @(
    'https://timoncool.github.io/art-studio/components/1/components.json'
    "https://raw.githubusercontent.com/timoncool/art-studio/main/$relative"
)
$encoding = [Text.UTF8Encoding]::new($false)
$lock = Open-PublishLock $catalogueDirectory
$work = $null

try {
    Repair-PublishTransaction $catalogueDirectory | Out-Null
    Assert-PublishHardLinks $catalogueDirectory
    $work = (New-Item -ItemType Directory -Path (Join-Path $catalogueDirectory ('.publish-' + [guid]::NewGuid()))).FullName
    $baselinePaths = @()
    $baselineEntries = @()
    $headJson = git -C $root show "HEAD:$relative" | Out-String
    if ($LASTEXITCODE -ne 0) { throw '[ERROR] could not read the catalogue in HEAD' }
    $head = ConvertFrom-Json -InputObject $headJson
    $sequence = Get-CatalogueSequence $head 'HEAD'
    $headPath = Join-Path $work 'head.json'
    [IO.File]::WriteAllText($headPath, $headJson, $encoding)
    $baselinePaths += $headPath
    $baselineEntries += Get-Entries $head

    foreach ($url in $publishedUrls) {
        try {
            $response = Invoke-WebRequest -Uri $url -Headers @{ 'Cache-Control' = 'no-cache' } -TimeoutSec 30 -UseBasicParsing
        } catch {
            if ($_.Exception.Response.StatusCode -ne 404) {
                throw "[ERROR] the published catalogue at $url could not be read: $($_.Exception.Message)"
            }
            Write-Output "[..] nothing is published at $url yet"
            continue
        }
        $content = if ($response.Content -is [byte[]]) { $encoding.GetString($response.Content) } else { $response.Content }
        $live = ConvertFrom-Json -InputObject $content
        $sequence = [Math]::Max($sequence, (Get-CatalogueSequence $live $url))
        $livePath = Join-Path $work "live-$($baselinePaths.Count).json"
        [IO.File]::WriteAllText($livePath, $content, $encoding)
        $baselinePaths += $livePath
        $baselineEntries += Get-Entries $live
    }

    $next = Join-Path $work 'components.json'
    $generator = Join-Path $root 'scripts/build-components-catalogue.mjs'
    if (-not (Test-Path -LiteralPath $generator -PathType Leaf)) { throw '[ERROR] missing catalogue builder' }
    Invoke-Native 'the catalogue tables do not assemble' 'node' (@($generator, $next) + $baselinePaths)
    $text = [IO.File]::ReadAllText($next)
    $data = ConvertFrom-Json -InputObject $text
    $sequence = [Math]::Max($sequence, (Get-CatalogueSequence $data 'candidate'))
    if ($sequence -ge 9007199254740991L) { throw '[ERROR] the catalogue sequence cannot be incremented' }

    $temp = Join-Path $work 'download'
    foreach ($entry in (Get-Entries $data).GetEnumerator()) {
        $file = $entry.Value
        $urls = @($file.url)
        if ($file.mirrors) { $urls += $file.mirrors }
        foreach ($url in $urls) {
            $changed = $false
            foreach ($baseline in $baselineEntries) {
                $before = $baseline[$entry.Key]
                if (-not $before -or $before.sha256 -cne $file.sha256 -or $before.bytes -ne $file.bytes -or
                    ($before.url -cne $url -and $before.mirrors -cnotcontains $url)) {
                    $changed = $true
                    break
                }
            }
            if (-not $changed) { continue }
            if ($SkipFetch) { throw "[ERROR] $($entry.Key): $url needs verification; run without -SkipFetch" }

            if ($PinnedModelMetadata -and $file.role -cin 'diffusion','lora') {
                Confirm-PinnedModel $file $url
                continue
            }
            Write-Output "[..] checking $($entry.Key): $url"
            Invoke-Native "$($entry.Key): $url is not reachable" 'curl.exe' @('-fsSL', '--retry', '3', '-o', $temp, $url)
            $length = (Get-Item -LiteralPath $temp).Length
            $sha = (Get-FileHash -Algorithm SHA256 -LiteralPath $temp).Hash.ToLowerInvariant()
            if ($length -ne $file.bytes -or $sha -cne $file.sha256) {
                throw "[ERROR] $($entry.Key): $url served $length bytes, SHA $sha; the catalogue says $($file.bytes), $($file.sha256)"
            }
            Remove-Item -LiteralPath $temp -Force
        }
    }

    $sequence += 1L
    $today = (Get-Date).ToString('yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)
    $text = [regex]::new('(?m)^  "sequence": \d+,').Replace($text, "  `"sequence`": $sequence,", 1)
    $text = [regex]::new('(?m)^  "published": "[^"\r\n]*",').Replace($text, "  `"published`": `"$today`",", 1)
    [IO.File]::WriteAllText($next, $text, $encoding)

    $originalKey = $env:TAURI_SIGNING_PRIVATE_KEY
    $originalPassword = $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD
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

    $tauri = Join-Path $root 'desktop\node_modules\.bin\tauri.cmd'
    Push-Location (Join-Path $root 'desktop')
    try {
        if (Test-Path $tauri) { Invoke-Native 'signing failed' $tauri @('signer', 'sign', $next) }
        else { Invoke-Native 'signing failed' 'npx.cmd' @('--yes', '@tauri-apps/cli@2', 'signer', 'sign', $next) }
    } finally {
        Pop-Location
        if (-not $originalKey) { $env:TAURI_SIGNING_PRIVATE_KEY = $null }
        if (-not $originalPassword) { $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = $null }
    }
    if (-not (Test-Path -LiteralPath "$next.sig" -PathType Leaf)) { throw '[ERROR] no signature was written' }

    Invoke-PublishReplacement $catalogueDirectory $work {
        Push-Location $root
        try { Invoke-Native 'the signed catalogue does not pass the program checks' 'cargo' @('test', '-q', '-p', 'art-server', 'families::') }
        finally { Pop-Location }
    }
} finally {
    try {
        if ($work) { Remove-Item -LiteralPath $work -Recurse -Force }
    } finally { $lock.Dispose() }
}
Write-Output "[OK] $relative is signed (sequence $sequence); commit it with its .sig and push main to publish"
