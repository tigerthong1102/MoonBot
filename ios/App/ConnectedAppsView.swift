// Modified for StartupBot; original copyright and license retained.
import CompanionCore
import SwiftUI
import UIKit

/// A paired phone may list connectors and start authorization; connector revocation remains desktop-only.
struct ConnectedAppsView: View {
    @EnvironmentObject private var session: Session
    @Environment(\.locale) private var locale
    @Environment(\.scenePhase) private var scenePhase
    @State private var catalog: ConnectorCatalog?
    @State private var statuses: [String: ConnectorStatus]?
    @State private var credentialStoreUnreadable = false
    @State private var query = ""
    @State private var aliasCard: ConnectorCard?
    @State private var alias = ""
    @State private var loading = true
    @State private var refreshing = false

    private var cards: [ConnectorCard] {
        let values = catalog?.cards ?? []
        guard !query.isEmpty else { return values }
        return values.filter {
            $0.label.localizedCaseInsensitiveContains(query) ||
                $0.slug.localizedCaseInsensitiveContains(query)
        }
    }

    var body: some View {
        List {
            let vi = locale.language.languageCode?.identifier == "vi"
            let services = [
                ("printer", vi ? "Máy in (Thử nghiệm)" : "Printer (Beta)"),
                ("pos", vi ? "POS (Thử nghiệm)" : "POS (Beta)"),
                ("kiotviet", vi ? "KiotViet Retail (Thử nghiệm)" : "KiotViet Retail (Beta)"),
                ("sapo", vi ? "Sapo Web (Thử nghiệm)" : "Sapo Web (Beta)")
            ]
            ForEach(services, id: \.0) { service in
                if (query.isEmpty || service.1.localizedCaseInsensitiveContains(query)),
                   let url = URL(string: "https://app.startupbot.ai/#counter-" + service.0) {
                    Link(destination: url) {
                        HStack {
                            Label(service.1, systemImage: service.0 == "printer" ? "printer" : "storefront")
                            Spacer()
                            Image(systemName: "arrow.up.right").accessibilityHidden(true)
                        }
                        .frame(minHeight: 44)
                    }
                }
            }
            if credentialStoreUnreadable {
                Section {
                    Label("Accounts could not be re-checked", systemImage: "exclamationmark.triangle")
                        .foregroundStyle(.orange)
                    if statuses == nil {
                        Text("Your computer could not open its credential store, so it cannot say which accounts are connected. Nothing has been disconnected — restarting StartupBot on your computer usually clears this.")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    } else {
                        Text("Showing what was connected last time. Your computer could not open its credential store just now, so these could not be re-checked. Nothing has been disconnected — restarting StartupBot on your computer usually clears this.")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
            }

            if catalog?.configured == false, !credentialStoreUnreadable {
                Section {
                    ContentUnavailableView(
                        "Connected apps need setup",
                        systemImage: "link.badge.plus",
                        description: Text("Configure Composio on your computer first. Provider credentials are never returned to this device.")
                    )
                }
            }

            ForEach(cards) { card in
                connectorSection(card)
            }
        }
        .onAppear { ProductAnalytics.log(.connectors) }
        .navigationTitle("Connected Apps")
        .navigationBarTitleDisplayMode(.inline)
        .searchable(text: $query, prompt: "Search apps")
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button("Refresh", systemImage: "arrow.clockwise") {
                    Task { await refreshStatuses(showProgress: true) }
                }
                .disabled(refreshing)
            }
        }
        .overlay { if loading { ProgressView() } }
        .task { await load() }
        .refreshable { await refreshStatuses() }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { Task { await refreshStatuses() } }
        }
        .alert("Account alias", isPresented: Binding(
            get: { aliasCard != nil },
            set: { if !$0 { aliasCard = nil } }
        )) {
            TextField("Work, Personal, Client…", text: $alias)
                .textInputAutocapitalization(.words)
            Button("Cancel", role: .cancel) { aliasCard = nil }
            Button("Continue") {
                guard let card = aliasCard else { return }
                let value = String(alias.trimmingCharacters(in: .whitespacesAndNewlines).prefix(64))
                aliasCard = nil
                Task { await authorize(card, alias: value) }
            }
            .disabled(alias.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        } message: {
            Text("An alias makes the account explicit when an agent uses more than one \(aliasCard?.label ?? "app") account.")
        }
    }

    @ViewBuilder
    private func connectorSection(_ card: ConnectorCard) -> some View {
        let status = statuses?[card.slug]
        let accounts = status?.accounts ?? []
        let isConnected = status?.connected == true
        let isPending = status?.pending == true

        Section {
            if statuses == nil {
                Label("Connection unknown", systemImage: "questionmark.circle")
                    .foregroundStyle(.secondary)
            } else if accounts.isEmpty, !isConnected, !isPending {
                Button("Connect \(card.label)", systemImage: "plus.circle") {
                    Task { await authorize(card, alias: nil) }
                }
                .disabled(catalog?.configured != true)
            } else if accounts.isEmpty {
                let statusLabel: LocalizedStringKey = isPending ? "Connecting…" : "Connected"
                let statusSymbol = isPending ? "clock" : "checkmark.circle.fill"
                Label(statusLabel, systemImage: statusSymbol)
                    .foregroundStyle(isPending ? Color.secondary : Color.green)
                Text("Account details are unavailable from this provider. Refresh after authorization finishes.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            } else {
                ForEach(accounts) { account in
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            account.nonemptyAlias.map { Text(verbatim: $0) } ?? Text("Primary account")
                            Text(account.status.replacingOccurrences(of: "_", with: " ").capitalized)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                            Text(account.id)
                                .font(.caption2.monospaced())
                                .foregroundStyle(.tertiary)
                                .lineLimit(1)
                                .textSelection(.enabled)
                        }
                        Spacer()
                        Image(systemName: account.isActive ? "checkmark.circle.fill" : "clock")
                            .foregroundStyle(account.isActive ? .green : .secondary)
                    }
                }

                Button("Add another account", systemImage: "person.crop.circle.badge.plus") {
                    alias = ""
                    aliasCard = card
                }
                .disabled(accounts.count >= 5)
            }
        } header: {
            HStack {
                Text(card.label)
                Spacer()
                if isPending { Text("Connecting…") }
            }
        } footer: {
            Text(card.blurb)
        }
    }

    private func load() async {
        loading = true
        defer { loading = false }
        catalog = await session.loadConnectorCatalog()
        await refreshStatuses()
    }

    private func refreshStatuses(showProgress: Bool = false) async {
        if showProgress { refreshing = true }
        defer { if showProgress { refreshing = false } }
        guard let response = await session.loadAllConnectorStatuses() else { return }
        credentialStoreUnreadable = !response.isAuthoritative
        // An unreadable credential store is not evidence that an account has disconnected.
        guard response.isAuthoritative else { return }
        statuses = response.services
    }

    private func authorize(_ card: ConnectorCard, alias: String?) async {
        guard let url = await session.authorizeConnector(card.slug, alias: alias) else { return }
        guard await UIApplication.shared.open(url) else {
            session.actionError = AppLanguage.message("The authorization page could not be opened. Try again after checking your browser restrictions.")
            return
        }
    }
}

private extension ConnectorAccount {
    var nonemptyAlias: String? {
        let value = alias?.trimmingCharacters(in: .whitespacesAndNewlines)
        return value?.isEmpty == false ? value : nil
    }
}
