// Modified for StartupBot; original copyright and license retained.
import XCTest

final class VietnameseOnboardingTests: XCTestCase {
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
        XCTAssertTrue(app.staticTexts["Chào mừng bạn đến với StartupBot"].waitForExistence(timeout: 15))
        #if MOBILE_CHAT_FIXTURE
        XCTAssertTrue(app.staticTexts["Đăng nhập bằng email để trò chuyện với AI ngay trên điện thoại."].exists)
        let chat = app.buttons["Chat không cần máy tính"]
        XCTAssertTrue(chat.isHittable)
        XCTAssertLessThan(chat.frame.minY, app.buttons["Kết nối với máy tính của tôi"].frame.minY)
        chat.tap()
        XCTAssertTrue(app.buttons["Gửi mã qua email"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.textFields["Email"].exists)
        app.buttons["mobile-login-cancel"].tap()
        #endif
        XCTAssertTrue(app.buttons["Kết nối với máy tính của tôi"].exists)
        let later = app.buttons["Để sau"]
        XCTAssertTrue(later.isHittable)
        XCTAssertGreaterThanOrEqual(later.frame.height, 44)
        XCTAssertGreaterThanOrEqual(later.frame.width, 44)
        later.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.15)).tap()
        XCTAssertTrue(app.buttons["Kết nối máy tính"].waitForExistence(timeout: 8))
        #if MOBILE_CHAT_FIXTURE
        XCTAssertTrue(app.buttons["Chat không cần máy tính"].exists)
        #endif
        app.terminate()
        app.launchArguments.removeAll { $0 == freshWelcome }
        app.launch()
        XCTAssertTrue(app.buttons["Kết nối máy tính"].waitForExistence(timeout: 8))
    }

    @MainActor
    func testEnglishWelcomeKeepsPairingReachableWithLargeText() {
        let app = XCUIApplication()
        app.launchArguments = ["--startupbot-test-fresh-welcome", "-companion.prefs.language", "en",
                               "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityExtraLarge"]
        app.launch()
        XCTAssertTrue(app.staticTexts["Welcome to StartupBot"].waitForExistence(timeout: 15))
        let chat = app.buttons["Chat without a computer"]
        let pairing = app.buttons["Connect my computer"]
        #if MOBILE_CHAT_FIXTURE
        XCTAssertTrue(chat.exists)
        XCTAssertFalse(app.staticTexts["Pick up the same conversations from your computer."].exists)
        #elseif PAIRING_ONLY_FIXTURE
        XCTAssertFalse(chat.exists)
        XCTAssertFalse(app.staticTexts["Sign in with your email to chat with AI on this phone."].exists)
        #endif
        for _ in 0..<6 {
            if pairing.isHittable { break }
            app.swipeUp()
        }
        XCTAssertTrue(pairing.isHittable)
        pairing.tap()
        XCTAssertTrue(app.navigationBars["Connect computer"].waitForExistence(timeout: 8))
    }
}
