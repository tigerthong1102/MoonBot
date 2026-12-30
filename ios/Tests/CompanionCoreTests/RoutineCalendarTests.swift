import Foundation
import XCTest
@testable import CompanionCore

final class RoutineCalendarTests: XCTestCase {
    private let la = TimeZone(identifier: "America/Los_Angeles")!
    private func date(_ raw: String) -> Date { ISO8601DateFormatter().date(from: raw)! }
    private func ms(_ raw: String) -> Int64 { Int64(date(raw).timeIntervalSince1970 * 1000) }
    func testDayAndWeekUseCivilBoundariesAcrossSpringGapAndFallFold() throws {
        let spring = try XCTUnwrap(RoutineCalendarPeriod.covering(date("2026-03-08T18:00:00Z"), week: false, timeZone: la))
        XCTAssertEqual(spring.range.from, ms("2026-03-08T08:00:00Z")); XCTAssertEqual(spring.range.endExclusive, ms("2026-03-09T07:00:00Z"))
        XCTAssertEqual(spring.range.endExclusive - spring.range.from, 23 * 3_600_000)
        XCTAssertEqual(spring.range.toInclusive, spring.range.endExclusive - 1)
        XCTAssertFalse(spring.range.contains(spring.range.endExclusive))
        XCTAssertEqual(spring.moving(1)?.range.from, spring.range.endExclusive)
        XCTAssertEqual(spring.moving(-1)?.range.endExclusive, spring.range.from)
        let fall = try XCTUnwrap(RoutineCalendarPeriod.covering(date("2026-11-01T18:00:00Z"), week: false, timeZone: la))
        XCTAssertEqual(fall.range.from, ms("2026-11-01T07:00:00Z")); XCTAssertEqual(fall.range.endExclusive, ms("2026-11-02T08:00:00Z"))
        XCTAssertEqual(fall.range.endExclusive - fall.range.from, 25 * 3_600_000)
        XCTAssertTrue(fall.range.contains(ms("2026-11-01T08:30:00Z"))); XCTAssertTrue(fall.range.contains(ms("2026-11-01T09:30:00Z")))
        let week = try XCTUnwrap(RoutineCalendarPeriod.covering(date("2026-03-08T18:00:00Z"), week: true, timeZone: la))
        XCTAssertEqual(week.range.from, ms("2026-03-02T08:00:00Z")); XCTAssertEqual(week.days.count, 7)
        XCTAssertEqual(week.range.endExclusive - week.range.from, 167 * 3_600_000)
        for (a,b) in zip(week.days, week.days.dropFirst()) { XCTAssertEqual(a.endExclusive, b.from) }
        XCTAssertEqual(week.moving(1)?.range.from, week.range.endExclusive)
        XCTAssertNil(RoutineCalendarRange(from: 0, endExclusive: 9 * 86_400_000))
        XCTAssertNil(RoutineCalendarRange(from: 20, endExclusive: 10))
    }

    func testOnlyActualReceiptsAndReportedNextTimesNoPredictionsOrBoundaryDupes() throws {
        let range = try XCTUnwrap(RoutineCalendarRange(from: 1000, endExclusive: 10_000))
        let wire = #"""
        {"routines":[
          {"id":"next","name":"Reported","enabled":true,"nextRunAt":5000,"schedule":{"type":"daily","time":"05:00"},"prompt":"never retained"},
          {"id":"disabled","name":"Disabled","enabled":false,"nextRunAt":8000},
          {"id":"unknown","name":"Cron","enabled":true,"nextRunAt":6000,"schedule":{"type":"cron"}},
          {"id":"none","name":"No next","enabled":true,"nextRunAt":null,"schedule":{"type":"once","at":2000}},
          {"id":"actual","name":"Already recorded","enabled":true,"nextRunAt":2000},
          {"id":"manual","name":"Scheduled as well","enabled":true,"nextRunAt":3000},
          {"id":"outside","name":"Tomorrow","enabled":true,"nextRunAt":10000}],
          "runs":[
          {"id":"a","routineId":"actual","routineName":"Actual","scheduledFor":2000,"status":"completed","manual":false,"output":"never retained"},
          {"id":"m","routineId":"manual","routineName":"Manual","scheduledFor":3000,"status":"running","manual":true},
          {"id":"boundary","routineId":"else","routineName":"End","scheduledFor":9999,"status":"private invalid status","manual":false},
          {"id":"outside","routineId":"else","routineName":"Outside","scheduledFor":10000,"status":"completed","manual":false},
          {"id":"before","routineId":"else","routineName":"Before","scheduledFor":999,"status":"completed","manual":false}]}
        """#
        let snapshot = try JSONDecoder().decode(RoutineCalendarWire.self, from: Data(wire.utf8)).snapshot(for: range)
        XCTAssertEqual(snapshot.entries.map(\.id), ["receipt-a", "next-manual", "receipt-m", "next-next", "next-unknown", "receipt-boundary"])
        XCTAssertEqual(snapshot.entries.last?.status, .unknown)
        XCTAssertEqual(snapshot.entries.filter { $0.kind == .next }.map(\.at), [3000,5000,6000])
        XCTAssertFalse(snapshot.truncated)
        let nextDay = try XCTUnwrap(RoutineCalendarRange(from: 10_000, endExclusive: 20_000))
        XCTAssertTrue(snapshot.entries(on: nextDay).isEmpty)
    }
    func testProjectionBoundsAndConflictingDuplicateIdsAndInvalidTimes() throws {
        let range = try XCTUnwrap(RoutineCalendarRange(from: 1000, endExclusive: 10_000))
        let runs = (0..<1002).map { i in RoutineCalendarWire.Receipt(id: "r\(i)", routineId: "a", routineName: "Title", scheduledFor: Double(2000+i), status: "completed", manual: false) }
        let extra = [RoutineCalendarWire.Receipt(id: "r0", routineId: "a", routineName: "duplicate", scheduledFor: 2000, status: "failed", manual: false),
                     RoutineCalendarWire.Receipt(id: "invalid", routineId: "a", routineName: "invalid", scheduledFor: .infinity, status: "completed", manual: false)]
        let snap = RoutineCalendarWire(routines: [], runs: runs+extra).snapshot(for: range)
        XCTAssertEqual(snap.entries.count, 1000); XCTAssertEqual(Set(snap.entries.map(\.id)).count, 1000); XCTAssertTrue(snap.truncated)
    }
}
