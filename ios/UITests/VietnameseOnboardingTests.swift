// Modified for StartupBot; original copyright and license retained.
import XCTest

final class VietnameseOnboardingTests: XCTestCase {
    #if MOBILE_CHAT_FIXTURE
    @MainActor
    func testOfflineComputerAllowsStandaloneSignIn() {
        let app = XCUIApplication()
        app.launchArguments = [
            "-startupbot.ga4.optIn", "NO",
            "-AppleLanguages", "(vi)", "-AppleLocale", "vi_VN", "-companion.prefs.language", "vi",
            "-store-preview", "-offline-computer-preview", "-companion.onboarding.notificationsSeen", "YES"
        ]
        app.launch()
        let independent = app.buttons["Trò chuyện không cần máy tính"]
        XCTAssertTrue(independent.waitForExistence(timeout: 12))
        independent.tap()
        XCTAssertTrue(app.buttons["Gửi mã qua email"].waitForExistence(timeout: 5))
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
        app.launchArguments.append(freshWelcome)
        app.launch()
        XCTAssertTrue(app.staticTexts["StartupBot"].waitForExistence(timeout: 15))
        XCTAssertTrue(app.staticTexts["Xây dựng đội ngũ AI của bạn"].exists)
        #if MOBILE_CHAT_FIXTURE
        let accountChat = app.buttons["Trò chuyện không cần máy tính"]
        XCTAssertTrue(accountChat.isHittable)
        XCTAssertLessThan(accountChat.frame.midY, app.buttons["Kết nối với máy tính của tôi"].frame.midY)
        XCTAssertEqual(app.staticTexts["welcome-account-intro"].label, "Đăng nhập bằng email để trò chuyện tại đây. Bạn có thể kết nối máy tính sau.")
        accountChat.tap()
        XCTAssertTrue(app.buttons["Gửi mã qua email"].waitForExistence(timeout: 5))
        let email = app.textFields["mobile-login-email"]
        XCTAssertTrue(email.waitForExistence(timeout: 5))
        XCTAssertEqual(email.label, "Email")
        app.buttons["mobile-login-cancel"].tap()
        #endif
        XCTAssertTrue(app.buttons["Kết nối với máy tính của tôi"].exists)
        app.buttons["Để sau"].tap()
        XCTAssertTrue(app.buttons["Kết nối máy tính"].waitForExistence(timeout: 8))
        #if MOBILE_CHAT_FIXTURE
        XCTAssertTrue(accountChat.isHittable)
        XCTAssertLessThan(accountChat.frame.midY, app.buttons["Kết nối máy tính"].frame.midY)
        accountChat.tap()
        XCTAssertTrue(app.buttons["Gửi mã qua email"].waitForExistence(timeout: 5))
        app.buttons["mobile-login-cancel"].tap()
        #endif
        app.terminate()
        app.launchArguments.removeAll { $0 == freshWelcome }
        app.launch()
        XCTAssertTrue(app.buttons["Kết nối máy tính"].waitForExistence(timeout: 8))
    }
}
