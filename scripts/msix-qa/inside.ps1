param([string]$Test,[string]$Node,[string]$AppDir)
Set-Location "$PSScriptRoot\..\.."
$env:APPDIR=$AppDir
$env:OMB_SMOKE_DIST="$AppDir\resources\server"
$env:Path="$(Split-Path $Node);$env:Path"
$ErrorActionPreference='Continue'
$exitCode=1
try {
  switch ($Test) {
    'driver' { & $Node scripts/smoke-cua-win-embedded.mjs *> driver.out }
    'browser' { & $Node scripts/smoke-browser-bundle.mjs --resources "$AppDir\resources" *> browser.out }
    'server' { & $Node scripts/smoke-packaged-server.mjs --browser-bundle "$AppDir\resources\browser-automation" --template-evidence release/internal/smoke *> server.out }
    default {throw 'Unexpected suite'}
  }
  $exitCode=$LASTEXITCODE
} finally {Set-Content "$Test.done" "$exitCode"}
