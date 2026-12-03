import CompanionCore
import Foundation
import XCTest

final class MobileExcerptSelectionTests: XCTestCase {
    func testUTF16SelectionMatchesTheExactSource() {
        let content = "💡a\u{301}💡"
        func text(_ start: Int, _ end: Int) -> String? {
            MobileExcerptSelection.text(in: content, range: NSRange(location: start, length: end - start))
        }
        XCTAssertEqual(text(2, 4), "a\u{301}")
        XCTAssertEqual(text(4, 6), "💡")
        XCTAssertNil(text(1, 2))
        XCTAssertNil(text(2, 3))
        XCTAssertNil(text(3, 4))
        XCTAssertNil(text(4, 4))
        XCTAssertNil(MobileExcerptSelection.text(in: String(repeating: "x", count: 2001), range: NSRange(location: 0, length: 2001)))
    }
}
