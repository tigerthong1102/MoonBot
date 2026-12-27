import XCTest

final class RegionalHomeIconUITests: XCTestCase {
    @MainActor
    func testRegionAndArchitectureOverridePersistThroughRelaunch() {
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
            XCTAssertTrue(app.staticTexts["Architecture style"].waitForExistence(timeout: 5))
        }
        openGallery()
        let search = app.searchFields.firstMatch
        if !search.isHittable { app.swipeDown() }
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        XCTAssertTrue(search.wait(for: \.isHittable, toEqual: true, timeout: 5))
        search.tap()
        guard app.keyboards.firstMatch.waitForExistence(timeout: 10) else {
            return XCTFail("Region search did not open the keyboard")
        }
        app.typeText("Japan")
        XCTAssertEqual(search.value as? String, "Japan")
        let japan = app.buttons["home-region-JP"]
        XCTAssertTrue(japan.waitForExistence(timeout: 5))
        japan.tap()
        let machiya = app.buttons["home-style-JP:machiya"]
        let gassho = app.buttons["home-style-JP:gassho"]
        let kominka = app.buttons["home-style-JP:kominka"]
        for style in [machiya, gassho, kominka] {
            XCTAssertTrue(style.waitForExistence(timeout: 5))
        }
        gassho.tap()
        XCTAssertTrue(gassho.isSelected)
        XCTAssertFalse(machiya.isSelected)
        XCTAssertFalse(app.buttons["home-style-auto"].isSelected)
        app.terminate()
        app.launch()
        openGallery()
        XCTAssertTrue(gassho.waitForExistence(timeout: 5))
        XCTAssertTrue(gassho.isSelected)
        XCTAssertFalse(app.buttons["home-style-auto"].isSelected)
        let auto = app.buttons["home-region-auto"]
        for _ in 0..<4 {
            if auto.isHittable { break }
            app.swipeUp()
        }
        XCTAssertTrue(auto.exists)
        auto.tap()
        let styleAuto = app.buttons["home-style-auto"]
        if styleAuto.waitForExistence(timeout: 3) { XCTAssertTrue(styleAuto.isSelected) }
    }
}
