<#
Assemble the unsigned Art catalogue from distribution/components-src, verify new and changed download
addresses, and stamp a sequence above HEAD and both published sources. Sign the candidate, then keep it
in docs/ only if the Art client verifies the installed pair.

  scripts/publish-components.ps1            # check, sign, leave the result for a commit
  scripts/publish-components.ps1 -SkipFetch # refuse if any download address needs verification

The key is the one build-release.ps1 signs updates with: %USERPROFILE%\.tauri\art-studio-updater.key and its
.password beside it, or TAURI_SIGNING_PRIVATE_KEY(_PASSWORD). Publication takes effect on main.
#>
param([switch]$SkipFetch)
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
        $live = ConvertFrom-Json -InputObject $response.Content
        $sequence = [Math]::Max($sequence, (Get-CatalogueSequence $live $url))
        $livePath = Join-Path $work "live-$($baselinePaths.Count).json"
        [IO.File]::WriteAllText($livePath, $response.Content, $encoding)
        $baselinePaths += $livePath
        $baselineEntries += Get-Entries $live
    }

    $next = Join-Path $work 'components.json'
    $generator = Join-Path $root 'scripts/build-components-catalogue.mjs'
    if (Test-Path -LiteralPath $generator -PathType Leaf) {
        Invoke-Native 'the catalogue tables do not assemble' 'node' (@($generator, $next) + $baselinePaths)
    } else {
        Copy-Item -LiteralPath $catalogue -Destination $next -Force
        $candidateDoc = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($next))
        foreach ($baselinePath in $baselinePaths) {
            $earlier = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($baselinePath))
            if (-not $earlier.engines) { continue }
            foreach ($engine in $earlier.engines.PSObject.Properties) {
                $now = @($candidateDoc.engines.($engine.Name).releases | ForEach-Object { $_.version })
                foreach ($release in $engine.Value.releases) {
                    if ($now -notcontains $release.version) {
                        throw "[ERROR] release $($release.version) of $($engine.Name) was published and is gone; keep it (withdrawn: true stops offering it)"
                    }
                }
            }
        }
    }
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
    } finally { Pop-Location }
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
