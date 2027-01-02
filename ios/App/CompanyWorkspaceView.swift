import CompanionCore
import SwiftUI

extension Session {
    var companyWorkspaceIdentity: AccountWorkspaceIdentity? {
        state.planOnly ? nil : accountWorkspaceIdentity
    }

    var companyWorkspaceScope: AccountWorkspaceScope? {
        state.planOnly ? nil : accountWorkspaceScope
    }

    func companyWorkspaceRequest<T>(in scope: AccountWorkspaceScope,
                                    whilePresented: @escaping @MainActor @Sendable () -> Bool,
                                    operation: (CompanionClient, @escaping @Sendable () async throws -> Void) async throws -> T) async throws -> T {
        let current: @MainActor @Sendable () -> Bool = {
            !Task.isCancelled && self.companyWorkspaceScope == scope && whilePresented()
        }
        guard current() else { throw CancellationError() }
        let result = try await accountWorkspaceRequest(scope) { client in
            try await operation(client) {
                guard await current() else { throw CancellationError() }
            }
        }
        guard current() else { throw CancellationError() }
        return result
    }

    private func verifiedCompanyOwner(in scope: AccountWorkspaceScope, expecting expected: CompanyOwner?,
                                      whilePresented: @escaping @MainActor @Sendable () -> Bool) async throws -> CompanyOwner {
        let history = try await companyWorkspaceRequest(in: scope, whilePresented: whilePresented) {
            try await $0.mobileHistoryScope(beforeDispatch: $1)
        }
        let owner = CompanyOwner(account: history.account, historyGeneration: history.historyGeneration)
        try owner.verify(expected: expected)
        return owner
    }

    func verifiedCompanyDirectory(in scope: AccountWorkspaceScope, expecting expected: CompanyOwner? = nil,
                                  whilePresented: @escaping @MainActor @Sendable () -> Bool = { true }) async throws
        -> (owner: CompanyOwner, index: CompanyIndex) {
        let owner = try await verifiedCompanyOwner(in: scope, expecting: expected, whilePresented: whilePresented)
        let index = try await companyWorkspaceRequest(in: scope, whilePresented: whilePresented) {
            try await $0.companies(account: owner.account, historyGeneration: owner.historyGeneration, beforeDispatch: $1)
        }
        return (owner, index)
    }

    func performCompanyAction(_ action: CompanyAction, in scope: AccountWorkspaceScope, owner: CompanyOwner,
                              whilePresented: @escaping @MainActor @Sendable () -> Bool) async throws -> CompanyRecord {
        let verified = try await verifiedCompanyOwner(in: scope, expecting: owner, whilePresented: whilePresented)
        return try await companyWorkspaceRequest(in: scope, whilePresented: whilePresented) {
            try await $0.company(account: verified.account, historyGeneration: verified.historyGeneration,
                                 action: action, beforeDispatch: $1)
        }
    }

    func performCompanyRegistration(_ action: CompanyRegistrationRequest, company: CompanyRecord, in scope: AccountWorkspaceScope,
                                    owner: CompanyOwner, beforeSave: @escaping @MainActor @Sendable () throws -> Void = {},
                                    whilePresented: @escaping @MainActor @Sendable () -> Bool)
        async throws -> CompanyRegistrationSnapshot {
        guard company.registrationAvailable == true, !company.revoked else { throw CancellationError() }
        let verified = try await verifiedCompanyOwner(in: scope, expecting: owner, whilePresented: whilePresented)
        return try await companyWorkspaceRequest(in: scope, whilePresented: whilePresented) { client, authorize in
            try await client.companyRegistration(account: verified.account, historyGeneration: verified.historyGeneration,
                                                 company: company, action: action, beforeDispatch: {
                try await authorize()
                if case .save = action { try await beforeSave() }
            })
        }
    }

    func performCompanyMemory(_ action: CompanyMemoryRequest, company: CompanyRecord, in scope: AccountWorkspaceScope,
                              owner: CompanyOwner, beforeTransfer: @escaping @MainActor @Sendable () throws -> Void = {},
                              beforeSave: @escaping @MainActor @Sendable () throws -> Void = {},
                              whilePresented: @escaping @MainActor @Sendable () -> Bool)
        async throws -> CompanyMemoryResult {
        guard company.registrationAvailable == true, !company.revoked else { throw CancellationError() }
        let verified = try await verifiedCompanyOwner(in: scope, expecting: owner, whilePresented: whilePresented)
        let authorizeDiscard: @MainActor @Sendable () async throws -> Void = {
            // The sheet may have closed. Only the original verified owner can discard this upload.
            _ = try await self.verifiedCompanyOwner(in: scope, expecting: verified, whilePresented: { true })
        }
        return try await companyWorkspaceRequest(in: scope, whilePresented: whilePresented) { client, authorize in
            try await client.companyMemory(account: verified.account, historyGeneration: verified.historyGeneration,
                                           company: company, action: action, beforeSave: { try await beforeSave() },
                                           beforeDiscard: { try await authorizeDiscard() }, beforeDispatch: {
                try await authorize()
                if case .save(_, _, .some) = action { try await beforeTransfer() }
            })
        }
    }
}

struct CompanyDraftBackButton: View {
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack {
                Label("Back", systemImage: "chevron.backward")
                Spacer()
                Label("Private draft", systemImage: "lock").foregroundStyle(.secondary)
            }
        }
    }
}

struct CompanyWorkspaceView: View {
    let identity: AccountWorkspaceIdentity
    @EnvironmentObject private var session: Session
    @EnvironmentObject private var home: ProviderHome
    @Environment(\.dismiss) private var dismiss
    @State private var draft = CompanyCreationDraft()
    @State private var registrations = [String: CompanyRegistrationDraft]()
    @State private var memories = [String: CompanyMemoryDraft]()
    @State private var rename: CompanyRenameDraft?
    @State private var editorID = UUID()
    @State private var confirmingClose = false
    private var unsaved: Bool {
        draft.needsDiscardConfirmation || !registrations.isEmpty || rename?.changed == true || memories.values.contains(where: \.dirty)
    }

    var body: some View {
        workspace
            .modifier(PairingLinkConfirmation(editorID: editorID))
            .alert(Text("Discard unsaved changes?", tableName: "StartupBotMobile"), isPresented: $confirmingClose) {
                Button(role: .destructive) { dismiss() } label: { Text("Discard changes", tableName: "StartupBotMobile") }
                Button("Cancel", role: .cancel) {}
            }
            .onChange(of: unsaved, initial: true) { _, dirty in
                home.setEditorDirty(dirty, editorID: editorID)
            }
            .onDisappear { home.setEditorDirty(false, editorID: editorID) }
    }

    private func requestClose() {
        if unsaved { confirmingClose = true }
        else { dismiss() }
    }

    @ViewBuilder private var workspace: some View {
        if let scope = session.companyWorkspaceScope, scope.identity == identity {
            LiveCompanyWorkspace(scope: scope, draft: $draft, registrations: $registrations, memories: $memories, rename: $rename,
                                 editorID: editorID, requestClose: requestClose).id(scope)
        } else {
            NavigationStack {
                Text("Not connected").foregroundStyle(.secondary)
                    .navigationTitle("Business profiles")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .confirmationAction) { SheetDoneButton(action: requestClose) }
                    }
            }
            .interactiveDismissDisabled(unsaved)
        }
    }
}

private struct LiveCompanyWorkspace: View {
    @EnvironmentObject private var session: Session
    @EnvironmentObject private var home: ProviderHome
    @Environment(\.scenePhase) private var phase
    @Environment(\.locale) private var locale
    let scope: AccountWorkspaceScope
    @State private var owner: CompanyOwner?
    @State private var unavailable = false
    @State private var reviewOnly = true
    @State private var canManageProfiles = false
    @State private var profilesOnly = false
    @State private var index: CompanyIndex?
    @State private var companyQuery = ""
    @State private var selection: (id: String, name: String, title: String)?
    @State private var record: CompanyRecord?
    @State private var registrationCompany: CompanyRecord?
    @State private var memoryCompany: CompanyRecord?
    @FocusState private var editingKenQuestion: Bool
    @State private var refreshAfterEditor = false
    @Binding var draft: CompanyCreationDraft
    @Binding var registrations: [String: CompanyRegistrationDraft]
    @Binding var memories: [String: CompanyMemoryDraft]
    @Binding var rename: CompanyRenameDraft?
    private var unsaved: Bool {
        draft.needsDiscardConfirmation || !registrations.isEmpty || rename?.changed == true || memories.values.contains(where: \.dirty)
    }
    let editorID: UUID
    let requestClose: () -> Void
    private var setup: CompanySetup { draft.setup }
    @State private var editing = false
    @State private var renaming = false
    @State private var confirmingCreationDiscard = false
    private var canResumeRename: Bool {
        guard let owner, let record, let rename else { return false }
        return rename.canResume(in: scope, owner: owner, company: record)
    }
    private var proposedName: String { rename?.proposedName ?? "" }
    @State private var preview = false
    @State private var failed = false
    @State private var confirmingChange = false
    @State private var kenLimited = false
    @State private var kenTooLong = false
    @State private var ticket = UUID()
    @State private var operation: Task<Void, Never>?
    @State private var preparedID: String?

    private var busy: Bool { operation != nil }

    private var current: Bool {
        scope == session.companyWorkspaceScope
    }

    var body: some View {
        NavigationStack {
            ScrollViewReader { reader in
                Form {
                    if current, phase == .active {
                        if unavailable {
                            Text("Business profiles aren’t available for this account.")
                            Button("Refresh") { run(nil) }
                        } else if failed {
                            if confirmingChange { Text("Could not confirm the change. Review the current list before trying again.") }
                            else { Text("Couldn't load") }
                            Button("Refresh") { run(nil) }
                                .accessibilityIdentifier("company-directory-refresh")
                        } else if editing, let index {
                            companySetup(index)
                        } else if renaming, let record {
                            nameEditor(record)
                        } else if let record {
                            company(record)
                        } else if let index {
                            companyPicker(index)
                        }
                        if busy { ProgressView() }
                    }
                }
                .font(CompanionType.content)
                .scrollDismissesKeyboard(.immediately)
                .onChange(of: preparedID) { _, id in
                    if let id { reader.scrollTo(id, anchor: .top) }
                }
            }
            .disabled(busy)
            .navigationTitle("Business profiles")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    if renaming {
                        Button("Cancel") { endRename() }.disabled(busy)
                    } else if editing {
                        SheetBackButton {
                            if preview { preview = false }
                            else { returnToDirectory() }
                        }.disabled(busy)
                    } else if record != nil {
                        SheetBackButton { run(nil) }.disabled(busy)
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    if renaming, let record {
                        Button("Save") {
                            guard let owner, rename?.canResume(in: scope, owner: owner, company: record) == true,
                                  let corrected = record.correctedName(proposedName) else { return }
                            run(.rename(record, name: corrected))
                        }
                        .disabled(busy || !canResumeRename || record.correctedName(proposedName) == nil)
                        .accessibilityIdentifier("company-rename-save")
                    } else {
                        SheetDoneButton {
                            if !unsaved { cancelRequest() }
                            requestClose()
                        }.disabled(busy && (confirmingChange || unsaved))
                    }
                }
            }
        }
        .alert("Ken is temporarily unavailable. Check your allowance or try again later.", isPresented: $kenLimited) {
            Button("OK", role: .cancel) { }
        }
        .alert("Shorten your question or remove an attachment.", isPresented: $kenTooLong) {
            Button("OK", role: .cancel) { }
        }
        .interactiveDismissDisabled(renaming || unsaved || (busy && confirmingChange))
        .sheet(item: $registrationCompany, onDismiss: { privateEditorClosed() }) { company in
            if current, canManageProfiles, company.id == record?.id, let owner {
                CompanyRegistrationEditor(company: company, title: displayedName(company), owner: owner, scope: scope,
                                          refreshDirectory: $refreshAfterEditor, pending: $registrations[company.id],
                                          invalidateOwner: invalidateOwner)
            }
        }
        .sheet(item: $memoryCompany, onDismiss: { privateEditorClosed(refreshOffer: true) }) { company in
            if current, canManageProfiles, company.id == record?.id, let owner {
                CompanyMemoryView(company: company, title: displayedName(company), owner: owner, scope: scope,
                                  refreshDirectory: $refreshAfterEditor, pending: $memories[company.id],
                                  invalidateOwner: invalidateOwner)
            }
        }
        .onChange(of: phase, initial: true) { _, value in
            if registrationCompany != nil || memoryCompany != nil { refreshAfterEditor = true; return }
            if value == .active {
                if current && !failed && !unavailable { run(nil) }
            } else {
                kenLimited = false
                kenTooLong = false
                confirmingCreationDiscard = false
                if busy && confirmingChange { failed = true }
                cancelRequest()
                selection = nil
                record = nil
                editing = false
                renaming = false
                preview = false
                index = nil
            }
        }
        .onDisappear { cancelRequest() }
    }

    private func privateEditorClosed(refreshOffer: Bool = false) {
        home.setEditorDirty(unsaved, editorID: editorID)
        guard !failed else { return }
        if refreshAfterEditor {
            refreshAfterEditor = false
            run(nil)
        } else if refreshOffer, !profilesOnly, let record {
            run(.read(record.id))
        }
    }

    @ViewBuilder private func companyPicker(_ index: CompanyIndex) -> some View {
        let rows = AgentDirectory.namedRows(index.companies, name: \.name, matching: companyQuery)
        if index.companies.count > 1 || !companyQuery.isEmpty {
            HStack {
                Image(systemName: "magnifyingglass").foregroundStyle(.secondary).accessibilityHidden(true)
                TextField("Search", text: $companyQuery)
                    .autocorrectionDisabled()
                    .textInputAutocapitalization(.never)
                    .accessibilityIdentifier("company-search")
                if !companyQuery.isEmpty {
                    Button { companyQuery = "" } label: {
                        Label("Clear", systemImage: "xmark.circle.fill")
                            .labelStyle(.iconOnly)
                            .frame(width: CompanionSpacing.tapTarget, height: CompanionSpacing.tapTarget)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.borderless)
                }
            }
        }
        if index.reviewOnly == true && !profilesOnly {
            Text("Ken is temporarily unavailable. Check your allowance or try again later.")
        }
        if index.canManageProfiles {
            if draft.possibleDuplicate(in: index) {
                Text("A new profile with this name appeared. Check it in the list before creating another.")
            }
            if draft.needsDiscardConfirmation {
                HStack(spacing: 12) {
                    Button(action: openCreation) {
                        VStack(alignment: .leading, spacing: 2) {
                            Label("Continue", systemImage: "square.and.pencil")
                            Text("Private draft").font(.caption).foregroundStyle(.secondary)
                        }
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .contentShape(Rectangle())
                    }
                    .accessibilityIdentifier("company-resume")
                    Button { confirmingCreationDiscard = true } label: {
                        Image(systemName: "trash").frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .foregroundStyle(.secondary)
                    .accessibilityLabel(Text("Discard changes", tableName: "StartupBotMobile"))
                    .accessibilityIdentifier("company-discard-creation")
                    .alert(Text("Discard unsaved changes?", tableName: "StartupBotMobile"),
                           isPresented: $confirmingCreationDiscard) {
                        Button(role: .destructive) {
                            guard current, let owner else { return }
                            draft = CompanyCreationDraft()
                            draft.bind(to: scope, owner: owner, canCreate: canManageProfiles)
                        } label: { Text("Discard changes", tableName: "StartupBotMobile") }
                        Button("Cancel", role: .cancel) {}
                    }
                }
                .buttonStyle(.borderless)
            } else {
                Button(action: openCreation) { Label("Create", systemImage: "plus") }
                    .accessibilityIdentifier("company-create")
            }
        }
        if rows.isEmpty && !companyQuery.isEmpty {
            ContentUnavailableView.search(text: companyQuery)
        } else if index.companies.isEmpty {
            Text("Nothing to show yet").foregroundStyle(.secondary)
        }
        ForEach(rows) { row in
            Button {
                selection = (row.id, row.item.name, row.title)
                run(.read(row.id, recoverKen: !profilesOnly))
            } label: {
                VStack(alignment: .leading) {
                    Text(verbatim: row.title)
                    if registrations[row.id] != nil || memories[row.id]?.dirty == true {
                        Text("Private draft").font(.caption).foregroundStyle(.secondary)
                    }
                }
            }
        }
    }

    private func openCreation() {
        draft.begin(in: locale)
        editing = true
    }

    private func returnToDirectory() {
        guard current, phase == .active, !busy else { return }
        preview = false
        editing = false
        draft.resumeEditing = false
    }

    @ViewBuilder private func creationActions(_ index: CompanyIndex) -> some View {
        if draft.possibleDuplicate(in: index) {
            let warning = Text("A new profile with this name appeared. Check it in the list before creating another.")
            Section {
                warning.fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("company-duplicate-warning")
                Button {
                    companyQuery = ""
                    returnToDirectory()
                } label: {
                    Label("Business profiles", systemImage: "list.bullet")
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                }
                .accessibilityIdentifier("company-duplicate-review")
                Button { createCompany(index, confirmedDuplicate: true) } label: {
                    Label {
                        VStack(alignment: .leading, spacing: 5) {
                            Text("Create")
                            Text(verbatim: setup.name).font(.subheadline).foregroundStyle(.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    } icon: { Image(systemName: "plus") }
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                }
                .accessibilityLabel(Text("Create"))
                .accessibilityValue(Text(verbatim: setup.name))
                .accessibilityHint(warning)
                .accessibilityIdentifier("company-duplicate-create")
            }
        } else {
            Button("Save") { createCompany(index) }
        }
    }

    @ViewBuilder private func companySetup(_ index: CompanyIndex) -> some View {
        if !profilesOnly { Text("Only save information you may store on this pilot server.") }
        if preview {
            Section {
                LabeledContent("Company name", value: setup.name)
                LabeledContent("Language") { Text(draft.language.label) }
                LabeledContent("Business stage") { Text(setup.stage == "existing" ? "Operating" : "Testing an idea") }
                LabeledContent("Business type", value: businessName(setup.template, setup.businessLabel, locale))
                KenReference(title: "Goal", value: setup.goal)
                KenReference(title: "Product or service", value: setup.product)
                KenReference(title: "Target customers", value: setup.audience)
                KenReference(title: "Source", value: setup.source)
            }
            creationActions(index)
        } else {
            Section {
                TextField("Company name", text: $draft.setup.name)
                    .accessibilityIdentifier("company-name")
                Picker("Language", selection: $draft.language) {
                    ForEach(AppLanguage.companyChoices) { language in
                        Text(language.label).tag(language)
                    }
                }
                .accessibilityIdentifier("company-language")
                Picker("Business stage", selection: $draft.setup.stage) {
                    Text(verbatim: "—").tag("")
                    Text("Testing an idea").tag("new")
                    Text("Operating").tag("existing")
                }
                BusinessTypePicker(selection: $draft.setup.template, custom: $draft.setup.businessLabel)
                TextField("Goal", text: $draft.setup.goal, axis: .vertical)
                TextField("Product or service", text: $draft.setup.product, axis: .vertical)
                TextField("Target customers", text: $draft.setup.audience, axis: .vertical)
                TextField("Source", text: $draft.setup.source, axis: .vertical)
            }
            .autocorrectionDisabled()
            if !setup.complete { Text("Complete all fields. Use one line per field.").foregroundStyle(.secondary) }
            Button("Continue") { preview = true }.disabled(!setup.complete)
        }
    }

    private func createCompany(_ index: CompanyIndex, confirmedDuplicate: Bool = false) {
        guard current, phase == .active, !busy, editing, preview, let latest = self.index, latest.version == index.version,
              draft.prepareCreation(in: latest, confirmedDuplicate: confirmedDuplicate) else { return }
        run(.create(setup, version: latest.version, language: draft.language.companyCode))
    }

    private func displayedName(_ value: CompanyRecord) -> String {
        guard let selection, selection.id == value.id, selection.name == value.name else { return value.name }
        return selection.title
    }

    private func endRename() {
        renaming = false
        rename = nil
    }

    private func nameEditor(_ value: CompanyRecord) -> some View {
        Section {
            Text(verbatim: displayedName(value)).font(CompanionType.content.weight(.semibold))
            if canResumeRename {
                TextField("Company name", text: Binding(get: { proposedName }, set: { rename?.proposedName = $0 }))
                    .autocorrectionDisabled()
                    .accessibilityIdentifier("company-rename-name")
                Text(verbatim: "\(proposedName.utf16.count)/100").font(.caption)
                    .foregroundStyle(CompanySetup.validField(proposedName, limit: 100) ? Color.secondary : Color.red)
            } else {
                Text("The saved details have changed. Review both versions before discarding your draft.")
                LabeledContent("Private draft") { Text(verbatim: proposedName).textSelection(.enabled) }
                Button("Edit") {
                    guard current, !busy, phase == .active, let owner,
                          let updated = rename?.reapplying(in: scope, owner: owner, company: value) else { return }
                    rename = updated
                }
                .accessibilityIdentifier("company-rename-reapply")
            }
        }
    }

    @ViewBuilder private func company(_ value: CompanyRecord) -> some View {
        Section {
            Text(verbatim: displayedName(value)).font(CompanionType.content.weight(.semibold))
            if canManageProfiles && !value.revoked && value.renameAvailable == true {
                Button("Rename") {
                    guard current, !busy, phase == .active, value.id == record?.id, let owner else { return }
                    rename = CompanyRenameDraft(scope: scope, owner: owner, company: value)
                    renaming = true
                }
                .accessibilityIdentifier("company-rename")
            }
            if canManageProfiles && !value.revoked && value.registrationAvailable == true {
                Button {
                    guard current, !busy, phase == .active, value.id == record?.id else { return }
                    editingKenQuestion = false
                    registrationCompany = value
                } label: {
                    Label("Registration and license", systemImage: registrations[value.id] == nil ? "doc.text" : "doc.text.fill")
                }
                .accessibilityIdentifier("company-registration")
                Button {
                    guard current, !busy, phase == .active, value.id == record?.id else { return }
                    editingKenQuestion = false
                    memoryCompany = value
                } label: {
                    Label("Company memory", systemImage: memories[value.id]?.dirty == true ? "books.vertical.fill" : "books.vertical")
                }
                .accessibilityIdentifier("company-memory")
            }
            if let language = AppLanguage.companyChoices.first(where: { $0.companyCode == value.locale }) {
                LabeledContent("Language") { Text(language.label) }
            }
            if let template = value.template, let business = value.businessType {
                LabeledContent("Business type", value: businessName(template, business, locale))
            }
            if let goal = value.goal { KenReference(title: "Goal", value: goal) }
            if let priority = value.priority, !priority.isEmpty { KenReference(title: "Priority", value: priority) }
            if let deadline = value.deadline, !deadline.isEmpty { LabeledContent("Deadline", value: deadline) }
            if let blocker = value.blocker, !blocker.isEmpty { KenReference(title: "Blocker", value: blocker) }
            if let source = value.source { KenReference(title: "Source", value: source) }
            if let updated = value.updatedAt {
                Text(Date(timeIntervalSince1970: Double(updated)/1000), format: .dateTime).foregroundStyle(.secondary)
            }
            if !profilesOnly, !value.revoked, let usage = value.earlierUsage {
                Group {
                    if let measured = usage.measured {
                        let amount = measured.dollars.formatted(.number.locale(locale).precision(.fractionLength(2...6)))
                        Text("Earlier drafts · AI calls \(measured.calls) · Provider cost USD \(amount)")
                    } else {
                        Text("Usage for earlier drafts is unavailable.")
                    }
                }
                .font(.footnote)
                .foregroundStyle(.secondary)
                .accessibilityIdentifier("company-earlier-usage")
            }
            if value.revoked || (!profilesOnly && value.stale) { Text("Check the source in the web app before continuing.") }
            if !value.revoked {
                if value.pauseAvailable != false && !(profilesOnly && value.hasRemaining == true) {
                    if !value.paused && value.hasRemaining == true { Text("Pausing cancels the remaining plan.").foregroundStyle(.secondary) }
                    Button { run(.pause(value, paused: !value.paused)) } label: {
                        if value.paused { Text("Resume") } else { Text("Pause") }
                    }
                }
                Button("Refresh") { run(.read(value.id, recoverKen: !profilesOnly)) }
            }
        }
        if !profilesOnly && !value.revoked {
            let canDraft = !reviewOnly && !value.paused && !value.stale
            CompanyCompetitors(company: value, readOnly: value.paused || reviewOnly) { run($0) }
                .id(value.id)
            if canDraft, let offer = value.ken, !value.tasks.contains(where: { $0.ken == true }) {
                KenPlanSection(offer: offer, revision: value.revision, goal: value.goal, company: value,
                               editingQuestion: $editingKenQuestion) { model, question, contextFrom, includeOutcome, sendType in
                    run(.kenPlan(value, model: model, question: question, contextFrom: contextFrom, includeOutcome: includeOutcome, includeBusinessType: sendType))
                }
                    .id(value.id)
            }
            let kinds = value.available.filter { title($0) != nil }
            if canDraft && !kinds.isEmpty {
                Section {
                    Text("Internal drafts only. No paid AI or sending.")
                    ForEach(kinds, id: \.self) { kind in
                        if let label = title(kind) { Button(label) { run(.draft(value, kind: kind)) } }
                    }
                }
            }
            if value.kenFull == true {
                Text("This goal has reached its Ken draft limit.")
            }
            ForEach(value.tasks) { draft in
                Section {
                    if let question = draft.question {
                        KenReference(title: "Message", value: question)
                    }
                    KenReading(source: draft.output).id(draft.id)
                    if let calls = draft.modelCalls, calls >= 0, let micros = draft.providerCostMicros, micros >= 0 {
                        let amount = (Decimal(micros) / 1_000_000).formatted(.number.locale(locale).precision(.fractionLength(2...6)))
                        Text("AI calls \(calls) · Provider cost USD \(amount)")
                            .font(.footnote).foregroundStyle(.secondary)
                            .accessibilityIdentifier("company-draft-usage")
                    }
                    if draft.outcomeFrom != nil { Label("Includes your reported result", systemImage: "checkmark.circle") }
                    if draft.status == "review" {
                        if !value.stale {
                            Button {
                                run(.decide(value, task: draft.id, accept: true))
                            } label: {
                                HStack {
                                    Text("Accept draft")
                                    if draft.ken == true { Text(verbatim: "· Ken") }
                                }
                            }
                            .accessibilityIdentifier("company-accept-" + draft.kind)
                        }
                        Button(role: .destructive) {
                            run(.decide(value, task: draft.id, accept: false))
                        } label: {
                            HStack {
                                Text("Reject draft")
                                if draft.ken == true { Text(verbatim: "· Ken") }
                            }
                        }
                        .accessibilityIdentifier("company-reject-" + draft.kind)
                    } else if draft.status == "accepted" { Text("Accepted") }
                    else if draft.status == "rejected" { Text("Rejected") }
                    if let outcome = draft.outcome {
                        KenReference(title: "Your reported result", value: outcome)
                    } else if canDraft, value.kenReportFor == draft.id, draft.status == "accepted" {
                        KenResultEditor { run(.kenOutcome(value, task: draft.id, text: $0)) }
                    }
                } header: {
                    if draft.ken == true { Text(verbatim: "Ken · " + (draft.model ?? "")) }
                    else if let label = title(draft.kind) { Text(label) }
                }
                if canDraft, draft.ken == true, let offer = value.kenNext, offer.after == draft.id {
                    KenPlanSection(offer: offer, revision: value.revision, goal: value.goal, company: value,
                                   editingQuestion: $editingKenQuestion, previous: draft) { model, question, contextFrom, includeOutcome, sendType in
                        run(.kenPlan(value, model: model, question: question, contextFrom: contextFrom, includeOutcome: includeOutcome, includeBusinessType: sendType))
                    }
                    .id([value.id, draft.id])
                }
            }
        }
    }

    private func title(_ kind: String) -> LocalizedStringKey? {
        switch kind {
        case "brief": return "Daily brief"
        case "sales": return "Sales reply"
        case "marketing": return "Campaign"
        case "cash": return "Cash reconciliation"
        case "week": return "First week"
        default: return nil
        }
    }

    private func cancelRequest() {
        ticket = UUID()
        operation?.cancel()
        operation = nil
    }

    private func invalidateOwner() {
        owner = nil
        reviewOnly = true
        canManageProfiles = false
        profilesOnly = false
        index = nil
        selection = nil
        record = nil
        companyQuery = ""
        preparedID = nil
        editing = false
        preview = false
        endRename()
        draft = CompanyCreationDraft()
        registrations.removeAll()
        memories.removeAll()
        refreshAfterEditor = false
        failed = true
        registrationCompany = nil
        memoryCompany = nil
    }

    private func run(_ action: CompanyAction?) {
        guard current, phase == .active, !busy else { return }
        if !canManageProfiles, let action {
            switch action {
            case .create, .rename: return
            default: break
            }
        }
        if profilesOnly, let action {
            switch action {
            case .read, .create, .rename, .pause: break
            default: return
            }
        }
        let request = UUID()
        ticket = request
        failed = false
        if case .read = action { confirmingChange = false }
        else { confirmingChange = action != nil }
        unavailable = false
        let presented: @MainActor @Sendable () -> Bool = { ticket == request && phase == .active }
        operation = Task { @MainActor in
            defer { if ticket == request { operation = nil } }
            do {
                guard presented(), current else { return }
                if let action {
                    guard let owner else { throw CancellationError() }
                    let next = try await session.performCompanyAction(action, in: scope, owner: owner, whilePresented: presented)
                    guard presented(), current else { return }
                    if case .rename = action {
                        companyQuery = ""
                        endRename()
                    }
                    if next.profilesOnly == true { profilesOnly = true }
                    if case let .create(input, _, _) = action {
                        guard let index, !next.id.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                              !index.companies.contains(where: { $0.id == next.id }),
                              next.name == input.name.trimmingCharacters(in: .whitespacesAndNewlines)
                        else { throw URLError(.cannotParseResponse) }
                        let names: [(id: String, name: String, section: String?)] =
                            index.companies.map { ($0.id, $0.name, nil) } + [(next.id, next.name, nil)]
                        let label = AgentDirectory.qualifiers(names)[next.id]
                        companyQuery = ""
                        selection = (next.id, next.name, [next.name, label].compactMap { $0 }.joined(separator: " · "))
                        draft = CompanyCreationDraft()
                    } else if next.id != selection?.id {
                        throw URLError(.cannotParseResponse)
                    } else if next.name != selection?.name {
                        companyQuery = ""
                        try await reloadDirectory(whilePresented: presented)
                        return
                    }
                    if next.revoked || next.registrationAvailable != true {
                        registrations.removeValue(forKey: next.id)
                        memories.removeValue(forKey: next.id)
                    }
                    record = next
                    if case .kenPlan = action { preparedID = next.tasks.first(where: { $0.ken == true })?.id }
                    if case let .draft(_, kind) = action {
                        preparedID = next.tasks.first(where: { $0.kind == kind })?.id
                    }
                    index = nil
                } else {
                    try await reloadDirectory(whilePresented: presented)
                    return
                }
            } catch {
                guard presented(), current else { return }
                if case .kenPlan = action, case APIError.status(code: 409, message: let reason) = error,
                   reason == "invalid_work" || reason == "opc_limit" {
                    kenTooLong = true
                    return
                }
                if case .kenPlan = action, case APIError.status(code: 429, message: _) = error {
                    kenLimited = true
                    return
                }
                if CompanyOwner.requiresVerification(after: error) {
                    invalidateOwner()
                    return
                }
                selection = nil
                record = nil
                index = nil
                renaming = false
                if case let APIError.status(code, message) = error,
                   (code == 403 && message == "opc_disabled") || (code == 404 && action == nil) {
                    unavailable = true
                    if code == 403 {
                        endRename()
                        draft = CompanyCreationDraft()
                        registrations.removeAll()
                        memories.removeAll()
                    }
                } else {
                    failed = true
                }
            }
            editing = false
            preview = false
        }
    }

    private func reloadDirectory(whilePresented presented: @escaping @MainActor @Sendable () -> Bool) async throws {
        let (verified, next) = try await session.verifiedCompanyDirectory(in: scope, expecting: owner,
                                                                         whilePresented: presented)
        guard presented(), current else { return }
        owner = verified
        reviewOnly = next.reviewOnly == true
        canManageProfiles = next.canManageProfiles
        profilesOnly = next.profilesOnly == true
        draft.bind(to: scope, owner: verified, canCreate: canManageProfiles)
        if !registrations.isEmpty || !memories.isEmpty {
            let allowed = Set(next.companies.map(\.id))
            registrations = registrations.filter { id, entry in
                canManageProfiles && allowed.contains(id) && entry.belongs(to: scope, owner: verified, companyID: id)
            }
            memories = memories.filter { id, entry in
                canManageProfiles && allowed.contains(id) && entry.belongs(to: scope, owner: verified, companyID: id)
            }
        }
        index = next
        selection = nil
        record = nil
        editing = draft.resumeEditing
        preview = false
        if draft.possibleDuplicate(in: next) { companyQuery = "" }
        if let pending = rename {
            if pending.changed { companyQuery = "" }
            guard canManageProfiles, pending.identity == scope.identity, pending.owner == verified,
                  let row = AgentDirectory.namedRows(next.companies, name: \.name, matching: "")
                    .first(where: { $0.id == pending.id })
            else { endRename(); return }
            let value = try await session.performCompanyAction(.read(pending.id), in: scope, owner: verified,
                                                               whilePresented: presented)
            guard presented(), current else { return }
            guard pending.canReview(in: scope, owner: verified, company: value) else { endRename(); return }
            guard value.name == row.item.name else { throw APIError.status(code: 409, message: "opc_changed") }
            if !pending.canResume(in: scope, owner: verified, company: value),
               !pending.changed || pending.proposedName.trimmingCharacters(in: .whitespacesAndNewlines) == value.name {
                endRename()
                return
            }
            profilesOnly = profilesOnly || value.profilesOnly == true
            selection = (row.id, row.item.name, row.title)
            record = value
            index = nil
            editing = false
            renaming = true
        }
    }
}

private struct KenResultEditor: View {
    let save: (String) -> Void
    @State private var text = ""
    @State private var confirming = false
    @FocusState private var editing: Bool

    var body: some View {
        DisclosureGroup {
            TextField("What happened?", text: $text, axis: .vertical)
                .lineLimit(1...5)
                .focused($editing)
                .accessibilityIdentifier("ken-result-text")
            Text(verbatim: "\(text.utf16.count)/600").font(.caption)
            Button("Save result") {
                editing = false
                confirming = true
            }
            .disabled(!CompanyAction.validQuestion(text))
            .accessibilityIdentifier("ken-result-save")
            .confirmationDialog("Save once to this company without calling AI?", isPresented: $confirming, titleVisibility: .visible) {
                Button("Save result") { save(text) }
                Button("Cancel", role: .cancel) {}
            } message: { Text(verbatim: text) }
        } label: { Text("Your reported result") }
    }
}

private struct KenPlanSection: View {
    @Environment(\.locale) private var locale
    let offer: CompanyRecord.KenOffer
    let revision: Int
    let goal: String?
    let company: CompanyRecord
    @FocusState.Binding var editingQuestion: Bool
    var previous: CompanyRecord.Draft? = nil
    let approve: (String, String?, String?, Bool, Bool) -> Void
    @State private var includeBusiness = false
    @State private var confirmedBusiness: String?
    private var business: String? { includeBusiness ? company.businessType : nil }
    @State private var includeOutcome = false
    @State private var confirmedOutcome: String?
    private var canShareResult: Bool {
        guard let previous, previous.status == "accepted", previous.outcome != nil else { return false }
        return contextFrom != nil || previous.canShareResult(in: offer)
    }
    private var sharedOutcome: String? { includeOutcome && canShareResult ? previous?.outcome : nil }
    @State private var includePrevious = false
    @State private var confirmedContext: String?
    private var contextFrom: String? {
        guard includePrevious, let previous, previous.canInclude(in: offer) else { return nil }
        return previous.id
    }
    private var confirmationText: String {
        var lines = [confirmedModel + " · ≤ " + usageAmount(confirmedLimit, locale: locale)]
        if confirmedMemoryRevision != nil { lines.append(memoryDisclosure) }
        lines += [confirmedQuestion, goal].compactMap { $0 }
        if let confirmedBusiness, let template = company.template {
            lines.append(businessName(template, confirmedBusiness, locale))
        }
        if let confirmedOutcome {
            lines += [String(localized: "Your reported result"), confirmedOutcome]
        }
        if confirmedContext != nil, let previous {
            lines.append(String(localized: "Include the previous draft and its question"))
            lines += [previous.question, previous.output].compactMap { $0 }
        }
        return lines.joined(separator: "\n\n")
    }
    @State private var question = ""
    @State private var confirmedQuestion: String?
    @State private var confirmedMemoryRevision: String?
    private var memoryDisclosure: String {
        String(localized: "AI receives the goal, any question, the details you select, and approved company notes and location.", locale: locale)
    }
    @State private var investment = InvestmentBrief()

    private static let investmentLabels: [String: [String: String]] = {
        guard let url = Bundle.main.url(forResource: "ken-investment", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let rows = try? JSONDecoder().decode([String: [String: String]].self, from: data) else { return [:] }
        return rows
    }()

    private func investmentLabel(_ key: String) -> String {
        let code = AppLanguage.companyDefault(for: locale).companyCode
        if let value = Self.investmentLabels[code]?[key] { return value }
        return String(localized: String.LocalizationValue("kenGoal.invest." + key), locale: locale)
    }
    private var suggestedRegion: String? {
        guard let id = Locale.autoupdatingCurrent.region?.identifier, id.count == 2, id != "ZZ" else { return nil }
        return locale.localizedString(forRegionCode: id)
    }
    private var composedQuestion: String {
        investment.composed(question, region: suggestedRegion, label: investmentLabel)
    }
    private var request: String? { composedQuestion.isEmpty ? nil : composedQuestion }

    @ViewBuilder private var investmentSettings: some View {
        Toggle(isOn: $investment.enabled) { Text(verbatim: investmentLabel("title")) }
            .accessibilityIdentifier("ken-investment")
        if investment.enabled {
            Text(verbatim: investmentLabel("hint"))
                .font(.footnote)
                .foregroundStyle(.secondary)
            DisclosureGroup {
                Text(verbatim: investmentLabel("access"))
                    .font(.footnote).foregroundStyle(.secondary)
            } label: {
                Label { Text(verbatim: investmentLabel("connect")) } icon: { Image(systemName: "link") }
            }
            .accessibilityIdentifier("ken-investment-connect")
            let saved = InvestmentBrief.previous(previous?.question, translations: Array(Self.investmentLabels.values), label: investmentLabel)
            if !saved.isEmpty {
                Button { investment.answers = saved } label: { Text(verbatim: investmentLabel("reuse")) }
            }
            ForEach(InvestmentBrief.fields, id: \.self) { key in
                VStack(alignment: .leading, spacing: 4) {
                    Text(verbatim: investmentLabel(key)).font(.subheadline.weight(.medium))
                        .accessibilityHidden(true)
                    TextField("", text: Binding(
                        get: { investment.answers[key] ?? "" },
                        set: { investment.answers[key] = $0 }
                    ))
                    .textFieldStyle(.roundedBorder)
                    .accessibilityLabel(Text(verbatim: investmentLabel(key)))
                    .accessibilityIdentifier("ken-investment-" + key)
                    if key == "market", (investment.answers[key] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                       let region = suggestedRegion {
                        Text(verbatim: investmentLabel("region") + " · " + region)
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                }
            }
        }
    }
    private var fits: Bool {
        guard let goal else { return true }
        return CompanyAction.fitsContext(goal: goal, question: composedQuestion,
                                         draft: contextFrom == nil ? nil : previous, outcome: sharedOutcome, businessType: business)
    }
    private var ready: Bool {
        guard fits else { return false }
        if let request { return CompanyAction.validQuestion(request) && (offer.slots ?? 0) > 0 }
        return offer.after == nil
    }
    @State private var restoredModel = false
    @State private var manualModel: String?
    private var automatic: String? {
        offer.automaticModel(question: request, sharing: contextFrom != nil || sharedOutcome != nil)
    }
    private var selected: String {
        if let manualModel { return offer.models.contains(manualModel) ? manualModel : "" }
        return automatic ?? ""
    }
    @State private var confirming = false
    @State private var confirmedLimit: Int64 = 0
    @State private var confirmedModel = ""
    private var ceiling: Int64 { offer.ceiling(for: selected) }

    var body: some View {
        if offer.isConsistent {
            plan
        } else {
            Text("Unable to verify the AI allowance. Refresh before asking Ken for a plan.")
        }
    }

    private var plan: some View {
        Section {
            if offer.retryOf != nil {
                Text("The provider declined the last request at no charge. Approve a new call to try again.")
                    .accessibilityIdentifier("ken-retry")
            }
            if let template = company.template, let value = company.businessType {
                Toggle(isOn: $includeBusiness) {
                    Text("business.useBusiness")
                    Text(verbatim: businessName(template, value, locale))
                }.accessibilityIdentifier("ken-include-business")
            }
            if let slots = offer.slots, goal != nil {
                TextField("Question for Ken", text: $question, axis: .vertical)
                    .lineLimit(1...5)
                    .focused($editingQuestion)
                    .accessibilityIdentifier("ken-question")
                if slots > 0 { investmentSettings }
                if slots > 0, let area = company.marketArea {
                    let line = String(localized: "business.marketPrompt", locale: locale).replacingOccurrences(of: "◇", with: area)
                    let next = CompanyAction.appendingMarketLine(line, to: question)
                    Button("business.marketAsk") {
                        guard let next else { return }
                        question = next
                        editingQuestion = true
                    }
                    .disabled(next == nil)
                    .accessibilityIdentifier("competitor-ask")
                }
                if slots > 0, let entries = company.competitors, !entries.isEmpty {
                    Menu {
                        ForEach(entries) { item in
                            let line = String(localized: "business.marketTitle", locale: locale) + " · " + item.name
                            let next = CompanyAction.appendingMarketLine(line, to: question)
                            Button { if let next { question = next } } label: { Text(verbatim: item.name) }
                                .disabled(next == nil)
                        }
                    } label: { Label("business.marketTitle", systemImage: "plus") }
                }
                if let previous, previous.canInclude(in: offer) {
                    Button {
                        if !previous.canShareResult(in: offer) { includeOutcome = false }
                        includePrevious.toggle()
                    } label: {
                        Label("Include the previous draft and its question",
                              systemImage: includePrevious ? "checkmark.circle.fill" : "circle")
                    }
                    .accessibilityAddTraits(includePrevious ? .isSelected : [])
                    .accessibilityIdentifier("ken-include-previous")
                }
                if !fits {
                    Text("Shorten your question or remove an attachment.").foregroundStyle(.red)
                }
                if canShareResult {
                    Button { includeOutcome.toggle() } label: {
                        Label("Also send my reported result to AI", systemImage: includeOutcome ? "checkmark.circle.fill" : "circle")
                    }
                    .accessibilityAddTraits(includeOutcome ? .isSelected : [])
                    .accessibilityIdentifier("ken-include-result")
                }
                if offer.memoryRevision != nil {
                    memoryNotice
                } else if contextFrom != nil {
                    Text("AI receives the goal, your new question and the previous draft with its question, if any. Your new question is saved with the draft.")
                        .font(.footnote)
                } else if sharedOutcome != nil && business == nil {
                    Text("AI receives only your goal, new question and reported result. The new question is saved with the draft.")
                        .font(.footnote)
                } else if business == nil && (offer.after != nil || request != nil) {
                    Text("Only the goal and this question are sent to AI. Include any details Ken needs again. The question is saved with the draft.")
                        .font(.footnote)
                } else if business == nil {
                    Text("Ken sends only the displayed goal for one Managed AI plan. Review it before use.")
                }
                HStack {
                    Text("Drafts left for this goal")
                    Text(verbatim: String(slots))
                    Spacer()
                    Text(verbatim: "\(composedQuestion.utf16.count)/600").foregroundStyle(composedQuestion.utf16.count > 600 ? Color.red : Color.secondary)
                }.font(.caption)
            } else if offer.memoryRevision != nil {
                memoryNotice
            } else if business == nil {
                Text("Ken sends only the displayed goal for one Managed AI plan. Review it before use.")
            }
            LabeledContent {
                Text(verbatim: usageAmount(offer.available, locale: locale))
            } label: { Text("Available for AI", tableName: "StartupBotMobile") }
            PlanWindowRows(windows: offer.windows)
            Picker("Model", selection: Binding(get: { manualModel }, set: { model in
                if model != manualModel {
                    invalidateConfirmation()
                    includeBusiness = false
                    includePrevious = false
                    includeOutcome = false
                }
                manualModel = model
            })) {
                if automatic != nil {
                    Text("Automatic").tag(String?.none)
                    Text(verbatim: "—").tag(Optional(""))
                } else {
                    Text(verbatim: "—").tag(manualModel == nil ? String?.none : Optional(""))
                }
                ForEach(offer.models, id: \.self) { Text(verbatim: $0).tag(Optional($0)) }
            }.accessibilityIdentifier("ken-model")
            if manualModel == nil, let automatic {
                Text(verbatim: automatic).font(.caption).accessibilityIdentifier("ken-automatic-model")
            }
            Button {
                editingQuestion = false
                confirmedQuestion = request
                confirmedMemoryRevision = offer.memoryRevision
                confirmedContext = contextFrom
                confirmedBusiness = business
                confirmedOutcome = sharedOutcome
                confirmedLimit = ceiling
                confirmedModel = selected
                confirming = true
            } label: {
                HStack {
                    if request != nil || offer.after != nil { Text("Ask Ken") }
                    else { Text("Ask Ken for a plan") }
                    if !selected.isEmpty { Text(verbatim: "≤ " + usageAmount(ceiling, locale: locale)) }
                }
            }
            .accessibilityIdentifier("ken-plan")
            .disabled(!ready || selected.isEmpty || ceiling <= 0 || offer.available < ceiling)
            .alert("Use plan allowance?", isPresented: $confirming) {
                Button("Approve one call") {
                    if ready && confirmedMemoryRevision == offer.memoryRevision &&
                        confirmedQuestion == request && confirmedContext == contextFrom && confirmedModel == selected &&
                        confirmedBusiness == business && confirmedOutcome == sharedOutcome && confirmedLimit == ceiling && ceiling > 0 && offer.available >= ceiling {
                        approve(confirmedModel, confirmedQuestion, confirmedContext, confirmedOutcome != nil, confirmedBusiness != nil)
                    }
                }
                Button("Cancel", role: .cancel) { invalidateConfirmation() }
            } message: {
                Text(verbatim: confirmationText)
            }
        } header: { Text(verbatim: "Ken · Managed AI") }
        .onChange(of: offer.memoryRevision) { _, _ in invalidateConfirmation() }
        .onChange(of: [String(revision), offer.period]) { _, _ in
            invalidateConfirmation()
            includePrevious = false
            includeOutcome = false
            includeBusiness = false
            if let current = manualModel, !offer.models.contains(current) { manualModel = "" }
        }
        .onAppear {
            guard !restoredModel else { return }
            restoredModel = true
            if manualModel == nil, let previousModel = previous?.model {
                manualModel = offer.models.contains(previousModel) ? previousModel : ""
            }
        }
    }

    private func invalidateConfirmation() {
        confirming = false
        confirmedBusiness = nil
        confirmedOutcome = nil
        confirmedContext = nil
        confirmedMemoryRevision = nil
        confirmedQuestion = nil
        confirmedLimit = 0
        confirmedModel = ""
    }

    private var memoryNotice: some View {
        Label { Text(verbatim: memoryDisclosure) } icon: { Image(systemName: "books.vertical") }
            .font(.footnote)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text(verbatim: memoryDisclosure))
            .accessibilityAddTraits(.isStaticText)
            .accessibilityIdentifier("ken-memory-notice")
    }
}

struct WorkspaceSwitchButton<Content: View>: View {
    @EnvironmentObject private var session: Session
    @Environment(\.scenePhase) private var phase
    @Environment(\.hasHomeDraft) private var hasHomeDraft
    @State private var pending: Request?
    let saved: Connection
    let revision: UUID
    var beforeSwitch: () -> Void = {}
    @ViewBuilder let label: () -> Content

    private struct Request {
        let saved: Connection
        let revision: UUID
    }

    private func current(_ request: Request) -> Bool {
        phase == .active && request.revision == session.clientRevision &&
            request.saved == saved && session.connections.contains(request.saved) &&
            session.connection?.id != request.saved.id
    }

    private func switchWorkspace(_ request: Request) {
        guard current(request) else { return }
        beforeSwitch()
        session.switchComputer(to: request.saved.id)
    }

    var body: some View {
        Button {
            let request = Request(saved: saved, revision: revision)
            guard current(request) else { return }
            if hasHomeDraft { pending = request }
            else { switchWorkspace(request) }
        } label: { label() }
        .alert(Text("Discard unsaved changes?", tableName: "StartupBotMobile"),
               isPresented: Binding(get: { pending != nil }, set: { if !$0 { pending = nil } }),
               presenting: pending) { request in
            Button(role: .destructive) { switchWorkspace(request) } label: {
                Text("Discard changes", tableName: "StartupBotMobile")
            }
            Button("Cancel", role: .cancel) {}
        }
    }
}

struct AgentWorkspaceDirectory: View {
    @EnvironmentObject private var session: Session
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    @State private var filter = ""
    let revision: UUID
    let open: (Chat) -> Void

    private var current: Bool { phase == .active && revision == session.clientRevision }

    static func available(in state: CompanionState, connectionCount: Int) -> Bool {
        connectionCount > 1 || !state.sidebarSections.isEmpty || state.bots.contains { bot in
            bot.hidden != true && bot.projects?.isEmpty == false && bot.threadGroups().contains { $0.project != nil }
        }
    }

    private func matches(_ value: String) -> Bool {
        filter.isEmpty || value.localizedCaseInsensitiveContains(filter)
    }

    var body: some View {
        NavigationStack {
            List {
                if current {
                    if session.connections.count > 1 {
                        Section {
                            ForEach(session.connections.filter { matches(AgentDirectory.workspaceName($0, among: session.connections)) }) { saved in
                                let selected = saved.id == session.connection?.id
                                WorkspaceSwitchButton(saved: saved, revision: revision, beforeSwitch: { dismiss() }) {
                                    Label { Text(verbatim: AgentDirectory.workspaceName(saved, among: session.connections)) } icon: {
                                        Image(systemName: selected ? "checkmark" : "arrow.left.arrow.right")
                                    }
                                }
                                .disabled(selected)
                            }
                        }
                    }
                    let labels = AgentDirectory.displayNames(session.state.bots)
                    let rooms = session.state.sidebarSections.flatMap(\.channels)
                    let roomLabels = AgentDirectory.qualifiers(rooms.map { ($0.id, $0.name, nil) })
                    departments(labels, roomLabels: roomLabels)
                    projects(labels)
                    if !filter.isEmpty && !hasMatches(labels, roomLabels: roomLabels) {
                        ContentUnavailableView.search(text: filter)
                    }
                }
            }
            .navigationTitle("Workspace")
            .navigationBarTitleDisplayMode(.inline)
            .searchable(text: $filter, placement: .navigationBarDrawer(displayMode: .always))
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark") { dismiss() }.labelStyle(.iconOnly)
                }
            }
        }
    }

    private func roomName(_ room: Room, _ labels: [String: String]) -> String {
        [room.name, labels[room.id]].compactMap { $0 }.joined(separator: " · ")
    }

    private func hasMatches(_ labels: [String: String], roomLabels: [String: String]) -> Bool {
        if session.connections.count > 1 && session.connections.contains(where: {
            matches(AgentDirectory.workspaceName($0, among: session.connections))
        }) { return true }
        if session.state.sidebarSections.contains(where: { section in
            matches(section.name) || (section.chiefs + section.bots).contains { matches(labels[$0.id] ?? $0.name) }
                || section.channels.contains { matches(roomName($0, roomLabels)) }
        }) { return true }
        return session.state.bots.contains { bot in
            bot.hidden != true && bot.projects?.isEmpty == false &&
                bot.localizedThreadGroups(matching: matches(labels[bot.id] ?? bot.name) ? "" : filter).contains { $0.project != nil }
        }
    }

    private func departments(_ labels: [String: String], roomLabels: [String: String]) -> some View {
        Section {
            ForEach(session.state.sidebarSections) { section in
                let members = section.chiefs + section.bots
                let full = matches(section.name)
                let bots = members.filter { full || matches(labels[$0.id] ?? $0.name) }
                let rooms = section.channels.filter { full || matches(roomName($0, roomLabels)) }
                if !bots.isEmpty || !rooms.isEmpty {
                    DisclosureGroup {
                        ForEach(bots) { bot in
                            Button {
                                guard current, let latest = session.state.bot(bot.id), latest.hidden != true else { return }
                                open(.bot(latest))
                            } label: {
                                VStack(alignment: .leading) {
                                    Text(verbatim: labels[bot.id] ?? bot.name)
                                    if !bot.title.isEmpty {
                                        Text(verbatim: bot.title).font(CompanionType.detail).foregroundStyle(.secondary)
                                    }
                                }
                            }
                        }
                        ForEach(rooms) { room in
                            Button {
                                guard current, let latest = session.state.sidebarSections.first(where: { $0.id == section.id })?
                                    .channels.first(where: { $0.id == room.id }) else { return }
                                open(.room(latest))
                            } label: { Text(verbatim: roomName(room, roomLabels)) }
                        }
                    } label: {
                        HStack {
                            Label { Text(verbatim: section.name) } icon: { Image(systemName: "person.3") }
                            Spacer()
                            Text(members.count + section.channels.count, format: .number).monospacedDigit().foregroundStyle(.secondary)
                        }
                    }
                }
            }
        }
    }

    private func projects(_ labels: [String: String]) -> some View {
        Section {
            ForEach(session.state.bots.filter { $0.hidden != true && $0.projects?.isEmpty == false }) { bot in
                ForEach(bot.localizedThreadGroups(matching: matches(labels[bot.id] ?? bot.name) ? "" : filter)) { group in
                    if let project = group.project {
                        DisclosureGroup {
                            ForEach(group.tasks, id: \.threadId) { task in
                                Button {
                                    guard current, let latest = session.state.bot(bot.id), latest.hidden != true,
                                          latest.tasks?.contains(where: { $0.threadId == task.threadId && $0.projectId == project.id }) == true,
                                          let target = latest.projected(forThread: task.threadId) else { return }
                                    open(.bot(target))
                                } label: { Text(verbatim: task.displayTitle(untitled: String(localized: "Untitled thread"))) }
                                .accessibilityIdentifier("directory-thread." + task.threadId)
                            }
                        } label: {
                            Label {
                                VStack(alignment: .leading) {
                                    Text(verbatim: project.name)
                                    Text(verbatim: labels[bot.id] ?? bot.name).font(CompanionType.detail).foregroundStyle(.secondary)
                                }
                            } icon: { Image(systemName: "folder") }
                        }

                    }
                }
            }
        }
    }

}
