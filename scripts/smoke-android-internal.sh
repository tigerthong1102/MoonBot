#!/usr/bin/env bash
set -euo pipefail
mkdir -p mobile-artifacts/android
export PATH="$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$ANDROID_HOME/cmdline-tools/latest/bin:$PATH"
sdkmanager 'system-images;android-35;google_apis;x86_64' 'emulator'
ANDROID_AVD_HOME="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/startupbot-internal-avd.XXXXXXXX")"
export ANDROID_AVD_HOME
avd_name="StartupBotInternal${ANDROID_AVD_HOME##*.}"
port="$(python3 - <<'PYPORT'
import socket
from contextlib import ExitStack
for port in range(5554, 5683, 2):
    try:
        with ExitStack() as stack:
            for candidate in (port, port + 1):
                listener = stack.enter_context(socket.socket())
                listener.bind(("127.0.0.1", candidate))
        print(port)
        break
    except OSError:
        continue
else:
    raise SystemExit("No available emulator port pair")
PYPORT
)"
serial="emulator-$port"
emulator_pid=
cleanup() {
  if [[ -n "$emulator_pid" ]]; then
    kill "$emulator_pid" 2>/dev/null || true
    wait "$emulator_pid" 2>/dev/null || true
  fi
  rm -rf "$ANDROID_AVD_HOME"
}
trap cleanup EXIT
printf 'no\n' | avdmanager create avd -n "$avd_name" -p "$ANDROID_AVD_HOME/$avd_name.avd" -k 'system-images;android-35;google_apis;x86_64' --device pixel_6 --force
emulator -list-avds | tee mobile-artifacts/android/avds.txt
grep -Fxq "$avd_name" mobile-artifacts/android/avds.txt
emulator -port "$port" -avd "$avd_name" -no-window -no-audio -no-boot-anim -no-snapshot -gpu swiftshader_indirect -camera-back none -camera-front none > mobile-artifacts/android/emulator.log 2>&1 &
emulator_pid=$!
python3 scripts/mobile-command.py 180 adb -s "$serial" wait-for-device
transport_id="$(adb devices -l | awk -v serial="$serial" '$1 == serial && $2 == "device" { for (i = 3; i <= NF; i++) if ($i ~ /^transport_id:[0-9]+$/) print substr($i, 14) }')"
[[ "$transport_id" =~ ^[0-9]+$ ]]
fixture_adb() {
  kill -0 "$emulator_pid" && [[ "$(adb -t "$transport_id" emu avd name | tr -d '\r' | head -n 1)" == "$avd_name" ]] || {
    echo "The selected emulator does not belong to this smoke run" >&2
    return 1
  }
  adb -t "$transport_id" "$@"
}
booted=0
for attempt in $(seq 1 180); do
  boot_property="$(fixture_adb shell getprop sys.boot_completed | tr -d '\r')"
  if [[ "$boot_property" == 1 ]]; then booted=1; break; fi
  sleep 1
done
[[ "$booted" == 1 ]]
fixture_adb shell input keyevent 82
fixture_adb install -r android/app/build/outputs/apk/debug/app-x86_64-debug.apk
fixture_adb logcat -c
fixture_adb shell am start -W -n ai.startupbot.android/com.openmausbot.companion.MainActivity | tee mobile-artifacts/android/launch.txt
sleep 4
fixture_adb shell pidof ai.startupbot.android > mobile-artifacts/android/pid.txt
test -s mobile-artifacts/android/pid.txt
fixture_adb shell uiautomator dump /sdcard/startupbot-ui.xml
fixture_adb pull /sdcard/startupbot-ui.xml mobile-artifacts/android/ui.xml
grep -q 'StartupBot' mobile-artifacts/android/ui.xml
if grep -Eqi 'MausBot|OpenMausMobile' mobile-artifacts/android/ui.xml; then exit 1; fi
fixture_adb exec-out screencap -p > mobile-artifacts/android/startupbot-android.png
fixture_adb logcat -d > mobile-artifacts/android/logcat.txt
printf '{"status":"PASS","scope":"APK installation, real emulator launch and onboarding branding","pairing":"NOT RUN","liveProvider":"NOT RUN"}\n' > mobile-artifacts/android/smoke.json
node scripts/mobile-qa-evidence.mjs --platform android --device "$(fixture_adb get-serialno)" \
  --runtime "$(fixture_adb shell getprop ro.build.fingerprint | tr -d '\r')" --revision "$(git rev-parse HEAD)" \
  --build android/app/build/outputs/apk/debug/app-x86_64-debug.apk --directory mobile-artifacts/android
