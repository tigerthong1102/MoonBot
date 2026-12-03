import CompanionCore
import Foundation
import XCTest

final class MobileExcerptSelectionTests: XCTestCase {
    func testForegroundRevalidationKeepsUnchangedSelectionAndDropsForgottenOrErasedSource() throws {
        let decoder = JSONDecoder()
        func rows(_ revision: Int, _ items: String) throws -> CompanionClient.ExcerptList {
            try decoder.decode(CompanionClient.ExcerptList.self, from: Data("{\"revision\":\(revision),\"items\":\(items)}".utf8))
        }
        func scope(_ generation: Int) throws -> CompanionClient.MobileHistoryScope {
            try decoder.decode(CompanionClient.MobileHistoryScope.self, from: Data("{\"account\":\"alice\",\"historyGeneration\":\(generation)}".utf8))
        }
        let current = try rows(1, #"[{"id":"web","title":"ledger","quote":"x"}]"#)
        let original = try scope(3)
        XCTAssertTrue(current.preservesPresentation(of: current, scope: original, previousScope: original))
        XCTAssertFalse(try rows(2, "[]").preservesPresentation(of: current, scope: original, previousScope: original))
        XCTAssertFalse(try current.preservesPresentation(of: current, scope: scope(4), previousScope: original))
    }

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
        XCTAssertEqual(MobileExcerptSelection.citationRange(in: content, start: 3, end: 4, quote: "\u{301}"), NSRange(location: 3, length: 1))
        XCTAssertNil(MobileExcerptSelection.citationRange(in: content, start: 1, end: 2, quote: "�"))
        XCTAssertNil(MobileExcerptSelection.citationRange(in: content, start: 3, end: 4, quote: "a"))
        XCTAssertNil(text(4, 4))
        XCTAssertNil(MobileExcerptSelection.text(in: String(repeating: "x", count: 2001), range: NSRange(location: 0, length: 2001)))
    }
}
