# Synthetic local storage benchmark

`storage-benchmark.mjs` is a disposable local SQLite/FTS5 experiment, not the
Twin's persistence implementation. It creates synthetic data for 80, 500,
1,000, 5,000 and 10,000 lessons in a private temporary directory and removes
the fixtures after the run. It records single-process warm-cache exact and FTS
latency, a small owner-filter check, file size and RSS snapshots. FTS is reported
as unavailable when the local SQLite build lacks it. It does not establish
semantic relevance, migration safety, account isolation in the product, device
performance, cloud capacity, per-user memory or operating cost.

```sh
node evals/unified-memory/storage-benchmark.mjs
pnpm exec vitest run scripts/testing/twin-storage-benchmark.test.mjs
```
