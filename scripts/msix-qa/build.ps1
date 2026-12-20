$ErrorActionPreference='Stop'
$arch=$env:TARGET
if($arch -eq 'x64'){
 $id=17116852190
 $ziphash='a08e1ba579c696285366a4c1842f6678ffaaabff350329bf04587fcda3a3fcd5'
 $hash='ba56fec66a3601b269878c8afd2b71fa3e0ae75091da5572378adc0cb7e32250'
}else{
 $id=17119045484
 $ziphash='73ca613325d66f9d458437bf555a91577540d084d74453a6c38905a484b58f63'
 $hash='b411f344fe13f0d2842324ed94804508110d27c3cadb2ffe63ce8437097692a1'
}
$work=$env:RUNNER_TEMP
$dest="$work\payload"
$bin=Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\makeappx.exe" | Sort-Object FullName -Descending | Select-Object -First 1 -ExpandProperty DirectoryName
if(!$bin){throw 'SDK not found'}
Write-Host $bin
gh api "repos/tigerthong1102/MoonBot/actions/artifacts/$id/zip" > "$work\input.zip"
if((Get-FileHash "$work\input.zip").Hash -ne $ziphash){throw 'archive digest mismatch'}
Expand-Archive "$work\input.zip" "$work\original"
$src="$work\original\release\internal"
$meta=Get-Content "$src\build-metadata.json" -Raw|ConvertFrom-Json
$exe=(Get-ChildItem "$src\*Setup.exe").FullName
if($meta.commit -ne '54311c0a8d275253a3c957ecb7b6844b33c568a5' -or $meta.smoke.arch -ne $arch -or (Get-FileHash $exe).Hash -ne $hash -or !(Select-String -LiteralPath "$src\SHA256SUMS.txt" -Pattern $hash -SimpleMatch -Quiet)){throw 'invalid package'}
$env:GH_TOKEN=$null
if((Start-Process $exe -ArgumentList '/S',"/D=$dest" -Wait -PassThru).ExitCode){throw 'extract failed'}
Get-ChildItem $dest -Filter 'Uninstall*.exe' | Remove-Item
New-Item "$dest\Assets" -ItemType Directory -Force|Out-Null
Add-Type -AssemblyName System.Drawing
$icon=[Drawing.Image]::FromFile("$pwd\build\startupbot.png")
foreach($size in 44,50,150){
 $img=[Drawing.Bitmap]::new($icon,$size,$size)
 $img.Save("$dest\Assets\Logo$size.png",[Drawing.Imaging.ImageFormat]::Png)
 $img.Dispose()
}
$icon.Dispose()
@"
<Package xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10" xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10" xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities" IgnorableNamespaces="uap rescap">
<Identity Name="StartupBot.IsolatedQA" Publisher="CN=StartupBot Local QA" Version="1.0.2.0" ProcessorArchitecture="$arch"/>
<Properties><DisplayName>StartupBot QA</DisplayName><PublisherDisplayName>StartupBot Local QA</PublisherDisplayName><Logo>Assets\Logo50.png</Logo></Properties>
<Dependencies><TargetDeviceFamily Name="Windows.Desktop" MinVersion="10.0.19041.0" MaxVersionTested="10.0.26100.0"/></Dependencies>
<Resources><Resource Language="en-US"/><Resource Language="vi-VN"/></Resources>
<Applications><Application Id="App" Executable="StartupBot.exe" EntryPoint="Windows.FullTrustApplication"><uap:VisualElements DisplayName="StartupBot QA" Description="Isolated desktop test" BackgroundColor="transparent" Square150x150Logo="Assets\Logo150.png" Square44x44Logo="Assets\Logo44.png"/></Application></Applications>
<Capabilities><rescap:Capability Name="runFullTrust"/></Capabilities>
</Package>
"@ | Set-Content "$dest\AppxManifest.xml" -Encoding utf8
$file="$work\StartupBot-QA-$arch.msix"
& "$bin\makeappx.exe" pack /d $dest /p $file /o *> "$work\pack.log"
Get-Content "$work\pack.log" -Tail 10
if($LASTEXITCODE){throw 'makeappx failed'}
$cert=New-SelfSignedCertificate -Type CodeSigningCert -Subject 'CN=StartupBot Local QA' -CertStoreLocation Cert:\CurrentUser\My -KeyExportPolicy NonExportable -NotAfter (Get-Date).AddDays(14)
Export-Certificate -Cert $cert -FilePath "$work\test.cer" | Out-Null
& "$bin\signtool.exe" sign /fd SHA256 /sha1 $cert.Thumbprint $file
if($LASTEXITCODE){throw 'sign failed'}
Get-FileHash $file | Format-List
Import-Certificate -FilePath "$work\test.cer" -CertStoreLocation Cert:\LocalMachine\TrustedPeople|Out-Null
& "$bin\signtool.exe" verify /pa $file
if($LASTEXITCODE){throw 'signature invalid'}
"THUMB=$($cert.Thumbprint)" >> $env:GITHUB_ENV
& "$bin\makeappx.exe" unpack /p $file /d "$work\unpacked" /o *> "$work\unpack.log"
if($LASTEXITCODE){throw 'cannot unpack'}
foreach($item in (Get-ChildItem -File -Recurse $dest)){
 $copy=Join-Path "$work\unpacked" $item.FullName.Substring($dest.Length+1)
 if((Get-FileHash -LiteralPath $item.FullName).Hash -ne (Get-FileHash -LiteralPath $copy).Hash){throw "content changed: $copy"}
}
"APPDIR=$work\unpacked" >> $env:GITHUB_ENV
