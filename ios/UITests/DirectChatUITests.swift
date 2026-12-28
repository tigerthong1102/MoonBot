import XCTest

final class DirectChatUITests: XCTestCase {
    #if MOBILE_CHAT_FIXTURE
    @MainActor
    func testSavedKeyOpensHomeAndUnchangedModelKeepsDraft() throws {
        let app = XCUIApplication()
        app.launchArguments = ["-startupbot.ga4.optIn", "NO", "-AppleLanguages", "(en)", "-AppleLocale", "en_US",
                               "-companion.prefs.language", "en", "--startupbot-test-fresh-welcome", "--isolated-api-home-test"]
        app.launch()
        defer { app.terminate() }
        XCTAssertTrue(app.buttons["mobile-provider-more"].waitForExistence(timeout: 12))
        app.buttons["mobile-provider-more"].tap()
        XCTAssertTrue(app.buttons["mobile-provider-OpenAI"].waitForExistence(timeout: 10))
        app.buttons["mobile-provider-OpenAI"].tap()
        let key = app.secureTextFields["direct-chat-key"]
        if key.waitForExistence(timeout: 4) {
            key.tap()
            key.typeText("fixture-local-only")
            app.buttons["direct-chat-save"].tap()
        }
        let draft = app.textFields["direct-chat-draft"]
        XCTAssertTrue(draft.waitForExistence(timeout: 8))
        XCTAssertTrue(app.navigationBars["Home"].exists)
        XCTAssertFalse(app.navigationBars["Chat with your API key"].exists)
        XCTAssertTrue(app.staticTexts["home-api-recipient"].exists)
        let home = XCTAttachment(screenshot: app.screenshot())
        home.name = "provider-home-isolated"
        home.lifetime = .keepAlways
        add(home)
        draft.tap()
        draft.typeText("Unsent")
        app.buttons["Hide keyboard"].tap()
        let details = app.buttons.matching(NSPredicate(format: "identifier == %@ OR label == %@",
                                                       "home-api-details", "OpenAI · gpt-5.4-mini")).firstMatch
        XCTAssertTrue(details.waitForExistence(timeout: 5))
        details.tap()
        let editModel = app.buttons["home-api-model"]
        XCTAssertTrue(editModel.waitForExistence(timeout: 5))
        editModel.tap()
        let select = app.buttons["direct-chat-model-picker"]
        XCTAssertTrue(select.waitForExistence(timeout: 6))
        select.tap()
        XCTAssertTrue(app.buttons["qa-new-chat-model"].waitForExistence(timeout: 6))
        XCTAssertFalse(app.buttons["gpt-5.4-nano"].exists)
        app.buttons["gpt-5.4-mini"].tap()
        app.buttons["direct-chat-save"].tap()
        XCTAssertTrue(draft.waitForExistence(timeout: 5))
        XCTAssertEqual(draft.value as? String, "Unsent")
        XCTAssertFalse(app.alerts.firstMatch.exists)
    }

    @MainActor
    func testCloseProviderSetupReturnsToWelcome() {
        let app = XCUIApplication()
        app.launchArguments = ["-startupbot.ga4.optIn", "NO", "-AppleLanguages", "(en)", "-AppleLocale", "en_US",
                               "-companion.prefs.language", "en", "--startupbot-test-fresh-welcome"]
        app.launch()
        defer { app.terminate() }
        let provider = app.buttons["ChatGPT"]
        XCTAssertTrue(provider.waitForExistence(timeout: 12))
        if !provider.isHittable { app.swipeUp() }
        provider.tap()
        let close = app.buttons["provider-setup-close"]
        XCTAssertTrue(close.waitForExistence(timeout: 5))
        XCTAssertEqual(close.label, "Close")
        XCTAssertGreaterThanOrEqual(close.frame.width, 44)
        XCTAssertGreaterThanOrEqual(close.frame.height, 44)
        close.tap()
        XCTAssertTrue(close.waitForNonExistence(timeout: 5))
        XCTAssertTrue(app.buttons["mobile-provider-more"].waitForExistence(timeout: 5))
    }

    @MainActor
    func testProviderFormSwitchesToMatchKeyWithoutSavingOrContactingAProvider() {
        let app = XCUIApplication()
        app.launchArguments = ["-startupbot.ga4.optIn", "NO", "-AppleLanguages", "(en)", "-AppleLocale", "en_US",
                               "-companion.prefs.language", "en", "--startupbot-test-fresh-welcome"]
        app.launch()
        defer { app.terminate() }
        let more = app.buttons["mobile-provider-more"]
        XCTAssertTrue(more.waitForExistence(timeout: 12))
        more.tap()
        app.buttons["mobile-provider-OpenAI"].tap()
        let input = app.secureTextFields["direct-chat-key"]
        XCTAssertTrue(input.waitForExistence(timeout: 8))
        let menu = app.buttons["direct-chat-model-picker"]
        XCTAssertEqual(menu.value as? String, "gpt-5.4-mini")
        input.tap()
        input.typeText("sk-ant-local-fixture")
        let detected = app.buttons.matching(NSPredicate(format: "identifier == %@ AND value == %@",
                                                        "direct-chat-model-picker", "claude-haiku-4-5")).firstMatch
        XCTAssertTrue(detected.waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["direct-chat-model-refresh"].exists)
        XCTAssertFalse(app.buttons["direct-chat-send"].exists)
    }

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
        let menu = app.buttons["direct-chat-model-picker"]
        XCTAssertTrue(menu.waitForExistence(timeout: 5))
        XCTAssertFalse(app.textFields["direct-chat-model"].exists)
        menu.tap()
        let mini = app.buttons["gpt-5.4-mini"]
        XCTAssertTrue(mini.waitForExistence(timeout: 5))
        app.buttons["gpt-5.4-nano"].tap()
        XCTAssertTrue(menu.waitForExistence(timeout: 5))
        XCTAssertEqual(menu.value as? String, "gpt-5.4-nano")
        let picker = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Provider")).firstMatch
        XCTAssertTrue(picker.waitForExistence(timeout: 5))
        picker.tap()
        let choices = app.buttons.matching(identifier: "Claude")
        XCTAssertTrue(choices.firstMatch.waitForExistence(timeout: 5))
        let claude = try XCTUnwrap(choices.allElementsBoundByIndex.first(where: { $0.isHittable }))
        claude.tap()
        XCTAssertTrue(menu.waitForExistence(timeout: 5))
        XCTAssertEqual(menu.value as? String, "claude-haiku-4-5")
        menu.tap()
        XCTAssertTrue(app.buttons["claude-sonnet-4-6"].waitForExistence(timeout: 5))
        XCTAssertFalse(mini.exists)
        app.buttons["Model ID"].tap()
        XCTAssertTrue(app.textFields["direct-chat-model"].waitForExistence(timeout: 5))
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
