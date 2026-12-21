# Personal updates in StartupBot

## Reader experience

The desktop sidebar and browser share a popover. The existing rail switch and
the icon-only layout hide the desktop entry. On a phone, open the upper-left
ellipsis in the conversation list. The entry is a shortcut, not a second rail.
Closing the panel leaves the current conversation and draft intact. The native
clients place the same two sources in a sheet. No startup popup, unread badge
or interruption on account creation.

A single list shows up to five distinct headlines from News and Blog. The
app language selects the article edition and its native permalinks. On the
desktop and web the country selector only adjusts ranking in that language.
The country setting stays on the device. The extra controls
and tips currently have English and Vietnamese copy, with English fallback.
Desktop and browser also localize the controls and question-based tips in
Brazilian Portuguese.
Article URLs must be HTTPS on the exact News or Blog host. Feeds carry no
account cookie, topic list, device ID or prompt. Where possible, publish an
RSS category such as `startupbot:coding` on each translation of a story.
Without a recognized category the classifier uses public title and summary
keywords and can miss a topic. For translations it checks English keywords
first only when the site, category and unique publication second agree in
both feeds. This is a heuristic. Titles and destinations always come from
the reader’s edition. Unclassified stories remain eligible for recent
slots but cannot trigger interest alerts.

A signed-in reader can follow and hide topics. Each source ranks recent
articles, followed subjects and recent activity before the two lists are
interleaved. A current editorial pin takes the first of five positions.
Hidden topics stay hidden even when pinned. The list can offer a collapsed
tip for a followed or recently used topic.

## Pin a product announcement

Publish a localized article on StartupBot News or Blog. Copy its canonical
English permalink. From the repository root, preview its alternate links
and a future expiry in UTC. Only a release operator with the accounts D1
permission can change the pin. The clients have read access only.

```sh
node scripts/discovery/pin.mjs set "$ENGLISH_ARTICLE_URL" "$EXPIRES_AT_UTC"
node scripts/discovery/pin.mjs set "$ENGLISH_ARTICLE_URL" "$EXPIRES_AT_UTC" --remote
node scripts/discovery/pin.mjs clear --remote
```

Use the format `YYYY-MM-DDTHH:mm:ssZ` for expiry. The first command only
previews. The second replaces the single global pin. Run the last command
only to unpin early. Recheck the panel in two languages after refreshing
the feed. A guest cache may take a minute to refresh.

The operator tool reads the English page's alternate links. Each client
gets the localized title from its own feed. The pin cannot promote an
article missing from the first 60 eligible feed entries or a missing
translation. It never creates another alert or bypasses a hidden topic.
When the pin expires the article can still appear in its normal position.

## Consent and delivery

Reading does not create an account preferences row. Following the first topic
preselects article alerts for a new subscription. Only the explicitly labelled
save action enables them. Readers can uncheck alerts while following topics.
Turning off all follows clears alerts. Existing email subscriptions and
marketing permissions do not authorize device notifications. Neither analytics
nor activity-based ranking is enabled by this choice.

Desktop and browser clients wait for the server privacy settings. Off the
grid pauses background checks and activity signals even if the account has
opted in. Turning it on clears pending notices and discards late replies.
Turning it off resumes checks without changing the account's choices.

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

Activity, question-based recommendations and editorial measurement each
have their own opt-in. All three start off. Opening a story, visiting a
settings page and using a feature contribute different signals. Web and
desktop also recognize starts, model families, skill groups, agent creation
and automation. The seven built-in usage tips cover repeated model changes,
multiple agents, brand consistency for image generation, API costs, local
models, recurring work and first use of skills. A click does not prove a
reader finished an article. Settings visits do not prove task completion.

### How question suggestions work

Desktop, web and the two mobile clients share 60 sets of cues and reviewed
tips in shared/discovery/prompts.json. Seventeen focus on shopping and sales.
After changing cues or exclusions run `node scripts/discovery/android-assets.mjs`.
Commit the Android vocabulary with the shared changes. The question tests
check for drift. The Android client loads this subset from its standard
asset directory. It gets the selected tip from the account service.
A user can compare prices, look for a discount and run a store without being
assigned a permanent identity. A device checks new, accepted short messages
in direct bot chats after the reader opts in. It skips attachments, long or
multiline messages, commands and known sensitive markers. The exclusions are
heuristics. No history scan or remote analysis runs. Language coverage of
cues varies. The chat provider still receives the request to answer it.

A match sends one allowed code such as q.margin through the existing account
connection. The issuer counts up to twelve matches per code per UTC day in
a private 30-day window. A recurring question or two closely related cues can
qualify a tip. Scores halve every seven days. These counters are excluded
from editorial analytics, support responses and notification eligibility.
Only explicitly followed topics can trigger notifications. An account
revision prevents stale devices from recording signals after revocation.
Changes take effect on the other device at the next successful refresh.

A collapsed tip can be copied for AI Twin. Where the Twin editor is present,
a user can request up to five suggestions, select one and edit it in the
existing style draft. Only local allowlisted text can be inserted. The
existing save button commits the change. Neither model weights nor personal
instructions are modified automatically. Manually saved Twin instructions
are independent of suggestion history. To remove them, edit the Twin.

Clear removes learned activity while preserving follows. Muting a subject
or asking for fewer suggestions erases its question counters. Switching off
question suggestions deletes those counters without deleting ordinary usage
preferences. Turning the entire feature off removes the profile contents
and keeps an empty revision marker to reject late writes.
The issuer ignores expired buckets immediately. A daily sweep prunes up
to 1,000 due profiles per invocation. Monitor the backlog and increase
capacity before growing beyond this. Activity stored in the issuer is
account-linked, even though the report is aggregated.

No chat text, filenames, prompts, keys, article URLs, IP addresses or raw
event timelines enter discovery storage. No advertising, newsletter,
third-party analytics or model call is made by the recommender. Topic flags
must be covered by the product privacy disclosure before enabling the feature.

## Editorial operations

The daily job at 00:17 UTC replaces the aggregate briefing atomically.
Each account contributes at most once per topic and metric in the window.
Every metric with fewer than ten consenting accounts is suppressed. No
individual account data or raw events appear in the report. The offline
dashboard includes model families, skill groups, broad markets where available,
feature starts and observed use, guides opened before the first observed use
in seven days, and D7/D30 return cohorts measured from the consent date.
These are associations. They do not establish causation. Feature use can
precede a start in the window. A guide is represented by its topic and
publication timestamp. Read the market as the region available to the issuer,
which can be absent for a proxied request. Rates require at least ten accounts
on each side of the outcome.

Support access is disabled unless the issuer has DISCOVERY_SUPPORT_IDS set
to a comma-separated allowlist of verified operator IDs. A user can generate
or revoke a ten-minute single-use ticket. The authenticated operator posts
an assist action to /v1/discovery with that ticket and a reason of topics,
alerts or reset. The server atomically logs the operator, purpose, receipt and
time and consumes the grant before returning manual choices and switches.
No question codes, messages or measured activity are returned. Audit records
expire after 90 days. No support interaction changes a reader's settings.

With an authorized D1 operator profile, render the most recent briefing locally.

```sh
node scripts/discovery/report.mjs --remote "$HOME/.startupbot/private/editorial"
```

The output directory contains an offline index.html, metrics.json and brief.json for
editorial planning. Keep it private. Review the suggestions as leads, check
sources, apply the publication rules and deduplicate independently. A briefing
is never itself a source for a news claim. The command also accepts a local
JSON array of aggregate rows in place of --remote. Missing or suppressed rows
are normal when there are few participants.

## Order of rollout and rollback

1. Check issuer origin, session verification, D1 backups and privacy copy.
   Apply D1 migrations 0025 through 0027 in order, then deploy the issuer and its Cron trigger.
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
   no alerts before acceptance, pin placement, language changes, hide and follow, opt out, indicator
   visibility, keyboard and touch dismissal, foreground alerts, and logout.
   Confirm no duplicate on two active clients and no cross-account updates.
5. To roll back, remove client entry points and stop alert polling before
   rolling back the gateway. Keep opt-out and retention cleanup available.
   Disable access to the report if the daily update is unhealthy. Never
   remove account, chat, billing or scheduler tables for a discovery rollback.

## Layout checks

Check the same five stories with a pin, without a pin and with personalized
controls. Start with the sidebar collapsed on desktop and the drawer closed
on mobile. The shortcut should appear only when expanded. Closing and
reopening should leave the chat draft intact.

- Test both directions of text, 320 px phones, landscape, tablets and desktop.
  Use normal and enlarged text. Check the full heading, keyboard focus,
  country picker and topic editor. A short viewport can scroll vertically.
- The release pin belongs at the trailing edge. Keep the start of every
  headline aligned. Use up to three lines for the pin and two for other
  stories at normal size, with extra room for large text.
- Measure the link and its adjacent feedback button separately. Check for
  at least 44 pt on iOS, 48 dp on Android and 44 CSS px for touch on the web.
  Check that the region and close controls remain usable with long names.

## Automated checks

```sh
node --test cloudflare/startupbot-accounts/discovery.test.ts cloudflare/startupbot-accounts/whats-new.test.ts apps/ai-pilot/commercial/live-companion.test.mjs
pnpm exec vitest run src/lib/relay-server-callers.test.ts src/lib/question-hints.test.ts src/components/ArticleAlerts.dom.test.ts electron/shared-account.test.mjs electron/control-plane-client.test.mjs src/components/SidebarProfileMenu.test.ts src/lib/whats-new.test.ts
pnpm typecheck
(cd ios && swift test --filter OverviewClientTests)
(cd android && ./gradlew :core:test --tests '*OverviewClientTest' :app:testDebugUnitTest --tests '*UpdateHeadlineTest')
```
