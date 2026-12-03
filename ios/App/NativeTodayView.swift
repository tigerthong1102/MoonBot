import CompanionCore
import SwiftUI

struct NativeTodayView: View {
    @EnvironmentObject private var session: Session
    @Environment(\.scenePhase) private var scenePhase
    let connectionID: String
    @State private var snapshot: (CompanionClient.TodayActivity, CompanionClient.ReminderList)?
    @State private var failed = false

    @State private var editing: CompanionClient.ReminderList?
    @State private var removal: CompanionClient.ReminderList.Schedule?
    @State private var draft = DailyReminderDraft(zone: TimeZone.current.identifier)
    @State private var saving = false
    @State private var review = false
    @State private var refresh = UUID()

    var body: some View {
        List {
            if session.connection?.id == connectionID, session.isMobileAccount {
                if review { Text("Could not confirm the change. Review the current list before trying again.") }
                if failed {
                    Text("Could not load today’s activity.")
                } else if let (report, list) = snapshot {
                    Section("Completed replies today") {
                        if report.lines.isEmpty { Text("No completed replies today.") }
                        ForEach(report.lines, id: \.id) { row in
                            LabeledContent { Text(date(row.at), style: .time) } label: { Text(verbatim: row.title) }
                        }
                        if report.moreLines > 0 { Text("Additional replies: \(report.moreLines)") }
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
                            HStack {
                                VStack(alignment: .leading) {
                                    Text(verbatim: row.title)
                                    Text(verbatim: "\(row.time) · \(row.timeZone)").foregroundStyle(.secondary)
                                    LabeledContent("Next occurrence") {
                                        Text(date(row.nextAt), format: .dateTime.month().day().hour().minute())
                                    }
                                }
                                Spacer()
                                if list.account != nil {
                                    Button(role: .destructive) {
                                        removal = row
                                        editing = list
                                    } label: { Image(systemName: "trash") }
                                    .accessibilityLabel(Text("Remove daily reminder"))
                                    .accessibilityValue(Text(verbatim: "\(row.title), \(row.time), \(row.timeZone)"))
                                }
                            }
                        }
                        if list.account != nil {
                            Button("Add daily reminder") {
                                removal = nil
                                editing = list
                            }
                        }
                    }
                    .disabled(saving)
                } else { ProgressView() }
            }
        }
        .navigationTitle("Today and reminders")
        .sheet(isPresented: Binding(get: { editing != nil }, set: { if !$0 { editing = nil } })) {
            NavigationStack {
                Form {
                    if let row = removal {
                        Text(verbatim: row.title)
                        Text("Removing this daily reminder also deletes its recorded occurrences from your account.")
                    }
                    else {
                        TextField("Reminder title", text: $draft.title).disabled(saving)
                        TextField("Daily time (HH:mm)", text: $draft.time).disabled(saving)
                        Text(verbatim: draft.zone)
                    }
                    Button(action: save) {
                        if removal == nil { Text("Add daily reminder") } else { Text("Remove daily reminder") }
                    }
                    .disabled(saving || (removal == nil && !validDraft))
                }
                .toolbar { ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { editing = nil }.disabled(saving)
                } }
            }
            .interactiveDismissDisabled(saving)
        }
        .onChange(of: session.connection?.id) { _, _ in editing = nil; snapshot = nil }
        .task(id: PollKey(active: scenePhase == .active && session.connection?.id == connectionID && session.isMobileAccount,
                          refresh: refresh, saving: saving)) {
            guard !saving, scenePhase == .active, session.connection?.id == connectionID, session.isMobileAccount else {
                snapshot = nil
                return
            }
            while !Task.isCancelled {
                do {
                    let since = Calendar.current.startOfDay(for: Date()).timeIntervalSince1970
                    let latest = try await session.mobileToday(connectionID: connectionID, since: Int64(since * 1000))
                    guard !Task.isCancelled, !saving else { return }
                    snapshot = latest
                    if let row = latest.1.reminders.first(where: { $0.id == draft.id }) {
                        draft.acknowledge(id: row.id, title: row.title, time: row.time, zone: row.timeZone)
                    }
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

    private struct PollKey: Equatable { let active: Bool; let refresh: UUID; let saving: Bool }

    private var validDraft: Bool {
        let trimmed = draft.title.trimmingCharacters(in: .whitespacesAndNewlines)
        return !trimmed.isEmpty && trimmed.utf8.count <= 480 &&
            draft.time.range(of: #"^(?:[01][0-9]|2[0-3]):[0-5][0-9]$"#, options: .regularExpression) != nil
    }

    private func save() {
        guard !saving, let scope = editing, session.connection?.id == connectionID else { return }
        let submitted = draft
        let id = removal?.id ?? submitted.id
        let value = removal == nil ? submitted.title.trimmingCharacters(in: .whitespacesAndNewlines) : nil
        saving = true
        Task {
            do {
                _ = try await session.editMobileReminder(connectionID: connectionID, scope: scope, id: id,
                                                         title: value, time: submitted.time, timeZone: submitted.zone)
                if value != nil {
                    draft.acknowledge(id: id, title: submitted.title, time: submitted.time, zone: submitted.zone)
                }
                review = false
            } catch { review = true }
            editing = nil
            removal = nil
            snapshot = nil
            saving = false
            refresh = UUID()
        }
    }

    private func date(_ milliseconds: Int64) -> Date { Date(timeIntervalSince1970: Double(milliseconds) / 1000) }
}
