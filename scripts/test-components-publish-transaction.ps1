$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'components-publish-transaction.ps1')

function Assert-Test($Condition, [string]$Message) {
    if (-not $Condition) { throw $Message }
}

function Assert-Failure([scriptblock]$Action, [string]$Pattern) {
    try { & $Action | Out-Null }
    catch {
        if ($_.Exception.Message -like $Pattern) { return }
        throw
    }
    throw "Expected failure matching $Pattern"
}

function New-Fixture([string]$Name) {
    $root = Join-Path $testRoot $Name
    $directory = (New-Item -ItemType Directory -Path (Join-Path $root 'docs/components/1')).FullName
    $work = (New-Item -ItemType Directory -Path (Join-Path $root 'candidate')).FullName
    [IO.File]::WriteAllBytes((Join-Path $directory 'components.json'), [byte[]](239, 187, 191, 123, 125, 13, 10))
    [IO.File]::WriteAllBytes((Join-Path $directory 'components.json.sig'), [byte[]](0, 120, 255, 10))
    [IO.File]::WriteAllText((Join-Path $work 'components.json'), 'new JSON')
    [IO.File]::WriteAllText((Join-Path $work 'components.json.sig'), 'new signature')
    return [pscustomobject]@{
        Root = $root
        Directory = $directory
        Work = $work
        JournalPath = Join-Path $directory '.publish-transaction.json'
        Original = @{
            'components.json' = (Get-FileHash -LiteralPath (Join-Path $directory 'components.json')).Hash
            'components.json.sig' = (Get-FileHash -LiteralPath (Join-Path $directory 'components.json.sig')).Hash
        }
    }
}

function Invoke-FixtureRecovery($Fixture) {
    $lock = Open-PublishLock $Fixture.Directory
    try { Repair-PublishTransaction $Fixture.Directory | Out-Null }
    finally { $lock.Dispose() }
}

function Install-FixtureFiles($Fixture, [string[]]$Names) {
    foreach ($name in $Names) {
        [IO.File]::Copy((Join-Path $Fixture.Work $name), (Join-Path $Fixture.Directory $name), $true)
    }
}

function Get-FileEvidence([string[]]$Paths) {
    $evidence = @{}
    foreach ($path in $Paths) {
        $evidence.Add($path, [Convert]::ToBase64String([IO.File]::ReadAllBytes($path)))
    }
    return $evidence
}

function Assert-FileEvidence($Evidence) {
    foreach ($path in $Evidence.Keys) {
        $bytes = [Convert]::ToBase64String([IO.File]::ReadAllBytes($path))
        Assert-Test ($bytes -ceq $Evidence[$path]) "Refusal changed $path"
    }
}

function Get-FixtureCatalogue([long]$Sequence) {
    return @"
{
  "product": "art-studio",
  "schema_version": 1,
  "sequence": $Sequence,
  "published": "2026-01-01",
  "files": [],
  "engines": {}
}
"@
}

function git {
    if ($publisherFixture.StopAtHead) {
        Confirm-PublishPair $publisherFixture.Fixture.Directory $publisherFixture.Fixture.Original
        Assert-Test (-not [IO.File]::Exists($publisherFixture.Fixture.JournalPath)) 'HEAD saw an unfinished recovery'
        throw 'offline HEAD sentinel'
    }
    Assert-Test (($args -join '|') -ceq "-C|$($publisherFixture.Fixture.Root)|show|HEAD:docs/components/1/components.json") 'Unexpected git call'
    $global:LASTEXITCODE = 0
    Get-FixtureCatalogue $publisherFixture.Head
}

function Invoke-WebRequest([string]$Uri, $Headers, [int]$TimeoutSec, [switch]$UseBasicParsing) {
    $publisherFixture.Requests.Add($Uri)
    $sequence = switch -CaseSensitive ($Uri) {
        'https://timoncool.github.io/art-studio/components/1/components.json' { $publisherFixture.Site }
        'https://raw.githubusercontent.com/timoncool/art-studio/main/docs/components/1/components.json' { $publisherFixture.Raw }
        default { throw "Unexpected fixture address: $Uri" }
    }
    return [pscustomobject]@{ Content = Get-FixtureCatalogue $sequence }
}

$testRoot = (New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ('catalogue-test-' + [guid]::NewGuid()))).FullName
$savedEnvironment = @{}
foreach ($name in 'Path', 'TAURI_SIGNING_PRIVATE_KEY', 'TAURI_SIGNING_PRIVATE_KEY_PASSWORD', 'ART_FIXTURE_SIGN_FAIL', 'ART_FIXTURE_VERIFY_FAIL') {
    $savedEnvironment[$name] = [Environment]::GetEnvironmentVariable($name)
}
$names = 'components.json', 'components.json.sig'
try {
    foreach ($count in 0..2) {
        $fixture = New-Fixture "interrupt-$count"
        $lock = Open-PublishLock $fixture.Directory
        try {
            $journal = Start-PublishTransaction $fixture.Directory $fixture.Work
            Install-FixtureFiles $fixture ($names | Select-Object -First $count)
        } finally { $lock.Dispose() }
        Invoke-FixtureRecovery $fixture
        Invoke-FixtureRecovery $fixture
        Confirm-PublishPair $fixture.Directory $fixture.Original
        Assert-Test (-not [IO.File]::Exists($fixture.JournalPath)) 'Prepared journal was not cleaned'
        Assert-Test (-not [IO.Directory]::Exists((Join-Path $fixture.Directory $journal.directory))) 'Backups were not cleaned'
        Write-Output "[OK] interrupted after $count replacements; both original hashes restored"
    }

    $fixture = New-Fixture 'interrupted-restore'
    $lock = Open-PublishLock $fixture.Directory
    try {
        $journal = Start-PublishTransaction $fixture.Directory $fixture.Work
        Install-FixtureFiles $fixture $names
        $backup = Join-Path $fixture.Directory $journal.directory
        [IO.File]::Copy((Join-Path $backup 'components.json.previous'), (Join-Path $fixture.Directory 'components.json'), $true)
        [IO.File]::WriteAllText((Join-Path $backup 'components.json.sig.restore'), 'incomplete scratch copy')
    } finally { $lock.Dispose() }
    Invoke-FixtureRecovery $fixture
    Confirm-PublishPair $fixture.Directory $fixture.Original
    Write-Output '[OK] interrupted restoration repeats from immutable backups'

    foreach ($phase in 'committed', 'restored') {
        foreach ($stage in 'published', 'partial', 'terminal-only') {
            $fixture = New-Fixture "$phase-$stage"
            $lock = Open-PublishLock $fixture.Directory
            try {
                $journal = Start-PublishTransaction $fixture.Directory $fixture.Work
                $preparedHash = (Get-FileHash -LiteralPath $fixture.JournalPath).Hash
                $expectedPair = $journal.original
                if ($phase -eq 'committed') {
                    Install-FixtureFiles $fixture $names
                    $expectedPair = $journal.candidate
                }
                $terminal = Publish-TerminalRecord $fixture.JournalPath $phase
                Assert-Test ((Get-FileHash -LiteralPath $fixture.JournalPath).Hash -ceq $preparedHash -and
                    (Get-FileHash -LiteralPath $terminal).Hash -ceq $preparedHash) 'Terminal publication changed the prepared record'
                $backup = Join-Path $fixture.Directory $journal.directory
                if ($stage -ne 'published') {
                    [IO.File]::Delete((Join-Path $backup 'components.json.previous'))
                }
                if ($stage -eq 'terminal-only') {
                    [IO.File]::Delete((Join-Path $backup 'components.json.sig.previous'))
                    [IO.Directory]::Delete($backup)
                    [IO.File]::Delete($fixture.JournalPath)
                }
                $unrelated = (New-Item -ItemType Directory -Path (Join-Path $fixture.Directory '.publish-unrelated')).FullName
            } finally { $lock.Dispose() }
            Invoke-FixtureRecovery $fixture
            Invoke-FixtureRecovery $fixture
            Confirm-PublishPair $fixture.Directory $expectedPair
            Assert-Test ([IO.Directory]::Exists($unrelated) -and -not [IO.Directory]::Exists($backup) -and
                -not [IO.File]::Exists($fixture.JournalPath) -and -not [IO.File]::Exists($terminal)) 'Terminal cleanup did not stay within its transaction'
            Write-Output "[OK] $phase cleanup resumes at $stage; installed pair and unrelated work are untouched"
        }
    }

    $fixture = New-Fixture 'mismatched-terminal'
    $journal = Start-PublishTransaction $fixture.Directory $fixture.Work
    Install-FixtureFiles $fixture $names
    $terminal = "$($fixture.JournalPath).committed"
    $differentJournal = [ordered]@{ directory = '.publish-txn-' + [guid]::NewGuid().ToString('N'); phase = 'prepared'
        original = $journal.original; candidate = $journal.candidate }
    [IO.File]::WriteAllText($terminal, ($differentJournal | ConvertTo-Json -Depth 4 -Compress))
    $backup = Join-Path $fixture.Directory $journal.directory
    $evidence = Get-FileEvidence @($fixture.JournalPath, $terminal, (Join-Path $backup 'components.json.previous'),
        (Join-Path $backup 'components.json.sig.previous'))
    Assert-Failure { Invoke-FixtureRecovery $fixture } '*terminal record does not match*'
    Confirm-PublishPair $fixture.Directory $journal.candidate
    Assert-FileEvidence $evidence
    Write-Output '[OK] mismatched terminal record is refused without changing the installed pair or evidence'

    foreach ($problem in 'missing', 'corrupt', 'escape', 'reparse') {
        $fixture = New-Fixture $problem
        $lock = Open-PublishLock $fixture.Directory
        try {
            $journal = Start-PublishTransaction $fixture.Directory $fixture.Work
            Install-FixtureFiles $fixture $names
            $backup = Join-Path $fixture.Directory $journal.directory
            $sigBackup = Join-Path $backup 'components.json.sig.previous'
            $signature = Join-Path $fixture.Directory 'components.json.sig'
            $expected = switch ($problem) {
                'missing' { [IO.File]::Delete($sigBackup); "*$sigBackup*" }
                'corrupt' { [IO.File]::WriteAllText($sigBackup, 'damaged'); '*corrupt backup*' }
                'escape' {
                    $journal.directory = "../$($journal.directory)"
                    [IO.File]::WriteAllText($fixture.JournalPath, ($journal | ConvertTo-Json -Depth 4 -Compress))
                    '*invalid transaction directory*'
                }
                'reparse' {
                    [IO.File]::Delete($signature)
                    New-Item -ItemType Junction -Path $signature -Target $fixture.Work | Out-Null
                    '*reparse point is not allowed*'
                }
            }
        } finally { $lock.Dispose() }
        $journalHash = (Get-FileHash -LiteralPath $fixture.JournalPath).Hash
        Assert-Failure { Invoke-FixtureRecovery $fixture } $expected
        Assert-Test ((Get-FileHash -LiteralPath $fixture.JournalPath).Hash -ceq $journalHash) 'Bad journal was changed'
        Assert-Test ([IO.File]::Exists((Join-Path $backup 'components.json.previous'))) 'Backup evidence was removed'
        $currentHash = (Get-FileHash -LiteralPath (Join-Path $fixture.Directory 'components.json')).Hash
        Assert-Test ($currentHash -ceq $journal.candidate['components.json']) 'Recovery wrote JSON before validating both paths and backups'
        if ($problem -eq 'reparse') {
            Assert-Test ((Get-Item -LiteralPath $signature).Attributes -band [IO.FileAttributes]::ReparsePoint) 'Reparse entry was changed'
        } else {
            Confirm-PublishPair $fixture.Directory $journal.candidate
        }
        Write-Output "[OK] $problem state is refused without changing recoverable evidence"
    }

    $fixture = New-Fixture 'publisher'
    $scripts = (New-Item -ItemType Directory -Path (Join-Path $fixture.Root 'scripts')).FullName
    $tools = (New-Item -ItemType Directory -Path (Join-Path $fixture.Root 'desktop/node_modules/.bin')).FullName
    $publisher = Join-Path $scripts 'publish-components.ps1'
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'publish-components.ps1'), (Join-Path $PSScriptRoot 'components-publish-transaction.ps1') -Destination $scripts
    @'
import { readFileSync, writeFileSync } from 'node:fs';
const [output, ...baselines] = process.argv.slice(2);
if (baselines.length !== 3) throw new Error('Expected HEAD and both published baselines');
for (const baseline of baselines) JSON.parse(readFileSync(baseline, 'utf8'));
writeFileSync(output, JSON.stringify({
  product: 'art-studio', schema_version: 1, sequence: 4, published: '2026-01-01', files: [], engines: {}
}, null, 2));
'@ | Set-Content -LiteralPath (Join-Path $scripts 'build-components-catalogue.mjs') -Encoding ascii
    @'
@echo off
if not "%TAURI_SIGNING_PRIVATE_KEY%"=="catalogue-test-key" exit /b 9
if not "%TAURI_SIGNING_PRIVATE_KEY_PASSWORD%"=="catalogue-test-password" exit /b 9
if "%ART_FIXTURE_SIGN_FAIL%"=="1" exit /b 7
if not "%1 %2"=="signer sign" exit /b 9
echo FIXTURE-SIGNATURE>"%~3.sig"
'@ | Set-Content -LiteralPath (Join-Path $tools 'tauri.cmd') -Encoding ascii
    @'
@echo off
if not "%*"=="test -q -p art-server families::" exit /b 9
if not exist docs\components\1\components.json exit /b 9
findstr /x /c:"FIXTURE-SIGNATURE" docs\components\1\components.json.sig >nul
if errorlevel 1 exit /b 9
if "%ART_FIXTURE_VERIFY_FAIL%"=="1" exit /b 8
exit /b 0
'@ | Set-Content -LiteralPath (Join-Path $tools 'cargo.cmd') -Encoding ascii
    $env:Path = "$tools;$env:Path"
    Assert-Test ((Get-Command cargo -CommandType Application | Select-Object -First 1).Path -eq (Join-Path $tools 'cargo.cmd')) 'Fixture verifier is not first on PATH'
    $publisherFixture = [pscustomobject]@{
        Fixture = $fixture
        StopAtHead = $true
        Requests = [Collections.Generic.List[string]]::new()
        Head = 13
        Site = 17
        Raw = 22
    }

    $lock = Open-PublishLock $fixture.Directory
    try {
        $journal = Start-PublishTransaction $fixture.Directory $fixture.Work
        Install-FixtureFiles $fixture @('components.json')
        $journalHash = (Get-FileHash -LiteralPath $fixture.JournalPath).Hash
        Assert-Failure { & $publisher -SkipFetch } '*.publish.lock*'
        Assert-Test ((Get-FileHash -LiteralPath $fixture.JournalPath).Hash -ceq $journalHash) 'Contender changed the journal'
        Assert-Test ((Get-FileHash -LiteralPath (Join-Path $fixture.Directory 'components.json')).Hash -ceq
            $journal.candidate['components.json']) 'Contender changed the catalogue'
        Assert-Test ((Get-FileHash -LiteralPath (Join-Path $fixture.Directory 'components.json.sig')).Hash -ceq
            $fixture.Original['components.json.sig']) 'Contender changed the signature'
    } finally { $lock.Dispose() }
    $env:TAURI_SIGNING_PRIVATE_KEY = $null
    $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = $null
    Assert-Failure { & $publisher -SkipFetch } '*offline HEAD sentinel*'
    Assert-Test ($publisherFixture.Requests.Count -eq 0) 'Recovery needed the network'
    Write-Output '[OK] contending publisher changes nothing; next publisher recovers before HEAD, network or credentials'

    $lock = Open-PublishLock $fixture.Directory
    try {
        $journal = Start-PublishTransaction $fixture.Directory $fixture.Work
        [IO.File]::Delete((Join-Path (Join-Path $fixture.Directory $journal.directory) 'components.json.sig.previous'))
    } finally { $lock.Dispose() }
    Assert-Failure { & $publisher -SkipFetch } '*catalogue recovery failed*components.json.sig.previous*'
    Assert-Test ($publisherFixture.Requests.Count -eq 0) 'Unprovable recovery started network work'
    [IO.File]::Copy((Join-Path $fixture.Directory 'components.json.sig'),
        (Join-Path (Join-Path $fixture.Directory $journal.directory) 'components.json.sig.previous'))
    Invoke-FixtureRecovery $fixture

    foreach ($pendingState in 'partial', 'mixed-pair', 'conflict', 'junction') {
        $journal = Start-PublishTransaction $fixture.Directory $fixture.Work
        $pending = "$($fixture.JournalPath).next"
        $backup = Join-Path $fixture.Directory $journal.directory
        $restore = Join-Path $backup 'components.json.restore'
        [IO.File]::WriteAllText($restore, 'partially written scratch')
        if ($pendingState -ne 'partial') { Install-FixtureFiles $fixture @('components.json') }
        $evidencePaths = @($restore)
        foreach ($name in $names) {
            $evidencePaths += (Join-Path $fixture.Directory $name), (Join-Path $backup "$name.previous"), (Join-Path $fixture.Work $name)
        }
        switch ($pendingState) {
            'partial' {
                [IO.File]::Move($fixture.JournalPath, $pending)
                [IO.File]::WriteAllText($pending, '{"directory":')
                $expected = '*pending record has no authoritative transaction*'
            }
            'mixed-pair' {
                [IO.File]::Move($fixture.JournalPath, $pending)
                $expected = '*pending record has no authoritative transaction*'
            }
            'conflict' {
                [IO.File]::Copy($fixture.JournalPath, $pending)
                $expected = '*pending record conflicts with an authoritative transaction*'
            }
            'junction' {
                New-Item -ItemType Junction -Path $pending -Target $fixture.Work | Out-Null
                $junctionTarget = (Get-Item -LiteralPath $pending).Target
                $expected = '*reparse point is not allowed*publish-transaction.json.next*'
            }
        }
        $hasPrepared = [IO.File]::Exists($fixture.JournalPath)
        if ($hasPrepared) { $evidencePaths += $fixture.JournalPath }
        if ($pendingState -ne 'junction') { $evidencePaths += $pending }
        $evidence = Get-FileEvidence $evidencePaths
        $entries = [IO.Directory]::GetFileSystemEntries($fixture.Directory) | Sort-Object
        Assert-Failure { & $publisher -SkipFetch } $expected
        Assert-Test ($publisherFixture.Requests.Count -eq 0) 'Pending evidence did not stop network work'
        Assert-FileEvidence $evidence
        Assert-Test ((([IO.Directory]::GetFileSystemEntries($fixture.Directory) | Sort-Object) -join '|') -ceq
            ($entries -join '|')) 'Pending refusal changed directory entries'
        if ($pendingState -eq 'junction') {
            Assert-Test (((Get-Item -LiteralPath $pending).Attributes -band [IO.FileAttributes]::ReparsePoint) -and
                (Get-Item -LiteralPath $pending).Target -ceq $junctionTarget) 'Pending junction was changed'
            [IO.Directory]::Delete($pending)
        } else {
            [IO.File]::Delete($pending)
        }
        if (-not $hasPrepared) {
            [IO.File]::WriteAllText($fixture.JournalPath, ($journal | ConvertTo-Json -Depth 4 -Compress))
        }
        Invoke-FixtureRecovery $fixture
        Write-Output "[OK] $pendingState pending state stopped before HEAD and preserved the pair and evidence"
    }

    & {
        function New-Item {
            [CmdletBinding()]
            param([string]$ItemType, [string]$Path, [string]$Target)

            if ($ItemType -eq 'HardLink') {
                if ($linkFailure -eq 'probe' -and [IO.Path]::GetFileName($Path) -like '.publish-probe-*.link') {
                    Assert-Test ((Split-Path -Parent $Path) -ceq $fixture.Directory -and
                        (Split-Path -Parent $Target) -ceq $fixture.Directory) 'Probe did not use the catalogue directory'
                    Assert-Failure { Open-PublishLock $fixture.Directory } '*.publish.lock*'
                    throw 'fixture hard-link probe failure'
                }
                if ($linkFailure -in 'rollback', 'preserve' -and $Path -eq "$($fixture.JournalPath).committed") {
                    throw 'fixture commit marker failure'
                }
                if ($linkFailure -eq 'preserve' -and $Path -eq "$($fixture.JournalPath).restored") {
                    throw 'fixture restore marker failure'
                }
            }
            Microsoft.PowerShell.Management\New-Item @PSBoundParameters
            if ($linkFailure -eq 'published' -and $Path -eq "$($fixture.JournalPath).committed") {
                throw 'fixture error after publishing commit marker'
            }
        }

        $linkFailure = 'probe'
        $pending = "$($fixture.JournalPath).next"
        [IO.File]::WriteAllText($pending, '{"directory":')
        $evidence = Get-FileEvidence @($pending)
        Assert-Failure { & $publisher -SkipFetch } '*pending record has no authoritative transaction*'
        Assert-FileEvidence $evidence
        [IO.File]::Delete($pending)

        $entries = [IO.Directory]::GetFileSystemEntries($fixture.Directory) | Sort-Object
        Assert-Failure { & $publisher -SkipFetch } '*hard-link probe failed*use a writable checkout*fixture hard-link probe failure*'
        Confirm-PublishPair $fixture.Directory $fixture.Original
        Assert-Test (-not [IO.File]::Exists($fixture.JournalPath) -and
            (([IO.Directory]::GetFileSystemEntries($fixture.Directory) | Sort-Object) -join '|') -ceq
            ($entries -join '|')) 'Probe refusal left transaction or probe artifacts'
        Assert-Test ($publisherFixture.Requests.Count -eq 0) 'Probe refusal started network work'
        Write-Output '[OK] unsupported hard-link probe refuses under lock before preparing or changing the pair'

        foreach ($markerFailure in 'rollback', 'preserve', 'published') {
            $linkFailure = $markerFailure
            $fixture = New-Fixture "marker-$markerFailure"
            $observed = @{}
            $verify = {
                $prepared = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($fixture.JournalPath))
                Confirm-PublishPair $fixture.Directory $prepared.candidate
                $observed.Candidate = $prepared.candidate
                $observed.Backup = Join-Path $fixture.Directory $prepared.directory
                $observed.Evidence = Get-FileEvidence @($fixture.JournalPath,
                    (Join-Path $observed.Backup 'components.json.previous'),
                    (Join-Path $observed.Backup 'components.json.sig.previous'))
            }
            $lock = Open-PublishLock $fixture.Directory
            try {
                Assert-PublishHardLinks $fixture.Directory
                $replace = { Invoke-PublishReplacement $fixture.Directory $fixture.Work $verify }
                switch ($markerFailure) {
                    'rollback' { Assert-Failure $replace '*replacement failed*fixture commit marker failure*' }
                    'preserve' {
                        Assert-Failure $replace '*commit marker failure*catalogue recovery failed*journal:*backup directory:*fixture restore marker failure*'
                    }
                    'published' { & $replace }
                }
            } finally { $lock.Dispose() }

            if ($markerFailure -eq 'published') {
                Confirm-PublishPair $fixture.Directory $observed.Candidate
            } else {
                Confirm-PublishPair $fixture.Directory $fixture.Original
            }
            if ($markerFailure -eq 'preserve') {
                Assert-FileEvidence $observed.Evidence
                Assert-Test (-not [IO.File]::Exists("$($fixture.JournalPath).committed") -and
                    -not [IO.File]::Exists("$($fixture.JournalPath).restored")) 'Unexpected terminal marker after publication failures'
                $linkFailure = 'none'
                Invoke-FixtureRecovery $fixture
                Confirm-PublishPair $fixture.Directory $fixture.Original
            }
            Assert-Test (-not [IO.File]::Exists($fixture.JournalPath) -and
                -not [IO.File]::Exists("$($fixture.JournalPath).committed") -and
                -not [IO.File]::Exists("$($fixture.JournalPath).restored") -and
                -not [IO.Directory]::Exists($observed.Backup)) 'Recovery did not clean completed transaction'
            Write-Output "[OK] late marker failure ($markerFailure) resolves using authoritative transaction evidence"
        }
    }

    $publisherFixture.StopAtHead = $false
    $env:TAURI_SIGNING_PRIVATE_KEY = 'catalogue-test-key'
    $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = 'catalogue-test-password'
    $env:ART_FIXTURE_SIGN_FAIL = '1'
    Assert-Failure { & $publisher -SkipFetch } '*signing failed*'
    Confirm-PublishPair $fixture.Directory $fixture.Original
    $env:ART_FIXTURE_SIGN_FAIL = '0'
    $env:ART_FIXTURE_VERIFY_FAIL = '1'
    Assert-Failure { & $publisher -SkipFetch } '*signed catalogue does not pass*'
    Confirm-PublishPair $fixture.Directory $fixture.Original
    Assert-Test (-not [IO.File]::Exists($fixture.JournalPath)) 'Caught verifier failure left the journal'
    Write-Output '[OK] fake signer and verifier failures preserve both original files'

    $env:ART_FIXTURE_VERIFY_FAIL = '0'
    foreach ($source in 'Raw', 'Site', 'Head') {
        $publisherFixture.$source = 30
        & $publisher -SkipFetch
        $result = Get-Content -Raw -LiteralPath (Join-Path $fixture.Directory 'components.json') | ConvertFrom-Json
        Assert-Test ($result.sequence -eq 31) "Sequence did not advance above $source"
        $publisherFixture.$source = 20
    }
    Assert-Test ((Get-Content -LiteralPath (Join-Path $fixture.Directory 'components.json.sig')) -ceq 'FIXTURE-SIGNATURE') 'Wrong signature installed'
    Assert-Test (-not [IO.File]::Exists($fixture.JournalPath)) 'Success left the journal'
    Assert-Test ($publisherFixture.Requests.Count -eq 10) 'Expected both mock requests on every normal publisher run'
    Write-Output '[OK] successful local replacement advances beyond HEAD and both published baselines'
} finally {
    foreach ($name in $savedEnvironment.Keys) { [Environment]::SetEnvironmentVariable($name, $savedEnvironment[$name]) }
    Remove-Item -LiteralPath $testRoot -Recurse -Force
}
