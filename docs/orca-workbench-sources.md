# Browser annotations, mixed pins and Today

The portions below derive from [Orca v1.4.323](https://github.com/stablyai/orca/tree/d0ea8932dcc60124d16507afa9c7b3b31a541d27). Copyright (c) 2026 Lovecast Inc. The [full MIT license](../public/licenses/orca.txt) accompanies the app and [server notices](../third_party/orca/LICENSE). These changes introduce no new dependency, binary, media, trademark or external service.

| StartupBot | Orca source at the linked commit | Adaptation |
| --- | --- | --- |
| `src/components/browser/evidence-batch.ts` | `src/renderer/src/components/browser-pane/annotate/delivery/use-browser-annotation-drafts.ts` and `src/renderer/src/store/slices/diff-comments/notes-send-in-flight.ts` | Element keys, in-flight exclusion and version-specific settlement. The StartupBot composer owns retry and send receipts. |
| `src/components/browser/annotation-output.ts` | `src/shared/text/whitespace-code.ts`, `src/shared/browser/annotations/browser-annotation-output.ts`, `src/shared/native-chat/input/composer/native-chat-clipboard-event.ts` and `src/renderer/src/components/browser-pane/annotate/delivery/use-browser-annotation-images.ts` | Bounded Unicode normalization, clipboard image extraction and text-first paste handling. StartupBot checks the entire batch against the composer limits. |
| `src/components/browser/evidence-book.ts` | `src/renderer/src/store/slices/browser/annotations/browser-page-annotation.ts` | Unsent-note checks and draft retention adapted to per-viewer, workspace, profile, thread, tab and URL scope. |
| `server/browser/viewers/element-evidence.ts` | `src/main/browser/element-grab/grab-guest-react-script.ts` | Component-name filtering and source-path cleanup applied to declarative page hints. No traversal of React internals or fetching source maps. |
| `src/lib/mixed-pins.ts` and `src/components/SidebarMixedPins.tsx` | `src/renderer/src/components/bots/bot-pins.ts` | Parsing, deduplication, visible slots, folding and version-bound undo. Server bot pins keep their authority. The client filters saved keys against rows available to the current viewer. |
| `src/components/inbox/needs-you-fold.ts` | `src/shared/bots/needs-you-fold.ts` and `src/shared/list-overflow.ts` | Approval priority, the five-row minimum, focus retention and overflow. No text measurement helper or agent runtime was imported. |

## Desktop verification

1. Take control of the Chrome stream. Select a web element from the browser menu. Add notes, select another element, edit, remove, copy and transfer the reviewed batch to the current chat. Direct send requires a single idle, empty, eligible bot composer. An edit during upload must survive. The live panel retains the tray across tab changes. An optional device-local setting saves unsent comment text and intent for up to seven days of recovery. Storage uses hashed keys and plaintext comments. Images, page data and handles are excluded. Recovery requires reselecting the element. Verify discard confirmation, expiry and ambiguous recovery. A draft transfer does not attest to delivery.
   - Paste an image, preview it, remove a chip and confirm its attachments disappear. Switch detail level and inspect the generated context before sending. Test an alternate local bot as a draft destination.
   - For an agent outside the app, test the [explicit CLI snapshot](headless-cli.md#browser-tab-annotations). No background access to unsent work is granted.
   - On a supported local desktop, choose an isolated running agent in tmux. Review a single-line text draft and paste it without submitting. Check that a shell or synchronized panes are rejected. This transfer does not include images.
2. Reopen the same picker to recheck one or all notes. After acceptance in the current bot, a busy-to-idle transition can also queue comparison when control returns. Matching requires the page-bound anchor, original route, document, viewport and a unique visible selector. Reload, changed viewport, missing target or ambiguity requires verification. A visual difference cannot establish business correctness. Detailed picks use a synthesized opening tag. No raw HTML, URL query or opaque handle is forwarded by this picker.
3. In the desktop list, pin a group chat and a department folder through their menus. Pin a bot through its usual menu. Drag a grip or use Alt and an arrow key. Confirm each appears once, hidden slots keep their order and a later edit invalidates Undo. The original bot-only layout returns after the last mixed pin is removed.
4. In Inbox, open Today. Review approvals and questions across bots. Each answer follows its own request and existing server authorization. No bulk decision is accepted. Password, sign-in and connector flows retain their dedicated cards.

Use an isolated fixture as described in [verification](verification/README.md). Run the focused DOM suites, browser viewer Chrome suite, existing Inbox and Sidebar regressions, and the source guard before proposing integration. The earlier [session and quota ports](orca-session-sources.md) remain separate. Shipping a target still requires its own [commercial review](../compliance/README.md).

## Web and mobile

The native apps use StartupBot's own roster and chat identities. The overview keeps every pending request and the first background thread for each bot and room. Expand it to see the other threads. A room and a bot can share a name or identifier without being grouped together. No Orca source, assets or translation of the desktop folding helper is included in the Swift or Kotlin clients. The MIT attribution above applies to the desktop and web components and server ports. The account sync contract, storage and native review screens are StartupBot implementations.

Open **Pinned · Notes** from the sidebar or **Quick switch** on mobile. On iOS and Android, open **Settings → Usage and limits** to see the remaining allowance. The Home toolbar has no usage ring. The shared list can include bots, groups and folders. Add a row, change its position, or mark a text note complete. Opening a matching chat uses the current roster and its existing permissions. A saved label cannot open an arbitrary path or approve work. Use Refresh to reconcile changes on another device. Device-specific favorites remain separate until a person chooses to copy the order. Server bot pins remain authoritative. Only items present in the receiving roster can be applied. Choosing Save in the picker’s Notes preview copies the displayed comments and optional intent. No image, DOM, cookies or unsubmitted chat text accompanies that action.

- The personal desktop and its authenticated paired phones share the personal server file. The standalone mobile account and signed-in web app share a separate account workspace through the private browser service binding. The two stores never join based on a display name or email.
- Personal data persists until removed. The service bounds each record to 64 pins, 24 notes of up to 2,048 UTF-16 units each, and 96 KiB total. A stale write returns 409. Reload before editing again. A changed original cannot be overwritten by resubmitting its stale edit.
- Web Today displays the latest selected answer per visible bot task. Mobile retains the existing authoritative approval and sign-in screens. Completing a note never authorizes an operation. Browser control, terminal handoff and visual before/after checks require a supported desktop session.

### Verification and rollout

Use synthetic workspaces. Save a note and a pin in one client, reload in the other, reorder, and complete the note. Verify an attempt to save an older revision fails. Repeat after signing out and switching accounts. Reject temporary web sessions, review gateways, unpaired access, shared installations, and cross-origin writes. Verify that protected requests are still handled only by the correct conversation. Run the browser workspace tests, mobile service fixture, React DOM suites, CompanionCore, simulator UI suite and Android tests before release.

The authenticated web worker and the owned mobile gateway must use the same issuer and the existing private BROWSER_HISTORY binding described in the [web account history deployment notes](../cloudflare/browser-app/README.md). Qualify the actual worker and account deletion behavior before enabling production. Missing bindings fail closed. Reverting the UI and service changes leaves the versioned workspace data intact.

### Keyboard and session checks

In Keyboard Shortcuts, search for Browser. Assign a different letter to each
annotation action, disable one or reset all three. Verify the default A on
the picker button, G for element selection and D for drawing. The bindings
apply only to focused tools. Verify that holding a key, using a modifier
or composing text never switches tools. The choices stay on this device.
This uses StartupBot's own shortcut preferences and picker controls.

Open Pinned · Notes in two windows on the same origin. Save a change in one
and confirm the other window reloads its own authenticated copy. A hidden
window refreshes on return. The broadcast contains only a null signal.
Review data never travels over this channel. Verify a rejected session
clears the displayed notes and edit text. For a different device, refresh
the shelf explicitly. Account closure at the mobile gateway leaves a
separate web review task for the verified operator.

On iOS and Android, enter a new note and also try editing an existing note.
Close, background dismissal of the sheet and navigation through a pin must
protect the draft until Save or Cancel. A failed request must leave Cancel
available. Check that a note being edited cannot be removed or marked complete
under that edit. Reopen a saved note, refresh, then open a pinned chat and
verify both the selected bot and its thread.
