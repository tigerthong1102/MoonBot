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
    private struct DraftKey: Hashable { let account: String; let id: String }
    private struct Draft { var title: String; var time: String; var zone: String }
    @State private var failedEdits: [DraftKey: Draft] = [:]
    @State private var updating: CompanionClient.ReminderList.Schedule?
    @State private var draft = Draft(title: "", time: "", zone: "")
    @State private var draftID = UUID().uuidString
    @State private var title = ""
    @State private var clock = "09:00"
    @State private var zone = TimeZone.current.identifier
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
                                    if let account = list.account, list.canEdit == true,
                                       failedEdits[DraftKey(account: account, id: row.id)] != nil {
                                        Text("Open Edit to review your draft.")
                                    }
                                    LabeledContent("Next occurrence") {
                                        Text(date(row.nextAt), format: .dateTime.month().day().hour().minute())
                                    }
                                }
                                Spacer()
                                if let account = list.account, list.canEdit == true {
                                    Button {
                                        removal = nil
                                        updating = row
                                        draft = failedEdits[DraftKey(account: account, id: row.id)] ??
                                            Draft(title: row.title, time: row.time, zone: row.timeZone)
                                        editing = list
                                    } label: { Image(systemName: "pencil").frame(minWidth: 44, minHeight: 44) }
                                    .accessibilityLabel(Text("Edit daily reminder"))
                                    .accessibilityValue(Text(verbatim: row.title))
                                }
                                if list.account != nil {
                                    Button(role: .destructive) {
                                        updating = nil
                                        removal = row
                                        editing = list
                                    } label: { Image(systemName: "trash").frame(minWidth: 44, minHeight: 44) }
                                    .accessibilityLabel(Text("Remove daily reminder"))
                                }
                            }
                            .buttonStyle(.borderless)
                        }
                        if list.account != nil {
                            Button("Add daily reminder") {
                                updating = nil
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
                    else if let row = updating {
                        Section("Current reminder") {
                            Text(verbatim: row.title)
                            Text(verbatim: "\(row.time) · \(row.timeZone)")
                        }
                        Section("Edit daily reminder") {
                            TextField("Reminder title", text: $draft.title)
                            TextField("Daily time (HH:mm)", text: $draft.time)
                            TextField("Time zone (e.g. Asia/Tokyo)", text: $draft.zone)
                                .textInputAutocapitalization(.never).autocorrectionDisabled()
                        }
                    }
                    else {
                        TextField("Reminder title", text: $title)
                        TextField("Daily time (HH:mm)", text: $clock)
                        Text(verbatim: zone)
                    }
                    Button(action: save) {
                        if updating != nil { Text("Save changes") }
                        else if removal == nil { Text("Add daily reminder") } else { Text("Remove daily reminder") }
                    }
                    .disabled(saving || (removal == nil && !validDraft))
                }
                .disabled(saving)
                .toolbar { ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { if let key = editKey { failedEdits[key] = nil }; editing = nil }.disabled(saving)
                } }
            }
            .interactiveDismissDisabled(saving)
        }
        .onChange(of: session.connection?.id) { _, _ in editing = nil; snapshot = nil; failedEdits.removeAll(); updating = nil }
        .task(id: PollKey(active: scenePhase == .active && session.connection?.id == connectionID && session.isMobileAccount,
                          refresh: refresh, saving: saving)) {
            guard !saving, scenePhase == .active, session.connection?.id == connectionID, session.isMobileAccount else {
                snapshot = nil
                return
            }
            while !Task.isCancelled {
                do {
                    let since = Calendar.current.startOfDay(for: Date()).timeIntervalSince1970
                    snapshot = try await session.mobileToday(connectionID: connectionID, since: Int64(since * 1000))
                    if let list = snapshot?.1 {
                        if let editing, editing.account != list.account { self.editing = nil; updating = nil }
                        failedEdits = failedEdits.filter { key, _ in
                            key.account == list.account && list.reminders.contains { $0.id == key.id }
                        }
                    }
                    if snapshot?.1.reminders.contains(where: { $0.id == draftID }) == true {
                        draftID = UUID().uuidString
                        title = ""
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

    private var editKey: DraftKey? {
        guard let account = editing?.account, let row = updating else { return nil }
        return DraftKey(account: account, id: row.id)
    }

    private var validDraft: Bool {
        if updating != nil && draft.zone.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return false }
        let clock = updating == nil ? self.clock : draft.time
        let trimmed = (updating == nil ? title : draft.title).trimmingCharacters(in: .whitespacesAndNewlines)
        return !trimmed.isEmpty && trimmed.utf8.count <= 480 &&
            clock.range(of: #"^(?:[01][0-9]|2[0-3]):[0-5][0-9]$"#, options: .regularExpression) != nil
    }

    private func save() {
        guard !saving, let scope = editing, session.connection?.id == connectionID else { return }
        let key = editKey
        let id = updating?.id ?? removal?.id ?? draftID
        let time = updating == nil ? clock : draft.time
        let timeZone = updating == nil ? zone : draft.zone.trimmingCharacters(in: .whitespacesAndNewlines)
        let value = removal == nil ? (updating == nil ? title : draft.title).trimmingCharacters(in: .whitespacesAndNewlines) : nil
        saving = true
        Task {
            do {
                _ = try await session.editMobileReminder(connectionID: connectionID, scope: scope, id: id,
                                                         title: value, time: time, timeZone: timeZone, updating: key != nil)
                if let key { failedEdits[key] = nil }
                else if value != nil { draftID = UUID().uuidString; title = "" }
                review = false
            } catch {
                if let key, editing?.account == key.account { failedEdits[key] = draft }
                review = true
            }
            updating = nil
            editing = nil
            removal = nil
            snapshot = nil
            saving = false
            refresh = UUID()
        }
    }

    private func date(_ milliseconds: Int64) -> Date { Date(timeIntervalSince1970: Double(milliseconds) / 1000) }
}
