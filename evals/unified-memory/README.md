# Semantic recall evaluation scaffold

`cases.json` contains 96 separately authored synthetic question pairs (48 development and 48 held-out), version 2. There are positive paraphrases and negatives involving actions, conditions, subjects, status, quantity, scope, and negation; the held-out set includes Vietnamese and cross-language questions. Cases have one saved question each. Each outcome says whether that saved answer may be reused for the query. The wording is fictional and contains no customer data. These labels are design judgments, not validated user outcomes. Some development ideas overlap examples in the production prompt; do not treat development as independent model assessment.

The held-out cases are separate from development but publicly readable here. This is a regression split, not a secret blind test. No model should be tuned against held-out labels; any credible generalization result needs a larger independently authored blind corpus and manual label review. This scaffold has **96, not 200, distinct cases** and is not evidence that the requested 200-case benchmark is complete.

An independent code-review agent reviewed version 2 for ambiguity and overlap; seven pairs were reworded in response. A pair does not include a concrete policy answer, so even a plausible semantic label is not proof that the same answer is correct under every business policy. An additional domain reviewer and answer-grounded dataset are needed before treating these labels as gold.

`context-cases.json` is a separate preliminary set of 260 hand-authored synthetic cases, with 133 development and 127 held-out. Each records a fictional scenario, the saved question and synthetic answer, a new query, and a rationale for the proposed label. The answer is a test fixture, not a real owner's approval. A domain reviewer has not validated the labels. Related intents recur across the two public corpora, so the held-out set is not blind. Do not combine its 260 cases with the 96 question-only cases as if all 356 had the same evidence quality. The answer-grounded set has 204 additional cases beyond the original 56. The preceding 32 additions received independent label review; all labels remain synthetic judgments rather than domain-validated outcomes. Three development rows cover two scenarios: answer-dependent one-versus-two order cancellation in word and digit variants, and equivalent number notation for a delivery fee. The cancellation variants are not independent scenarios, and the row count does not establish the number of independent cases. They do not establish model performance. The current digit prefilter can reject the two digit-containing examples even when the supplied synthetic answer supports reuse. The current grounded development split has 54 match and 79 none; held-out has 48 match and 79 none. A constant `none` predictor would score 158/260 overall without retrieving anything. The additions were selected partly to increase matches and language coverage; many are short direct paraphrases, so the class balance is artificial and the corpus is not representative of production or a substitute for adversarial evaluation. The saved questions remain predominantly English in development and Vietnamese in held-out despite additions in both languages, so split and language remain confounded; report per-language and per-class performance and do not treat this public split as independent generalization evidence.

```sh
node --experimental-strip-types evals/unified-memory/report.ts
node --experimental-strip-types evals/unified-memory/report.ts --context
pnpm exec vitest run --config evals/vitest.config.ts evals/unified-memory
pnpm exec tsc -p evals/tsconfig.json --noEmit
```

An isolated adapter executes the actual `createAiTwinPreview().recall` with a fixed in-process fake writer and synthetic lessons, whose writer contains no network or credential operations. This is an in-process fixture, not an OS-enforced network sandbox. It supports explicit `same`, `none`, and `error` fake modes; these are deliberately scripted responses, not semantic predictions. The recall number/negation prefilters and verification still execute. Output is a corpus-bound envelope with the commit, dirty status, selected source and adapter hashes, call count, zero fake cost, timestamp, and a `deterministic-fake` provenance declaration. It never passes the fixture answer or context to the provider. Run it only against these fictional corpus files, redirecting output to a temporary path if needed:

```sh
node --experimental-strip-types evals/unified-memory/fake-recall-run.ts --context --fake=same > /tmp/twin-fake.json
node --experimental-strip-types evals/unified-memory/report.ts --context /tmp/twin-fake.json
```

The report identifies such an envelope as `DECLARED_SYNTHETIC_FAKE_NOT_MODEL`. This label is self-declared, not a provenance attestation. Hashes cover the preview, redactor, adapter and runner files only; dirty status does not preserve a diff, and transitive dependencies and runtime are not captured. These results validate wiring and recall guard behavior only; they do not measure model quality, production compatibility, live providers or actual cost. No real provider adapter is configured by this command. A real-provider run requires a separate, explicitly authorized integration with provider-specific limits, accounting, credential handling and verified collection provenance.

Both report commands report **NOT RUN** for every cell. They never contact a provider and need no credentials. The tests exercise score accounting and fixture structure, not semantic behavior. There is no baseline semantic score in this branch.

For a future independently authorized evaluation, an adapter must execute the actual `createAiTwinPreview().recall` implementation against the saved question and query with a real configured provider, record provider/model/commit and cost outside this corpus, and save results in an envelope `{ "corpusVersion": 2, "corpusSha256": "<exact corpus SHA-256>", "predictions": [{ "id": "hold-01", "result": "match" | "none" | "error" }] }`. Obtain the exact corpus version and SHA-256 from the report before collecting results, and preserve them with provider/model/commit and cost metadata. Any byte change, even whitespace, changes the digest and requires a fresh collection. An error includes timeouts and unavailable providers; it must not be replaced with `none`. The fake adapter below does not implement this real-provider evaluation or authorize network usage. Score a separately obtained result file with:

```sh
node --experimental-strip-types evals/unified-memory/report.ts /path/to/results.json
node --experimental-strip-types evals/unified-memory/report.ts --context /path/to/context-results.json
```

Output groups by split and category and records positive and negative denominators, attempts, errors, correct decisions, false matches, and false misses. Missing cases yield INCOMPLETE; a run with every case attempted but one or more errors yields ERRORS. Mismatched version or exact-byte digest, unbound legacy arrays, unknown IDs and duplicate IDs are rejected. Report false matches and false misses separately; for a complete run with no errors, false-match rate is false matches divided by negative cases, and false-miss rate is false misses divided by positive cases. Errors and incomplete runs must be reported instead of silently excluded. Never treat imported results as verified evidence unless their collection method is independently established.

This scaffold does not evaluate security, source authorization, cross-tenant leakage, consent, automatic learning, cost ceilings, realistic multi-candidate retrieval, prompt injection resistance, memory lifecycle, UI or production availability. The separate AgenticOS lifecycle suite remains at `evals/ai-twin/agenticos-memory.test.ts`. Those properties require separate isolated, end-to-end tests and should not be inferred from this corpus or its scorer.

The deterministic multi-candidate guard tests check that an unapproved question is not sent, invalid indexes and abstentions return no match, and a negative verification blocks reuse. They do not measure semantic selection quality or prove general prompt-injection resistance.

In the current product, semantic recall compares the query to saved **questions**; it does not send the saved answer or fixture context to its matching prompt. `match` means the saved answer supplies sufficient evidence to formulate an answer to the query; it does not mean the answer can always be copied verbatim. Cases in the `answer-dependent` category need the saved answer, including when a query reverses polarity or narrows a broader answer; score them separately, since question-only matching cannot establish answer sufficiency. The contextual answers here justify the labels for reviewers; an adapter must not silently inject these answers into that prompt and claim to evaluate the same implementation.

`openai-recall-run.ts` is a separately invoked, cost-incurring experiment against
the direct OpenAI API using only this repository's synthetic questions. It runs
`createAiTwinPreview().recall`, does not send fixture answers or context, pins
`gpt-6-luna`, caps each output at 32 tokens and the number of API
requests at twice the case count, refuses redirects, and stops further requests
on HTTP, network or malformed-response errors. It reads `OPENAI_API_KEY` from the process;
never put a credential in the output file or repository. Predictions, token
counts and model identity are self-declared collection records, not independent
attestation. The report displays a bounded, unverified collection summary, including stop status, incomplete token accounting and code changes during collection; it never echoes arbitrary metadata. Incomplete and error-heavy runs are not accuracy measurements.
The corpus remains public and unvalidated, so this is not blind or production
acceptance evidence.

For a comparison, `OMB_EVAL_RUNTIME_ROOT` may name a trusted worktree of the
same repository. Both worktrees must be clean; the output records their
commits and hashes separately and marks changes observed during the run.

```sh
node --experimental-strip-types evals/unified-memory/openai-recall-run.ts --question-only > /tmp/twin-openai-eval.json
node --experimental-strip-types evals/unified-memory/report.ts /tmp/twin-openai-eval.json
```

`accounting-cases.json` contains 40 public, synthetic Vietnamese accounting
question pairs: 20 proposed matches and 20 non-matches across periods, tax
rates, amounts, entities, document state and other boundaries. Labels express
whether the two questions request the same information; the cases do not state
or validate tax law. The pairs are preliminary, overlap in topic and have not
been independently reviewed or held out. Report this set separately:

```sh
node --experimental-strip-types evals/unified-memory/openai-recall-run.ts --accounting > /tmp/twin-accounting-eval.json
node --experimental-strip-types evals/unified-memory/report.ts --accounting /tmp/twin-accounting-eval.json
```

`accounting-multi.json` contains 20 synthetic multi-candidate scenarios,
including conflicting duplicate questions, wrong entities and an unapproved
candidate. The evaluator exercises the actual recall function, checks that
fixture answers and unapproved questions do not reach its writer, and counts
wrong candidate choices separately. It is a small, public, unvalidated stress
set, not a measure of the whole application or a substitute for privacy review.
Use the same `OMB_EVAL_RUNTIME_ROOT` option to choose a clean worktree:

```sh
node --experimental-strip-types evals/unified-memory/accounting-multi-run.ts > /tmp/twin-accounting-multi.json
```

The experimental lexical shortlist is evaluation-only; it is not wired into
production recall. This report pads each public multi-candidate case with
questions from other cases, then reports whether the labelled answer remains
in the top 5 and 10, the amount of question text and local ranking time. It
also measures whether single-candidate positive pairs have any word overlap,
including separate cross-language and answer-dependent counts:

```sh
node --experimental-strip-types evals/unified-memory/lexical-report.ts
```

The reused distractors are neither independent nor representative. Candidate
retention does not measure final answer accuracy, false matches, model tokens,
end-to-end latency or expense. Cross-language paraphrases may have no common
words; do not use this shortlist in production without broader evaluations and
a safe fallback. The ranking excludes unapproved questions and abstains when
any visible duplicate question makes the candidate set ambiguous.

The separate, explicitly invoked `lexical-live-run.ts` compares the same padded
synthetic set with a real provider. It requires a clean checkout and
`OPENAI_API_KEY`, allows only the named models and strategies, caps provider
calls at twice the number of cases, and records errors, token usage, request
latency and process RSS. It incurs API charges. For example:

```sh
node --experimental-strip-types evals/unified-memory/lexical-live-run.ts --model=gpt-6-luna --strategy=baseline > /tmp/twin-baseline.json
node --experimental-strip-types evals/unified-memory/lexical-live-run.ts --model=gpt-6-luna --strategy=top10 > /tmp/twin-top10.json
```

Use `--model=gpt-6.2-astra` and `--strategy=top5` to compare the other
configured model and shortlist. Request latency is not end-to-end app latency;
RSS is a process snapshot, not peak or per-user memory. Token use is reported
by the provider and is not a billing statement. Compare runs only when corpus
hash and commit match, and report failed or incomplete runs explicitly.
With Luna as the primary model, append `--verify=astra` to evaluate using Astra
for verification only after the primary model proposes a candidate. The cost
estimate assumes uncached standard rates for both models; it is not an invoice.
