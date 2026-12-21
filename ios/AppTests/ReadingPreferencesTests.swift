import SwiftUI
import XCTest
@testable import StartupBot

final class ReadingPreferencesTests: XCTestCase {
    func testWallpaperKeepsRetinaDetailAndBoundsDecodeSize() {
        XCTAssertEqual(ChatPaper.pixelLimit(width: 1284, height: 2778), 2778)
        XCTAssertEqual(ChatPaper.pixelLimit(width: 3840, height: 2160), 3840)
        XCTAssertEqual(ChatPaper.pixelLimit(width: 8192, height: 8192), 2880)
        XCTAssertEqual(ChatPaper.pixelLimit(width: 160, height: 160), 160)
    }

    func testWallpaperCoversThePhoneWithoutMagnifyingSmallStickers() {
        let screen = CGSize(width: 428, height: 926)
        let icon = CGSize(width: 160, height: 160)
        XCTAssertEqual(ChatPaper.displaySize(icon, in: screen), icon)
        XCTAssertEqual(ChatPaper.displaySize(CGSize(width: 1284, height: 2778), in: screen), screen)
        XCTAssertEqual(ChatPaper.displaySize(CGSize(width: 2400, height: 1200), in: screen), CGSize(width: 1852, height: 926))
        let landscape = CGSize(width: screen.height, height: screen.width)
        XCTAssertEqual(ChatPaper.displaySize(CGSize(width: 1200, height: 2400), in: landscape), CGSize(width: 926, height: 1852))
        let narrow = CGSize(width: 320, height: 1440)
        XCTAssertEqual(ChatPaper.displaySize(narrow, in: screen), narrow)
    }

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
