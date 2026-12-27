import SwiftUI
import XCTest
@testable import StartupBot

final class CompanionAppearanceTests: XCTestCase {
    func testSystemDefaultAndStoredChoices() {
        XCTAssertNil(CompanionAppearance.resolved("").colorScheme)
        XCTAssertNil(CompanionAppearance.resolved("unknown").colorScheme)
        XCTAssertNil(CompanionAppearance.resolved("system").colorScheme)
        XCTAssertEqual(CompanionAppearance.resolved("light").colorScheme, .light)
        XCTAssertEqual(CompanionAppearance.resolved("dark").colorScheme, .dark)
        XCTAssertEqual(CompanionAppearance.inboxSkin(for: .light), "daylight")
        XCTAssertEqual(CompanionAppearance.inboxSkin(for: .dark), "midnight")
    }
}
