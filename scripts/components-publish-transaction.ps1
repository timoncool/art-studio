Add-Type -AssemblyName Microsoft.VisualBasic

function Assert-PublishPath([string]$Path, [switch]$Directory, [switch]$AllowMissing) {
    try { $attributes = [IO.File]::GetAttributes($Path) }
    catch [IO.FileNotFoundException], [IO.DirectoryNotFoundException] {
        if ($AllowMissing) { return }
        throw
    }
    if ($attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw "[ERROR] reparse point is not allowed: $Path"
    }
    if ([bool]($attributes -band [IO.FileAttributes]::Directory) -ne $Directory.IsPresent) {
        throw "[ERROR] unexpected path type: $Path"
    }
}

function Open-PublishLock([string]$Directory) {
    $parent = [IO.DirectoryInfo]::new($Directory)
    while ($parent) {
        Assert-PublishPath $parent.FullName -Directory
        $parent = $parent.Parent
    }
    $path = Join-Path $Directory '.publish.lock'
    Assert-PublishPath $path -AllowMissing
    return [IO.FileStream]::new($path, 'OpenOrCreate', 'ReadWrite', 'None', 4096, 'DeleteOnClose')
}

function Assert-PublishHardLinks([string]$Directory) {
    $source = Join-Path $Directory ('.publish-probe-' + [guid]::NewGuid().ToString('N'))
    $link = "$source.link"
    try {
        [IO.File]::Open($source, 'CreateNew', 'Write', 'None').Dispose()
        try {
            New-Item -ItemType HardLink -Path $link -Target $source -ErrorAction Stop | Out-Null
        } finally {
            try { [IO.File]::Delete($link) }
            finally { [IO.File]::Delete($source) }
        }
    } catch {
        throw "[ERROR] hard-link probe failed in ${Directory}; use a writable checkout on a filesystem that supports creating and removing hard links: $($_.Exception.Message)"
    }
}

function Copy-PublishFile([string]$Source, [string]$Destination) {
    $inputFile = [IO.File]::OpenRead($Source)
    try {
        $outputFile = [IO.File]::Open($Destination, 'CreateNew', 'Write', 'None')
        try {
            $inputFile.CopyTo($outputFile)
            $outputFile.Flush($true)
        } finally { $outputFile.Dispose() }
    } finally { $inputFile.Dispose() }
}

function Move-PublishFile([string]$Source, [string]$Destination) {
    [Microsoft.VisualBasic.FileIO.FileSystem]::MoveFile($Source, $Destination, $true)
}

function Write-PublishJournal([string]$JournalPath, $Journal) {
    $pending = "$JournalPath.next"
    Assert-PublishPath $JournalPath -AllowMissing
    Assert-PublishPath $pending -AllowMissing
    if ([IO.File]::Exists($JournalPath)) { throw "[ERROR] transaction already exists: $JournalPath" }
    $bytes = [Text.Encoding]::UTF8.GetBytes(($Journal | ConvertTo-Json -Depth 4 -Compress))
    $stream = [IO.File]::Open($pending, 'CreateNew', 'Write', 'None')
    try {
        $stream.Write($bytes, 0, $bytes.Length)
        $stream.Flush($true)
    } finally { $stream.Dispose() }
    [IO.File]::Move($pending, $JournalPath)
}

function Publish-TerminalRecord([string]$JournalPath, [ValidateSet('committed', 'restored')][string]$Phase) {
    $terminal = "$JournalPath.$Phase"
    # Publish a second name for the flushed, immutable record before removing any recovery evidence.
    New-Item -ItemType HardLink -Path $terminal -Target $JournalPath -ErrorAction Stop | Out-Null
    return $terminal
}

function Start-PublishTransaction([string]$Directory, [string]$Work) {
    $journalPath = Join-Path $Directory '.publish-transaction.json'
    foreach ($path in $journalPath, "$journalPath.next", "$journalPath.committed", "$journalPath.restored") {
        Assert-PublishPath $path -AllowMissing
        if ([IO.File]::Exists($path)) { throw "[ERROR] transaction already exists: $path" }
    }
    $backupName = '.publish-txn-' + [guid]::NewGuid().ToString('N')
    $backupDirectory = Join-Path $Directory $backupName
    $journal = [ordered]@{ directory = $backupName; phase = 'prepared'; original = @{}; candidate = @{} }
    $names = 'components.json', 'components.json.sig'

    try {
        Assert-PublishPath $Work -Directory
        foreach ($name in $names) {
            Assert-PublishPath (Join-Path $Directory $name)
            Assert-PublishPath (Join-Path $Work $name)
        }
        New-Item -ItemType Directory -Path $backupDirectory | Out-Null
        foreach ($name in $names) {
            $current = Join-Path $Directory $name
            $backup = Join-Path $backupDirectory "$name.previous"
            $candidate = Join-Path $Work $name
            $journal.original[$name] = (Get-FileHash -LiteralPath $current -Algorithm SHA256).Hash
            $journal.candidate[$name] = (Get-FileHash -LiteralPath $candidate -Algorithm SHA256).Hash
            Copy-PublishFile $current $backup
            if ((Get-FileHash -LiteralPath $backup -Algorithm SHA256).Hash -cne $journal.original[$name]) {
                throw "[ERROR] backup does not match: $backup"
            }
        }
        Write-PublishJournal $journalPath $journal
    } catch {
        throw "[ERROR] preparing $journalPath failed; backup path is ${backupDirectory}: $($_.Exception.Message)"
    }
    return $journal
}

function Confirm-PublishPair([string]$Directory, $Hashes) {
    foreach ($name in 'components.json', 'components.json.sig') {
        $path = Join-Path $Directory $name
        Assert-PublishPath $path
        if ((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -ine $Hashes.$name) {
            throw "[ERROR] installed file hash does not match: $path"
        }
    }
}

function Repair-PublishTransaction([string]$Directory) {
    $journalPath = Join-Path $Directory '.publish-transaction.json'
    $pending = "$journalPath.next"
    $phase = 'prepared'
    $terminal = $null
    $backupDirectory = $null
    try {
        Assert-PublishPath $journalPath -AllowMissing
        Assert-PublishPath $pending -AllowMissing
        $hasPrepared = [IO.File]::Exists($journalPath)
        foreach ($outcome in 'committed', 'restored') {
            $path = "$journalPath.$outcome"
            Assert-PublishPath $path -AllowMissing
            if ([IO.File]::Exists($path)) {
                if ($terminal) { throw '[ERROR] conflicting terminal transaction records' }
                $terminal = $path
                $phase = $outcome
            }
        }
        if ([IO.File]::Exists($pending)) {
            if ($hasPrepared -or $terminal) {
                throw "[ERROR] pending record conflicts with an authoritative transaction: $pending"
            }
            throw "[ERROR] pending record has no authoritative transaction: $pending"
        }
        if (-not $hasPrepared -and -not $terminal) { return }
        $record = $journalPath
        if ($terminal) {
            $record = $terminal
            if ($hasPrepared -and (Get-FileHash -LiteralPath $journalPath).Hash -cne
                (Get-FileHash -LiteralPath $terminal).Hash) {
                throw '[ERROR] terminal record does not match the prepared transaction'
            }
        }
        $journal = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($record))
        if ($journal.directory -isnot [string] -or $journal.directory -cnotmatch '\A\.publish-txn-[0-9a-f]{32}\z' -or
            $journal.phase -isnot [string] -or $journal.phase -cne 'prepared') {
            throw '[ERROR] invalid transaction directory or phase'
        }
        $backupDirectory = Join-Path $Directory $journal.directory
        Assert-PublishPath $backupDirectory -Directory -AllowMissing:($phase -cne 'prepared')
        $names = 'components.json', 'components.json.sig'
        foreach ($name in $names) {
            foreach ($hash in $journal.original.$name, $journal.candidate.$name) {
                if ($hash -isnot [string] -or $hash -notmatch '\A[0-9a-f]{64}\z') {
                    throw "[ERROR] invalid transaction hash for $name"
                }
            }
            Assert-PublishPath (Join-Path $Directory $name) -AllowMissing:($phase -ceq 'prepared')
        }

        $backupFiles = foreach ($name in $names) { "$name.previous"; "$name.restore" }
        if ([IO.Directory]::Exists($backupDirectory)) {
            foreach ($path in [IO.Directory]::EnumerateFileSystemEntries($backupDirectory)) {
                if ([IO.Path]::GetFileName($path) -cnotin $backupFiles) {
                    throw "[ERROR] unexpected entry in transaction directory: $path"
                }
                Assert-PublishPath $path
            }
        }

        if ($phase -ceq 'prepared') {
            foreach ($name in $names) {
                $backup = Join-Path $backupDirectory "$name.previous"
                Assert-PublishPath $backup
                if ((Get-FileHash -LiteralPath $backup -Algorithm SHA256).Hash -ine $journal.original.$name) {
                    throw "[ERROR] corrupt backup: $backup"
                }
            }
            # Restoration consumes only scratch copies; the prepared journal always has both originals.
            foreach ($name in $names) {
                $current = Join-Path $Directory $name
                $backup = Join-Path $backupDirectory "$name.previous"
                $restore = Join-Path $backupDirectory "$name.restore"
                [IO.File]::Delete($restore)
                Copy-PublishFile $backup $restore
                Move-PublishFile $restore $current
            }
            Confirm-PublishPair $Directory $journal.original
            $terminal = Publish-TerminalRecord $journalPath 'restored'
            $phase = 'restored'
        } elseif ($phase -ceq 'committed') {
            Confirm-PublishPair $Directory $journal.candidate
        } else {
            Confirm-PublishPair $Directory $journal.original
        }

        if ([IO.Directory]::Exists($backupDirectory)) {
            foreach ($name in $backupFiles) { [IO.File]::Delete((Join-Path $backupDirectory $name)) }
            [IO.Directory]::Delete($backupDirectory)
        }
        [IO.File]::Delete($journalPath)
        [IO.File]::Delete($terminal)
        return $phase
    } catch {
        throw "[ERROR] catalogue recovery failed (journal: $journalPath; backup directory: $backupDirectory): $($_.Exception.Message)"
    }
}

function Invoke-PublishReplacement([string]$Directory, [string]$Work, [scriptblock]$Verify) {
    $journal = Start-PublishTransaction $Directory $Work
    try {
        foreach ($name in 'components.json', 'components.json.sig') {
            $current = Join-Path $Directory $name
            Assert-PublishPath $current
            Move-PublishFile (Join-Path $Work $name) $current
        }
        & $Verify
        Confirm-PublishPair $Directory $journal.candidate
        Publish-TerminalRecord (Join-Path $Directory '.publish-transaction.json') 'committed' | Out-Null
    } catch {
        $failure = $_.Exception.Message
        try { $outcome = Repair-PublishTransaction $Directory }
        catch { throw "[ERROR] replacement failed: $failure; $($_.Exception.Message)" }
        if ($outcome -ceq 'committed') {
            Write-Warning "Replacement is committed despite a terminal publication error: $failure"
            return
        }
        throw "[ERROR] replacement failed: $failure"
    }
    Repair-PublishTransaction $Directory | Out-Null
}
