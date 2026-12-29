import CompanionCore
import SwiftUI

func usageAmount(_ micros: Int64, locale: Locale) -> String {
    let amount = Decimal(micros) / 1_000_000
    return "USD " + amount.formatted(.number.locale(locale).precision(.fractionLength(0...6)))
}

struct AccountUsageView: View {
    @EnvironmentObject private var session: Session
    let connectionID: String

    var body: some View {
        Group {
            if session.isMobileAccount && session.connection?.id == connectionID && session.status != .unauthorized {
                UsageSnapshot(connectionID: connectionID, revision: session.clientRevision)
                    .id(session.clientRevision)
            } else {
                Text("Balance and usage are unavailable. Try refreshing.", tableName: "StartupBotMobile")
            }
        }
        .navigationTitle(Text("Balance and usage", tableName: "StartupBotMobile"))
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
        if permit == nil || snapshot?.conversationID != value.conversationID { permit = UUID() }
        snapshot = value
    }

    func invalidate(clear: Bool = false) {
        pendingPoll = nil
        permit = nil
        if clear { snapshot = nil }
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

private struct UsageSnapshot: View {
    @Environment(\.scenePhase) private var phase
    @StateObject private var verification = PlanVerification()
    private var verified: Bool { verification.permit != nil }
    @EnvironmentObject private var session: Session
    @Environment(\.locale) private var locale
    let connectionID: String
    let revision: UUID
    @State private var loading = true
    @State private var refresh = UUID()
    @State private var loaded: UUID?

    var body: some View {
        List {
            if let snapshot = verification.snapshot {
                let usage = snapshot.usage
                if let plan = usage.commercial {
                    PlanDraft(connectionID: connectionID, revision: revision, account: usage.account, plan: plan,
                              loaded: loaded, verification: verification, permit: verification.permit)
                        .id(snapshot.conversationID)
                }
                if usage.commercial == nil || usage.available != 0 || usage.expires != nil {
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
                        Text(verbatim: usage.commercial == nil ? "StartupBot" : "StartupBot · Pilot")
                    }
                }
                AccountModelUsage(usage: usage)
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
            } else if loading {
                ProgressView { Text("Loading balance and usage", tableName: "StartupBotMobile") }
            } else {
                Text("Balance and usage are unavailable. Try refreshing.", tableName: "StartupBotMobile")
            }
            Button {
                loading = true
                refresh = UUID()
            } label: { Text("Refresh balance and usage", tableName: "StartupBotMobile") }
                .disabled(loading)
        }
        .privacySensitive()
        .disabled(!verified || phase != .active)
        .accessibilityHidden(!verified || phase != .active)
        .opacity(verified && phase == .active ? 1 : 0)
        .overlay {
            if phase == .active && !verified {
                if loading {
                    ProgressView { Text("Loading balance and usage", tableName: "StartupBotMobile") }
                } else {
                    VStack {
                        Text("Balance and usage are unavailable. Try refreshing.", tableName: "StartupBotMobile")
                        Button { loading = true; refresh = UUID() } label: {
                            Text("Refresh balance and usage", tableName: "StartupBotMobile")
                        }
                    }
                }
            }
        }
        .onDisappear { verification.invalidate() }
        .onChange(of: phase) { _, _ in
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
    @State private var selected = ""
    @State private var message = ""
    @State private var reply = ""
    @State private var unconfirmed: PlanSubmission?
    @State private var prior: CompanionClient.PlanTurn?
    @State private var team: PlanTeamReview?
    @State private var request: PlanSubmission?
    @State private var archiveBusy = false
    private var sending: Bool { request != nil || archiveBusy }
    @State private var failed = false
    @State private var latest: CompanionClient.PlanUsage?

    var body: some View {
        let current = latest ?? plan
        let model = current.selectedModel(selected)
        Section {
            LabeledContent {
                Text(verbatim: usageAmount(current.availableNow, locale: locale))
            } label: { Text("Available for AI", tableName: "StartupBotMobile") }
            LabeledContent {
                Text(verbatim: usageAmount(current.pending, locale: locale))
            } label: { Text("Pending reservation", tableName: "StartupBotMobile") }
            LabeledContent {
                Text(verbatim: usageAmount(current.remaining, locale: locale) + " / " + usageAmount(current.allowance, locale: locale))
            } label: { Text(verbatim: plan.name) }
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
            if !session.allowsAI && current.active {
                NavigationLink { PrivacySettingsView() } label: {
                    Text("Allow AI sharing in Privacy first.", tableName: "NativeFileReview")
                }
            }
            if team == nil && current.active && current.availableNow > 0 {
                Picker("Model", selection: Binding(get: { model }, set: { selected = $0 })) {
                    Text(verbatim: "—").tag("")
                    ForEach(current.models, id: \.self) { Text(verbatim: $0).tag($0) }
                }.accessibilityIdentifier("managed-account-model").disabled(sending)
                TextField("Message", text: $message, axis: .vertical).lineLimit(2...6).disabled(sending)
                let blocked = !session.allowsAI || model.isEmpty || sending || failed || current.pending > 0 || message.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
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
                    Button("New thread") { prior = nil; unconfirmed = nil; reply = ""; message = ""; failed = false }.disabled(sending)
                }
            }
            if team != nil || (prior == nil && current.active) {
                PlanTeamView(connectionID: connectionID, revision: revision, account: account, plan: current,
                             model: model, brief: message, blocked: sending || failed || permit == nil,
                             verification: verification, permit: permit, review: $team, latest: $latest, archiveBusy: $archiveBusy)
                    .id(current.period)
            }
            if sending { ProgressView() }
            if unconfirmed != nil && !sending {
                Text("Delivery unconfirmed. Check usage before starting again.", tableName: "StartupBotMobile")
            }
            if failed { Text("Refresh balance and usage", tableName: "StartupBotMobile") }
            if !reply.isEmpty { KenReading(source: reply) }
        } header: { Text(verbatim: plan.name) }
        .onChange(of: loaded) { latest = nil; failed = false }
        .onChange(of: plan.models) { latest = nil }
        .onChange(of: current.models) { selected = current.selectedModel(selected) }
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
                latest = result.commercial
                unconfirmed = nil
                reply = result.reply
            } catch { failed = true }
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
