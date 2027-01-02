import XCTest

final class RegionalHomeIconUITests: XCTestCase {
    @MainActor
    func testRegionAndArchitectureOverridePersistThroughRelaunch() throws {
        let app = XCUIApplication()
        app.launchArguments = [
            "-startupbot.ga4.optIn", "NO", "-store-preview", "-computer-help-preview",
            "-standalone-threads-preview", "-chief-empty-home-preview",
            "-AppleLanguages", "(en)", "-AppleLocale", "en_US", "-companion.prefs.language", "en",
            "-companion.onboarding.welcomeSeen", "YES", "-companion.onboarding.notificationsSeen", "YES"
        ]
        app.launch()
        func openGallery() {
            app.primaryTab("Home").tap()
            app.buttons["Settings"].tap()
            let row = app.descendants(matching: .any).matching(identifier: "settings-home-icon").firstMatch
            // XCTest can report a hittable row with only its top edge on screen.
            let viewport = app.frame
            func readyToTap() -> Bool {
                guard row.exists else { return false }
                let frame = row.frame
                return !frame.isEmpty && viewport.contains(frame) && row.isHittable
            }
            for _ in 0..<10 {
                if readyToTap() { break }
                if row.exists && row.frame.midY < viewport.midY {
                    app.swipeDown(velocity: .slow)
                } else {
                    app.swipeUp(velocity: .slow)
                }
            }
            guard readyToTap() else {
                return XCTFail("Home icon row did not become fully visible and interactive in Settings")
            }
            row.tap()
            XCTAssertTrue(app.staticTexts["Architecture style"].waitForExistence(timeout: 5))
        }
        openGallery()
        for region in ["GB", "AU", "NZ"] {
            XCTAssertTrue(app.buttons["home-region-" + region].waitForExistence(timeout: 5), region)
        }
        let search = app.searchFields.firstMatch
        if !search.isHittable { app.swipeDown() }
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        guard search.wait(for: \.isHittable, toEqual: true, timeout: 5) else {
            return XCTFail("Region search did not become interactive")
        }
        search.tap()
        // iOS 26 can replace the navigation search field as the keyboard opens.
        guard search.hasFocus || app.keyboards.firstMatch.waitForExistence(timeout: 5) || search.hasFocus else {
            return XCTFail("Region search did not receive focus")
        }
        app.typeText("Japan")
        let japan = app.buttons["home-region-JP"]
        guard japan.waitForExistence(timeout: 20),
              japan.wait(for: \.isHittable, toEqual: true, timeout: 10) else {
            return XCTFail("Japan did not become selectable in region search")
        }
        XCTAssertEqual(app.searchFields.firstMatch.value as? String, "Japan")
        japan.tap()
        let machiya = app.buttons["home-style-JP:machiya"]
        let gassho = app.buttons["home-style-JP:gassho"]
        let kominka = app.buttons["home-style-JP:kominka"]
        for style in [machiya, gassho, kominka] {
            XCTAssertTrue(style.waitForExistence(timeout: 5))
        }
        func reopen() throws -> [UInt8] {
            app.terminate()
            app.launch()
            let tab = app.primaryTab("Home")
            XCTAssertTrue(tab.waitForExistence(timeout: 10))
            tab.tap()
            return try tabSignature(tab)
        }
        machiya.tap()
        XCTAssertTrue(machiya.isSelected)
        let first = try reopen()
        openGallery()
        XCTAssertTrue(machiya.waitForExistence(timeout: 5))
        XCTAssertTrue(machiya.isSelected)
        gassho.tap()
        XCTAssertTrue(gassho.isSelected)
        XCTAssertFalse(machiya.isSelected)
        XCTAssertFalse(app.buttons["home-style-auto"].isSelected)
        let second = try reopen()
        let delta = iconDistance(first, second)
        XCTAssertGreaterThan(delta, 2, "The actual Home tab must change architecture")
        let restored = try reopen()
        XCTAssertLessThan(iconDistance(restored, second), delta / 2)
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
