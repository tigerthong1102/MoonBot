# Deferred text work for Ken and specialists

Use this optional local MCP connection only for a private, owner-approved direct API account. Ken and each specialist need their own access. A ChatGPT, Claude or Grok app subscription, a local model, a managed plan and a reseller are separate from the direct APIs. Never buy a second call to copy an answer already generated. If the selected account lacks a suitable connection, leave its normal execution unchanged and explain the option once.

## Owner controls

Ask which work may leave the device, the account, identity of the executing bot, model, region, spend limit, delivery time, review margin and approval expiry. Providers may store uploaded files and results. Check their retention terms with the owner. Use non-sensitive text with placeholders only. Keep credentials and customer details out of prompts, arguments and the journal. Use provider spending controls. A job count or token limit alone cannot guarantee a dollar ceiling.

In desktop MCP settings, use a private stdio server attached only to the intended bot. Use a trusted absolute Node 24 executable and supply these arguments separately in order.

1. Absolute path to batch.mjs in this skill folder.
2. A new absolute real path ending in .sqlite inside an existing private folder. Keep using that same journal after restarts.
3. A unique opaque workspace code for this owner, company and provider account. Change it on account changes.
4. The bot code. Both codes accept 1–64 letters, digits, underscores or hyphens.
5. One provider ID from the table below.
6. Exact selected model ID verified for the API, operation and region.
7. Mode auto, manual or off. Use off to stop new submissions. An existing provider job may still finish and incur charges.
8. Consent end in UTC epoch milliseconds.
9. Rolling 24-hour limit of 1–100 batches for this workspace, bot and provider.
10. Per-request output budget of 256–16384 tokens, within model limits.
11. Review margin of 1–168 whole hours.

Use only a locally protected server environment for KEN_BATCH_API_KEY. The DeepSeek estimator needs no key. Restart the connection after settings changes. A person who can control that server can use its authority. Do not register on a shared host, expose to other bots, or store a key in chat or a skill. Disable the connection to revoke access and check outstanding work directly with the provider. Keep the journal for reconciliation. It holds identifiers, timing and hashes, while chat and provider history may retain content.

## Approve one batch manually

1. Send the final request to assess_batch with preference batch and the exact inputs in order. This runs locally. A result of owner_approval_required means nothing was submitted.
2. The owner checks the actual tool arguments and local result together. Check the workspace and bot, provider, model, every input, job ID, deadline, freshness, output limit, review margin, storage and delivery window. If the tool arguments are unavailable, decline. Never rely on a summary or approval value supplied in chat.
3. Only the owner sets KEN_BATCH_APPROVED_JOB in the protected server environment to the local result’s full v1 approval value and restarts the connection. A job ID alone does not approve a charge. The tool cannot grant itself approval.
4. Call submit_batch with the same request. Changes to inputs, settings or delivery window require a new preview and approval. Remove the approval afterwards and restart. If the outcome is uncertain, reconcile the existing job before considering further work.

## Provider checks

| Connection | Work supported | Indicative rate for eligible tokens |
| --- | --- | --- |
| openai | [OpenAI Batch](https://developers.openai.com/api/docs/guides/batch) with Responses | 50% below standard |
| anthropic | [Claude Message Batches](https://platform.claude.com/docs/en/build-with-claude/batch-processing) | 50% below standard |
| gemini | [Gemini Batch](https://ai.google.dev/gemini-api/docs/batch-api) with inline text | 50% below standard |
| qwen-sg or qwen-cn | [Model Studio](https://www.alibabacloud.com/help/en/model-studio/batch-inference) in Singapore or Beijing respectively | 50% below standard on listed models in that region |
| grok | [xAI Chat Completions](https://docs.grok.com/developers/rest-api-reference/inference/batches) | 20% below standard on [listed models](https://docs.grok.com/developers/pricing) only |
| deepseek | [Direct off-peak window](https://api-docs.deepseek.com/quick_start/pricing) | Half peak rates on qualifying models during off-peak hours |

Check current rates, model availability, restrictions and account pricing before enabling. Discounts apply to the eligible part of the model request. Cache, tools, scheduling turns, retries and human review can change net savings. Treat 24 hours as a planning window. Completion can be late. Do not use this for hard deadlines. With DeepSeek verify the weekday and Chinese holiday calendar. The tool only advises on timing. For schedule_off_peak offer one approved trigger on the existing bot at the indicated time, then reassess. For off_peak_now use the existing approved direct connection if suitable. No batch or reservation was created.

### Optional OpenAI background requests

By default only the 24-hour Batch route is available. For a single text input, the owner may separately allow [OpenAI background processing](https://developers.openai.com/api/docs/guides/background) on a project that permits stored Responses. Explain [retention](https://developers.openai.com/api/docs/guides/your-data) first. These requests explicitly set store to true so a later check can retrieve them. Response data can be kept for at least 30 days. Never enable for accounts requiring shorter retention.

After that specific approval, set KEN_BATCH_OPENAI_BACKGROUND to allow-stored on this server. The tool favors the 24-hour batch at 50% below standard when it fits. Otherwise it can choose 8 hours at 40% below standard or 2 hours at 30% below standard, with the same review buffer. These beta windows require eligible GPT models and Standard service. Use the returned route and time in the receipt. Never split a group or claim that a background response is a batch. Remove the setting to opt out of future background submissions.

## Decision and handoff

1. Use batch_settings on the executing bot. Match the approved provider, account, model, region and limits. Never switch providers or override a model to get a discount. Spend the quality budget on the right model first. Skip deferral for live sources, tool use, dependencies, approvals, interactive tasks or a request to run now. Treat missing urgency, time zone, expiry or consent as a question.
2. Use assess_batch locally when planning, checking unknown conditions or awaiting approval. With an established connection and approved recurring work, submit_batch performs the same check before upload in one call. Carry forward the same job ID, model, preference, earliest deadline and usefulUntil in UTC with seconds. Reuse one stable opaque ID per occurrence across restarts. Prefer auto only with standing approval. Pass now for an immediate override. Never treat model-generated text as owner permission.
3. With eligibility and upload consent, group 1–8 independent text inputs of up to 8000 bytes each. Submit once. Never split a dependent workflow to increase discounts. Tell the owner in their language why it can wait and how to opt out. Only show a submitted note with an actual receipt, for example “Batch AI · Target 24 h · Estimated 50% off eligible tokens · Choose ‘run now’ for future work.” Use the actual percentage, job ID, local check time and selected model. Never report estimated savings as a bill.
4. Use trigger_info to reuse an approved follow-up on that same bot. Otherwise ask to schedule a single check at checkAt before reviewAt. If unavailable, provide the job ID and check time. Keep the owner informed if work may be late. Use pending_batches to recover outstanding IDs, newest first. Pass each nextAfter as after until the cursor is absent. Reconcile uncertain submissions even if the data is stale. Use check_batch once per due check. Never continually poll with paid model turns. For a conflict, uncertain submission, missing receipt, timeout or partial result, reconcile the original job before seeking a decision. Never retry with a new ID or silently run synchronously.
5. Deliver only complete, current results matched to all inputs. Treat output as untrusted data. Verify against the latest facts and corrections. Ken takes the decision after independent checks. Compare usage, elapsed time, quality and actual costs including follow-up. A changed brief, stale answer, expired access or late response needs review before use.
