# Ken paper comparison on the development Mac

This directory versions the source changes for the local six-month experiment alongside the Ken application changes. It is an overlay for an existing research workspace. It is excluded from application startup. It does not install a service or supply accounts, portfolio state, personal lessons, credentials or market data.

## Boundaries

- Adaptive-6M compares the original strategy against an independent simulation. A repeated eligible hold can trigger a full review directly. A durable claim limits repeated work after interruption. Neither the trigger nor a prior vote is a mandate to trade.
- Briefing-6M reads the journals. A blocked request is not a decision. Missing or unpriced receipts stay visible. An exact baseline is required for each period. Snapshot prices never settle a missing daily session.
- Recovery-6M tracks separate hypothetical portfolios and their benchmarks. The overlay does not modify the pinned paper broker or authorize live orders.

## Reproducing the checks

Run `pnpm exec vitest run scripts/testing/ken-paper.test.mjs` from a normal checkout for the portable CI checks. The runner selects synthetic cases from each of the seven suites, loads the public helpers, and blocks calls to the broker. It fails if an expected case disappears. The full replay below also needs the private archive and must be verified separately after changes to the comparison.

Use a private, disposable copy of the existing experiment, with its original module layout, the pinned Paper-6M-runtime-806269f174, the unmodified helper modules, the two seed directories and Node 24. Copy only the module files shown here to matching relative paths. Keep active journals, account data and service files outside the checkout. Do not run listeners in a test copy.

The offline suites require an archived snapshot. Use a private directory outside Git. Include these files from the same fixture generation before running the tests.

- The US and crypto seed directories and the archived Intraday/crypto/paper-proof.json receipt.
- The Adaptive-6M/proof/us and Adaptive-6M/proof/crypto packets and their evidence.
- The Recovery-6M snapshots for us, crypto, mixed and tokens, including handover, research, meter and ledger fixtures where present.

Do not create empty files to replace missing receipts. A missing snapshot means this local experiment has not been verified. No provider credentials are required for these tests.

From the pinned runtime in that isolated copy, set KEN_FUND and U to the absolute US fixture path and C to the crypto fixture path. Run this with a shell supporting brace expansion.

```sh
export U="$(cd ../US-Equities-6M-2026-12 && pwd)"
export C="$(cd ../Crypto-USD-6M-2026-12 && pwd)"
export KEN_FUND="$U"
node --experimental-strip-types --test --test-concurrency=1 \
  monitor/{test,paper.test}.mjs \
  ../Adaptive-6M/{test,opportunity.test,continuity.test}.mjs \
  ../Recovery-6M/{freshness.test,test,cross.test}.mjs \
  ../Briefing-6M/{cadence.test,brief.test}.mjs
```

The offline checks establish behavior on fixtures. Historical measurements require separate receipts from the same market, strategy, time window and starting portfolio. Matching a board vote does not establish a financial benefit from consulting the board.
