// Modified for StartupBot; original copyright and license retained.
import CompanionCore
import SwiftUI
import UIKit

/// A paired phone may list connectors and start authorization; connector revocation remains desktop-only.
struct ConnectedAppsView: View {
    @EnvironmentObject private var session: Session
    var embedded = false

    var body: some View {
        Group {
            if let scope = session.connectorScope {
                ScopedConnectedAppsView(scope: scope, linkedOnly: embedded).id(scope)
            } else {
                ConnectorDiscoveryView(linkedOnly: embedded)
            }
        }
        .modifier(ConnectorNavigation(embedded: embedded))
    }
}

private struct ConnectorNavigation: ViewModifier {
    let embedded: Bool
    func body(content: Content) -> some View {
        if embedded { content }
        else { content.navigationTitle("Connect apps").navigationBarTitleDisplayMode(.inline) }
    }
}

// The built-in directory is the exact browser/desktop curated catalogue, not a source of account authority.
enum ConnectorDirectory {
    static let featured: [ConnectorCard] = {
        guard let url = Bundle.main.url(forResource: "featured-apps", withExtension: "json"),
              let data = try? Data(contentsOf: url) else { return [] }
        return (try? JSONDecoder().decode([ConnectorCard].self, from: data)) ?? []
    }()

    static let order = ["Productivity", "Developer tools", "Communication", "Files",
                        "Automation", "Sales and CRM", "Design", "Social", "Finance", "Other apps"]

    static func groups(_ cards: [ConnectorCard], query: String) -> [(name: String, cards: [ConnectorCard])] {
        let tokens = query.split(whereSeparator: \.isWhitespace)
        let curated = Dictionary(uniqueKeysWithValues: featured.map { ($0.slug, $0.categories ?? []) })
        var seen = Set<String>()
        let filtered = cards.filter { card in
            guard seen.insert(card.slug).inserted else { return false }
            let keywords = [card.label, card.slug, card.blurb] + (card.categories ?? curated[card.slug] ?? [])
            return tokens.allSatisfy { token in keywords.contains { $0.localizedStandardContains(String(token)) } }
        }
        let grouped = Dictionary(grouping: filtered) { card in
            let categories = (card.categories ?? curated[card.slug] ?? []).filter { !$0.isEmpty }
            return order.first(where: { categories.contains($0) }) ?? categories.first ?? "Other apps"
        }
        func rank(_ key: String) -> Int { order.firstIndex(of: key) ?? order.count }
        return grouped.keys.sorted { lhs, rhs in
            let a = rank(lhs), b = rank(rhs)
            return a == b ? lhs.localizedStandardCompare(rhs) == .orderedAscending : a < b
        }.map { ($0, grouped[$0] ?? []) }
    }
}

private struct ConnectorMark: View {
    let card: ConnectorCard
    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: 9).fill(Color(uiColor: .tertiarySystemFill))
            if let image = UIImage(named: "connector-" + card.slug) {
                Image(uiImage: image).resizable().scaledToFit().padding(7)
            } else {
                Text(verbatim: String(card.label.prefix(1)).uppercased())
                    .font(.system(.body, design: .rounded, weight: .semibold)).foregroundStyle(.secondary)
            }
        }
        .frame(width: 36, height: 36)
        .accessibilityHidden(true)
    }
}

private struct ConnectorSearchField: View {
    @Binding var query: String
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        HStack(spacing: CompanionSpacing.small) {
            Image(systemName: "magnifyingglass").foregroundStyle(.secondary).accessibilityHidden(true)
            TextField(text: $query,
                      prompt: Text("Search apps").foregroundColor(scheme == .dark ? Color(white: 0.72) : Color(white: 0.32))) {
                Text("Search apps")
            }
                .font(CompanionType.content)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .accessibilityIdentifier("connector-catalog-search")
            if !query.isEmpty {
                Button { query = "" } label: { Image(systemName: "xmark.circle.fill") }
                    .buttonStyle(.plain)
                    .frame(width: CompanionSpacing.tapTarget, height: CompanionSpacing.tapTarget)
                    .accessibilityLabel(Text("Clear"))
            }
        }
        .padding(.horizontal, CompanionSpacing.row)
        .frame(minHeight: CompanionSpacing.tapTarget)
        .background(Color(uiColor: .tertiarySystemFill), in: RoundedRectangle(cornerRadius: 11))
        .listRowBackground(Color.clear)
        .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: 0, trailing: 0))
        .listRowSeparator(.hidden)
    }
}

private struct ConnectorDiscoveryView: View {
    let linkedOnly: Bool
    @EnvironmentObject private var session: Session
    @State private var query = ""
    var body: some View {
        List {
            if !linkedOnly { ConnectorSearchField(query: $query) }
            if session.isMobileAccount {
                Section {
                    NavigationLink { ConnectedComputersView() } label: {
                        HStack(spacing: CompanionSpacing.row) {
                            Image(systemName: "laptopcomputer").accessibilityHidden(true)
                            Text("Connect to your computer").font(CompanionType.content)
                            Spacer(minLength: 0)
                        }
                        .frame(maxWidth: .infinity, minHeight: CompanionSpacing.tapTarget, alignment: .leading)
                        .contentShape(Rectangle())
                    }
                    .accessibilityIdentifier("hub-apps-choose-computer")
                    .listRowInsets(ConnectorListStyle.rowInsets)
                } header: {
                    Text("Computer only").font(CompanionType.detail.weight(.semibold)).textCase(nil)
                }
            } else {
                Section {
                    Label("Connection unknown", systemImage: "lock")
                        .font(CompanionType.content.weight(.semibold))
                }
            }
            if !linkedOnly {
            ForEach(ConnectorDirectory.groups(ConnectorDirectory.featured, query: query), id: \.name) { group in
                Section {
                    ForEach(group.cards) { card in
                        NavigationLink {
                            ConnectedComputersView()
                        } label: {
                            HStack(spacing: CompanionSpacing.row) {
                                ConnectorMark(card: card)
                                Text(verbatim: card.label).font(CompanionType.content.weight(.medium))
                                Spacer()
                                Image(systemName: "plus")
                                    .font(.body.weight(.semibold))
                                    .foregroundStyle(Color.primary)
                                    .frame(width: CompanionSpacing.tapTarget, height: CompanionSpacing.tapTarget)
                                    .accessibilityHidden(true)
                            }
                            .frame(minHeight: CompanionSpacing.tapTarget)
                            .contentShape(Rectangle())
                        }
                        .accessibilityHint(Text("Connect to your computer"))
                        .accessibilityValue(Text(session.isMobileAccount ? LocalizedStringKey("Computer only") : LocalizedStringKey("Connection unknown")))
                        .accessibilityIdentifier("catalog-card-" + card.slug)
                        .listRowInsets(ConnectorListStyle.rowInsets)
                    }
                } header: { connectorCategory(group.name) }
            }
            if ConnectorDirectory.groups(ConnectorDirectory.featured, query: query).isEmpty {
                Text("No matches", tableName: "ThreadShortcuts")
            }
            }
        }
        .modifier(ConnectorListStyle())
    }
}

private func connectorCategory(_ name: String) -> some View {
    Text(LocalizedStringKey(name), tableName: "ConnectorDirectory")
        .font(CompanionType.detail.weight(.semibold)).textCase(nil)
        .accessibilityAddTraits(.isHeader)
}

private struct ConnectorListStyle: ViewModifier {
    static let rowInsets = EdgeInsets(top: 3, leading: CompanionSpacing.row, bottom: 3, trailing: CompanionSpacing.row)

    func body(content: Content) -> some View {
        content.listStyle(.insetGrouped)
            .listSectionSpacing(CompanionSpacing.row)
            .contentMargins(.top, CompanionSpacing.small, for: .scrollContent)
            .environment(\.defaultMinListRowHeight, CompanionSpacing.tapTarget)
            .scrollDismissesKeyboard(.interactively)
    }
}

private struct ScopedConnectedAppsView: View {
    struct AliasIntent {
        let scope: Session.ConnectorScope
        let card: ConnectorCard
    }

    let scope: Session.ConnectorScope
    let linkedOnly: Bool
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
    @State private var expanded = Set<String>()

    private var confirmedInventory: Bool {
        visible && session.connectorScope == scope && catalog?.configured == true
            && statuses != nil && !credentialStoreUnreadable && !refreshing
    }

    private var canAuthorize: Bool { confirmedInventory && authorization == nil }

    private func isCurrent(_ token: UUID) -> Bool {
        !Task.isCancelled && visible && presentation == token && session.connectorScope == scope
    }

    var body: some View {
        List {
            HStack(spacing: CompanionSpacing.small) {
                ConnectorSearchField(query: $query)
                Button {
                    Task { await load() }
                } label: {
                    Image(systemName: "arrow.clockwise")
                        .frame(width: CompanionSpacing.tapTarget, height: CompanionSpacing.tapTarget)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Text("Refresh"))
                .disabled(refreshing)
            }
            .listRowBackground(Color.clear)
            .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: 0, trailing: 0))
            .listRowSeparator(.hidden)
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
                        Label("App connections need setup", systemImage: "link.badge.plus").font(CompanionType.title)
                        Text("Configure Composio on your computer first. Provider credentials are never returned to this device.")
                            .font(CompanionType.content).foregroundStyle(.secondary)
                    }.padding(.vertical, CompanionSpacing.tight)
                }
            }

            let candidates = catalog?.cards ?? ConnectorDirectory.featured
            let cards = linkedOnly ? candidates.filter { card in
                guard let status = statuses?[card.slug] else { return false }
                return status.connected || status.pending == true || !(status.accounts ?? []).isEmpty
            } : candidates
            let groups = ConnectorDirectory.groups(cards, query: query)
            ForEach(groups, id: \.name) { group in
                Section {
                    ForEach(group.cards) { card in
                        connectorRow(card).listRowInsets(ConnectorListStyle.rowInsets)
                    }
                } header: { connectorCategory(group.name) }
            }
            if groups.isEmpty, !loading {
                if linkedOnly && query.isEmpty {
                    if !confirmedInventory { Label("Connection unknown", systemImage: "questionmark.circle") }
                } else {
                    Text("No matches", tableName: "ThreadShortcuts").font(CompanionType.title)
                }
            }
        }
        .modifier(ConnectorListStyle())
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
            expanded = []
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

        VStack(alignment: .leading, spacing: CompanionSpacing.tight) {
            HStack(spacing: CompanionSpacing.row) {
                Button {
                    if expanded.contains(card.slug) { expanded.remove(card.slug) }
                    else { expanded.insert(card.slug) }
                } label: {
                    HStack(spacing: CompanionSpacing.row) {
                        ConnectorMark(card: card)
                        VStack(alignment: .leading, spacing: 3) {
                            Text(verbatim: card.label).font(CompanionType.content.weight(.medium)).foregroundStyle(.primary)
                            Group {
                                if !confirmedInventory { Text("Connection unknown") }
                                else if isPending { Text("Connecting…") }
                                else if isConnected { Text("Connected").foregroundStyle(.green) }
                                else { Text("Not connected") }
                            }.font(CompanionType.detail).foregroundStyle(.secondary)
                        }.frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .frame(minHeight: CompanionSpacing.tapTarget)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("catalog-card-" + card.slug)
                if confirmedInventory && !isConnected && !isPending && accounts.isEmpty {
                    Button {
                        startAuthorization(card, alias: nil)
                    } label: {
                        Image(systemName: "plus")
                            .font(.body.weight(.semibold))
                            .foregroundStyle(Color.primary)
                            .frame(minWidth: CompanionSpacing.tapTarget, minHeight: CompanionSpacing.tapTarget)
                    }
                    .buttonStyle(.bordered)
                    .disabled(!canAuthorize)
                    .accessibilityLabel(Text("Connect"))
                    .accessibilityIdentifier("catalog-connect-" + card.slug)
                } else {
                    Image(systemName: expanded.contains(card.slug) ? "chevron.up" : "chevron.down")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(.tertiary).accessibilityHidden(true)
                }
            }
            if expanded.contains(card.slug) {
            if !card.blurb.isEmpty {
                Text(verbatim: card.blurb).font(CompanionType.detail).foregroundStyle(.secondary)
            }
            if !confirmedInventory {
                Label("Connection unknown", systemImage: "questionmark.circle")
                    .foregroundStyle(.secondary)
            } else if accounts.isEmpty, !isConnected, !isPending {
                Text("Not connected").foregroundStyle(.secondary)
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
                .buttonStyle(.bordered)
                .frame(minHeight: CompanionSpacing.tapTarget)
                .disabled(!canAuthorize || accounts.count >= 5)
            }
            }
        }
        .padding(.vertical, 2)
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
        if response.isAuthoritative && response.configured { statuses = response.services }
        else if response.isAuthoritative { statuses = nil; aliasCard = nil; alias = "" }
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
