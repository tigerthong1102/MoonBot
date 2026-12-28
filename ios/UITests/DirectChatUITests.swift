import XCTest

final class DirectChatUITests: XCTestCase {
    #if MOBILE_CHAT_FIXTURE
    @MainActor
    func testInvalidEmailStaysOnWelcome() async throws {
        let app = XCUIApplication()
        app.launchArguments = ["-startupbot.ga4.optIn", "NO", "-AppleLanguages", "(en)", "-AppleLocale", "en_US",
                               "-companion.prefs.language", "en", "--startupbot-test-fresh-welcome"]
        app.launch()
        let email = app.textFields["mobile-login-email"]
        XCTAssertTrue(email.waitForExistence(timeout: 15))
        let submit = app.buttons["mobile-login-send"]
        XCTAssertFalse(submit.isEnabled)
        XCTAssertLessThan(email.frame.midY, submit.frame.midY)
        XCTAssertLessThan(submit.frame.midY, app.buttons["mobile-connect-computer"].frame.midY)
        guard email.wait(for: \.isHittable, toEqual: true, timeout: 5) else {
            return XCTFail("Email field is not ready")
        }
        email.tap()
        // The welcome scroll view can replace the field's accessibility snapshot
        // as the keyboard opens. Type once through the first responder, then
        // verify the exact destination and value before attempting to submit.
        let keyboard = app.keyboards.firstMatch
        guard email.hasFocus || keyboard.waitForExistence(timeout: 5) || email.hasFocus else {
            return XCTFail("Email field did not receive keyboard focus")
        }
        app.typeText("invalid")
        let deadline = ContinuousClock.now.advanced(by: .seconds(15))
        while email.value as? String != "invalid" && ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(200))
        }
        XCTAssertEqual(email.value as? String, "invalid")
        XCTAssertTrue(submit.isEnabled)
        submit.tap()
        XCTAssertTrue(app.staticTexts["Enter a valid email address."].waitForExistence(timeout: 5))
        XCTAssertFalse(app.textFields["mobile-login-code"].exists)
        XCTAssertTrue(email.isEnabled)
    }
    #endif

    @MainActor
    func testDirectChatOpensWithoutSignIn() throws {
        let app = XCUIApplication()
        app.launchArguments = ["-startupbot.ga4.optIn", "NO", "-AppleLanguages", "(en)", "-AppleLocale", "en_US",
                               "-companion.prefs.language", "en", "--startupbot-test-fresh-welcome"]
        app.launch()
        defer {
            app.terminate()
            XCTAssertTrue(app.wait(for: .notRunning, timeout: 10))
        }
        XCTAssertTrue(app.staticTexts["StartupBot"].waitForExistence(timeout: 15))
        XCTAssertFalse(app.buttons["direct-chat-open"].exists)
        XCTAssertFalse(app.buttons["Chat without a computer"].exists)
        XCTAssertFalse(app.buttons["Continue as guest"].exists)
        let skip = app.buttons["welcome-skip"]
        guard skip.isHittable else { return XCTFail("The welcome close button is not tappable") }
        skip.tap()
        let open = app.buttons["direct-chat-open"]
        guard open.waitForExistence(timeout: 15) else {
            return XCTFail(skip.exists ? "Welcome stayed open after one tap" : "Direct chat entry did not appear")
        }
        XCTAssertFalse(skip.exists)
        open.tap()
        XCTAssertTrue(app.secureTextFields["direct-chat-key"].waitForExistence(timeout: 6))
        XCTAssertFalse(app.buttons["direct-chat-save"].isEnabled)
        XCTAssertTrue(app.textFields["direct-chat-model"].exists)
        let picker = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Provider")).firstMatch
        XCTAssertTrue(picker.waitForExistence(timeout: 5))
        picker.tap()
        let choices = app.buttons.matching(identifier: "Claude")
        XCTAssertTrue(choices.firstMatch.waitForExistence(timeout: 5))
        let claude = try XCTUnwrap(choices.allElementsBoundByIndex.first(where: { $0.isHittable }))
        claude.tap()
        XCTAssertEqual(app.textFields["direct-chat-model"].placeholderValue, "claude-haiku-4-5")
        XCTAssertTrue(app.secureTextFields["direct-chat-key"].exists)
        XCTAssertTrue(app.textFields["direct-chat-model"].exists)

        let key = app.secureTextFields["direct-chat-key"]
        let model = app.textFields["direct-chat-model"]
        let save = app.buttons["direct-chat-save"]
        key.tap()
        key.typeText("short")
        XCTAssertFalse(save.isEnabled)
        model.tap()
        model.typeText("claude-haiku-4-5")
        XCTAssertTrue(save.isEnabled)
        save.tap()
        XCTAssertTrue(app.staticTexts["Check your API key and model ID."].waitForExistence(timeout: 5))
        XCTAssertTrue(key.exists)
        XCTAssertTrue(model.exists)
    }
}
