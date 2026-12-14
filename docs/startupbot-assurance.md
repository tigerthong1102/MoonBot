# StartupBot verification and recovery

```text
push hook (changed lint, catalogs and guards)
    -> PR merge ref -> preflight -> selected jobs -> CI
                    -> native scope -> catalogs + Android + iOS -> Native compatibility
    -> current-base PR merge -> main push [active | replaceable pending]
                                  |-> integrated Linux + Windows and selected smokes
                                  |-> freshness report every six hours or on demand
independent nightly -> full CI, separate native run (compare SHAs)
rc/<40-hex-sha> -> manual full CI + manual native at the same SHA
                -> signed evidence and release bytes -> offline verifier with live Actions reads
                -> separate founder decision
```

## Failure containment

An account change can leave a pending charge under the old owner. A subsequent docs merge can hide the missing test if it inherits a scoped green. Run the commercial wrapper recursively, test concurrent reconciliation under separate identities and require a completed ancestor with the expected jobs. This protects the surviving tree. A reverted schema still needs an upgrade check from each supported persisted version. Never infer upgrade safety from a clean install.

A pending workflow may be replaced before it starts. An active workflow may be waiting for runners. GitHub orders concurrency by arrival at the group and does not promise commit order. Recheck the actual tip. PR close uses only the PR group. Scheduled runs, manual branches, merge groups and historical attempts have distinct groups. Re-running failed jobs alone cannot provide a complete single-attempt matrix. A draft gate fails until ready or explicitly expanded.

Every selected CI job contributes to CI. Only the disabled deployment is outside. The separate Native compatibility check permits skips for a verified docs-only PR. Unknown changes run native tests. Broad PR testing covers sensitive paths on top of the existing import graph and job reach. New dependencies require tests of both producer and consumer. A graph cannot infer every dynamic import or runtime API. Native and desktop schedules can land on different commits. Neither qualifies a release.

Run `node scripts/ci-discovery.mjs` from a frozen install to list tracked JavaScript and TypeScript test lanes. This compares root Vitest discovery and special package assignments. An assignment is not execution evidence. Review custom names, Python, Swift targets, Gradle source sets, Rust features, test.skip, conditional browser suites, package scripts and path filters separately. Keep the 12 existing flake entries under owner review. Remove an entry once the underlying race has a reproducer, a fix and clean first attempts on affected hosts. Investigate all new failures. Never retry a failed assertion as infrastructure. Require retry summaries and inspect skipped tests before signing evidence.

## Founder settings proposed for main

After verifying both check names on a current non-draft PR, target refs/heads/main with an active ruleset. Require a PR with zero mandatory human approvals, strict up-to-date status checks from GitHub Actions named CI and Native compatibility, resolution of conversations, block deletions and non-fast-forwards. No normal bypass list. Keep owner access to edit the rule for documented recovery. Check plan and permissions before applying. Until then, serialize merges manually, refresh the base, require both checks on the current PR integration and inspect the review and security results again. Never merge on a green old SHA. A workflow change itself needs owner inspection because a PR can edit its own checks. No merge queue assumed.

## Freshness

Run `node scripts/ci-freshness.mjs` with authenticated gh from a full checkout after fetching main. The monitor samples 100 recent main runs and 100 scheduled runs and tries up to 12 successful candidates per category. A missing candidate or inaccessible history is unknown. The integrated clock warns at 12 hours and fails at 24. Daily full and nightly clocks warn at 36 and fail at 48 hours to allow for queue delays. A new failure or a missing current SHA still needs investigation inside those windows. Review at merge time if the schedule is delayed. The monitor itself depends on Actions and cannot report its own outage.

1. Check the last failed job and attempt, runner assignment, first step, and time spent waiting versus executing. Separate a transport interruption before setup from an assertion, integrity or certificate failure.
2. Pause routine runtime merges at escalation or on a serious failure. Keep developing on branches. Fix the cause through a reviewed PR. For a verified infrastructure outage restore capacity before starting a replacement. Preserve failed-run logs. Never replay every obsolete push.
3. Dispatch CI on current main and independently dispatch StartupBot Vietnamese. Verify actual head, attempt, every expected shard, smoke and native job. If main moved, compare ancestry and changes and restore a current checkpoint. Resume merges only after recovery. The monitor is an operational hold, not an administrator rule.
4. Roll back a bad policy via a revert PR and confirm checks and fresh full coverage. Leave publishing disabled throughout.

## Release evidence contract

Use an independently trusted copy of the verifier. Pin a reviewed integrated commit on rc/<sha> with no subsequent edits. Dispatch ci.yml and startupbot-vietnamese.yml there. Require successful first attempts within seven days. If infrastructure fails, preserve diagnostics and dispatch a new clean run after remediation. Review all attempts including earlier failures. Internal package runs are useful for debugging. Their unsigned archives do not authorize distribution.

Run `node scripts/startupbot-rc.mjs SHA DIRECTORY TRUSTED_PUBLIC_KEY.pem` from the trusted checkout with read-only gh access. Never load a key from the candidate. The external evidence reviewer signs the exact bytes of candidate.json with an independently held Ed25519 key, providing raw candidate.sig. The signer attests that the reports are genuine, cover this SHA and the actual delivered files and include the full relevant test matrix. No private key belongs in CI.

The manifest has exactly these keys.

| Key | Value |
| --- | --- |
| repository | tigerthong1102/MoonBot |
| sha | Full lowercase commit ID |
| runs | Object containing numeric ci and native run IDs |
| controls | Each name exported by controls maps to a result of PASS and lowercase SHA-256 digest of NAME.evidence |
| artifacts | Each name exported by platforms maps to sha, digest of NAME.artifact and provenance hash of NAME.provenance |

Use nonempty files. Each provenance JSON contains repository, sha, platform, digest, identity StartupBot, builder and buildId. The outer signature binds their hashes. Validate the original build attestations, code signatures, notarization, store identity, update URL, rollback, dependency licenses and security review before signing. The tool checks integrity and identity fields. It cannot judge report contents, detect a dishonest signer or replace platform signature checks. Extend the reviewed matrix before adding Intel Mac, Windows ARM64, more Linux distributions or another advertised surface. Required scope currently includes payOS. An excluded feature needs reviewed policy and product changes.

Require physical iOS and Android journeys, real sandbox billing and a separately approved bounded provider trial, shared-budget enforcement across chat, agents, memory, automation, scheduled tasks and device handoff, tenant revocation and deletion, and human assessment of Ken and OPC outputs. Include every advertised provider mode. Fixtures and a successful Docker workflow never satisfy these controls. No emergency exception. No command in this procedure publishes.

Before merging, run `node scripts/ci-pr-verdict.mjs NUMBER` with read-only gh access from this trusted checkout. It requires an up-to-date main base, explicit successful preflight and summaries, complete attempts and unchanged tips. It never merges. Boat runs are intentionally unrecognized until their Linux sublane evidence is independently verifiable. Use strict server rules and an expected head SHA for the final merge to close the remaining race.
