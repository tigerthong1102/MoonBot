# Crypto paper control

Use a different private KEN_FUND from equities and the same eight-arm protocol. This evaluation uses USD spot markets, no live account or crypto keys. Place only approved synthetic owner preferences in owner.json and the public Coinbase Exchange products array in catalog.json before a single setup.

```sh
node --experimental-strip-types evals/ken-paper/crypto-seed.mjs
node --experimental-strip-types evals/ken-paper/crypto-run.mjs
node --experimental-strip-types evals/ken-paper/report.mjs
node --experimental-strip-types --test evals/ken-paper/*.check.mjs
```

Review the selected mandate before the first session. Use December 19, 2026 through June 19, 2027 in UTC. Run within the chosen UTC hour each following day. Check every session in sequence. Never backfill missing trades. Stop on expired research, invalid or missing bars or stale books. Confirm a process has actually exited before recovering a lock. Inputs include 181 completed daily candles and public headlines. Treat headlines as unverified signals. A failed source is recorded separately from an empty feed.

The stock and crypto profiles use separate journals. All alternative crypto portfolios share one market observation per day and a common post-decision depth snapshot for each instrument. Quotes are sequential across instruments. The independent BTC control and alternatives use counterfactual liquidity. Only one portfolio may be compared with actual paper-broker fills. See the equity README for safety and cost accounting. A 40 basis point fee per direction is a simulation assumption, plus five basis points of impact and observed depth. The simulation does not guarantee protection between daily checks or fills on a different venue. Forward results must be compared against invested exposure, cash, drawdown and observed costs.

Source contracts are documented by Coinbase for [candles](https://docs.cdp.coinbase.com/exchange/reference/exchangerestapi_getproductcandles) and the [order book](https://docs.cdp.coinbase.com/exchange/reference/exchangerestapi_getproductbook).
