#!/bin/bash
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"
die() { printf '%s\n' "$*" >&2; exit 1; }

case $(uname -m) in
  arm64) arch=arm64; unpacked=mac-arm64 ;;
  x86_64) arch=x64; unpacked=mac ;;
  *) die "Build or check a Mac package on its target architecture." ;;
esac

inventory() {
  local payload=$1 package=$2 phase=$3
  shift 3
  if [[ $phase == distribution ]]; then set -- --release; fi
  python3 -B compliance/artifact.py desktop "$payload" "$package.cdx.json" \
    --desktop-target "darwin-$arch" --installer "$package" "$@" | tee "$package.review.json"
}

verify_image() (
  image=$1
  team=$2
  phase=$3
  [[ $team =~ ^[A-Z0-9]{10}$ ]] || die "Invalid Apple Team ID."
  hdiutil verify "$image" >/dev/null
  requirement="anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = \"$team\""
  codesign --verify --strict -R "=$requirement" "$image"
  mount=$(mktemp -d)
  trap 'rmdir "$mount"' EXIT
  hdiutil attach -readonly -nobrowse -mountpoint "$mount" "$image" >/dev/null
  trap 'hdiutil detach "$mount" >/dev/null && rmdir "$mount"' EXIT
  app="$mount/StartupBot.app"
  codesign --verify --deep --strict "$app"
  codesign --verify --strict -R "=$requirement and identifier \"ai.startupbot.desktop\"" "$app"
  if [[ $phase != signed ]]; then
    inventory "$app" "$image" "$phase"
    xcrun stapler validate "$image"
    spctl --assess --type open --context context:primary-signature "$image"
    spctl --assess --type execute "$app"
  fi
)

check_packages() (
  out=$1
  team=$2
  phase=$3
  version=$(node -p 'require("./package.json").version')
  image="$out/StartupBot-$version-$arch.dmg"
  archive="$out/StartupBot-$version-$arch.zip"
  [[ -f $image && -f $archive ]] || die "Missing signed DMG or update ZIP."
  verify_image "$image" "$team" "$phase"
  scratch=$(mktemp -d "$out/inspection.XXXXXX")
  mount="$scratch/mount"
  mkdir "$mount"
  hdiutil attach -readonly -nobrowse -mountpoint "$mount" "$image" >/dev/null
  trap 'hdiutil detach "$mount" >/dev/null' EXIT
  installed="$scratch/StartupBot.app"
  ditto "$mount/StartupBot.app" "$installed"
  hdiutil detach "$mount" >/dev/null
  trap - EXIT
  mkdir "$scratch/zip"
  ditto -x -k "$archive" "$scratch/zip"
  zip_app="$scratch/zip/StartupBot.app"
  codesign --verify --deep --strict "$zip_app"
  codesign --verify --strict -R "=anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = \"$team\" and identifier \"ai.startupbot.desktop\"" "$zip_app"
  spctl --assess --type execute "$zip_app"
  inventory "$zip_app" "$archive" "$phase"
  node scripts/desktop-update-manifest.mjs "$out" darwin "$arch" "$zip_app/Contents/Resources"
  node scripts/package-payload.mjs --source "$out/$unpacked/StartupBot.app" --installed "$installed" --report "$scratch/payload.json"
  node scripts/smoke-internal-desktop.mjs --app "$installed" --output "$scratch/smoke"
  if [[ $phase != distribution ]]; then
    printf 'Review signed candidates in %s before running accept.\n' "$out"
    exit 0
  fi
  for file in "$image" "$archive"; do
    actual=$(shasum -a 256 "$file" | cut -d' ' -f1)
    expected=$(node -e 'console.log(JSON.parse(require("node:fs").readFileSync(process.argv[1])).packageSha256)' "$file.review.json")
    [[ $actual == "$expected" ]] || die "Signed artifact changed during acceptance."
  done
  mkdir "$out/customer"
  cp docs/startupbot/install-mac.vi.md "$out/customer/HUONG-DAN.md"
  cp "$image" "$out/customer/"
  (cd "$out/customer" && shasum -a 256 ./*.dmg > SHA256SUMS.txt)
  printf 'Customer files: %s/customer\n' "$out"
)

case ${1:-} in
  accept)
    [[ $# == 3 && -d $2 ]] || die "Usage: customer-mac.sh accept /path/to/signed-output TEAM_ID"
    check_packages "$(cd "$2" && pwd)" "$3" distribution
    exit ;;

  verify)
    [[ $# == 3 ]] || die "Usage: customer-mac.sh verify /path/to/StartupBot.dmg TEAM_ID"
    verify_image "$2" "$3" distribution
    exit ;;
  build|preflight) ;;
  *) die "Use preflight, build, verify, or accept." ;;
esac

[[ $# == 1 ]] || die "Set STARTUPBOT_SIGNING_SHA1 and STARTUPBOT_NOTARY_PROFILE in the signing environment."
if [[ $1 == build ]]; then
  python3 -B compliance/preflight.py desktop "darwin-$arch"
fi
requested=$(printf '%s' "${STARTUPBOT_SIGNING_SHA1:-}" | tr '[:lower:]' '[:upper:]')
[[ -z $requested || $requested =~ ^[A-F0-9]{40}$ ]] || die "Invalid certificate fingerprint."
identities=$(security find-identity -v -p codesigning | awk -v key="$requested" '/"Developer ID Application:/ && (key == "" || $2 == key)')
[[ -n $identities ]] || die "No valid Developer ID Application identity with a private key in the signing keychain."
[[ $identities != *$'\n'* ]] || die "Multiple signing identities. Select one with STARTUPBOT_SIGNING_SHA1."
fingerprint=$(awk '{print $2}' <<< "$identities")
[[ $identities =~ \(([[:alnum:]]{10})\)\"$ ]] || die "Could not read the Apple Team ID."
team=${BASH_REMATCH[1]}
profile=${STARTUPBOT_NOTARY_PROFILE:-startupbot-notary}
xcrun notarytool history --keychain-profile "$profile" --output-format json >/dev/null
[[ $1 == build ]] || exit 0
[[ $(node -p process.arch) == "$arch" ]] || die "Use Node for the target architecture."
mkdir -p release
out=$(mktemp -d "$root/release/signing-$arch.XXXXXX")
pnpm install --frozen-lockfile
pnpm package:prepare
pnpm build:speech
pnpm build:cua
STARTUPBOT_SIGNED_ARCH="$arch" pnpm exec electron-builder --config electron-builder.updates.cjs --mac dmg zip "--$arch" --publish never \
  "-c.directories.output=$out" "-c.mac.identity=$fingerprint"
images=("$out"/*.dmg)
[[ ${#images[@]} == 1 && -f ${images[0]} ]] || die "Expected one DMG."
image=${images[0]}
verify_image "$image" "$team" signed
xcrun notarytool submit "$image" --keychain-profile "$profile" --wait --output-format json > "$out/notary.json"
[[ $(plutil -extract status raw -o - "$out/notary.json") == Accepted ]] || die "Apple did not accept the DMG. See $out/notary.json."
for attempt in 1 2 3 4 5 6; do
  if xcrun stapler staple "$image"; then break; fi
  [[ $attempt != 6 ]] || die "Stapling failed. Notary receipt: $out/notary.json."
  sleep 30
done
check_packages "$out" "$team" candidate
