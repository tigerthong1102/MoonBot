// Modified for StartupBot; original copyright and license retained.
import XCTest

final class ThreadNavigationUITests: XCTestCase {
    @MainActor
    func testHomeOpensRecentThreadsAndReturnsFromSearch() {
        let app = launchPreview(standalone: true, home: true)
        let recent = app.buttons["home-thread.preview-gmail"]
        XCTAssertTrue(recent.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["home-thread.preview-routine"].exists)
        recent.tap()
        assertThread("Triage Gmail", in: app)
        app.buttons["Back"].tap()
        XCTAssertTrue(recent.waitForExistence(timeout: 5))
        app.tabBars.buttons["AI Agents"].tap()
        XCTAssertTrue(app.buttons["threads-toggle.preview-pepper"].waitForExistence(timeout: 5))
        app.tabBars.buttons["Home"].tap()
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
        openGmail(in: app)
        let input = app.descendants(matching: .any).matching(identifier: "message-input").firstMatch
        let draft = "Unsent navigation test"
        enterDraft(draft, into: input, in: app)
        try await waitForDraft(draft, in: input, timeout: .seconds(20))
        XCTAssertEqual(input.value as? String, draft)
        let back = app.buttons["Back"]
        XCTAssertTrue(back.isHittable)
        back.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        XCTAssertTrue(app.buttons["threads-toggle.preview-pepper"].waitForExistence(timeout: 5))
    }

    @MainActor
    func testRosterShowsFolderThreadsAndSwitchesLocally() {
        let app = launchPreview()
        XCTAssertTrue(app.staticTexts["paired-computer-status"].exists)
        openGmail(in: app)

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
        let result = app.buttons.containing(.staticText, identifier: "Pepper").firstMatch
        XCTAssertTrue(result.waitForExistence(timeout: 5))
        result.tap()
        assertThread("Triage Gmail", in: app)
    }

    @MainActor
    func testCancellingAnActiveSearchClearsTheQueryAndKeepsExpandedThreads() {
        let app = launchPreview()
        let threads = app.buttons["threads-toggle.preview-pepper"]
        threads.tap()
        let open = app.buttons["open-roster-search"]
        open.tap()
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
        XCTAssertEqual(search.value as? String, "Email")
        XCTAssertTrue(app.buttons["thread.preview-gmail"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["thread.preview-icloud"].exists)
    }

    @MainActor
    func testHomeSearchFindsSiblingTitlesAndFolders() {
        let app = launchPreview()
        app.buttons["threads-toggle.preview-pepper"].tap()
        app.buttons["open-roster-search"].tap()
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
        openGmail(in: app)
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
    func testAccountChatKeepsPermissionInPrivacyAndNeverReplaysDraft() async throws {
        let app = launchPreview(standalone: true)
        app.buttons["threads-toggle.preview-pepper"].tap()
        app.buttons["thread.preview-icloud"].tap()
        assertThread("Triage iCloud", in: app)
        XCTAssertFalse(app.alerts.firstMatch.exists)
        let action = app.buttons["Allow and send"]
        XCTAssertFalse(action.exists)
        let input = app.descendants(matching: .any).matching(identifier: "message-input").firstMatch
        let draft = "Review the orchard notes"
        try await enterDraftWithDisclosure(draft, into: input, in: app)
        XCTAssertFalse(action.exists)
        XCTAssertFalse(app.alerts.firstMatch.exists)
        XCTAssertFalse(app.buttons["Send message"].exists)
        let privacy = app.buttons["composer-privacy"]
        XCTAssertTrue(privacy.isHittable)
        privacy.tap()
        let toggle = app.switches["privacy-ai-sharing"]
        XCTAssertTrue(action.waitForExistence(timeout: 5))
        XCTAssertTrue(toggle.waitForExistence(timeout: 5))
        XCTAssertEqual(toggle.value as? String, "0")
        app.buttons["Done"].tap()
        try await waitForDraft(draft, in: input)
        XCTAssertFalse(action.exists)
        XCTAssertTrue(privacy.waitForExistence(timeout: 5))
        privacy.tap()
        XCTAssertTrue(toggle.waitForExistence(timeout: 5))
        XCTAssertEqual(toggle.value as? String, "0")
        app.buttons["Done"].tap()
        XCTAssertTrue(privacy.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["Send message"].exists)
        XCTAssertFalse(action.exists)
        XCTAssertFalse(app.alerts.firstMatch.exists)
        try await waitForDraft(draft, in: input)
    }

    @MainActor
    func testComputerSuggestionIsOptionalAndOnlyInAccountChat() async throws {
        func openExample(standalone: Bool) -> XCUIApplication {
            let app = launchPreview(standalone: standalone, computerHelp: true)
            app.buttons["threads-toggle.preview-pepper"].tap()
            let thread = app.buttons["thread.preview-help"]
            XCTAssertTrue(thread.waitForExistence(timeout: 5))
            thread.tap()
            XCTAssertTrue(app.descendants(matching: .any)["message-input"].waitForExistence(timeout: 5))
            return app
        }
        let app = openExample(standalone: true)
        let link = app.descendants(matching: .any)["desktop-download"]
        XCTAssertTrue(link.waitForExistence(timeout: 5))
        XCTAssertTrue(link.label.contains("startupbot.ai/en/download"))
        let copy = app.buttons["desktop-copy-link"]
        XCTAssertTrue(copy.isHittable)
        recordScreenshot("Optional computer choices", in: app)
        copy.tap()
        XCTAssertEqual(copy.label, "Copied")
        let input = app.descendants(matching: .any)["message-input"]
        enterDraft("Explain the formula instead", into: input, in: app)
        try await waitForDraft("Explain the formula instead", in: input)
        app.terminate()
        let paired = openExample(standalone: false)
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
    func testOrdinaryBotProfileOpensFromChatAndRemembersMascot() {
        let app = launchPreview(standalone: true)
        let avatar = app.buttons["chat-bot-profile"]
        let choose = app.buttons["agent-choose-mascot"]
        let reset = app.buttons["agent-reset-look"]
        func openEditor() {
            openGmail(in: app)
            XCTAssertTrue(avatar.wait(for: \.isHittable, toEqual: true, timeout: 6))
            avatar.tap()
            XCTAssertTrue(choose.waitForExistence(timeout: 6))
            XCTAssertTrue(app.buttons["agent-choose-photo"].exists)
        }
        openEditor()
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
        let agents = app.tabBars.buttons["AI Agents"]
        XCTAssertTrue(agents.waitForExistence(timeout: 10))
        agents.tap()
        XCTAssertTrue(app.buttons["threads-toggle.preview-pepper"].waitForExistence(timeout: 5))
        openEditor()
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
    func testStandaloneRosterAndComposerOnlyOfferAccountActions() {
        let app = launchPreview(standalone: true)
        XCTAssertTrue(app.staticTexts["AI Agents"].exists)
        XCTAssertFalse(app.staticTexts["paired-computer-status"].exists)
        recordScreenshot("Account threads without a computer status", in: app)
        let create = app.buttons["agents-create-menu"]
        XCTAssertTrue(create.waitForExistence(timeout: 5))
        create.tap()
        XCTAssertTrue(app.buttons["New thread"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["New thread"].wait(for: \.isHittable, toEqual: true, timeout: 5))
        XCTAssertFalse(app.buttons["New bot"].exists)
        XCTAssertFalse(app.buttons["New group"].exists)
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: 0.22)).tap()
        XCTAssertTrue(app.buttons["New thread"].waitForNonExistence(timeout: 5))
        openGmail(in: app)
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
        openGmail(in: app)
        app.buttons["Slash commands"].tap()
        let threads = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "/threads")).firstMatch
        XCTAssertTrue(threads.waitForExistence(timeout: 15))
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "/steer")).firstMatch.exists)
        app.buttons["Close slash commands"].tap()
        let input = app.descendants(matching: .any).matching(identifier: "message-input").firstMatch
        enterDraft("/steer", into: input, in: app)
        try await waitForDraft("/steer", in: input)
        XCTAssertFalse(app.buttons["Close slash commands"].exists)

        selectThread("preview-icloud", title: "Triage iCloud", in: app)
        enterDraft("/thr", into: input, in: app)
        try await waitForDraft("/thr", in: input)
        XCTAssertTrue(threads.waitForExistence(timeout: 15))
        app.buttons["Close slash commands"].tap()
        selectThread("preview-gmail", title: "Triage Gmail", in: app)
        XCTAssertEqual(input.value as? String, "/steer")
    }

    @MainActor
    func testSwitchingThreadsKeepsSeparateUnsentDrafts() async throws {
        let app = launchPreview()
        openGmail(in: app)
        let input = app.textFields.matching(identifier: "message-input").firstMatch
        enterDraft("Gmail draft only", into: input, in: app)
        try await waitForDraft("Gmail draft only", in: input)

        selectThread("preview-icloud", title: "Triage iCloud", in: app)
        XCTAssertNotEqual(input.value as? String, "Gmail draft only")
        enterDraft("iCloud draft only", into: input, in: app)
        try await waitForDraft("iCloud draft only", in: input)

        selectThread("preview-gmail", title: "Triage Gmail", in: app)
        XCTAssertEqual(input.value as? String, "Gmail draft only")
        selectThread("preview-icloud", title: "Triage iCloud", in: app)
        XCTAssertEqual(input.value as? String, "iCloud draft only")
        recordScreenshot("Restored iCloud draft after switching threads", in: app)
    }

    @MainActor
    func testFailedCreationKeepsThreadPickerOpenWithError() {
        let app = launchPreview()
        openGmail(in: app)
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
                XCTAssertTrue(welcome.waitForExistence(timeout: 5))
                XCTAssertEqual(welcome.staticTexts.count, 1, "Only the Chief title belongs in the empty welcome")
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
            computers.tap()
            XCTAssertTrue(app.navigationBars["Computers"].waitForExistence(timeout: 5))
            app.navigationBars.buttons.firstMatch.tap()
            let twin = app.descendants(matching: .any).matching(identifier: "settings-local-twin").firstMatch
            for _ in 0..<8 {
                if twin.exists && twin.isHittable { break }
                app.swipeUp()
            }
            XCTAssertTrue(twin.isHittable)
            twin.tap()
            XCTAssertTrue(app.staticTexts["Connection unknown"].waitForExistence(timeout: 5))
            XCTAssertFalse(app.buttons["Unlock chat"].exists, "Unauthenticated preview cannot open another account’s Twin")
            app.terminate()
        }
    }

    @MainActor
    func testActualChiefEmptyHomeCentersIdentityWithPersistentBottomComposer() async throws {
        let app = launchPreview(standalone: true, computerHelp: true, home: true, chiefEmpty: true)
        let welcome = app.descendants(matching: .any).matching(identifier: "home-chief-welcome").firstMatch
        XCTAssertTrue(welcome.waitForExistence(timeout: 6))
        XCTAssertTrue(app.staticTexts["Ken"].exists)
        XCTAssertTrue(app.staticTexts["Build your team of AI Agents"].exists)
        XCTAssertFalse(app.buttons["review-shelf"].exists)
        XCTAssertFalse(app.staticTexts["StartupBot"].exists)
        XCTAssertFalse(app.buttons["home-thread.fixture-chief"].exists)
        let input = app.textFields["home-chat-input"]
        let send = app.buttons["home-chat-send"]
        let bar = app.tabBars.firstMatch
        XCTAssertTrue(input.exists)
        XCTAssertTrue(send.exists)
        XCTAssertGreaterThanOrEqual(send.frame.width, 44)
        XCTAssertGreaterThanOrEqual(send.frame.height, 44)
        XCTAssertGreaterThan(input.frame.minY, welcome.frame.midY)
        XCTAssertLessThanOrEqual(send.frame.maxY, bar.frame.minY + 8)
        XCTAssertLessThan(bar.frame.minY - send.frame.maxY, 80)
        XCTAssertFalse(send.isEnabled)
        enterDraft("Synthetic unsent draft", into: input, in: app)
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
        app.staticTexts["Build your team of AI Agents"].tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 5))
        XCTAssertEqual(input.value as? String, "Synthetic unsent draft")
        XCTAssertTrue(app.tabBars.buttons["AI Agents"].isHittable)
    }

    @MainActor
    func testCanonicalChiefChatHeaderUsesKenAndKeepsCustomThreadRoutes() {
        let app = launchPreview(standalone: true, computerHelp: true, home: true,
                                chiefEmpty: true, chiefLegacyTitle: true)
        app.tabBars.buttons["AI Agents"].tap()
        let ken = app.buttons.matching(NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", "Ken", "CEO")).firstMatch
        XCTAssertTrue(ken.waitForExistence(timeout: 5))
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
        let tab = app.tabBars.buttons["AI Agents"]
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
            XCTAssertTrue(tab.isHittable)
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
        app.terminate(); app.launch()
        XCTAssertTrue(avatar.waitForExistence(timeout: 8))
        XCTAssertTrue(tab.waitForExistence(timeout: 5))
        var repeated = try tabSignature(tab)
        if iconDistance(repeated, dog) >= different * 0.5 {
            let loaded = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                if let next = try? tabSignature(tab) { repeated = next }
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
        let draft = "Offline QA draft 42"
        enterDraft(draft, into: input, in: app)
        try await waitForDraft(draft, in: input)
        XCTAssertEqual(input.value as? String, draft)
        XCTAssertFalse(send.isEnabled, "An unassigned Chief must not receive this draft")
        app.buttons["open-roster-search"].tap()
        XCTAssertTrue(app.textFields["roster-search"].waitForExistence(timeout: 5))
        app.buttons["Cancel"].tap()
        XCTAssertEqual(input.value as? String, draft)
        app.tabBars.buttons["Connect"].tap()
        let add = app.buttons["hub-add-app"]
        XCTAssertTrue(add.waitForExistence(timeout: 5))
        XCTAssertFalse(app.textFields["connector-catalog-search"].exists)
        add.tap()
        XCTAssertTrue(app.textFields["connector-catalog-search"].waitForExistence(timeout: 5))
        app.navigationBars["Connect Apps"].buttons.element(boundBy: 0).tap()
        app.tabBars.buttons["Home"].tap()
        XCTAssertEqual(input.value as? String, draft)
    }

    @MainActor
    func testUpdatesKeepSiblingThreadsSeparate() {
        let app = launchPreview(home: true)
        XCTAssertFalse(app.buttons["updates-button"].exists, "Home no longer duplicates the activity control")
        let hub = app.tabBars.buttons["utility-hub-tab"]
        (hub.exists ? hub : app.tabBars.buttons["Connect"]).tap()
        app.buttons["hub-utilities"].tap()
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
        enterDraft(first, into: input, in: app, file: file, line: line)
        try await waitForDraft(first, in: input, file: file, line: line)
        app.typeText(String(draft.dropFirst()))
        try await waitForDraft(draft, in: input, file: file, line: line)
    }

    @MainActor
    private func enterDraft(_ draft: String, into input: XCUIElement, in app: XCUIApplication,
                            file: StaticString = #filePath, line: UInt = #line) {
        guard input.wait(for: \.isHittable, toEqual: true, timeout: 5) else {
            XCTFail("The composer is not ready for input", file: file, line: line)
            return
        }
        input.tap()
        guard app.keyboards.firstMatch.waitForExistence(timeout: 10) else {
            XCTFail("Tapping the composer did not open the software keyboard", file: file, line: line)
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
    private func launchPreview(queue: Bool = false, standalone: Bool = false, computerHelp: Bool = false, home: Bool = false, deletion: Bool? = nil, quietHome: Bool = false, emptyHome: Bool = false, chiefEmpty: Bool = false, chiefLegacyTitle: Bool = false) -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        if app.state != .notRunning {
            app.terminate()
            XCTAssertTrue(app.wait(for: .notRunning, timeout: 10))
        }
        app.launchArguments = [
            "-startupbot.ga4.optIn", "NO",
            "-store-preview", "-threads-preview",
            "-AppleLanguages", "(en)", "-AppleLocale", "en_US", "-companion.prefs.language", "en",
            "-companion.prefs.islandIntro", "never",
            "-companion.onboarding.welcomeSeen", "YES",
            "-companion.onboarding.notificationsSeen", "YES"
        ]
        if queue { app.launchArguments.append("-queue-preview") }
        if computerHelp { app.launchArguments.append("-computer-help-preview") }
        if quietHome { app.launchArguments.append("-quiet-home-preview") }
        if emptyHome { app.launchArguments.append("-empty-home-preview") }
        if chiefEmpty { app.launchArguments.append("-chief-empty-home-preview") }
        if chiefLegacyTitle { app.launchArguments.append("-chief-legacy-thread-preview") }
        if standalone { app.launchArguments.append("-standalone-threads-preview") }
        if let deletion {
            app.launchArguments.append("-deletion-preview")
            if deletion { app.launchArguments.append("-deletion-available") }
        }
        app.launch()
        let bots = app.tabBars.buttons["AI Agents"]
        XCTAssertTrue(bots.waitForExistence(timeout: 10))
        if !home {
            bots.tap()
            XCTAssertTrue(app.buttons["threads-toggle.preview-pepper"].waitForExistence(timeout: 5))
        }
        return app
    }

    #if targetEnvironment(simulator)
    @MainActor
    func testOneSteerActionForTwoQueuedMessages() {
        let app = launchPreview(queue: true)
        openGmail(in: app)
        let action = app.buttons["steer-queue"]
        XCTAssertTrue(action.waitForExistence(timeout: 5))
        XCTAssertTrue(action.label.contains("Steer"))
        XCTAssertTrue(action.label.contains("2"))
        XCTAssertEqual(app.buttons.matching(identifier: "steer-queue").count, 1)
        XCTAssertEqual(app.buttons.matching(identifier: "Delete this queued message").count, 2)
    }
    #endif

    @MainActor
    private func openGmail(in app: XCUIApplication) {
        let toggle = app.buttons["threads-toggle.preview-pepper"]
        toggle.tap()
        let gmail = app.buttons["thread.preview-gmail"]
        XCTAssertTrue(gmail.waitForExistence(timeout: 5))
        XCTAssertEqual(toggle.value as? String, "Expanded, 3 threads")
        XCTAssertTrue(gmail.label.contains("Working"))
        XCTAssertTrue(app.buttons["thread.preview-icloud"].label.contains("Unread"))
        XCTAssertTrue(app.buttons["thread.preview-weekend"].label.contains("Queued"))
        XCTAssertFalse(app.buttons["thread.preview-routine"].exists)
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
    let box = CGRect(x: (w - size) / 2, y: h * 0.08, width: size, height: size).integral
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
