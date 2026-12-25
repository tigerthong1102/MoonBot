// Modified for StartupBot; original copyright and license retained.
import CompanionCore
import SwiftUI
import UIKit

/// A paired phone may list connectors and start authorization; connector revocation remains desktop-only.
struct ConnectedAppsView: View {
    @EnvironmentObject private var session: Session

    var body: some View {
        Group {
            if let scope = session.connectorScope {
                ScopedConnectedAppsView(scope: scope).id(scope)
            } else {
                List {
                    VStack(alignment: .leading, spacing: CompanionSpacing.small) {
                        Label("Couldn't load", systemImage: "link").font(CompanionType.title)
                        Text("Connect to your computer").font(CompanionType.content).foregroundStyle(.secondary)
                    }.padding(.vertical, CompanionSpacing.small)
                }
            }
        }
        .navigationTitle("Connected Apps")
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct ScopedConnectedAppsView: View {
    struct AliasIntent {
        let scope: Session.ConnectorScope
        let card: ConnectorCard
    }

    let scope: Session.ConnectorScope
    @EnvironmentObject private var session: Session
    @Environment(\.scenePhase) private var scenePhase
    @State private var catalog: ConnectorCatalog?
    @State private var statuses: [String: ConnectorStatus]?
    @State private var credentialStoreUnreadable = false
    @State private var query = ""
    @State private var aliasCard: AliasIntent?
    @State private var presentation = UUID()
    @State private var visible = true
    @State private var authorization: UUID?
    @State private var alias = ""
    @State private var loading = true
    @State private var refreshing = false

    private var confirmedInventory: Bool {
        visible && session.connectorScope == scope && catalog?.configured == true
            && statuses != nil && !credentialStoreUnreadable && !refreshing
    }

    private var canAuthorize: Bool { confirmedInventory && authorization == nil }

    private func isCurrent(_ token: UUID) -> Bool {
        !Task.isCancelled && visible && presentation == token && session.connectorScope == scope
    }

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
            if !loading, catalog == nil {
                VStack(alignment: .leading, spacing: CompanionSpacing.small) {
                    Label("Couldn't load", systemImage: "link").font(CompanionType.title)
                    if let name = session.connection?.name, !name.isEmpty {
                        Text(verbatim: name).font(CompanionType.detail).foregroundStyle(.secondary)
                    }
                    Button {
                        Task { await load() }
                    } label: {
                        Text("Retry")
                            .font(CompanionType.content.weight(.medium))
                            .frame(minWidth: 64, minHeight: CompanionSpacing.tapTarget)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.bordered)
                    .accessibilityIdentifier("retry-connected-apps")
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.vertical, CompanionSpacing.small)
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
                    VStack(alignment: .leading, spacing: CompanionSpacing.small) {
                        Label("Connected apps need setup", systemImage: "link.badge.plus").font(CompanionType.title)
                        Text("Configure Composio on your computer first. Provider credentials are never returned to this device.")
                            .font(CompanionType.content).foregroundStyle(.secondary)
                    }.padding(.vertical, CompanionSpacing.tight)
                }
            }

            if !cards.isEmpty {
                Section {
                    ForEach(cards) { card in connectorRow(card) }
                } header: {
                    Text("Services").font(CompanionType.detail.weight(.semibold)).textCase(nil)
                }
            } else if !loading, catalog?.configured == true {
                VStack(alignment: .leading, spacing: CompanionSpacing.small) {
                    Text("No matches", tableName: "ThreadShortcuts").font(CompanionType.title)
                    if !query.isEmpty {
                        Button("Clear") { query = "" }
                            .frame(minHeight: CompanionSpacing.tapTarget)
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
        .listSectionSpacing(CompanionSpacing.row)
        .contentMargins(.top, CompanionSpacing.small, for: .scrollContent)
        .environment(\.defaultMinListRowHeight, CompanionSpacing.tapTarget)
        .onAppear { visible = true; ProductAnalytics.log(.connectors) }
        .onDisappear {
            visible = false
            presentation = UUID()
            authorization = nil
            aliasCard = nil
            alias = ""
            catalog = nil
            statuses = nil
            credentialStoreUnreadable = false
            loading = true
            refreshing = false
        }
        .searchable(text: $query, prompt: "Search apps")
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button("Refresh", systemImage: "arrow.clockwise") {
                    Task { await load() }
                }
                .disabled(refreshing)
            }
        }
        .overlay { if loading && catalog == nil { ProgressView() } }
        .task { await load() }
        .refreshable { await load() }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active, catalog != nil { Task { await load(statusOnly: true) } }
        }
        .alert("Account alias", isPresented: Binding(
            get: { visible && session.connectorScope == scope && aliasCard?.scope == scope },
            set: { if !$0 { aliasCard = nil } }
        )) {
            TextField("Work, Personal, Client…", text: $alias)
                .textInputAutocapitalization(.words)
            Button("Cancel", role: .cancel) { aliasCard = nil }
            Button("Continue") {
                guard let intent = aliasCard, intent.scope == scope, session.connectorScope == scope else { return }
                let value = String(alias.trimmingCharacters(in: .whitespacesAndNewlines).prefix(64))
                aliasCard = nil
                startAuthorization(intent.card, alias: value)
            }
            .disabled(!canAuthorize || alias.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        } message: {
            Text("An alias makes the account explicit when an agent uses more than one \(aliasCard?.card.label ?? "app") account.")
        }
    }

    @ViewBuilder
    private func connectorRow(_ card: ConnectorCard) -> some View {
        let status = statuses?[card.slug]
        let accounts = status?.accounts ?? []
        let isConnected = status?.connected == true
        let isPending = status?.pending == true

        DisclosureGroup {
            if !card.blurb.isEmpty {
                Text(verbatim: card.blurb).font(CompanionType.detail).foregroundStyle(.secondary)
            }
            if statuses == nil {
                Label("Connection unknown", systemImage: "questionmark.circle")
                    .foregroundStyle(.secondary)
            } else if accounts.isEmpty, !isConnected, !isPending {
                Button("Connect \(card.label)", systemImage: "plus.circle") {
                    startAuthorization(card, alias: nil)
                }
                .disabled(!canAuthorize)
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
                    aliasCard = AliasIntent(scope: scope, card: card)
                }
                .disabled(!canAuthorize || accounts.count >= 5)
            }
        } label: {
            VStack(alignment: .leading, spacing: CompanionSpacing.tight) {
                Text(verbatim: card.label).font(CompanionType.content.weight(.medium)).foregroundStyle(.primary)
                Group {
                    if credentialStoreUnreadable || statuses == nil { Text("Connection unknown") }
                    else if isPending { Text("Connecting…") }
                    else if isConnected { Text("Connected") }
                    else { Text("Not connected") }
                }
                .font(CompanionType.detail).foregroundStyle(.secondary)
            }
            .padding(.vertical, CompanionSpacing.tight)
        }
    }

    private func load(statusOnly: Bool = false) async {
        let token = presentation
        guard isCurrent(token), !refreshing else { return }
        refreshing = true
        defer {
            if presentation == token { refreshing = false; loading = false }
        }
        if !statusOnly {
            let fetched = await session.loadConnectorCatalog(in: scope)
            guard isCurrent(token) else { return }
            catalog = fetched
            if let intent = aliasCard, fetched?.cards.contains(where: { $0.slug == intent.card.slug }) != true {
                aliasCard = nil; alias = ""
            }
        }
        guard catalog != nil else {
            statuses = nil
            credentialStoreUnreadable = false
            return
        }
        let response = await session.loadAllConnectorStatuses(in: scope)
        guard isCurrent(token) else { return }
        guard let response else {
            aliasCard = nil; alias = ""
            statuses = nil
            credentialStoreUnreadable = false
            return
        }
        credentialStoreUnreadable = !response.isAuthoritative
        // Never turn unreadable credentials into a fabricated disconnection.
        if response.isAuthoritative { statuses = response.services }
        else { aliasCard = nil; alias = "" }
    }

    private func startAuthorization(_ card: ConnectorCard, alias: String?) {
        guard canAuthorize, catalog?.cards.contains(where: { $0.slug == card.slug }) == true else { return }
        let token = presentation
        let nonce = UUID()
        authorization = nonce
        Task { @MainActor in
            defer { if authorization == nonce { authorization = nil } }
            await session.openConnectorAuthorization(card.slug, alias: alias, in: scope, whilePresented: {
                isCurrent(token) && confirmedInventory && authorization == nonce && scenePhase == .active
                    && catalog?.cards.contains(where: { $0.slug == card.slug }) == true
            }, open: { url in
                // Start synchronously on the main actor after the final scope/presentation check.
                UIApplication.shared.open(url, options: [:]) { opened in
                    guard !opened else { return }
                    Task { @MainActor in
                        if isCurrent(token) {
                            session.actionError = AppLanguage.message("The authorization page could not be opened. Try again after checking your browser restrictions.")
                        }
                    }
                }
            })
        }
    }

}

private extension ConnectorAccount {
    var nonemptyAlias: String? {
        let value = alias?.trimmingCharacters(in: .whitespacesAndNewlines)
        return value?.isEmpty == false ? value : nil
    }
}
