import CompanionCore
import SwiftUI
import UniformTypeIdentifiers

extension CompanyMemoryIndex {
    func memoryRows(matching query: String) -> [AgentDirectory.NamedRow<CompanyMemoryItem>] {
        AgentDirectory.namedRows(items, name: \.title, matching: query)
    }

    func deletionSummary(for item: CompanyMemoryItem) -> String? {
        guard writable(item), let selected = memoryRows(matching: "").first(where: { $0.item == item }) else { return nil }
        let affected = AgentDirectory.namedRows(companies, name: \.name, matching: "")
            .filter { item.companyIds.contains($0.id) }.map(\.title)
        return ([selected.title] + affected).joined(separator: "\n")
    }
}

enum CompanyMemoryActivity: Equatable {
    case suspended, visible, loadList

    init(phase: ScenePhase, scope: AccountWorkspaceScope, current: AccountWorkspaceScope?,
         busy: Bool, needsList: Bool) {
        guard phase == .active, current == scope else { self = .suspended; return }
        self = needsList && !busy ? .loadList : .visible
    }
}

struct CompanyMemoryView: View {
    @EnvironmentObject private var session: Session
    @EnvironmentObject private var home: ProviderHome
    @Environment(\.scenePhase) private var phase
    @Environment(\.dismiss) private var dismiss
    let company: CompanyRecord
    let title: String
    let owner: CompanyOwner
    let scope: AccountWorkspaceScope
    @Binding var refreshDirectory: Bool
    @Binding var pending: CompanyMemoryDraft?
    let invalidateOwner: () -> Void

    private enum Failure { case load, changed, uncertain, unavailable }
    @State private var index: CompanyMemoryIndex?
    @State private var editing = false
    @State private var query = ""
    @State private var problem: Failure?
    @State private var confirmingDelete = false
    @State private var confirmingDiscard = false
    @State private var sensitive = false
    @State private var tooLong = false
    @State private var uploadLimited = false
    @State private var reloadAfterDiscard = false
    @State private var importing = false
    @State private var exporting = false
    @State private var export: CompanyMemoryExport?
    @State private var request: Task<Void, Never>?
    @State private var saving = false
    @State private var awaitingUpdatedList = false
    @State private var ticket = UUID()
    @State private var editorID = UUID()
    private var activity: CompanyMemoryActivity {
        CompanyMemoryActivity(phase: phase, scope: scope, current: session.companyWorkspaceScope,
                              busy: busy, needsList: index == nil && problem == nil)
    }
    private var active: Bool { activity != .suspended }
    private var dirty: Bool { pending?.dirty == true }
    private var busy: Bool { request != nil || importing }

    private func readOnly(_ index: CompanyMemoryIndex) -> Bool {
        company.paused || index.paused || (pending.map { !index.writable($0.original) } ?? false)
    }

    var body: some View {
        NavigationStack {
            Form {
                if active {
                    Text(verbatim: title).font(.headline)
                    if dirty, let index, readOnly(index) {
                        CompanyDraftBackButton {
                            guard active, !busy, let current = self.index, readOnly(current), dirty,
                                  pending?.belongs(to: scope, owner: owner, companyID: company.id) == true else { return }
                            refreshDirectory = true
                            dismiss()
                        }
                        .accessibilityIdentifier("memory-keep-draft")
                    }
                    if let problem {
                        failure(problem)
                    } else if let index {
                        if editing, let pending {
                            CompanyMemoryEditor(draft: pending.editorBinding(in: $pending), index: index, readOnly: readOnly(index),
                                                download: { run(.file(index, pending.original)) },
                                                remove: { confirmingDelete = true }, importing: $importing)
                        } else {
                            library(index)
                        }
                    }
                    if busy { ProgressView() }
                }
            }
            .privacySensitive()
            .disabled(busy)
            .scrollDismissesKeyboard(.immediately)
            .navigationTitle("Company memory")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    if editing {
                        Button("Cancel") { leave() }.disabled(saving || importing)
                            .accessibilityIdentifier("memory-cancel")
                    } else {
                        Button("Done") { leave() }.disabled(saving)
                            .accessibilityIdentifier("memory-done")
                    }
                }
                if active, editing, let index, problem == nil, !readOnly(index) {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Save") {
                            guard let pending, pending.ready(in: index) else { return }
                            run(.save(index, pending.value, pending.attachment))
                        }
                        .disabled(busy || pending?.ready(in: index) != true)
                        .accessibilityIdentifier("memory-save")
                    }
                }
            }
        }
        .interactiveDismissDisabled(dirty || saving || importing)
        .modifier(PairingLinkConfirmation(editorID: editorID))
        .onChange(of: dirty || saving || importing, initial: true) { _, changed in
            home.setEditorDirty(changed, editorID: editorID)
        }
        .alert(Text("Discard unsaved changes?", tableName: "StartupBotMobile"), isPresented: $confirmingDiscard) {
            Button(role: .destructive) {
                finishLeaving(reload: reloadAfterDiscard)
            } label: { Text("Discard changes", tableName: "StartupBotMobile") }
            Button("Cancel", role: .cancel) {}
        }
        .alert("Delete this item from all companies?", isPresented: $confirmingDelete) {
            Button("Delete", role: .destructive) {
                guard let pending, !dirty, let index, !readOnly(index), pending.current(in: index) else { return }
                run(.delete(index, pending.original))
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            if active, let pending, let index, let summary = index.deletionSummary(for: pending.original) {
                Text(verbatim: summary)
            }
        }
        .alert(Text("Remove credentials or payment details before saving. The blocked content was not saved.", tableName: "PhoneTwin"),
               isPresented: $sensitive) {
            Button("OK", role: .cancel) {}
        }
        .alert("Shorten your question or remove an attachment.", isPresented: $tooLong) {
            Button("OK", role: .cancel) {}
        }
        .alert(Text("Size limit", tableName: "BotMemoryUsage"), isPresented: $uploadLimited) {
            Button("OK", role: .cancel) {}
        } message: {
            if active, let file = pending?.attachment?.file { Text("Remove \(file.name)") }
        }
        .fileExporter(isPresented: $exporting, document: export, contentType: export?.contentType ?? .data,
                      defaultFilename: export?.attachment.file.name) { result in
            export = nil
            if active, case .failure(let error) = result, (error as NSError).code != NSUserCancelledError { problem = .load }
        }
        .onChange(of: activity, initial: true) { _, next in
            switch next {
            case .visible: break
            case .loadList: run(.list)
            case .suspended:
                if saving { problem = .uncertain }
                cancel()
                index = nil
                confirmingDelete = false
                confirmingDiscard = false
                sensitive = false
                tooLong = false
                uploadLimited = false
            }
        }
        .onDisappear {
            cancel()
            if !dirty || session.companyWorkspaceIdentity != scope.identity { pending = nil }
            home.setEditorDirty(false, editorID: editorID)
        }
    }

    @ViewBuilder private func library(_ index: CompanyMemoryIndex) -> some View {
        if company.paused || index.paused { Label("Paused", systemImage: "pause.circle") }
        if dirty {
            Button { editing = true } label: { Label("Private draft", systemImage: "pencil") }
        } else if !readOnly(index) {
            Button {
                pending = CompanyMemoryDraft(scope: scope, owner: owner, companyID: company.id)
                editing = true
            } label: { Label("Add to memory", systemImage: "plus") }
            .accessibilityIdentifier("memory-add")
        }
        if index.items.count > 1 || !query.isEmpty {
            TextField("Search", text: $query).autocorrectionDisabled()
                .modifier(CompanyInputPrivacy())
        }
        if index.items.isEmpty {
            ContentUnavailableView("Nothing to show yet", systemImage: "books.vertical")
        }
        let rows = index.memoryRows(matching: query)
        if rows.isEmpty && !query.isEmpty { ContentUnavailableView.search(text: query) }
        ForEach(rows) { row in
            Button {
                pending = CompanyMemoryDraft(scope: scope, owner: owner, companyID: company.id, item: row.item)
                editing = true
            } label: {
                HStack {
                    Image(systemName: row.item.kind.symbol).frame(width: 24)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(verbatim: row.title).foregroundStyle(.primary)
                        HStack {
                            Text(row.item.kind.label)
                            if row.item.file != nil { Image(systemName: "paperclip") }
                            if row.item.approved { Text(verbatim: "Ken") }
                            else { Image(systemName: "lock") }
                        }.font(.caption).foregroundStyle(.secondary)
                    }
                    Spacer()
                    Image(systemName: "chevron.forward").font(.caption).foregroundStyle(.tertiary)
                }
            }
            .accessibilityLabel(Text(verbatim: row.title))
            .accessibilityValue(memoryDescription(row.item))
            .disabled(dirty)
        }
        Button("Refresh") { run(.list) }
    }

    private func memoryDescription(_ item: CompanyMemoryItem) -> Text {
        let permission = item.approved ? AppLanguage.message("Enabled") : AppLanguage.message("Disabled")
        let sharing = AppLanguage.message("Let Ken use these notes and location") + " · " + permission
        let file = item.file == nil || item.kind == .file ? "" : " · " + AppLanguage.message("Files")
        return Text(item.kind.label) + Text(verbatim: file + " · " + sharing)
    }

    @ViewBuilder private func failure(_ failure: Failure) -> some View {
        switch failure {
        case .load:
            if awaitingUpdatedList {
                Label("Updated", systemImage: "checkmark.circle")
                    .accessibilityIdentifier("memory-write-confirmed")
            }
            Text("Couldn't load")
        case .changed, .uncertain: Text("Could not confirm this action. Refresh and check the source before trying again.")
        case .unavailable: Text("Business profiles aren’t available for this account.")
        }
        if failure == .changed, let index, let local = pending?.conflictText(
            in: index, scope: scope, owner: owner, companyID: company.id
        ) {
            Section("Private draft") {
                localField("Title", local.title)
                localField("Notes for Ken", local.note)
                localField("Location", local.location)
            }
            .modifier(CompanyInputPrivacy())
        }
        Button("Refresh") { editing = false; run(.list) }
            .accessibilityIdentifier("memory-refresh")
        if failure == .changed && dirty {
            Button(role: .destructive) { leave(reload: true) } label: {
                Text("Discard changes", tableName: "StartupBotMobile")
            }
        }
    }

    @ViewBuilder private func localField(_ label: LocalizedStringKey, _ value: String?) -> some View {
        if let value {
            VStack(alignment: .leading, spacing: 4) {
                Text(label).font(.caption).foregroundStyle(.secondary)
                Text(verbatim: value.isEmpty ? "—" : value).textSelection(.enabled)
            }
        }
    }

    private func leave(reload: Bool = false) {
        guard !saving, !importing else { return }
        if dirty {
            reloadAfterDiscard = reload
            confirmingDiscard = true
            return
        }
        finishLeaving(reload: reload)
    }

    private func finishLeaving(reload: Bool) {
        cancel()
        pending = nil
        if editing || reload {
            editing = false
            if reload || index == nil { run(.list) }
        } else {
            dismiss()
        }
    }

    private func cancel() {
        ticket = UUID()
        request?.cancel()
        request = nil
        saving = false
        export = nil
        exporting = false
    }

    private func run(_ action: CompanyMemoryRequest) {
        guard active, !busy else { return }
        switch action {
        case .save, .delete:
            guard let index, !readOnly(index), problem == nil else { return }
            saving = true
        case .list: index = nil
        case .file: break
        }
        problem = nil
        let nonce = UUID()
        ticket = nonce
        let draftID = pending?.editID
        let presented: @MainActor @Sendable () -> Bool = {
            guard ticket == nonce, active else { return false }
            guard case .save = action, saving else { return true }
            return pending?.editID == draftID && pending?.belongs(to: scope, owner: owner, companyID: company.id) == true
        }
        request = Task { @MainActor in
            defer { if ticket == nonce { request = nil; saving = false } }
            var stage: CompanyMemoryDraft.SaveStage?
            do {
                let result = try await session.performCompanyMemory(action, company: company, in: scope, owner: owner,
                    beforeTransfer: {
                        guard presented(), let draftID else { throw CancellationError() }
                        if stage == nil { stage = .uploading(draftID) }
                    },
                    beforeSave: {
                        guard presented(), let draftID, case let .save(index, item, attachment) = action,
                              pending?.value == item, pending?.attachment == attachment else { throw CancellationError() }
                        try pending?.beginSave(in: index, scope: scope, ticket: nonce)
                        stage = .submitting(draftID)
                    }, whilePresented: presented)
                guard presented() else { return }
                switch result {
                case .list(let list): apply(list)
                case .file(let file):
                    export = CompanyMemoryExport(file)
                    exporting = true
                case .saved, .deleted:
                    awaitingUpdatedList = true
                    saving = false
                    editing = false
                    pending = nil
                    index = nil
                    query = ""
                    let refreshed = try await session.performCompanyMemory(.list, company: company, in: scope, owner: owner,
                                                                           whilePresented: presented)
                    if presented(), case let .list(list) = refreshed { apply(list) }
                }
            } catch {
                if case .save = action, pending?.editID == draftID {
                    pending?.recordFailure(error, ticket: nonce)
                }
                guard presented() else { return }
                if case .save = action, saving, let limit = pending?.rejectedLimit(error, during: stage) {
                    tooLong = limit == .text
                    uploadLimited = limit == .upload
                    return
                }
                if case APIError.status(code: 400, message: "opc_sensitive") = error, saving {
                    pending?.rejectSave()
                    pending?.value.approved = false
                    sensitive = true
                    return
                }
                index = nil
                if CompanyOwner.requiresVerification(after: error) {
                    pending = nil
                    invalidateOwner()
                } else if case APIError.status(code: 403, message: _) = error {
                    pending = nil
                    refreshDirectory = true
                    problem = .unavailable
                } else if awaitingUpdatedList {
                    problem = .load
                } else if case .save = action, saving, pending?.rejectedWhileLocked(error, during: stage) == true {
                    problem = .changed
                } else if case APIError.status(code: 409, message: "opc_changed") = error {
                    problem = .changed
                } else {
                    problem = saving ? .uncertain : .load
                }
            }
        }
    }

    private func apply(_ list: CompanyMemoryIndex) {
        awaitingUpdatedList = false
        if var current = pending {
            if !current.belongs(to: scope, owner: owner, companyID: company.id) {
                pending = nil
                editing = false
            } else {
                switch current.reconcile(in: list, scope: scope) {
                case .editable: pending = current
                case .saved:
                    pending = nil
                    editing = false
                    query = ""
                case .conflict:
                    if dirty { problem = .changed }
                    else { pending = nil }
                    editing = false
                }
            }
        }
        if list.paused != company.paused { refreshDirectory = true }
        index = list
    }
}
