import CompanionCore
import SwiftUI

func usageAmount(_ micros: Int64, locale: Locale) -> String {
    let amount = Decimal(micros) / 1_000_000
    return "USD " + amount.formatted(.number.locale(locale).precision(.fractionLength(0...6)))
}

struct AccountUsageView: View {
    @EnvironmentObject private var session: Session
    let connectionID: String
    var fromChat = false
    var activated: MobilePlusEntry? = nil
    var plusUnavailable = false

    var body: some View {
        Group {
            if session.isMobileAccount && session.connection?.id == connectionID && session.status != .unauthorized {
                UsageSnapshot(connectionID: connectionID, revision: session.clientRevision, fromChat: fromChat,
                              activated: activated, plusUnavailable: plusUnavailable,
                              editorOwner: session.accountWorkspaceIdentity)
                    .id(session.accountWorkspaceIdentity)
            } else {
                Text("Balance and usage are unavailable. Try refreshing.", tableName: "StartupBotMobile")
            }
        }
        .navigationTitle(fromChat ? Text("Chat") : Text("Usage and limits", tableName: "StartupBotMobile"))
        .navigationBarTitleDisplayMode(.inline)
    }
}

struct ScopedAccountUsage {
    struct ConversationID: Hashable {
        let account: String
        let historyGeneration: Int
        let period: String
    }

    let usage: CompanionClient.AccountUsage
    let historyGeneration: Int

    struct Sections {
        let pilotBalance: Bool
        let personalKey: Bool
        let needsPlanStatus: Bool
    }

    func sections(planOnly: Bool) -> Sections {
        Sections(pilotBalance: !planOnly && (usage.commercial == nil || usage.available != 0 || usage.expires != nil),
                 personalKey: !planOnly,
                 needsPlanStatus: planOnly && usage.commercial == nil && usage.breakdown?.isEmpty == true &&
                     usage.openaiPending?.isEmpty != false)
    }

    var conversationID: ConversationID? {
        usage.commercial.map {
            ConversationID(account: usage.account, historyGeneration: historyGeneration, period: $0.period)
        }
    }
}

@MainActor
final class PlanVerification: ObservableObject {
    @Published private(set) var snapshot: ScopedAccountUsage?
    @Published private(set) var permit: UUID?
    private var pendingPoll: UUID?
    private(set) var editor = PlanDraftWork()

    var confirmedPlan: Bool {
        guard let name = editor.chosenPlan else { return false }
        guard let plan = snapshot?.usage.commercial else { return false }
        return plan.active && plan.name == name
    }

    func choosePlan(_ name: String, for conversation: ScopedAccountUsage.ConversationID?, permit: UUID?) {
        guard permits(permit), let conversation, conversation == snapshot?.conversationID,
              let plan = snapshot?.usage.commercial, plan.active, plan.name == name,
              !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        editor.chosenPlan = name
    }

    func discardDraft(_ draft: PlanDraftWork, permit: UUID?) {
        guard permits(permit), draft === editor, draft.request == nil, !draft.archiveBusy, draft.team == nil else { return }
        draft.startNewThread()
    }

    func beginPoll() -> UUID {
        let token = UUID()
        pendingPoll = token
        return token
    }

    @discardableResult
    func finishPoll(_ token: UUID, with result: Result<ScopedAccountUsage, Error>) -> Bool {
        guard pendingPoll == token else { return false }
        switch result {
        case .success(let value):
            accept(value)
            return true
        case .failure(let error):
            invalidate(clear: (error as? APIError)?.isUnauthorized == true)
            return false
        }
    }

    func accept(_ value: ScopedAccountUsage) {
        pendingPoll = nil
        if snapshot?.conversationID != value.conversationID { editor = PlanDraftWork() }
        if permit == nil || snapshot?.conversationID != value.conversationID { permit = UUID() }
        snapshot = value
    }

    func invalidate(clear: Bool = false) {
        pendingPoll = nil
        permit = nil
        if clear {
            editor = PlanDraftWork()
            snapshot = nil
        }
    }

    func permits(_ approval: UUID?) -> Bool { approval != nil && approval == permit }

    func stopPermit(for conversation: ScopedAccountUsage.ConversationID?) -> UUID? {
        guard let conversation, conversation == snapshot?.conversationID else { return nil }
        return permit
    }

    func rejectUnauthorized(_ error: Error, approval: UUID?) {
        if permits(approval), (error as? APIError)?.isUnauthorized == true { invalidate(clear: true) }
    }

    func check(_ approval: UUID?, read: () async throws -> CompanionClient.MobileHistoryScope) async throws -> Int {
        guard permits(approval), let id = snapshot?.conversationID else { throw CancellationError() }
        let scope: CompanionClient.MobileHistoryScope
        do {
            scope = try await read()
        } catch {
            if permits(approval) { invalidate(clear: (error as? APIError)?.isUnauthorized == true) }
            throw error
        }
        try Task.checkCancellation()
        guard permits(approval) else { throw CancellationError() }
        guard scope.account == id.account, scope.historyGeneration == id.historyGeneration else {
            invalidate(clear: true)
            throw CancellationError()
        }
        return id.historyGeneration
    }
}

extension Session {
    func accountUsage(connectionID: String, revision: UUID) async throws -> ScopedAccountUsage {
        guard let owner = accountWorkspaceIdentity, owner.connectionID == connectionID,
              owner.clientRevision == revision else { throw CancellationError() }
        let scope = try await readQuota(connectionID: connectionID) { try await $0.mobileHistoryScope() }
        guard accountWorkspaceIdentity == owner, scope.historyGeneration >= 0 else { throw CancellationError() }
        let result = try await readQuota(connectionID: connectionID) { try await $0.accountUsage(scope.account) }
        guard accountWorkspaceIdentity == owner else { throw CancellationError() }
        if result.commercial != nil {
            let current = try await readQuota(connectionID: connectionID) { try await $0.mobileHistoryScope() }
            guard accountWorkspaceIdentity == owner, current.account == scope.account,
                  current.historyGeneration == scope.historyGeneration else { throw CancellationError() }
        }
        return ScopedAccountUsage(usage: result, historyGeneration: scope.historyGeneration)
    }

    func accountQuota(connectionID: String, revision: UUID) async throws -> EngineQuota {
        guard let scope = accountWorkspaceScope, scope.identity.connectionID == connectionID,
              scope.identity.clientRevision == revision else { throw CancellationError() }
        let history = try await readQuota(connectionID: connectionID) { try await $0.mobileHistoryScope() }
        guard scope == accountWorkspaceScope, history.historyGeneration >= 0 else { throw CancellationError() }
        return try await readQuota(connectionID: connectionID) {
            try await $0.engineQuota(account: history.account, refresh: false)
        }
    }

    func requirePlanPermission(requiresAI: Bool) throws {
        if requiresAI && !allowsAI { throw CancellationError() }
    }

    func verifiedPlanRequest<T>(connectionID: String, revision: UUID, verification: PlanVerification, permit: UUID?,
                                requiresAI: Bool, beforeDispatch: @escaping @MainActor () throws -> Void = {},
                                operation: (CompanionClient, Int, @Sendable () async throws -> Void) async throws -> T) async throws -> T {
        do {
            return try await mobileAccountRequest(connectionID: connectionID) { client in
                guard revision == clientRevision else { throw CancellationError() }
                try requirePlanPermission(requiresAI: requiresAI)
                let generation = try await verification.check(permit, read: client.mobileHistoryScope)
                try requirePlanPermission(requiresAI: requiresAI)
                return try await operation(client, generation) {
                    try await MainActor.run {
                        try Task.checkCancellation()
                        guard revision == self.clientRevision, self.connection?.id == connectionID,
                              self.isMobileAccount, self.status != .unauthorized, verification.permits(permit),
                              UIApplication.shared.applicationState == .active else { throw CancellationError() }
                        try self.requirePlanPermission(requiresAI: requiresAI)
                        try beforeDispatch()
                    }
                }
            }
        } catch {
            verification.rejectUnauthorized(error, approval: permit)
            throw error
        }
    }
}

struct PaidBalanceLookup {
    let scope: AccountWorkspaceScope
    let result: MobilePlusAvailability

    func expiration(in current: AccountWorkspaceScope?) -> Date? {
        guard scope == current, case .active(let entry) = result, entry.scope == current else { return nil }
        return entry.plan.ends
    }

    func plan(in current: AccountWorkspaceScope?, at now: Date = .now) -> MobilePlusPlan? {
        guard let end = expiration(in: current), end > now, case .active(let entry) = result else { return nil }
        return entry.plan
    }

    @MainActor
    static func waitForExpiry(_ end: Date, now: () -> Date = { .now },
                              sleep: (Duration) async throws -> Void = { try await Task.sleep(for: $0) }) async throws {
        while true {
            try Task.checkCancellation()
            let remaining = end.timeIntervalSince(now())
            guard remaining > 0 else { return }
            try await sleep(.seconds(min(86_400, max(0.001, remaining))))
        }
    }

    func unavailable(in current: AccountWorkspaceScope?) -> Bool {
        guard scope == current, case .unavailable = result else { return false }
        return true
    }

    func inactive(in current: AccountWorkspaceScope?) -> Bool {
        guard scope == current, case .inactive = result else { return false }
        return true
    }
}

private struct UsageSnapshot: View {
    @Environment(\.scenePhase) private var phase
    @StateObject private var verification = PlanVerification()
    private var verified: Bool { verification.permit != nil }
    @EnvironmentObject private var session: Session
    @Environment(\.locale) private var locale
    let connectionID: String
    let revision: UUID
    let fromChat: Bool
    let activated: MobilePlusEntry?
    let plusUnavailable: Bool
    let editorOwner: AccountWorkspaceIdentity?
    @State private var loading = true
    @State private var refresh = UUID()
    @State private var loaded: UUID?
    @State private var lookup: PaidBalanceLookup?
    @State private var quota: (poll: PlusPoll, report: EngineQuota?)?
    private var quotaPoll: PlusPoll? {
        guard !session.state.planOnly, let scope = plusScope,
              EngineQuota.settingsSelections(session.state.bots) != nil else { return nil }
        return PlusPoll(scope: scope, refresh: refresh)
    }
    private var plusScope: AccountWorkspaceScope? {
        guard phase == .active, !fromChat, let scope = session.accountWorkspaceScope,
              scope.identity.connectionID == connectionID, scope.identity.clientRevision == revision else { return nil }
        return scope
    }

    var body: some View {
        if let activated, !verification.editor.hasWork, !verification.confirmedPlan {
            MobilePlusChat(entry: activated)
        } else {
            usage
        }
    }

    private var isPlanGateway: Bool {
        guard let connection = session.connection, connection.id == connectionID else { return false }
        return AIPlanLink.matchesGateway(connection, origin: MobileChatButton.connection?.activeEndpoint?.url)
    }

    private var usage: some View {
        let currentPlus = lookup?.plan(in: plusScope)
        let expiration = lookup?.expiration(in: plusScope)
        let hidden = phase != .active || (!verified && currentPlus == nil && quotaPoll == nil)
        let retry = Button {
            guard !loading else { return }
            if lookup?.inactive(in: plusScope) == true { lookup = nil }
            loading = true
            refresh = UUID()
        } label: { Text("Refresh balance and usage", tableName: "StartupBotMobile") }
        return List {
            if let currentPlus {
                MobilePlusBalance(plan: currentPlus)
            } else if plusUnavailable || lookup?.unavailable(in: plusScope) == true {
                Section {
                    Text("Data unavailable", tableName: "StartupBotMobile")
                } header: { Text(verbatim: "Startup AI Plan") }
            }
            if let snapshot = verification.snapshot, verified || (fromChat && currentPlus == nil) {
                let usage = snapshot.usage
                if fromChat {
                    if let plan = usage.commercial {
                        @Bindable var editor = verification.editor
                        if plusUnavailable && !verification.confirmedPlan && !editor.hasWork {
                            if verified, plan.active, !plan.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                                let permit = verification.permit
                                Button {
                                    verification.choosePlan(plan.name, for: snapshot.conversationID, permit: permit)
                                } label: {
                                    HStack {
                                        Label("Chat", systemImage: "bubble.left")
                                        Spacer()
                                        Text(verbatim: plan.name)
                                        Image(systemName: "chevron.right").accessibilityHidden(true)
                                    }
                                }
                            } else {
                                retry.disabled(loading)
                            }
                        } else {
                            PlanDraft(connectionID: connectionID, revision: revision, account: usage.account, plan: plan,
                                      loaded: loaded, verification: verification, permit: verification.permit, retry: retry,
                                      selected: $editor.selected, message: $editor.message, reply: $editor.reply,
                                      unconfirmed: $editor.unconfirmed, prior: $editor.prior, team: $editor.team,
                                      request: $editor.request, archiveBusy: $editor.archiveBusy)
                                .id(snapshot.conversationID)
                        }
                    } else {
                        Text("Balance and usage are unavailable. Try refreshing.", tableName: "StartupBotMobile")
                    }
                } else {
                    let sections = snapshot.sections(planOnly: session.state.planOnly)
                    if let plan = usage.commercial {
                        Section {
                            PlanBalance(current: plan)
                            PlanBreakdown(current: plan)
                        } header: { Text(verbatim: plan.name) }
                    } else if sections.needsPlanStatus, currentPlus == nil, !plusUnavailable,
                              lookup?.unavailable(in: plusScope) != true {
                        if lookup?.inactive(in: plusScope) == true {
                            Text("No active plan", tableName: "StartupBotMobile")
                        } else if plusScope != nil {
                            ProgressView { Text("Loading balance and usage", tableName: "StartupBotMobile") }
                        } else {
                            Text("Data unavailable", tableName: "StartupBotMobile")
                        }
                    }
                    if sections.pilotBalance {
                        Section {
                            LabeledContent {
                                Text(verbatim: usageAmount(usage.available, locale: locale))
                            } label: { Text("Available for AI", tableName: "StartupBotMobile") }
                            if let expires = usage.expires {
                                LabeledContent {
                                    Text(Date(timeIntervalSince1970: Double(expires) / 1000), format: .dateTime.year().month().day().hour().minute().timeZone())
                                } label: { Text("Next credit expires", tableName: "StartupBotMobile") }
                            }
                        } header: {
                            Text(verbatim: usage.commercial == nil && !isPlanGateway ? "StartupBot" : "StartupBot · Pilot")
                        }
                    }
                }
            } else if loading {
                ProgressView { Text("Loading balance and usage", tableName: "StartupBotMobile") }
            } else {
                Text("Balance and usage are unavailable. Try refreshing.", tableName: "StartupBotMobile")
            }
            if let poll = quotaPoll {
                let loaded = quota?.poll == poll
                MobileQuotaSection(report: loaded ? quota?.report : nil, checking: !loaded)
            }
            if !fromChat, verified, let snapshot = verification.snapshot {
                let usage = snapshot.usage
                AccountModelUsage(usage: usage)
                if snapshot.sections(planOnly: session.state.planOnly).personalKey {
                    Section {
                        if usage.breakdown?.contains(where: { $0.source == .openrouter }) != true {
                            LabeledContent {
                                Text(verbatim: usageAmount(usage.byokTodayUTC.settled, locale: locale))
                            } label: { Text("Settled usage", tableName: "StartupBotMobile") }
                        }
                        LabeledContent {
                            Text(verbatim: usageAmount(usage.byokTodayUTC.pending, locale: locale))
                        } label: { Text("Pending reservation", tableName: "StartupBotMobile") }
                    } header: {
                        HStack {
                            Text(verbatim: "OpenRouter")
                            Text("Your own API key today (UTC)", tableName: "StartupBotMobile")
                        }.textCase(nil)
                    }
                    LabeledContent {
                        if let prior = usage.byokPendingBeforeTodayUTC {
                            Text(verbatim: usageAmount(prior, locale: locale))
                        } else {
                            Text("Data unavailable", tableName: "StartupBotMobile")
                        }
                    } label: { Text("Earlier OpenRouter reservations still pending (before today, UTC)", tableName: "StartupBotMobile") }
                }
            }
            if !fromChat || verification.snapshot?.usage.commercial == nil { retry.disabled(loading) }
        }
        .privacySensitive()
        .disabled(hidden)
        .accessibilityHidden(hidden)
        .opacity(hidden ? 0 : 1)
        .overlay {
            if phase == .active && hidden {
                if loading {
                    ProgressView { Text("Loading balance and usage", tableName: "StartupBotMobile") }
                } else {
                    VStack {
                        Text("Balance and usage are unavailable. Try refreshing.", tableName: "StartupBotMobile")
                        retry
                    }
                }
            }
        }
        .onAppear {
            if fromChat, let editorOwner { session.trackPlanEditor(verification, owner: editorOwner) }
        }
        .onDisappear {
            lookup = nil
            quota = nil
            verification.invalidate()
        }
        .task(id: quotaPoll) {
            guard let poll = quotaPoll else { quota = nil; return }
            while !Task.isCancelled {
                let report = try? await session.accountQuota(connectionID: connectionID, revision: revision)
                guard !Task.isCancelled, poll == quotaPoll else { return }
                quota = (poll, report)
                try? await Task.sleep(for: .seconds(60))
            }
        }
        .task(id: expiration) {
            guard let expiration, let scope = plusScope else { return }
            do { try await PaidBalanceLookup.waitForExpiry(expiration) } catch { return }
            guard !Task.isCancelled, plusScope == scope, lookup?.expiration(in: scope) == expiration else { return }
            lookup = nil
            refresh = UUID()
        }
        .task(id: plusScope.map { PlusPoll(scope: $0, refresh: refresh) }) {
            guard let scope = plusScope else { return }
            while !Task.isCancelled {
                await PlanActivation.observe(while: { scope == plusScope }, read: {
                    await session.readMobilePlus(scope)
                }, needsRetry: { status in
                    let next = PaidBalanceLookup(scope: scope, result: status)
                    if case .active = status, next.plan(in: scope) == nil {
                        lookup = nil
                        return true
                    }
                    lookup = next
                    return next.expiration(in: scope) == nil
                })
                guard !Task.isCancelled, scope == plusScope, let plan = lookup?.plan(in: scope) else { return }
                try? await Task.sleep(for: .seconds(plan.settling && !plan.receiptReview ? 10 : 60))
            }
        }
        .onChange(of: phase) { _, _ in
            lookup = nil
            verification.invalidate()
            loading = true
            refresh = UUID()
        }
        .task(id: refresh) {
            guard phase == .active else { return }
            let ticket = refresh
            while !Task.isCancelled {
                let poll = verification.beginPoll()
                do {
                    let result = try await session.accountUsage(connectionID: connectionID, revision: revision)
                    guard !Task.isCancelled, ticket == refresh, revision == session.clientRevision else { return }
                    if verification.finishPoll(poll, with: .success(result)) { loaded = ticket }
                } catch {
                    guard !Task.isCancelled, ticket == refresh, revision == session.clientRevision else { return }
                    verification.finishPoll(poll, with: .failure(error))
                }
                loading = false
                try? await Task.sleep(for: .seconds((verification.snapshot?.usage.commercial?.pending ?? 0) > 0 ? 10 : 60))
            }
        }
    }
}

struct PlanSubmission: Equatable {
    let message: String
    let model: String
    let chatting: Bool
    let id: UUID

    init(message: String, model: String, chatting: Bool, retry: PlanSubmission?) {
        self.message = message
        self.model = model
        self.chatting = chatting
        if let retry, retry.message.utf8.elementsEqual(message.utf8), retry.model == model, retry.chatting == chatting {
            id = retry.id
        } else {
            id = UUID()
        }
    }
}

private struct PlanBalance: View {
    @Environment(\.locale) private var locale
    let current: CompanionClient.PlanUsage

    var body: some View {
        LabeledContent {
            Text(verbatim: usageAmount(current.availableNow, locale: locale))
        } label: { Text("Available for AI", tableName: "StartupBotMobile") }
        LabeledContent {
            Text(verbatim: usageAmount(current.pending, locale: locale))
        } label: { Text("Pending reservation", tableName: "StartupBotMobile") }
    }
}

private struct PlanBreakdown: View {
    @Environment(\.locale) private var locale
    let current: CompanionClient.PlanUsage

    var body: some View {
        LabeledContent {
            Text(verbatim: usageAmount(current.remaining, locale: locale) + " / " + usageAmount(current.allowance, locale: locale))
        } label: { Text(verbatim: current.name) }
        LabeledContent {
            Text(verbatim: (Double(current.committedPercent) / 100).formatted(.percent.locale(locale).precision(.fractionLength(0))))
        } label: { Text("Used or reserved", tableName: "StartupBotMobile") }
        if let notice = current.notice {
            switch notice {
            case .custom(let at):
                LabeledContent {
                    Text(verbatim: (Double(at) / 100).formatted(.percent.locale(locale).precision(.fractionLength(0))))
                } label: { Text("Usage alert", tableName: "StartupBotMobile") }
            case .half: Text("At least half of your allowance is used or reserved.", tableName: "StartupBotMobile")
            case .low: Text("Your remaining allowance is low.", tableName: "StartupBotMobile")
            case .critical: Text("Your allowance is nearly exhausted.", tableName: "StartupBotMobile")
            case .full: Text("Your entire allowance is used or reserved.", tableName: "StartupBotMobile")
            }
        }
        PlanWindowRows(windows: current.windows ?? [])
    }
}

@MainActor @Observable
final class PlanDraftWork {
    var failed = false
    var removed = false
    var chosenPlan: String?
    var selected: String?
    var message = ""
    var reply = ""
    var unconfirmed: PlanSubmission?
    var prior: CompanionClient.PlanTurn?
    var team: PlanTeamReview?
    var request: PlanSubmission?
    var archiveBusy = false
    var business = ""
    var custom = ""
    var area = ""
    var competitors = ""
    var remember = false
    var suggest = false

    func startNewThread() {
        failed = false
        removed = false
        chosenPlan = nil
        selected = nil
        message = ""
        reply = ""
        prior = nil
        unconfirmed = nil
        team = nil
        business = ""
        custom = ""
        area = ""
        competitors = ""
        remember = false
        suggest = false
    }

    var recoveryText: String {
        [message, business, custom, area, competitors].filter { !$0.isEmpty }.joined(separator: "\n")
    }

    var hasWork: Bool {
        selected != nil || !message.isEmpty || !reply.isEmpty || prior != nil || request != nil || unconfirmed != nil ||
            team != nil || archiveBusy || !business.isEmpty || !custom.isEmpty || !area.isEmpty ||
            !competitors.isEmpty || remember || suggest
    }
}

// Starting again is explicit. No text is forwarded to a recovered Plus account.
private struct PlanDraftRecovery: View {
    let verification: PlanVerification
    let draft: PlanDraftWork
    let permit: UUID?
    @State private var confirming = false

    var body: some View {
        if !draft.recoveryText.isEmpty {
            Text(verbatim: draft.recoveryText).textSelection(.enabled).privacySensitive()
        }
        Button("New thread") { confirming = true }
            .disabled(permit == nil || draft.request != nil || draft.archiveBusy)
            .alert(Text("Discard unsaved changes?", tableName: "StartupBotMobile"), isPresented: $confirming) {
                Button("New thread", role: .destructive) { verification.discardDraft(draft, permit: permit) }
                Button("Cancel", role: .cancel) {}
            }
            .onChange(of: permit) { confirming = false }
    }
}

private struct PlanDraft: View {
    @EnvironmentObject private var session: Session
    @Environment(\.locale) private var locale
    let connectionID: String
    let revision: UUID
    let account: String
    let plan: CompanionClient.PlanUsage
    let loaded: UUID?
    let verification: PlanVerification
    let permit: UUID?
    let retry: Button<Text>
    @Binding var selected: String?
    @Binding var message: String
    @Binding var reply: String
    @Binding var unconfirmed: PlanSubmission?
    @Binding var prior: CompanionClient.PlanTurn?
    @Binding var team: PlanTeamReview?
    @Binding var request: PlanSubmission?
    @Binding var archiveBusy: Bool
    private var sending: Bool { request != nil || archiveBusy }
    @State private var latest: CompanionClient.PlanUsage?

    var body: some View {
        @Bindable var editor = verification.editor
        let current = latest ?? plan
        let model = current.chatModel(selected)
        Section {
            PlanBalance(current: current)
            if !session.allowsAI && current.active {
                NavigationLink { PrivacySettingsView() } label: {
                    Text("Allow AI sharing in Privacy first.", tableName: "NativeFileReview")
                }
            }
            if team == nil && current.active && current.availableNow > 0 {
                PlanModelPicker(models: current.models, selected: model, enabled: !sending && permit != nil, canClear: prior == nil) {
                    selected = $0
                    editor.removed = false
                }
                if editor.removed {
                    Text("This model is no longer listed. Choose another model.", tableName: "StartupBotMobile")
                        .font(CompanionType.detail)
                } else if model.isEmpty {
                    Text("Choose a model for this thread").font(CompanionType.detail)
                }
                TextField("Message", text: $message, axis: .vertical).lineLimit(2...6).disabled(sending)
                let blocked = !session.allowsAI || model.isEmpty || sending || editor.failed || current.pending > 0 || message.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                Button {
                    request = PlanSubmission(message: message, model: model, chatting: true, retry: unconfirmed)
                } label: {
                    HStack { Text("Chat"); Text(verbatim: "· " + plan.name + " · ≤ " + usageAmount(50000, locale: locale)) }
                }.disabled(blocked || prior?.done == true || message.utf8.count > 6000)
                if prior == nil {
                    Button {
                        request = PlanSubmission(message: message, model: model, chatting: false, retry: unconfirmed)
                    } label: {
                        Text("Draft a reply using plan allowance", tableName: "StartupBotMobile")
                    }.disabled(blocked || message.utf8.count > 12000)
                } else {
                    Button("New thread") {
                        editor.startNewThread()
                    }.disabled(sending)
                }
            }
            if team == nil && current.availableNow == 0 && editor.hasWork {
                PlanDraftRecovery(verification: verification, draft: editor, permit: permit)
            }
            if sending { ProgressView() }
            if unconfirmed != nil && !sending {
                Text("Delivery unconfirmed. Check usage before starting again.", tableName: "StartupBotMobile")
            }
            if !sending && (editor.failed || unconfirmed != nil || current.pending > 0 || current.availableNow == 0) { retry }
            if !reply.isEmpty { KenReading(source: reply) }
            if team != nil || current.availableNow == 0 { PlanBreakdown(current: current) }
            if team != nil || (prior == nil && current.active) {
                PlanTeamView(connectionID: connectionID, revision: revision, account: account, plan: current,
                             model: model, brief: message, blocked: sending || editor.failed || permit == nil,
                             verification: verification, permit: permit, review: $team, latest: $latest, archiveBusy: $archiveBusy,
                             remember: $editor.remember, business: $editor.business, custom: $editor.custom,
                             area: $editor.area, competitors: $editor.competitors, suggest: $editor.suggest)
                    .id(current.period)
            }
        } header: { Text(verbatim: plan.name) }
        .onChange(of: loaded) { latest = nil; editor.failed = false }
        .onChange(of: plan.models) { latest = nil }
        .onChange(of: current.models) {
            if let choice = selected, !choice.isEmpty && !current.models.contains(choice) {
                selected = ""
                editor.removed = true
            }
        }
        .onChange(of: plan.noticeAt) { latest = nil }
        .onChange(of: plan.used) { latest = nil }
        .onChange(of: plan.pending) { latest = nil }
        .onChange(of: plan.spendable) { latest = nil }
        .onChange(of: plan.active) { latest = nil }
        .task(id: request?.id) {
            guard let submission = request else { return }
            defer { if submission == request { request = nil } }
            guard revision == session.clientRevision, session.allowsAI, model == submission.model, !model.isEmpty else { return }
            if prior == nil { reply = "" }
            let ticket = ProductAnalytics.startAI(submission.chatting ? .plan : .planDraft)
            do {
                try Task.checkCancellation()
                if submission.chatting {
                    let result = try await session.verifiedPlanRequest(
                        connectionID: connectionID, revision: revision, verification: verification, permit: permit,
                        requiresAI: true, beforeDispatch: { unconfirmed = submission }
                    ) { client, generation, authorize in
                        return try await client.planChat(account: account, plan: current, model: submission.model, text: submission.message,
                                                         prior: prior, historyGeneration: generation, initialTask: submission.id,
                                                         beforeDispatch: authorize)
                    }
                    guard revision == session.clientRevision, !Task.isCancelled else { return }
                    ProductAnalytics.finishAI(ticket, model: submission.model, outcome: .ok)
                    latest = result.commercial
                    unconfirmed = nil
                    prior = result
                    reply += message + "\n" + result.reply + "\n\n"
                    message = ""
                    return
                }
                let result = try await session.verifiedPlanRequest(
                    connectionID: connectionID, revision: revision, verification: verification, permit: permit,
                    requiresAI: true, beforeDispatch: { unconfirmed = submission }
                ) { client, generation, authorize in
                    return try await client.planReply(account: account, plan: current, model: submission.model, text: submission.message,
                                                      id: submission.id.uuidString, historyGeneration: generation, beforeDispatch: authorize)
                }
                guard revision == session.clientRevision, !Task.isCancelled else { return }
                ProductAnalytics.finishAI(ticket, model: submission.model, outcome: .ok)
                latest = result.commercial
                unconfirmed = nil
                reply = result.reply
            } catch { editor.failed = true }
        }
    }
}

struct PlanWindowRows: View {
    @Environment(\.locale) private var locale
    let windows: [PlanWindow]

    var body: some View {
        ForEach(windows, id: \.hours) { window in
            VStack(alignment: .leading) {
                Text(verbatim: "\(window.hours) h · " + usageAmount(window.remaining, locale: locale)
                     + " / " + usageAmount(window.limit, locale: locale))
                if let next = window.nextAt {
                    LabeledContent("Next partial reset") {
                        Text(Date(timeIntervalSince1970: Double(next) / 1000), format: .dateTime)
                    }
                }
            }.font(.footnote)
        }
    }
}
