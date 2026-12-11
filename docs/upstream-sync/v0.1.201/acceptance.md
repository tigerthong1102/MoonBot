# StartupBot integration qualification

StartupBot v1.x integrates the filtered OpenMausBot v0.1.201 vendor snapshot. Each evidence record identifies the commit, runtime or artifact it inspected. The pull request remains under qualification until its final commit passes the required checks and reviews. [PR #375](https://github.com/tigerthong1102/MoonBot/pull/375)

| Area | Reproducible evidence and scope |
| --- | --- |
| Git and licensing | [Frozen refs and vendor manifest](vendor.json), [original exclusions](../../../scripts/upstream-sync/policy/v0.1.201.json), [historical object audit](history.json), [license and SDK qualification](../../../scripts/upstream-sync/policy/qualification-v0.1.201.md) |
| Source accounting | [Inventory with original paths, renames, categories and evidence](source-inventory.json.gz). Its embedded candidate SHA identifies the measured tree. [Reproduction and next synchronization](../README.md) |
| Reference comparison | [54 reference suites, candidate assertions and expected differences](reference/qualification-checkpoint.json), [actual HTTP and renderer fixtures](reference/application-results.md), [three complete Chromium workflows and desktop/mobile layouts](reference/adjacent-provider-journeys.json) |
| AI Twin, Inbox and billing | [Preservation group results](reference/qualification-checkpoint.json) and [test definitions](reference/feature-preservation.json). The bilingual lesson fixture exercises the real API, with SQLite capacity checks through 10,000. Inbox, Worker and wallet cases use synthetic identities and ledgers. |
| Zalo and Vietnamese workflows | [Zalo fixture and preservation results](reference/qualification-checkpoint.json), [Vietnamese workflows and financial document fixtures](reference/vietnamese-2efb.json). Pilot restrictions apply. These runs use synthetic data and do not establish live messaging or live MISA write acceptance. |
| Mobile and desktop | [Simulator, emulator and physical iPhone evidence](reference/packaged-navigation.json), [platform jobs and artifact digests](reference/hosted-packages.json). The Windows upgrade used the original baseline installer and preserved the test profile through two candidate launches. |
| Runtime dependencies | [Production audit](reference/dependency-audit.json), [lockfile SBOM](pnpm.cdx.json), [separately supplied provider SDKs](reference/provider-package-qualification.json). Commercial routes that require operator configuration remain subject to those conditions. |
| Performance | [Startup, streaming, cancellation and CPU samples](reference/application-results.md), [attachment streaming](reference/attachments-633.json), [resource and routine measurements](reference/resources-a49.json). Scripted provider timings cover local application overhead. |
| Upgrade and recovery | [Workspace recovery, supported rollback and staged Team Files](recovery.md), [real server data-format round trip](reference/data-format-roundtrip.json), [backup and migration exercises](reference/backup-and-migrations.json). A legacy SSH connection that lacks authenticated pairing must be set up again. |

## Candidate behavior at `9311c48da`

The inventory accounts for all 6,903 changes relative to the pinned upstream baseline. StartupBot imported 4,823 unchanged and adapted 1,737. Another 40 were equivalent and 183 retained a stronger StartupBot contract. Licensing accounted for 113 exclusions and unavailable infrastructure for seven. No original upstream delta remains unclassified or technically blocked. The inventory includes path-level evidence and distinguishes original deltas from exclusions in the entire vendor tree. [Source inventory](source-inventory.json.gz)

Across 54 suites, the original reference passed 695/695. The same assertions passed 675/695 on StartupBot. The 20 differing assertions matched the previously recorded differences. The corresponding StartupBot suites passed 700/700, and the seven preservation groups passed 703/703. On the Claude Agent SDK driver, removing deadline renewal caused both #327 tests to fail. Restoring it made both pass. [Exact-commit contracts, migration, preservation and mutation results](reference/qualification-checkpoint.json)

Restart tests on Linux and macOS exercise interrupted work-bot handoffs, outstanding checker assignments and independent work sharing the checker thread. Old receipts, queued descendants, durable notices and restart after a partial recovery have dedicated fixtures. A recovered check cannot consume a second model turn after reporting completion. [Restart regression and focused results](https://github.com/tigerthong1102/MoonBot/pull/375#issuecomment-7619596528)

A native macOS arm64 package of `fa42081bc` exported a bot with a skill and returned a ZIP containing the expected manifest and skill text. The full iPhone simulator suite at that revision passed all 72 cases, including PDF import and focused-composer navigation. An unsigned iPhoneOS arm64 Release archive at `ebf7e0189` retained the bundle identifier `ai.startupbot.ios` and version 1.0.0 build 17. The archive qualified the device build and embedded configuration. Physical installation evidence is recorded separately. [Template fix](https://github.com/tigerthong1102/MoonBot/pull/375#issuecomment-7620705093)

At `9311c48da`, fixture tests required a fetched vault login to match the selected account and the actual password-field URL. The provider's current URL rules also constrained subsequent navigation. All 159 focused and isolated tests passed. [Vault review resolution](https://github.com/tigerthong1102/MoonBot/pull/375#issuecomment-7621175580)

## Distribution and external acceptance

Production signing, notarization, store distribution, payment activation, and any live third-party account tests require the applicable credentials and separate authorization. Android hardware, production MISA writes and live external model costs have no final-build acceptance in these records. Preserve customer data and current revocations when choosing a recovery point. Review the [operator-supplied SDK conditions](reference/provider-package-qualification.json) before enabling those integrations commercially.
