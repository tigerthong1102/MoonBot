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
