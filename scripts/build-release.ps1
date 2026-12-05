[CmdletBinding()]
param(
    # Free-text release notes for latest.json (shown by the updater).
    [string]$ReleaseNotes = "",
    # Folder whose models\ holds the bundled VC++ runtime (models\engine). It is gitignored, so a
    # fresh checkout has none: point this at a folder that does, for example the installed application.
    [string]$ModelsSource = "",
    # Check the inputs (version, key, bundled files, tools) and print the plan; build nothing.
    [switch]$DryRun,
    # Run the test gate, build the frontend and stage the bundle, then stop before `tauri build`.
    [switch]$StopAfterStaging
)

$ErrorActionPreference = 'Stop'

. (Join-Path $PSScriptRoot 'windows-portable-zip.ps1')

$repoRoot = Split-Path -Parent $PSScriptRoot
$desktopRoot = Join-Path $repoRoot 'desktop'
$tauriRoot = Join-Path $desktopRoot 'src-tauri'
$frontendRoot = Join-Path $repoRoot 'frontend'
$stagingRoot = Join-Path $tauriRoot 'staging'
$bundleConfigPath = Join-Path $tauriRoot 'tauri.bundle.conf.json'

$whereTheKeyIs = @'
The updater signing key is read from the environment:
  TAURI_SIGNING_PRIVATE_KEY           the key itself (or its path)
  TAURI_SIGNING_PRIVATE_KEY_PASSWORD  its password
When they are not set, %USERPROFILE%\.tauri\art-studio-updater.key and, beside it,
art-studio-updater.key.password are used; ART_STUDIO_KEY_FILE overrides that path.
The public half must match plugins.updater.pubkey in desktop/src-tauri/tauri.conf.json,
or every update is rejected. The key and its password never go into the repository.
'@

function Fail([string]$message) { throw $message }

function Invoke-Step([string]$name, [scriptblock]$command) {
    Write-Host "[STEP] $name"
    # Native tools write progress to stderr; under Stop that would abort a healthy build.
    # The exit code is the verdict.
    $ErrorActionPreference = 'Continue'
    & $command
    if ($LASTEXITCODE -ne 0) { Fail "$name failed with exit code $LASTEXITCODE" }
}

function Copy-Required([string]$from, [string]$to) {
    if (-not (Test-Path -LiteralPath $from)) { Fail "bundled file is missing: $from" }
    Copy-Item -LiteralPath $from -Destination $to -Force
}

function Initialize-NsisBundle([string]$bundlePath) {
    $bundleDirectory = (Get-Item -LiteralPath $bundlePath).FullName
    $nsisPath = Join-Path $bundleDirectory 'nsis'
    if (Test-Path -LiteralPath $nsisPath) {
        $previous = Get-Item -LiteralPath $nsisPath
        if (-not $previous.PSIsContainer -or ($previous.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            Fail "the previous NSIS output is not a normal directory: $nsisPath"
        }
        $history = Join-Path (Split-Path -Parent $bundleDirectory) "nsis-previous-$([Guid]::NewGuid().ToString('N'))"
        # Move the old output intact within the Cargo target. The new directory is empty
        # regardless of package timestamps, and Rust compilation products stay in place.
        Move-Item -LiteralPath $previous.FullName -Destination $history
    }
    [void][IO.Directory]::CreateDirectory($nsisPath)
    return $nsisPath
}

function Get-ReleaseNsisPair([string]$nsisPath, [string]$version) {
    $suffix = "_${version}_x64-setup.exe"
    $candidates = @(Get-ChildItem -LiteralPath $nsisPath -Recurse -File -Force | Where-Object {
        $_.Name.EndsWith($suffix, [StringComparison]::OrdinalIgnoreCase)
    })
    if ($candidates.Count -ne 1) {
        Fail "expected exactly one NSIS installer for $version in $nsisPath, found $($candidates.Count)"
    }
    $installer = $candidates[0]
    if ($installer.Length -eq 0 -or ($installer.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        Fail "the NSIS installer is not a nonempty regular file: $($installer.FullName)"
    }
    $signaturePath = "$($installer.FullName).sig"
    if (-not (Test-Path -LiteralPath $signaturePath -PathType Leaf)) {
        Fail "the updater signature is missing: $signaturePath"
    }
    $signatureFile = Get-Item -LiteralPath $signaturePath
    if ($signatureFile.Length -eq 0 -or ($signatureFile.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        Fail "the updater signature is not a nonempty regular file: $signaturePath"
    }
    $signature = Get-Content -LiteralPath $signaturePath -Raw
    if ([string]::IsNullOrWhiteSpace($signature)) { Fail "the updater signature is empty: $signaturePath" }
    return [pscustomobject]@{
        Installer = $installer
        SignaturePath = $signaturePath
        Signature = $signature.Trim()
    }
}

$tauriConf = Get-Content -Raw -Encoding UTF8 (Join-Path $tauriRoot 'tauri.conf.json') | ConvertFrom-Json
$Version = $tauriConf.version
if ($Version -notmatch '^\d+\.\d+\.\d+([\-+][0-9A-Za-z.-]+)?$') { Fail "version in tauri.conf.json is not semver: '$Version'" }
$cargoToml = Get-Content -Raw -Encoding UTF8 (Join-Path $tauriRoot 'Cargo.toml')
if ($cargoToml -notmatch '(?m)^version\s*=\s*"([^"]+)"') { Fail 'desktop/src-tauri/Cargo.toml has no package version' }
if ($Matches[1] -ne $Version) { Fail "desktop/src-tauri/Cargo.toml says $($Matches[1]) but tauri.conf.json says $Version; bump both" }
$binaryName = $tauriConf.mainBinaryName
if ([string]::IsNullOrWhiteSpace($binaryName)) { Fail 'mainBinaryName is missing in tauri.conf.json' }
$pubkey = $tauriConf.plugins.updater.pubkey
$endpoint = @($tauriConf.plugins.updater.endpoints)[0]
if ($endpoint -notmatch '/releases/latest/download/latest\.json$') { Fail "unexpected updater endpoint: $endpoint" }
$downloadBase = $endpoint -replace '/latest/download/latest\.json$', "/download/v$Version"

if (-not (Test-Path $bundleConfigPath)) { Fail "missing $bundleConfigPath" }

$releaseDir = Join-Path $repoRoot "release\$Version"
$targetRoot = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { Join-Path $tauriRoot 'target' }
$bundleRoot = Join-Path $targetRoot 'release\bundle'

$bundledRuntime = 'MSVCP140.dll', 'MSVCP140_1.dll', 'MSVCP140_CODECVT_IDS.dll', 'VCOMP140.DLL', 'VCRUNTIME140.dll', 'VCRUNTIME140_1.dll'

if ([string]::IsNullOrWhiteSpace($ModelsSource)) { $ModelsSource = $repoRoot }
$modelsRoot = Join-Path $ModelsSource 'models'

$missing = @()
foreach ($file in $bundledRuntime) { if (-not (Test-Path (Join-Path $modelsRoot "engine\$file"))) { $missing += "models\engine\$file" } }
if ($missing.Count -gt 0) {
    Fail ("bundled files are missing under $ModelsSource (and the repository):`n  " + ($missing -join "`n  ") + "`nPass -ModelsSource <folder containing models\engine>, for example the installed application.")
}

# Key: environment first, then the key file beside the user's Tauri settings.
$keyFile = if ($env:ART_STUDIO_KEY_FILE) { $env:ART_STUDIO_KEY_FILE } else { Join-Path $env:USERPROFILE '.tauri\art-studio-updater.key' }
if ([string]::IsNullOrWhiteSpace($env:TAURI_SIGNING_PRIVATE_KEY) -and (Test-Path $keyFile)) {
    $env:TAURI_SIGNING_PRIVATE_KEY = (Get-Content -Raw $keyFile).Trim()
}
if ([string]::IsNullOrWhiteSpace($env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD) -and (Test-Path "$keyFile.password")) {
    $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = (Get-Content -Raw "$keyFile.password").Trim()
}
if (Test-Path "$keyFile.pub") {
    if ((Get-Content -Raw "$keyFile.pub").Trim() -ne $pubkey) {
        Fail "$keyFile.pub does not match plugins.updater.pubkey in tauri.conf.json: updates signed with this key would be rejected."
    }
}
$keyProblem = $null
if ([string]::IsNullOrWhiteSpace($env:TAURI_SIGNING_PRIVATE_KEY)) {
    $keyProblem = 'TAURI_SIGNING_PRIVATE_KEY is empty.'
}
else {
    # Without a password an encrypted key does not fail, it hangs: Tauri asks on stdin and the
    # build sits in silence after the installers are already on disk.
    $decodedKey = try { [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:TAURI_SIGNING_PRIVATE_KEY)) } catch { $env:TAURI_SIGNING_PRIVATE_KEY }
    if ($decodedKey -match 'encrypted secret key' -and [string]::IsNullOrWhiteSpace($env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD)) {
        $keyProblem = 'the signing key is encrypted and TAURI_SIGNING_PRIVATE_KEY_PASSWORD is empty.'
    }
}

Write-Host "[INFO] version $Version, binary $binaryName.exe, release dir $releaseDir"
Write-Host "[INFO] bundled files from $modelsRoot and the repository"
if ($keyProblem) {
    if ($DryRun) { Write-Host "[WARN] $keyProblem`n$whereTheKeyIs" }
    else { Fail "$keyProblem`n`n$whereTheKeyIs" }
}
else {
    Write-Host '[OK] signing key is available'
}

$frontendScripts = (Get-Content -Raw -Encoding UTF8 (Join-Path $frontendRoot 'package.json') | ConvertFrom-Json).scripts
$frontendHasTests = $null -ne $frontendScripts.PSObject.Properties['test']

if ($DryRun) {
    Write-Host ('[PLAN] frontend: npm ci (if node_modules is missing)' + $(if ($frontendHasTests) { ', npm run test' } else { ' (no test script)' }) + ', npm run build')
    Write-Host '[PLAN] cargo test --workspace --locked'
    Write-Host '[PLAN] cargo test --manifest-path desktop/src-tauri/Cargo.toml --locked'
    Write-Host "[PLAN] stage into $stagingRoot"
    Write-Host "[PLAN] tauri build --config $bundleConfigPath -- --locked (NSIS, signed)"
    Write-Host "[PLAN] release\${Version}: setup.exe (+.sig), portable zip, latest.json, SHA256SUMS.txt"
    Write-Host '[OK] dry run finished, nothing was built'
    return
}

foreach ($name in $binaryName, 'art-studio-desktop') {
    $running = Get-Process -Name $name -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path.StartsWith($targetRoot, [StringComparison]::OrdinalIgnoreCase) }
    if ($running) { Fail "$name.exe is running from $targetRoot and would keep the linker from replacing it; close it first." }
}

$bundleLock = $null
Push-Location $repoRoot
try {
    # The frontend comes first: the desktop shell embeds frontend/dist at compile time (tauri-codegen
    # refuses to build without it), and dist is not in git.
    if (-not (Test-Path (Join-Path $frontendRoot 'node_modules'))) {
        Invoke-Step 'frontend npm ci' { npm.cmd --prefix $frontendRoot ci }
    }
    if ($frontendHasTests) {
        Invoke-Step 'frontend tests' { npm.cmd --prefix $frontendRoot run test }
    }
    Invoke-Step 'frontend build' { npm.cmd --prefix $frontendRoot run build }
    Invoke-Step 'cargo test --workspace' { cargo test --workspace --locked }
    Invoke-Step 'cargo test (desktop shell)' { cargo test --manifest-path (Join-Path $tauriRoot 'Cargo.toml') --locked }

    if (Test-Path $stagingRoot) { Remove-Item -LiteralPath $stagingRoot -Recurse -Force }
    $stagedEngine = Join-Path $stagingRoot 'models\engine'
    New-Item -ItemType Directory -Force -Path $stagedEngine | Out-Null
    # The server is compiled into the desktop executable: no art-server.exe goes into the bundle.
    Copy-Item -LiteralPath (Join-Path $frontendRoot 'dist') -Destination (Join-Path $stagingRoot 'frontend\dist') -Recurse
    foreach ($file in $bundledRuntime) {
        $sourceRuntime = Join-Path $modelsRoot "engine\$file"
        $stagedRuntime = Join-Path $stagedEngine $file
        Copy-Required $sourceRuntime $stagedRuntime
        if ((Get-FileHash -LiteralPath $sourceRuntime).Hash -ne (Get-FileHash -LiteralPath $stagedRuntime).Hash) {
            Fail "bundled runtime differs after staging: $file"
        }
    }
    Write-Host "[OK] bundle staged in $stagingRoot"
    $env:ART_RELEASE_STAGING = $stagingRoot
    try {
        Invoke-Step 'bundle check against the manifest' { cargo test -p art-server --locked --lib setup::tests::the_release_staging_carries_every_bundled_file -- --ignored }
    }
    finally {
        Remove-Item Env:ART_RELEASE_STAGING
    }

    if ($StopAfterStaging) {
        Write-Host '[OK] stopped after staging'
        return
    }

    if (-not (Test-Path (Join-Path $desktopRoot 'node_modules'))) {
        Invoke-Step 'desktop npm ci' { npm.cmd --prefix $desktopRoot ci }
    }
    $absoluteBundleRoot = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($bundleRoot)
    $bundleDirectory = [IO.Directory]::CreateDirectory($absoluteBundleRoot).FullName
    $lockPath = Join-Path $bundleDirectory 'nsis-build.lock'
    try {
        $bundleLock = [IO.File]::Open($lockPath, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
    }
    catch {
        Fail "cannot take the NSIS build lock for ${bundleDirectory}: $($_.Exception.Message)"
    }
    $nsisPath = Initialize-NsisBundle $bundleDirectory
    Push-Location $desktopRoot
    try {
        Invoke-Step 'tauri build' { npm.cmd exec -- tauri build --config $bundleConfigPath -- --locked }
    }
    finally {
        Pop-Location
    }

    $nsisPair = Get-ReleaseNsisPair $nsisPath $Version
    $builtExe = Join-Path $targetRoot "release\$binaryName.exe"
    if (-not (Test-Path -LiteralPath $builtExe -PathType Leaf)) { Fail "the built executable is missing: $builtExe" }

    if (Test-Path $releaseDir) { Get-ChildItem -LiteralPath $releaseDir -File | Remove-Item -Force }
    New-Item -ItemType Directory -Force -Path $releaseDir | Out-Null

    # GitHub replaces spaces in asset names with dots; the manifest must name the asset as it is served.
    $installerName = $nsisPair.Installer.Name -replace ' ', '.'
    Copy-Item -LiteralPath $nsisPair.Installer.FullName -Destination (Join-Path $releaseDir $installerName) -Force
    Copy-Item -LiteralPath $nsisPair.SignaturePath -Destination (Join-Path $releaseDir "$installerName.sig") -Force
    $installerSignature = $nsisPair.Signature

    # Portable: the executable, the bundle beside it, and the marker that makes the copy portable.
    $portableRoot = Join-Path $releaseDir "Art-Studio-$Version-portable"
    if (Test-Path $portableRoot) { Remove-Item -LiteralPath $portableRoot -Recurse -Force }
    New-Item -ItemType Directory -Force -Path $portableRoot | Out-Null
    Copy-Item $builtExe (Join-Path $portableRoot "$binaryName.exe") -Force
    Get-ChildItem -LiteralPath $stagingRoot | Copy-Item -Destination $portableRoot -Recurse -Force
    New-Item -ItemType File -Path (Join-Path $portableRoot 'portable.flag') -Force | Out-Null
    $portableZip = Join-Path $releaseDir "Art-Studio-$Version-portable-windows-x64.zip"
    if (Test-Path $portableZip) { Remove-Item -Force $portableZip }
    # Windows PowerShell 5.1 (Compress-Archive and ZipFile.CreateFromDirectory) writes backslashes
    # into entry names; other unzip tools then extract flat files named "frontend\dist\index.html".
    Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
    $zip = [System.IO.Compression.ZipFile]::Open($portableZip, [System.IO.Compression.ZipArchiveMode]::Create)
    try {
        $prefixLength = (Resolve-Path -LiteralPath $portableRoot).Path.TrimEnd('\').Length + 1
        Get-ChildItem -LiteralPath $portableRoot -Recurse -File | ForEach-Object {
            $entryName = $_.FullName.Substring($prefixLength).Replace('\', '/')
            [void][System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $_.FullName, $entryName, [System.IO.Compression.CompressionLevel]::Optimal)
        }
    }
    finally {
        $zip.Dispose()
    }
    Assert-WindowsPortableZip $portableZip
    Remove-Item -LiteralPath $portableRoot -Recurse -Force

    $latest = [ordered]@{
        version = $Version
        notes = $ReleaseNotes
        pub_date = (Get-Date).ToUniversalTime().ToString('o')
        platforms = [ordered]@{
            'windows-x86_64' = [ordered]@{
                signature = $installerSignature
                url = "$downloadBase/$installerName"
            }
            'windows-x86_64-nsis' = [ordered]@{
                signature = $installerSignature
                url = "$downloadBase/$installerName"
            }
        }
    }
    # A byte-order mark in front of the JSON makes the updater reject it.
    [System.IO.File]::WriteAllText(
        (Join-Path $releaseDir 'latest.json'),
        ($latest | ConvertTo-Json -Depth 8),
        (New-Object System.Text.UTF8Encoding($false))
    )
    $sums = foreach ($file in (Join-Path $releaseDir $installerName), $portableZip) {
        "$((Get-FileHash -Algorithm SHA256 -LiteralPath $file).Hash.ToLowerInvariant()) *$(Split-Path -Leaf $file)"
    }
    [System.IO.File]::WriteAllText((Join-Path $releaseDir 'SHA256SUMS.txt'), (($sums -join "`n") + "`n"), (New-Object System.Text.UTF8Encoding($false)))
    Get-ChildItem $releaseDir -File | Select-Object Name, Length | Format-Table | Out-Host
    Write-Host "[OK] release $Version is in $releaseDir; upload the files to GitHub release v$Version (not a pre-release)"
}
finally {
    if ($bundleLock) { $bundleLock.Dispose() }
    Pop-Location
}
