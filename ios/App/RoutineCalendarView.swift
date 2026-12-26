import CompanionCore
import SwiftUI

/// UI content and transient indicators belong to the exact visible period and greeted scope.
struct RoutineCalendarReadKey: Hashable {
    let scope: Session.RoutineRunScope?
    let range: RoutineCalendarRange?
    func matches(_ other: Self?) -> Bool { scope != nil && range != nil && other == self }
}

/// A read-only calendar of a selected host snapshot. It never expands a recurrence or edits a schedule.
struct RoutineCalendarView: View {
    let connectionID: String?
    @EnvironmentObject private var session: Session
    @Environment(\.locale) private var locale
    @State private var zone = TimeZone.current
    @State private var anchor = Date()
    @State private var week = true
    @State private var snapshot: RoutineCalendarSnapshot?
    @State private var loadedKey: RoutineCalendarReadKey?
    @State private var requestID = UUID()
    @State private var loadingKey: RoutineCalendarReadKey?
    @State private var failedKey: RoutineCalendarReadKey?
    private var period: RoutineCalendarPeriod? { .covering(anchor, week: week, timeZone: zone) }
    private var currentScope: Session.RoutineRunScope? {
        guard connectionID != nil, session.connection?.id == connectionID else { return nil }
        return session.routineRunScope
    }
    private var key: RoutineCalendarReadKey { RoutineCalendarReadKey(scope: currentScope, range: period?.range) }
    private var loading: Bool { key.matches(loadingKey) }
    private var failed: Bool { key.matches(failedKey) }
    private var visibleSnapshot: RoutineCalendarSnapshot? {
        guard key.matches(loadedKey), snapshot?.range == key.range else { return nil }
        return snapshot
    }

    var body: some View {
        let readKey = key
        List {
            Section {
                Picker(selection: $week) {
                    Text("Week", tableName: "RoutineCalendar").tag(true)
                    Text("Day", tableName: "RoutineCalendar").tag(false)
                } label: { Text("Schedule view", tableName: "RoutineCalendar") }.pickerStyle(.segmented).labelsHidden()
                HStack {
                    Button { move(-1) } label: { Image(systemName: "chevron.backward") }
                        .accessibilityLabel(Text("Previous dates", tableName: "RoutineCalendar"))
                        .buttonStyle(.bordered).disabled(period?.moving(-1) == nil)
                    Spacer()
                    Button { anchor = Date() } label: { Text("Today", tableName: "RoutineCalendar") }.buttonStyle(.borderless)
                    Spacer()
                    Button { move(1) } label: { Image(systemName: "chevron.forward") }
                        .accessibilityLabel(Text("Next dates", tableName: "RoutineCalendar"))
                        .buttonStyle(.bordered).disabled(period?.moving(1) == nil)
                }
                if let period {
                    if week, let last = period.days.last {
                        Text(verbatim: dayTitle(period.range.from) + " – " + dayTitle(last.from)).font(.headline)
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: 5) {
                                ForEach(period.days, id: \.from) { day in
                                    Button {
                                        anchor = Date(timeIntervalSince1970: Double(day.from) / 1000); week = false
                                    } label: {
                                        VStack(spacing: 4) {
                                            Text(verbatim: dayShort(day.from)).font(.caption)
                                            if let visibleSnapshot { Text(visibleSnapshot.entries(on: day).count.formatted()).font(.caption2) }
                                        }.frame(minWidth: 44, minHeight: 44)
                                    }.buttonStyle(.bordered)
                                    .accessibilityLabel(Text(verbatim: dayTitle(day.from)))
                                }
                            }
                        }
                    } else { Text(verbatim: dayTitle(period.range.from)).font(.headline) }
                }
                Text("Device time zone at opening", tableName: "RoutineCalendar").font(.caption).foregroundStyle(.secondary)
                Text(verbatim: zone.identifier).font(.caption).textSelection(.enabled)
                Text("Only actual run receipts and the host’s reported next run are shown. Later recurring runs are not predicted.", tableName: "RoutineCalendar")
                    .font(.subheadline).foregroundStyle(.secondary)
                Button { let read = key; Task { await load(read) } } label: { Text("Refresh calendar", tableName: "RoutineCalendar") }
                    .disabled(loading || key.scope == nil || key.range == nil)
                if loading { ProgressView() }
                if key.scope == nil || failed || period == nil {
                    Text("Calendar unavailable. Connect to the paired workspace and refresh.", tableName: "RoutineCalendar").foregroundStyle(.secondary)
                }
            }
            if let snapshot = visibleSnapshot, let period {
                Section {
                    Text("Snapshot read at", tableName: "RoutineCalendar").font(.caption).foregroundStyle(.secondary)
                    Text(verbatim: format(snapshot.capturedAt, date: .medium, time: .short))
                    if snapshot.truncated { Text("Some calendar records are not shown.", tableName: "RoutineCalendar").foregroundStyle(.secondary) }
                }
                ForEach(period.days, id: \.from) { day in
                    Section {
                        let entries = snapshot.entries(on: day)
                        if entries.isEmpty { Text("No reported items", tableName: "RoutineCalendar").foregroundStyle(.secondary) }
                        ForEach(entries) { entry in
                            HStack(alignment: .top, spacing: 12) {
                                VStack(alignment: .leading) {
                                    Text(verbatim: clock(entry.at)).font(.subheadline.monospacedDigit())
                                    Text(verbatim: offset(entry.at)).font(.caption2).foregroundStyle(.secondary)
                                }
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(verbatim: entry.title).font(.body)
                                    if entry.kind == .next {
                                        Text("Reported next run", tableName: "RoutineCalendar").foregroundStyle(.secondary)
                                    } else {
                                        Text(entry.manual ? LocalizedStringKey("Manual run receipt") : LocalizedStringKey("Run receipt"), tableName: "RoutineCalendar").foregroundStyle(.secondary)
                                        if let status = entry.status {
                                            Text(verbatim: statusText(status)).font(.caption)
                                        }
                                    }
                                }
                            }
                        }
                    } header: { Text(verbatim: dayTitle(day.from)) }
                }
            }
        }
        .navigationTitle(Text("Schedule calendar", tableName: "RoutineCalendar"))
        .navigationBarTitleDisplayMode(.inline)
        .task(id: readKey) { await load(readKey) }
        .onDisappear { requestID = UUID(); snapshot = nil; loadedKey = nil; loadingKey = nil; failedKey = nil }
    }

    private func move(_ direction: Int) {
        guard let moved = period?.moving(direction) else { return }
        anchor = Date(timeIntervalSince1970: Double(moved.range.from) / 1000)
    }
    private func load(_ read: RoutineCalendarReadKey) async {
        guard !Task.isCancelled, read == key else { return }
        let id = UUID(); requestID = id; snapshot = nil; loadedKey = nil; failedKey = nil; loadingKey = nil
        guard let scope = read.scope, let range = read.range else { return }
        loadingKey = read
        let result = await session.loadRoutineCalendar(range: range, scope: scope)
        guard !Task.isCancelled, id == requestID, read == key else { return }
        snapshot = result; loadedKey = result == nil ? nil : read; failedKey = result == nil ? read : nil; loadingKey = nil
    }
    private func formatter() -> DateFormatter {
        let f = DateFormatter(); f.locale = locale; f.timeZone = zone
        var calendar = Calendar(identifier: .gregorian); calendar.timeZone = zone; f.calendar = calendar
        return f
    }
    private func format(_ date: Date, date dateStyle: DateFormatter.Style, time timeStyle: DateFormatter.Style) -> String {
        let f = formatter(); f.dateStyle = dateStyle; f.timeStyle = timeStyle; return f.string(from: date)
    }
    private func date(_ millis: Int64) -> Date { Date(timeIntervalSince1970: Double(millis) / 1000) }
    private func dayTitle(_ millis: Int64) -> String { format(date(millis), date: .full, time: .none) }
    private func dayShort(_ millis: Int64) -> String { let f = formatter(); f.setLocalizedDateFormatFromTemplate("EEEd"); return f.string(from: date(millis)) }
    private func clock(_ millis: Int64) -> String { format(date(millis), date: .none, time: .short) }
    private func offset(_ millis: Int64) -> String {
        let seconds = zone.secondsFromGMT(for: date(millis)); let minutes = abs(seconds) / 60
        return "UTC" + (seconds < 0 ? "−" : "+") + String(format: "%02d:%02d", minutes / 60, minutes % 60)
    }
    private func statusText(_ status: RoutineCalendarEntry.Status) -> String {
        switch status {
        case .queued: AppLanguage.message("Queued")
        case .unknown: AppLanguage.message("Unknown")
        default: RoutineFormatting.status(status.rawValue)
        }
    }
}
