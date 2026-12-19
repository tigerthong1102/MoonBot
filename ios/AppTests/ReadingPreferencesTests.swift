import SwiftUI
import XCTest
@testable import StartupBot

final class ReadingPreferencesTests: XCTestCase {
    func testReadingSizeNeverReducesTheSystemSetting() {
        for current in DynamicTypeSize.allCases {
            XCTAssertEqual(ReadingSize.system.adjusted(current), current)
            for setting in ReadingSize.allCases {
                XCTAssertGreaterThanOrEqual(setting.adjusted(current), current)
            }
        }
        XCTAssertEqual(ReadingSize.web(ReadingSize.xxl.adjusted(.large)), "xxl")
        XCTAssertEqual(ReadingSize.web(.accessibility5), "xxl")
    }

    func testWidthUsesPhoneGuttersAsWellAsTheTabletMaximum() {
        XCTAssertLessThan(ReadingWidth.standard.maximum, ReadingWidth.wide.maximum)
        XCTAssertLessThan(ReadingWidth.wide.maximum, ReadingWidth.full.maximum)
        XCTAssertGreaterThan(ReadingWidth.standard.inset, ReadingWidth.wide.inset)
        XCTAssertGreaterThan(ReadingWidth.wide.inset, ReadingWidth.full.inset)
        XCTAssertLessThan(ReadingWidth.full.gap(44), ReadingWidth.standard.gap(44))
    }
}
