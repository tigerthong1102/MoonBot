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

private struct UsageSnapshot: View {
    @Environment(\.scenePhase) private var phase
    @State private var verified = false
    @EnvironmentObject private var session: Session
    @Environment(\.locale) private var locale
    let connectionID: String
    let revision: UUID
    @State private var snapshot: ScopedAccountUsage?
    @State private var loading = true
    @State private var refresh = UUID()
    @State private var loaded: UUID?

    var body: some View {
        List {
            if let snapshot {
                let usage = snapshot.usage
                if let plan = usage.commercial {
                    PlanDraft(connectionID: connectionID, revision: revision, account: usage.account, plan: plan, loaded: loaded)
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
        .onChange(of: phase) { _, _ in
            verified = false
            loading = true
            refresh = UUID()
        }
        .task(id: refresh) {
            guard phase == .active else { return }
            let ticket = refresh
            while !Task.isCancelled {
                do {
                    let result = try await session.accountUsage(connectionID: connectionID, revision: revision)
                    guard !Task.isCancelled, ticket == refresh, revision == session.clientRevision else { return }
                    snapshot = result
                    loaded = ticket
                    verified = true
                } catch {
                    guard !Task.isCancelled, ticket == refresh, revision == session.clientRevision else { return }
                    verified = false
                    if let api = error as? APIError, api.isUnauthorized { snapshot = nil }
                }
                loading = false
                try? await Task.sleep(for: .seconds((snapshot?.usage.commercial?.pending ?? 0) > 0 ? 10 : 60))
            }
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
    @State private var selected = ""
    @State private var message = ""
    @State private var reply = ""
    @State private var chatting = false
    @State private var prior: CompanionClient.PlanTurn?
    @State private var team: PlanTeamReview?
    @State private var requestID: String?
    @State private var archiveBusy = false
    private var sending: Bool { requestID != nil || archiveBusy }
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
            if team == nil && current.active && current.availableNow > 0 {
                Picker("Model", selection: Binding(get: { model }, set: { selected = $0 })) {
                    Text(verbatim: "—").tag("")
                    ForEach(current.models, id: \.self) { Text(verbatim: $0).tag($0) }
                }.accessibilityIdentifier("managed-account-model").disabled(sending)
                TextField("Message", text: $message, axis: .vertical).lineLimit(2...6).disabled(sending)
                let blocked = model.isEmpty || sending || failed || current.pending > 0 || message.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                Button {
                    chatting = true
                    requestID = UUID().uuidString
                } label: {
                    HStack { Text("Chat"); Text(verbatim: "· " + plan.name + " · ≤ " + usageAmount(50000, locale: locale)) }
                }.disabled(blocked || prior?.done == true || message.utf8.count > 6000)
                if prior == nil {
                    Button {
                        chatting = false
                        requestID = UUID().uuidString
                    } label: {
                        Text("Draft a reply using plan allowance", tableName: "StartupBotMobile")
                    }.disabled(blocked || message.utf8.count > 12000)
                } else {
                    Button("New thread") { prior = nil; reply = ""; message = ""; failed = false }.disabled(sending)
                }
            }
            if team != nil || (prior == nil && current.active) {
                PlanTeamView(connectionID: connectionID, revision: revision, account: account, plan: current,
                             model: model, brief: message, blocked: sending || failed, review: $team, latest: $latest, archiveBusy: $archiveBusy)
                    .id(current.period)
            }
            if sending { ProgressView() }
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
        .task(id: requestID) {
            guard let id = requestID, revision == session.clientRevision else { return }
            defer { if id == requestID { requestID = nil } }
            guard !model.isEmpty else { return }
            if prior == nil { reply = "" }
            do {
                try Task.checkCancellation()
                if chatting {
                    let result = try await session.mobileAccountRequest(connectionID: connectionID) { client in
                        try await client.planChat(account: account, plan: current, model: model, text: message, prior: prior)
                    }
                    guard revision == session.clientRevision, !Task.isCancelled else { return }
                    latest = result.commercial
                    prior = result
                    reply += message + "\n" + result.reply + "\n\n"
                    message = ""
                    return
                }
                let result = try await session.mobileAccountRequest(connectionID: connectionID) { client in
                    try await client.planReply(account: account, plan: current, model: model, text: message, id: id)
                }
                guard revision == session.clientRevision, !Task.isCancelled else { return }
                latest = result.commercial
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
