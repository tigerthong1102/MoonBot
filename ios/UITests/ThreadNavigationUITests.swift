// Modified for StartupBot; original copyright and license retained.
import XCTest

final class ThreadNavigationUITests: XCTestCase {
    @MainActor
    func testBackCenterReturnsToRosterWithFocusedComposer() async throws {
        let app = launchPreview()
        openGmail(in: app)
        let input = app.descendants(matching: .any).matching(identifier: "message-input").firstMatch
        let draft = "Unsent navigation test"
        enterDraft(draft, into: input, in: app)
        // A failed element predicate captures the entire hierarchy while typing is still in flight.
        let deadline = ContinuousClock.now.advanced(by: .seconds(20))
        var value = input.value as? String
        while value != draft && ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(200))
            value = input.value as? String
        }
        XCTAssertLessThanOrEqual(ContinuousClock.now, deadline)
        XCTAssertEqual(value, draft)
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
        assertThread("Triage Gmail", in: app)

        app.buttons["thread-switcher"].tap()
        let iCloud = app.buttons["thread-preview-icloud"]
        XCTAssertTrue(iCloud.waitForExistence(timeout: 5))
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
    func testHomeSearchFindsSiblingTitlesAndFolders() {
        let app = launchPreview()
        app.buttons["threads-toggle.preview-pepper"].tap()
        app.buttons["Search"].tap()
        let search = app.textFields["Search threads"]
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.tap()
        search.typeText("iCloud")
        recordScreenshot("Home search for iCloud", in: app)

        XCTAssertTrue(app.buttons["thread.preview-icloud"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["thread.preview-gmail"].exists)
        XCTAssertFalse(app.buttons["thread.preview-weekend"].exists)

        app.buttons["Cancel"].tap()
        app.buttons["Search"].tap()
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.tap()
        search.typeText("Email")
        XCTAssertTrue(app.buttons["thread.preview-gmail"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["thread.preview-icloud"].exists)
        XCTAssertFalse(app.buttons["thread.preview-weekend"].exists)
        XCTAssertFalse(app.buttons["thread.preview-routine"].exists)
        let result = app.buttons["thread.preview-icloud"]
        if !result.isHittable || result.frame.maxY > search.frame.minY {
            search.typeText("\n")
            XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 5))
        }
        XCTAssertTrue(result.isHittable)
        XCTAssertLessThanOrEqual(result.frame.maxY, search.frame.minY)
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
    func testOpeningThreadsFromSlashButtonPreservesUnsentDraft() {
        let app = launchPreview()
        openGmail(in: app)
        let input = app.descendants(matching: .any).matching(identifier: "message-input").firstMatch
        let draft = "Unsent manual command draft"
        // On iOS 26.2, XCTest can drop the rest of a typing event as the inline disclosure appears.
        let first = String(draft.prefix(1))
        enterDraft(first, into: input, in: app)
        waitForDraft(first, in: input)
        input.typeText(String(draft.dropFirst()))
        waitForDraft(draft, in: input)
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
    func testFirstSendOffersInlineSharingWithoutAModalAndPreservesDeclinedDraft() {
        let app = launchPreview(standalone: true)
        app.buttons["threads-toggle.preview-pepper"].tap()
        app.buttons["thread.preview-icloud"].tap()
        assertThread("Triage iCloud", in: app)
        XCTAssertFalse(app.alerts.firstMatch.exists)
        let action = app.buttons["Allow and send"]
        XCTAssertFalse(action.exists)
        let input = app.descendants(matching: .any).matching(identifier: "message-input").firstMatch
        enterDraft("Review the orchard notes", into: input, in: app)
        XCTAssertTrue(action.waitForExistence(timeout: 5))
        XCTAssertTrue(action.isHittable)
        XCTAssertFalse(app.alerts.firstMatch.exists)
        app.buttons["Not now"].tap()
        XCTAssertFalse(action.exists)
        waitForDraft("Review the orchard notes", in: input)
        app.buttons["Send message"].tap()
        XCTAssertTrue(action.waitForExistence(timeout: 5))
        XCTAssertFalse(app.alerts.firstMatch.exists)
        waitForDraft("Review the orchard notes", in: input)
    }

    @MainActor
    func testComputerSuggestionIsOptionalAndOnlyInAccountChat() {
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
        waitForDraft("Explain the formula instead", in: input)
        app.terminate()
        let paired = openExample(standalone: false)
        XCTAssertFalse(paired.buttons["desktop-copy-link"].exists)
        XCTAssertFalse(paired.descendants(matching: .any)["desktop-download"].exists)
    }

    @MainActor
    func testStandaloneRosterAndComposerOnlyOfferAccountActions() {
        let app = launchPreview(standalone: true)
        XCTAssertTrue(app.staticTexts["Threads"].exists)
        XCTAssertFalse(app.staticTexts["paired-computer-status"].exists)
        recordScreenshot("Account threads without a computer status", in: app)
        XCTAssertTrue(app.buttons["New thread"].exists)
        XCTAssertFalse(app.buttons["New bot"].exists)
        XCTAssertFalse(app.buttons["New group"].exists)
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
    func testStandaloneCommandPickerOffersThreadsAndLeavesUnknownSlashTextAlone() {
        let app = launchPreview(standalone: true)
        openGmail(in: app)
        app.buttons["Slash commands"].tap()
        let threads = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "/threads")).firstMatch
        XCTAssertTrue(threads.waitForExistence(timeout: 15))
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "/steer")).firstMatch.exists)
        app.buttons["Close slash commands"].tap()
        let input = app.descendants(matching: .any).matching(identifier: "message-input").firstMatch
        enterDraft("/steer", into: input, in: app)
        waitForDraft("/steer", in: input)
        XCTAssertFalse(app.buttons["Close slash commands"].exists)

        selectThread("preview-icloud", title: "Triage iCloud", in: app)
        enterDraft("/thr", into: input, in: app)
        waitForDraft("/thr", in: input)
        XCTAssertTrue(threads.waitForExistence(timeout: 15))
        app.buttons["Close slash commands"].tap()
        selectThread("preview-gmail", title: "Triage Gmail", in: app)
        XCTAssertEqual(input.value as? String, "/steer")
    }

    @MainActor
    func testSwitchingThreadsKeepsSeparateUnsentDrafts() {
        let app = launchPreview()
        openGmail(in: app)
        assertThread("Triage Gmail", in: app)
        let input = app.descendants(matching: .any).matching(identifier: "message-input").firstMatch
        enterDraft("Gmail draft only", into: input, in: app)

        selectThread("preview-icloud", title: "Triage iCloud", in: app)
        XCTAssertNotEqual(input.value as? String, "Gmail draft only")
        enterDraft("iCloud draft only", into: input, in: app)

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
    func testUpdatesKeepSiblingThreadsSeparate() {
        let app = launchPreview()
        app.buttons["updates-button"].tap()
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
        input.typeText(draft)
    }

    @MainActor
    private func waitForDraft(_ text: String, in input: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
        let typed = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", text), object: input)
        XCTAssertEqual(XCTWaiter.wait(for: [typed], timeout: 15), .completed, file: file, line: line)
    }

    @MainActor
    private func launchPreview(standalone: Bool = false, computerHelp: Bool = false) -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.terminate()
        app.launchArguments = [
            "-startupbot.ga4.optIn", "NO",
            "-store-preview", "-threads-preview",
            "-AppleLanguages", "(en)", "-AppleLocale", "en_US", "-companion.prefs.language", "en",
            "-companion.prefs.islandIntro", "never",
            "-companion.onboarding.welcomeSeen", "YES",
            "-companion.onboarding.notificationsSeen", "YES"
        ]
        if computerHelp { app.launchArguments.append("-computer-help-preview") }
        if standalone { app.launchArguments.append("-standalone-threads-preview") }
        app.launch()
        let roster = app.buttons["threads-toggle.preview-pepper"]
        if !roster.waitForExistence(timeout: 10) {
            app.terminate()
            app.launch()
            XCTAssertTrue(roster.waitForExistence(timeout: 10))
        }
        return app
    }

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
        let header = app.buttons["thread-switcher"]
        let expected = NSPredicate(format: "label == %@", "Switch thread: \(title)")
        let appeared = XCTNSPredicateExpectation(predicate: expected, object: header)
        XCTAssertEqual(XCTWaiter.wait(for: [appeared], timeout: 15), .completed)
    }

    @MainActor
    private func recordScreenshot(_ name: String, in app: XCUIApplication) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
