#if DEBUG && MOBILE_CHAT_FIXTURE && targetEnvironment(simulator)
import XCTest

@MainActor
final class TextingUITests: XCTestCase {
    func testVietnamesePhoneAndAppleEmailConsentAndContactOptions() {
        let app = openTexting(language: "vi")
        defer { app.terminate() }
        capture(app, name: "vi-texting")
        XCTAssertEqual(app.buttons["texting.contact.imessage"].label, "iMessage")
        XCTAssertEqual(app.buttons["texting.contact.mail"].label, "Email")
        app.buttons["texting.link"].tap()

        let country = app.textFields["texting.country"]
        XCTAssertTrue(country.waitForExistence(timeout: 5))
        XCTAssertEqual(country.value as? String, "+84")
        XCTAssertTrue(app.staticTexts["Số điện thoại của bạn là gì?"].exists)
        capture(app, name: "vi-link-phone")
        let consent = app.switches.matching(identifier: "texting.consent").firstMatch
        let scan = app.buttons["texting.scan"]
        let request = app.buttons["texting.request"]
        let terms = app.descendants(matching: .any).matching(identifier: "texting.terms").firstMatch
        let privacy = app.descendants(matching: .any).matching(identifier: "texting.privacy").firstMatch
        reveal(terms, in: app)
        XCTAssertEqual(terms.label, "Điều khoản")
        reveal(privacy, in: app)
        XCTAssertEqual(privacy.label, "Chính sách quyền riêng tư")
        reveal(scan, in: app)
        XCTAssertFalse(scan.isEnabled)
        XCTAssertFalse(request.isEnabled)
        reveal(consent, in: app, towardsTop: true)
        XCTAssertEqual(consent.value as? String, "0")
        acceptTerms(consent)
        reveal(scan, in: app)
        XCTAssertTrue(scan.isEnabled)
        XCTAssertFalse(request.isEnabled)

        let change = app.buttons["texting.switch"]
        reveal(change, in: app, towardsTop: true)
        change.tap()
        XCTAssertTrue(app.staticTexts["Email Apple ID của bạn là gì?"].exists)
        XCTAssertFalse(country.exists)
        XCTAssertEqual(change.label, "Dùng số điện thoại")
        capture(app, name: "vi-link-apple-email")
        reveal(consent, in: app)
        XCTAssertEqual(consent.value as? String, "0")
        reveal(scan, in: app)
        XCTAssertFalse(scan.isEnabled)
    }

    func testPhoneRequestOpensMessagesOrReportsThatItIsUnavailable() {
        let app = openTexting(language: "en")
        defer { app.terminate() }
        app.buttons["texting.link"].tap()
        let sender = app.textFields["texting.sender"]
        XCTAssertTrue(sender.waitForExistence(timeout: 5))
        sender.tap()
        app.typeText("2025550100")
        XCTAssertEqual(sender.value as? String, "2025550100")
        let bot = app.textFields["texting.bot"]
        bot.tap()
        app.typeText("+12025550101")
        XCTAssertEqual(bot.value as? String, "+12025550101")
        let code = app.textFields["texting.code"]
        code.tap()
        app.typeText("123456789")
        XCTAssertEqual(code.value as? String, "123456789")
        let done = app.buttons["Done"]
        if done.exists && done.isHittable { done.tap() }
        let request = app.buttons["texting.request"]
        reveal(request, in: app)
        XCTAssertFalse(request.isEnabled)
        let consent = app.switches.matching(identifier: "texting.consent").firstMatch
        reveal(consent, in: app, towardsTop: true)
        acceptTerms(consent)
        let carrier = app.switches.matching(identifier: "texting.carrier").firstMatch
        reveal(carrier, in: app)
        XCTAssertEqual(app.staticTexts["texting.phrase"].label, "SB-123456789 ALLOW SMS")
        XCTAssertFalse(request.isEnabled)
        acceptTerms(carrier)
        reveal(request, in: app)
        XCTAssertTrue(request.isEnabled)
        request.tap()

        let unavailable = app.staticTexts["texting.notice"]
        let body = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@ OR value == %@", "SB-123456789 ALLOW SMS", "SB-123456789 ALLOW SMS")).firstMatch
        if unavailable.waitForExistence(timeout: 6) {
            XCTAssertEqual(unavailable.label, "Messages is unavailable on this device. Use an iPhone with iMessage enabled.")
        } else {
            XCTAssertTrue(body.waitForExistence(timeout: 6))
        }
    }

    private func acceptTerms(_ consent: XCUIElement) {
        // SwiftUI can expose the whole Form row as a switch. Its center is the
        // disclosure text. Both tested languages put the control on the right.
        XCTAssertEqual(consent.value as? String, "0")
        let x = consent.frame.width > 100 ? 0.86 : 0.5
        consent.coordinate(withNormalizedOffset: CGVector(dx: x, dy: 0.5)).tap()
        XCTAssertEqual(consent.value as? String, "1")
    }

    private func openTexting(language: String) -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = [
            "-startupbot.ga4.optIn", "NO", "-store-preview", "-threads-preview",
            "-AppleLanguages", "(en)", "-AppleLocale", "en_US", "-companion.prefs.language", language,
            "-companion.prefs.islandIntro", "never", "-companion.onboarding.welcomeSeen", "YES",
            "-companion.onboarding.notificationsSeen", "YES"
        ]
        app.launch()
        let settings = app.buttons[language == "vi" ? "Cài đặt" : "Settings"]
        XCTAssertTrue(settings.waitForExistence(timeout: 12))
        settings.tap()
        let texting = app.buttons["settings.texting"]
        XCTAssertTrue(texting.waitForExistence(timeout: 5))
        texting.tap()
        XCTAssertTrue(app.navigationBars[language == "vi" ? "Nhắn tin" : "Texting"].waitForExistence(timeout: 5))
        return app
    }

    private func capture(_ app: XCUIApplication, name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func reveal(_ element: XCUIElement, in app: XCUIApplication, towardsTop: Bool = false,
                        file: StaticString = #filePath, line: UInt = #line) {
        for _ in 0..<4 {
            if element.exists && element.isHittable { return }
            if towardsTop { app.swipeDown() } else { app.swipeUp() }
        }
        XCTAssertTrue(element.isHittable, file: file, line: line)
    }
}
#endif
