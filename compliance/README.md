# Distribution controls

The source check is mandatory in CI's unconditionally selected preflight.
Passing this check alone grants no rights. The last integrated original
is v0.1.201. A new source import requires independent approval and a merged
policy PR on main. Match the original commit, plan digest and filtered vendor
commit against the same entry in `policy.json` under `imports`. Commercial
distribution requires separate review. The earlier vendor
exclusions remain in force by blob.
The two locally replaced geometry tools retain their original paths. Their
excluded upstream blobs remain denied. Do not assume a path establishes origin.

## Scope of a feature PR

Include StartupBot code, tests, documentation, build manifests and lockfiles
in the same PR. Routine dependency changes need no preliminary approval PR,
per-file review record or hash update. Both CI checks recognize ordinary UTF-8
project inputs listed in `PROJECT_INPUT` in the final tree and intermediate
commits. Keep lockfiles reproducible and run the affected builds and tests.

These rules apply only to product development. Source imports, vendored files,
protected notices, licensing changes, restricted material, binaries and release
artifacts retain their separate checks. The source check still scans the full
history and final tree using both the base and proposed policy.

For the transition from `21e08f23`, the legacy guard checks the entire
history of #732. It recognizes the four app and relay inputs for ws 8.23.2
from `ffdd963b` through `5130b571` as historical records only. The tip must
use the verified 8.23.4 inputs. All four files must match as a set,
including mode.
Subsequent bases use their own guard directly. This decision does not
authorize a source import or a release.

## Import

1. Use a separate bare store and fetch both original commits. Resolve a
   release tag to its peeled commit and compare to the approved source.
   For an explicitly requested main snapshot, record the observed branch
   tip once. Bind the plan to upstream_branch main and the full SHA.
   Use the [read-only prediction procedure](../docs/upstream-sync/main-6a7f040fa2c626398be6cb426085b1830d1a05e2/review.md)
   for independent review. Never substitute a moving ref for that SHA.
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
   vendor commit. Review dependency archives, not a package name.
   Scope source-only approvals to the reviews map inside the exact import.
   They apply only to that plan and its intermediate vendor commit. Keep
   product approvals in the top-level reviews map. For each reviewed
   input, bind its repository path in the appropriate map to category A or C,
   a SHA-256 over its exact bytes and an evidence reference. Deletions use
   action reviewed-deletion. For an existing pinned notice, approve the next
   SHA-256 in reviews with action replace-notice first. In a subsequent PR
   change the document and its pin together and retire the temporary review.
   For an already reviewed version superseded within a PR, keep its record
   under historicalReviews keyed by the original commit ID and path. It
   applies only to that intermediate object, never to the tip or a new import.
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

### Desktop review

Keep separate records under `releaseProducts.desktop`. Select a target
(`darwin-arm64`, `darwin-x64`, `win32-arm64`, `win32-x64` or `linux-x64`)
and then a purpose. There is no fallback to a shared desktop grant.

The `sign` record binds the reviewed internal build to its source, evidence,
digest and SBOM. It only authorizes preparing signed candidates for that
target. Do not use a signed candidate as its own prerequisite. The Mac build
and Windows inspect commands report the actual final payload and wrapper.
For Linux, invoke the inventory on the extracted application directory with
`--desktop-target linux-x64 --installer /absolute/path/to/package.deb`.

For each final format (`dmg` and `zip` on macOS, `exe` and `msix` on Windows, `deb`,
`rpm` or `AppImage` on Linux), review the corresponding evidence on main.
The record needs the source, evidence, decision, unresolved list, digest,
bom and the exact packageSha256. An example location is
`releaseProducts.desktop.darwin-arm64.zip`. Each final inventory must pass
`--release` against the original source checkout and that signed file.
The customer scripts run acceptance on the same files without rebuilding.
Changing the wrapper, installed payload or inventory invalidates that review.
See [desktop packaging](../docs/startupbot/customer-packaging.md).

### Windows Store inventory

Use the exact MSIX file to be submitted and its complete package layout, including
AppxManifest.xml. Keep the report and package outside that layout. For ARM64
select `win32-arm64` and supply the native ARM64 files.

```sh
python3 -B compliance/artifact.py desktop "$LAYOUT" "$OUT/windows.cdx.json" \
    --desktop-target win32-x64 --installer "$OUT/StartupBot.msix"
```

The checker matches decoded package paths and file hashes to the layout, including
the app manifest. The archive hash covers the generated footprint and any signature.
It checks the main executable architecture independently of the manifest. Review
the exact output of this command. A local QA identity or an invalid Store version
cannot pass release checks.

The reviewed source needs its own `sign` record and a separate `msix` record on
origin/main for the same Windows target. In addition to the standard final format
fields, the MSIX record must contain the exact reported `msixIdentity` object.
Confirm Name, Publisher, Version and ProcessorArchitecture against the actual
Partner Center reservation. Run the inventory again with `--release` on the
unchanged submission bytes. No EXE approval applies to MSIX. MakeAppx validation,
capability review, Store certification and checking Microsoft's delivered signature
remain separate from inventory review.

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

## Internal qualification record, 2026-12-17

Application revision `4b383be5a7acdb1e72bd04f1f200d61eba3bd5bc`.
The archive checker in `3ae40cac50f518ad1f6eb3deb473fdc8c81636ab`
counts AppleDouble sidecars as files. The actual notice must exist
separately with the approved digest. The mounted app count includes
ASAR members. Its outer ad hoc DMG had SHA-256
`60c326edf7fcc570f1677fbb099c67c61c83bf173279f6cf41412e1c69055f86`.

| Internal sample | Files | SHA-256 of wrapper or directory manifest |
| --- | ---: | --- |
| Mounted macOS arm64 app | 3293 | `75dcbfca0a6205962161c848826a27ed96694a31aac8b4e5abf8341b3f88e5eb` |
| npm tarball | 2024 | `57f2eeb1a735a41f61b912f206ef8a633dccc7b768ad733a1516dc203019e966` |
| Unsigned Android AAB | 598 | `49404abf0629c58beab25114d6a9dff6c8ee4d4c667c012df6840070bd73fb58` |
| Unsigned device archive ZIP | 758 | `f9961736b4c581dc661399c4fdbc33323c6d370483787ddb3a135fb3736172b5` |
| Renderer directory | 873 | `1c09de8a0673b8e28af052cc3a41d3fbab4844a25db3912d5f33f1e9e54d87a7` |
| Packaged server directory | 336 | `7407546e57cfbc2092ded619e302742a44d1ed8c1a12aeceba2fc1ec80b9b023` |

These samples carry no approval to ship. Keep the original source and
SBOM pair with each build. Running the checker on another revision, signing
a new wrapper or replacing a component requires new evidence. For store
distribution, inspect the delivered application separately. For historical
redistribution, the removal commit does not remove any earlier Git objects.
Keep third-party brand grants, linked native sources, SDK and service rights,
the contents of older public downloads and public repository history on
the release checklist until resolved. See LICENSING.md and LICENSE_GAP.md.

## Rechecking the 234 missing or ambiguous package notices

`reviewed-inputs.tsv` is a point-in-time exception list, separate from the
product SBOM. Each row binds one lock scope and version to an archive digest
(or the local Cargo manifest), the license declaration, the upstream revision
when available and a digest of the review record. The review record is the
canonical sorted UTF-8 JSON object in the internal evidence set, using compact
separators. It links the release archive to the individual hashed documents.
Registry provenance statements locate source revisions. The review does not
certify publisher signatures or that a binary was built from that source.

The 229 npm rows plus three external Rust rows represent 231 distinct
archives. The two remaining rows identify local crates under the existing
Apache terms. `python3 -B -m unittest discover -s compliance` checks the
234 historical identities. It verifies 232 current inputs against pnpm and
Cargo and checks that the two retired PostHog dependencies stay absent. Refresh the review for any
affected upgrade. The ordinary dependency guard applies to all changes
outside this cohort too.

The 13 unresolved names, two build-only tools, two scoped dependencies and
one prebundled parent are excluded by default. File hashes cover 251 files, including
copies under another path. An unresolved match blocks internal qualification.

The posthog-js 1.415.6 module source map identifies 37 core and 23
browser-common inputs, even though the bundler reports just the parent.
The current lock excludes the SDK and both bundled dependencies. Keep
their excluded file hashes for old packages and renamed copies.

All four published files of keyv 4.5.4 match packages/keyv at
`jaredwray/keyv@e4d608eccdfc094b80f6e9545c5307ee0810af72`, including
the source manifest. The repository MIT license retains two credit lines.
All six files of read-binary-file-arch 1.0.6 match its release tag. The
README and manifest declare MIT, with the author in the manifest. Neither
tool is qualified for inclusion in the product.

Cloud Home includes pnpm 10.33.0 (npm archive SHA-256
`bfcc1bcbad279b13a516c446a75b3c58b6904b45d57a1951411015e50b751a80`).
Its err-code 2.0.3 files match the MIT-linked upstream revision. Its bundle
contains truncate-utf8-bytes 1.0.2. The matching source manifest specifies
the SPDX identifier WTFPL. See `third_party/cloud-home/pnpm-NOTICE.txt`.
Only the exact files in this image have that review. The image checker
requires the pinned tool, bundled code, path, author credits and texts.
The regular server image and all desktop artifacts retain the full deny list.
Transformed, linked or stripped files still need their build input records.
Keep development tools out of shipped trees even when their license text
is known. A/B/C/H describe license conditions or the observed tooling scope.
None is a product release decision.

The desktop checker verifies Electron 43.8.13 notices against all six official
x64 and arm64 archives. Windows has a separate Chromium text. On macOS and
Windows the Cua 0.84.0 SDK, its MPL runtime and the modified library resolver
need the accompanying source records. The Linux CLI uses its separate
staged notices. The installed desktop workflow builds and inspects disposable
installers and uploads only evidence. The Docker workflow inventories all
layers, including superseded files, as well as final Debian package records.
Its container identity is the image configuration digest. A registry manifest
or index, other architectures, fetched engines, signing, store processing and
external service entitlements need separate evidence.

## Brand artwork

The register in `upstream-artwork.json` identifies original source objects and
selected SVG paths from the excluded mascot and seasonal avatar definitions.
Check the Git object IDs in source and extracted files. Also check embedded
paths in compiled chunks, independent of the file name and SVG separators.
Changing the drawing, re-encoding it as a bitmap or transforming its coordinates
can defeat these comparisons. Inspect every release visually, including store
images, installers, default avatars and the updater payload. A match places the
artifact on hold for review. It is not a legal determination about that image.
Keep origin statements and upstream NOTICE entries intact.

### Gallery and managed AI

The web, desktop, npm and Docker payloads must retain the gallery catalog,
reviewed PNGs and the Unicode data license next to them. The Android and
iOS packages must also contain the reviewed dictionary. Check each copy,
including widgets. The shared dictionary is built from localized data
described in BRANDING_AUDIT.md. Keep the Unicode permission notice when
redistributing that data separately.

Before enabling paid AI, verify both published account languages point to
the managed AI section of the current terms, privacy and refund pages.
Record the reviewed provider routes and the exact conditions that apply
to each model. Republish changed terms and advance managedTermsRevision
together before enabling changed conditions. Verify that a signed-in
user can decline and still manage or cancel an existing subscription.
Test with a disposable account fixture. A successful receipt test
does not authorize additional providers, sales or production deployment.

## Mobile analytics inputs

The mobile audit keeps the optional Analytics integration from main. It
does not enable collection. Check the [Firebase service terms](https://firebase.google.com/terms)
and [Analytics SDK policy](https://developers.google.com/analytics/devguides/collection/protocol/ga4/policy)
separately before activating a service. The package notices do not grant
rights to distribute a standalone SDK or access a service.

The Android inventory pins the 18 Firebase and Google Play services
archives resolved with Firebase Analytics 23.2.0. The generator reads
the byte ranges from each embedded third_party_licenses.json and retains
each distinct notice with its component names. See the
[Google Play services notice guide](https://developers.google.com/android/guides/opensource).
ML Kit and ODML remain excluded. Any changed, missing or additional Google
SDK archive in these groups requires another review.

The iOS inventory covers the Swift package resolution, including optional
products. Use the LICENSE or LICENSE.txt files at the linked revisions in
third_party/ios/swift-package-credits.txt, grouping identical texts only.
ZIPFoundation has a separate notice. A repository license does not establish
the terms of every binary SDK. Recheck binary terms when updating the lock.

## Routine version PR

Fetch origin/main. In a clean release branch at that commit, identify the last published
source by a verified tag or full commit and check the next build number in App Store Connect.
Run the planner first without changes and then with the same arguments and --write.

```sh
python3 -B compliance/prepare_version.py "$VERSION" "$IOS_BUILD" --published "$PRIOR"
python3 -B compliance/prepare_version.py "$VERSION" "$IOS_BUILD" --published "$PRIOR" --write
git diff --check
git diff
```

Only package.json, android/app/build.gradle.kts, ios/project.yml and
server/data-format-released.json may differ. Keep the four changes in one commit.
The planner retains the published read and write levels. Plan a storage migration separately.
For the initial transition the published 1.0.2 source supersedes the 1.0.1 source record;
the planner and guard reject an older publication baseline or an iOS build at or below 26.
The planner also checks the iOS version and build in the verified prior source.
The 1.0.3 build 27 candidate stayed internal. Its successor must keep the 1.0.2
published record with the same read and write levels and advance beyond both
the internal version and build. Verify the [Apple Silicon feed](https://startupbot.ai/updates/macos/stable-arm64-mac.yml),
[Intel feed](https://startupbot.ai/updates/macos/stable-x64-mac.yml),
[desktop feed](https://startupbot.ai/updates/desktop.json) and
[App Store](https://apps.apple.com/app/id6846740770) before preparing the next version.
Use the verified 1.0.2 source `ad92bfaddae2f7cb7e1d94ad40b3d65be821fa81`.
If a different version has shipped, reconcile the baseline in a separate review first.

After committing, run the source guard from the trusted base and the proposed checkout,
the compliance suite, package version tests, data compatibility tests and normal CI.
Use one PR. Recheck the merged SHA before packaging. If main moved, recalculate the plan.
Do not mix in fixes, lockfiles, workflow edits, binaries or signing configuration.

The planner uses the exact manifest blobs from a clean, current origin/main.
CI reconstructs the version-only diff from its immutable base. A dependency
change already on main therefore needs no new version anchor. Offline callers
without a committed base still need the original review and versionAnchor.
Independent artifact decisions on main remain mandatory.
