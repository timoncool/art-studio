$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
. (Join-Path $PSScriptRoot 'windows-portable-zip.ps1')

function New-FixtureZip([string]$path, [string[]]$names, [string[]]$empty) {
    $archive = [System.IO.Compression.ZipFile]::Open($path, [System.IO.Compression.ZipArchiveMode]::Create)
    try {
        foreach ($name in $names) {
            $entry = $archive.CreateEntry($name)
            if ($name -notin $empty) {
                $stream = $entry.Open()
                try { $stream.WriteByte(65) }
                finally { $stream.Dispose() }
            }
        }
    }
    finally {
        $archive.Dispose()
    }
}

function Assert-Rejected([string]$path, [string]$reason) {
    try {
        Assert-WindowsPortableZip $path
    }
    catch {
        if ($_.Exception.Message -notlike "*$reason*") { throw }
        return
    }
    throw "unexpectedly accepted $path"
}

$root = Join-Path ([IO.Path]::GetTempPath()) "art-portable-zip-$([Guid]::NewGuid().ToString('N'))"
[void][IO.Directory]::CreateDirectory($root)
try {
    $exe = 'Art-Studio.exe'
    $index = 'frontend/dist/index.html'
    $marker = 'portable.flag'
    $required = $exe, $index, $marker

    $valid = Join-Path $root 'valid.zip'
    New-FixtureZip $valid ($required + 'frontend/dist/assets/window.js') $marker
    $before = (Get-FileHash -Algorithm SHA256 -LiteralPath $valid).Hash
    Assert-WindowsPortableZip $valid
    if ((Get-FileHash -Algorithm SHA256 -LiteralPath $valid).Hash -ne $before) {
        throw 'verification modified the archive'
    }

    $marked = Join-Path $root 'marked.zip'
    New-FixtureZip $marked $required
    Assert-WindowsPortableZip $marked

    $missing = Join-Path $root 'missing.zip'
    New-FixtureZip $missing @($exe, $index)
    Assert-Rejected $missing "missing required entry: '$marker'"

    $wrongCase = Join-Path $root 'wrong-case.zip'
    New-FixtureZip $wrongCase @($exe.ToLowerInvariant(), $index, $marker)
    Assert-Rejected $wrongCase "missing required entry: '$exe'"

    $duplicate = Join-Path $root 'duplicate.zip'
    New-FixtureZip $duplicate ($required + $index)
    Assert-Rejected $duplicate "duplicate entry: '$index'"

    $collision = Join-Path $root 'case-collision.zip'
    New-FixtureZip $collision ($required + $index.ToUpperInvariant())
    Assert-Rejected $collision 'duplicate entry'

    $noncanonical = Join-Path $root 'noncanonical.zip'
    New-FixtureZip $noncanonical @($exe, $index.Replace('/', '\'), $marker)
    Assert-Rejected $noncanonical 'noncanonical entry name'

    $emptyIndex = Join-Path $root 'empty-index.zip'
    New-FixtureZip $emptyIndex $required $index
    Assert-Rejected $emptyIndex "empty required entry: '$index'"

    $emptyExe = Join-Path $root 'empty-exe.zip'
    New-FixtureZip $emptyExe $required $exe
    Assert-Rejected $emptyExe "empty required entry: '$exe'"

    $fileDirectoryCollision = Join-Path $root 'file-directory-collision.zip'
    New-FixtureZip $fileDirectoryCollision ($required + 'frontend/dist')
    Assert-Rejected $fileDirectoryCollision 'file is also a directory'

    $text = Join-Path $root 'text.zip'
    [IO.File]::WriteAllText($text, 'synthetic: not a ZIP')
    Assert-Rejected $text 'Windows portable ZIP'

    Write-Host '[OK] Windows portable ZIP structure fixtures passed'
}
finally {
    Get-ChildItem -LiteralPath $root -File | Remove-Item -Force
    Remove-Item -LiteralPath $root -Force
}
