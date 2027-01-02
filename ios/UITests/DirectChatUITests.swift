import UIKit
import XCTest

final class DirectChatUITests: XCTestCase {
    #if MOBILE_CHAT_FIXTURE
    @MainActor
    private func launchAccountProvider(withComputers: Bool = false) -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = [
            "-startupbot.ga4.optIn", "NO", "-store-preview", "-computer-help-preview",
            "-standalone-threads-preview", "-chief-empty-home-preview", "-AppleLanguages", "(en)",
            "-companion.prefs.language", "en", "-companion.prefs.islandIntro", "never",
            "-companion.onboarding.welcomeSeen", "YES", "-companion.onboarding.notificationsSeen", "YES",
            "--isolated-api-home-test", "-consent-preview", "--fresh-account-provider-fixture"
        ]
        if withComputers { app.launchArguments.append("-computer-switcher-preview") }
        app.launch()
        let draft = app.textFields["direct-chat-draft"]
        let key = app.secureTextFields["direct-chat-key"]
        let intro = app.buttons["home-api-key"]
        XCTAssertTrue(intro.waitForExistence(timeout: 8))
        XCTAssertFalse(app.staticTexts["Connect AI to get started"].exists)
        XCTAssertFalse(app.buttons["home-subscription-help"].exists)
        intro.tap()
        XCTAssertTrue(key.waitForExistence(timeout: 6))
        key.tap()
        key.typeText("fixture-local-only\n")
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 5))
        let selector = app.buttons["direct-chat-choose-provider"]
        let save = app.buttons["direct-chat-save"]
        XCTAssertTrue(selector.wait(for: \.isHittable, toEqual: true, timeout: 5))
        XCTAssertFalse(save.isEnabled)
        selector.tap()
        let provider = app.buttons["OpenAI"]
        XCTAssertTrue(provider.wait(for: \.isHittable, toEqual: true, timeout: 5))
        provider.tap()
        XCTAssertTrue(app.buttons["direct-chat-model-picker"].waitForExistence(timeout: 6))
        XCTAssertTrue(save.wait(for: \.isEnabled, toEqual: true, timeout: 5))
        XCTAssertTrue(save.wait(for: \.isHittable, toEqual: true, timeout: 5))
        save.tap()
        XCTAssertTrue(draft.waitForExistence(timeout: 8))
        XCTAssertTrue(app.staticTexts["home-api-recipient"].exists)
        return app
    }

    @MainActor
    func testProviderDraftSurvivesCancelledWorkspaceSwitchAndPairing() {
        let app = launchAccountProvider(withComputers: true)
        defer { app.terminate() }
        let draft = app.textFields["direct-chat-draft"]
        let text = "Keep this provider draft"
        draft.tap()
        draft.typeText(text)
        app.buttons["Hide keyboard"].tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 5))
        app.primaryTab("AI Agents").tap()
        let workspace = app.buttons["agents-workspace-switch"]
        XCTAssertTrue(workspace.waitForExistence(timeout: 5))
        workspace.tap()
        let other = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "MacBook Air")).firstMatch
        XCTAssertTrue(other.wait(for: \.isHittable, toEqual: true, timeout: 5))
        other.tap()
        let discard = app.alerts.buttons["Discard changes"]
        XCTAssertTrue(discard.waitForExistence(timeout: 5))
        app.alerts.buttons["Cancel"].tap()
        XCTAssertTrue(discard.waitForNonExistence(timeout: 5))
        XCTAssertTrue(other.wait(for: \.isHittable, toEqual: true, timeout: 5))
        app.buttons["Close"].firstMatch.tap()
        app.primaryTab("Home").tap()
        XCTAssertTrue(draft.waitForExistence(timeout: 5))
        XCTAssertEqual(draft.value as? String, text)
        app.buttons["Settings"].tap()
        let computers = app.descendants(matching: .any).matching(identifier: "settings-computers").firstMatch
        XCTAssertTrue(computers.wait(for: \.isHittable, toEqual: true, timeout: 5))
        computers.tap()
        let another = app.buttons["Connect another computer"]
        XCTAssertTrue(another.wait(for: \.isHittable, toEqual: true, timeout: 5))
        another.tap()
        let cancel = app.buttons["Not now"]
        XCTAssertTrue(cancel.waitForExistence(timeout: 5))
        cancel.tap()
        XCTAssertTrue(draft.waitForExistence(timeout: 5))
        XCTAssertEqual(draft.value as? String, text)
        app.buttons["home-account-source"].tap()
        XCTAssertTrue(discard.waitForExistence(timeout: 5))
        discard.tap()
        let standardDraft = app.textFields["home-chat-input"]
        XCTAssertTrue(standardDraft.waitForExistence(timeout: 5))
        XCTAssertNotEqual(standardDraft.value as? String, text)
        app.buttons["home-api-source"].tap()
        XCTAssertTrue(draft.waitForExistence(timeout: 5))
        XCTAssertNotEqual(draft.value as? String, text)
    }

    @MainActor
    func testReturningAccountOpensSavedAIWithoutReenteringKey() {
        let app = launchAccountProvider()
        defer { app.terminate() }
        let draft = app.textFields["direct-chat-draft"]
        let key = app.secureTextFields["direct-chat-key"]
        let intro = app.buttons["home-api-key"]
        app.terminate()
        XCTAssertTrue(app.wait(for: .notRunning, timeout: 10))
        app.launchArguments.removeAll { $0 == "--fresh-account-provider-fixture" }
        app.launch()
        XCTAssertTrue(draft.waitForExistence(timeout: 12))
        XCTAssertTrue(app.staticTexts["home-api-recipient"].exists)
        XCTAssertFalse(key.exists)
        XCTAssertFalse(intro.exists)
        XCTAssertFalse(app.textFields["mobile-login-email"].exists)
        let screenshot = XCTAttachment(screenshot: app.screenshot())
        screenshot.name = "Restored-account-AI"
        screenshot.lifetime = .keepAlways
        add(screenshot)
        app.buttons["home-account-source"].tap()
        XCTAssertTrue(app.buttons["home-api-source"].waitForExistence(timeout: 5))
        XCTAssertFalse(intro.exists)
        app.buttons["home-api-source"].tap()
        XCTAssertTrue(draft.waitForExistence(timeout: 5))
        draft.tap()
        draft.typeText("Keep this draft")
        let privacy = app.buttons["direct-chat-privacy"]
        XCTAssertTrue(privacy.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["Allow and send"].exists)
        let permission = app.switches["privacy-ai-sharing"]
        for button in [privacy, app.buttons["direct-chat-send"]] {
            button.tap()
            XCTAssertTrue(permission.waitForExistence(timeout: 6))
            XCTAssertEqual(permission.value as? String, "0")
            app.buttons["Done"].tap()
            XCTAssertTrue(privacy.waitForExistence(timeout: 5))
            XCTAssertEqual(draft.value as? String, "Keep this draft")
        }
    }

    @MainActor
    func testSavedKeyOpensHomeAndUnchangedModelKeepsDraft() async throws {
        continueAfterFailure = false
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
        XCTAssertTrue(key.waitForExistence(timeout: 6))
        XCTAssertFalse(app.staticTexts["No StartupBot account or computer needed."].exists)
        // The field can appear in the accessibility tree while its sheet is still moving.
        func focusKey() async throws -> Bool {
            guard try await app.hasStableVisibleFrame(key),
                  try await app.waitForHitTarget(key) else { return false }
            key.tap()
            return key.hasFocus || app.keyboards.firstMatch.waitForExistence(timeout: 5) || key.hasFocus
        }
        guard try await focusKey() else { return XCTFail("API key field was not ready for input") }
        key.typeText("fixture-local-only")
        let save = app.buttons["direct-chat-save"]
        if UIDevice.current.userInterfaceIdiom == .pad {
            key.typeText("\n")
            let deadline = ContinuousClock.now.advanced(by: .seconds(5))
            var bounds = save.frame
            var settled = false
            while ContinuousClock.now < deadline {
                try await Task.sleep(for: .milliseconds(250))
                let current = save.frame
                if current == bounds && !current.isEmpty && save.isHittable && save.isEnabled {
                    settled = true
                    break
                }
                bounds = current
            }
            guard settled else { return XCTFail("Save button did not settle after editing the key") }
        }
        XCTAssertTrue(save.isEnabled && save.isHittable)
        save.tap()
        guard key.waitForNonExistence(timeout: 8) else {
            return XCTFail("Save did not close the provider form")
        }
        let draft = app.textFields["direct-chat-draft"]
        guard draft.waitForExistence(timeout: 8) else {
            return XCTFail("Home did not expose a draft after saving the key. App state: \(app.state.rawValue)")
        }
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
                                                       "home-api-details", "API key")).firstMatch
        XCTAssertTrue(details.waitForExistence(timeout: 5))
        XCTAssertFalse(details.label.contains("qa-new-chat-model"))
        XCTAssertTrue(app.staticTexts["home-api-recipient"].label.contains("qa-new-chat-model"))
        details.tap()
        let editModel = app.buttons["home-api-model"]
        XCTAssertTrue(editModel.waitForExistence(timeout: 5))
        app.buttons["Replace key"].tap()
        XCTAssertTrue(key.waitForExistence(timeout: 5))
        guard try await focusKey() else { return XCTFail("Replacement key field was not ready for input") }
        key.typeText("sk-ant-local-fixture")
        key.typeText("\n")
        guard app.keyboards.firstMatch.waitForNonExistence(timeout: 5) else {
            return XCTFail("The replacement key keyboard did not dismiss after Done")
        }
        let replacement = app.buttons.matching(NSPredicate(format: "identifier == %@ AND value == %@",
                                                           "direct-chat-model-picker", "claude-opus-5-6")).firstMatch
        guard replacement.waitForExistence(timeout: 5) else {
            return XCTFail("Replacing the key did not select the expected Claude model")
        }
        let cancel = app.buttons["Cancel"].firstMatch
        if !cancel.isHittable { app.swipeUp() }
        cancel.tap()
        XCTAssertTrue(draft.waitForExistence(timeout: 5))
        XCTAssertEqual(draft.value as? String, "Unsent")
        XCTAssertTrue(details.waitForExistence(timeout: 5))
        if !editModel.exists { details.tap() }
        XCTAssertTrue(editModel.waitForExistence(timeout: 5))
        editModel.tap()
        let select = app.buttons["direct-chat-model-picker"]
        guard select.waitForExistence(timeout: 6) else {
            return XCTFail("Reopening the saved model picker did not show the selection")
        }
        XCTAssertEqual(select.value as? String, "qa-new-chat-model")
        select.tap()
        XCTAssertTrue(app.buttons["qa-new-chat-model"].waitForExistence(timeout: 6))
        XCTAssertFalse(app.buttons["gpt-5.4-nano"].exists)
        app.buttons["qa-new-chat-model"].tap()
        app.buttons["direct-chat-save"].tap()
        XCTAssertTrue(draft.waitForExistence(timeout: 5))
        XCTAssertEqual(draft.value as? String, "Unsent")
        XCTAssertFalse(app.alerts.firstMatch.exists)
    }

    @MainActor
    func testCloseProviderSetupReturnsToWelcome() async throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-startupbot.ga4.optIn", "NO", "-AppleLanguages", "(en)", "-AppleLocale", "en_US",
                               "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryL",
                               "-companion.prefs.language", "en", "--startupbot-test-fresh-welcome"]
        app.launch()
        defer { app.terminate() }
        guard app.wait(for: .runningForeground, timeout: 5),
              try await app.hasStableVisibleFrame(app.windows.firstMatch) else {
            return XCTFail("Welcome window did not settle in the foreground")
        }
        let provider = app.buttons["mobile-provider-OpenAI"]
        XCTAssertTrue(provider.waitForExistence(timeout: 12))
        let providers = ["OpenAI", "Claude", "Gemini", "OpenRouter", "Grok", "DeepSeek"]
        let tiles = providers.map { app.buttons["mobile-provider-" + $0] }
        let more = app.buttons["mobile-provider-more"]
        for (index, tile) in tiles.enumerated() {
            XCTAssertTrue(tile.exists, providers[index])
            XCTAssertGreaterThanOrEqual(tile.frame.height, 44)
            XCTAssertGreaterThanOrEqual(tile.frame.width, 44)
            XCTAssertLessThanOrEqual(tile.frame.maxY, more.frame.minY)
            for other in tiles.prefix(index) {
                XCTAssertFalse(tile.frame.insetBy(dx: 1, dy: 1).intersects(other.frame))
            }
        }
        XCTAssertFalse(app.buttons["mobile-provider-ChatGPT"].exists)
        let pair = app.buttons["mobile-connect-computer"]
        let email = app.buttons["mobile-login-send"]
        XCTAssertTrue(pair.isEnabled)
        XCTAssertGreaterThanOrEqual(pair.frame.height, 55)
        XCTAssertEqual(pair.frame.width, email.frame.width, accuracy: 1)
        let help = app.staticTexts["mobile-subscription-help"]
        XCTAssertTrue(help.exists)
        XCTAssertTrue(help.label.contains("Connect on your computer first"))
        XCTAssertGreaterThanOrEqual(help.frame.minY, more.frame.maxY)
        XCTAssertGreaterThanOrEqual(pair.frame.minY, help.frame.maxY)
        for index in 0..<6 {
            XCTAssertEqual(tiles[index].frame.midY, tiles[index < 3 ? 0 : 3].frame.midY, accuracy: 1)
        }
        XCTAssertLessThanOrEqual(tiles[2].frame.maxY, tiles[3].frame.minY)
        XCTAssertLessThanOrEqual(tiles[5].frame.maxY - tiles[0].frame.minY, 96)
        XCTAssertTrue(app.staticTexts["API"].exists)
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = "New welcome"
        shot.lifetime = .keepAlways
        add(shot)
        if !provider.isHittable { app.swipeUp() }
        guard try await app.hasStableVisibleFrame(provider, requireHitTarget: true), provider.isEnabled else {
            return XCTFail("Welcome OpenAI provider did not become a stable, enabled hit target")
        }
        provider.tap()
        let close = app.buttons["direct-chat-close"]
        guard close.waitForExistence(timeout: 5) else {
            let failureShot = XCTAttachment(screenshot: app.screenshot())
            failureShot.name = "Welcome provider did not open after one tap"
            failureShot.lifetime = .keepAlways
            add(failureShot)
            let visible = provider.exists
            let frame = visible ? String(describing: provider.frame) : "absent"
            return XCTFail("OpenAI setup did not open after one tap; welcomeProviderExists=\(visible), " +
                           "welcomeProviderFrame=\(frame), keyFieldExists=\(app.secureTextFields["direct-chat-key"].exists)")
        }
        XCTAssertEqual(close.label, "Close")
        XCTAssertGreaterThanOrEqual(close.frame.width, 44)
        XCTAssertGreaterThanOrEqual(close.frame.height, 44)
        close.tap()
        XCTAssertTrue(close.waitForNonExistence(timeout: 5))
        XCTAssertTrue(app.buttons["mobile-provider-more"].waitForExistence(timeout: 5))
        if !pair.isHittable { app.swipeUp() }
        XCTAssertTrue(pair.wait(for: \.isHittable, toEqual: true, timeout: 5))
        pair.tap()
        XCTAssertTrue(app.buttons["Scan QR code"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.secureTextFields["direct-chat-key"].exists)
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
        XCTAssertTrue(app.navigationBars["Connect AI"].waitForExistence(timeout: 5))
        let choices = app.buttons.matching(identifier: "mobile-provider-OpenAI")
        XCTAssertEqual(choices.count, 1)
        choices.element.tap()
        let input = app.secureTextFields["direct-chat-key"]
        XCTAssertTrue(input.waitForExistence(timeout: 8))
        let menu = app.buttons["direct-chat-model-picker"]
        XCTAssertEqual(menu.value as? String, "gpt-6.3-astra")
        input.tap()
        input.typeText("sk-ant-local-fixture")
        let detected = app.buttons.matching(NSPredicate(format: "identifier == %@ AND value == %@",
                                                        "direct-chat-model-picker", "claude-opus-5-6")).firstMatch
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
        XCTAssertTrue(submit.wait(for: \.isHittable, toEqual: true, timeout: 5))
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
        XCTAssertEqual(menu.value as? String, "claude-opus-5-6")
        menu.tap()
        XCTAssertTrue(app.buttons["claude-sonnet-4-6"].waitForExistence(timeout: 5))
        XCTAssertFalse(mini.exists)
        app.buttons["Model ID"].tap()
        XCTAssertTrue(app.textFields["direct-chat-model"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.textFields["direct-chat-model"].placeholderValue, "claude-opus-5-6")
        XCTAssertTrue(app.secureTextFields["direct-chat-key"].exists)
        XCTAssertTrue(app.textFields["direct-chat-model"].exists)

        let key = app.secureTextFields["direct-chat-key"]
        let model = app.textFields["direct-chat-model"]
        let save = app.buttons["direct-chat-save"]
        key.tap()
        key.typeText("short")
        XCTAssertFalse(save.isEnabled)
        XCTAssertTrue(app.descendants(matching: .any)["direct-chat-provider-destination"].waitForExistence(timeout: 5))
        key.typeText("\n")
        let keyboard = app.keyboards.firstMatch
        guard keyboard.waitForNonExistence(timeout: 5),
              model.wait(for: \.isHittable, toEqual: true, timeout: 5) else {
            return XCTFail("The model field was not ready after leaving the key field")
        }
        model.tap()
        guard model.hasFocus || keyboard.waitForExistence(timeout: 5) || model.hasFocus else {
            return XCTFail("Model ID did not receive keyboard focus")
        }
        let modelID = "claude-haiku-4-5"
        app.typeText(modelID)
        // After a system banner, accessibility can still expose a prefix while typing finishes.
        let entered = app.textFields.matching(NSPredicate(format: "identifier == %@ AND value == %@",
                                                         "direct-chat-model", modelID)).firstMatch
        guard entered.waitForExistence(timeout: 5) else {
            return XCTFail("The model field did not finish receiving the full model ID")
        }
        XCTAssertEqual(model.value as? String, modelID)
        XCTAssertTrue(save.isEnabled)
        save.tap()
        let warning = app.staticTexts["Check your API key and model ID."]
        XCTAssertTrue(warning.waitForExistence(timeout: 5))
        XCTAssertTrue(key.wait(for: \.isHittable, toEqual: true, timeout: 5))
        XCTAssertFalse(app.keyboards.firstMatch.exists)
        XCTAssertTrue(app.frame.contains(warning.frame))
        XCTAssertEqual(model.value as? String, modelID)
        XCTAssertTrue(model.exists)
        key.tap()
        key.typeText("x")
        XCTAssertTrue(warning.waitForNonExistence(timeout: 5))
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 5))
        XCTAssertTrue(save.exists)
        XCTAssertEqual(model.value as? String, modelID)
    }
}
