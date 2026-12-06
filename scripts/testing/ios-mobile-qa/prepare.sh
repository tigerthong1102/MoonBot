#!/bin/bash
set -euo pipefail
umask 077
here=$(cd "$(dirname "$0")" && pwd)
repo=$(git -C "$here" rev-parse --show-toplevel)
(cd "$repo" && node -e 'require.resolve("croner")') || { echo 'The checkout needs its locked Node dependencies for reminder scheduling.' >&2; exit 1; }
port=${1:-39487}
[[ $port =~ ^[1-9][0-9]{3,4}$ ]] && ((port >= 1024 && port <= 65535)) || { echo 'Invalid port' >&2; exit 1; }
qa=$(mktemp -d "${TMPDIR:-/tmp}/startupbot-ios-qa.XXXXXXXX")
cd "$qa"
child=
stopping=0
cleanup() {
  trap '' INT TERM
  if [[ -n $child ]]; then
    kill -TERM "$child" 2>/dev/null || true
    wait "$child" 2>/dev/null || true
  fi
  rm -rf "$qa"
}
trap cleanup EXIT
request_stop() {
  stopping=1
  if [[ -n $child ]]; then
    kill -TERM "$child" 2>/dev/null || true
  fi
}
trap request_stop INT TERM
git -C "$repo" archive HEAD ios | tar -xf -
openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 1 -subj /CN=StartupBot-QA-Root \
  -addext 'basicConstraints=critical,CA:TRUE,pathlen:0' -addext 'keyUsage=critical,keyCertSign' \
  -keyout ca.key -out ca.pem >/dev/null 2>&1
openssl req -new -newkey rsa:2048 -nodes -sha256 -subj /CN=127.0.0.1 -keyout leaf.key -out leaf.csr >/dev/null 2>&1
cat > leaf.ext <<'EXT'
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
authorityKeyIdentifier=keyid,issuer
subjectKeyIdentifier=hash
subjectAltName=IP:127.0.0.1
EXT
openssl x509 -req -in leaf.csr -CA ca.pem -CAkey ca.key -CAcreateserial -days 1 -sha256 -extfile leaf.ext -out leaf.pem >/dev/null 2>&1
rm ca.key leaf.csr
export QA_ROOT_DER=$(openssl x509 -in ca.pem -outform der | openssl base64 -A)
export QA_TLS_PORT="$port"
python3 - "$here" <<'PY'
from pathlib import Path
import os,sys
# Keep the synthetic OTP test out of regular projects and pin this copy to the fixture.
project=Path("ios/project.yml")
setting="StartupBotMobileOrigin: $(STARTUPBOT_MOBILE_ORIGIN)"
assert project.read_text().count(setting)==1
project.write_text(project.read_text().replace(setting, "StartupBotMobileOrigin: https://127.0.0.1:"+os.environ["QA_TLS_PORT"]))
test=Path(sys.argv[1])/"MobileFixtureUITests.swift"
Path("ios/UITests/MobileFixtureUITests.swift").write_bytes(test.read_bytes())
path=Path("ios/Sources/CompanionCore/RequestTrust.swift")
text=path.read_text()
anchor="    static let shared = CompanionRedirectPolicy()"
assert text.count(anchor)==1
pin=(Path(sys.argv[1])/"delegate.swift.in").read_text().replace("QA_ROOT_DER",os.environ["QA_ROOT_DER"]).replace("QA_TLS_PORT",os.environ["QA_TLS_PORT"])
path.write_text("import Security\n"+text.replace(anchor,anchor+"\n"+pin))
PY
echo "Temporary QA checkout: $qa/ios"
echo "From that directory: xcodegen generate"
echo "QA build settings: -configuration Debug -sdk iphonesimulator STARTUPBOT_MOBILE_ORIGIN=https://127.0.0.1:$port"
# Keep even partially initialized fixture databases inside the owned cleanup directory.
((stopping == 0)) || exit 1
TMPDIR="$qa" node "$here/fixture.mjs" "$port" &
child=$!
((stopping == 0)) || exit 1
wait "$child"
child=
