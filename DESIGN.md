# StartupBot design rules

These are the rules for how StartupBot looks, reads and behaves. They cover
the desktop and web app in `src/`. Every UI change follows them, whoever
writes it: a maintainer, a first-time contributor or a coding agent.

They are rules, not suggestions. A reviewer can point at a section number and
ask for a change. If a rule stops you from doing the right thing, change the
rule in the same PR and say why in the description. Don't quietly break it.

Older screens don't all follow these rules yet. New and changed UI does. Fix
what you touch as you go; don't restyle the app in sweeps, which conflict with
everyone else's work.

Several rules are enforced by tests and scripts; [section 15](#15-what-the-checks-enforce)
lists them. The rest rely on review.

## 1. Principles

1. **Calm by default.** The resting screen is quiet. Nothing blinks, counts
   or competes for attention unless the person needs to act. When in doubt,
   leave it out.
2. **One product.** A new screen looks like it was always there. Use the
   tokens, components and words that already exist. A one-off style is a bug.
3. **Name it, don't explain it.** A good label beats a paragraph. If a
   control needs a sentence of help text to be understood, rename or redesign
   it first.
4. **Plain words.** Say what a person knows, not what the code calls it:
   "AI", not "engine"; "cloud desktop", not "VM".
5. **Every state is designed.** Empty, loading, error, long text, narrow
   window, light and dark skins. Nobody ships only the happy path.
6. **Everyone can use it.** Keyboard, touch, screen readers, right-to-left
   languages and reduced motion are part of the design, not a follow-up.
7. **Borrow the feel, never the form.** Another product can inspire the
   finish. Don't copy its signature parts; build ours.

## 2. Where things go

The app has three places: the **sidebar** (bots and conversations), the
**chat**, and the **bot panel** (everything about one bot). Put new things
where they belong instead of adding new places.

- **No new header buttons.** The chat header shows the bot, its model and its
  screen. Both modes show the model name once in the header. The picker
  opens account and reasoning controls. Anything else goes in the bot panel,
  a menu or the command palette.
  A button that exists only while the conversation has what it shows (its
  pinned message) is fine: it opens a menu and is gone when there is nothing
  to show. One exception: **New thread** (a plus, also ⌘T) sits at the end of the
  header in both modes, because starting a thread is an everyday action people
  look for at the top. With Thread tabs on, the bot's threads take the pill's
  place in the header as tabs, with the plus at their end. With it off, Simple
  mode's pill opens a bot's threads in a menu under it once it has two, with
  New thread as the menu's last row.
- **No count badges and no "needs you" summaries** above the sidebar list or
  in the header. A status mark on the row it belongs to is fine.
- **Settings for one bot live in its bot panel.** App-wide settings live in
  Settings. Don't add a second home for the same setting.
- **No new settings.** No new global settings, toggles or hidden flags. Make
  the behaviour automatic with a good default. An optional field on something
  the person sets up is fine. Exception: an owner may set server and bot AI
  usage caps and choose whether they stop all new work or unattended work,
  because spending limits depend on the owner's budget and cannot be chosen
  safely for everyone. Keep these controls together in Settings.
  **Browser annotation keys** are a narrow exception for people whose
  keyboard layout or assistive tools conflict with single-letter shortcuts.
  Keep A, G and D as the defaults. In Keyboard Shortcuts, let people reassign
  or disable just these three actions and restore the defaults together.
  Keep choices local to the device. The keys apply only to browser annotation
  tools and must leave text entry, composition and modified keystrokes alone.
  **Share AI usage statistics** is a desktop and iOS exception because people
  may want to share general usage data while keeping model choices, token
  counts and costs private. Keep this switch in Settings → Privacy. Show it
  only when general usage sharing is on. Leave it off until the person opts
  in. They can turn it off independently. Turning off general sharing also
  clears this permission. Keep both iOS controls in Settings → Privacy,
  away from welcome, pairing and sign-in screens.
  What's new may offer account-wide choices because only the reader can
  decide how StartupBot uses their activity. Keep them together in the
  updates panel. Reading headlines needs no opt-in. Following a topic may
  offer article alerts, which take effect only after the reader saves that
  choice. Keep suggestions based on usage, suggestions based on questions
  and participation in group statistics separate and off by default.
  Readers can withdraw each permission and erase saved activity.
  Reading comfort is an exception because screen sizes and visual needs vary.
  Keep desktop app zoom, text size, chat width and chat backgrounds together
  in Settings on the platforms that support them. Use the system text scale
  as the starting point on mobile. Keep these preferences and any background
  photo on the device. Messages may override the chat defaults and list
  previews for direct chats, groups or one conversation. These choices affect
  only the viewer and never change another member's view.
  Composer dictation is an exception on macOS, Windows, iOS and Android.
  People may speak a different language from the interface or prefer their
  existing recognizer to downloading a language pack. Keep the TinyASR switch
  and spoken language together in Settings on each device. Default to TinyASR
  and automatic language selection. Respect an explicit Scribe choice on
  desktop and keep the previous recognizer available as a fallback.
  A desktop-only Zalo Bot authentication pilot may use an internal release
  gate while its owner identity, secure local execution and real-provider
  acceptance remain unverified. The gate does not represent a user setting.
  AI Twin is available in the local desktop workspace and in the owner's
  personal Cloud. Your account holds its profile, approved lessons, learning
  sources and access controls. The person creates the Twin and chooses individual
  learning sources, or explicitly opts in to eligible personal conversations,
  including future ones. That broader choice never includes organization, group,
  customer or third-party data without separate authority, and can be stopped or
  revoked. Learning, provider use and sharing remain separate permissions. The
  person approves each learned answer before it can appear in a group. On desktop,
  selecting an older private conversation allows local review. The owner confirms each answer
  before saving it. Writing-style analysis uses automatically verified desktop sends.
  Paired phone access from a desktop is off until enabled. Provider-backed
  actions show the destination. Each lesson needs permission before Twin shares it with its provider.
  Stopping a learning source stops new learning. A saved conversation lesson still depends on current
  access to its original messages. Its approved private preview can use the selected provider.
  Rooms and online Inbox accept separately released answers the owner taught manually.
  The immutable Inbox address @AITwin.username follows its owner's username. Direct
  Twin chats identify the Twin and disclose that the owner can read them. The
  personal AI Twin inbox has its own controls for receipt, reply source, approved
  model, daily text budget and outbound tasks. Auto-replies default to on after
  setup. Saved public answers run locally in the Inbox service. Model use still
  needs both existing approvals and the sender's provider notice.
  A leading mention of the sender's own Twin opens a private review. Only the
  owner can authorize a recipient and a sequence of messages for up to 24 hours.
  Sender instructions stay out of the original chat. Peer text can advance an
  approved question or request one estimate using owner-provided rates. Unknown
  requests pause for owner review. No booking, payment or credential authority
  follows from the ability to send a message.
  For generated Inbox replies, the owner can choose named rooms or all current and future
  accepted DMs, groups they own or manage, or both.
  Both approval screens show the provider destination, model, rooms, expiry and paid attempt limit.
  An owner may separately allow ten-minute renewals while their workspace remains open. Both screens
  disclose the rolling account limits and the owner chooses a daily attempt limit. Any owner Inbox
  session can stop the permission, including while sending is disabled.
  Senders see the provider notice before composing. The provider receives the current text only,
  and the shared reply identifies itself as AI-generated. The owner reviews the incoming question and its
  provider destination before dispatch, then the proposed reply and room before publication.
  A group manager can invite their own Twin. The Twin owner can approve automatic
  replies to explicit @Twin questions in that one group on a paired desktop and
  in Inbox. Members see the provider before invoking the Twin. The provider
  receives the current message, and the posted reply identifies the delegating
  owner. Removing the Twin or stopping its permission ends this access.
  In an invited group, the owner can set a named mission with instructions,
  choose whether the Twin uses recent history, a summary, or only the current
  request, and decide whether the Twin acts within that mission or asks them
  at each step. Both approvals show the mission, room and provider. Members
  can separately allow or withdraw use of their own recent messages for that
  mission. Only text from members who gave permission can enter its history.
  In desktop Twin preview, the owner can ask a private question using individually approved Second brain pages.
  Each lookup checks up to twelve pages and offers the next group when more remain. Each grant binds
  one page revision to one Twin. A unique keyword match in that group shows the approved
  page and its source excerpt for the owner to check. The owner can disconnect one page or all references.
  For an imported document or transcript, the desktop owner can highlight their own words and approve
  multiple exact questions for that page. The private lesson lookup checks the cited source and its current
  grant before showing the excerpt. Source-backed lessons stay on this device.
  Owners can forget older lessons whose source cannot be verified.
  Group participants and bots can read answers the Twin posts in their group. The internal
  release gate can disable availability.
  Desktop Twin keeps conversation hashes and random revision tokens in
  private SQLite files. The app records a new token before a transcript
  change or receipt revocation commits. A separate private record lets
  conversations continue if the token store fails while withholding the
  affected sources from Twin. Workspace backups omit these records. An
  older or interrupted conversation whose token no longer matches stays
  unavailable for suggestions and saved answers. A full-device rollback
  of both transcript and private records cannot be detected offline. An
  outside program can also rewind its own raw database change before the
  app observes it. These protections begin when the source is enrolled.

- **Settings → Features** is a short
  list of plain on/off switches for whole features some people don't want
  (Skill Burger, thread tabs, room feed). It's there so
  Simple mode can turn off one feature at a time without switching to
  Advanced. A switch goes there only when its off state is clean: the feature
  is hidden whole, and nothing the person made is lost.
  A second, by the owner's call: two looks a bot changes when the person asks
  (`app_settings`), in either mode. How plan usage shows beside the model (bars,
  the default, or one ring) has a row in Appearance in Advanced mode; the order of
  the composer's end buttons has no row. Both default to what the app drew before.
  A third, by the owner's call: **Chat text size** in Appearance (Small, Medium
  or Large, on this device), in either mode. Medium is the default and draws
  today's 15 / 22px.
- **No new asks.** No new permission asks, approval cards, confirm dialogs,
  nags or waits that interrupt the person, and no default below Full access.
  A bot gets on with the work; a change that needs undoing gets **Undo**.
  A person editing a saved workflow may add a review prompt to a specific
  step. That step pauses even under Full access because the author explicitly
  chose a human decision as part of the workflow. Let the reviewer inspect
  the complete action, approve or cancel in the originating conversation.
  Keep the composer available. Steps without a review prompt follow the
  conversation's usual access rules.
  When a Twin operation would use private credential filters on editable text
  or conversation history, the desktop owner reviews that operation in the
  native app. Show the proposed operation and its destination before approval.
  Approval covers one request and expires when its review closes. Keep drafts
  editable after cancellation and allow immediate pause or revocation.
  In Messages, confirm once before reporting spam and blocking a person
  together. Unblocking cannot retract a submitted report. Name the action
  in one line and focus Cancel. A download of a received file or saved
  skill also needs one warning before the transfer because the app cannot
  recall an external copy or certify its contents. Name the file, focus
  Cancel and keep reading and ordinary message sending uninterrupted.
  Permanently clearing the current conversation's messages is an exception.
  Show one confirmation in that conversation naming what will be erased and
  what will be kept. The person can cancel before deletion. Retaining a copy
  for Undo would defeat the request to erase the transcript.
  The same exception applies when the person permanently deletes an AI Twin
  profile. Confirm once in that profile and name the writing preferences that
  will be deleted, along with its lessons and grants. Keeping a copy for Undo would retain that personal data.
  When a person selects several Twin lessons to forget together, confirm the
  selected lessons and explain that their group permissions are removed. The
  original chats, previous replies, copies already sent elsewhere and backups
  may remain.
  For permanent erasure of a personal Second Brain page or all pages in this browser, confirm the scope once.
  Include inaccessible pages in the all-pages action without disclosing their contents.
  To pair a private Zalo conversation, the desktop owner verifies the sender,
  conversation and retention period before StartupBot keeps messages. A pairing
  code identifies a candidate. The owner grants access to that chat in Settings.
  For a manual reply through a personal Zalo account, the owner confirms the
  selected conversation and message before sending. This confirmation covers
  only that reply; cancellation keeps the draft available.
  When revoking the endpoint or erasing its retained messages, show the scope,
  offer Cancel and confirm once. Undo would require keeping the erased data.
  The main helper may offer a dedicated bot for work the person has just
  described, in any language. The decision uses the meaning of the message.
  A pending offer for one responsibility leaves other subjects eligible.
  This is an invitation to start a separate conversation. Keep
  it in the transcript, leave the composer available, and create the bot
  only when the person accepts, including on Full access.
- **Bots set themselves up.** A new bot asks its questions in chat
  (`/setup`). Don't add form fields for things the bot can learn by asking.
- **Simple mode comes first.** It is the default for new installs. Design the
  Simple version, then decide what Advanced adds (see [section 13](#13-simple-and-advanced-mode)).
- **Don't hide everyday features.** A thing most people use must be reachable
  in two clicks from the chat in Simple mode.

## 3. Colour

Every colour comes from a token in [`src/styles.css`](src/styles.css). Use
them through Tailwind (`bg-panel`, `text-ink-secondary`, `border-hairline`).

| Job | Tokens |
|---|---|
| Surfaces | `app` (chat), `panel` (sidebar), `card`, `raised` / `raised-hover` (selected row), `inset` (search field), `control`, `menu` / `menu-hover` / `menu-active`, `composer` |
| Text | `ink` (primary), `ink-secondary` (supporting), `ink-tertiary` (timestamps, hints, placeholders) |
| Lines | `hairline` (borders, dividers), `edge` (where two panes meet) |
| Accent | `accent`, `accent-text` (accent-coloured text), `accent-ink` (text on an accent fill), `focus` (keyboard ring) |
| Status | `success`, `warning`, `danger`, each with an `-ink` for text on its fill |
| Bots | `identity-*`, one per bot colour |

Rules:

- **No raw colours.** No hex, `rgb()`, or Tailwind palette classes
  (`text-gray-500`, `bg-white`, `text-black`). A skin can't restyle them.
  Exceptions are a third-party logo that needs its own plate and the white
  plate behind a black QR code, which preserves scanner contrast across skins.
- **Hover and pressed fills are ink at low opacity:** `hover:bg-ink/[0.06]`,
  `active:bg-ink/[0.08]`. They work on every skin.
- **Hierarchy comes from ink, not colour.** Use the three ink levels and
  size. Don't use grey hex values or extra opacity to make a fourth level.
- **Accent is rare.** Use it for links, focus and the selected state. In
  Midnight and Daylight the primary button is a neutral ink pill, not an
  accent one. Give a view one primary action at most.
- **Status colours mean status.** Use `danger` for destructive actions and
  errors only, never as decoration.
- **Bot colours belong to bots.** Use `identity-*` only for things owned by
  one bot: its mark, its bubble, `.bot-button`.
- **A new token goes in every skin.** `src/lib/skins.test.ts` fails
  otherwise. Run `pnpm check:contrast`: text clears 4.5:1 on every surface it
  sits on.
- **Check both reference skins.** Midnight (dark) and Daylight (light) are the
  reference skins; every change is checked in both. The other skins restyle
  tokens, so a change that only uses tokens works there too.

## 4. Type

Midnight and Daylight use **Geist** for text and **Geist Mono** for code, keys
and paths. A skin may choose its own face; components never set `font-family`
and never add fonts.

Regular text is weight 415 (`--font-weight-normal`, which `font-normal` uses):
Geist is a variable font, so this sits a touch above 400 and a static face
rounds it to 400. Text tracks at +0.012em (`--tracking-ui`, set once on
`body`); a skin or a theme with its own face resets it to 0, and code and keys
are never tracked. Titles of 17px and up keep `tracking-[-0.01em]`.

| Use | Size / line height | Weight | Ink |
|---|---|---|---|
| Page or dialog title | 20px, `tracking-[-0.01em]` | 600 | `ink` |
| Sheet, section or Settings page title | 17px | 600 | `ink` |
| Chat text, both modes | 15 / 22px (Small 13 / 20, Large 17 / 24 by choice) | 415 | `ink` |
| Inline code | 0.93em of its text, on ink at 4% | 415 | `ink-secondary` |
| Menu item (`MENU_ITEM`) | 14 / 18px; the composer's menu 14 / 20px in 32px rows | 415 | `ink` |
| Body, rows, menu rows (`MENU_ROW`) | 13 / 18px | 415 | `ink` or `ink-secondary` |
| Names in lists (bots in the sidebar 14 / 20px) | 13 / 18px | 500 | `ink` |
| Sidebar group labels ("Bots", "Tools") | 13 / 18px | 415 | `ink-secondary` |
| Department headings in the sidebar | 15 / 20px | 600 | `ink` |
| Sidebar places (the rows under "Tools") | 14 / 20px | 415 | `ink` |
| Pinned bot captions | 12 / 16px | 415 | `ink` |
| Speaker names in transcripts (people and bots) | 13px | 600 | bot colour, else `ink-secondary` |
| Meta, hints, menu group labels | 12 / 16px | 415 (menu group labels 500) | `ink-tertiary` |
| Timestamps | 12 / 16px | 500 | `ink-tertiary` or `ink-secondary` |
| Keycaps (`ShortcutHint`), tiny badges | 11px | 415 | `ink-secondary` or `ink-tertiary` |

Rules:

- **Buttons size their own labels.** `.ui-button` and its variants set the
  size and weight; don't add text classes to them.
- **Stick to the table.** No 16px or 18px body text. Nothing under 12px
  except keycaps and tiny badges, in both modes: Advanced uses the same scale
  as Simple.
- **Three weights:** 415 for text (`font-normal`), 500 for names, labels and
  timestamps, 600 for titles and for speaker names in transcripts. No 700.
- **Sentence case for UI copy.** Titles, buttons, menu items and labels.
  Keep the official English StartupBot slogan “Build Your AI Team” in title
  case when displayed as branding. Follow local conventions in translations.
  Avoid all caps and title case in other labels.
- **One line for titles and rows.** Truncate with `truncate` and keep the
  full text reachable (a `title` or the opened view). Let body text wrap.
- **Numbers that change in place** (timers, counts, usage) use
  `tabular-nums` so they don't jitter.

### Account and companion typography

Keep the same hierarchy when switching from sign-in to Threads, the composer,
a transcript, pairing or Settings. Use `CompanionType` on the phone and the
account type roles in `src/styles.css` on desktop. Three intervals span
approximately one golden ratio. Round to the established native sizes.

| Role | Default size | Examples |
| --- | ---: | --- |
| Detail | 13 | Time, help, secondary provider choices |
| Content | 15 | Form labels, primary actions, drafts, messages and lists |
| Title | 17 | Screen and section titles, short thread names, Markdown H2 |
| Document title | 20 | Markdown H1 |

Use inline navigation titles on iOS. Preserve Dynamic Type, Android font scale,
reading preferences, zoom and native text direction. Give mobile browser inputs
at least 16 CSS pixels at default zoom. Keep icon, avatar and badge sizes
independent of the text scale. The final reply and its streaming preview must
use the same metrics.

Use 5, 8, 13, 21 and 34 for increasing separation in the shared account and
companion layouts. Primary sign-in and computer connection actions start at
55. A provider chip may look 34 high while retaining a target of at least
44 points on iOS, 48 dp on Android and 44 CSS pixels on touch browsers.
Wrap long labels, allow vertical scrolling and preserve the keyboard inset.
Keep dense editor controls on the existing control scale.

## 5. Shape

Midnight and Daylight share one radius scale. Other skins, and phone-width
windows, retune the radius tokens, which is why you use the class for the
element's job and never a pixel value:

| Element | Radius | Class |
|---|---|---|
| Buttons, pills, chips, avatars | full | the button and chip classes, `rounded-full` |
| Menu rows | 6px | `rounded-md` |
| Fields, controls | 8px | `rounded-lg` |
| Cards, menus, popovers, sidebar rows and pinned bots | 12px | `rounded-xl` |
| Dialogs | 14px | `.ui-modal` |
| Bubbles, cards in the transcript | 18px; a bubble in a run of its sender's bubbles keeps a 6px tail at its bottom corner on its own side (`joinedCorners`) | `rounded-4xl` |
| Composer | 22px (18px once it wraps, and always in Advanced mode, whose field sits above a footer row) | set by the composer |
| Window panes | 0 | |

- **No in-between values** (`rounded-[10px]`, `rounded-[14px]`). Pick the step
  for the element's job.
- **A nested shape is smaller than its container.** A card (12) in a dialog
  (14) is right; a 12px card inside a 12px menu is not.

## 6. Space and layout

- **Start from the golden ratio for chat layouts.** At standard width a
  560px text bubble fits a 908px column (1:1.618, rounded to the 4px grid).
  The separate Messages window gives the conversation 61.8% and the list
  38.2% until the list reaches its comfortable limits. On phones show one
  pane at a time. Use the same proportion for related spacing, such as
  16 by 10 inside a bubble and 21 by 13 around native list content.
  Keep native controls, minimum tap sizes, large text, media aspect ratios
  and the reader's chosen width intact.

- **Use the 4px grid.** Tailwind's spacing scale. An arbitrary value like
  `py-[7px]` belongs in a shared recipe with a reason, not in a one-off.
- **One inset per surface.** Everything in a panel, menu or card starts at the
  same left edge and ends at the same right edge. Leading icons sit in a fixed
  gutter (`MENU_GUTTER`, 16px) so labels line up whether or not a row has an
  icon.
- **Labels line up with their heading.** Put shortcut letters, counts and
  chevrons at the end of a row, not before the label.
- **Control heights: 24, 28, 32 or 36px.** Menu rows are 30px (32px in the
  composer's menu). The chat header's controls and the sidebar's top buttons
  are 36px; beside the thread tabs band both are 32px, on the same centre
  line. On touch screens, targets grow to 40–44px with the `touch:`
  variant.
- **Sidebar rows:** Simple's rows have 8px padding and a 10px gap after the
  36px avatar; every row hovers at `bg-ink/[0.06]`. The sidebar is 280px wide
  in both modes; pinned bots are 95 × 92px tiles with a 60px avatar. Pinned
  pages never join them: a bot's pages are in its bot panel's Library tab.
- **A department's heading is the landmark of a long list.** It leads with an
  18px folder that is open while its rows show and closed once collapsed. In
  Simple it is a 36px line with 12px of space above it, and the folder sits in
  the avatar column, so the name lines up with the bot names under it.
- **A room is a feed of its threads** (no switch; a home older than 0.1.181,
  which lacks the feed's routes, keeps the single transcript). Each row is a
  thread's first line, its reply count, who replied and when; a row, a room
  thread opened from anywhere, and an Inbox line open their thread in a panel
  beside the chat (`ForkPanel`), never by moving the room's current thread,
  which is everyone's. Returning from the sidebar reopens the thread that person
  last viewed in the room on this device. Closing the panel leaves just the feed
  on the next visit, as does a thread that was archived or deleted.
  The feed's composer starts a new thread; the room's
  "+" in the sidebar brings the room up with the cursor in that composer. A row carries
  the sidebar thread row's menu behind a quiet More (hover, focus and touch),
  a pin mark when pinned, and its unread or waiting dot; the thread beside the
  feed has the same menu in its header, with its export. Archived threads come
  back under "Show archived threads" at the top of the feed. A closed thread (its
  work done; Close in the menu, or its bot closes it) folds with its closed
  neighbours into one quiet "4 closed threads" row that opens in place, ten at a
  time; one with news stays a row, and a new line opens it again. The header is plain
  words, so the feed is masked under it. Below 768px the room is today's single
  transcript.
- **The sidebar stays open beside a side panel** while the chat keeps 440px:
  from 1040px with a 320px panel (a room, Simple's inbox, Notifications), from
  1280px with a wider one. Narrower, it folds to its avatars.
- **Simple's bot panel never moves the sidebar.** Opening or closing it leaves
  the sidebar's width and its pinned bots exactly as they were. The chat makes
  the room; under 970px, where the chat would get less than 320px beside the
  panel's 370px, the panel floats over the chat's edge instead.
- **Simple's chat header floats over the transcript** (see [section 8](#8-surfaces-and-depth)):
  the first message rests just below it at the top of the history, and only its
  controls take clicks.
- **The chat header's model pill folds to its AI's mark** while a side panel
  narrows the chat, in a round button the size of the header's others; its
  label still names the model.
- **The chat header stays one row at every width.** The bot's pill keeps clear
  of the controls beside it and gives way first: the thread's name shortens,
  then steps out of the pill, then the bot's name shortens. The controls never
  wrap under it and never shrink below their tap size.
- **Replies use the phone's width.** On a desktop or tablet a bubble stops at
  560px and 80% of the column (82px short of its far edge in Simple mode);
  below 768px a bot's bubble grows to 96% (12px short of the column),
  formatted replies and table cards take the whole column, and the person's
  own bubble stops at 88% (44px from the start edge) so the two sides stay
  distinct. Hover-only message actions float over the row's corner on touch
  screens and narrow windows instead of holding empty gutter width at rest,
  making room below the bubble while raw view or read-aloud holds them open.
- **Group with space before you group with lines.** Add a divider only between
  groups that space alone can't separate. Never a divider under a heading.
- **No cards inside cards.** If a card needs sections, use spacing and a group
  label.
- **Use logical properties.** Write `ms-`, `me-`, `ps-`, `pe-`, `start-` and
  `end-`, never `ml-` or `left-`, so right-to-left layouts mirror. Directional
  icons flip with `rtl:-scale-x-100`.
- **Design for 1440×900 and check it narrow.** Nothing may clip or overlap at
  the smallest window the app allows.

## 7. Icons

- **Use `lucide-react` only.** No emoji as icons, no icon fonts, no
  hand-drawn SVGs for things Lucide has. Product marks (the Maus, third-party
  logos) are the exception.
- **Sizes:** 16px in menus, rows and toolbars, and in every 36px or 28px
  button; 14px next to 12–13px text; 12px for disclosure chevrons; 18px for
  the folder beside a department's 15px heading.
- **Don't set `strokeWidth`.** The stylesheet draws every Lucide icon at 1.9,
  menus included. The only exceptions are a glyph on a filled control (the
  send arrow) and deliberately heavy marks (a check, a filled badge).
- **Icons are bare.** Don't put them in tinted squares or circles. A bot's
  avatar is the only mark that gets a plate.
- **Decorative icons get `aria-hidden="true"`.** An icon-only button needs an
  `aria-label`, and a `title` when its meaning isn't obvious.
- **One icon, one meaning.** If an icon already means something in the app,
  don't reuse it for something else.

## 8. Surfaces and depth

- **Only floating things cast shadows:** menus, popovers and dialogs. Use
  `menu-surface` or `popover-surface`, which carry each skin's shadow. Cards
  in the page are flat, with a `hairline` border or a tint. Two things in the
  chat also float, over the scrolling transcript: the chat header's pill and
  controls (`shadow-(--shadow-float)`, through `ELEVATED_FLOAT`) and the
  composer (`shadow-(--shadow-composer)`, through `ELEVATED_COMPOSER`). The
  lift shows on light grounds only; in Daylight the composer drops its 0.5px
  ring at rest and gets it back on hover and focus.
- **Simple's chat header has no band.** The transcript runs up to the
  window's top edge under the floating pill and buttons and fades in, in even
  steps, over the header's 60px (over its bottom 12px on a phone, so nothing
  shows behind the controls across the narrow row; a mask on the scroller, so
  any skin's ground shows through). A solid band cut messages off at the
  header; the floating controls already carry their own lift. Advanced keeps
  its band, fading out over its bottom 12px on a phone.
- **The composer is cut into the transcript.** Plain canvas starts at the
  composer's middle, so a message scrolling under it runs on into the corners
  around the composer's top half and meets its curve; the composer's lower half
  and the strip under it sit on solid canvas, and nothing shows below it.
  Starting that canvas at the composer's top edge cut messages off in a
  straight line and squared off its corners. The phone row, whose + stands
  apart from the pill in both modes, keeps canvas from its top edge. Aurora has
  no canvas there: on its field the canvas read as a box behind the composer, so
  the transcript fades out over the gap above the composer instead (a mask on
  the scroller), and nothing scrolls beside or under it.
- **Borders are 1px `hairline`.** Panes meet on a 0.5px `edge`. An element in
  the page gets a border or a tint, not both, and no shadow. Floating surfaces
  take their surface class, which already balances all three. One exception:
  a bot's bubble is a tint finished with a faint top-lit sheen and a 0.5px
  inset line of ink at 6% (`BOT_BUBBLE_FINISH`), on light grounds only; a
  dark ground keeps the flat tint.
- **Rich content in a reply stays in the bubble.** Tables, code and quotes are
  drawn alike: no fill of their own, a 1px hairline and a faint tint. One
  reply is one bubble.
- **Scrims** (`ui-scrim`) dim the app behind a modal dialog; nothing else
  dims the app.

## 9. Components

Reuse what exists. If something is missing, add it once to the shared module
and use it everywhere, rather than styling a one-off.

| You need | Use |
|---|---|
| Class merging | `cn()` from `src/lib/cn.ts` |
| A button | `.ui-button` with `-sm` / `-md` / `-lg`, `-pill`, `-primary`, or `.ui-icon-button`; `.ui-button-ghost` on either for a quiet action beside a label (no border or fill at rest) |
| A chip or pill | `.ui-chip` (static), `.ui-pill` (clickable) |
| A menu | `MENU_SHEET`, `MENU_ROW`, `MENU_LABEL`, `MENU_SEPARATOR`, `MENU_META` and the rest of `src/components/menu-recipe.ts`; `SidebarPopoverMenu` for anchored menus; `useMenuMotion` |
| A dropdown | `Select` from `src/components/Select.tsx`; never a native `<select>`. With a mouse or trackpad it opens the app's rounded menu (`MENU_SHEET`), on a touch screen the platform's picker. Write `<option>` and `<optgroup>` children and read `event.target.value` as on a native select; tests pick with `pickOption` from `src/testing/select.ts` |
| A dialog | `.ui-modal`; `useModalDialog` for the focus trap, Escape and returning focus |
| A confirmation | Don't add one (see [section 2](#2-where-things-go)). Existing ones use `ConfirmDialog` |
| Closing on Escape or outside click | `usePopoverDismiss` |
| A switch | `Switch` from `src/components/SettingsPrimitives.tsx` |
| Settings rows | `SettingsGroup`, `SettingRow`, `SettingsDisclosureRow` |
| Bot panel rows | `src/components/bot-panel/rows.tsx` (`NavRow`, `SwitchRow`, `Segmented`, `ItemRow` and more) |
| A keyboard shortcut hint | `ShortcutHint` |
| Copy to clipboard | `copyText` from `src/lib/copy-text.ts` |

## 10. Motion

Motion explains a change. It never decorates.

- **Use the tokens:** `animate-pop-in` / `pop-out` (menus, 200ms),
  `animate-panel-in` (240ms), `animate-msg-in` (180ms), `animate-fade-in`.
  Movement eases with `cubic-bezier(0.22, 1, 0.36, 1)`; fades use `ease-out`.
- **Panes keep their width while they move.** A side panel takes or gives
  back its room at once, then slides in and out over the window's edge at its
  full width with transform and opacity only (`animate-panel-beside-in`,
  240ms), so the chat rewraps once instead of on every frame and nothing in
  the panel rewraps. Words leaving a control fade, drift a few pixels and soften
  rather than being cut off; they never wrap mid-way.
- **300ms ceiling.** Only first-run onboarding may run longer. A streaming
  reply's first words show the frame they arrive; each block after them fades
  in over 180ms, `ease-out`, once.
- **Nothing scales in from zero.** Things grow from about 96% and fade.
- **Hover and press transitions are 120ms** on colour and opacity only. Don't
  animate layout. One exception: buttons (`.ui-button`, `.ui-icon-button`)
  and the sidebar's bot rows and pinned bots shrink to 98% while pressed, over
  50ms, and not at all with reduced motion. The stylesheet does this; don't
  add your own press scale.
- **No loops** except a live status that is really live (a bot working).
  Never animate something just to draw the eye.
- **Mascots hold still at rest.** A mascot moves while its bot is doing
  something, for a beat that explains a change, and under the pointer (its
  eyes follow, it blinks). Every change blends in over about 300ms, and it
  settles and stops when the reason ends.
- **Respect reduced motion.** Pair every transition with
  `motion-reduce:transition-none` and every animation with
  `motion-reduce:animate-none`, or gate it in CSS on
  `prefers-reduced-motion` and `[data-reduced-motion="true"]`.

## 11. Words

The words are part of the design. Write the way a calm, competent colleague
talks.

- **Sentence case, short sentences, no exclamation marks.** No marketing
  excitement inside the app.
- **Buttons say what they do:** "Save", "Connect Gmail", "Delete bot". Not
  "OK", "Submit" or "Yes".
- **Errors say what happened and what to do next:** "Couldn't reach Gmail.
  Check that you're online and try again." Never blame the person, never show
  a raw error code without a sentence before it.
- **Name controls exactly as they're labelled.** If copy says "open
  Automations", the button reads "Automations" (a test checks this).
- **Use the product's words.** "StartupBot Cloud" or "the Cloud", "cloud
  desktop", "This computer", "AI", "Organization". The vocabulary tests list
  the retired ones and the internal words to avoid.
- **Show values, not explanations.** "Theme · Midnight" beats a sentence about
  themes. "Your name · Not set yet" beats an empty field with grey text.
- **Empty states are one line and one action.** Say what goes here and how
  to add the first one. No paragraphs, no illustrations made for the occasion.
- **Never promise.** No "coming soon" and no teasers for unbuilt features.
- **Use "…" (one character)** for work in progress ("Saving…") and for a
  command that asks for more before acting ("Rename…").
- **Every string goes through `t("…")`** with its English in
  `src/locales/en.json`. Changing the English of an existing key makes its
  translations stale; follow [`docs/localization.md`](docs/localization.md).
  Placeholders are never labels: a field has a visible label or a clear
  `aria-label`.

## 12. States

Before a UI change is done, it handles each of these:

- **Default, hover, focus-visible, pressed, disabled.** The shared classes
  dim disabled controls themselves; a custom row uses `disabled:opacity-50`
  and drops its hover fill. Say why it's disabled when the reason isn't
  obvious.
- **Loading.** Keep the layout steady; reserve the space. A spinner only if it
  takes over 300ms. No skeletons for things that load in under a second.
- **Empty.** See [section 11](#11-words).
- **Error.** Inline, next to what failed, with a way to retry.
- **Long and odd content.** A 60-character name, a 2,000-row table, an emoji,
  Arabic or Hebrew text, no avatar.
- **Narrow window, touch screen, light and dark skins.**

## 13. Simple and Advanced mode

`useAdvancedMode()` from `src/lib/interface-mode.ts` tells you which mode is
on. Simple is the default for new installs.

- **Simple mode shows what a person needs to talk to bots and get work done.**
  Tokens, usage, inspectors, raw logs and developer tools belong in Advanced.
- **Advanced adds; it doesn't rearrange.** The same thing sits in the same
  place in both modes. Advanced may show more rows or more detail.
  One exception: where Advanced already shows something in place (a bot's
  threads as a tree under its row), Simple may offer a shortcut to the same
  thing there instead of a second copy of it: a menu, or the threads unfolded
  under the bot's row, that opens on a click of a small chevron, never on
  hover. Advanced mode's composer puts the field on its own line with
  a footer for attachments and conversation tools.
- **Switching modes never loses data.**

## 14. Accessibility

- **Never remove the focus ring without a replacement.** The global
  `:focus-visible` ring uses `--color-focus`. Menu rows show focus as their
  hover fill; text fields colour their border.
- **Everything works from the keyboard.** Menus move with the arrows, Home and
  End, type-ahead, Enter and Escape (`src/components/model-menu-keys.ts`,
  `src/lib/menu-keys.ts`). Tab never lands on something hidden.
- **Hover-only controls also show on touch and on keyboard focus.** Pair
  `group-hover:opacity-100` with a `touch:` rule and a `focus-visible` or
  `focus-within` rule. A test enforces this.
- **Disclosures** use a button with `aria-expanded` and `aria-controls`, and
  hide their content with the `hidden` attribute.
- **Dialogs trap focus and give it back** (`useModalDialog`, or
  `ConfirmDialog`, which does it itself). A destructive
  confirmation focuses Cancel, so a stray Enter never deletes anything.
- **Use the right role:** `role="switch"` with `aria-checked` for switches,
  `aria-pressed` for segmented buttons, `aria-live="polite"` or
  `role="status"` for messages that appear on their own.
- **Contrast:** text 4.5:1, focus rings and control edges 3:1, on every skin.
- **Chat text and inputs use `dir="auto"`** so mixed-direction text reads
  correctly.

## 15. What the checks enforce

| Check | Rule |
|---|---|
| `pnpm check:contrast` | Every skin's text clears 4.5:1 on its surfaces |
| `src/lib/skins.test.ts` | Every skin defines every token |
| `src/lib/control-scale.test.ts` | Button heights 32 / 28 / 24px, on skin tokens |
| `src/components/Select.guard.test.ts` | No native `<select>` |
| `src/components/touch-actions.test.ts` | Hover reveals have touch and focus versions |
| `src/components/chat-dir-auto.test.ts` | Chat inputs use `dir="auto"` |
| `src/lib/copy-text.guard.test.ts` | Clipboard writes go through `copyText` |
| `src/locales/vocabulary.test.ts`, `everyday-words.test.ts`, `words.test.ts`, `welcome-words.test.ts` | Product words, no internal words, no retired names, no em dashes in the welcome |
| `pnpm i18n:check` | Locale structure, placeholders, stale translations |
| `scripts/testing/file-size-ratchet.test.ts` | No file grows past its line limit |

## 16. Before you open a UI pull request

- [ ] It follows sections 1–14, or the PR changes this file and says why.
- [ ] Only tokens, the radius scale, the type table and existing components.
- [ ] Checked in **Midnight and Daylight**, in **Simple mode** (and Advanced
      if you touched it), at 1440×900 and at a narrow width.
- [ ] Every state in [section 12](#12-states) handled.
- [ ] Works with the keyboard alone; focus is visible throughout.
- [ ] New strings go through `t()`; `pnpm i18n:check` passes.
- [ ] Before/after screenshots in the PR for both skins; a short video for
      anything that moves.
- [ ] Screenshots use test data, never real accounts, names or messages.
