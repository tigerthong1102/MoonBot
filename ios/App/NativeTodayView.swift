import CompanionCore
import SwiftUI

struct NativeTodayView: View {
    @EnvironmentObject private var session: Session
    @Environment(\.scenePhase) private var scenePhase
    let connectionID: String
    @State private var snapshot: (CompanionClient.TodayActivity, CompanionClient.ReminderList)?
    @State private var failed = false

    var body: some View {
        List {
            if session.connection?.id == connectionID, session.isMobileAccount {
                if failed {
                    Text("Could not load today’s activity.")
                } else if let (report, list) = snapshot {
                    Section("Completed replies today") {
                        if report.lines.isEmpty { Text("No completed replies today.") }
                        ForEach(report.lines, id: \.id) { row in
                            LabeledContent { Text(date(row.at), style: .time) } label: { Text(verbatim: row.title) }
                        }
                        if report.moreLines > 0 { Text("Additional replies: \\(report.moreLines)") }
                    }
                    Section("Recorded reminders today") {
                        if report.reminders.isEmpty { Text("No reminders recorded today.") }
                        ForEach(Array(report.reminders.enumerated()), id: \.offset) { _, row in
                            LabeledContent { Text(date(row.recordedAt), style: .time) } label: { Text(verbatim: row.title) }
                        }
                    }
                    Section("Daily reminders") {
                        if list.reminders.isEmpty { Text("No daily reminders.") }
                        ForEach(list.reminders, id: \.id) { row in
                            VStack(alignment: .leading) {
                                Text(verbatim: row.title)
                                Text(verbatim: "\\(row.time) · \\(row.timeZone)").foregroundStyle(.secondary)
                            }
                        }
                    }
                } else { ProgressView() }
            }
        }
        .navigationTitle("Today and reminders")
        .task(id: scenePhase == .active && session.connection?.id == connectionID && session.isMobileAccount) {
            guard scenePhase == .active, session.connection?.id == connectionID, session.isMobileAccount else {
                snapshot = nil
                return
            }
            while !Task.isCancelled {
                do {
                    let since = Calendar.current.startOfDay(for: Date()).timeIntervalSince1970
                    snapshot = try await session.mobileToday(connectionID: connectionID, since: Int64(since * 1000))
                    failed = false
                } catch {
                    guard !Task.isCancelled else { return }
                    snapshot = nil
                    failed = true
                }
                do { try await Task.sleep(nanoseconds: 15_000_000_000) } catch { return }
            }
        }
    }

    private func date(_ milliseconds: Int64) -> Date { Date(timeIntervalSince1970: Double(milliseconds) / 1000) }
}
