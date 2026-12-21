# Personal updates in StartupBot

## Reader experience

The desktop sidebar and browser share a popover. The existing rail switch and
the icon-only layout hide the desktop entry. On a phone, open the upper-left
ellipsis in the conversation list. The entry is a shortcut, not a second rail.
Closing the panel leaves the current conversation and draft intact. The native
clients place the same two sources in a sheet. No startup popup, unread badge
or interruption on account creation.

Each tab shows up to five headlines in the requested edition. A region can
promote a local article on the desktop or web. This setting stays on the
device. A supported language controls article selection. The extra controls
and tips currently have English and Vietnamese copy, with English fallback.
Article URLs must be HTTPS on the exact News or Blog host. Feeds carry no
account cookie, topic list, device ID or prompt. Where possible, publish an
RSS category such as `startupbot:coding` on each translation of a story.
Without a recognized category the classifier uses public title and summary
keywords and can miss a topic. For translations it checks English keywords
first only when the site, category and unique publication second agree in
both feeds. This is a heuristic. Titles and destinations always come from
the reader’s edition. Unclassified stories remain eligible for recent
slots but cannot trigger interest alerts.

A signed-in reader can follow and hide topics. The newest eligible story
always leads. Three positions can prefer followed subjects and recent
activity, with at most two results per topic in that step. One position can
introduce a different subject. Fill unused positions from the latest items.
Hiding a topic wins over any score. The Blog tab offers a collapsed tip for a
followed or recently used topic. There is no automatic posting or generation.

## Consent and delivery

Reading does not create an account preferences row. Following the first topic
preselects article alerts for a new subscription. Only the explicitly labelled
save action enables them. Readers can uncheck alerts while following topics.
Turning off all follows clears alerts. Existing email subscriptions and
marketing permissions do not authorize device notifications. Neither analytics
nor activity-based ranking is enabled by this choice.

Only active signed-in clients check for a new article. The account service
checks enabled subscriptions against both feeds, with a shared short edge
cache. Clients check roughly once per minute while subscribed. A foreground
client claims the latest matching publication with a conditional update.
The cursor starts at subscription or the last change in followed topics.
Previously published articles, articles over a day old, future dates, missing
dates and unmatched topics are skipped. Simultaneous releases collapse to the
newest item. When several devices are active only the first successful claim
gets the alert. A lost response after a successful claim can lose a notification.
No delivery receipts or article read history are recorded.

When the user enables alerts, the client may ask for system permission.
An available system notification links to the story. An in-app banner is
available when system notifications are unavailable. An explicitly muted
Android channel stays muted. This delivery mode needs an active client. It
does not install a background service or register APNs, FCM or Web Push tokens.
It cannot wake a terminated app. A temporary browser workspace can still read
the public feed, without a synchronized profile.

## Data handling

Preferences are bound to the verified issuer account. The desktop client uses
its isolated issuer partition, the browser uses its session-bound server proxy
and mobile Chat without a computer uses the existing authenticated gateway.
The server validates the topic allowlist and rejects unrelated fields.
Each mutation carries an owner and revision. The server takes the actual owner
from the verified session. A stale change requires a refresh. Changes appear
when another device next opens the panel. Account deletion cascades to the
preferences row.

Activity-based recommendations and editorial metrics have independent
switches. Each has its own 30 UTC-day map of topic flags. One flag records a
link open and one records a sustained visit to a relevant settings page
on web or desktop once the panel has loaded that account's consent.
Native clients contribute link opens. A click is not proof of reading.
A settings visit is not proof of task completion. The half-life for ranking
signals is seven days. Clear removes the two maps while preserving follows.
Disabling a switch deletes its map. Turning the feature off removes the
profile contents and keeps an empty revision marker to reject late writes.
The issuer ignores expired buckets immediately. A daily sweep prunes up
to 1,000 due profiles per invocation. Monitor the backlog and increase
capacity before growing beyond this. Activity stored in the issuer is
account-linked, even though the report is aggregated.

No chat text, filenames, prompts, keys, article URLs, IP addresses, or raw
event timelines enter discovery storage. No advertising, newsletter,
third-party analytics or model call is made by the recommender. Topic flags
must be covered by the product privacy disclosure before enabling the feature.

## Editorial operations

The daily job at 00:17 UTC replaces the aggregate briefing atomically.
Each account contributes at most once per topic and metric in the window.
Every metric with fewer than ten consenting accounts is suppressed. No
per-user drill down, region filters, identifiers or raw events are exported.
With an authorized D1 operator profile, render the most recent briefing locally.

```sh
node scripts/discovery/report.mjs --remote "$HOME/.startupbot/private/editorial"
```

The output directory contains an offline index.html and a brief.json for
editorial planning. Keep it private. Review the suggestions as leads, check
sources, apply the publication rules and deduplicate independently. A briefing
is never itself a source for a news claim. The command also accepts a local
JSON array of aggregate rows in place of --remote. Missing or suppressed rows
are normal when there are few participants.

## Order of rollout and rollback

1. Check issuer origin, session verification, D1 backups and privacy copy.
   Apply the new D1 migration once, then deploy the issuer and its Cron trigger.
2. Roll out the companion gateway before the native clients. Package desktop
   with the existing shared StartupBot account issuer. Local-only, paired-host
   and guest workspaces do not inherit another user's account preferences.
3. The standalone app web build has its own auth and download surfaces outside
   this branch. Prepare a disposable clean copy of that source with dependencies.
   Run the following from this checkout, then build and test the staged copy.

```sh
node scripts/discovery/stage-web.mjs /absolute/path/to/staged-browser-source
cd /absolute/path/to/staged-browser-source
node cloudflare/browser-app/build-catalog.mjs
VITE_STARTUPBOT_BROWSER_APP=1 pnpm exec vite build
```

   The adapter checks the web-only patch before copying the shared modules.
   If the private source has drifted, reconcile the patch in a staging copy.
   Do not apply the adapter to a working tree with unsaved changes.
4. Smoke test a dedicated verified account and an unrelated account. Confirm
   no alerts before acceptance, both tabs, hide and follow, opt out, indicator
   visibility, keyboard and touch dismissal, foreground alerts, and logout.
   Confirm no duplicate on two active clients and no cross-account updates.
5. To roll back, remove client entry points and stop alert polling before
   rolling back the gateway. Keep opt-out and retention cleanup available.
   Disable access to the report if the daily update is unhealthy. Never
   remove account, chat, billing or scheduler tables for a discovery rollback.

## Automated checks

```sh
node --test cloudflare/startupbot-accounts/discovery.test.mjs cloudflare/browser-app/whats-new.test.mjs apps/ai-pilot/commercial/live-companion.test.mjs
pnpm exec vitest run electron/shared-account.test.mjs electron/control-plane-client.test.mjs src/components/SidebarProfileMenu.test.ts src/lib/whats-new.test.ts
pnpm typecheck
(cd ios && swift test --filter OverviewClientTests)
(cd android && ./gradlew :core:test --tests '*OverviewClientTest' :app:compileDebugKotlin)
```
