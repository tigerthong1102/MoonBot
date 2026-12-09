# Standalone draft restore rehearsal

Run `pnpm exec vitest run scripts/testing/mobile-restore-rehearsal.test.mjs`. This test creates two disposable SQLite backups and serves each on loopback using a synthetic issuer and provider. It takes no database path or credentials. There is no production restore command.

The source fixture erases one account’s history and removes local sessions after backup. The issuer remains valid. On the unmodified backup the deleted turn returns, a previously valid bearer works again, and an old scoped draft reaches the synthetic provider.

On the second copy, with no gateway serving that file, the test invalidates only the derived thread-instance rows in one transaction. It injects an interruption, reopens the file and compares every table with the original. After successful invalidation it verifies that every other table is unchanged, including wallet allocations and a pending personal review. An authenticated read mints a fresh random identity per thread. Old scoped sends fail before and after that read without changing the ledger or contacting the provider. Newly authored text can be sent after another reopen. Never relabel saved text with the new identity.

## Release remains blocked

The final assertions deliberately demonstrate unresolved risks. A restored local session still works while its issuer accepts it. A stale erase confirmation still matches the restored numeric generation and can delete newer turns. Incrementing a restored counter alone can collide with values issued after the snapshot. Legacy sends do not check thread instances. This experiment neither purges device drafts nor recovers missing transactions.

A real restore needs an independently maintained revocation and history boundary outside the restored snapshot, including deleted data, local sessions, device drafts, erase confirmations and older clients. Preserve accounting evidence and plan for pending reviews that lose access to their original session. Never infer zero cost from a missing receipt.

Keep ingress closed. Verify externally that all old processes, queued requests, streams and background reviews have drained. Empty writer tables cannot prove this. Use a consistent backup and account for every later write. After new financial writes, preserve the current ledger and repair forward. Do not use this test as a migration or a release gate by itself.

## Protected single-owner pilot

The negative controls above deliberately construct Ledger directly. The pilot CLI now
uses a protected live database for the entire process, including scheduler, webhook,
history and wallet writes. The disposable export is never imported. This is a new
pilot storage contract, not an in-place migration. See apps/ai-pilot/README.md.

Run both `scripts/testing/mobile-restore-rehearsal.test.mjs` and `scripts/testing/mobile-restore-process.test.mjs` on
POSIX. The protected case compares every table, rejects duplicate reservation after
reopen and checks revoked access via HTTP. Subprocess tests exercise exclusive
ownership, SIGTERM, SIGKILL, SQLite WAL recovery and rejection of an older export.
They do not prove fencing of legacy binaries, external provider settlement, physical
storage independence, disaster recovery after loss of the authority or issuer rollback.
