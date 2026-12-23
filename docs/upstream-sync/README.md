# Synchronizing the StartupBot fork

**Required first step** — follow [the commercial import and release policy](../../compliance/README.md). The v0.1.201 commands below document a historical import. A new import must use the last filtered parent and its own reviewed plan.

Prepare a new local worktree at the verified destination commit and fetch one approved upstream commit into a separate bare repository. For a release, match the original SHA to the tag's peeled commit. For an explicitly requested main snapshot, resolve main once, freeze the full commit ID and use [the main snapshot procedure](main-6a7f040fa2c626398be6cb426085b1830d1a05e2/review.md). Keep the original repository remote out of the product checkout. On the source remote set the push URL to `file:///dev/null`. Inspect the pinned license, notices, packaged dependencies, assets and embedded graphics before creating the exclusion policy. Each row of the policy identifies one original path and blob.

For v0.1.201 the approved commit is `3597bf62b61c40ea6adf7b5c9ced599ddf7118b3` and the initial destination was `266e2d5f8191201a0fbcf9990584305745316f25`. PR #327 then advanced the frozen destination to `3500479f095e3e87889b63f83e081c177daede59`. Both revisions have the same merge base. Git identified `676c29f63c400f79184ca131b00aad666eccf9cd` as their single common ancestor. See [vendor metadata](v0.1.201/vendor.json), the [original-source exclusion policy](../../scripts/upstream-sync/policy/v0.1.201.json), the [qualification report](../../scripts/upstream-sync/policy/qualification-v0.1.201.md) and [historical object audit](v0.1.201/history.json).

## Create a filtered vendor commit

Run in the product worktree. Supply the absolute path to the separate Git object store as `SOURCE_REPO`. The source store needs the original commit and its complete tree. The inventory additionally needs the previous original and their source trees for rename detection.

```sh
set -eu
release=v0.1.201
original=3597bf62b61c40ea6adf7b5c9ced599ddf7118b3
baseline=3500479f095e3e87889b63f83e081c177daede59
parent=676c29f63c400f79184ca131b00aad666eccf9cd
policy="scripts/upstream-sync/policy/$release.json"
python3 scripts/upstream-sync/vendor.py \
  --product . --source "$SOURCE_REPO" --release "$release" \
  --baseline "$baseline" --parent "$parent" --policy "$policy"
git rev-list -1 --parents vendor/openmausbot-oss
git merge-base --all "$baseline" vendor/openmausbot-oss
git -c rerere.enabled=true -c rerere.autoupdate=false -c merge.conflictStyle=diff3 \
  merge --no-ff --no-commit vendor/openmausbot-oss
```

The builder uses a temporary Git index. It compares the entire filtered tree to the declared original-minus-exclusions set, transfers objects reachable from that tree alone, and creates a single-parent commit with a reproducible identity and timestamp. The vendor commit records the policy digest. A repeat run with the same inputs must produce the same commit ID. The product merge preserves both parents. During a merge, `git ls-files --unmerged` lists the outstanding index stages. Re-running the vendor merge in an existing unresolved checkout discards the benefit of the saved work.

For a new approved import, the plan at `scripts/upstream-sync/policy/$release.json` must match the copy committed at the frozen destination. Capture standard output from `vendor.py` in a temporary file. On success, validate the JSON and save it as `docs/upstream-sync/$release/vendor.json` in the integration commit. Diagnostics go to standard error. Keep `previous_upstream_sha` for the original source comparison and `vendor_parent` for the filtered Git history. The receipt records a snapshot only. Run qualification against the actual integration commit.

## Preserve language names

After resolving conflicts and before creating the product merge commit, restore the script labels in the product checkout. Keep the vendor tree intact.

```sh
python3 -B scripts/l10n/chinese_names.py --write
git diff
pnpm i18n:verify
pnpm exec vitest run src/locales/registry.test.ts src/components/VoiceHearingSetting.test.ts server/host/first-hour.test.ts server/setup-suggestions.test.ts
```

Use 简体中文 and 繁體中文 as the native names. Use Simplified Chinese and Traditional Chinese for the corresponding English names. Keep `zh`, `zh-tw`, the platform mappings and regional aliases for saved choices and fallback. The command also restores the known English prompt lookups in first-hour setup, suggestions and quick actions when present. Check new language lists, `Intl.DisplayNames` calls and model prompts for regional labels. Prefer the shipping registry and `chineseScript` for Chinese script choices. Preserve genuine territory names in settings for billing, currency, time zones and service regions. Stage the reviewed changes along with the merge.

## Verify the result

From the product worktree run the inventory against an immutable product commit containing the vendor merge. Supply the full original-source object store, installed frozen workspace dependencies and Mergiraf 0.20.0. The runner reproduces structural merges and parsed TypeScript source comparisons, then binds the content-reviewed decision ledgers beside the manifest. Any open row or stale decision produces a failure status. The inventory CLI documents the per-path decision fingerprint and requires repository evidence for manual exceptions. Store the acceptance attestation in a subsequent evidence commit or outside the candidate so it can reference the exact tested SHA.

```sh
python3 scripts/upstream-sync/qualify.py \
  --manifest docs/upstream-sync/$release/vendor.json \
  --source-repo "$SOURCE_REPO" --candidate "$candidate" \
  --mergiraf "$MERGIRAF_0_20_0" --output "$evidence_dir/source-inventory.json"
python3 scripts/upstream-sync/migration_check.py --baseline "$baseline" --candidate "$candidate"
```

Use [the isolated differential harness](v0.1.201/reference/README.md) for its documented module contracts. Release qualification additionally requires the actual fixture server, renderer, packaging, device, upgrade, authorization and performance suites on the candidate revision. The local SQLite check covers the specified Worker SQL sequences.

## Follow the next approved release

1. Obtain the next explicitly approved tag and immutable original SHA. Refresh the destination and verify it contains the previously integrated vendor commit.
2. Use the **previous filtered vendor commit as the parent**. Review the previous policy against the entire new tree and update path/blob records for the new pin. Record the previous original SHA separately.
3. Run the builder with the new policy, then merge the new vendor tip into a worktree on the new frozen destination. Git uses the previously integrated vendor tip as its merge base.
4. For the inventory, use the previous filtered vendor as `--common` and previous raw upstream as `--upstream-base`. Revalidate every preserved contract affected by the new change.
5. Use a merge commit to land the approved PR. Existing published Enterprise history requires a separate decision about remediation. Keeping the raw original commit outside the new merge ancestry limits the newly introduced history.
