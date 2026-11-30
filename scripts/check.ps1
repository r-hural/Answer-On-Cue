# Full quality check. Stops at the first failure.
param([switch]$SkipE2E)

$ErrorActionPreference = 'Stop'

$Root = Split-Path -Parent $PSScriptRoot
$Backend = Join-Path $Root 'backend'
$Frontend = Join-Path $Root 'frontend'
$VenvPython = Join-Path $Backend '.venv\Scripts\python.exe'

function Invoke-Stage([string]$Name, [string]$Dir, [string]$Exe, [string[]]$Arguments) {
    Write-Host "==> $Name"
    Push-Location $Dir
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        & $Exe @Arguments
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previous
        Pop-Location
    }
    if ($code -ne 0) {
        Write-Host "CHECK FAILED: $Name"
        exit 1
    }
}

# True when the tree has the demo video build (a tree without it skips its stages silently).
function Test-DemoTree {
    return (Test-Path (Join-Path $Root 'demo\pytest.ini'))
}

# True when the demo video build's packages (demo/requirements.txt) are in the venv.
function Test-DemoPackages {
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        & $VenvPython -c 'import imageio_ffmpeg, yaml' 2>$null
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previous
    }
    return ($code -eq 0)
}

Invoke-Stage 'ruff check' $Root $VenvPython @('-m', 'ruff', 'check', 'backend')
Invoke-Stage 'ruff format' $Root $VenvPython @('-m', 'ruff', 'format', '--check', 'backend')
Invoke-Stage 'pytest' $Backend $VenvPython @('-m', 'pytest', '-q')
if (Test-DemoTree) {
    if (Test-DemoPackages) {
        Invoke-Stage 'ruff check demo' $Root $VenvPython @('-m', 'ruff', 'check', 'demo')
        Invoke-Stage 'ruff format demo' $Root $VenvPython @('-m', 'ruff', 'format', '--check', 'demo')
        Invoke-Stage 'pytest demo' $Root $VenvPython @('-m', 'pytest', 'demo/tests', '-q', '-c', 'demo/pytest.ini')
    } else {
        Write-Host 'demo checks skipped: run scripts\setup.ps1 or scripts\demo-video.ps1 to install demo/requirements.txt'
    }
}
Invoke-Stage 'npm lint' $Frontend 'npm.cmd' @('run', 'lint')
Invoke-Stage 'npm test' $Frontend 'npm.cmd' @('test')
Invoke-Stage 'npm build' $Frontend 'npm.cmd' @('run', 'build')
if (-not $SkipE2E) {
    # A fixed port can be held by an unrelated program; ask the OS for a free one unless set.
    if (-not $env:AOC_TEST_PORT) {
        $probe = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, 0)
        $probe.Start()
        $env:AOC_TEST_PORT = "$($probe.LocalEndpoint.Port)"
        $probe.Stop()
    }
    Write-Host "e2e port: $env:AOC_TEST_PORT"
    Invoke-Stage 'npm e2e' $Frontend 'npm.cmd' @('run', 'e2e')
}

Write-Host 'CHECK PASSED'
exit 0
