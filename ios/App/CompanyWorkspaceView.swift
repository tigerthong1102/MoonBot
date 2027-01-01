import CompanionCore
import SwiftUI

extension Session {
    var homeCompanyIdentity: AccountWorkspaceIdentity? {
        state.planOnly ? nil : accountWorkspaceIdentity
    }

    var homeCompanyScope: AccountWorkspaceScope? {
        state.planOnly ? nil : accountWorkspaceScope
    }

    func companyWorkspaceRequest<T>(in scope: AccountWorkspaceScope,
                                    whilePresented: @escaping @MainActor @Sendable () -> Bool,
                                    operation: (CompanionClient, @Sendable () async throws -> Void) async throws -> T) async throws -> T {
        let current: @MainActor @Sendable () -> Bool = {
            !Task.isCancelled && self.homeCompanyScope == scope && whilePresented()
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

    func verifiedCompanyAccount(in scope: AccountWorkspaceScope,
                                whilePresented: @escaping @MainActor @Sendable () -> Bool = { true }) async throws -> String? {
        let since = Calendar.current.startOfDay(for: Date()).timeIntervalSince1970
        async let activity = companyWorkspaceRequest(in: scope, whilePresented: whilePresented) {
            try await $0.mobileToday(since: Int64(since * 1000), beforeDispatch: $1)
        }
        async let schedules = companyWorkspaceRequest(in: scope, whilePresented: whilePresented) {
            try await $0.mobileReminders(beforeDispatch: $1)
        }
        let (today, reminders) = try await (activity, schedules)
        guard !Task.isCancelled, scope == homeCompanyScope, whilePresented() else { throw CancellationError() }
        guard let account = today.opcAccount else { return nil }
        guard !account.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              account == reminders.account else { throw URLError(.cannotParseResponse) }
        return account
    }
}

struct CompanyWorkspaceView: View {
    let identity: AccountWorkspaceIdentity
    @EnvironmentObject private var session: Session
    @EnvironmentObject private var home: ProviderHome
    @Environment(\.dismiss) private var dismiss
    @State private var draft = CompanyCreationDraft()
    @State private var editorID = UUID()

    var body: some View {
        workspace
            .modifier(PairingLinkConfirmation(editorID: editorID))
            .onChange(of: draft.needsDiscardConfirmation, initial: true) { _, dirty in
                home.setEditorDirty(dirty, editorID: editorID)
            }
            .onDisappear { home.setEditorDirty(false, editorID: editorID) }
    }

    @ViewBuilder private var workspace: some View {
        if let scope = session.homeCompanyScope, scope.identity == identity {
            LiveCompanyWorkspace(scope: scope, draft: $draft).id(scope)
        } else {
            NavigationStack {
                Text("Not connected").foregroundStyle(.secondary)
                    .navigationTitle("Business profiles")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .confirmationAction) { SheetDoneButton { dismiss() } }
                    }
            }
        }
    }
}

private struct LiveCompanyWorkspace: View {
    @EnvironmentObject private var session: Session
    @Environment(\.scenePhase) private var phase
    @Environment(\.locale) private var locale
    @Environment(\.dismiss) private var dismiss
    let scope: AccountWorkspaceScope
    @State private var account: String?
    @State private var unavailable = false
    @State private var reviewOnly = true
    @State private var index: CompanyIndex?
    @State private var companyQuery = ""
    @State private var selection: AgentDirectory.NamedRow<CompanyIndex.Entry>?
    @State private var record: CompanyRecord?
    @Binding var draft: CompanyCreationDraft
    private var setup: CompanySetup { draft.setup }
    @State private var editing = false
    @State private var preview = false
    @State private var failed = false
    @State private var kenLimited = false
    @State private var kenTooLong = false
    @State private var ticket = UUID()
    @State private var operation: Task<Void, Never>?
    @State private var preparedID: String?

    private var busy: Bool { operation != nil }

    private var current: Bool {
        scope == session.homeCompanyScope
    }

    var body: some View {
        NavigationStack {
            ScrollViewReader { reader in
                Form {
                    if current, phase == .active {
                        if unavailable {
                            Text("Business profiles aren’t available for this account.")
                        } else if failed {
                            if account == nil { Text("Couldn't load") }
                            else { Text("Could not confirm the change. Review the current list before trying again.") }
                            Button("Refresh") { run(nil) }
                        } else if editing, let index {
                            companySetup(index)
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
                    if editing {
                        SheetBackButton {
                            if preview { preview = false }
                            else { editing = false; draft.resumeEditing = false }
                        }.disabled(busy)
                    } else if record != nil {
                        SheetBackButton { run(nil) }.disabled(busy)
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    SheetDoneButton { close() }.disabled(busy && account != nil)
                }
            }
        }
        .alert("Ken is temporarily unavailable. Check your allowance or try again later.", isPresented: $kenLimited) {
            Button("OK", role: .cancel) { }
        }
        .alert("Shorten your question or remove an attachment.", isPresented: $kenTooLong) {
            Button("OK", role: .cancel) { }
        }
        .interactiveDismissDisabled(busy && account != nil)
        .onChange(of: phase, initial: true) { _, value in
            if value == .active {
                if current && !editing && !failed && !unavailable { run(nil) }
            } else {
                kenLimited = false
                kenTooLong = false
                if busy { failed = true; editing = false; preview = false }
                cancelRequest()
                selection = nil
                record = nil
                if !editing { index = nil }
            }
        }
        .onDisappear { cancelRequest() }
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
        if index.reviewOnly == true {
            Text("Ken is temporarily unavailable. Check your allowance or try again later.")
        } else {
            Button {
                draft.begin(in: locale)
                editing = true
            } label: {
                Label("Create", systemImage: "plus")
            }
            .accessibilityIdentifier("company-create")
        }
        if rows.isEmpty && !companyQuery.isEmpty {
            ContentUnavailableView.search(text: companyQuery)
        } else if index.companies.isEmpty {
            Text("Nothing to show yet").foregroundStyle(.secondary)
        }
        ForEach(rows) { row in
            Button {
                selection = row
                run(.visit(row.id))
            } label: {
                Text(verbatim: row.title)
            }
        }
    }

    @ViewBuilder private func companySetup(_ index: CompanyIndex) -> some View {
        Text("Only save information you may store on this pilot server.")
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
            Button("Save") {
                draft.resumeEditing = false
                run(.create(setup, version: index.version, language: draft.language.companyCode))
            }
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

    @ViewBuilder private func company(_ value: CompanyRecord) -> some View {
        Section {
            if let selection, selection.id == value.id, selection.item.name == value.name {
                Text(verbatim: selection.title).font(CompanionType.content.weight(.semibold))
            } else {
                Text(verbatim: value.name).font(CompanionType.content.weight(.semibold))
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
            if !value.revoked, let usage = value.earlierUsage {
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
            if value.revoked || value.stale { Text("Check the source in the web app before continuing.") }
            if !value.revoked {
                if !value.paused && value.hasRemaining == true { Text("Pausing cancels the remaining plan.").foregroundStyle(.secondary) }
                Button(value.paused ? "Resume" : "Pause") { run(.pause(value, paused: !value.paused)) }
                Button("Refresh") { run(.visit(value.id)) }
            }
        }
        if !value.revoked {
            CompanyCompetitors(company: value, readOnly: value.paused || reviewOnly) { run($0) }
                .id(value.id)
            if let offer = value.ken, !value.tasks.contains(where: { $0.ken == true }), !value.stale, !value.paused {
                KenPlanSection(offer: offer, revision: value.revision, goal: value.goal, company: value) { model, question, contextFrom, includeOutcome, sendType in
                    run(.kenPlan(value, model: model, question: question, contextFrom: contextFrom, includeOutcome: includeOutcome, includeBusinessType: sendType))
                }
                    .id([value.id, offer.period, String(value.revision)])
            }
            Section {
                Text("Internal drafts only. No paid AI or sending.")
                ForEach(value.available, id: \.self) { kind in
                    Button(title(kind)) { run(.draft(value, kind: kind)) }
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
                    } else if value.kenReportFor == draft.id, draft.status == "accepted" {
                        KenResultEditor { run(.kenOutcome(value, task: draft.id, text: $0)) }
                    }
                } header: {
                    if draft.ken == true { Text(verbatim: "Ken · " + (draft.model ?? "")) }
                    else { Text(title(draft.kind)) }
                }
                if draft.ken == true, !value.paused, !value.stale, let offer = value.kenNext, offer.after == draft.id {
                    KenPlanSection(offer: offer, revision: value.revision, goal: value.goal, company: value, previous: draft) { model, question, contextFrom, includeOutcome, sendType in
                        run(.kenPlan(value, model: model, question: question, contextFrom: contextFrom, includeOutcome: includeOutcome, includeBusinessType: sendType))
                    }
                    .id([value.id, offer.period, draft.id])
                }
            }
        }
    }

    private func title(_ kind: String) -> LocalizedStringKey {
        switch kind {
        case "brief": return "Daily brief"
        case "sales": return "Sales reply"
        case "marketing": return "Campaign"
        case "cash": return "Cash reconciliation"
        case "week": return "First week"
        default: return "—"
        }
    }

    private func cancelRequest() {
        ticket = UUID()
        operation?.cancel()
        operation = nil
    }

    private func close() {
        cancelRequest()
        dismiss()
    }

    private func run(_ action: CompanyAction?) {
        guard current, phase == .active, !busy else { return }
        let request = UUID()
        ticket = request
        failed = false
        let presented: @MainActor @Sendable () -> Bool = { ticket == request && phase == .active }
        operation = Task { @MainActor in
            defer { if ticket == request { operation = nil } }
            do {
                guard presented(), current else { return }
                if let action {
                    guard let account else { throw CancellationError() }
                    let next = try await session.companyWorkspaceRequest(in: scope, whilePresented: presented) {
                        try await $0.company(account: account, action: action, beforeDispatch: $1)
                    }
                    guard presented(), current else { return }
                    if case .create = action {
                        draft = CompanyCreationDraft()
                    }
                    record = next
                    if case .kenPlan = action { preparedID = next.tasks.first(where: { $0.ken == true })?.id }
                    if case let .draft(_, kind) = action {
                        preparedID = next.tasks.first(where: { $0.kind == kind })?.id
                    }
                    index = nil
                } else {
                    let owner: String
                    if let account { owner = account }
                    else if let verified = try await session.verifiedCompanyAccount(in: scope, whilePresented: presented) {
                        owner = verified
                    } else {
                        if presented(), current { draft = CompanyCreationDraft(); unavailable = true }
                        return
                    }
                    guard presented(), current else { return }
                    let next = try await session.companyWorkspaceRequest(in: scope, whilePresented: presented) {
                        try await $0.companies(account: owner, beforeDispatch: $1)
                    }
                    guard presented(), current else { return }
                    account = owner
                    reviewOnly = next.reviewOnly == true
                    draft.bind(to: scope, owner: owner, canCreate: !reviewOnly)
                    index = next
                    selection = nil
                    record = nil
                    editing = draft.resumeEditing
                    preview = false
                    return
                }
            } catch {
                guard presented(), current else { return }
                if case .kenPlan = action, case APIError.status(code: 409, message: "invalid_work") = error {
                    kenTooLong = true
                    return
                }
                if case .kenPlan = action, case APIError.status(code: 429, message: _) = error {
                    kenLimited = true
                    return
                }
                selection = nil
                record = nil
                index = nil
                failed = true
            }
            editing = false
            preview = false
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
    @FocusState private var editingQuestion: Bool
    @State private var question = ""
    @State private var confirmedQuestion: String?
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
                if contextFrom != nil {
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
            } else if business == nil {
                Text("Ken sends only the displayed goal for one Managed AI plan. Review it before use.")
            }
            LabeledContent {
                Text(verbatim: usageAmount(offer.available, locale: locale))
            } label: { Text("Available for AI", tableName: "StartupBotMobile") }
            PlanWindowRows(windows: offer.windows)
            Picker("Model", selection: Binding(get: { manualModel }, set: { model in
                if model != manualModel {
                    confirming = false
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
            .confirmationDialog("Use plan allowance?", isPresented: $confirming, titleVisibility: .visible) {
                Button("Approve one call") {
                    if ready && confirmedQuestion == request && confirmedContext == contextFrom && confirmedModel == selected &&
                        confirmedBusiness == business && confirmedOutcome == sharedOutcome && confirmedLimit == ceiling && ceiling > 0 && offer.available >= ceiling {
                        approve(confirmedModel, confirmedQuestion, confirmedContext, confirmedOutcome != nil, confirmedBusiness != nil)
                    }
                }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text(verbatim: confirmationText)
            }
        } header: { Text(verbatim: "Ken · Managed AI") }
        .onChange(of: revision) { _, _ in
            confirming = false
            includePrevious = false
            includeOutcome = false
            includeBusiness = false
            confirmedBusiness = nil
            confirmedOutcome = nil
            confirmedContext = nil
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
