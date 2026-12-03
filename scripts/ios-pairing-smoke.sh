#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../ios"
sim() { python3 ../scripts/mobile-command.py "$1" xcrun simctl "${@:2}"; }

selection=$(sim 30 list devices available -j | python3 -c '
import json, sys
for runtime, devices in sorted(json.load(sys.stdin)["devices"].items(), reverse=True):
    for device in devices:
        if ".iOS-" in runtime and device["name"].startswith("iPhone"):
            print(device["deviceTypeIdentifier"], runtime)
            sys.exit()
sys.exit("No available iPhone simulator")')
read -r device runtime <<< "$selection"
id=$(sim 30 create StartupBot-Pairing "$device" "$runtime")
if ! [[ $id =~ ^[[:xdigit:]]{8}(-[[:xdigit:]]{4}){3}-[[:xdigit:]]{12}$ ]]; then
  echo 'simctl create returned no valid device ID' >&2
  exit 1
fi

cleanup() {
  local result=$?
  set +e
  if (( result != 0 )); then
    echo "Pairing failed on $device $runtime ($id), exit $result"
    sim 15 get_app_container "$id" ai.startupbot.ios app
    sim 30 spawn "$id" log show --last 15m --style compact --predicate \
      '(process == "SpringBoard" OR process == "runningboardd") AND eventMessage CONTAINS "ai.startupbot.ios"' | tail -50
  fi
  sim 30 shutdown "$id"
  sim 30 delete "$id" || { if (( result == 0 )); then result=1; fi; }
  exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

sim 600 bootstatus "$id" -b
xcodebuild test -project StartupBot.xcodeproj -scheme StartupBot \
  -destination "platform=iOS Simulator,id=$id" -parallel-testing-enabled NO \
  -only-testing:StartupBotUITests/VietnameseOnboardingTests \
  STARTUPBOT_MOBILE_ORIGIN= "SWIFT_ACTIVE_COMPILATION_CONDITIONS=\$(inherited) DEBUG PAIRING_ONLY_FIXTURE" \
  CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM=
