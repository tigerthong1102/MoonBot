// Modified for StartupBot; original copyright and license retained.
import CompanionCore
import SwiftUI
import UIKit

/// A paired phone may list connectors and start authorization; connector revocation remains desktop-only.
struct ConnectedAppsView: View {
    @EnvironmentObject private var session: Session
    @Environment(\.scenePhase) private var scenePhase
    @State private var catalog: ConnectorCatalog?
    @State private var statuses: [String: ConnectorStatus]?
    @State private var credentialStoreUnreadable = false
    @State private var query = ""
    @State private var aliasCard: ConnectorCard?
    @State private var alias = ""
    @State private var loading = true
    @State private var refreshing = false

    private var canAuthorize: Bool {
        session.canAdminister && !session.isMobileAccount && session.status != .unauthorized
            && catalog?.configured == true && statuses != nil && !credentialStoreUnreadable && !refreshing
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
        .onAppear { ProductAnalytics.log(.connectors) }
        .navigationTitle("Connected Apps")
        .navigationBarTitleDisplayMode(.inline)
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
            .disabled(!canAuthorize || alias.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        } message: {
            Text("An alias makes the account explicit when an agent uses more than one \(aliasCard?.label ?? "app") account.")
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
                    Task { await authorize(card, alias: nil) }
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
                    aliasCard = card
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
        guard !refreshing else { return }
        refreshing = true
        defer { refreshing = false; loading = false }
        if !statusOnly { catalog = await session.loadConnectorCatalog() }
        guard catalog != nil else {
            statuses = nil
            credentialStoreUnreadable = false
            return
        }
        await refreshStatuses()
    }

    private func refreshStatuses() async {
        guard let response = await session.loadAllConnectorStatuses() else {
            if !Task.isCancelled {
                // A failed refresh is not evidence a previously connected account is still active.
                statuses = nil
                credentialStoreUnreadable = false
            }
            return
        }
        credentialStoreUnreadable = !response.isAuthoritative
        // An unreadable credential store is not evidence that an account has disconnected.
        guard response.isAuthoritative else { return }
        statuses = response.services
    }

    private func authorize(_ card: ConnectorCard, alias: String?) async {
        guard canAuthorize, let url = await session.authorizeConnector(card.slug, alias: alias) else { return }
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
