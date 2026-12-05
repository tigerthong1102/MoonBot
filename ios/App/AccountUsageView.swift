import CompanionCore
import SwiftUI

func usageAmount(_ micros: Int64, locale: Locale) -> String {
    let amount = Decimal(micros) / 1_000_000
    return "USD " + amount.formatted(.number.locale(locale).precision(.fractionLength(0...6)))
}

struct AccountUsageView: View {
    @EnvironmentObject private var session: Session
    @Environment(\.scenePhase) private var phase
    let connectionID: String

    var body: some View {
        Group {
            if phase == .active && session.isMobileAccount && session.connection?.id == connectionID && session.status != .unauthorized {
                UsageSnapshot(connectionID: connectionID, revision: session.clientRevision)
                    .id(session.clientRevision)
                    .id(session.credentialEntryResetGeneration)
            } else {
                Text("Balance and usage are unavailable. Try refreshing.", tableName: "StartupBotMobile")
            }
        }
        .navigationTitle(Text("Balance and usage", tableName: "StartupBotMobile"))
    }
}

private struct UsageSnapshot: View {
    @EnvironmentObject private var session: Session
    @Environment(\.locale) private var locale
    let connectionID: String
    let revision: UUID
    @State private var usage: CompanionClient.AccountUsage?
    @State private var loading = true
    @State private var refresh = UUID()

    var body: some View {
        List {
            if let usage {
                LabeledContent {
                    Text(verbatim: usageAmount(usage.available, locale: locale))
                } label: { Text("Available for AI", tableName: "StartupBotMobile") }
                if let expires = usage.expires {
                    LabeledContent {
                        Text(Date(timeIntervalSince1970: Double(expires) / 1000), format: .dateTime.year().month().day().hour().minute().timeZone())
                    } label: { Text("Next credit expires", tableName: "StartupBotMobile") }
                }
                Section {
                    LabeledContent {
                        Text(verbatim: usageAmount(usage.byokTodayUTC.settled, locale: locale))
                    } label: { Text("Settled usage", tableName: "StartupBotMobile") }
                    LabeledContent {
                        Text(verbatim: usageAmount(usage.byokTodayUTC.pending, locale: locale))
                    } label: { Text("Pending reservation", tableName: "StartupBotMobile") }
                } header: { Text("Your own API key today (UTC)", tableName: "StartupBotMobile") }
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
                usage = nil
                loading = true
                refresh = UUID()
            } label: { Text("Refresh balance and usage", tableName: "StartupBotMobile") }
                .disabled(loading)
        }
        .task(id: refresh) {
            let ticket = refresh
            while !Task.isCancelled {
                let result = try? await session.accountUsage(connectionID: connectionID, revision: revision)
                guard !Task.isCancelled, ticket == refresh, revision == session.clientRevision else { return }
                usage = result
                loading = false
                try? await Task.sleep(for: .seconds(60))
            }
        }
    }
}
