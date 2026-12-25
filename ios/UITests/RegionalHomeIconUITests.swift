import XCTest

final class RegionalHomeIconUITests: XCTestCase {
    @MainActor
    func testRegionAndPaletteOverridePersistThroughRelaunch() {
        let app = XCUIApplication()
        app.launchArguments = [
            "-startupbot.ga4.optIn", "NO", "-store-preview", "-computer-help-preview",
            "-standalone-threads-preview", "-chief-empty-home-preview",
            "-AppleLanguages", "(en)", "-AppleLocale", "en_US", "-companion.prefs.language", "en",
            "-companion.onboarding.welcomeSeen", "YES", "-companion.onboarding.notificationsSeen", "YES"
        ]
        app.launch()
        func openGallery() {
            app.tabBars.buttons["Home"].tap()
            app.buttons["Settings"].tap()
            let row = app.descendants(matching: .any).matching(identifier: "settings-home-icon").firstMatch
            for _ in 0..<10 {
                if row.exists && row.isHittable { break }
                app.swipeUp()
            }
            XCTAssertTrue(row.isHittable)
            row.tap()
            XCTAssertTrue(app.buttons["home-palette-ocean"].waitForExistence(timeout: 5))
        }
        openGallery()
        app.buttons["home-palette-clay"].tap()
        let search = app.searchFields.firstMatch
        if !search.isHittable { app.swipeDown() }
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.tap()
        search.typeText("Japan")
        let japan = app.buttons["home-region-JP"]
        XCTAssertTrue(japan.waitForExistence(timeout: 5))
        japan.tap()
        XCTAssertTrue(japan.isSelected)
        app.terminate()
        app.launch()
        openGallery()
        XCTAssertTrue(app.buttons["home-palette-clay"].isSelected)
        let field = app.searchFields.firstMatch
        if !field.isHittable { app.swipeDown() }
        field.tap()
        field.typeText("Japan")
        XCTAssertTrue(app.buttons["home-region-JP"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["home-region-JP"].isSelected)
        // Restore the disposable fixture's default appearance.
        if app.buttons["Cancel"].exists { app.buttons["Cancel"].tap() }
        else if let typed = field.value as? String {
            field.tap()
            field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: typed.count))
        }
        if app.buttons["home-region-auto"].waitForExistence(timeout: 3) { app.buttons["home-region-auto"].tap() }
        app.buttons["home-palette-ocean"].tap()
    }
}
