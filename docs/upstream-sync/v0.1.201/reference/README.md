# Reference contracts for v0.1.201

The comparison runs selected committed module blobs and original Vitest suites in separate temporary homes. Inputs cover pairing input, transport policy, compaction thresholds and model changes, SSE resume, atomic writes, and thread ownership. Each evidence file records source blob identities, host/runtime, assertion outcomes and raw timing samples. The Vitest 4.1.11 runner used an existing local dependency installation. Full frozen installation and application-level acceptance require separate qualification.

Run from the product worktree with a local Node executable and a dependency directory containing Vitest.

```sh
python3 scripts/upstream-sync/reference/compare.py \
  --reference . 52116a9baf08ea860f2a21fe0293842a27e608f8 \
  --compare . "$(git rev-parse HEAD)" --role integration-candidate \
  --dependencies ./node_modules --output /tmp/candidate-contracts.json
```

For the historical pre-sync comparison use commit `266e2d5f8191201a0fbcf9990584305745316f25` and `--role pre-sync-baseline`. For the focused development preview use the vendor SHA for both arguments and `--role module-preview --module-overlay .`. A comparison exits nonzero when a comparison-side assertion fails or an original suite reports failure.

- `baseline.json` compares the filtered vendor and pre-sync product. The original four suites passed 38 tests per side. Missing APIs identify source-level gaps. Separate native or server implementations may provide analogous behavior.
- `thread-lookup-preview.json` isolates the proposed lookup change and its four regression tests in the filtered vendor. It compares 50,000 warm indexed lookups on 10,000 synthetic tasks and 50,000 replay-frame insertions over seven samples with one warmup. The lookup fix corrects first-duplicate selection and newly shared thread ownership. Full Store conflict resolution and runtime acceptance remain pending.
- `store-collection.json` records the original Store suite's collection failure on the filtered vendor. Supplying an isolated single-ID avatar catalog made the suite runnable as a diagnostic. The product needs its own supported catalog.

## Original upstream scenarios on the integrated runtime

Run the upstream fixtures unchanged on both source trees, followed by the product's own copies on the candidate. The runner records individual assertion names, outcomes, fixture hashes and all discrepancies. A difference returns a failing exit status for inspection.

```sh
node scripts/upstream-sync/reference/application-smoke.mjs "$candidate" /tmp/original-suites.json --original-suites
```

At `8921a01e2`, 338 original assertions passed on the vendor snapshot and 327 passed on StartupBot. The eleven differences concern the desktop-owner identity, cloud branding and Saved Steps' independent readback of actions. All 343 assertions in the candidate versions of the same 18 suites passed. [Per-suite results, differences and reasons](original-suites-8921.json)

Use `--recovery-suites` in place of `--original-suites` for atomic writes, compaction, event reconnects, team memory, PDF viewing, spreadsheets and Skill imports. All 98 original assertions passed on the vendor and 97 passed on the candidate at `2efb145b2`. The one difference is the team-memory source field that StartupBot withholds from search results. All 98 candidate assertions passed. [Recovery and document results](recovery-suites-2efb.json)

Use `--engine-suites` for Grok ACP sessions, Claude context usage, Pi persistence and process recovery, local model routing, parallel tools, lazy MCP loading, routine script permissions and webhook filtering. At `a49bdf0b1`, the vendor and candidate produced matching outcomes for all 107 original assertions across these 13 suites. [Engine and automation results](engines-a49.json)

## StartupBot preservation

With frozen workspace dependencies installed, run the seven preservation groups against an immutable candidate. The runner archives the commit and gives each group a fresh home and workspace. Outputs include each test log, Vitest assertion results and group totals. The bilingual HTTP fixture uses the running server's supported API.

```sh
python3 scripts/upstream-sync/reference/preservation.py "$candidate" /tmp/startupbot-preservation-results
python3 scripts/upstream-sync/reference/claude-grace.py --candidate "$candidate" --output /tmp/startupbot-claude-grace.json
```

## Community templates

A default installation can export a scrubbed template folder and use the independently configured personal-repository flow. The community catalog and managed publication require an operator-selected GitHub repository in `STARTUPBOT_TEAM_CATALOG=owner/repository@<40-character-commit>`. Catalog reads use the pinned commit. The manual upload opens that repository's `main/teams` folder. Managed submission also requires a configured StartupBot-authorized admin service accepting `/api/cloud/community/submissions` and returning links into that same repository. The unconfigured path sends zero submission requests.
