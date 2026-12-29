import XCTest

final class AppsDashboardUITests: XCTestCase {
    @MainActor
    func testDashboardIsOnlyOfferedForPairedComputerAndUnavailableIsNotEmpty() {
        let paired = launch(standalone: false)
        let entry = paired.buttons["settings-apps-dashboard"]
        for _ in 0..<8 {
            if entry.waitForExistence(timeout: 1) && entry.isHittable,
               entry.frame.midY < paired.frame.maxY - 90 && entry.frame.midY > 100 { break }
            let start = paired.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.74))
            let end = paired.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.35))
            start.press(forDuration: 0.08, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.1)
        }
        XCTAssertTrue(entry.isHittable)
        entry.tap()
        XCTAssertTrue(paired.navigationBars["Apps and sites"].waitForExistence(timeout: 5))
        XCTAssertTrue(paired.staticTexts["Apps could not be loaded"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertFalse(paired.staticTexts["No saved apps yet"].exists)
        paired.terminate()

        let account = launch(standalone: true)
        for _ in 0..<8 {
            XCTAssertFalse(account.buttons["settings-apps-dashboard"].exists)
            account.swipeUp()
        }
    }

    @MainActor
    private func launch(standalone: Bool) -> XCUIApplication {
        let app = XCUIApplication()
        app.terminate()
        app.launchArguments = [
            "-startupbot.ga4.optIn", "NO", "-store-preview", "-threads-preview", "-apps-dashboard-preview",
            "-AppleLanguages", "(en)", "-AppleLocale", "en_US", "-companion.prefs.language", "en",
            "-companion.prefs.islandIntro", "never", "-companion.onboarding.welcomeSeen", "YES", "-companion.onboarding.notificationsSeen", "YES"
        ]
        if standalone { app.launchArguments.append("-standalone-threads-preview") }
        app.launch()
        let bots = app.tabBars.buttons["AI Agents"]
        XCTAssertTrue(bots.waitForExistence(timeout: 10))
        bots.tap()
        XCTAssertTrue(app.buttons["Settings"].waitForExistence(timeout: 5))
        app.buttons["Settings"].tap()
        return app
    }
}
