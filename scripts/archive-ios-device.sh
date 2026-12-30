#!/usr/bin/env bash
set -euo pipefail
inbox_host="$(python3 scripts/mobile_package_origin.py ios-inbox-host)"
output=mobile-artifacts/ios-device
mkdir -p "$output"
xcodebuild archive "STARTUPBOT_FIREBASE_DIR=${STARTUPBOT_FIREBASE_DIR:-$HOME/Library/Application Support/StartupBot Analytics}" "STARTUPBOT_FIREBASE_REQUIRED=${STARTUPBOT_FIREBASE_REQUIRED:-0}" "STARTUPBOT_INTERNAL_OFFLINE=${STARTUPBOT_INTERNAL_OFFLINE:-0}" -project ios/StartupBot.xcodeproj -scheme StartupBot "STARTUPBOT_INBOX_ORIGIN=${STARTUPBOT_INBOX_ORIGIN:-}" "STARTUPBOT_INBOX_HOST=$inbox_host" "STARTUPBOT_MOBILE_ORIGIN=${STARTUPBOT_MOBILE_ORIGIN:-}" -configuration Release -sdk iphoneos -destination 'generic/platform=iOS' -derivedDataPath mobile-artifacts/DerivedData-device -archivePath "$output/StartupBot.xcarchive" CODE_SIGNING_ALLOWED=NO -jobs 2
/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$output/StartupBot.xcarchive/Products/Applications/StartupBot.app/Info.plist" | grep -qx ai.startupbot.ios
/usr/libexec/PlistBuddy -c 'Print :CFBundleSupportedPlatforms:0' "$output/StartupBot.xcarchive/Products/Applications/StartupBot.app/Info.plist" | grep -qx iPhoneOS
if [[ "${STARTUPBOT_FIREBASE_REQUIRED:-}" == 1 ]]; then
  python3 scripts/verify-firebase-package.py production "$output/StartupBot.xcarchive/Products/Applications/StartupBot.app"
fi
lipo "$output/StartupBot.xcarchive/Products/Applications/StartupBot.app/StartupBot" -verify_arch arm64
plist="$output/StartupBot.xcarchive/Products/Applications/StartupBot.app/Info.plist"
version=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$plist")
build=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$plist")
ditto -c -k --zlibCompressionLevel 9 --keepParent "$output/StartupBot.xcarchive" "$output/StartupBot-$version-build$build-DEVICE-UNSIGNED.xcarchive.zip"
rm -rf "$output/StartupBot.xcarchive"
git rev-parse HEAD > "$output/COMMIT.txt"
cp ios/LICENSE ios/NOTICE docs/STARTUPBOT_MOBILE_INTERNAL.md "$output/"
printf '{"qualification":"device-sdk-release-archive-build-only","signing":"UNSIGNED","installation":"BLOCKED: owner provisioning required","TestFlight":"NOT UPLOADED"}\n' > "$output/qualification.json"
(cd "$output" && shasum -a 256 *.zip > SHA256SUMS.txt)
