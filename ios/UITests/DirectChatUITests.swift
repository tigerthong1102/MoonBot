import XCTest

final class DirectChatUITests: XCTestCase {
    @MainActor
    func testInvalidEmailStaysOnWelcome() throws {
        let app = XCUIApplication()
        app.launchArguments = ["-companion.prefs.language", "en", "--startupbot-test-fresh-welcome"]
        app.launch()
        XCTAssertTrue(app.buttons["Connect my computer"].waitForExistence(timeout: 15))
        try XCTSkipUnless(app.staticTexts["Sign in with email"].exists, "Pairing-only configuration")
        let email = app.textFields["Email"]
        email.tap()
        email.typeText("invalid")
        app.buttons["Send email code"].tap()
        XCTAssertTrue(app.staticTexts["Enter a valid email address."].waitForExistence(timeout: 5))
        XCTAssertFalse(app.textFields["Email code"].exists)
        XCTAssertTrue(email.isEnabled)
    }

    @MainActor
    func testDirectChatOpensWithoutSignIn() {
        let app = XCUIApplication()
        app.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US",
                               "-companion.prefs.language", "en", "--startupbot-test-fresh-welcome"]
        app.launch()
        XCTAssertTrue(app.buttons["Connect my computer"].waitForExistence(timeout: 15))
        XCTAssertFalse(app.buttons["direct-chat-open"].exists)
        XCTAssertFalse(app.buttons["Chat without a computer"].exists)
        XCTAssertFalse(app.buttons["Sign in with email"].exists)
        if app.staticTexts["Sign in with email"].exists {
            let send = app.buttons["Send email code"]
            XCTAssertTrue(app.textFields["Email"].exists)
            XCTAssertTrue(send.exists)
            XCTAssertEqual(app.staticTexts["Sign in with email"].frame.midX, app.textFields["Email"].frame.midX, accuracy: 3)
            XCTAssertFalse(send.isEnabled)
            XCTAssertLessThan(app.textFields["Email"].frame.midY, send.frame.midY)
            XCTAssertLessThan(send.frame.midY, app.buttons["Connect my computer"].frame.midY)
        }
        XCTAssertFalse(app.buttons["Continue as guest"].exists)
        app.terminate()
        app.launchArguments = ["-companion.prefs.language", "en", "-companion.onboarding.welcomeSeen", "YES"]
        app.launch()
        let open = app.buttons["direct-chat-open"]
        XCTAssertTrue(open.waitForExistence(timeout: 15))
        open.tap()
        XCTAssertTrue(app.secureTextFields["direct-chat-key"].waitForExistence(timeout: 6))
        XCTAssertFalse(app.buttons["direct-chat-save"].isEnabled)
        XCTAssertTrue(app.textFields["direct-chat-model"].exists)
        let picker = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Provider")).firstMatch
        XCTAssertTrue(picker.waitForExistence(timeout: 5))
        picker.tap()
        app.buttons["Claude"].tap()
        XCTAssertEqual(app.textFields["direct-chat-model"].placeholderValue, "claude-haiku-4-5")
        XCTAssertTrue(app.secureTextFields["direct-chat-key"].exists)
        XCTAssertTrue(app.textFields["direct-chat-model"].exists)
    }
}
