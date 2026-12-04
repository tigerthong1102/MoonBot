// Modified for StartupBot; original copyright and license retained.
import UIKit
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
        XCTAssertTrue(app.staticTexts["Chào mừng bạn đến với StartupBot"].exists)
        let homeChat = app.buttons["Chat không cần máy tính"]
        XCTAssertTrue(homeChat.isHittable)
        XCTAssertLessThan(homeChat.frame.minY, app.buttons["Kết nối máy tính"].frame.minY)
        XCTAssertTrue(app.staticTexts["Đăng nhập bằng email để trò chuyện với AI ngay trên điện thoại."].exists)
        XCTAssertFalse(app.staticTexts["Kết hợp thiết bị này với StartupBot để thấy các cuộc trò chuyện của bạn và trả lời bot."].exists)
        homeChat.tap()
        XCTAssertTrue(app.textFields["Email"].waitForExistence(timeout: 5))
        app.buttons["mobile-login-cancel"].tap()
        #elseif PAIRING_ONLY_FIXTURE
        XCTAssertFalse(app.buttons["Chat không cần máy tính"].exists)
        XCTAssertTrue(app.staticTexts["Kết nối khi bạn sẵn sàng"].exists)
        XCTAssertTrue(app.staticTexts["Kết hợp thiết bị này với StartupBot để thấy các cuộc trò chuyện của bạn và trả lời bot."].exists)
        #endif
        app.terminate()
        app.launchArguments.removeAll { $0 == freshWelcome }
        app.launch()
        XCTAssertTrue(app.buttons["Kết nối máy tính"].waitForExistence(timeout: 8))
        #if MOBILE_CHAT_FIXTURE
        XCTAssertTrue(app.buttons["Chat không cần máy tính"].isHittable)
        #elseif PAIRING_ONLY_FIXTURE
        XCTAssertFalse(app.buttons["Chat không cần máy tính"].exists)
        #endif
        let connect = app.buttons["Kết nối máy tính"]
        for _ in 0..<6 {
            if connect.isHittable { break }
            app.swipeUp()
        }
        XCTAssertTrue(connect.isHittable)
        connect.tap()
        XCTAssertTrue(app.navigationBars["Kết nối máy tính"].waitForExistence(timeout: 8))
    }

    @MainActor
    func testEnglishWelcomeKeepsPairingReachableWithLargeText() {
        let app = XCUIApplication()
        app.launchArguments = ["--startupbot-test-fresh-welcome", "-companion.prefs.language", "en",
                               "-UIPreferredContentSizeCategoryName", UIContentSizeCategory.accessibilityExtraLarge.rawValue]
        app.launch()
        XCTAssertTrue(app.staticTexts["Welcome to StartupBot"].waitForExistence(timeout: 15))
        let welcome = XCTAttachment(screenshot: app.screenshot())
        welcome.name = "Welcome-\(UIContentSizeCategory.accessibilityExtraLarge.rawValue)"
        welcome.lifetime = .keepAlways
        add(welcome)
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

    #if MOBILE_CHAT_FIXTURE
    @MainActor
    func testEnglishLoginHeading() {
        checkLoginHeading("Chat without a computer", language: "en", size: .large)
    }

    @MainActor
    func testLocalizedLoginHeadingsWithAccessibilityText() {
        checkLoginHeading("Chat without a computer", language: "en", size: .accessibilityExtraLarge)
        checkLoginHeading("Chat không cần máy tính", language: "vi", size: .accessibilityExtraLarge,
                          sendLabel: "Gửi mã qua email")
        checkLoginHeading("Conversar sem computador", language: "pt-BR", size: .accessibilityExtraLarge,
                          sendLabel: "Enviar código por e-mail")
    }

    @MainActor
    func testEnglishEmailEntryWithLargestText() {
        checkLoginHeading("Chat without a computer", language: "en", size: .accessibilityExtraExtraExtraLarge,
                          checkEmailEntry: true)
    }

    @MainActor
    private func checkLoginHeading(_ title: String, language: String, size: UIContentSizeCategory,
                                   sendLabel: String = "Send email code", checkEmailEntry: Bool = false) {
        let app = XCUIApplication()
        app.launchArguments = ["--startupbot-test-fresh-welcome", "-companion.prefs.language", language,
                               "-UIPreferredContentSizeCategoryName", size.rawValue]
        app.launch()
        defer { app.terminate() }
        let chat = app.buttons[title]
        XCTAssertTrue(chat.waitForExistence(timeout: 15))
        for _ in 0..<6 {
            if chat.isHittable { break }
            app.swipeUp()
        }
        chat.tap()
        XCTAssertTrue(app.buttons["mobile-login-cancel"].waitForExistence(timeout: 8))
        let send = app.buttons[sendLabel]
        XCTAssertTrue(send.exists)
        let screenshot = XCTAttachment(screenshot: app.screenshot())
        screenshot.name = "Login-\(language)-\(size.rawValue)"
        screenshot.lifetime = .keepAlways
        add(screenshot)
        let heading = app.staticTexts["mobile-login-heading"]
        guard heading.exists else { return XCTFail("Missing login heading in the form") }
        XCTAssertEqual(heading.label, title)
        XCTAssertTrue(app.frame.contains(heading.frame))
        let email = app.textFields.firstMatch
        XCTAssertLessThanOrEqual(heading.frame.maxY, email.frame.minY)
        if size.isAccessibilityCategory {
            let traits = UITraitCollection(preferredContentSizeCategory: size)
            let line = UIFont.preferredFont(forTextStyle: .largeTitle, compatibleWith: traits).lineHeight
            XCTAssertGreaterThan(heading.frame.height, line * 1.5)
        }
        guard checkEmailEntry else { return }
        if !email.isHittable { app.swipeUp() }
        email.tap()
        email.typeText("reader@example.invalid")
        for _ in 0..<4 {
            if send.isHittable { break }
            email.swipeUp()
        }
        XCTAssertTrue(send.isEnabled)
        XCTAssertTrue(send.isHittable)
        let entry = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        entry.name = "Email-entry"
        entry.lifetime = .keepAlways
        add(entry)
        let cancel = app.buttons["mobile-login-cancel"]
        cancel.tap()
        XCTAssertTrue(cancel.waitForNonExistence(timeout: 5))
    }
    #endif
}
