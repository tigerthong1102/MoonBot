# Sources for session history and plan usage

The changes below use [Orca v1.4.323](https://github.com/stablyai/orca/tree/d0ea8932dcc60124d16507afa9c7b3b31a541d27), copyright (c) 2026 Lovecast Inc. The [MIT license](../public/licenses/orca.txt) must accompany copies and substantial portions. The same license is present in [third_party/orca](../third_party/orca/LICENSE). The repository's [NOTICE](../NOTICE) names the session metadata, selective JSON reader and countdown components.

| StartupBot file | Orca file at the linked commit | Scope |
| --- | --- | --- |
| `server/codex-session-origin.ts` | `src/main/ai-vault/scanners/codex/session-scanner-codex-non-user-origin.ts`, `src/main/ai-vault/parsing/session-record-fields.ts`, `src/shared/text/trimmed-string.ts` | Adapted the background-thread decision and Git branch fallback. Explicit user threads take precedence. No prompt, title or parent metadata is exposed. |
| `server/session-json-validator.ts` | `src/main/ai-vault/parsing/session-json-validator.ts` | Identical source after the two attribution lines. |
| `server/session-header-members.ts` | `src/main/ai-vault/parsing/session-json-object.ts` | Only the strict path of the object member reader. Claude keeps the same field selection and read limit. |
| `src/lib/plan-reset-duration.ts` | `src/shared/agent-usage/rate-limits/rate-limit-reset-format.ts` | Duration and next minute or hour tick. StartupBot also schedules the final minute in seconds for its localized display. |

The clock refreshes the report once per elapsed timestamp within a mounted view. It never resumes work, changes accounts or authorizes additional usage. Verify with the PlanUsage clock, plan reset duration, local Codex and Claude history, and session header tests. The local history commands are documented in [the CLI guide](headless-cli.md).

## Active AI allowance in the sidebar

StartupBot's account shortcut uses the existing authenticated engine limits report
and the reset formatter credited above. The compact account summary in
[Orca](https://github.com/stablyai/orca/blob/d0ea8932dcc60124d16507afa9c7b3b31a541d27/src/renderer/src/components/status-bar/accounts/AccountUsageGauge.tsx)
informed the interaction. Its
[context ring](https://github.com/stablyai/orca/blob/d0ea8932dcc60124d16507afa9c7b3b31a541d27/src/renderer/src/components/native-chat/usage/NativeChatContextUsageRing.tsx)
measures conversation context. StartupBot implements the new sidebar ring locally.
No additional Orca code, images or dependencies were imported for this control.

The arc is the share remaining in the active AI's deciding window. The detail
panel shows the reported windows and their reset times. A pause indicates a
temporary refusal. An absent, stale, failed or expired reading gives a dash.
The six-minute freshness cutoff covers the server cache plus one client poll.
Changing a clock alone never credits an allowance. The control is scoped to
an authenticated instance in a personal chat. It never falls back to a different
engine, reads the Cloud billing meter, releases a hold or sends a message.

## What the remaining amount means

The desktop and paired phones read the same authenticated `/api/limit-resets`
report. On iOS and Android, open Settings → Usage and limits to see the
engines used by visible bots. The home bar has no quota badge. Opening
the details starts polling and dismissing them stops it. Remaining percentages
refer to the labeled window, never to the combined balance of several engines.
Only the owner can read the additional `/api/usage` detail.
The UTC token count includes input and output across bots. Any server token
cap shows its own remaining count and reset, independent of the UTC total.
Each cap labels the daily or monthly period and the work stopped at the
limit when the server reports it. OpenCode Go readings only cover models
under that subscription. Zen models can still run when Go is exhausted.

Recognized local models have no account ring. A local model selected under
Codex or Claude cannot inherit the paid subscription percentage. The mobile
roster excludes these local selections from a mixed list. An endpoint can
run on a different computer, so no host CPU, disk or GPU measurement is
presented as a model allowance.

The browser uses its existing meter for the active workspace, credential,
provider and model. Phone layouts keep the shortcut off the sidebar. Settings
shows the active conversation’s model on its own provider, with the configured
default for other connections. It reuses the existing per-key request. The ring prioritizes token windows over request windows.
It expires observations at the earlier of their reset or six minutes after
the response. The panel reports the last observation, recorded input and
output, any missing counts and the provider balance when available.
The cumulative model counter shows its start time and the balance shows
when it was checked. Neither is subtracted from a rate window.

A standalone phone uses the signed-in account's daily personal API budget
and settled token counts. The separate account gateway cannot read the Mac's
subscription. No client copies keys, uploads desktop limits or converts a
money balance into a token count. These are separate sources and can differ.

## Distribution and usage reporting

Orca v1.4.323 is copyright (c) 2026 Lovecast Inc. The MIT grant permits
commercial use, modification and distribution. Keep the [complete license
and copyright notice](../third_party/orca/LICENSE) with copies and substantial
portions. The web renderer and the bundled server each include the full text in
`licenses/THIRD_PARTY_NOTICES.txt`. Desktop packaging also carries
`licenses/Orca-MIT.txt` and `licenses/orca-LICENSE.txt`. The mobile clients
use their own controls and read StartupBot reports. The agent breakdown,
usage ledger, CSV export and native views add no new Orca source or assets.
The [workbench source map](orca-workbench-sources.md) covers the other ports.

The bot breakdown and export use the posting date in the selected time zone.
A finished run appears on the day its root was booked and still shows the
actual start time. A live run has no booking yet. When a provider omits token
counts, the reported sum is a lower bound and missing CSV counts are empty.
For a tool loop with only some measured requests, the ledger keeps those
counts. The app and CSV mark them with ≥ and omit estimates for the full turn.
Spend caps still count the measured request subtotal after a restart.
A measured zero remains zero. Cached input is a subset of raw input. The
fresh-token chart excludes cache reads. OpenCode Go's rolling, weekly and
monthly windows apply to Go models. A separately reported account pause
can still affect all models on that account.
