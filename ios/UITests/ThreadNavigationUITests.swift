// Modified for StartupBot; original copyright and license retained.
import UIKit
import XCTest

final class ThreadNavigationUITests: XCTestCase {
    @MainActor
    func testRecentMessageSwitchesAreIndependentAndKeepTheCount() {
        let app = launchPreview(standalone: true, home: true, fiveReplies: true)
        XCTAssertFalse(app.buttons["connect-ai"].exists)
        let recent = app.buttons["home-thread.preview-icloud"]
        XCTAssertTrue(recent.waitForExistence(timeout: 5))
        XCTAssertTrue(recent.label.contains("Unread"))
        XCTAssertTrue(recent.label.contains("5"))
        recordScreenshot("Recent message dot", in: app)
        func changePreferences(dot: Bool, sound: Bool) {
            app.buttons["Settings"].tap()
            let dotToggle = app.switches["settings-message-dot"].firstMatch
            let soundToggle = app.switches["settings-message-sound"].firstMatch
            for _ in 0..<6 {
                if dotToggle.isHittable && soundToggle.isHittable { break }
                app.swipeUp()
            }
            XCTAssertTrue(dotToggle.isHittable)
            XCTAssertTrue(soundToggle.isHittable)
            func set(_ control: XCUIElement, to on: Bool) {
                let expected = on ? "1" : "0"
                if control.value as? String != expected {
                    let end = control.coordinate(withNormalizedOffset: CGVector(dx: 1, dy: 0.5))
                    end.withOffset(CGVector(dx: -min(control.frame.width / 2, 32), dy: 0)).tap()
                }
                let matches = NSPredicate(format: "value == %@", expected)
                let response = XCTNSPredicateExpectation(predicate: matches, object: control)
                XCTAssertEqual(XCTWaiter.wait(for: [response], timeout: 4), .completed)
                XCTAssertEqual(control.value as? String, expected)
            }
            set(dotToggle, to: dot)
            set(soundToggle, to: sound)
            XCTAssertEqual(dotToggle.value as? String, dot ? "1" : "0")
            if !dot { recordScreenshot("Message settings", in: app) }
            app.navigationBars.buttons.firstMatch.tap()
            XCTAssertTrue(recent.waitForExistence(timeout: 5))
        }
        changePreferences(dot: false, sound: true)
        XCTAssertTrue(recent.label.contains("5"))
        recordScreenshot("Recent without dot", in: app)
        changePreferences(dot: true, sound: false)
        XCTAssertTrue(recent.label.contains("5"))
        recordScreenshot("Recent restored dot", in: app)
    }

    @MainActor
    func testHomeOpensRecentThreadsAndReturnsFromSearch() {
        let app = launchPreview(standalone: true, home: true)
        let recent = app.buttons["home-thread.preview-gmail"]
        XCTAssertTrue(recent.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["home-thread.preview-routine"].exists)
        recordScreenshot("Home with recent threads", in: app)
        recent.tap()
        assertThread("Triage Gmail", in: app)
        app.buttons["Back"].tap()
        XCTAssertTrue(recent.waitForExistence(timeout: 5))
        app.primaryTab("AI Agents").tap()
        XCTAssertTrue(app.buttons["threads-toggle.preview-pepper"].waitForExistence(timeout: 5))
        app.primaryTab("Home").tap()
        XCTAssertTrue(recent.waitForExistence(timeout: 5))
        app.buttons["open-roster-search"].tap()
        let field = app.textFields["roster-search"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        field.typeText("iCloud")
        app.buttons["thread.preview-icloud"].tap()
        assertThread("Triage iCloud", in: app)
        app.buttons["Back"].tap()
        let cancel = app.buttons["Cancel"]
        XCTAssertTrue(cancel.wait(for: \.isHittable, toEqual: true, timeout: 5))
        cancel.tap()
        XCTAssertTrue(recent.waitForExistence(timeout: 5))
    }

    @MainActor
    func testQuickSwitchAcrossThreadsAndRelaunch() {
        let app = launchPreview(standalone: true)
        let shortcut = app.buttons["roster-shortcuts"]
        XCTAssertTrue(shortcut.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["Settings"].exists)
        recordScreenshot("Quick switch in the Bots header", in: app)
        shortcut.tap()
        XCTAssertTrue(app.buttons["review-shelf"].waitForExistence(timeout: 5))
        if app.buttons["switch.more"].waitForExistence(timeout: 2) { app.buttons["switch.more"].tap() }
        let favorite = app.buttons["switch.star.preview-icloud"]
        XCTAssertTrue(favorite.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["switch.open.preview-routine"].exists)
        if favorite.label.hasPrefix("Remove") { favorite.tap() }
        favorite.tap()
        XCTAssertTrue(app.staticTexts["Favorites on this device"].waitForExistence(timeout: 4))
        app.buttons["switch.open.preview-gmail"].tap()
        assertThread("Triage Gmail", in: app)
        app.buttons["Back"].tap()
        XCTAssertTrue(shortcut.waitForExistence(timeout: 5))
        shortcut.tap()
        XCTAssertTrue(app.staticTexts["Recently opened"].waitForExistence(timeout: 4))
        XCTAssertTrue(app.buttons["switch.more"].exists)
        XCTAssertFalse(app.buttons["switch.open.preview-weekend"].exists)
        XCTAssertFalse(app.searchFields.firstMatch.exists)
        recordScreenshot("Favorites and recently opened", in: app)
        app.buttons["switch.more"].tap()
        XCTAssertTrue(app.buttons["switch.open.preview-weekend"].waitForExistence(timeout: 4))
        app.buttons["Done"].tap()
        XCTAssertTrue(app.buttons["Done"].waitForNonExistence(timeout: 5))
        app.terminate()
        XCTAssertTrue(app.wait(for: .notRunning, timeout: 10))
        let again = launchPreview(standalone: true)
        defer {
            again.terminate()
            XCTAssertTrue(again.wait(for: .notRunning, timeout: 10))
        }
        again.buttons["roster-shortcuts"].tap()
        XCTAssertTrue(again.staticTexts["Favorites on this device"].waitForExistence(timeout: 5))
        XCTAssertFalse(again.buttons["Clear recents"].exists)
        again.buttons["switch.recent.menu"].tap()
        again.buttons["Clear recents"].tap()
        XCTAssertFalse(again.staticTexts["Recently opened"].exists)
        XCTAssertTrue(again.buttons["switch.star.preview-icloud"].label.hasPrefix("Remove"))
        again.buttons["switch.open.preview-icloud"].tap()
        assertThread("Triage iCloud", in: again)
        again.buttons["Back"].tap()
        again.buttons["roster-shortcuts"].tap()
        again.buttons["switch.star.preview-icloud"].tap()
        XCTAssertFalse(again.staticTexts["Favorites on this device"].exists)
        again.buttons["Done"].tap()
        XCTAssertTrue(again.buttons["Done"].waitForNonExistence(timeout: 5))
        let settings = again.buttons["Settings"]
        XCTAssertTrue(settings.wait(for: \.isHittable, toEqual: true, timeout: 5))
        XCTAssertGreaterThanOrEqual(settings.frame.width, 44)
        XCTAssertGreaterThanOrEqual(settings.frame.height, 44)
        settings.tap()
        XCTAssertTrue(again.navigationBars["Settings"].waitForExistence(timeout: 5))
    }

    @MainActor
    func testQuickSwitchOnPairedRoster() {
        let app = launchPreview()
        app.buttons["roster-shortcuts"].tap()
        if !app.buttons["switch.open.preview-gmail"].waitForExistence(timeout: 2) {
            app.buttons["switch.more"].tap()
        }
        XCTAssertTrue(app.buttons["switch.open.preview-gmail"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["Settings"].exists && app.buttons["Settings"].isHittable)
        app.buttons["switch.open.preview-gmail"].tap()
        assertThread("Triage Gmail", in: app)
    }

    @MainActor
    func testBackCenterReturnsToRosterWithFocusedComposer() async throws {
        let app = launchPreview()
        try await openGmail(in: app)
        let input = app.descendants(matching: .any).matching(identifier: "message-input").firstMatch
        let draft = "Unsent navigation test"
        try await enterDraft(draft, into: input, in: app)
        try await waitForDraft(draft, in: input, timeout: .seconds(20))
        XCTAssertEqual(input.value as? String, draft)
        let back = app.buttons["Back"]
        XCTAssertTrue(back.isHittable)
        back.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        XCTAssertTrue(app.buttons["threads-toggle.preview-pepper"].waitForExistence(timeout: 5))
    }

    @MainActor
    func testUnreadPreviewShowsFiveActualRepliesAndScrollsPastTabs() async throws {
        let app = launchPreview(fiveReplies: true)
        try await expandPreviewThreads(in: app)
        let parent = app.buttons["roster-bot.preview-pepper"]
        XCTAssertFalse(parent.label.contains("Your iCloud inbox is ready"))
        let last = app.buttons["thread.preview-weekend"]
        XCTAssertTrue(last.waitForExistence(timeout: 5))
        let cloud = app.buttons["thread.preview-icloud"]
        let gmail = app.buttons["thread.preview-gmail"]
        XCTAssertTrue(gmail.label.contains("reviewing Gmail"))
        let summaries = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "reviewing Gmail"))
        XCTAssertEqual(summaries.count, 1)
        XCTAssertFalse(gmail.label.contains("Unread"))
        XCTAssertTrue(cloud.label.contains("Your iCloud inbox is ready"))
        XCTAssertTrue(cloud.label.contains("Unread"))
        XCTAssertTrue(cloud.label.contains("5"))
        XCTAssertFalse(cloud.label.contains("Earlier reply"))
        if last.frame.maxY > app.contentBottom { app.swipeUp() }
        XCTAssertTrue(last.wait(for: \.isHittable, toEqual: true, timeout: 5))
        XCTAssertLessThanOrEqual(last.frame.maxY, app.contentBottom + 4)
        recordScreenshot("Five unread replies above tabs", in: app)
    }

    @MainActor
    func testWebHistoryLivesInQuickSwitchOutsideSettings() {
        let app = launchPreview(standalone: true, history: true)
        app.buttons["roster-shortcuts"].tap()
        let history = app.buttons["switch.web-history"]
        XCTAssertTrue(history.waitForExistence(timeout: 5))
        XCTAssertTrue(history.label.contains("Web chats"))
        XCTAssertFalse(history.label.contains("app.startupbot.ai"))
        recordScreenshot("Quick switch with Web history", in: app)
        history.tap()
        XCTAssertTrue(app.navigationBars["Web chats"].waitForExistence(timeout: 5))
        let row = app.buttons.containing(NSPredicate(format: "label CONTAINS %@", "Orchard plans")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        row.tap()
        XCTAssertTrue(app.staticTexts["Keep the orchard notes"].waitForExistence(timeout: 5))
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(history.waitForExistence(timeout: 5))
        app.buttons["Done"].tap()
        app.buttons["Settings"].tap()
        XCTAssertTrue(app.navigationBars["Settings"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "app.startupbot.ai")).firstMatch.exists)
        XCTAssertFalse(app.buttons["Web chats"].exists)
    }

    @MainActor
    func testHomePaperclipOpensConnectionsAndKeepsDraft() {
        let app = launchPreview(standalone: true, computerHelp: true, home: true, chiefEmpty: true)
        let field = app.textFields["home-chat-input"]
        XCTAssertTrue(field.waitForExistence(timeout: 6))
        field.tap()
        field.typeText("Keep this question")
        let clip = app.buttons["home-chat-attach"]
        XCTAssertTrue(clip.isHittable)
        clip.tap()
        let connect = app.buttons["Connect Apps"]
        XCTAssertTrue(connect.waitForExistence(timeout: 5))
        connect.tap()
        XCTAssertTrue(app.buttons["hub-add-app"].waitForExistence(timeout: 5))
        app.primaryTab("Home").tap()
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        XCTAssertEqual(field.value as? String, "Keep this question")
    }

    @MainActor
    func testWorkspaceSwitchCanBeCancelledWithoutLosingHomeDraft() async throws {
        let app = launchPreview(standalone: true, computerHelp: true, home: true, chiefEmpty: true, workspaces: true)
        let input = app.textFields["home-chat-input"]
        let draft = "Draft for this account"
        try await enterDraft(draft, into: input, in: app)
        try await waitForDraft(draft, in: input)
        app.buttons["home-chat-hide-keyboard"].tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 5))

        func cancelSwitch() {
            let other = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "MacBook Air")).firstMatch
            XCTAssertTrue(other.wait(for: \.isHittable, toEqual: true, timeout: 5))
            other.tap()
            let discard = app.alerts.buttons["Discard changes"]
            XCTAssertTrue(discard.waitForExistence(timeout: 5))
            app.alerts.buttons["Cancel"].tap()
            XCTAssertTrue(discard.waitForNonExistence(timeout: 5))
            XCTAssertTrue(other.wait(for: \.isHittable, toEqual: true, timeout: 5))
        }

        func assertDraftPreserved() {
            XCTAssertTrue(input.waitForExistence(timeout: 5))
            XCTAssertEqual(input.value as? String, draft)
        }

        app.primaryTab("AI Agents").tap()
        let workspace = app.buttons["agents-workspace-switch"]
        XCTAssertTrue(workspace.waitForExistence(timeout: 5))
        workspace.tap()
        cancelSwitch()
        app.buttons["Close"].firstMatch.tap()
        app.primaryTab("Home").tap()
        assertDraftPreserved()

        app.buttons["Settings"].tap()
        let computers = app.descendants(matching: .any).matching(identifier: "settings-computers").firstMatch
        XCTAssertTrue(computers.wait(for: \.isHittable, toEqual: true, timeout: 5))
        computers.tap()
        let bar = app.navigationBars["Computers"]
        XCTAssertTrue(bar.waitForExistence(timeout: 5))
        cancelSwitch()
        bar.buttons.firstMatch.tap()
        let settings = app.navigationBars["Settings"]
        XCTAssertTrue(settings.waitForExistence(timeout: 5))
        settings.buttons.firstMatch.tap()
        assertDraftPreserved()

        let help = app.buttons["home-subscription-help"]
        XCTAssertTrue(help.wait(for: \.isHittable, toEqual: true, timeout: 5))
        help.tap()
        XCTAssertTrue(bar.waitForExistence(timeout: 5))
        cancelSwitch()
        bar.buttons.firstMatch.tap()
        assertDraftPreserved()
    }

    @MainActor
    func testWorkspaceProjectOpensItsSelectedThread() {
        let app = launchPreview()
        let workspace = app.buttons["agents-workspace-switch"]
        XCTAssertTrue(workspace.waitForExistence(timeout: 5))
        workspace.tap()
        let filter = app.searchFields.firstMatch
        XCTAssertTrue(filter.waitForExistence(timeout: 5))
        XCTAssertTrue(filter.isHittable)
        let folder = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Email")).firstMatch
        XCTAssertTrue(folder.waitForExistence(timeout: 5))
        folder.tap()
        let thread = app.buttons["directory-thread.preview-gmail"]
        XCTAssertTrue(thread.waitForExistence(timeout: 5))
        recordScreenshot("Workspace project threads", in: app)
        thread.tap()
        XCTAssertTrue(app.buttons["thread-switcher"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["thread-switcher"].label.contains("Triage Gmail"))
    }

    @MainActor
    func testRosterShowsFolderThreadsAndSwitchesLocally() async throws {
        let app = launchPreview()
        XCTAssertTrue(app.staticTexts["paired-computer-status"].exists)
        XCTAssertFalse(app.buttons["New group"].exists)
        XCTAssertFalse(app.staticTexts["Groups"].exists)
        XCTAssertTrue(app.buttons["agents-create-menu"].wait(for: \.isHittable, toEqual: true, timeout: 5))
        let threads = app.buttons["threads-toggle.preview-pepper"]
        XCTAssertLessThanOrEqual(threads.frame.minX, app.rosterLeading + 32)
        let previews = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "reviewing Gmail"))
        XCTAssertEqual(previews.count, 1)
        XCTAssertTrue(app.buttons["roster-bot.preview-pepper"].label.contains("reviewing Gmail"))
        recordScreenshot("Paired agents and group control", in: app)
        try await openGmail(in: app)

        app.buttons["thread-switcher"].tap()
        let iCloud = app.buttons["thread-preview-icloud"]
        XCTAssertTrue(iCloud.waitForExistence(timeout: 5))
        let gmail = app.buttons["thread-preview-gmail"]
        XCTAssertTrue(gmail.label.contains("Working"))
        XCTAssertTrue(gmail.isSelected)
        XCTAssertGreaterThanOrEqual(gmail.frame.height, 44)
        XCTAssertTrue(iCloud.label.contains("Unread"))
        XCTAssertTrue(app.buttons["thread-preview-weekend"].label.contains("Queued"))
        XCTAssertFalse(app.buttons["thread-preview-routine"].exists)
        recordScreenshot("Thread picker with folder and runtime states", in: app)
        iCloud.tap()
        assertThread("Triage iCloud", in: app)

        app.buttons["Back"].tap()
        XCTAssertTrue(app.buttons["threads-toggle.preview-pepper"].waitForExistence(timeout: 5))
        app.buttons["thread.preview-gmail"].tap()
        assertThread("Triage Gmail", in: app)
    }

    @MainActor
    func testSearchSeparatesBotNamesFromContent() {
        let app = launchPreview()
        app.buttons["open-roster-search"].tap()
        let search = app.textFields["roster-search"]
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        XCTAssertEqual(search.placeholderValue, "Search · @ for bots")
        search.tap()
        search.typeText("Pepper")
        XCTAssertTrue(app.staticTexts["Nothing matches"].waitForExistence(timeout: 5))
        app.buttons["Clear"].firstMatch.tap()
        search.tap()
        search.typeText("@pep")
        let result = app.buttons["roster-bot.preview-pepper"]
        XCTAssertTrue(result.waitForExistence(timeout: 5))
        result.tap()
        assertThread("Triage Gmail", in: app)
    }

    @MainActor
    private func expandPreviewThreads(in app: XCUIApplication, revealing row: String = "thread.preview-gmail") async throws {
        let toggle = app.buttons["threads-toggle.preview-pepper"]
        // The roster can expose its controls while the tab transition is still settling.
        let ready = try await app.hasStableVisibleFrame(toggle, requireHitTarget: true)
        XCTAssertTrue(ready && toggle.isEnabled)
        XCTAssertTrue((toggle.value as? String)?.hasPrefix("Collapsed, ") == true)
        toggle.tap()
        XCTAssertTrue(app.buttons[row].wait(for: \.isHittable, toEqual: true, timeout: 5))
        XCTAssertTrue((toggle.value as? String)?.hasPrefix("Expanded, ") == true)
    }

    @MainActor
    private func openSearchFromExpandedThreads(in app: XCUIApplication) async throws {
        try await expandPreviewThreads(in: app)
        XCTAssertEqual(app.buttons["threads-toggle.preview-pepper"].value as? String, "Expanded, 3 threads")
        let open = app.buttons["open-roster-search"]
        XCTAssertTrue(open.wait(for: \.isHittable, toEqual: true, timeout: 5))
        open.tap()
    }

    @MainActor
    func testCancellingAnActiveSearchClearsTheQueryAndKeepsExpandedThreads() async throws {
        let app = launchPreview()
        try await openSearchFromExpandedThreads(in: app)
        let threads = app.buttons["threads-toggle.preview-pepper"]
        let open = app.buttons["open-roster-search"]
        let search = app.textFields["roster-search"]
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.tap()
        search.typeText("iCloud")
        XCTAssertTrue(app.buttons["thread.preview-icloud"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        app.buttons["Cancel"].tap()
        XCTAssertTrue(search.waitForNonExistence(timeout: 5))
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 5))
        XCTAssertTrue(open.wait(for: \.isHittable, toEqual: true, timeout: 5))
        XCTAssertEqual(threads.value as? String, "Expanded, 3 threads")
        open.tap()
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.tap()
        search.typeText("Email")
        // The accessibility snapshot can still contain only the first keystroke.
        let entered = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", "Email"), object: search)
        let result = await XCTWaiter.fulfillment(of: [entered], timeout: 5)
        XCTAssertEqual(result, .completed)
        XCTAssertEqual(search.value as? String, "Email")
        XCTAssertTrue(app.buttons["thread.preview-gmail"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["thread.preview-icloud"].exists)
    }

    @MainActor
    func testHomeSearchFindsSiblingTitlesAndFolders() async throws {
        let app = launchPreview()
        try await openSearchFromExpandedThreads(in: app)
        let search = app.textFields["roster-search"]
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.tap()
        search.typeText("iCloud")
        recordScreenshot("Home search for iCloud", in: app)

        XCTAssertTrue(app.buttons["thread.preview-icloud"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["thread.preview-gmail"].exists)
        XCTAssertFalse(app.buttons["thread.preview-weekend"].exists)

        search.typeText("\n")
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 5))
        XCTAssertEqual(search.value as? String, "iCloud")
        app.buttons["Cancel"].tap()
        XCTAssertTrue(search.waitForNonExistence(timeout: 5))
        let reopen = app.buttons["open-roster-search"]
        XCTAssertTrue(reopen.wait(for: \.isHittable, toEqual: true, timeout: 5))
        reopen.tap()
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.tap()
        search.typeText("Email")
        XCTAssertTrue(app.buttons["thread.preview-gmail"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["thread.preview-icloud"].exists)
        XCTAssertFalse(app.buttons["thread.preview-weekend"].exists)
        XCTAssertFalse(app.buttons["thread.preview-routine"].exists)
        let result = app.buttons["thread.preview-icloud"]
        search.typeText("\n")
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 5))
        XCTAssertEqual(search.value as? String, "Email")
        XCTAssertTrue(result.isHittable)
        XCTAssertGreaterThanOrEqual(result.frame.minY, search.frame.maxY)
        recordScreenshot("Home search for Email folder", in: app)

        result.tap()
        assertThread("Triage iCloud", in: app)
        app.buttons["Back"].tap()
        XCTAssertTrue(app.buttons["Cancel"].waitForExistence(timeout: 5))
        app.buttons["Cancel"].tap()
        XCTAssertTrue(app.buttons["threads-toggle.preview-pepper"].exists)
        XCTAssertEqual(app.buttons["threads-toggle.preview-pepper"].value as? String, "Expanded, 3 threads")
    }

    @MainActor
    func testOpeningThreadsFromSlashButtonPreservesUnsentDraft() async throws {
        let app = launchPreview()
        try await openGmail(in: app)
        let input = app.descendants(matching: .any).matching(identifier: "message-input").firstMatch
        let draft = "Unsent manual command draft"
        try await enterDraftWithDisclosure(draft, into: input, in: app)
        app.buttons["Slash commands"].tap()
        let threads = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "/threads")).firstMatch
        XCTAssertTrue(threads.waitForExistence(timeout: 15))
        threads.tap()
        let done = app.buttons["Done"]
        XCTAssertTrue(done.waitForExistence(timeout: 5))
        done.tap()
        XCTAssertEqual(input.value as? String, draft)
    }

    @MainActor
    func testPermissionAppliesToNextDraftInSameAccount() async throws {
        let app = launchPreview(standalone: true, consent: true)
        try await expandPreviewThreads(in: app, revealing: "thread.preview-icloud")
        app.buttons["thread.preview-icloud"].tap()
        assertThread("Triage iCloud", in: app)
        let input = app.descendants(matching: .any).matching(identifier: "message-input").firstMatch
        let allow = app.buttons["Allow and send"]
        try await enterDraftWithDisclosure("First sample", into: input, in: app)
        XCTAssertTrue(allow.waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "for example, ChatGPT")).firstMatch.exists)
        recordScreenshot("First consent", in: app)
        allow.tap()
        XCTAssertTrue(allow.waitForNonExistence(timeout: 5))
        let send = app.buttons["composer-send"]
        XCTAssertTrue(send.waitForExistence(timeout: 5))
        XCTAssertTrue(send.wait(for: \.isEnabled, toEqual: false, timeout: 5))
        try await enterDraft("Second sample", into: input, in: app)
        try await waitForDraft("Second sample", in: input)
        XCTAssertFalse(allow.exists)
        XCTAssertTrue(send.isEnabled)
        recordScreenshot("Next draft", in: app)
    }

    @MainActor
    func testCancellingPairingRestoresHomeDraftOnTheSameAccount() async throws {
        let app = launchPreview(standalone: true, computerHelp: true, home: true, chiefEmpty: true)
        let input = app.textFields["home-chat-input"]
        XCTAssertTrue(input.waitForExistence(timeout: 6))
        let draft = "Keep this while I connect"
        try await enterDraft(draft, into: input, in: app)
        try await waitForDraft(draft, in: input)
        app.buttons["home-chat-hide-keyboard"].tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 5))
        let help = app.buttons["home-subscription-help"]
        XCTAssertTrue(help.wait(for: \.isHittable, toEqual: true, timeout: 5))
        help.tap()
        let cancel = app.buttons["Not now"]
        XCTAssertTrue(cancel.waitForExistence(timeout: 5))
        cancel.tap()
        XCTAssertTrue(input.waitForExistence(timeout: 5))
        try await waitForDraft(draft, in: input)
    }

    @MainActor
    func testFirstHomePlansCannotFallThroughToAnAPIKey() {
        let app = launchPreview(standalone: true, computerHelp: true, home: true, chiefEmpty: true)
        let hint = app.buttons["home-subscription-help"]
        XCTAssertTrue(hint.wait(for: \.isHittable, toEqual: true, timeout: 8))
        for id in ["chatgpt", "antigravity", "grok"] { XCTAssertFalse(app.buttons["desktop-provider-" + id].exists) }
        hint.tap()
        XCTAssertTrue(app.staticTexts["Connect computer"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["direct-chat-open"].exists)
        XCTAssertFalse(app.secureTextFields["direct-chat-key"].exists)
        XCTAssertFalse(app.buttons["direct-chat-send"].exists)
    }

    @MainActor
    func testHomeAcceptsOneKeyWithoutGuessingBetweenProviders() {
        let app = launchPreview(standalone: true, computerHelp: true, home: true, chiefEmpty: true)
        let button = app.buttons["home-api-key"]
        XCTAssertTrue(button.wait(for: \.isHittable, toEqual: true, timeout: 8))
        button.tap()
        let key = app.secureTextFields["direct-chat-key"]
        let model = app.buttons["direct-chat-model-picker"]
        let save = app.buttons["direct-chat-save"]
        let selector = app.buttons["direct-chat-choose-provider"]
        XCTAssertTrue(key.waitForExistence(timeout: 6))
        XCTAssertFalse(model.exists)
        key.tap()
        key.typeText("sk-local-only")
        XCTAssertTrue(selector.wait(for: \.isHittable, toEqual: true, timeout: 5))
        XCTAssertFalse(save.isEnabled)
        XCTAssertFalse(model.exists)
        XCTAssertFalse(app.buttons["direct-chat-model-refresh"].exists)
        selector.tap()
        app.buttons["DeepSeek"].tap()
        XCTAssertTrue(model.waitForExistence(timeout: 6))
        XCTAssertEqual(model.value as? String, "deepseek-v4-pro")
        XCTAssertTrue(save.isEnabled)
        key.tap()
        key.typeText("x")
        XCTAssertTrue(model.waitForNonExistence(timeout: 5))
        XCTAssertFalse(save.isEnabled)
        XCTAssertFalse(app.buttons["direct-chat-model-refresh"].exists)
    }

    @MainActor
    func testHomeShowsOneKeyEntryAndSettingsKeepsTheProviderDirectory() {
        let app = launchPreview(standalone: true, computerHelp: true, home: true, chiefEmpty: true)
        let link = app.buttons["connect-ai"].firstMatch
        let hint = app.buttons["home-subscription-help"]
        let key = app.buttons["home-api-key"]
        XCTAssertTrue(key.waitForExistence(timeout: 8))
        XCTAssertFalse(link.exists)
        XCTAssertFalse(app.buttons["See more"].exists)
        XCTAssertTrue(app.staticTexts["Connect AI to get started"].exists)
        XCTAssertTrue(hint.isHittable && key.isHittable)
        XCTAssertLessThan(key.frame.maxY, hint.frame.minY)
        for button in [hint, key] {
            XCTAssertGreaterThanOrEqual(button.frame.height, 44)
        }
        recordScreenshot("Home AI entry", in: app)
        key.tap()
        XCTAssertTrue(app.secureTextFields["direct-chat-key"].waitForExistence(timeout: 5))
        app.buttons["direct-chat-close"].tap()
        XCTAssertTrue(key.wait(for: \.isHittable, toEqual: true, timeout: 5))
        XCTAssertFalse(link.exists)
        app.buttons["Settings"].firstMatch.tap()
        XCTAssertTrue(link.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["OpenRouter"].exists)
        recordScreenshot("Settings providers", in: app)
        link.tap()
        XCTAssertTrue(app.buttons["mobile-provider-OpenAI"].waitForExistence(timeout: 5))
        let subscription = app.buttons["desktop-provider-chatgpt"]
        for _ in 0..<4 where !subscription.isHittable { app.swipeUp() }
        XCTAssertTrue(subscription.isHittable)
    }

    @MainActor
    func testAccountChatKeepsPermissionInPrivacyAndNeverReplaysDraft() async throws {
        let app = launchPreview(standalone: true, deepSeek: true)
        try await expandPreviewThreads(in: app, revealing: "thread.preview-icloud")
        app.buttons["thread.preview-icloud"].tap()
        assertThread("Triage iCloud", in: app)
        XCTAssertFalse(app.alerts.firstMatch.exists)
        let action = app.buttons["Allow and send"]
        XCTAssertFalse(action.exists)
        let input = app.descendants(matching: .any).matching(identifier: "message-input").firstMatch
        let draft = "Review the orchard notes"
        try await enterDraftWithDisclosure(draft, into: input, in: app)
        XCTAssertTrue(action.waitForExistence(timeout: 5))
        XCTAssertFalse(app.alerts.firstMatch.exists)
        XCTAssertFalse(app.sheets.firstMatch.exists)
        XCTAssertFalse(app.buttons["Send message"].exists)
        XCTAssertFalse(app.switches["privacy-ai-sharing"].exists)
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "DeepSeek (OpenRouter)")).firstMatch.exists)
        XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "ChatGPT")).firstMatch.exists)
        recordScreenshot("Inline AI permission before first message", in: app)
        let decline = app.buttons["Not now"]
        XCTAssertTrue(decline.isHittable)
        decline.tap()
        try await waitForDraft(draft, in: input)
        XCTAssertFalse(action.exists)
        let privacy = app.buttons["composer-privacy"]
        XCTAssertTrue(privacy.waitForExistence(timeout: 5))
        privacy.tap()
        XCTAssertTrue(action.waitForExistence(timeout: 5))
        XCTAssertFalse(app.sheets.firstMatch.exists)
        XCTAssertFalse(app.alerts.firstMatch.exists)
        decline.tap()
        XCTAssertTrue(privacy.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["Send message"].exists)
        try await waitForDraft(draft, in: input)
    }

    @MainActor
    func testComputerSuggestionIsOptionalAndOnlyInAccountChat() async throws {
        func openExample(standalone: Bool) async throws -> XCUIApplication {
            let app = launchPreview(standalone: standalone, computerHelp: true)
            try await expandPreviewThreads(in: app, revealing: "thread.preview-help")
            app.buttons["thread.preview-help"].tap()
            XCTAssertTrue(app.descendants(matching: .any)["message-input"].waitForExistence(timeout: 5))
            return app
        }
        let app = try await openExample(standalone: true)
        let link = app.descendants(matching: .any)["desktop-download"]
        XCTAssertTrue(link.waitForExistence(timeout: 5))
        XCTAssertTrue(link.label.contains("startupbot.ai/en/download"))
        let copy = app.buttons["desktop-copy-link"]
        XCTAssertTrue(copy.isHittable)
        recordScreenshot("Optional computer choices", in: app)
        copy.tap()
        XCTAssertEqual(copy.label, "Copied")
        XCTAssertTrue(copy.wait(for: \.label, toEqual: "Copy link", timeout: 5))
        let input = app.textFields.matching(identifier: "message-input").firstMatch
        try await enterDraft("Explain the formula instead", into: input, in: app)
        try await waitForDraft("Explain the formula instead", in: input)
        app.terminate()
        let paired = try await openExample(standalone: false)
        XCTAssertFalse(paired.buttons["desktop-copy-link"].exists)
        XCTAssertFalse(paired.descendants(matching: .any)["desktop-download"].exists)
    }

    @MainActor
    func testPrivacyControlsAreGroupedOutsideTheMainSettingsList() {
        let app = launchPreview(standalone: true)
        app.buttons["Settings"].tap()
        let privacy = app.buttons["settings-privacy"]
        for _ in 0..<8 {
            if privacy.waitForExistence(timeout: 1) && privacy.isHittable { break }
            app.swipeUp()
        }
        XCTAssertTrue(privacy.isHittable)
        XCTAssertFalse(app.switches["privacy-ai-sharing"].exists)
        XCTAssertFalse(app.switches["privacy-analytics"].exists)
        XCTAssertFalse(app.buttons["Notifications"].exists)
        privacy.tap()
        XCTAssertTrue(app.navigationBars["Privacy"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.switches["privacy-ai-sharing"].exists)
        XCTAssertTrue(app.switches["privacy-analytics"].exists)
        XCTAssertEqual(app.switches["privacy-analytics"].firstMatch.label, "Help improve StartupBot")
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Google Analytics")).firstMatch.exists)
    }

    @MainActor
    func testOrdinaryBotProfileOpensFromChatAndRemembersMascot() async throws {
        let app = launchPreview(standalone: true)
        let avatar = app.buttons["chat-bot-profile"]
        let choose = app.buttons["agent-choose-mascot"]
        let reset = app.buttons["agent-reset-look"]
        func openEditor() async throws {
            try await openGmail(in: app)
            XCTAssertTrue(avatar.wait(for: \.isHittable, toEqual: true, timeout: 6))
            avatar.tap()
            XCTAssertTrue(choose.waitForExistence(timeout: 6))
            XCTAssertTrue(app.buttons["agent-choose-photo"].exists)
        }
        try await openEditor()
        choose.tap()
        let filter = app.textFields["animal-filter"]
        XCTAssertTrue(filter.waitForExistence(timeout: 6))
        filter.tap()
        filter.typeText("cat")
        let cat = app.buttons["animal-choice-animal-cat"]
        XCTAssertTrue(cat.waitForExistence(timeout: 6))
        cat.tap()
        XCTAssertTrue(reset.waitForExistence(timeout: 6))
        app.terminate()
        app.launch()
        let agents = app.primaryTab("AI Agents")
        XCTAssertTrue(agents.waitForExistence(timeout: 10))
        agents.tap()
        XCTAssertTrue(app.buttons["threads-toggle.preview-pepper"].waitForExistence(timeout: 5))
        try await openEditor()
        XCTAssertTrue(reset.waitForExistence(timeout: 6))
        choose.tap()
        XCTAssertTrue(filter.waitForExistence(timeout: 6))
        filter.tap()
        filter.typeText("cat")
        XCTAssertTrue(cat.wait(for: \.isSelected, toEqual: true, timeout: 6))
        cat.tap()
        XCTAssertTrue(reset.wait(for: \.isHittable, toEqual: true, timeout: 6))
        reset.tap()
        XCTAssertTrue(reset.waitForNonExistence(timeout: 6))
    }

    @MainActor
    func testStandaloneRosterAndComposerOnlyOfferAccountActions() async throws {
        let app = launchPreview(standalone: true)
        XCTAssertEqual(app.buttons["agents-workspace-switch"].label, "AI Agents")
        XCTAssertFalse(app.staticTexts["BOTS"].exists)
        XCTAssertFalse(app.staticTexts["paired-computer-status"].exists)
        recordScreenshot("Account threads without a computer status", in: app)
        let create = app.buttons["agents-create-menu"]
        XCTAssertTrue(create.waitForExistence(timeout: 5))
        create.tap()
        let newAgent = app.buttons["account-agent-new"]
        XCTAssertTrue(newAgent.waitForExistence(timeout: 5))
        XCTAssertFalse(newAgent.isEnabled)
        XCTAssertTrue(app.buttons["account-group-new"].isHittable)
        XCTAssertFalse(app.buttons["New thread"].exists)
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: 0.22)).tap()
        XCTAssertTrue(newAgent.waitForNonExistence(timeout: 5))
        try await openGmail(in: app)
        let more = app.buttons["More"]
        XCTAssertTrue(more.waitForExistence(timeout: 5))
        more.tap()
        func action(_ title: String) -> XCUIElement {
            app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", title)).firstMatch
        }
        XCTAssertTrue(action("Import text").waitForExistence(timeout: 5))
        XCTAssertTrue(action("Model").exists)
        XCTAssertFalse(action("Photo Library").exists)
        XCTAssertFalse(action("Watch computer").exists)
    }

    @MainActor
    func testStandaloneCommandPickerOffersThreadsAndLeavesUnknownSlashTextAlone() async throws {
        let app = launchPreview(standalone: true)
        try await openGmail(in: app)
        let commands = app.buttons["Slash commands"]
        let mic = app.buttons["Start dictation"]
        for control in [commands, mic] {
            XCTAssertTrue(control.wait(for: \.isHittable, toEqual: true, timeout: 5))
            XCTAssertGreaterThanOrEqual(control.frame.width, 44)
            XCTAssertGreaterThanOrEqual(control.frame.height, 44)
        }
        XCTAssertFalse(commands.frame.intersects(mic.frame))
        commands.tap()
        let threads = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "/threads")).firstMatch
        XCTAssertTrue(threads.waitForExistence(timeout: 15))
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "/steer")).firstMatch.exists)
        app.buttons["Close slash commands"].tap()
        let input = app.descendants(matching: .any).matching(identifier: "message-input").firstMatch
        try await enterDraft("/steer", into: input, in: app)
        try await waitForDraft("/steer", in: input)
        XCTAssertFalse(app.buttons["Close slash commands"].exists)

        selectThread("preview-icloud", title: "Triage iCloud", in: app)
        try await enterDraft("/thr", into: input, in: app)
        try await waitForDraft("/thr", in: input)
        XCTAssertTrue(threads.waitForExistence(timeout: 15))
        app.buttons["Close slash commands"].tap()
        selectThread("preview-gmail", title: "Triage Gmail", in: app)
        XCTAssertEqual(input.value as? String, "/steer")
    }

    @MainActor
    func testSwitchingThreadsKeepsSeparateUnsentDrafts() async throws {
        let app = launchPreview()
        try await openGmail(in: app)
        let input = app.textFields.matching(identifier: "message-input").firstMatch
        try await enterDraft("Gmail draft only", into: input, in: app)
        try await waitForDraft("Gmail draft only", in: input)

        selectThread("preview-icloud", title: "Triage iCloud", in: app)
        XCTAssertNotEqual(input.value as? String, "Gmail draft only")
        try await enterDraft("iCloud draft only", into: input, in: app)
        try await waitForDraft("iCloud draft only", in: input)

        selectThread("preview-gmail", title: "Triage Gmail", in: app)
        XCTAssertEqual(input.value as? String, "Gmail draft only")
        selectThread("preview-icloud", title: "Triage iCloud", in: app)
        XCTAssertEqual(input.value as? String, "iCloud draft only")
        recordScreenshot("Restored iCloud draft after switching threads", in: app)
    }

    @MainActor
    func testFailedCreationKeepsThreadPickerOpenWithError() async throws {
        let app = launchPreview()
        try await openGmail(in: app)
        app.buttons["thread-switcher"].tap()
        let create = app.buttons["new-thread"]
        XCTAssertTrue(create.waitForExistence(timeout: 5))
        create.tap()
        let error = app.descendants(matching: .any).matching(identifier: "thread-action-error").firstMatch
        XCTAssertTrue(error.waitForExistence(timeout: 5))
        XCTAssertTrue(error.label.replacingOccurrences(of: "’", with: "'").contains("Couldn't create the thread"))
        XCTAssertTrue(create.exists)
        XCTAssertTrue(create.isEnabled)
        XCTAssertTrue(app.buttons["thread-preview-gmail"].exists)
        recordScreenshot("Failed creation keeps thread picker open", in: app)
        app.buttons["Done"].tap()
        assertThread("Triage Gmail", in: app)
    }

    @MainActor
    func testQuietHomeOmitsRedundantShortcutsAndEmptyUpdates() {
        for empty in [false, true] {
            let app = launchPreview(standalone: true, computerHelp: true, home: true, quietHome: true, emptyHome: empty)
            if empty {
                let starter = app.descendants(matching: .any).matching(identifier: "home-chat-starter")
                XCTAssertTrue(starter.firstMatch.waitForExistence(timeout: 5))
                XCTAssertEqual(starter.count, 1)
                XCTAssertEqual(app.staticTexts.matching(identifier: "home-chief-status").count, 1)
                let welcome = app.descendants(matching: .any).matching(identifier: "home-chief-welcome").firstMatch
                XCTAssertFalse(welcome.exists)
                XCTAssertFalse(app.staticTexts["Chief"].exists)
                XCTAssertTrue(app.buttons["home-chat-retry"].exists)
                XCTAssertFalse(app.buttons["home-chat-send"].isEnabled)
                XCTAssertTrue(app.textFields["home-chat-input"].exists)
                XCTAssertTrue(app.buttons["home-chat-send"].exists)
            } else {
                XCTAssertTrue(app.buttons["home-thread.preview-help"].waitForExistence(timeout: 5))
            }
            XCTAssertFalse(app.staticTexts["Continue"].exists)
            XCTAssertFalse(app.staticTexts["Recent chats"].exists)
            XCTAssertFalse(app.staticTexts["Shortcuts"].exists)
            XCTAssertFalse(app.buttons["computers-shortcut"].exists)
            XCTAssertFalse(app.buttons["updates-button"].exists)
            app.buttons["Settings"].tap()
            XCTAssertTrue(app.navigationBars["Settings"].waitForExistence(timeout: 5))
            let computers = app.descendants(matching: .any).matching(identifier: "settings-computers").firstMatch
            XCTAssertTrue(computers.waitForExistence(timeout: 5))
            XCTAssertEqual(computers.label, "Connect Computer")
            computers.tap()
            let cancelPairing = app.buttons["Not now"]
            XCTAssertTrue(cancelPairing.waitForExistence(timeout: 5))
            XCTAssertFalse(app.navigationBars["Computers"].exists)
            cancelPairing.tap()
            XCTAssertTrue(app.buttons["Settings"].waitForExistence(timeout: 5))
            app.buttons["Settings"].tap()
            let twin = app.descendants(matching: .any).matching(identifier: "settings-local-twin").firstMatch
            for _ in 0..<8 {
                if twin.exists && twin.isHittable { break }
                app.swipeUp()
            }
            XCTAssertTrue(twin.isHittable)
            twin.tap()
            XCTAssertTrue(app.staticTexts["Connection unknown"].waitForExistence(timeout: 5))
            XCTAssertFalse(app.buttons["Send"].exists, "Unauthenticated preview cannot open another account’s Twin")
            app.terminate()
        }
    }

    @MainActor
    func testHomeDictationAndFilePreviewLeaveSendingToUser() throws {
        let app = launchPreview(standalone: true, computerHelp: true, home: true, chiefEmpty: true)
        let mic = app.buttons["home-chat-mic"]
        let add = app.buttons["home-chat-attach"]
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 5))
        XCTAssertTrue(app.primaryTab("Home").wait(for: \.isSelected, toEqual: true, timeout: 5))
        for control in [mic, add] {
            XCTAssertTrue(control.wait(for: \.isEnabled, toEqual: true, timeout: 6))
            XCTAssertTrue(control.wait(for: \.isHittable, toEqual: true, timeout: 6))
            XCTAssertTrue(control.isEnabled)
            XCTAssertGreaterThanOrEqual(control.frame.width, 44)
            XCTAssertGreaterThanOrEqual(control.frame.height, 44)
        }
        XCTAssertEqual(mic.label, "Start dictation")
        XCTAssertEqual(add.label, "More")
        recordScreenshot("Home composer for Ken with import and mic", in: app)
        XCTAssertFalse(app.buttons["home-chat-send"].isEnabled)
        add.tap()
        XCTAssertTrue(app.buttons["Import text"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["Connect Apps"].exists)
        recordScreenshot("Paperclip actions on Home", in: app)
        let importText = app.buttons["Import text"]
        XCTAssertTrue(importText.wait(for: \.isEnabled, toEqual: true, timeout: 5))
        XCTAssertTrue(importText.wait(for: \.isHittable, toEqual: true, timeout: 5))
        importText.tap()
        XCTAssertTrue(app.buttons["Choose text file or PDF"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["Photo Library"].exists)
    }

    @MainActor
    func testUsageOpensFromSettingsAndStaysOffTheHomeBar() {
        let app = launchPreview(standalone: true, computerHelp: true, home: true, chiefEmpty: true)
        let settings = app.buttons["Settings"]
        XCTAssertTrue(settings.wait(for: \.isHittable, toEqual: true, timeout: 6))
        XCTAssertFalse(app.buttons["engine-quota"].exists)
        settings.tap()
        let usage = app.buttons["usage-and-limits"]
        let account = app.buttons["settings-account-usage"]
        XCTAssertTrue(account.wait(for: \.isHittable, toEqual: true, timeout: 5))
        XCTAssertEqual(account.label, "Balance and usage")
        XCTAssertEqual(app.buttons.matching(identifier: "settings-account-usage").count, 1)
        XCTAssertFalse(usage.exists)
        XCTAssertFalse(app.buttons["Usage and limits"].exists)
        recordScreenshot("Single account usage entry in Settings", in: app)
        account.tap()
        XCTAssertTrue(app.navigationBars["Balance and usage"].waitForExistence(timeout: 5))
        XCTAssertTrue(usage.wait(for: \.isHittable, toEqual: true, timeout: 5))
        XCTAssertTrue(usage.label.contains("API key"))
        XCTAssertTrue(usage.label.contains("Usage and limits"))
        XCTAssertGreaterThanOrEqual(usage.frame.height, 44)
        usage.tap()
        XCTAssertTrue(app.buttons["Refresh"].firstMatch.waitForExistence(timeout: 5))
        app.buttons["Close"].firstMatch.tap()
        XCTAssertTrue(usage.wait(for: \.isHittable, toEqual: true, timeout: 5))
        app.navigationBars["Balance and usage"].buttons.firstMatch.tap()
        XCTAssertTrue(account.wait(for: \.isHittable, toEqual: true, timeout: 5))
        XCTAssertFalse(usage.exists)
        let computer = launchPreview(home: true)
        computer.buttons["Settings"].firstMatch.tap()
        XCTAssertTrue(computer.buttons["usage-and-limits"].wait(for: \.isHittable, toEqual: true, timeout: 5))
        XCTAssertFalse(computer.buttons["settings-account-usage"].exists)
    }

    @MainActor
    func testActualChiefEmptyHomeCentersIdentityWithPersistentBottomComposer() async throws {
        let app = launchPreview(standalone: true, computerHelp: true, home: true, chiefEmpty: true)
        let welcome = app.descendants(matching: .any).matching(identifier: "home-chief-welcome").firstMatch
        XCTAssertTrue(welcome.waitForExistence(timeout: 6))
        XCTAssertTrue(app.staticTexts["Ken"].exists)
        XCTAssertFalse(app.staticTexts["Build your team of AI Agents"].exists)
        XCTAssertTrue(app.staticTexts["Connect AI to get started"].exists)
        XCTAssertFalse(app.buttons["review-shelf"].exists)
        XCTAssertFalse(app.buttons["engine-quota"].exists)
        XCTAssertFalse(app.buttons["usage-and-limits"].exists)
        XCTAssertFalse(app.staticTexts["StartupBot"].exists)
        XCTAssertFalse(app.buttons["home-thread.fixture-chief"].exists)
        let input = app.textFields["home-chat-input"]
        let send = app.buttons["home-chat-send"]
        let contentBottom = app.contentBottom
        XCTAssertTrue(input.exists)
        XCTAssertTrue(send.exists)
        XCTAssertGreaterThanOrEqual(send.frame.width, 44)
        XCTAssertGreaterThanOrEqual(send.frame.height, 44)
        XCTAssertGreaterThan(input.frame.minY, welcome.frame.midY)
        XCTAssertLessThanOrEqual(send.frame.maxY, contentBottom + 8)
        XCTAssertLessThan(contentBottom - send.frame.maxY, 80)
        XCTAssertFalse(send.isEnabled)
        try await enterDraft("Synthetic unsent draft", into: input, in: app)
        try await waitForDraft("Synthetic unsent draft", in: input)
        XCTAssertTrue(send.isEnabled)
        XCTAssertGreaterThanOrEqual(send.frame.height, 44)
        XCTAssertEqual(input.value as? String, "Synthetic unsent draft")
        recordScreenshot("Chief Home with keyboard and bottom composer", in: app)
        let hide = app.buttons["home-chat-hide-keyboard"]
        XCTAssertTrue(hide.exists)
        XCTAssertGreaterThanOrEqual(hide.frame.width, 44)
        XCTAssertGreaterThanOrEqual(hide.frame.height, 44)
        hide.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 5))
        XCTAssertEqual(input.value as? String, "Synthetic unsent draft")
        input.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        app.staticTexts["Connect AI to get started"].tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 5))
        XCTAssertEqual(input.value as? String, "Synthetic unsent draft")
        XCTAssertTrue(app.primaryTab("AI Agents").isHittable)
    }

    @MainActor
    func testSingleThreadOpensDirectlyAndKeepsActionsBesideTheBot() {
        let app = launchPreview(standalone: true, computerHelp: true, home: true, chiefEmpty: true)
        app.primaryTab("AI Agents").tap()
        let ken = app.buttons["roster-bot.fixture-chief"]
        let toggle = app.buttons["threads-toggle.fixture-chief"]
        XCTAssertTrue(ken.waitForExistence(timeout: 5))
        XCTAssertTrue(toggle.isHittable)
        XCTAssertGreaterThanOrEqual(toggle.frame.width, 44)
        XCTAssertGreaterThanOrEqual(toggle.frame.height, 44)
        XCTAssertTrue(ken.frame.minY <= toggle.frame.midY && toggle.frame.midY <= ken.frame.maxY)
        XCTAssertFalse(app.staticTexts["Threads"].exists)
        recordScreenshot("Single bot compact", in: app)
        toggle.tap()
        XCTAssertTrue(app.buttons["New thread with Ken"].wait(for: \.isHittable, toEqual: true, timeout: 5))
        XCTAssertFalse(app.buttons["thread.fixture-chief"].exists)
        XCTAssertFalse(app.staticTexts["Untitled thread"].exists)
        XCTAssertTrue(ken.isHittable)
        XCTAssertTrue(app.buttons["Manage Ken's threads"].isHittable)
        XCTAssertFalse(app.staticTexts["Threads"].exists)
        recordScreenshot("Single bot expanded", in: app)
        toggle.tap()
        ken.tap()
        assertThread("Ken", in: app)
    }

    @MainActor
    func testCanonicalChiefChatHeaderUsesKenAndKeepsCustomThreadRoutes() {
        let app = launchPreview(standalone: true, computerHelp: true, home: true,
                                chiefEmpty: true, chiefLegacyTitle: true)
        app.primaryTab("AI Agents").tap()
        let ken = app.buttons["roster-bot.fixture-chief"]
        XCTAssertTrue(ken.waitForExistence(timeout: 5))
        XCTAssertTrue(ken.label.contains("Ken"))
        XCTAssertFalse(ken.label.contains("CEO"))
        ken.tap()
        assertThread("Ken", in: app)
        let header = app.buttons["thread-switcher"]
        let back = app.buttons["chat-back"]
        XCTAssertGreaterThanOrEqual(header.frame.height, 44)
        XCTAssertGreaterThanOrEqual(header.frame.width, 44)
        XCTAssertGreaterThanOrEqual(back.frame.height, 44)
        XCTAssertGreaterThanOrEqual(back.frame.width, 44)
        XCTAssertFalse(app.staticTexts["StartupBot"].exists)
        let input = app.descendants(matching: .any).matching(identifier: "message-input").firstMatch
        XCTAssertTrue(input.exists)
        recordScreenshot("Canonical mobile Ken chat with compact header", in: app)
        selectThread("fixture-custom-thread", title: "Custom project", in: app)
        XCTAssertTrue(header.isHittable)
        XCTAssertTrue(input.exists)
        back.tap()
        XCTAssertTrue(app.buttons["threads-toggle.fixture-chief"].waitForExistence(timeout: 5))
    }

    @MainActor
    func testNativeAITabIconTracksOptionalChiefAvatarSelection() throws {
        let app = launchPreview(standalone: true, computerHelp: true, home: true, chiefEmpty: true)
        let avatar = app.buttons["home-chief-avatar-edit"]
        let tab = app.primaryTab("AI Agents")
        XCTAssertTrue(avatar.waitForExistence(timeout: 6))
        func select(_ animal: String) {
            avatar.tap()
            let choose = app.buttons["chief-avatar-choose"]
            XCTAssertTrue(choose.waitForExistence(timeout: 6))
            choose.tap()
            let filter = app.textFields["animal-filter"]
            XCTAssertTrue(filter.waitForExistence(timeout: 6))
            filter.tap()
            filter.typeText(animal)
            let option = app.buttons["animal-choice-animal-" + animal]
            XCTAssertTrue(option.waitForExistence(timeout: 6))
            option.tap()
            XCTAssertTrue(choose.waitForExistence(timeout: 6))
            app.buttons["Done"].tap()
            XCTAssertTrue(avatar.waitForExistence(timeout: 6))
            XCTAssertTrue(tab.wait(for: \.isHittable, toEqual: true, timeout: 6))
        }
        select("cat")
        let catImage = tab.screenshot().pngRepresentation
        let cat = try tabSignature(tab)
        select("dog")
        let dogImage = tab.screenshot().pngRepresentation
        XCTAssertNotEqual(catImage, dogImage, "The actual native AI Agents tab image must update")
        let dog = try tabSignature(tab)
        let different = iconDistance(cat, dog)
        XCTAssertGreaterThan(different, 4, "Two chosen mascots should be visibly distinct on the actual AI Agents tab: " + String(different))
        app.terminate()
        XCTAssertTrue(app.wait(for: .notRunning, timeout: 10))
        app.launch()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 8))
        XCTAssertTrue(app.buttons["home-chief-avatar-edit"].waitForExistence(timeout: 8))
        let restoredTab = app.primaryTab("AI Agents")
        // UIKit can publish the tab before it has an on-screen activation point.
        var previousFrame = CGRect.null
        let laidOut = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            guard restoredTab.exists else { previousFrame = .null; return false }
            let frame = restoredTab.frame
            defer { previousFrame = frame }
            return !frame.isEmpty && frame == previousFrame && app.frame.contains(frame)
        }, object: nil)
        wait(for: [laidOut], timeout: 5)
        XCTAssertTrue(restoredTab.wait(for: \.isHittable, toEqual: true, timeout: 5))
        var repeated = try tabSignature(restoredTab)
        if iconDistance(repeated, dog) >= different * 0.5 {
            let loaded = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                if let next = try? tabSignature(restoredTab) { repeated = next }
                return iconDistance(repeated, dog) < different * 0.5
            }, object: nil)
            _ = XCTWaiter.wait(for: [loaded], timeout: 5)
        }
        let toDog = iconDistance(dog, repeated), toCat = iconDistance(cat, repeated)
        print("DECODED_TAB_MASCOT cat_dog=\(different), relaunch_dog=\(toDog), relaunch_cat=\(toCat)")
        XCTAssertLessThan(toDog, toCat * 0.5)
        XCTAssertLessThan(toDog, min(15, different * 0.5))
        avatar.tap()
        if app.buttons["Default"].waitForExistence(timeout: 4) { app.buttons["Default"].tap() }
        app.buttons["Done"].tap()
    }

    @MainActor
    func testMissingChiefKeepsHomeDraftAndExposesDistinctAccessibleControls() async throws {
        let app = launchPreview(standalone: true, home: true)
        let input = app.textFields["home-chat-input"]
        XCTAssertTrue(input.waitForExistence(timeout: 5))
        let send = app.buttons["home-chat-send"]
        let retry = app.buttons["home-chat-retry"]
        for control in [send, retry] {
            XCTAssertTrue(control.exists)
            XCTAssertGreaterThanOrEqual(control.frame.width, 44)
            XCTAssertGreaterThanOrEqual(control.frame.height, 44)
        }
        XCTAssertFalse(send.isEnabled)
        XCTAssertFalse(app.buttons["home-chat-attach"].isEnabled)
        XCTAssertFalse(app.buttons["home-chat-mic"].isEnabled)
        guard try await app.hasStableVisibleFrame(input), input.isEnabled else {
            return XCTFail("The unassigned Chief composer must be visible and enabled")
        }
        let draft = "Offline QA draft 42"
        try await enterDraft(draft, into: input, in: app)
        try await waitForDraft(draft, in: input)
        XCTAssertEqual(input.value as? String, draft)
        XCTAssertFalse(send.isEnabled, "An unassigned Chief must not receive this draft")
        app.buttons["open-roster-search"].tap()
        XCTAssertTrue(app.textFields["roster-search"].waitForExistence(timeout: 5))
        app.buttons["Cancel"].tap()
        XCTAssertEqual(input.value as? String, draft)
        app.primaryTab("Connect").tap()
        let add = app.buttons["hub-add-app"]
        XCTAssertTrue(add.waitForExistence(timeout: 5))
        XCTAssertFalse(app.textFields["connector-catalog-search"].exists)
        add.tap()
        XCTAssertTrue(app.textFields["connector-catalog-search"].waitForExistence(timeout: 5))
        app.navigationBars["Connect Apps"].buttons.element(boundBy: 0).tap()
        app.primaryTab("Home").tap()
        XCTAssertEqual(input.value as? String, draft)
    }

    @MainActor
    func testUpdatesKeepSiblingThreadsSeparate() {
        let app = launchPreview(home: true)
        XCTAssertFalse(app.buttons["updates-button"].exists, "Home no longer duplicates the activity control")
        let hub = app.primaryTab("utility-hub-tab")
        let connect = hub.exists ? hub : app.primaryTab("Connect")
        XCTAssertTrue(connect.wait(for: \.isHittable, toEqual: true, timeout: 5))
        XCTAssertTrue(connect.wait(for: \.isEnabled, toEqual: true, timeout: 5))
        connect.tap()
        let utilities = app.buttons["hub-utilities"]
        XCTAssertTrue(utilities.wait(for: \.isHittable, toEqual: true, timeout: 5))
        XCTAssertTrue(utilities.wait(for: \.isEnabled, toEqual: true, timeout: 5))
        utilities.tap()
        let updates = app.buttons["updates-button"]
        XCTAssertTrue(updates.waitForExistence(timeout: 5))
        XCTAssertGreaterThanOrEqual(updates.frame.height, 44)
        XCTAssertLessThan(updates.frame.height, 96, "The Updates control must leave space for the thread list")
        updates.tap()
        let close = app.buttons["updates-close"]
        XCTAssertTrue(close.waitForExistence(timeout: 5))
        XCTAssertGreaterThanOrEqual(close.frame.height, 44)
        close.tap()
        XCTAssertTrue(close.waitForNonExistence(timeout: 5))
        XCTAssertTrue(updates.waitForExistence(timeout: 5))
        updates.tap()
        let gmail = app.buttons["update-preview-gmail"]
        let iCloud = app.buttons["update-preview-icloud"]
        let weekend = app.buttons["update-preview-weekend"]
        XCTAssertTrue(gmail.waitForExistence(timeout: 5))
        XCTAssertTrue(iCloud.exists)
        XCTAssertTrue(weekend.exists)
        XCTAssertTrue(gmail.label.contains("Triage Gmail"))
        XCTAssertTrue(iCloud.label.contains("Triage iCloud"))
        XCTAssertTrue(weekend.label.contains("Plan weekend"))
        XCTAssertFalse(app.buttons["update-preview-routine"].exists)
        XCTAssertTrue(app.staticTexts["3 active"].exists)
        if !iCloud.isHittable { app.swipeUp() }
        recordScreenshot("Separate updates for sibling threads", in: app)
        iCloud.tap()
        assertThread("Triage iCloud", in: app)
    }

    @MainActor
    private func enterDraftWithDisclosure(_ draft: String, into input: XCUIElement, in app: XCUIApplication,
                                          file: StaticString = #filePath, line: UInt = #line) async throws {
        // On iOS 26.2, XCTest can drop the rest of a typing event as the inline disclosure appears.
        let first = String(draft.prefix(1))
        try await enterDraft(first, into: input, in: app, file: file, line: line)
        try await waitForDraft(first, in: input, file: file, line: line)
        app.typeText(String(draft.dropFirst()))
        try await waitForDraft(draft, in: input, file: file, line: line)
    }

    @MainActor
    private func enterDraft(_ draft: String, into input: XCUIElement, in app: XCUIApplication,
                            file: StaticString = #filePath, line: UInt = #line) async throws {
        guard try await app.hasStableVisibleFrame(input, requireHitTarget: true) else {
            XCTFail("The composer is not ready for input", file: file, line: line)
            return
        }
        input.tap()
        guard app.keyboards.firstMatch.waitForExistence(timeout: 10) else {
            let fieldState = input.exists ? "frame=\(input.frame) focus=\(input.hasFocus)" : "field disappeared"
            let hideVisible = app.buttons["home-chat-hide-keyboard"].exists
            XCTFail("Tapping the composer did not open the software keyboard. \(fieldState) hideControl=\(hideVisible)",
                    file: file, line: line)
            return
        }
        // Keyboard presentation can replace the SwiftUI field's accessibility snapshot.
        // Type once through the first responder, then verify the complete draft in the composer.
        app.typeText(draft)
    }

    @MainActor
    private func waitForDraft(_ text: String, in input: XCUIElement, timeout: Duration = .seconds(15),
                              file: StaticString = #filePath, line: UInt = #line) async throws {
        // A failed element predicate can spend the whole wait capturing the accessibility tree.
        let deadline = ContinuousClock.now.advanced(by: timeout)
        var value = input.value as? String
        while value != text && ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(200))
            value = input.value as? String
        }
        XCTAssertEqual(value, text, file: file, line: line)
        XCTAssertLessThanOrEqual(ContinuousClock.now, deadline, file: file, line: line)
    }

    #if MOBILE_CHAT_FIXTURE
    @MainActor
    func testCompanyOnlyInSettingsOpensDirectoryAndKeepsHomeDraft() async throws {
        for count in [0, 1, 3] {
            let app = launchPreview(standalone: true, computerHelp: count <= 1, home: true,
                                    quietHome: count == 1, chiefEmpty: count == 0, companyCount: count)
            let row = app.buttons["settings-company"]
            XCTAssertFalse(app.buttons["home-company"].exists)
            XCTAssertFalse(row.exists)
            XCTAssertFalse(app.buttons["Business profiles"].exists)
            if count > 0 {
                let recent = app.buttons[count == 1 ? "home-thread.preview-help" : "home-thread.preview-gmail"]
                XCTAssertTrue(recent.waitForExistence(timeout: 5))
            }
            recordScreenshot("Home without a company entry and \(count) recent chats", in: app)
            let draft = "Synthetic draft"
            let input = app.textFields["home-chat-input"]
            if count == 0 {
                try await enterDraft(draft, into: input, in: app)
                try await waitForDraft(draft, in: input)
                app.buttons["home-chat-hide-keyboard"].tap()
                XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 5))
            }
            app.buttons["Settings"].firstMatch.tap()
            let settings = app.navigationBars["Settings"]
            XCTAssertTrue(settings.waitForExistence(timeout: 5))
            XCTAssertTrue(row.wait(for: \.isHittable, toEqual: true, timeout: 5))
            XCTAssertEqual(row.label, "Business profiles")
            XCTAssertEqual(app.buttons.matching(identifier: "settings-company").count, 1)
            XCTAssertGreaterThanOrEqual(row.frame.height, 44)
            recordScreenshot("Settings business profiles", in: app)
            row.tap()
            let bar = app.navigationBars["Business profiles"]
            XCTAssertTrue(bar.waitForExistence(timeout: 5))
            let create = app.buttons["company-create"]
            XCTAssertTrue(create.wait(for: \.isHittable, toEqual: true, timeout: 5))
            XCTAssertEqual(create.label, "Create")
            let profileActions = app.buttons.matching(NSPredicate(format: "label == %@ AND identifier != %@", "Create", "agents-create-menu"))
            XCTAssertEqual(profileActions.count, 1)
            let first = app.buttons["Maple Studio"]
            XCTAssertEqual(first.exists, count > 0)
            if count > 0 { XCTAssertLessThanOrEqual(create.frame.maxY, first.frame.minY + 1) }
            XCTAssertEqual(app.staticTexts["Nothing to show yet"].exists, count == 0)
            let search = app.textFields["company-search"]
            XCTAssertEqual(search.exists, count > 1)
            recordScreenshot("Company directory with \(count) entries", in: app)
            if count == 0 {
                create.tap()
                let name = app.textFields["company-name"]
                XCTAssertTrue(name.waitForExistence(timeout: 5))
                try await enterDraft("Orchard Studio", into: name, in: app)
                try await waitForDraft("Orchard Studio", in: name)
                recordScreenshot("New business profile with an unsaved name", in: app)
                bar.buttons["Back"].tap()
                let resume = app.buttons["company-resume"]
                XCTAssertTrue(resume.wait(for: \.isHittable, toEqual: true, timeout: 5))
                XCTAssertFalse(create.exists)
                let discard = app.buttons["company-discard-creation"]
                XCTAssertGreaterThanOrEqual(discard.frame.height, 44)
                discard.tap()
                app.alerts.firstMatch.buttons["Cancel"].tap()
                resume.tap()
                try await waitForDraft("Orchard Studio", in: name)
                bar.buttons["Back"].tap()
                discard.tap()
                app.alerts.firstMatch.buttons["Discard changes"].tap()
                XCTAssertTrue(create.wait(for: \.isHittable, toEqual: true, timeout: 5))
                XCTAssertFalse(resume.exists)
                create.tap()
                XCTAssertTrue(name.wait(for: \.isHittable, toEqual: true, timeout: 5))
                XCTAssertNotEqual(name.value as? String, "Orchard Studio")
                try await enterDraft("Orchard Studio", into: name, in: app)
                try await waitForDraft("Orchard Studio", in: name)
            }
            if count > 1 {
                try await enterDraft("River", into: search, in: app)
                XCTAssertTrue(app.buttons["Maple Studio"].waitForNonExistence(timeout: 5))
                XCTAssertTrue(app.buttons["River Studio"].exists)
            }
            bar.buttons["Done"].tap()
            if count == 0 {
                let alert = app.alerts.firstMatch
                XCTAssertTrue(alert.buttons["Cancel"].waitForExistence(timeout: 5))
                alert.buttons["Cancel"].tap()
                let name = app.textFields["company-name"]
                XCTAssertTrue(name.waitForExistence(timeout: 5))
                XCTAssertEqual(name.value as? String, "Orchard Studio")
                bar.buttons["Done"].tap()
                XCTAssertTrue(alert.buttons["Discard changes"].waitForExistence(timeout: 5))
                alert.buttons["Discard changes"].tap()
            }
            XCTAssertTrue(row.wait(for: \.isHittable, toEqual: true, timeout: 5))
            settings.buttons.firstMatch.tap()
            XCTAssertTrue(row.waitForNonExistence(timeout: 5))
            XCTAssertFalse(app.buttons["Business profiles"].exists)
            if count == 0 {
                XCTAssertEqual(input.value as? String, draft)
                app.primaryTab("AI Agents").tap()
                XCTAssertTrue(app.buttons["roster-bot.fixture-chief"].waitForExistence(timeout: 5))
                XCTAssertFalse(app.buttons["agents-workspace-switch"].exists)
                XCTAssertFalse(app.buttons["home-company"].exists)
                XCTAssertFalse(row.exists)
                XCTAssertFalse(app.buttons["Business profiles"].exists)
            } else if count == 1 {
                app.buttons["Settings"].firstMatch.tap()
                XCTAssertTrue(row.wait(for: \.isHittable, toEqual: true, timeout: 5))
                row.tap()
                XCTAssertTrue(bar.waitForExistence(timeout: 5))
                app.terminate()
                app.launch()
                XCTAssertTrue(app.buttons["home-thread.preview-help"].waitForExistence(timeout: 10))
                XCTAssertTrue(app.primaryTab("Home").isSelected)
                XCTAssertFalse(bar.exists)
                XCTAssertFalse(row.exists)
                XCTAssertFalse(app.buttons["home-company"].exists)
                XCTAssertFalse(app.buttons["Business profiles"].exists)
                recordScreenshot("Home after relaunch from business profiles", in: app)
            }
        }
        let computer = launchPreview(home: true)
        XCTAssertFalse(computer.buttons["home-company"].exists)
        computer.buttons["Settings"].firstMatch.tap()
        XCTAssertTrue(computer.navigationBars["Settings"].waitForExistence(timeout: 5))
        XCTAssertFalse(computer.buttons["settings-company"].exists)
    }

    @MainActor
    func testVietnameseBusinessProfilesFromSettingsOpensAndReturnsToDirectory() {
        let app = launchPreview(standalone: true, home: true, companyCount: 1, vietnamese: true)
        let row = app.buttons["settings-company"]
        XCTAssertFalse(row.exists)
        XCTAssertFalse(app.buttons["Hồ sơ kinh doanh"].exists)
        app.buttons["Cài đặt"].firstMatch.tap()
        let settings = app.navigationBars["Cài đặt"]
        XCTAssertTrue(settings.waitForExistence(timeout: 5))
        XCTAssertTrue(row.wait(for: \.isHittable, toEqual: true, timeout: 5))
        XCTAssertEqual(row.label, "Hồ sơ kinh doanh")
        row.tap()
        let bar = app.navigationBars["Hồ sơ kinh doanh"]
        XCTAssertTrue(bar.waitForExistence(timeout: 5))
        let profile = app.buttons["Maple Studio"]
        XCTAssertTrue(profile.wait(for: \.isHittable, toEqual: true, timeout: 5))
        XCTAssertEqual(app.buttons["company-create"].label, "Tạo")
        profile.tap()
        XCTAssertTrue(app.buttons["Tạm dừng"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Maple Studio"].exists)
        recordScreenshot("Vietnamese business profile opened from Settings", in: app)
        bar.buttons["Quay lại"].tap()
        XCTAssertTrue(profile.wait(for: \.isHittable, toEqual: true, timeout: 5))
        bar.buttons["Xong"].tap()
        XCTAssertTrue(row.wait(for: \.isHittable, toEqual: true, timeout: 5))
        settings.buttons.firstMatch.tap()
        XCTAssertTrue(row.waitForNonExistence(timeout: 5))
        app.primaryTab("AI Agents").tap()
        XCTAssertTrue(app.buttons["threads-toggle.preview-pepper"].waitForExistence(timeout: 5))
        XCTAssertFalse(row.exists)
        XCTAssertFalse(app.buttons["Hồ sơ kinh doanh"].exists)
    }

    @MainActor
    func testVietnameseRegistrationDistinguishesDuplicateProfilesAndConfirmsClear() async throws {
        let app = launchPreview(standalone: true, home: true, companyCount: 3, vietnamese: true,
                                companyAccess: "-company-duplicates")
        app.buttons["Cài đặt"].firstMatch.tap()
        let entry = app.buttons["settings-company"]
        XCTAssertTrue(entry.wait(for: \.isHittable, toEqual: true, timeout: 5))
        entry.tap()
        let bar = app.navigationBars["Hồ sơ kinh doanh"]
        let details = app.buttons["company-registration"]
        let save = app.buttons["registration-save"]
        let done = app.buttons["registration-done"]
        let name = app.textFields["registration-name"]
        let date = app.textFields["registration-date"]
        let clear = app.buttons["registration-clear"]
        let literal = "Maple Studio · #1"
        let first = "Maple Studio · #2"
        let second = "Maple Studio · #3"
        func open(_ title: String) {
            let row = app.buttons[title]
            XCTAssertTrue(row.wait(for: \.isHittable, toEqual: true, timeout: 5))
            row.tap()
            XCTAssertTrue(details.wait(for: \.isHittable, toEqual: true, timeout: 5))
            XCTAssertTrue(app.staticTexts[title].exists)
            XCTAssertEqual(details.label, "Đăng ký kinh doanh và giấy phép")
            details.tap()
            XCTAssertTrue(name.wait(for: \.isHittable, toEqual: true, timeout: 5))
            XCTAssertTrue(app.staticTexts[title].exists)
        }
        func back() {
            done.tap()
            XCTAssertTrue(details.wait(for: \.isHittable, toEqual: true, timeout: 5))
            XCTAssertFalse(app.staticTexts["Maple Legal"].exists)
            bar.buttons["Quay lại"].tap()
        }
        open(literal)
        XCTAssertFalse(clear.exists)
        back()
        open(second)
        XCTAssertEqual(name.label, "Tên pháp lý (bắt buộc)")
        XCTAssertEqual(app.textFields["registration-number"].label, "Số đăng ký kinh doanh hoặc số giấy phép")
        XCTAssertEqual(app.textFields["registration-authority"].label, "Cơ quan cấp")
        XCTAssertEqual(date.label, "Ngày cấp (YYYY-MM-DD)")
        XCTAssertEqual(save.label, "Lưu")
        XCTAssertFalse(save.isEnabled)
        recordScreenshot("Vietnamese registration form for a duplicate business name", in: app)
        try await enterDraft("Maple Legal", into: name, in: app)
        try await waitForDraft("Maple Legal", in: name)
        app.typeText("\n")
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 5))
        done.tap()
        let alert = app.alerts.firstMatch
        XCTAssertTrue(alert.buttons["Hủy"].waitForExistence(timeout: 5))
        alert.buttons["Hủy"].tap()
        try await waitForDraft("Maple Legal", in: name)
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 5))
        try await enterDraft("2024-02-2", into: date, in: app)
        try await waitForDraft("2024-02-2", in: date)
        XCTAssertFalse(save.isEnabled)
        XCTAssertTrue(app.staticTexts["registration-invalid-date"].exists)
        app.typeText("9")
        try await waitForDraft("2024-02-29", in: date)
        XCTAssertTrue(save.wait(for: \.isEnabled, toEqual: true, timeout: 5))
        save.tap()
        XCTAssertTrue(clear.waitForExistence(timeout: 5))
        back()
        open(first)
        XCTAssertFalse(save.isEnabled)
        XCTAssertFalse(clear.exists)
        XCTAssertNotEqual(name.value as? String, "Maple Legal")
        back()
        open(second)
        try await waitForDraft("Maple Legal", in: name)
        try await waitForDraft("2024-02-29", in: date)
        for _ in 0..<3 where !clear.isHittable { app.swipeUp() }
        clear.tap()
        XCTAssertTrue(alert.staticTexts[second].waitForExistence(timeout: 5))
        alert.buttons["Hủy"].tap()
        XCTAssertTrue(clear.wait(for: \.isHittable, toEqual: true, timeout: 5))
        clear.tap()
        XCTAssertTrue(alert.buttons["Xóa"].waitForExistence(timeout: 5))
        alert.buttons["Xóa"].tap()
        XCTAssertTrue(clear.waitForNonExistence(timeout: 5))
        back()
        open(second)
        XCTAssertFalse(clear.exists)
        XCTAssertNotEqual(name.value as? String, "Maple Legal")
    }

    @MainActor
    func testRegistrationConflictNeedsExplicitRefreshAndDraftDiscard() async throws {
        let app = launchPreview(standalone: true, home: true, companyCount: 1, companyAccess: "-company-conflict")
        app.buttons["Settings"].firstMatch.tap()
        app.buttons["settings-company"].tap()
        let profile = app.buttons["Maple Studio"]
        XCTAssertTrue(profile.wait(for: \.isHittable, toEqual: true, timeout: 5))
        profile.tap()
        let details = app.buttons["company-registration"]
        XCTAssertTrue(details.wait(for: \.isHittable, toEqual: true, timeout: 5))
        details.tap()
        let name = app.textFields["registration-name"]
        try await enterDraft("Local edit", into: name, in: app)
        try await waitForDraft("Local edit", in: name)
        app.buttons["registration-save"].tap()
        let refresh = app.buttons["registration-refresh"]
        XCTAssertTrue(refresh.wait(for: \.isHittable, toEqual: true, timeout: 5))
        XCTAssertTrue(app.staticTexts["Registration details changed. Refresh to review them."].exists)
        XCTAssertFalse(app.buttons["registration-save"].exists)
        let local = app.descendants(matching: .any)["registration-draft-name"]
        let latest = app.descendants(matching: .any)["registration-latest-name"]
        XCTAssertEqual(local.label, "Local edit")
        XCTAssertEqual(latest.label, "Other edit")
        XCTAssertFalse(name.exists)
        XCTAssertFalse(app.buttons["registration-clear"].exists)
        app.buttons["registration-done"].tap()
        let cancel = app.alerts.firstMatch.buttons["Cancel"]
        XCTAssertTrue(cancel.waitForExistence(timeout: 5))
        cancel.tap()
        XCTAssertTrue(refresh.wait(for: \.isHittable, toEqual: true, timeout: 5))
        XCTAssertEqual(local.label, "Local edit")
        refresh.tap()
        let discard = app.alerts.firstMatch.buttons["Discard changes"]
        XCTAssertTrue(discard.waitForExistence(timeout: 5))
        discard.tap()
        XCTAssertTrue(name.waitForExistence(timeout: 5))
        try await waitForDraft("Other edit", in: name)
        XCTAssertFalse(local.exists)
        XCTAssertFalse(latest.exists)
        XCTAssertFalse(app.buttons["registration-save"].isEnabled)
    }

    @MainActor
    func testPausedRegistrationAndMemoryKeepTheirDraftUntilExplicitSaveAfterResume() async throws {
        for editor in ["registration", "memory"] {
            let app = launchPreview(standalone: true, home: true, companyCount: 1, companyAccess: "-company-pause-on-save")
            @MainActor func tap(_ button: XCUIElement) async throws {
                guard try await app.hasStableVisibleFrame(button, requireHitTarget: true),
                      button.wait(for: \.isEnabled, toEqual: true, timeout: 5) else {
                    return XCTFail("Control not ready: \(button.identifier)")
                }
                button.tap()
            }
            try await tap(app.buttons["Settings"].firstMatch)
            try await tap(app.buttons["settings-company"])
            try await tap(app.buttons["Maple Studio"])
            let open = app.buttons["company-" + editor]
            try await tap(open)
            if editor == "memory" { try await tap(app.buttons["Opening hours"]) }
            let input = app.textFields[editor == "memory" ? "memory-location" : "registration-name"]
            let value = "Local draft"
            try await enterDraft(value, into: input, in: app)
            try await waitForDraft(value, in: input)
            let save = app.buttons[editor + "-save"]
            XCTAssertTrue(save.isEnabled)
            try await tap(save)
            if editor == "memory" { try await tap(app.buttons["memory-refresh"]) }
            let back = app.buttons[editor + "-keep-draft"]
            XCTAssertTrue(back.waitForExistence(timeout: 5))
            XCTAssertFalse(save.exists)
            try await tap(back)
            let profile = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Maple Studio")).firstMatch
            try await tap(profile)
            try await tap(app.buttons["Resume"])
            XCTAssertTrue(app.buttons["Pause"].waitForExistence(timeout: 5))
            try await tap(open)
            if editor == "memory" { try await tap(app.buttons["Private draft"]) }
            XCTAssertTrue(input.waitForExistence(timeout: 5))
            try await waitForDraft(value, in: input)
            XCTAssertFalse(back.exists)
            XCTAssertTrue(save.isEnabled)
            try await tap(save)
            if editor == "memory" {
                XCTAssertTrue(app.buttons["Opening hours"].waitForExistence(timeout: 5))
                XCTAssertFalse(app.buttons["Private draft"].exists)
            } else {
                XCTAssertTrue(app.descendants(matching: .any)["registration-updated"].waitForExistence(timeout: 5))
                XCTAssertFalse(save.isEnabled)
            }
        }
    }

    @MainActor
    func testCompanyRefreshAfterHistoryErasureReadsOnlyTheNewDirectory() async throws {
        for mode in ["-company-erased-before-open", "-company-erased-before-save"] {
            let app = launchPreview(standalone: true, home: true, companyCount: 1, companyAccess: mode)
            app.buttons["Settings"].firstMatch.tap()
            let entry = app.buttons["settings-company"]
            XCTAssertTrue(entry.wait(for: \.isHittable, toEqual: true, timeout: 5))
            entry.tap()
            let profile = app.buttons["Maple Studio"]
            XCTAssertTrue(profile.wait(for: \.isHittable, toEqual: true, timeout: 5))
            profile.tap()
            if mode == "-company-erased-before-save" {
                let registration = app.buttons["company-registration"]
                XCTAssertTrue(registration.wait(for: \.isHittable, toEqual: true, timeout: 5))
                registration.tap()
                let name = app.textFields["registration-name"]
                try await enterDraft("Transient edit", into: name, in: app)
                try await waitForDraft("Transient edit", in: name)
                app.buttons["registration-save"].tap()
            }
            let refresh = app.buttons["company-directory-refresh"]
            XCTAssertTrue(refresh.wait(for: \.isHittable, toEqual: true, timeout: 5))
            XCTAssertFalse(app.textFields["registration-name"].exists)
            XCTAssertFalse(profile.exists)
            refresh.tap()
            XCTAssertTrue(app.staticTexts["Nothing to show yet"].waitForExistence(timeout: 5))
            XCTAssertTrue(app.buttons["company-create"].isHittable)
            XCTAssertFalse(profile.exists)
            XCTAssertFalse(app.buttons["company-registration"].exists)
            app.navigationBars["Business profiles"].buttons["Done"].tap()
            XCTAssertTrue(entry.wait(for: \.isHittable, toEqual: true, timeout: 5))
        }
    }

    @MainActor
    func testBasicBusinessProfilesOfferOnlyPermittedManagementAndRenameInPlace() async throws {
        for mode in ["-company-profiles-only", "-company-live-plan"] {
            let app = launchPreview(standalone: true, home: true, companyCount: 1, companyAccess: mode)
            app.buttons["Settings"].firstMatch.tap()
            let entry = app.buttons["settings-company"]
            XCTAssertTrue(entry.wait(for: \.isHittable, toEqual: true, timeout: 5))
            entry.tap()
            let profile = app.buttons["Maple Studio"]
            XCTAssertTrue(profile.wait(for: \.isHittable, toEqual: true, timeout: 5))
            XCTAssertTrue(app.buttons["company-create"].isHittable)
            profile.tap()
            XCTAssertTrue(app.buttons["company-registration"].wait(for: \.isHittable, toEqual: true, timeout: 5))
            XCTAssertFalse(app.buttons["ken-plan"].exists)
            XCTAssertFalse(app.buttons["company-accept-brief"].exists)
            XCTAssertFalse(app.staticTexts["Internal drafts only. No paid AI or sending."].exists)
            XCTAssertFalse(app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Competitors")).firstMatch.exists)
            let rename = app.buttons["company-rename"]
            if mode == "-company-live-plan" {
                XCTAssertFalse(rename.exists)
                XCTAssertFalse(app.buttons["Pause"].exists)
                XCTAssertFalse(app.buttons["Resume"].exists)
                continue
            }
            XCTAssertTrue(app.buttons["Pause"].isHittable)
            rename.tap()
            let input = app.textFields["company-rename-name"]
            XCTAssertTrue(input.wait(for: \.isHittable, toEqual: true, timeout: 5))
            let save = app.buttons["company-rename-save"]
            XCTAssertFalse(save.isEnabled)
            input.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)).tap()
            XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
            app.typeText(" Ltd")
            try await waitForDraft("Maple Studio Ltd", in: input)
            XCTAssertTrue(save.isEnabled)
            save.tap()
            XCTAssertTrue(app.buttons["Maple Studio Ltd"].wait(for: \.isHittable, toEqual: true, timeout: 5))
            XCTAssertFalse(profile.exists)
        }
    }

    @MainActor
    func testCompanyMemoryRetainsConfirmationUntilRefreshSucceeds() async throws {
        let app = launchPreview(standalone: true, home: true, companyCount: 1, companyAccess: "-company-refresh-conflict")
        app.buttons["Settings"].firstMatch.tap()
        let entry = app.buttons["settings-company"]
        XCTAssertTrue(entry.wait(for: \.isHittable, toEqual: true, timeout: 5))
        entry.tap()
        let company = app.buttons["Maple Studio"]
        XCTAssertTrue(company.wait(for: \.isHittable, toEqual: true, timeout: 5))
        company.tap()
        let memory = app.buttons["company-memory"]
        XCTAssertTrue(memory.wait(for: \.isHittable, toEqual: true, timeout: 5))
        func reveal(_ element: XCUIElement) -> Bool {
            for _ in 0..<6 where !element.isHittable { app.swipeUp(velocity: .slow) }
            return element.wait(for: \.isHittable, toEqual: true, timeout: 5)
        }
        func refreshConfirmedChange() {
            let refresh = app.buttons["memory-refresh"]
            for _ in 0..<2 {
                XCTAssertTrue(refresh.wait(for: \.isHittable, toEqual: true, timeout: 5))
                let confirmation = app.descendants(matching: .any)["memory-write-confirmed"]
                XCTAssertTrue(confirmation.exists)
                XCTAssertEqual(confirmation.label, "Updated")
                XCTAssertFalse(app.buttons["memory-save"].exists)
                XCTAssertFalse(app.buttons["memory-delete"].exists)
                refresh.tap()
            }
        }
        memory.tap()
        let note = app.buttons["Opening hours"]
        XCTAssertTrue(note.wait(for: \.isHittable, toEqual: true, timeout: 5))
        note.tap()
        let share = app.switches["memory-approve"].firstMatch
        guard reveal(share) else { return XCTFail("Company note sharing switch is not reachable") }
        let edge = share.coordinate(withNormalizedOffset: CGVector(dx: 1, dy: 0.5))
        edge.withOffset(CGVector(dx: -min(share.frame.width / 2, 32), dy: 0)).tap()
        let save = app.buttons["memory-save"]
        XCTAssertTrue(save.wait(for: \.isEnabled, toEqual: true, timeout: 5))
        save.tap()
        refreshConfirmedChange()
        XCTAssertTrue(note.wait(for: \.isHittable, toEqual: true, timeout: 5))
        note.tap()
        let delete = app.buttons["memory-delete"]
        guard reveal(delete) else { return XCTFail("Delete is not reachable") }
        delete.tap()
        app.alerts.firstMatch.buttons["Delete"].tap()
        refreshConfirmedChange()
        XCTAssertTrue(app.staticTexts["Nothing to show yet"].waitForExistence(timeout: 5))
        XCTAssertFalse(note.exists)
    }

    @MainActor
    func testCompanyKenQuestionSurvivesMemoryChangeAndOversizedRequest() async throws {
        let app = launchPreview(standalone: true, home: true, companyCount: 1, companyAccess: "-company-memory-limit")
        app.buttons["Settings"].firstMatch.tap()
        let entry = app.buttons["settings-company"]
        XCTAssertTrue(entry.wait(for: \.isHittable, toEqual: true, timeout: 5))
        entry.tap()
        let company = app.buttons["Maple Studio"]
        XCTAssertTrue(company.wait(for: \.isHittable, toEqual: true, timeout: 5))
        company.tap()
        let memory = app.buttons["company-memory"]
        XCTAssertTrue(memory.wait(for: \.isHittable, toEqual: true, timeout: 5))
        func reveal(_ element: XCUIElement) -> Bool {
            for _ in 0..<6 where !element.isHittable { app.swipeUp(velocity: .slow) }
            return element.wait(for: \.isHittable, toEqual: true, timeout: 5)
        }
        let question = app.descendants(matching: .any).matching(identifier: "ken-question").firstMatch
        guard reveal(question) else { return XCTFail("Question field is not reachable") }
        try await enterDraft("What next?", into: question, in: app)
        try await waitForDraft("What next?", in: question)
        for _ in 0..<4 where !memory.isHittable { app.swipeDown(velocity: .slow) }
        XCTAssertTrue(memory.wait(for: \.isHittable, toEqual: true, timeout: 5))
        memory.tap()
        let note = app.buttons["Opening hours"]
        XCTAssertTrue(note.wait(for: \.isHittable, toEqual: true, timeout: 5))
        note.tap()
        let share = app.switches["memory-approve"].firstMatch
        guard reveal(share) else { return XCTFail("Company note sharing switch is not reachable") }
        let edge = share.coordinate(withNormalizedOffset: CGVector(dx: 1, dy: 0.5))
        edge.withOffset(CGVector(dx: -min(share.frame.width / 2, 32), dy: 0)).tap()
        let save = app.buttons["memory-save"]
        XCTAssertTrue(save.wait(for: \.isEnabled, toEqual: true, timeout: 5))
        save.tap()
        XCTAssertTrue(note.wait(for: \.isHittable, toEqual: true, timeout: 5))
        app.buttons["memory-done"].tap()
        XCTAssertTrue(memory.wait(for: \.isHittable, toEqual: true, timeout: 5))
        guard app.keyboards.firstMatch.waitForNonExistence(timeout: 5) else {
            return XCTFail("The keyboard reopened after closing company memory")
        }
        guard reveal(question) else { return XCTFail("Question field is not reachable") }
        try await waitForDraft("What next?", in: question)
        let ask = app.buttons["ken-plan"]
        guard reveal(ask), ask.isEnabled else { return XCTFail("Ask Ken is not available") }
        ask.tap()
        let planDialog = app.alerts.firstMatch
        let consent = planDialog.staticTexts.matching(NSPredicate(
            format: "label CONTAINS %@ AND label CONTAINS %@",
            "approved company notes and location", "What next?"
        )).firstMatch
        guard consent.waitForExistence(timeout: 5) else {
            return XCTFail("Missing company memory disclosure or question in the approval dialog")
        }
        let approval = planDialog.buttons["Approve one call"]
        guard approval.isHittable, approval.isEnabled else { return XCTFail("Approval is not available") }
        approval.tap()
        let alert = app.alerts.firstMatch
        guard alert.staticTexts["Shorten your text or include fewer details."].waitForExistence(timeout: 5) else {
            return XCTFail("Missing notice for an oversized request")
        }
        alert.buttons["OK"].tap()
        for _ in 0..<4 where !question.isHittable { app.swipeDown(velocity: .slow) }
        XCTAssertTrue(question.wait(for: \.isHittable, toEqual: true, timeout: 5))
        try await waitForDraft("What next?", in: question)
    }

    @MainActor
    func testVietnameseCompanyMemoryRequiresWorkForEachCompanyAndConfirmsSharedDeletion() {
        let app = launchPreview(standalone: true, home: true, companyCount: 3, vietnamese: true,
                                companyAccess: "-company-memory")
        app.buttons["Cài đặt"].firstMatch.tap()
        let entry = app.buttons["settings-company"]
        XCTAssertTrue(entry.wait(for: \.isHittable, toEqual: true, timeout: 5))
        entry.tap()
        let item = app.buttons["Opening hours"]
        let memory = app.buttons["company-memory"]
        let save = app.buttons["memory-save"]
        func open(_ name: String) {
            let row = app.buttons[name]
            XCTAssertTrue(row.wait(for: \.isHittable, toEqual: true, timeout: 5))
            row.tap()
            XCTAssertTrue(memory.wait(for: \.isHittable, toEqual: true, timeout: 5))
            XCTAssertEqual(memory.label, "Bộ nhớ công ty")
            memory.tap()
            XCTAssertTrue(item.wait(for: \.isHittable, toEqual: true, timeout: 5))
        }
        func reveal(_ control: XCUIElement) {
            for _ in 0..<6 where !control.isHittable { app.swipeUp(velocity: .slow) }
            XCTAssertTrue(control.wait(for: \.isHittable, toEqual: true, timeout: 5))
        }
        func toggle(_ id: String) {
            let control = app.switches[id].firstMatch
            reveal(control)
            let edge = control.coordinate(withNormalizedOffset: CGVector(dx: 1, dy: 0.5))
            edge.withOffset(CGVector(dx: -min(control.frame.width / 2, 32), dy: 0)).tap()
            let checked = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", "1"), object: control)
            XCTAssertEqual(XCTWaiter.wait(for: [checked], timeout: 4), .completed)
            XCTAssertEqual(control.value as? String, "1")
        }
        open("Maple Studio")
        app.buttons["memory-add"].tap()
        XCTAssertTrue(app.textFields["memory-title"].waitForExistence(timeout: 5))
        XCTAssertFalse(save.isEnabled)
        app.buttons["memory-cancel"].tap()
        XCTAssertTrue(item.wait(for: \.isHittable, toEqual: true, timeout: 5))
        item.tap()
        XCTAssertTrue(save.waitForExistence(timeout: 5))
        XCTAssertFalse(save.isEnabled)
        toggle("memory-company-two")
        XCTAssertFalse(save.isEnabled)
        toggle("memory-work-goal:two")
        let approve = app.switches["memory-approve"].firstMatch
        reveal(approve)
        XCTAssertEqual(approve.value as? String, "0")
        toggle("memory-approve")
        XCTAssertTrue(save.isEnabled)
        recordScreenshot("Vietnamese company memory with two assigned companies", in: app)
        save.tap()
        XCTAssertTrue(item.wait(for: \.isHittable, toEqual: true, timeout: 5))
        app.buttons["memory-done"].tap()
        XCTAssertTrue(memory.wait(for: \.isHittable, toEqual: true, timeout: 5))
        let notices = app.descendants(matching: .any).matching(identifier: "ken-memory-notice")
        let notice = notices.firstMatch
        reveal(notice)
        XCTAssertEqual(notices.count, 1)
        XCTAssertTrue(notice.label.contains("ghi chú và địa điểm công ty"))
        let ask = app.buttons["ken-plan"]
        reveal(ask)
        ask.tap()
        let consent = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@",
                                                           "ghi chú và địa điểm công ty", "Sample")).firstMatch
        XCTAssertTrue(consent.waitForExistence(timeout: 5))
        let planDialog = app.alerts.firstMatch
        XCTAssertTrue(planDialog.buttons["Duyệt một lượt gọi"].isHittable)
        let cancelPlan = planDialog.buttons["Hủy"]
        XCTAssertTrue(cancelPlan.wait(for: \.isHittable, toEqual: true, timeout: 5))
        cancelPlan.tap()
        XCTAssertTrue(planDialog.waitForNonExistence(timeout: 5))
        app.navigationBars["Hồ sơ kinh doanh"].buttons["Quay lại"].tap()
        open("River Studio")
        item.tap()
        let delete = app.buttons["memory-delete"]
        reveal(delete)
        delete.tap()
        let alert = app.alerts.firstMatch
        XCTAssertTrue(alert.staticTexts["Xóa mục này khỏi tất cả công ty?"].waitForExistence(timeout: 5))
        alert.buttons["Hủy"].tap()
        XCTAssertTrue(delete.wait(for: \.isHittable, toEqual: true, timeout: 5))
        delete.tap()
        alert.buttons["Xóa"].tap()
        XCTAssertTrue(app.staticTexts["Chưa có gì để hiển thị"].waitForExistence(timeout: 5))
        XCTAssertFalse(item.exists)
    }

    @MainActor
    func testRenamingAFilteredCompanyRevealsTheUpdatedDirectory() async throws {
        let app = launchPreview(standalone: true, home: true, companyCount: 3, companyAccess: "-company-profiles-only")
        app.buttons["Settings"].firstMatch.tap()
        let entry = app.buttons["settings-company"]
        XCTAssertTrue(entry.wait(for: \.isHittable, toEqual: true, timeout: 5))
        entry.tap()
        let search = app.textFields["company-search"]
        try await enterDraft("Maple", into: search, in: app)
        try await waitForDraft("Maple", in: search)
        let other = app.buttons["River Studio"]
        XCTAssertTrue(other.waitForNonExistence(timeout: 5))
        let profile = app.buttons["Maple Studio"]
        XCTAssertTrue(profile.wait(for: \.isHittable, toEqual: true, timeout: 5))
        profile.tap()
        let rename = app.buttons["company-rename"]
        XCTAssertTrue(rename.wait(for: \.isHittable, toEqual: true, timeout: 5))
        rename.tap()
        let field = app.textFields["company-rename-name"]
        XCTAssertTrue(field.wait(for: \.isHittable, toEqual: true, timeout: 5))
        field.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        app.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: "Maple Studio".count) + "Aster Lab")
        try await waitForDraft("Aster Lab", in: field)
        app.buttons["company-rename-save"].tap()
        XCTAssertTrue(app.buttons["Aster Lab"].wait(for: \.isHittable, toEqual: true, timeout: 5))
        XCTAssertTrue(other.exists)
        XCTAssertFalse(profile.exists)
    }

    @MainActor
    func testCompanyRenameSurvivesBackgroundAndTransientFailureWithoutReplay() async throws {
        let app = launchPreview(standalone: true, home: true, companyCount: 1, companyAccess: "-company-rename-retry")
        app.buttons["Settings"].firstMatch.tap()
        let entry = app.buttons["settings-company"]
        XCTAssertTrue(entry.wait(for: \.isHittable, toEqual: true, timeout: 5))
        entry.tap()
        let profile = app.buttons["Maple Studio"]
        XCTAssertTrue(profile.wait(for: \.isHittable, toEqual: true, timeout: 5))
        profile.tap()
        let rename = app.buttons["company-rename"]
        XCTAssertTrue(rename.wait(for: \.isHittable, toEqual: true, timeout: 5))
        rename.tap()
        let input = app.textFields["company-rename-name"]
        let save = app.buttons["company-rename-save"]
        XCTAssertTrue(input.wait(for: \.isHittable, toEqual: true, timeout: 5))
        input.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)).tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        app.typeText(" Ltd")
        try await waitForDraft("Maple Studio Ltd", in: input)
        XCUIDevice.shared.press(.home)
        XCTAssertTrue(app.wait(for: .runningBackground, timeout: 6) || app.state == .runningBackgroundSuspended)
        app.activate()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 6))
        XCTAssertTrue(input.wait(for: \.isHittable, toEqual: true, timeout: 6))
        try await waitForDraft("Maple Studio Ltd", in: input)
        save.tap()
        let refresh = app.buttons["company-directory-refresh"]
        XCTAssertTrue(refresh.wait(for: \.isHittable, toEqual: true, timeout: 5))
        refresh.tap()
        XCTAssertTrue(input.wait(for: \.isHittable, toEqual: true, timeout: 5))
        try await waitForDraft("Maple Studio Ltd", in: input)
        XCTAssertFalse(app.buttons["Maple Studio Ltd"].exists)
        save.tap()
        XCTAssertTrue(app.buttons["Maple Studio Ltd"].wait(for: \.isHittable, toEqual: true, timeout: 5))
    }

    @MainActor
    func testCompanyReviewOnlyCanManageProfilesWhenSeparatelyAuthorized() {
        let app = launchPreview(standalone: true, home: true, companyCount: 3, companyAccess: "-company-review-profiles")
        app.buttons["Settings"].firstMatch.tap()
        let entry = app.buttons["settings-company"]
        XCTAssertTrue(entry.wait(for: \.isHittable, toEqual: true, timeout: 5))
        entry.tap()
        XCTAssertTrue(app.buttons["company-create"].wait(for: \.isHittable, toEqual: true, timeout: 5))
        app.buttons["Maple Studio"].tap()
        let registration = app.buttons["company-registration"]
        XCTAssertTrue(registration.wait(for: \.isHittable, toEqual: true, timeout: 5))
        XCTAssertTrue(app.buttons["company-memory"].isHittable)
        XCTAssertTrue(app.buttons["company-rename"].isHittable)
        XCTAssertFalse(app.buttons["ken-plan"].exists)
        registration.tap()
        let name = app.textFields["registration-name"]
        XCTAssertTrue(name.wait(for: \.isHittable, toEqual: true, timeout: 5))
        XCTAssertTrue(name.isEnabled)
        app.buttons["registration-done"].tap()
        XCTAssertTrue(registration.wait(for: \.isHittable, toEqual: true, timeout: 5))
        app.navigationBars["Business profiles"].buttons["Back"].tap()
        let other = app.buttons["River Studio"]
        XCTAssertTrue(other.wait(for: \.isHittable, toEqual: true, timeout: 5))
        other.tap()
        XCTAssertTrue(registration.wait(for: \.isHittable, toEqual: true, timeout: 5))
        XCTAssertFalse(app.buttons["company-rename"].exists)
        for _ in 0..<3 where !app.buttons["company-accept-brief"].isHittable { app.swipeUp() }
        XCTAssertTrue(app.buttons["company-accept-brief"].isHittable)
        XCTAssertTrue(app.buttons["company-reject-brief"].exists)
        XCTAssertFalse(app.buttons["ken-plan"].exists)
    }

    @MainActor
    func testRestrictedBusinessProfilesShowOnlyAvailableActions() {
        for mode in ["-company-disabled", "-company-review-only", "-company-paused"] {
            let app = launchPreview(standalone: true, home: true, companyCount: 1, companyAccess: mode)
            app.buttons["Settings"].firstMatch.tap()
            let row = app.buttons["settings-company"]
            XCTAssertTrue(row.wait(for: \.isHittable, toEqual: true, timeout: 5))
            row.tap()
            let bar = app.navigationBars["Business profiles"]
            XCTAssertTrue(bar.waitForExistence(timeout: 5))
            if mode == "-company-disabled" {
                XCTAssertTrue(app.staticTexts["Business profiles aren’t available for this account."].waitForExistence(timeout: 5))
                XCTAssertTrue(app.buttons["Refresh"].isHittable)
                XCTAssertFalse(app.buttons["Maple Studio"].exists)
            } else {
                let profile = app.buttons["Maple Studio"]
                XCTAssertTrue(profile.wait(for: \.isHittable, toEqual: true, timeout: 5))
                XCTAssertEqual(app.buttons["company-create"].exists, mode == "-company-paused")
                profile.tap()
                if mode == "-company-paused" {
                    let details = app.buttons["company-registration"]
                    XCTAssertTrue(details.wait(for: \.isHittable, toEqual: true, timeout: 5))
                    details.tap()
                    let name = app.textFields["registration-name"]
                    XCTAssertTrue(name.waitForExistence(timeout: 5))
                    XCTAssertFalse(name.isEnabled)
                    XCTAssertFalse(app.buttons["registration-save"].exists)
                    XCTAssertFalse(app.buttons["registration-clear"].exists)
                    app.buttons["registration-done"].tap()
                    XCTAssertTrue(details.wait(for: \.isHittable, toEqual: true, timeout: 5))
                } else {
                    XCTAssertTrue(app.buttons["Pause"].waitForExistence(timeout: 5))
                    XCTAssertFalse(app.buttons["company-registration"].exists)
                    XCTAssertFalse(app.buttons["company-memory"].exists)
                    XCTAssertFalse(app.buttons["company-rename"].exists)
                }
            }
            XCTAssertFalse(app.buttons["company-create"].exists)
            bar.buttons["Done"].tap()
            XCTAssertTrue(row.wait(for: \.isHittable, toEqual: true, timeout: 5))
        }
    }

    @MainActor
    func testEraseHistoryIsAtEndOfStandaloneSettings() {
        let app = launchPreview(standalone: true)
        app.buttons["Settings"].tap()
        let erase = app.buttons["settings-erase-history"]
        XCTAssertFalse(erase.isHittable)
        for _ in 0..<9 {
            if erase.isHittable { break }
            app.swipeUp()
        }
        XCTAssertTrue(erase.isHittable)
        XCTAssertEqual(erase.label, "Erase standalone chat history")
        recordScreenshot("End of settings with neutral history action", in: app)
    }

    @MainActor
    func testStandalonePrivacyAndDeletionLinks() {
        let app = openStandalonePrivacy(deletion: true)
        let link = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Request account deletion")).firstMatch
        for _ in 0..<6 {
            if link.exists && link.isHittable { break }
            app.swipeUp()
        }
        XCTAssertTrue(link.isHittable)
    }

    @MainActor
    func testUnavailableDeletionStaysHidden() {
        let app = openStandalonePrivacy(deletion: false)
        app.swipeUp()
        XCTAssertFalse(app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Request account deletion")).firstMatch.exists)
    }

    @MainActor
    private func openStandalonePrivacy(deletion: Bool) -> XCUIApplication {
        let app = launchPreview(standalone: true, deletion: deletion)
        app.buttons["Settings"].tap()
        let privacy = app.buttons["settings-privacy"]
        for _ in 0..<8 {
            if privacy.waitForExistence(timeout: 1) && privacy.isHittable { break }
            app.swipeUp()
        }
        XCTAssertTrue(privacy.isHittable)
        privacy.tap()
        XCTAssertTrue(app.navigationBars["Privacy"].waitForExistence(timeout: 5))
        for label in ["Privacy policy", "Terms of use"] {
            let link = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", label)).firstMatch
            for _ in 0..<6 {
                if link.exists && link.isHittable { break }
                app.swipeUp()
            }
            XCTAssertTrue(link.isHittable, label)
        }
        return app
    }
    #endif

    @MainActor
    private func launchPreview(queue: Bool = false, standalone: Bool = false, computerHelp: Bool = false, home: Bool = false, deletion: Bool? = nil, quietHome: Bool = false, emptyHome: Bool = false, chiefEmpty: Bool = false, chiefLegacyTitle: Bool = false, fiveReplies: Bool = false, history: Bool = false, deepSeek: Bool = false, consent: Bool = false, companyCount: Int? = nil, workspaces: Bool = false, vietnamese: Bool = false, companyAccess: String? = nil) -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        if app.state != .notRunning {
            app.terminate()
            XCTAssertTrue(app.wait(for: .notRunning, timeout: 10))
        }
        app.launchArguments = [
            "-startupbot.ga4.optIn", "NO",
            "-store-preview", "-threads-preview",
            "-AppleLanguages", vietnamese ? "(vi)" : "(en)", "-AppleLocale", vietnamese ? "vi_VN" : "en_US",
            "-companion.prefs.language", vietnamese ? "vi" : "en",
            "-companion.prefs.islandIntro", "never",
            "-companion.onboarding.welcomeSeen", "YES",
            "-companion.onboarding.notificationsSeen", "YES"
        ]
        if consent { app.launchArguments.append("-consent-preview") }
        if let companyCount { app.launchArguments += ["-company-preview", "-company-count-\(companyCount)"] }
        if let companyAccess { app.launchArguments.append(companyAccess) }
        if history { app.launchArguments.append("-history-preview") }
        if deepSeek { app.launchArguments.append("-deepseek-thread-preview") }
        if fiveReplies { app.launchArguments.append("-five-replies-preview") }
        if queue { app.launchArguments.append("-queue-preview") }
        if computerHelp { app.launchArguments.append("-computer-help-preview") }
        if quietHome { app.launchArguments.append("-quiet-home-preview") }
        if emptyHome { app.launchArguments.append("-empty-home-preview") }
        if chiefEmpty { app.launchArguments.append("-chief-empty-home-preview") }
        if chiefLegacyTitle { app.launchArguments.append("-chief-legacy-thread-preview") }
        if standalone { app.launchArguments.append("-standalone-threads-preview") }
        if workspaces { app.launchArguments.append("-computer-switcher-preview") }
        if let deletion {
            app.launchArguments.append("-deletion-preview")
            if deletion { app.launchArguments.append("-deletion-available") }
        }
        app.launch()
        let bots = app.primaryTab("AI Agents")
        XCTAssertTrue(bots.waitForExistence(timeout: 10))
        if !home {
            XCTAssertTrue(app.wait(for: .runningForeground, timeout: 5))
            XCTAssertTrue(app.primaryTab("Home").wait(for: \.isSelected, toEqual: true, timeout: 5))
            if !standalone && !computerHelp {
                let recent = app.buttons["home-thread.preview-gmail"]
                XCTAssertTrue(recent.wait(for: \.isHittable, toEqual: true, timeout: 5))
            }
            XCTAssertTrue(bots.wait(for: \.isHittable, toEqual: true, timeout: 5))
            bots.tap()
            XCTAssertTrue(bots.wait(for: \.isSelected, toEqual: true, timeout: 5))
            XCTAssertTrue(app.buttons["threads-toggle.preview-pepper"].waitForExistence(timeout: 5))
        }
        return app
    }

    #if targetEnvironment(simulator)
    @MainActor
    func testOneSteerActionForTwoQueuedMessages() async throws {
        let app = launchPreview(queue: true)
        try await openGmail(in: app)
        let action = app.buttons["steer-queue"]
        XCTAssertTrue(action.waitForExistence(timeout: 5))
        XCTAssertTrue(action.label.contains("Steer"))
        XCTAssertTrue(action.label.contains("2"))
        XCTAssertEqual(app.buttons.matching(identifier: "steer-queue").count, 1)
        XCTAssertEqual(app.buttons.matching(identifier: "Delete this queued message").count, 2)
    }
    #endif

    @MainActor
    private func openGmail(in app: XCUIApplication) async throws {
        try await expandPreviewThreads(in: app)
        let gmail = app.buttons["thread.preview-gmail"]
        XCTAssertEqual(app.buttons["threads-toggle.preview-pepper"].value as? String, "Expanded, 3 threads")
        XCTAssertTrue(gmail.label.contains("Working"))
        XCTAssertTrue(app.buttons["thread.preview-icloud"].label.contains("Unread"))
        XCTAssertTrue(app.buttons["thread.preview-weekend"].label.contains("Queued"))
        XCTAssertFalse(app.buttons["thread.preview-routine"].exists)
        XCTAssertLessThanOrEqual(gmail.frame.minX, app.rosterLeading + 40)
        recordScreenshot("Expanded home threads with Email folder", in: app)
        gmail.tap()
        assertThread("Triage Gmail", in: app)
    }

    @MainActor
    private func selectThread(_ id: String, title: String, in app: XCUIApplication) {
        app.buttons["thread-switcher"].tap()
        let row = app.buttons["thread-\(id)"]
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        row.tap()
        assertThread(title, in: app)
    }

    @MainActor
    private func assertThread(_ title: String, in app: XCUIApplication) {
        let expected = "Switch thread: \(title)"
        let header = app.buttons.matching(identifier: "thread-switcher")
            .matching(NSPredicate(format: "label == %@", expected)).element
        XCTAssertTrue(header.waitForExistence(timeout: 15), "Missing thread header \(expected)")
    }

    @MainActor
    private func recordScreenshot(_ name: String, in app: XCUIApplication) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}

@MainActor
func tabSignature(_ tab: XCUIElement) throws -> [UInt8] {
    let raw = try XCTUnwrap(tab.screenshot().image.cgImage)
    let w = CGFloat(raw.width), h = CGFloat(raw.height), size = min(w * 0.55, h * 0.5)
    let top = UIDevice.current.userInterfaceIdiom == .pad ? (h - size) / 2 : h * 0.08
    let box = CGRect(x: (w - size) / 2, y: top, width: size, height: size).integral
    let image = try XCTUnwrap(raw.cropping(to: box))
    var bytes = [UInt8](repeating: 0, count: 24 * 24 * 4)
    try bytes.withUnsafeMutableBytes { storage in
        let ctx = try XCTUnwrap(CGContext(data: storage.baseAddress, width: 24, height: 24,
            bitsPerComponent: 8, bytesPerRow: 96, space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        ctx.interpolationQuality = .high
        ctx.draw(image, in: CGRect(x: 0, y: 0, width: 24, height: 24))
    }
    return bytes.enumerated().compactMap { i, component in i % 4 == 3 ? nil : component }
}
func iconDistance(_ a: [UInt8], _ b: [UInt8]) -> Double {
    return Double(zip(a, b).reduce(0) { $0 + abs(Int($1.0) - Int($1.1)) }) / Double(a.count)
}
