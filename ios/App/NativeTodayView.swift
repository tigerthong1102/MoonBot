import CompanionCore
import SwiftUI

struct ReminderEditDrafts {
    struct Key: Hashable { let account: String; let id: String }
    struct Value: Equatable { var title: String; var time: String; var zone: String }
    private(set) var saved: [Key: Value] = [:]
    private(set) var key: Key?
    var current = Value(title: "", time: "", zone: "")
    mutating func open(_ key: Key, original: Value) { self.key = key; current = saved[key] ?? original }
    mutating func close(discard: Bool) {
        guard let key else { return }
        saved[key] = discard ? nil : current
        self.key = nil
        current = Value(title: "", time: "", zone: "")
    }
    mutating func retain(account: String?, ids: Set<String>) {
        saved = saved.filter { account == $0.key.account && ids.contains($0.key.id) }
        if let key, key.account != account || !ids.contains(key.id) { close(discard: true) }
    }
}

struct NativeTodayView: View {
    @EnvironmentObject private var session: Session
    @Environment(\.scenePhase) private var scenePhase
    let connectionID: String
    @State private var snapshot: (CompanionClient.TodayActivity, CompanionClient.ReminderList)?
    @State private var failed = false
    @State private var company: CompanyScope?
    private struct CompanyScope: Identifiable { let id: UUID; let account: String }

    @State private var editing: CompanionClient.ReminderList?
    @State private var removal: PendingReminderRemoval?
    @State private var edits = ReminderEditDrafts()
    @State private var updating: CompanionClient.ReminderList.Schedule?
    @State private var loadedRevision: UUID?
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
                } else if loadedRevision == session.clientRevision, let (report, list) = snapshot {
                    if let account = report.opcAccount, account == list.account {
                        Button("My company") { company = CompanyScope(id: session.clientRevision, account: account) }
                            .disabled(saving || removal != nil)
                    }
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
                        if list.account != nil && !list.reminders.isEmpty {
                            Text("Removing this daily reminder also deletes its recorded occurrences from your account.")
                        }
                        ForEach(list.reminders, id: \.id) { row in
                            HStack {
                                VStack(alignment: .leading) {
                                    Text(verbatim: row.title)
                                    Text(verbatim: "\(row.time) · \(row.timeZone)").foregroundStyle(.secondary)
                                    if let account = list.account, list.canEdit == true,
                                       edits.saved[.init(account: account, id: row.id)] != nil {
                                        Text("Open Edit to review your draft.")
                                    }
                                    LabeledContent("Next occurrence") {
                                        Text(date(row.nextAt), format: .dateTime.month().day().hour().minute())
                                    }
                                }
                                Spacer()
                                if let account = list.account, list.canEdit == true {
                                    Button {
                                        guard removal == nil else { return }
                                        updating = row
                                        edits.open(.init(account: account, id: row.id), original: .init(title: row.title, time: row.time, zone: row.timeZone))
                                        editing = list
                                    } label: { Image(systemName: "pencil").frame(minWidth: 44, minHeight: 44) }
                                    .buttonStyle(.borderless)
                                    .disabled(removal != nil)
                                    .accessibilityLabel(Text("Edit daily reminder"))
                                    .accessibilityValue(Text(verbatim: row.title))
                                }
                                if list.account != nil {
                                    if removal?.id == row.id {
                                        Button { removal = nil } label: {
                                            Text("Undo removal within 10 seconds").frame(minHeight: 44).contentShape(Rectangle())
                                        }
                                        .buttonStyle(.borderless)
                                        .accessibilityValue(Text(verbatim: row.title))
                                    } else {
                                        Button(role: .destructive) {
                                            guard removal == nil, let loadedRevision else { return }
                                            removal = PendingReminderRemoval(id: row.id, scope: list, client: loadedRevision)
                                        } label: {
                                            Image(systemName: "trash").frame(width: 44, height: 44).contentShape(Rectangle())
                                        }
                                        .buttonStyle(.borderless)
                                        .disabled(removal != nil)
                                        .accessibilityLabel(Text("Remove daily reminder"))
                                        .accessibilityHint(Text("Removing this daily reminder also deletes its recorded occurrences from your account."))
                                        .accessibilityValue(Text(verbatim: "\(row.title), \(row.time), \(row.timeZone)"))
                                    }
                                }
                            }
                        }
                        if list.account != nil {
                            Button("Add daily reminder") { updating = nil; editing = list }.disabled(removal != nil)
                        }
                    }
                    .disabled(saving)
                } else { ProgressView() }
            }
        }
        .navigationTitle("Today and reminders")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(item: $company) { scope in
            CompanyWorkspaceView(connectionID: connectionID, revision: scope.id, account: scope.account)
        }
        .sheet(isPresented: Binding(get: { editing != nil }, set: { if !$0 { closeEditor(discard: false) } })) {
            NavigationStack {
                Form {
                    if let row = updating {
                        Section("Current reminder") { Text(verbatim: row.title); Text(verbatim: "\(row.time) · \(row.timeZone)") }
                        Section("Edit daily reminder") {
                            TextField("Reminder title", text: $edits.current.title)
                            TextField("Daily time (HH:mm)", text: $edits.current.time)
                            TextField("Time zone (e.g. Asia/Tokyo)", text: $edits.current.zone).textInputAutocapitalization(.never).autocorrectionDisabled()
                        }
                    } else {
                        TextField("Reminder title", text: $draft.title).disabled(saving)
                        TextField("Daily time (HH:mm)", text: $draft.time).disabled(saving)
                        Text(verbatim: draft.zone)
                    }
                    Button(updating == nil ? "Add daily reminder" : "Save changes", action: save).disabled(saving || !validDraft)
                }
                .disabled(saving)
                .toolbar { ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { closeEditor(discard: true) }.disabled(saving)
                } }
            }
            .interactiveDismissDisabled(saving)
        }
        .onDisappear { removal = nil }
        .onChange(of: scenePhase) { _, phase in if phase != .active { removal = nil } }
        .onChange(of: session.connection?.id) { _, _ in
            removal = nil
            editing = nil
            snapshot = nil
            edits = ReminderEditDrafts()
            updating = nil
            draft = DailyReminderDraft(zone: TimeZone.current.identifier)
        }
        .onChange(of: session.clientRevision) { _, _ in removal = nil; editing = nil; updating = nil; edits = ReminderEditDrafts() }
        .task(id: removal?.ticket) {
            guard let pending = removal, !saving else { return }
            do { try await Task.sleep(for: .seconds(10)) } catch { return }
            guard !Task.isCancelled, removal?.ticket == pending.ticket else { return }
            defer { removal = nil }
            guard scenePhase == .active, !saving, session.connection?.id == connectionID,
                  pending.matches(ticket: removal?.ticket, list: snapshot?.1, client: session.clientRevision) else { return }
            saving = true
            do {
                _ = try await session.editMobileReminder(connectionID: connectionID, scope: pending.scope,
                                                         id: pending.id, title: nil, time: "", timeZone: "")
                review = false
            } catch { review = true }
            snapshot = nil
            saving = false
            refresh = UUID()
        }
        .task(id: PollKey(active: scenePhase == .active && session.connection?.id == connectionID && session.isMobileAccount,
                          client: session.clientRevision, refresh: refresh, saving: saving)) {
            guard !saving, scenePhase == .active, session.connection?.id == connectionID, session.isMobileAccount else {
                snapshot = nil
                return
            }
            while !Task.isCancelled {
                do {
                    let since = Calendar.current.startOfDay(for: Date()).timeIntervalSince1970
                    let revision = session.clientRevision
                    let latest = try await session.mobileToday(connectionID: connectionID, since: Int64(since * 1000))
                    guard !Task.isCancelled, !saving else { return }
                    guard revision == session.clientRevision else { return }
                    if let pending = removal, !pending.matches(ticket: removal?.ticket, list: latest.1, client: revision) { removal = nil }
                    draft.bind(account: latest.1.account)
                    edits.retain(account: latest.1.account, ids: Set(latest.1.reminders.map(\.id)))
                    if updating != nil && edits.key == nil { closeEditor(discard: true); review = true }
                    loadedRevision = revision
                    snapshot = latest
                    if let row = latest.1.reminders.first(where: { $0.id == draft.id }) {
                        draft.acknowledge(id: row.id, title: row.title, time: row.time, zone: row.timeZone)
                    }
                    failed = false
                } catch {
                    guard !Task.isCancelled else { return }
                    snapshot = nil
                    removal = nil
                    failed = true
                }
                do { try await Task.sleep(nanoseconds: 15_000_000_000) } catch { return }
            }
        }
    }

    private struct PollKey: Equatable { let active: Bool; let client: UUID; let refresh: UUID; let saving: Bool }

    private func closeEditor(discard: Bool) { edits.close(discard: discard); updating = nil; editing = nil }

    private var validDraft: Bool {
        let value = updating == nil ? draft.title : edits.current.title
        let time = updating == nil ? draft.time : edits.current.time
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        return !trimmed.isEmpty && trimmed.utf8.count <= 480 &&
            (updating == nil || !edits.current.zone.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty) &&
            time.range(of: #"^(?:[01][0-9]|2[0-3]):[0-5][0-9]$"#, options: .regularExpression) != nil
    }

    private func save() {
        guard !saving, let scope = editing, loadedRevision == session.clientRevision, session.connection?.id == connectionID else { return }
        if let row = updating {
            let revision = session.clientRevision, submitted = edits.current
            saving = true
            Task {
                do {
                    guard revision == session.clientRevision else { throw CancellationError() }
                    _ = try await session.editMobileReminder(connectionID: connectionID, scope: scope, id: row.id,
                        title: submitted.title.trimmingCharacters(in: .whitespacesAndNewlines), time: submitted.time,
                        timeZone: submitted.zone.trimmingCharacters(in: .whitespacesAndNewlines), updating: true)
                    review = false
                    closeEditor(discard: true)
                } catch { review = true; closeEditor(discard: false) }
                snapshot = nil; saving = false; refresh = UUID()
            }
            return
        }
        let revision = session.clientRevision
        let submitted = draft
        let id = submitted.id
        let value = submitted.title.trimmingCharacters(in: .whitespacesAndNewlines)
        saving = true
        Task {
            guard revision == session.clientRevision else { saving = false; return }
            do {
                _ = try await session.editMobileReminder(connectionID: connectionID, scope: scope, id: id,
                                                         title: value, time: submitted.time, timeZone: submitted.zone)
                draft.acknowledge(id: id, title: submitted.title, time: submitted.time, zone: submitted.zone)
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
