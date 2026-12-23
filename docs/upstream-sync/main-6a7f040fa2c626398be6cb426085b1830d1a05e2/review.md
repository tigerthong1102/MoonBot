# Main snapshot review for 6a7f040f

This is a proposal for a source import. It contains metadata and tooling only.
Independent policy review must finish before the import. No application, vendor
commit, deployment, provider access or commercial distribution is approved here.

## Exact selection

[Selection](selection.json) binds the previous original, previous filtered parent,
destination, source tree, expected filtered commit and both plan digests.
[Inventory](inventory.tsv) records both sides of each move, copy origins, modes
and blob IDs for all 3,422 paths in 3,420 change records over 663 commits.
The prior vendor tree equals the previous original minus its 1,014 exclusions.

* 2,129 upstream deltas have no product drift against the previous vendor.
* 1,140 require reconciliation, including changes as small as modification notices.
  These are not Git conflict counts.
* 11 have the same final Git entry on both sides, including any matching deletions.
* 142 changed paths are excluded. The full plan excludes 1,148 of 12,404 paths.
  It retains the earlier 1,014 path exclusions and adds 134. Three earlier
  vendor files with unchanged upstream content are now excluded by artwork
  policy. Keep the local versions of carved-bodies.ts, diwali.ts and halloween.ts
  when the vendor deletion meets the product edits. The destination already has
  different content at 29 excluded paths. No matching excluded blob is needed.

The trusted watch returned 183 findings before this proposal, including multiple
findings on the same files. The proposed reviews bind 26 exact input versions.
The main branch has no approved import at this stage. The current StartupBot product reviews remain authoritative.
Only the pinned source plan and its exact intermediate vendor commit may use
the 26 source reviews. Review reconciled product files separately under the
[policy](../../../compliance/README.md), including any notice replacements.
The product tip cannot use the vendor approvals.

## Rights and source boundaries

* The [pinned terms](https://github.com/milind-soni/OpenMausBot/blob/6a7f040fa2c626398be6cb426085b1830d1a05e2/LICENSING.md)
  and Apache license are unchanged since the prior audit. NOTICE, README.md,
  CLA.md and the separately licensed Enterprise document now identify Supamaus
  Software Private Limited. The contributor and Enterprise contacts changed.
  README.md adds a sponsor and embedded SDK information. Preserve the new and
  existing notices, product credits and modification labels. Reconcile the
  desktop and mobile notice copies together with their pins before release.
* The plan omits all eleven Enterprise paths. The history records new restricted
  IDs and additional token fingerprints without carrying source text. It keeps
  the old deny sets. No rewrite of earlier public objects is implied. Preserve
  the OSS tenant limit, sign-in authority, revocation and adapter absence tests.
* Omit sponsor images, mascot shapes, installer artwork, screenshots and inputs
  of unresolved provenance. Original marks in documentation are attribution,
  not a grant to display them in StartupBot. No new product assets are supplied.
* The embedded TypeScript SDK includes a byte-identical Apache license. Keep
  publication disabled. Preserve the independently configured provider SDK
  installation boundary. Read the Windows browser patch as source only. The
  candidate daemon readiness change requires platform smoke testing and
  independent binary verification. Keep remote logos subject to local privacy
  controls. Do not adopt the upstream remote-icon default unconditionally.
* The NUL in the memory test is an invalid-path fixture. The mono Opus clip
  is identified as synthetic in the pinned Telegram verification document.
  Keep the clip out of shipped packages.

## Dependency evidence

[Archive receipts](archives.json) record the eight new npm resolutions,
the newly direct development dependency on MCP SDK 1.32.2 and all three
pinned Swift dependencies. The nine npm tarballs matched lock SHA-512,
package name and version. The Swift archives were fetched by full revision.
Only metadata and hashes are included. Neither archive inspection nor dependency
selection qualifies a packaged binary.

* The MIT Winkfold archive explicitly covers its bundled artwork. Retain the
  package LICENSE and NOTICE. Check attribution again in the generated bundle.
* The Telegram voice decoder reaches codec-parser 2.5.0 through ogg-opus-decoder
  1.7.5. It declares LGPL-3.0-or-later. The proposed source review covers the
  manifests, not a linked decoder. Quarantine that runtime dependency pending
  separate source and linking review. The two decoder packages, common helper
  and Opus ML archive lack standalone license files. Verify the corresponding
  source and embedded WebAssembly notices before inclusion. Do not bundle an
  unresolved decoder. Preserve text messaging independently.
* Pointer adds Argmax 1.1.1 and FluidAudio 0.18.6 with Swift Argument Parser
  1.8.2 in the resolution. Argmax LICENSE and NOTICES match the proposed
  WhisperKit notices. FluidAudio LICENSE also matches. Preserve fastcluster
  BSD and Swift notices. Test the actual linked targets and helper identity.
  Model weights remain outside the snapshot. Review the separate downloads,
  tokenizer notices and NVIDIA attribution before enabling model downloads.
* The upstream Cua dependency is 0.63.3. Keep StartupBot 0.84.0 and its SDK
  evidence. Re-test the changed Linux integration, launch and restart logic.
  Retain the product protection against automatic provider charges when
  reconciling the removed image daily cap. Keep release jobs inert.

## Claude acceptance target

The pinned commit descends from 9f45fd9d8263a1b08e0166172ff127f6a2b41f54.
Both Claude 5.6 IDs are present upstream and absent from the frozen product
catalog. Check [Anthropic model IDs](https://platform.claude.com/docs/en/models/overview)
and [pricing](https://platform.claude.com/docs/en/about-claude/pricing).
Exercise the picker, update hint below CLI 2.1.354, supported versions, account
denial, cached discovery, wrong-model reporting and preserved saved defaults.
A CLI version or catalog entry does not prove a provider entitlement. Keep the
StartupBot manifest origin, Claude renewed-steer regressions and billing controls.

## Reproduce the review

Use a separate bare store with pushes disabled. Capture the branch tip once
when preparing a new proposal and then use that fixed SHA in every command.
For this proposal the original and filtered parents are fixed below. Review
all files on the proposed branch. Use the guard from the trusted base.

```sh
base=9485554902b7f4e6149c166b19ec32764e3978d7
pin=6a7f040fa2c626398be6cb426085b1830d1a05e2
previous=3597bf62b61c40ea6adf7b5c9ced599ddf7118b3
parent=52116a9baf08ea860f2a21fe0293842a27e608f8
release=main-$pin
plan=scripts/upstream-sync/policy/$release.json
tmp=$(mktemp -d)
source_store="$tmp/source.git"
git init --bare "$source_store"
git -C "$source_store" remote add origin https://github.com/milind-soni/OpenMausBot.git
git -C "$source_store" remote set-url --push origin file:///dev/null
git -C "$source_store" fetch --no-tags origin "${pin}:refs/heads/incoming" "$previous"
git -C "$source_store" merge-base --is-ancestor "$previous" "$pin"
git merge-base --is-ancestor "$parent" "$base"
git archive "$base" compliance scripts/upstream-sync/policy | tar -xf - -C "$tmp"
git -C "$source_store" diff -l20000 -M -C --find-copies-harder --name-status "$previous" "$pin" >"$tmp/changes"
python3 -B "$tmp/compliance/guard.py" watch --repo "$source_store" --head "$pin"
```

The trusted watch is expected to block. Preserve its output. In a separate
read-only check, compare the prediction to selection.json and the policy.
The prediction hashes Git metadata without transferring objects or moving refs.

```sh
python3 -B scripts/upstream-sync/snapshot.py --source "$source_store" \
  --plan "$plan" --parent "$parent" --release "$release"
python3 -B -m unittest discover -s scripts/upstream-sync
python3 -B -m unittest discover -s compliance
```

Only after independent review and merge of the policy PR, refresh the destination
and follow the [import procedure](../../../compliance/README.md) from that
trusted revision. Keep this exact original, label, plan and parent. Stop if
the destination vendor ancestry changed. Qualify the actual merge and record
the integration result separately. For the next sync use the verified, integrated
vendor commit as parent and its original as the comparison base.
