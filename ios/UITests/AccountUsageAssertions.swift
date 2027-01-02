import XCTest

@MainActor
extension XCUIApplication {
    func assertInlineAccountUsage() {
        XCTAssertTrue(navigationBars["Usage and limits"].waitForExistence(timeout: 5))
        XCTAssertFalse(buttons["usage-and-limits"].exists)
        XCTAssertFalse(buttons["API key"].exists)
        for text in ["USD 8.25", "API key", "StartupBot API spending limit today (UTC)", "75%", "USD 3 / USD 4"] {
            let match = NSPredicate(format: "label CONTAINS[c] %@ OR value == %@", text, text)
            let row = descendants(matching: .any).matching(match).firstMatch
            XCTAssertTrue(row.waitForExistence(timeout: 5), "Missing inline usage value \(text)")
        }
    }

    func assertPairedComputerUsage() {
        buttons["Settings"].firstMatch.tap()
        let usage = buttons["usage-and-limits"]
        XCTAssertTrue(usage.wait(for: \.isHittable, toEqual: true, timeout: 5))
        XCTAssertGreaterThanOrEqual(usage.frame.height, 44)
        XCTAssertFalse(buttons["settings-account-usage"].exists)
        usage.tap()
        XCTAssertTrue(buttons["Refresh"].firstMatch.waitForExistence(timeout: 5))
        buttons["Close"].firstMatch.tap()
        XCTAssertTrue(usage.wait(for: \.isHittable, toEqual: true, timeout: 5))
    }
}
