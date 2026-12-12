#!/bin/sh
# Exercise real historical and candidate archives in a disposable POSIX npm prefix.
# Runtime dependencies must already be present in npm's cache for an offline run.
set -eu
legacy=$(realpath "${1:?Pass the historical openmausbot tarball}")
candidate=$(realpath "${2:?Pass the candidate startupbot tarball}")
prefix=$(mktemp -d)
trap 'rm -rf "$prefix"' EXIT
export npm_config_offline=true npm_config_ignore_scripts=true npm_config_audit=false npm_config_fund=false npm_config_force=false
install_global() { npm install --global --prefix "$prefix" "$1"; }
slot="$prefix/lib/node_modules/openmausbot"
install_global "$legacy"
node -e 'const p=require(process.argv[1]); if(p.name!=="openmausbot" || p.bin?.openmausbot!=="cli.js" || p.repository?.url!=="https://github.com/tigerthong1102/MoonBot.git") process.exit(1)' "$slot/package.json"
if install_global "$candidate" > "$prefix/error.log" 2>&1; then exit 1; fi
grep -q EEXIST "$prefix/error.log"
printf '%s\n' 'foreign command' > "$prefix/bin/startupbot"
if install_global "openmausbot@file:$candidate" > "$prefix/error.log" 2>&1; then exit 1; fi
grep -q EEXIST "$prefix/error.log"
test "$(cat "$prefix/bin/startupbot")" = 'foreign command'
rm "$prefix/bin/startupbot"
install_global "openmausbot@file:$candidate"
node -e 'const p=require(process.argv[1]); if(p.name!=="startupbot" || p.bin?.startupbot!=="cli.js" || p.bin?.openmausbot!=="cli.js" || p.repository?.url!=="https://github.com/tigerthong1102/MoonBot.git") process.exit(1)' "$slot/package.json"
test ! -e "$prefix/lib/node_modules/startupbot"
for name in openmausbot startupbot; do
  test "$(realpath "$prefix/bin/$name")" = "$(realpath "$slot/cli.js")"
  "$prefix/bin/$name" --version
done
