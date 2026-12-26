import XCTest
@testable import CompanionCore

final class WorkspaceReviewTests: XCTestCase {
    func testOrderAndRevisionArePreserved() throws {
        let first = WorkspaceReview.Pin("bot:one", "One")
        let second = WorkspaceReview.Pin("group:two", "Two")
        let value = WorkspaceReview(revision: UUID().uuidString, pins: [first, second], folded: true, notes: [.init(text: "✓")])
        XCTAssertEqual(value.moving(first, by: -1), value)
        XCTAssertEqual(value.moving(first, by: 1).pins, [second, first])
        let wire = try JSONEncoder().encode(value)
        XCTAssertEqual(try JSONDecoder().decode(WorkspaceReview.self, from: wire), value)
    }
    func testOverviewPreservesEveryRequestAndTheFirstBackgroundTaskPerChat() {
        let groups: [String?] = ["bot:1", nil, "room:1", "bot:1", nil, "room:1", "bot:2"]
        let rows = Array(groups.indices)
        XCTAssertEqual(reviewOverview(rows) { groups[$0] }, [0, 1, 2, 4, 6])
        XCTAssertEqual(reviewOverview(rows) { _ in nil }, rows)
        XCTAssertEqual(reviewOverview(rows) { String($0) }, rows)
        XCTAssertEqual(reviewOverview([Int]()) { _ in nil }, [])
    }
}
