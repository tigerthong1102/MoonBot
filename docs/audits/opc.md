# StartupBot OPC · decision and qualification log

Baseline 2026-12-12 · tigerthong1102/MoonBot main ad88a779e7eeaad11de51968f2f7570820d3a555
(#375 filtered OSS, #376 provider setup). Work against this fork only. #377 is open for native locales.
No matching Commercial Core or referral PR in the fork inventory at inspection. Recheck before payment work.
#52 (commercial audit), #95 (Today), #101 (provider/MCP) closed without merging. Do not count them.

## First customer and pre-mortem

Start with an operating solo SaaS business. Each day the owner has deadlines, customer questions and a
product to explain. A testable promise is a source-linked priority list and reviewable sales and campaign
drafts from approved inputs in ten minutes. Ask three SaaS owners, two small agencies and two recurring
freelancers to try it for four weeks with consent. Agencies need stronger client separation, freelancers
less setup. Creators need publication permissions and sellers need reliable inventory. Delay those two
cohorts. No interviews or demand assumed. Record first result time, weekly return, accepted/rejected
outputs, corrections, support minutes, satisfaction and actual willingness to pay separately.

Assume failure in a year. Manual copying lost to a spreadsheet (measure repeat entry and prioritize one
verified connector). Generic copy lost to chat (require approved product, audience and next action).
Wrong-client drafts destroyed trust (isolate by owner and company, no sends). Idle agents burned margin
(no background inference). Expensive support consumed the founder (one deployment, observable failures,
manual recovery). A launch blocked on every integration missed revenue (keep experiments disabled).

## Capability matrix at baseline

All paths below refer to that SHA. I = implemented but not fully qualified, P = partial, X = experimental,
D = disabled, M = missing in reviewed surfaces, B = blocked by external requirements.
Inspection establishes reuse candidates only. Test evidence below applies only to named suites.

|Capability|State and evidence|Missing acceptance|
|---|---|---|
|Chief, rooms, handoffs|I server/group-goal-run.ts caps 13 turns, server/group-task-state.ts mirrors active tasks|Durable business milestones with owner evidence|
|Organization and skills|I server/department-{skills,access,grants}.ts and section-context.ts|Company membership separate from department grants|
|Schedules, webhook and app events|I server/routines.ts, app-triggers.ts, automation-reports.ts, #206–207 reminders|Per-company admission and safe cancellation|
|Today, approvals|P server/routes/today.ts filters visibility, src/components/inbox/Today.tsx opens decisions|Company view. shared/today-outcomes.ts weights counts by fixed minutes, unsuitable for actual ROI|
|Second Brain and Twin|I #112, #135, #165, #307, server/{memory-store,ai-twin}.ts|No automatic personal recall. Approved company-only source revisions required|
|Computer and browser|X server/saved-steps/{dispatch,journal}.ts, server/cloud-browser/rails.ts|Replay and provider permissions per workflow|
|MCP, Google, GitHub, Composio|P #296, server/composio-{broker-access,session}.ts, server/dev-workspace/github.ts|Live authorized readback including Workspace unavailable|
|Business and imported skills|P #61, skills/catalog/{business-finance-fundamentals,campaign-plan,competitive-brief}|No proof of accepted outputs or individual distribution rights|
|Usage, BYOK and managed|I server/usage-{caps,ledger}.ts, apps/ai-pilot/{router,managed-budget,mobile-byok-ledger}.mjs #294 #328|Workflow reservations and allocation across helpers|
|Standalone and handoff|I apps/ai-pilot/{mobile,mobile-handoff,mobile-desktop-task}.mjs #218 #245|Native and offline qualification|
|Identity and site|I cloudflare/{control-plane,startupbot-accounts}, startupbot-site/build.mjs|Issuer continuity and signed release downloads|
|Billing|X #111 #235 apps/ai-pilot/{payments,ledger}.mjs test checkout only. M OPC entitlement and referral integration|B merchant approval, sandbox lifecycle, disputes|
|Distribution|D upstream services. B LICENSING.md and commercial-readiness.md #18|Rebuild artifact SBOM, notices, fonts, skills, executables, assets, network and store approval for exact RC|

Node 26.4.0, pnpm 10.33.0 frozen offline install. Before changes, Vitest passed 180 tests across five
server suites (today, group-goal-run, usage-caps, department-access, automation-reports filter set)
and 114 across scripts/testing/{mobile-reminders,ai-pilot}.test.mjs, server/routes/today.test.ts and
shared/today-outcomes.test.ts. Node test runner does not load Vitest suites. No full baseline claimed.
Follow AGENTS.md isolated fixtures, DESIGN.md, CONTRIBUTING.md, scripts/git-hooks/pre-push and CI
(static on drafts, full applicable lanes on ready, packaged and nightly gates separate).

## Decisions and trust boundaries

Use existing mobile web Today account session and pilot SQLite transaction for an opt-in owner pilot.
Desktop local profile is simpler offline but cannot prove the mobile account. Keep desktop scheduler
localReportSchedule available for local-only execution. No new auth, broker, cloud instance or daemon.
Extend company context with explicit structured source revisions instead of copying personal vector
memory. Retrieve only selected fields. Prefer deterministic transformations to a room round trip
for bounded tasks. Defer creative model execution until an authorized route can reserve maximum cost.
An owner accepting copy grants no authority to send. Keep irreversible actions unavailable.

|Boundary|Required control and evidence before enabling|
|---|---|
|Browser → gateway|Existing origin/session and issuer checks, account match inside transaction, no client-selected payer, stale response disposal on logout|
|Company → records|Owner and company keys, revision checks, scoped export/erase, explicit retention, revocation invalidates derived drafts. No department or shared access by default|
|External data → output|Bounded plain fields, text rendering only, no instructions, scripts, arbitrary fetches, tool calls, filesystem paths or secrets. Review all imported material|
|Worker → side effects|Bound queue, unique operation, lease and budget reservation before dispatch, exact preview, expiry, stop and reconcile ambiguous effects. Never retry unknown sends|
|Provider → ledger|Server secrets only, unknown charges held, idempotent settlement and refund history, per-account and global limits. Fail closed on uncertainty|
|Operations|Minimize logs, protect SQLite and exports, exercise deletion and restore, review dependency provenance and packaged permissions before release|

## Economics and gates fixed before implementation

Compare software with authorized BYOK first, included metered AI second and bounded cloud last.
Customer cost per acceptance includes all attempts, review, corrections, tools, hosting and allocated
fees. Unknown subscription allocation stays unknown. Compare only with user-supplied time × rate.
StartupBot gross margin subtracts direct delivery costs. Contribution also deducts processing,
referrals (initial 10% eligible subscription net of taxes and reversals, no top-ups) and variable support.
Subtract overhead separately. Stress full allowance, price rise, dispute and outage before setting prices.

|Priority and dependency|Acceptance and next step|Cost and blocker|
|---|---|---|
|P0 A baseline → B company|Owner CRUD, reviewed templates, scoped sources, revocation, export and deletion|Existing storage, no inference|
|P0 B → C work|Brief, follow-up and campaign, durable review, pause, recovery, source freshness|No send, no paid route|
|P0 C → D experience|EN/VI Today, personal compatibility, phone and desktop journeys|Isolated fixture first|
|P0 B → E commerce|Commercial Core contract, sandbox entitlement and referral reversal|No live charges or payouts|
|P0 C+D+E → F release|Independent review, CI, real provider and packaged tests|Blocked on approvals and artifacts|
|P1 after F|CRM import, richer SOPs, measured model routing and human comparisons|Validate repeat use|
|P2 after retention|GitHub pack, department collaboration, broader lifecycle and cloud adapter|Verify incremental demand|
|P3 optional|Additional integrations|Exclude ERP, full CRM and always-on workers|

Precommit to 20 cases per language per pack, at least 95% accepted per pack, three repeats for model
outputs. Require exact arithmetic, source fidelity, correct consent, useful next step and owner review.
Zero observed unauthorized access, duplicate external effects or budget overruns, zero unresolved high
or critical release findings. Compare five independent jobs with serial execution on Apple Silicon and
Windows, record P50/P95 time and cost, CPU, peak memory, failures and recovery. Separate synthetic from live.
Require signed clean install, upgrade, restart, logout, restore and revocation by SHA and artifact digest.
Development incomplete. Internal synthetic testing only. Staging, paid pilot and commercial release
NO-GO on macOS, Windows, Linux, iOS, Android and web until applicable gates have evidence.
