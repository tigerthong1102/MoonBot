import CompanionCore
import XCTest
@testable import StartupBot

final class RoutineCalendarPresentationTests: XCTestCase {
    func testOldLoadingErrorAndSnapshotKeysCannotDescribeNewPeriodOrGreeting() throws {
        let day = try XCTUnwrap(RoutineCalendarRange(from: 1000, endExclusive: 2000))
        let next = try XCTUnwrap(RoutineCalendarRange(from: 2000, endExclusive: 3000))
        let greeting = Session.RoutineRunScope(connectionID: "fixture", revision: UUID(), stream: UUID())
        let renewed = Session.RoutineRunScope(connectionID: greeting.connectionID, revision: greeting.revision, stream: UUID())
        let old = RoutineCalendarReadKey(scope: greeting, range: day)
        XCTAssertTrue(old.matches(old))
        XCTAssertFalse(RoutineCalendarReadKey(scope: greeting, range: next).matches(old))
        XCTAssertFalse(RoutineCalendarReadKey(scope: renewed, range: day).matches(old))
        XCTAssertFalse(RoutineCalendarReadKey(scope: nil, range: day).matches(old))
        XCTAssertFalse(RoutineCalendarReadKey(scope: greeting, range: nil).matches(old))
        XCTAssertFalse(old.matches(nil))
    }
}
