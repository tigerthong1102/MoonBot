import XCTest
import UIKit
@testable import StartupBot

final class AnimalGalleryTests: XCTestCase {
    func testGalleryIsBundledAndSearchable() {
        XCTAssertEqual(AnimalCatalog.ids.count, 132)
        XCTAssertEqual(Set(AnimalCatalog.items.map(\.key)).count, 100)
        XCTAssertEqual(AnimalCatalog.matches("THỎ").map(\.id), AnimalCatalog.matches("tho").map(\.id))
        for query in ["rabbit", "ran", "rồng", "lợn", "horse", "ngua", "mèo", "chuot", "gà", "khỉ", "兔子", "貓", "龙"] {
            XCTAssertEqual(AnimalCatalog.matches(query).count, 3, query)
        }
        for id in AnimalCatalog.ids {
            XCTAssertNotNil(UIImage(named: "animals/" + id + ".png"), id)
        }
    }
}
