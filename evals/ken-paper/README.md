# Six months of forward paper decisions

This private evaluation runs the StartupBot isolated Codex text driver and the Council protocol. It is separate from customer workspaces and live execution. Models receive only the experiment packet. Twin here means the owner-approved decision profile for this experiment. The harness does not have access to a personal Twin account or private history.

## US equities

Use Node 24, the repository dependencies and an authorized Codex login. Set KEN_FUND to a dedicated private directory outside Git. Place only approved, synthetic preferences for this mandate in owner.json. The owner sets the scope. Never put credentials in the profile. Commands below run from the repository root.

```sh
node --experimental-strip-types evals/ken-paper/seed.mjs
node --experimental-strip-types evals/ken-paper/us-run.mjs preview preview.json
node --experimental-strip-types evals/ken-paper/us-run.mjs research input.json
node --experimental-strip-types evals/ken-paper/us-run.mjs settle quotes.json
node --experimental-strip-types evals/ken-paper/us-run.mjs close closes.json
node --experimental-strip-types evals/ken-paper/report.mjs
node --experimental-strip-types --test evals/ken-paper/*.check.mjs
```

Seed once. Read the resulting mandate and independently validate all instruments, sector classifications, data rights and risk rules before starting. Keep the initial policy fixed across variants. A new mandate requires a separate directory. The optional preview is read-only with respect to all trading books. Every call other than the offline checks can use real data or subscription quota. The run uses public SEC company facts for the covered issuers and an external operator supplying the authorized Alpaca data. No API secrets are passed to the model.

The US window is December 21, 2026 through June 21, 2027. The experimental budget per market is USD 50,000. Eight alternatives compare Ken with or without the owner profile and independent Council, each under all-high and adaptive specialist routing. Independent directors share model lineage. They do not provide independent market data. Only strong-both represents the nominal market allocation. Alternatives and the benchmark never pool cash.

## Data contract

- Each session has an ISO day in New York. The operator checks the actual exchange calendar and clock before each step. The pilot also enforces its own fixed regular-session calendar. No retrospective orders.
- Preview accepts bars and optional news. Research requires day, marketOpen true, feed iex, adjustment all, bars, quotes, actions and optional news. Use the last 127 completed adjusted daily bars per ticker including SPY. Each record needs t, h, l, c and v. Quotes use Alpaca fields t, bp, ap, bs and as, with sizes in shares. News is at most 30 untrusted records with at in milliseconds, title up to 180 characters and an HTTPS url.
- Actions must cover the previous recorded session through the current session. Supply from, through, complete true and events. Each event has ticker, a unique id, ex date and detail. Use kind dividend with usd per share and pay, or kind split with new shares per old share in ratio. Stop for unmatched, late, ambiguous, fractional, unsupported or incomplete events. The first session has no prior positions.
- If a dividend and split have the same ticker and ex date, verify the declared per-share basis against the issuer's notice. Retain the notice with the private inputs. Set dividend `detail.basis` to `preSplit` for old shares or `postSplit` for new shares. Omit the field on other dates. Missing evidence or multiple same-day splits require reconciliation before proceeding. Never infer the basis from the order of the feed.
- After all eight decisions, fetch fresh common quotes again. Settle accepts day, marketOpen true, feed iex and quotes. All quotes must be newer than or equal to the last decision and within two minutes. Close with day, feed iex, adjustment raw and bars keyed by ticker with one raw t and c record each. Retain original sources outside Git. Never silently mark missed sessions as flat.
- Data errors pause the cycle. Do not delete locks from running processes, reuse old prices, reset journals or synthesize missing fills. An expired intraday decision cannot be settled. Check the last committed day before recovery.
- Report writes a private HTML dashboard, dated snapshots and CSV. Marking uses bid at execution, then raw closes for equities. Depth caps fills and a conservative five basis points is charged each side in addition to spread. The SPY control invests available cash at the observed depth, which can leave residual cash for later sessions. USD cash earns zero. Data from one exchange is not a consolidated tape. No guarantee of filling or intraday protection.
- The paper-candidates script emits time-limited suggestions for a separate simulated account only. It has no broker access. Never mirror an expired, unverified or previously submitted instruction. Check the actual paper account, available cash, quantities, existing orders, tradability, price and any broker restrictions separately. Do not use margin, transfer funds or use a real account.
- API-equivalent estimates use a fixed price table for comparison, including cache accounting. They are not subscription invoices. Compare drawdown, time invested, turnover, net performance and the passive control over common dates before attributing value to a mode.

## Business quality before timing

For the equity pilot, first run the following inside the equity profile. Only include the approved individual companies. The current ETF list is reference-only. Never forward an ETF through the company valuation path.

```sh
node --experimental-strip-types evals/ken-paper/underwrite.mjs COST MSFT GOOGL JPM XOM
```

Check each 8-K and 8-K/A since the latest periodic filing (including the filing date). All three reviewers receive the primary text and labeled exhibit excerpts. Missing documents, excess volume, or a missing event citation block purchases. Previously cached approvals without this check must be refreshed.

Repeat before research. SEC checks refresh a dossier after new filings or 28 days. A failed refresh blocks purchases. Reevaluate a material event independently before acting. An expired or incomplete analysis, negative review, missing issuer or an execution above the margin-adjusted limit blocks additional exposure. Price action alone is insufficient. A sale is still possible outside a hard drawdown halt. Issuer changes require evidence of legal succession. XOM uses the [successor registration](https://www.sec.gov/Archives/edgar/data/2115436/000119312526291990/d71068d8k12b.htm). Do not extrapolate that link to other corporate actions.

Default policy uses ten years where available and requires five consecutive annual reports for mature businesses. An issuer with a shorter verifiable public history needs inception evidence, founder and financing review and all available annual records. Unverified founder claims and insufficient inputs count against investment. This US GAAP evaluation is intentionally conservative. Unsupported disclosure regimes and missing data stay uninvested.

Optional style.json in the private profile supports style quality-value or custom with an additional focus, historyYears from 5 to 15, discountPct from 8 to 30 and marginPct from 20 to 80. Defaults are 10 years, 10 percent and 25 percent respectively. Set before the experiment. Start a new cohort for policy changes. A style cannot grant access, remove the evidence floor or override the capital controls.

Analysts receive selected primary-source excerpts and annual facts as filed. Inspect the linked filings when the automated review cannot resolve accounting differences. The cash-flow proxy does not distinguish maintenance from growth investment. The bank analysis examines provision and capital risk instead. The discounted scenarios use the smaller defensible owner-earnings estimates, capped by annual net income per diluted share and diluted EPS, five explicit annual growth assumptions and zero growth thereafter. This is an uncertain sensitivity calculation. Missing evidence is not a zero-valued company. The method draws on the [Berkshire owner manual](https://www.berkshirehathaway.com/owners.html) and [SEC guidance](https://www.sec.gov/answers/reada10k.htm). It is not a reproduction of anyone's investment process.

## Owner review and market stress

A separate high-effort Ken review asks whether the business could be owned for a decade, where impairment could be permanent, how management reinvests capital, and whether apparent fear reflects lasting substitution or financing pressure. See Berkshire's [1986 shareholder letter](https://www.berkshirehathaway.com/letters/1986.html) on owner earnings and [1996 letter](https://www.berkshirehathaway.com/letters/1996.html) on operating within one's competence.

The following thresholds are pilot assumptions. No claim is made that Berkshire uses them. A 20-session SPY decline of 10 percent advances the next review. An individual decline of at least 20 percent during that broad fall permits investigation outside the usual momentum rule. Only a researched liquid business passing both the owner assessment and pricing constraints may then qualify for a small starter position. The lower of downside scenario value and base value after the margin of safety is the maximum simulated entry. A critique requires a documented rebuttal or agreement, with the lower of the quantified earnings caps always binding. Insufficient evidence cannot be overruled. Missing facts, stale prices, excess spread, a frozen book or a split after the earnings basis block increases. No price drop causes an automatic purchase. The pilot has no loss guarantee or continuous stop protection.
