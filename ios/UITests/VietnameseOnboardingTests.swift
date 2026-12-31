// Modified for StartupBot; original copyright and license retained.
import XCTest

final class VietnameseOnboardingTests: XCTestCase {
    #if MOBILE_CHAT_FIXTURE
    @MainActor
    private func checkAccountOptions(_ app: XCUIApplication) {
        let next = app.buttons["mobile-login-send"]
        XCTAssertTrue(next.waitForExistence(timeout: 5))
        XCTAssertEqual(next.label, "Đăng nhập")
        XCTAssertFalse(next.isEnabled)
        XCTAssertTrue(app.textFields["mobile-login-email"].exists)
        let password = app.secureTextFields["mobile-login-password"]
        XCTAssertTrue(password.exists)
        XCTAssertEqual(password.label, "Mật khẩu")
        let send = app.buttons["mobile-login-request-code"]
        XCTAssertEqual(send.label, "Gửi mã qua email")
        XCTAssertFalse(send.isEnabled)
        XCTAssertLessThanOrEqual(app.textFields["mobile-login-email"].frame.maxY, send.frame.minY)
        XCTAssertLessThanOrEqual(send.frame.maxY, password.frame.minY)
        XCTAssertLessThanOrEqual(password.frame.maxY, next.frame.minY)
        XCTAssertEqual(app.buttons.matching(identifier: "mobile-login-send").count, 1)
        XCTAssertEqual(app.buttons.matching(identifier: "mobile-login-request-code").count, 1)
        XCTAssertFalse(app.secureTextFields["mobile-login-code"].exists)
        XCTAssertFalse(app.secureTextFields["mobile-login-factor"].exists)
        XCTAssertFalse(app.buttons["login-use-password"].exists)
        XCTAssertFalse(app.buttons["login-use-email-code"].exists)
    }

    @MainActor
    func testOfflineComputerAllowsStandaloneSignIn() {
        let app = XCUIApplication()
        app.launchArguments = [
            "-startupbot.ga4.optIn", "NO",
            "-AppleLanguages", "(vi)", "-AppleLocale", "vi_VN", "-companion.prefs.language", "vi",
            "-store-preview", "-offline-computer-preview", "-companion.onboarding.notificationsSeen", "YES"
        ]
        app.launch()
        let independent = app.buttons["Đăng ký hoặc đăng nhập"]
        XCTAssertTrue(independent.waitForExistence(timeout: 12))
        independent.tap()
        checkAccountOptions(app)
        app.buttons["mobile-login-cancel"].tap()
        XCTAssertTrue(independent.waitForExistence(timeout: 5))
    }
    #endif

    @MainActor
    func testSystemVietnameseWelcome() {
        let app = XCUIApplication()
        app.launchArguments = [
            "-startupbot.ga4.optIn", "NO",
            "-AppleLanguages", "(vi)", "-AppleLocale", "vi_VN",
            "-companion.prefs.language", "system", "--startupbot-test-fresh-welcome"
        ]
        app.launch()
        XCTAssertTrue(app.staticTexts["StartupBot"].waitForExistence(timeout: 15))
        XCTAssertTrue(app.staticTexts["Xây dựng đội ngũ AI của bạn"].exists)
        XCTAssertTrue(app.buttons["welcome-language"].exists)
    }

    @MainActor
    func testVietnameseWelcomeAndUnpairedHome() {
        let app = XCUIApplication()
        app.launchArguments = [
            "-startupbot.ga4.optIn", "NO",
            "-AppleLanguages", "(en)", "-AppleLocale", "en_US",
            "-companion.prefs.language", "vi"
        ]
        let freshWelcome = "--startupbot-test-fresh-welcome"
        app.launchArguments += [freshWelcome, "--startupbot-test-unpaired"]
        app.launch()
        XCTAssertTrue(app.staticTexts["StartupBot"].waitForExistence(timeout: 15))
        XCTAssertTrue(app.staticTexts["Xây dựng đội ngũ AI của bạn"].exists)
        #if MOBILE_CHAT_FIXTURE
        checkAccountOptions(app)
        let screen = XCTAttachment(screenshot: app.screenshot())
        screen.name = "Welcome-vi"
        screen.lifetime = .keepAlways
        add(screen)
        let computer = app.buttons["mobile-connect-computer"]
        XCTAssertEqual(computer.label, "Kết nối với máy tính")
        XCTAssertLessThan(app.buttons["mobile-login-send"].frame.midY, computer.frame.midY)
        XCTAssertEqual(app.textFields["mobile-login-email"].label, "Email")
        app.buttons["welcome-skip"].tap()
        XCTAssertTrue(computer.waitForExistence(timeout: 8))
        checkAccountOptions(app)
        #else
        let computer = app.buttons["Kết nối với máy tính"]
        XCTAssertTrue(computer.exists)
        app.buttons["Để sau"].tap()
        XCTAssertTrue(computer.waitForExistence(timeout: 8))
        #endif
        app.terminate()
        app.launchArguments.removeAll { $0 == freshWelcome }
        app.launch()
        XCTAssertTrue(computer.waitForExistence(timeout: 8))
    }
}
