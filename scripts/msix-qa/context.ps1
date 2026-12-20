param([string]$Test)
$ErrorActionPreference='Stop'
$pkg=Get-AppxPackage StartupBot.IsolatedQA
if(!$pkg){throw 'MSIX not registered'}
$log="$pwd\$Test.out"
$done="$pwd\$Test.done"
$node=(Get-Command node.exe).Source
$entry="$pwd\scripts\msix-qa\inside.ps1"
$parameters="-NoProfile -NonInteractive -File `"$entry`" $Test `"$node`" `"$($pkg.InstallLocation)`""
Invoke-CommandInDesktopPackage -PackageFamilyName $pkg.PackageFamilyName -AppId App -Command "$PSHOME\powershell.exe" -Args $parameters -PreventBreakaway
$deadline=(Get-Date).AddSeconds(180)
while(!(Test-Path $done) -and (Get-Date) -lt $deadline){Start-Sleep 1}
if(Test-Path $log){Get-Content $log -Tail 45}
if(!(Test-Path $done) -or (Get-Content $done) -ne '0'){throw "Package context $Test failed"}
