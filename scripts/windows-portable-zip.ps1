function Assert-WindowsPortableZip([string]$path) {
    try {
        $archive = [System.IO.Compression.ZipFile]::OpenRead($path)
        try {
            $files = [Collections.Generic.Dictionary[string, long]]::new([StringComparer]::Ordinal)
            $windowsPaths = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
            $directories = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
            foreach ($entry in $archive.Entries) {
                $name = $entry.FullName
                $segments = $name.Split('/')
                foreach ($segment in $segments) {
                    if (-not $segment -or $segment -match '[\\:*?"<>|\x00-\x1F]|[ .]\z' -or
                        $segment -match '^(CON|PRN|AUX|NUL|COM[1-9\u00B9\u00B2\u00B3]|LPT[1-9\u00B9\u00B2\u00B3]) *(\.|\z)') {
                        throw "noncanonical entry name: '$name'"
                    }
                }
                $attributes = $entry.ExternalAttributes
                $windowsNonFile = [IO.FileAttributes]::Directory -bor [IO.FileAttributes]::ReparsePoint
                $unixType = ($attributes -shr 16) -band 0xF000
                if (($attributes -band $windowsNonFile) -or ($unixType -and $unixType -ne 0x8000)) {
                    throw "entry is not a regular file: '$name'"
                }
                if (-not $windowsPaths.Add($name)) { throw "duplicate entry: '$name'" }
                $files.Add($name, $entry.Length)
                $prefix = ''
                foreach ($segment in $segments | Select-Object -SkipLast 1) {
                    $prefix += $segment
                    [void]$directories.Add($prefix)
                    $prefix += '/'
                }
            }

            foreach ($directory in $directories) {
                if ($windowsPaths.Contains($directory)) { throw "file is also a directory: '$directory'" }
            }
            foreach ($name in 'Art-Studio.exe', 'frontend/dist/index.html', 'portable.flag') {
                if (-not $files.ContainsKey($name)) { throw "missing required entry: '$name'" }
                if ($name -ne 'portable.flag' -and $files[$name] -eq 0) {
                    throw "empty required entry: '$name'"
                }
            }
        }
        finally {
            $archive.Dispose()
        }
    }
    catch {
        throw "Windows portable ZIP '${path}': $($_.Exception.Message)"
    }
}
