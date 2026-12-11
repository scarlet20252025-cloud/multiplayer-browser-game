[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('Bvn', 'Lan', 'Public', 'Frp')]
    [string] $Role,
    [string] $Root = 'D:\GameLobby',
    [switch] $ValidateOnly
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Get-RequiredPath {
    param([string] $Path, [ValidateSet('Leaf', 'Container')] [string] $Kind)
    if (-not (Test-Path -LiteralPath $Path -PathType $Kind)) {
        throw "Missing required $Kind path: $Path"
    }
    return (Get-Item -LiteralPath $Path -Force).FullName
}

function Wait-BvnHealth {
    param([string] $Origin)
    $deadline = [DateTime]::UtcNow.AddSeconds(55)
    do {
        $response = $null
        try {
            $request = [System.Net.HttpWebRequest]::Create($Origin + '/health')
            $request.Proxy = $null
            $request.Timeout = 1500
            $request.ReadWriteTimeout = 1500
            $response = $request.GetResponse()
            $reader = [System.IO.StreamReader]::new($response.GetResponseStream())
            try {
                $health = $reader.ReadToEnd() | ConvertFrom-Json
                if ($health.ok -and $health.gameInstalled -and $health.mode -eq 'local-lockstep') {
                    return
                }
            } finally {
                $reader.Dispose()
            }
        } catch {
            # The boot-triggered sidecar and lobby tasks can start in either order.
        } finally {
            if ($null -ne $response) {
                $response.Dispose()
            }
        }
        Start-Sleep -Seconds 1
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "BVN did not become healthy at $Origin within 55 seconds."
}

$Root = Get-RequiredPath $Root Container
if ($Root -eq [System.IO.Path]::GetPathRoot($Root)) {
    throw 'The deployment root must be a dedicated application directory.'
}
$logs = Get-RequiredPath (Join-Path $Root 'logs') Container
$activeStamp = '-'
$lanIp = '10.13.24.1'
$publicIp = '39.108.93.52'
$lanViewer = 'http://' + $lanIp + ':8787'
$publicViewer = 'http://' + $publicIp + ':10011'
$bvnOrigin = 'http://127.0.0.1:18745'

if ($Role -eq 'Frp') {
    $executable = Get-RequiredPath (Join-Path $Root 'bin\frpc.exe') Leaf
    $workingDirectory = Get-RequiredPath (Join-Path $Root 'conf') Container
    $config = Get-RequiredPath (Join-Path $workingDirectory 'frpc.toml') Leaf
    $childArguments = @('-c', $config)
} else {
    $executable = Get-RequiredPath (Join-Path $Root 'bin\node.exe') Leaf
    $pointer = Get-RequiredPath (Join-Path $Root 'current-release.txt') Leaf
    $activeStamp = (Get-Content -LiteralPath $pointer -Raw).Trim()
    if ($activeStamp -notmatch '\A[A-Za-z0-9][A-Za-z0-9._-]{0,79}\z' -or $activeStamp.EndsWith('.')) {
        throw 'current-release.txt must contain a single safe release directory name.'
    }
    $releaseHome = Get-RequiredPath (Join-Path $Root 'releases') Container
    $activeRelease = Get-RequiredPath (Join-Path $releaseHome $activeStamp) Container
    if ((Split-Path -Parent $activeRelease) -ine $releaseHome -or
        ((Get-Item -LiteralPath $releaseHome -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        ((Get-Item -LiteralPath $activeRelease -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'The active release must be a physical directory directly under releases.'
    }
    if ($Role -eq 'Bvn') {
        $workingDirectory = Get-RequiredPath (Join-Path $activeRelease 'bvn') Container
        $null = Get-RequiredPath (Join-Path $workingDirectory 'net-server.mjs') Leaf
        $null = Get-RequiredPath (Join-Path $workingDirectory 'game\bvn33-net.swf') Leaf
        $childArguments = @('net-server.mjs')
    } else {
        $workingDirectory = Get-RequiredPath (Join-Path $activeRelease 'app') Container
        $null = Get-RequiredPath (Join-Path $workingDirectory 'scripts\start-game-lobby.mjs') Leaf
        $games = Get-RequiredPath (Join-Path $Root 'assets\games') Container
        $privateGames = Get-RequiredPath (Join-Path $Root 'assets\private-games') Container
        $ruffle = Get-RequiredPath (Join-Path $Root 'assets\ruffle-nightly') Container
        $data = Get-RequiredPath (Join-Path $Root 'data') Container
        $childArguments = @(
            'scripts/start-game-lobby.mjs',
            '--root', $games,
            '--shanyi-root', $privateGames,
            '--ruffle-dir', $ruffle,
            '--lan-viewer-origin', $lanViewer,
            '--wan-viewer-origin', $publicViewer
        )
        if ($Role -eq 'Lan') {
            $childArguments += @(
                '--host', '0.0.0.0',
                '--viewer-port', '8787',
                '--lobby-port', '8788',
                '--public-host', $lanIp,
                '--authority-port', '8789',
                '--authority-public-port', '8789',
                '--mirror-port', '8790',
                '--mirror-public-port', '8790',
                '--rooms-file', (Join-Path $data 'rooms-lan.json')
            )
        } else {
            $childArguments += @(
                '--host', '127.0.0.1',
                '--viewer-port', '22333',
                '--lobby-port', '22334',
                '--public-host', $publicIp,
                '--public-viewer-port', '10011',
                '--public-lobby-port', '10012',
                '--authority-port', '22335',
                '--authority-public-port', '10013',
                '--mirror-port', '22336',
                '--mirror-public-port', '10014',
                '--rooms-file', (Join-Path $data 'rooms-public.json')
            )
        }
    }
}

if ($ValidateOnly) {
    [pscustomobject]@{
        Role = $Role
        Release = $activeStamp
        Executable = $executable
        WorkingDirectory = $workingDirectory
        Arguments = $childArguments
    }
    return
}

$startedAt = Get-Date -Format 'yyyyMMdd-HHmmss'
$fileBase = Join-Path $logs ("$Role-$startedAt-$PID")
$statusLog = Join-Path $logs "$Role-worker.log"
Add-Content -LiteralPath $statusLog -Value ("{0:o} start release={1} worker={2}" -f [DateTime]::UtcNow, $activeStamp, $PID)
$status = 1
try {
    if ($Role -eq 'Bvn') {
        $env:HOST = '0.0.0.0'
        $env:PORT = '18745'
    } elseif ($Role -in @('Lan', 'Public')) {
        $env:PLAYWRIGHT_BROWSERS_PATH = Join-Path $Root 'browsers'
        Wait-BvnHealth $bvnOrigin
        $env:BVN33_SERVICE_URL = $bvnOrigin
        $env:GLORTON_SERVICE_URL = 'http://127.0.0.1:18781'
        $env:GLORTON_LOCAL_WEB_ROOT = Join-Path $workingDirectory 'glorton-provider'
        $env:GLORTON_BROWSER_RUNTIME_ROOT = Join-Path $Root 'glorton\v0.95-online-61f5f27c'
        $env:BVN33_PUBLIC_URL = if ($Role -eq 'Lan') {
            'http://' + $lanIp + ':18745'
        } else {
            'http://' + $publicIp + ':10011/bvn33/'
        }
    }
    Set-Location -LiteralPath $workingDirectory
    # Stay attached to the native service so its lifetime follows the task.
    # Native stderr is not a terminating PowerShell error on Windows PowerShell 5.1.
    $ErrorActionPreference = 'Continue'
    & $executable @childArguments 1>> "$fileBase.stdout.log" 2>> "$fileBase.stderr.log"
    $status = $LASTEXITCODE
} catch {
    Add-Content -LiteralPath "$fileBase.stderr.log" -Value $_.Exception.Message
} finally {
    Add-Content -LiteralPath $statusLog -Value ("{0:o} exit release={1} worker={2} code={3}" -f [DateTime]::UtcNow, $activeStamp, $PID, $status)
}

# A production worker should stay up. Return failure even if a service exits cleanly,
# so Task Scheduler's restart-on-failure policy will bring it back.
if (-not $status) {
    exit 1
}
exit $status
