#!/usr/bin/env bash
set -euo pipefail
inbox_host="$(python3 scripts/mobile_package_origin.py ios-inbox-host)"
for arch in arm64 x86_64; do
  derived="mobile-artifacts/DerivedData-$arch"
  output="mobile-artifacts/ios-$arch"
  xcodebuild build "STARTUPBOT_FIREBASE_DIR=${STARTUPBOT_FIREBASE_DIR:-$HOME/Library/Application Support/StartupBot Analytics}" "STARTUPBOT_FIREBASE_REQUIRED=${STARTUPBOT_FIREBASE_REQUIRED:-0}" "STARTUPBOT_INTERNAL_OFFLINE=${STARTUPBOT_INTERNAL_OFFLINE:-0}" -project ios/StartupBot.xcodeproj -scheme StartupBot "STARTUPBOT_INBOX_ORIGIN=${STARTUPBOT_INBOX_ORIGIN:-}" "STARTUPBOT_INBOX_HOST=$inbox_host" "STARTUPBOT_MOBILE_ORIGIN=${STARTUPBOT_MOBILE_ORIGIN:-}" -configuration Debug -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' -derivedDataPath "$derived" ARCHS="$arch" ONLY_ACTIVE_ARCH=NO CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM= CODE_SIGN_LOCAL_EXECUTION_IDENTITY='Ad Hoc' -jobs 2
  mkdir -p "$output"
  ditto "$derived/Build/Products/Debug-iphonesimulator/StartupBot.app" "$output/StartupBot.app"
  if [[ "${STARTUPBOT_FIREBASE_REQUIRED:-}" == 1 ]]; then
    python3 scripts/verify-firebase-package.py qa "$output/StartupBot.app"
  fi
  python3 ios/check_privacy.py "$output/StartupBot.app/PrivacyInfo.xcprivacy"
  node scripts/verify-ios-simulator.mjs "$output/StartupBot.app" "$arch" "$output"
done
ln -sfn "DerivedData-$(uname -m)" mobile-artifacts/DerivedData
