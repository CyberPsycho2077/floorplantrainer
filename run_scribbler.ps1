Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$scribblerDir = Join-Path $repoRoot "electron_scribbler"

if (-not (Test-Path -LiteralPath (Join-Path $scribblerDir "package.json"))) {
  throw "electron_scribbler/package.json not found. Expected: $scribblerDir"
}

Push-Location -LiteralPath $scribblerDir
try {
  npm run start
} finally {
  Pop-Location
}
