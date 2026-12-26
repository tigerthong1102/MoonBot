import Foundation

/// Absolute, bounded half-open window for the existing GET /api/routines range contract.
public struct RoutineCalendarRange: Hashable, Sendable {
    public let from: Int64
    public let endExclusive: Int64
    public var toInclusive: Int64 { endExclusive - 1 }

    public init?(from: Int64, endExclusive: Int64) {
        guard from >= 0, endExclusive > from, endExclusive <= 7_258_118_400_000,
              endExclusive - from <= 8 * 86_400_000 else { return nil }
        self.from = from; self.endExclusive = endExclusive
    }
    public func contains(_ millis: Int64) -> Bool { from <= millis && millis < endExclusive }
}

/// Civil calendar days in the selected device time zone; not fixed elapsed 24-hour slots.
public struct RoutineCalendarPeriod: Hashable, Sendable {
    public let range: RoutineCalendarRange
    public let days: [RoutineCalendarRange]
    public let timeZone: TimeZone
    public let week: Bool

    public static func covering(_ anchor: Date, week: Bool, timeZone: TimeZone) -> Self? {
        guard anchor.timeIntervalSince1970.isFinite, anchor.timeIntervalSince1970 >= 0,
              anchor.timeIntervalSince1970 < 7_258_118_400 else { return nil }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone; calendar.firstWeekday = 2; calendar.minimumDaysInFirstWeek = 4
        guard let interval = calendar.dateInterval(of: week ? .weekOfYear : .day, for: anchor),
              let start = millis(interval.start), let end = millis(interval.end),
              let range = RoutineCalendarRange(from: start, endExclusive: end) else { return nil }
        // Advance by real civil day intervals, including 23/25-hour days. The seven-day cap also bounds malformed input.
        var days: [RoutineCalendarRange] = []
        var cursor = interval.start
        while cursor < interval.end && days.count < 7 {
            guard let day = calendar.dateInterval(of: .day, for: cursor), day.end > cursor,
                  let a = millis(max(cursor, day.start)), let b = millis(min(interval.end, day.end)),
                  let part = RoutineCalendarRange(from: a, endExclusive: b) else { return nil }
            days.append(part); cursor = day.end
        }
        guard cursor >= interval.end, !days.isEmpty else { return nil }
        return Self(range: range, days: days, timeZone: timeZone, week: week)
    }
    public func moving(_ direction: Int) -> Self? {
        guard direction == -1 || direction == 1 else { return nil }
        // Move across the existing local civil period. One millisecond before its start cannot still be in it.
        let target = direction == -1 ? range.from - 1 : range.endExclusive
        return Self.covering(Date(timeIntervalSince1970: Double(target) / 1000), week: week, timeZone: timeZone)
    }
    private static func millis(_ date: Date) -> Int64? {
        let value = (date.timeIntervalSince1970 * 1000).rounded()
        guard value.isFinite, value >= 0, value <= 7_258_118_400_000 else { return nil }
        return Int64(value)
    }
}

/// Only calendar display metadata is retained. Prompt/output/addresses/thread IDs are not decoded into this snapshot.
public struct RoutineCalendarEntry: Equatable, Hashable, Identifiable, Sendable {
    public enum Kind: String, Hashable, Sendable { case next, receipt }
    public enum Status: String, Hashable, Sendable { case queued, running, waiting, completed, failed, cancelled, missed, unknown }
    public let id: String
    public let at: Int64
    public let title: String
    public let kind: Kind
    public let status: Status?
    public let manual: Bool
}
public struct RoutineCalendarSnapshot: Equatable, Sendable {
    public let range: RoutineCalendarRange
    public let capturedAt: Date
    public let entries: [RoutineCalendarEntry]
    public let truncated: Bool
    public func entries(on day: RoutineCalendarRange) -> [RoutineCalendarEntry] {
        entries.filter { day.contains($0.at) }
    }
}

struct RoutineCalendarWire: Decodable, Sendable {
    struct Schedule: Decodable, Sendable { let id: String; let name: String; let enabled: Bool; let nextRunAt: Double? }
    struct Receipt: Decodable, Sendable { let id: String; let routineId: String; let routineName: String; let scheduledFor: Double; let status: String; let manual: Bool }
    let routines: [Schedule]
    let runs: [Receipt]
    private struct ScheduledKey: Hashable { let routine: String; let at: Int64 }

    func snapshot(for range: RoutineCalendarRange, capturedAt: Date = Date()) -> RoutineCalendarSnapshot {
        var entries: [RoutineCalendarEntry] = [], actual = Set<ScheduledKey>(), ids = Set<String>()
        var omitted = false
        func stamp(_ value: Double) -> Int64? {
            guard value.isFinite, value >= 0, value <= 7_258_118_400_000, value.rounded(.towardZero) == value else { return nil }
            return Int64(value)
        }
        for run in runs {
            guard let at = stamp(run.scheduledFor) else { omitted = true; continue }
            guard range.contains(at) else { continue } // old hosts or inclusive boundaries cannot widen the selected display.
            guard !run.id.isEmpty, run.id.count <= 128, ids.insert("receipt-" + run.id).inserted else { omitted = true; continue }
            if !run.manual { actual.insert(ScheduledKey(routine: run.routineId, at: at)) }
            entries.append(.init(id: "receipt-" + run.id, at: at, title: String(run.routineName.prefix(160)), kind: .receipt,
                                 status: .init(rawValue: run.status) ?? .unknown, manual: run.manual))
        }
        for routine in routines {
            // Never infer a recurrence from its rule, a once-at field, or the phone timezone. Only the host's explicit nextRunAt.
            guard routine.enabled, let raw = routine.nextRunAt else { continue }
            guard let at = stamp(raw) else { omitted = true; continue }
            guard range.contains(at), !actual.contains(ScheduledKey(routine: routine.id, at: at)) else { continue }
            guard !routine.id.isEmpty, routine.id.count <= 128, ids.insert("next-" + routine.id).inserted else { omitted = true; continue }
            entries.append(.init(id: "next-"+routine.id, at: at, title: String(routine.name.prefix(160)), kind: .next, status: nil, manual: false))
        }
        entries.sort { $0.at != $1.at ? $0.at < $1.at : $0.id < $1.id }
        return .init(range: range, capturedAt: capturedAt, entries: Array(entries.prefix(1000)), truncated: omitted || entries.count > 1000)
    }
}
