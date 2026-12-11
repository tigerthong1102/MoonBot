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

## Distribution and external acceptance

Production signing, notarization, store distribution, payment activation, and any live third-party account tests require the applicable credentials and separate authorization. Android hardware, production MISA writes and live external model costs have no final-build acceptance in these records. Preserve customer data and current revocations when choosing a recovery point. Review the [operator-supplied SDK conditions](reference/provider-package-qualification.json) before enabling those integrations commercially.
