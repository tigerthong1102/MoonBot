// Modified for StartupBot; original copyright and license retained.
import XCTest

final class VietnameseOnboardingTests: XCTestCase {
    #if MOBILE_CHAT_FIXTURE
    @MainActor
    func testOfflineComputerAllowsStandaloneSignIn() {
        let app = XCUIApplication()
        app.launchArguments = [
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
    func testEnglishDeviceInVietnamGetsVietnameseWelcome() {
        let app = XCUIApplication()
        app.launchArguments = [
            "-AppleLanguages", "(en)", "-AppleLocale", "en_VN",
            "-companion.prefs.language", "system", "--startupbot-test-fresh-welcome"
        ]
        app.launch()
        XCTAssertTrue(app.staticTexts["Xây dựng đội ngũ AI của bạn"].waitForExistence(timeout: 15))
        XCTAssertTrue(app.buttons["welcome-language"].exists)
    }

    @MainActor
    func testAutoSwitchesAcrossRegionsWithoutSavingTheDetectedLanguage() {
        let app = XCUIApplication()
        for (locale, title) in [("en_JP", "自分だけのAIチームをつくろう"), ("vi_NL", "Build Your AI Team")] {
            app.launchArguments = ["-AppleLanguages", "(vi)", "-AppleLocale", locale,
                                   "-companion.prefs.language", "system", "--startupbot-test-fresh-welcome"]
            app.launch()
            XCTAssertTrue(app.staticTexts[title].waitForExistence(timeout: 15), locale)
            app.terminate()
        }
    }

    @MainActor
    func testVietnameseWelcomeAndUnpairedHome() {
        let app = XCUIApplication()
        app.launchArguments = [
            "-AppleLanguages", "(en)", "-AppleLocale", "en_US",
            "-companion.prefs.language", "vi"
        ]
        let freshWelcome = "--startupbot-test-fresh-welcome"
        app.launchArguments.append(freshWelcome)
        app.launch()
        XCTAssertTrue(app.staticTexts["Xây dựng đội ngũ AI của bạn"].waitForExistence(timeout: 15))
        if app.staticTexts["Đăng nhập bằng email"].exists {
            XCTAssertTrue(app.textFields["Email"].exists)
            XCTAssertTrue(app.buttons["Gửi mã qua email"].exists)
            XCTAssertFalse(app.buttons["Gửi mã qua email"].isEnabled)
        }
        XCTAssertTrue(app.buttons["Kết nối với máy tính của tôi"].exists)
        XCTAssertFalse(app.buttons["Tiếp tục với tư cách khách"].exists)
        app.terminate()
        app.launchArguments.removeAll { $0 == freshWelcome }
        app.launchArguments += ["-companion.onboarding.welcomeSeen", "YES"]
        app.launch()
        XCTAssertTrue(app.buttons["Kết nối máy tính"].waitForExistence(timeout: 8))
        #if MOBILE_CHAT_FIXTURE
        let accountChat = app.buttons["Trò chuyện không cần máy tính"]
        XCTAssertTrue(accountChat.isHittable)
        XCTAssertLessThan(accountChat.frame.midY, app.buttons["Kết nối máy tính"].frame.midY)
        accountChat.tap()
        XCTAssertTrue(app.buttons["Gửi mã qua email"].waitForExistence(timeout: 5))
        app.buttons["mobile-login-cancel"].tap()
        #endif
    }
}
