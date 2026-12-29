#if DEBUG && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
import XCTest

/// Exercise the real unpaired app on a dedicated, development-signed iPhone installation.
/// No preview data, Messages submission, contact access or camera access.
@MainActor
final class PhysicalTextingUITests: XCTestCase {
    func testOwnerCanReviewBothLinkMethodsBeforeSending() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = [
            "-startupbot.ga4.optIn", "NO", "-AppleLanguages", "(en)", "-AppleLocale", "en_US",
            "-companion.prefs.language", "en", "-companion.onboarding.welcomeSeen", "YES",
            "-companion.onboarding.notificationsSeen", "YES"
        ]
        app.launch()
        defer { app.terminate() }
        let settings = app.buttons["Settings"]
        XCTAssertTrue(settings.waitForExistence(timeout: 15))
        settings.tap()
        let texting = app.buttons["settings.texting"]
        XCTAssertTrue(texting.waitForExistence(timeout: 5))
        texting.tap()
        let link = app.buttons["texting.link"]
        XCTAssertTrue(link.waitForExistence(timeout: 5))
        XCTAssertEqual(app.buttons["texting.contact.imessage"].label, "iMessage")
        XCTAssertEqual(app.buttons["texting.contact.mail"].label, "Email")
        link.tap()

        let country = app.textFields["texting.country"]
        XCTAssertTrue(country.waitForExistence(timeout: 5))
        let consent = app.switches.matching(identifier: "texting.consent").firstMatch
        let scan = app.buttons["texting.scan"]
        let request = app.buttons["texting.request"]
        // Form rows beyond the viewport may not be in the accessibility tree.
        // Require a real snapshot of both buttons after each layout change.
        func revealActions() {
            for _ in 0..<4 {
                if scan.exists && scan.isHittable && request.exists && request.isHittable { return }
                app.swipeUp()
            }
            XCTAssertTrue(scan.exists && scan.isHittable)
            XCTAssertTrue(request.exists && request.isHittable)
        }
        revealActions()
        XCTAssertTrue(consent.exists && consent.isHittable)
        XCTAssertEqual(consent.value as? String, "0")
        XCTAssertFalse(scan.isEnabled)
        XCTAssertFalse(request.isEnabled)
        let x = consent.frame.width > 100 ? 0.86 : 0.5
        consent.coordinate(withNormalizedOffset: CGVector(dx: x, dy: 0.5)).tap()
        XCTAssertEqual(consent.value as? String, "1")
        XCTAssertTrue(scan.isEnabled)
        XCTAssertFalse(request.isEnabled)

        let change = app.buttons["texting.switch"]
        for _ in 0..<4 where !change.exists || !change.isHittable { app.swipeDown() }
        XCTAssertTrue(change.isHittable)
        change.tap()
        XCTAssertFalse(country.exists)
        XCTAssertEqual(change.label, "Use a phone number instead")
        revealActions()
        XCTAssertEqual(consent.value as? String, "0")
        XCTAssertFalse(scan.isEnabled)
        XCTAssertFalse(request.isEnabled)
    }
}
#endif
