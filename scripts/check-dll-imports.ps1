# Checks that every DLL the binaries of a folder import is in that folder, or provided by Windows.
# Reads the import tables with `dumpbin /DEPENDENTS` (run from a Visual Studio developer prompt, or let the script
# find dumpbin through vswhere). Point it at the folder the engine libraries were unpacked into.
param(
    [Parameter(Mandatory = $true)][string]$Directory
)
$ErrorActionPreference = 'Stop'

if (-not (Test-Path -LiteralPath $Directory -PathType Container)) { throw "not a folder: $Directory" }
$root = (Resolve-Path -LiteralPath $Directory).Path

$dumpbin = (Get-Command dumpbin.exe -ErrorAction SilentlyContinue).Source
if (-not $dumpbin) {
    $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
    if (-not (Test-Path $vswhere)) { throw 'dumpbin.exe is not on PATH and vswhere.exe is not installed' }
    $dumpbin = & $vswhere -latest -products * -find 'VC\Tools\MSVC\**\bin\Hostx64\x64\dumpbin.exe' | Select-Object -First 1
    if (-not $dumpbin) { throw 'dumpbin.exe was not found in any Visual Studio installation' }
}

$binaries = @(Get-ChildItem -LiteralPath $root -Recurse -File | Where-Object { $_.Extension -in '.dll', '.exe' })
if ($binaries.Count -eq 0) { throw "no .dll or .exe files under $root" }

$shipped = @{}
foreach ($b in $binaries) { $shipped[$b.Name.ToLowerInvariant()] = $true }
$system = Join-Path $env:SystemRoot 'System32'

$problems = @()
foreach ($b in $binaries) {
    $lines = & $dumpbin /NOLOGO /DEPENDENTS $b.FullName
    if ($LASTEXITCODE -ne 0) { throw "dumpbin failed on $($b.FullName) (exit $LASTEXITCODE)" }
    foreach ($line in $lines) {
        $name = $line.Trim().ToLowerInvariant()
        if ($name -notmatch '^[^\s]+\.dll$') { continue }
        if ($name -like 'api-ms-win-*' -or $name -like 'ext-ms-*') { continue }
        if ($shipped.ContainsKey($name)) { continue }
        if (Test-Path -LiteralPath (Join-Path $system $name)) { continue }
        $problems += "$($b.FullName.Substring($root.Length + 1)) imports ${name}: not in the folder and not in System32"
    }
}

if ($problems.Count -gt 0) {
    $problems | ForEach-Object { Write-Host "[ERROR] $_" }
    exit 1
}
Write-Host "[OK] $($binaries.Count) binaries checked, every import is in the folder or in System32"
