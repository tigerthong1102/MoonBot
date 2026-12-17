# Distribution controls

The source check is mandatory in CI's unconditionally selected preflight.
It is a regression test, not a certificate. The last integrated original
is v0.1.201. The audited original is newer. No new import or commercial
release is approved. The earlier vendor exclusions remain in force by blob.
The two locally replaced geometry tools retain their original paths. Their
excluded upstream blobs remain denied. Do not assume a path establishes origin.

## Import

1. Use a separate bare store and fetch both original commits. Resolve a
   release tag to its peeled commit and compare to the approved source.
   Never merge from this store. Git must not push to it.
2. Run the inspection below. Review all name-status records, including
   copies, license changes, binary and vendored inputs. Reuse the original
   exclusion manifest format. Every omission needs a path, blob and reason.
   A failed watch is a quarantine signal. A new exception or unclear
   ownership requires rights review even outside a denied path.
3. Submit a separate policy PR first. Reviewers verify the immutable commit,
   each changed upstream document, the full selection and any new restricted
   versions. Store new object IDs and regenerate fingerprints without adding
   restricted text to this repo. The import entry keyed by full SHA requires
   the plan digest printed by the guard, evidence and the expected filtered
   vendor commit. Review dependency archives, not a package name. For a
   reviewed input, bind its repository path in reviews to category A or C,
   a SHA-256 over its exact bytes and an evidence reference. Deletions use
   action reviewed-deletion. For an existing pinned notice, approve the next
   SHA-256 in reviews with action replace-notice first. In a subsequent PR
   change the document and its pin together and retire the temporary review.
   Both the base and the proposed policy run in CI. Review new
   contributors by commit in contributions. Author strings are triage only.
4. After policy review, build using scripts/upstream-sync/vendor.py.
   Its gate runs before object transfer. Follow the existing qualification
   and migration commands in docs/upstream-sync. Verify the integrated
   result, record the inventory and open a PR. Keep both parents of the
   filtered integration. Never include the original parent history.

```sh
git init --bare "$SOURCE_REPO"
git -C "$SOURCE_REPO" fetch --no-tags https://github.com/milind-soni/OpenMausBot.git main:refs/heads/incoming "$previous_original"
git -C "$SOURCE_REPO" diff -l20000 -M -C --find-copies-harder --name-status "$previous_original" incoming
python3 -B compliance/guard.py watch --repo "$SOURCE_REPO" --head incoming
python3 -B compliance/guard.py pre --repo "$SOURCE_REPO" --plan "$plan"
python3 -B compliance/guard.py post --base "$destination" --head HEAD
python3 -B -m unittest discover -s compliance
```

Fingerprints use SHA-256 truncated to 96 bits over 16 consecutive lowercase
ASCII word tokens of length at least two, every eighth window in the original.
Four distinct matching windows require review. The initial set omits four
common windows shared by unmodified Apache files. Exact Git blob checks
include non-code exclusions. These heuristics cannot prove independent
creation or identify every compiled or substantially rewritten derivative.
Preserve the distinction between an adapter and the Apache interfaces.

## Rebuild and verify

Use the frozen workspace and isolated accounts. Generate notices with
the actual platform toolchains. The Gradle task enumerates the release
runtime, not a developer's whole cache. CameraX's POM names libyuv and
DataStore includes a repackaged protobuf-lite. Supplement their BSD notices
using [libyuv](https://chromium.googlesource.com/libyuv/libyuv/+/refs/heads/main/LICENSE)
and [protobuf](https://github.com/protocolbuffers/protobuf/blob/v3.25.1/LICENSE).
Verify the exact embedded revisions before clearance. Provider SDK terms
and LGPL, MPL and EPL source obligations require separate evidence.

```sh
pnpm install --frozen-lockfile
pnpm licenses list --json > "$OUT/licenses.json"
node scripts/upstream-sync/lock-sbom.mjs pnpm-lock.yaml "$OUT/licenses.json" "$OUT/lock.cdx.json"
(cd android && ./gradlew -q -I ../compliance/android-inputs.gradle :app:licensedInputs) > "$OUT/android.tsv"
python3 -B compliance/mobile.py "$OUT/android.tsv" --check
pnpm build
pnpm test:packaged-server
python3 -B compliance/artifact.py server dist-server "$OUT/server.cdx.json"
python3 -B compliance/artifact.py web dist "$OUT/web.cdx.json"
python3 -B compliance/artifact.py android "$APK" "$OUT/android.cdx.json"
python3 -B compliance/artifact.py ios "$IPA" "$OUT/ios.cdx.json"
python3 -B compliance/artifact.py desktop "$INSTALLED_APP" "$OUT/desktop.cdx.json"
```

Without --check the mobile generator refreshes both checked-in resources.
Regenerate only after reviewing new terms. Compare each candidate to its
own input inventory. Run the artifact command on each architecture, the
actual mounted DMG, installed NSIS payload, extracted AppImage/DEB/RPM,
update ZIP, npm tgz or APK/AAB/IPA. Do not run unverified installers.
Retain wrapper hashes separately. Compare installed bytes with
scripts/package-payload.mjs. Validate CycloneDX against the official 1.6
schema. Each file digest covers the bytes read. Directory digest covers
the sorted JSON member-to-SHA-256 map, including symlink targets. Package
counts only cover the emitted bundle reports. A file inventory does not
identify every linked library. For containers also inventory each OS
package and inspect every saved image layer, including deleted files.

Before commercial signing or promotion, fetch origin/main into a clean
checkout. Require an independent review commit on main that records the
exact source, product, digest, bom, evidence, decision GO and an empty
unresolved list under releaseProducts. Regenerate the report for those
exact bytes with --release. Any variation needs new artifact evidence.
The customer signing scripts check preflight. Public publishing workflows
remain disabled. Internal tests and unsigned builds have no release grant.
Until separate review covers the store, update archive, native components,
container layers and each service, keep those channels closed.

For a correction, revert the affected PR on a branch, keep release disabled,
and run the same controls on the new tip. Retain audit hashes and old
notices. Never restore a raw Enterprise parent as a rollback.

## Worker handoff

Use a fresh output directory for every configuration. For example, from
the project root, with OUT set to a new absolute directory, run

```sh
worker=cloudflare/control-plane
pnpm exec wrangler deploy --dry-run --config "$worker/wrangler.jsonc" --outdir "$OUT/raw" --metafile "$OUT/meta.json"
node scripts/worker-notices.mjs "$worker" "$OUT/meta.json" "$OUT/payload"
python3 -B compliance/artifact.py cloud "$OUT/payload" "$OUT/cloud.cdx.json"
```

Retain the metafile with the evidence. The local handoff includes the
single emitted JS file, the source acknowledgements and notices for
contributing npm files. Maps, Wrangler bindings, external assets, linked
services and live deployments are outside that package. The two
@better-auth/utils archives declare MIT in both package metadata and
the release READMEs at [0.4.2](https://github.com/better-auth/utils/blob/b20329a32d78f1f9bcc088bbd6f982b28c4192f1/README.md)
and [0.5.0](https://github.com/better-auth/utils/blob/f03c1c76aff7bfa3f4de4af47b112315c770a0d1/README.md).
They omit the text. Preserve the [maintainer's subsequent MIT notice](https://github.com/better-auth/utils/blob/ef522888b7b2ff77ca13f0afb476dfae8f297862/LICENSE)
as a supplement. Confirm applicability before distribution.
