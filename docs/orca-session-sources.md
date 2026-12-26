# Sources for session history and plan usage

The changes below use [Orca v1.4.323](https://github.com/stablyai/orca/tree/d0ea8932dcc60124d16507afa9c7b3b31a541d27), copyright (c) 2026 Lovecast Inc. The [MIT license](../public/licenses/orca.txt) must accompany copies and substantial portions. The same license is present in [third_party/orca](../third_party/orca/LICENSE). The repository's [NOTICE](../NOTICE) names the session metadata, selective JSON reader and countdown components.

| StartupBot file | Orca file at the linked commit | Scope |
| --- | --- | --- |
| `server/codex-session-origin.ts` | `src/main/ai-vault/scanners/codex/session-scanner-codex-non-user-origin.ts`, `src/main/ai-vault/parsing/session-record-fields.ts`, `src/shared/text/trimmed-string.ts` | Adapted the background-thread decision and Git branch fallback. Explicit user threads take precedence. No prompt, title or parent metadata is exposed. |
| `server/session-json-validator.ts` | `src/main/ai-vault/parsing/session-json-validator.ts` | Identical source after the two attribution lines. |
| `server/session-header-members.ts` | `src/main/ai-vault/parsing/session-json-object.ts` | Only the strict path of the object member reader. Claude keeps the same field selection and read limit. |
| `src/lib/plan-reset-duration.ts` | `src/shared/agent-usage/rate-limits/rate-limit-reset-format.ts` | Duration and next minute or hour tick. StartupBot also schedules the final minute in seconds for its localized display. |

The clock refreshes the report once per elapsed timestamp within a mounted view. It never resumes work, changes accounts or authorizes additional usage. Verify with the PlanUsage clock, plan reset duration, local Codex and Claude history, and session header tests. The local history commands are documented in [the CLI guide](headless-cli.md).
