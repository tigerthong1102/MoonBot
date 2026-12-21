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

### Decision history for both private portfolios

Open Status from either dashboard. This page reads all journal days and separates each comparison arm, the passive benchmark and Alpaca Paper confirmation. Each new target requires an explanation for every symbol, including omitted holdings that would be sold. The dated research and book files are the evidence. A simulated fill alone never confirms a broker fill.

On a Mac with the private KEN_FUND selected, run `node --experimental-strip-types evals/ken-paper/status-local.mjs`. The temporary viewer serves one local profile only. Stop it with Control-C. Private notes stay in owner-status.json. Only the current guidance and constraints go into the next fresh round, consistently for all arms. A new instruction replaces earlier guidance prospectively. Pausing or blocking a symbol limits new purchases at settlement. It never cancels existing orders or exits positions. Newly relaxed constraints wait until a fresh round. Review the reference and the revision before saving. Historic decisions and fills are never rewritten by these actions.

After a demo receipt is reconciled, save `paper-YYYY-MM-DD.json` in the corresponding private portfolio with an orders array. Each item uses client_order_id, symbol (including /USD for crypto), side, status, filled_qty and filled_avg_price. Omit broker credentials and account identifiers. Rebuild reports to reflect the receipt. If it is missing or inconsistent, report the discrepancy separately. Neither Status nor its viewer places orders.
