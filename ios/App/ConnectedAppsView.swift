// Modified for StartupBot; original copyright and license retained.
import CompanionCore
import SwiftUI
import UIKit

struct ConnectedAppsView: View {
    @EnvironmentObject private var session: Session
    @Environment(\.scenePhase) private var scene
    @State private var linkedShops: (UUID, ZaloConnection)?
    @State private var linkedStores: (UUID, [RetailConnection.Link])?
    @State private var reloadLinks = 0
    var embedded = false

    private var shopRevision: UUID? {
        guard embedded, session.isMobileAccount, session.status != .unauthorized,
              session.status != .unpaired, scene == .active else { return nil }
        return session.clientRevision
    }
    private var shopOwner: ZaloConnection? {
        guard let linkedShops, linkedShops.0 == shopRevision else { return nil }
        return linkedShops.1
    }
    @State private var selectedShop: ShopShortcut?
    @State private var direct: ConnectorChatOwner?

    private var owner: ConnectorChatOwner? {
        ConnectorChatOwner(connectionID: session.connection?.id, revision: session.clientRevision, status: session.status)
    }

    private func openDirect(_ scope: Session.ConnectorScope) {
        guard session.apiEntryScope == scope else { return }
        direct = owner
    }

    var body: some View {
        VStack(spacing: 0) {
            if let scope = session.connectorScope {
                ScopedConnectedAppsView(scope: scope, linkedOnly: embedded, shopOwner: shopOwner, openDirect: openDirect).id(scope)
            } else {
                ConnectorDiscoveryView(linkedOnly: embedded, shopOwner: shopOwner,
                    retail: linkedStores?.0 == shopRevision ? linkedStores?.1 ?? [] : [], openDirect: openDirect)
            }
        }
        .modifier(ConnectorNavigation(embedded: embedded))
        .environment(\.shopSelection, $selectedShop)
        // The hub already owns a NavigationStack. Reuse it so switching apps to
        // copy a key never reattaches the same navigation item to two bars.
        .navigationDestination(item: $selectedShop) { service in
            if service.id == "zalo" {
                ZaloConnectionSheet(revision: session.clientRevision)
            } else {
                RetailConnectionSheet(kind: service.id, title: service.label, revision: session.clientRevision)
            }
        }
        .onChange(of: selectedShop) { _, value in
            if value == nil { reloadLinks += 1 }
        }
        .onChange(of: session.clientRevision) { _, _ in selectedShop = nil }
        // A SwiftUI lazy section with no rows may never mount.
        .task(id: LinkRefresh(revision: shopRevision, serial: reloadLinks)) {
            guard let revision = shopRevision else { linkedShops = nil; return }
            do {
                let snapshot = try await session.reviewClient(revision).zaloConnection(.list)
                try Task.checkCancellation()
                guard session.clientRevision == revision else { return }
                linkedShops = (revision, snapshot)
            } catch { if !Task.isCancelled { linkedShops = nil } }
        }
        .task(id: LinkRefresh(revision: shopRevision, serial: reloadLinks)) {
            guard let revision = shopRevision else { linkedStores = nil; return }
            do {
                let client = try session.reviewClient(revision)
                let user = try await client.retailConnection(RetailRequest("identity"))
                guard let binding = user.binding else { return }
                _ = try session.reviewClient(revision)
                let snapshot = try await client.retailConnection(RetailRequest("list", binding: binding))
                _ = try session.reviewClient(revision)
                linkedStores = (revision, snapshot.links ?? [])
            } catch { if !Task.isCancelled { linkedStores = nil } }
        }
        .sheet(item: $direct) { presented in
            if presented == owner {
                DirectChatView(store: DirectKeychain(connectionID: presented.connectionID))
            }
        }
        .onChange(of: owner) { _, current in
            if direct != current { direct = nil }
        }
    }
}

private struct LinkRefresh: Equatable {
    let revision: UUID?
    let serial: Int
}

struct ConnectorChatOwner: Identifiable, Equatable {
    let connectionID: String
    let id: UUID

    init?(connectionID: String?, revision: UUID, status: Session.Status) {
        guard let connectionID, status != .unauthorized, status != .unpaired else { return nil }
        self.connectionID = connectionID
        id = revision
    }
}

private struct ConnectorNavigation: ViewModifier {
    let embedded: Bool
    func body(content: Content) -> some View {
        if embedded { content }
        else { content.navigationTitle("Connect Apps").navigationBarTitleDisplayMode(.inline) }
    }
}

// Catalog membership confers no account authority.
enum ConnectorDirectory {
    static let featured: [ConnectorCard] = {
        guard let url = Bundle.main.url(forResource: "featured-apps", withExtension: "json"),
              let data = try? Data(contentsOf: url) else { return [] }
        return (try? JSONDecoder().decode([ConnectorCard].self, from: data)) ?? []
    }()

    static let order = ["Productivity", "Developer tools", "Communication", "Files",
                        "Automation", "Sales and CRM", "Design", "Social", "Finance", "Other apps"]

    static func retailURL(for kind: String) -> URL? {
        guard ["printer", "pos", "kiotviet", "sapo"].contains(kind) else { return nil }
        return URL(string: "https://app.startupbot.ai/#counter-" + kind)
    }

    static func browserURL(for slug: String) -> URL? {
        guard featured.contains(where: { $0.slug == slug }),
              slug.range(of: #"^[a-z][a-z0-9_-]{0,84}$"#, options: .regularExpression) != nil else { return nil }
        return URL(string: "https://app.startupbot.ai/#connect-" + slug)
    }

    static func accountingFirst(region: String? = Locale.autoupdatingCurrent.region?.identifier) -> Bool {
        region?.uppercased() == "VN"
    }

    static func groups(_ cards: [ConnectorCard], query: String, locale: Locale = AppLanguage.currentLocale,
                       includeAccounting: Bool = false, exactShop: Bool = false) -> [(name: String, cards: [ConnectorCard])] {
        let tokens = query.split(whereSeparator: \.isWhitespace)
        let curated = Dictionary(uniqueKeysWithValues: featured.map { ($0.slug, $0.categories ?? []) })
        let labels = tokens.isEmpty ? [:] : Dictionary(uniqueKeysWithValues: order.map { name in
            (name, String(localized: LocalizedStringResource(String.LocalizationValue(name), table: "ConnectorDirectory", locale: locale)))
        })
        func categories(_ card: ConnectorCard) -> [String] {
            let supplied = (card.categories ?? []).filter { !$0.isEmpty }
            return supplied.isEmpty ? (curated[card.slug] ?? []).filter { !$0.isEmpty } : supplied
        }
        var seen = Set<String>()
        let filtered = cards.filter { card in
            guard seen.insert(card.slug).inserted else { return false }
            let tags = categories(card)
            let names = tags.isEmpty ? ["Other apps"] : tags
            let details = [card.blurb] + names + names.compactMap { labels[$0] }
            return tokens.allSatisfy { token in
                let term = String(token)
                if card.label.localizedStandardContains(term) || card.slug.localizedStandardContains(term) { return true }
                if !exactShop { return details.contains { $0.localizedStandardContains(term) } }
                return details.contains { detail in
                    detail.split { !$0.isLetter && !$0.isNumber }.contains { $0.lowercased() == term.lowercased() }
                }
            }
        }
        var grouped = Dictionary(grouping: filtered) { card in
            let tags = categories(card)
            return order.first(where: { tags.contains($0) }) ?? tags.first ?? "Other apps"
        }
        if includeAccounting, grouped["Finance"] == nil { grouped["Finance"] = [] }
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

private struct ShopShortcut: Identifiable, Hashable {
    let id: String
    let label: String

    static func matches(_ query: String, locale: Locale = AppLanguage.currentLocale) -> [Self] {
        let vi = locale.language.languageCode?.identifier == "vi"
        let beta = vi ? " (Thử nghiệm)" : " (Beta)"
        let services: [Self] = [
            .init(id: "zalo", label: "Zalo"),
            .init(id: "printer", label: (vi ? "Máy in" : "Printer") + beta),
            .init(id: "pos", label: "POS" + beta),
            .init(id: "kiotviet", label: "KiotViet Retail" + beta),
            .init(id: "sapo", label: "Sapo Web" + beta),
        ]
        let words = query.split(whereSeparator: { $0.isWhitespace })
        return services.filter { app in
            let terms = app.label + " " + app.id
            return words.allSatisfy {
                terms.range(of: String($0), options: [.caseInsensitive, .diacriticInsensitive]) != nil
            }
        }
    }
}

private extension EnvironmentValues {
    @Entry var shopSelection: Binding<ShopShortcut?> = .constant(nil)
}

private struct ShopShortcuts: View {
    @EnvironmentObject private var session: Session
    @State private var browserService: ShopShortcut?
    @Environment(\.shopSelection) private var selection
    let services: [ShopShortcut]

    var body: some View {
        if !services.isEmpty {
            Section {
                ForEach(services) { service in
                    Button {
                        if !session.isMobileAccount, service.id != "printer",
                           ConnectorDirectory.retailURL(for: service.id) != nil {
                            browserService = service
                        } else {
                            selection.wrappedValue = service
                        }
                    } label: { row(service) }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("shop-open-" + service.id)
                        .accessibilityHint(Text("Connect"))
                        .listRowInsets(ConnectorListStyle.rowInsets)
                }
            }
            .sheet(item: $browserService) { service in
                if let url = ConnectorDirectory.retailURL(for: service.id) {
                    CloudDesktopBrowser(url: url).ignoresSafeArea()
                }
            }
            .onChange(of: session.clientRevision) { _, _ in browserService = nil }
        }
    }

    private func row(_ service: ShopShortcut) -> some View {
        HStack(spacing: CompanionSpacing.row) {
            Image("shop-" + service.id).renderingMode(.original).resizable().scaledToFit()
                .frame(width: 28, height: 28)
            .frame(width: 36, height: 36)
            .background(Color(uiColor: .tertiarySystemFill), in: RoundedRectangle(cornerRadius: 9))
            .accessibilityHidden(true)
            Text(verbatim: service.label).font(CompanionType.content.weight(.medium)).foregroundStyle(.primary)
            Spacer(minLength: 0)
            Image(systemName: "plus").font(.body.weight(.semibold)).foregroundStyle(Color.primary)
                .frame(width: CompanionSpacing.tapTarget, height: CompanionSpacing.tapTarget)
                .accessibilityHidden(true)
        }
        .frame(maxWidth: .infinity, minHeight: CompanionSpacing.tapTarget, alignment: .leading)
        .contentShape(Rectangle())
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

private struct BrowserConnectorView: View {
    let card: ConnectorCard
    let url: URL
    let owner: ConnectorChatOwner
    @EnvironmentObject private var session: Session
    @State private var open = false

    private var current: Bool {
        session.isMobileAccount && owner == ConnectorChatOwner(
            connectionID: session.connection?.id, revision: session.clientRevision, status: session.status)
    }

    var body: some View {
        List {
            Section {
                HStack(spacing: CompanionSpacing.row) {
                    ConnectorMark(card: card)
                    VStack(alignment: .leading) {
                        Text(verbatim: card.label).font(CompanionType.content.weight(.medium))
                        Text(verbatim: "app.startupbot.ai").font(CompanionType.detail).foregroundStyle(.secondary)
                    }
                }
                Text("Use the same account in your browser.", tableName: "StartupBotMobile")
                Text("Connect through Composio. This connection is for your web session only.", tableName: "ConnectorDirectory")
                Button {
                    if current { open = true }
                } label: {
                    Label { Text("Open in browser", tableName: "StartupBotMobile") }
                        icon: { Image(systemName: "safari") }
                        .frame(maxWidth: .infinity, minHeight: CompanionSpacing.tapTarget, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .disabled(!current)
                .accessibilityIdentifier("catalog-browser-open-" + card.slug)
            }
        }
        .navigationTitle(Text(verbatim: card.label))
        .navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $open) {
            if current { CloudDesktopBrowser(url: url).ignoresSafeArea() }
        }
        .onChange(of: current) { _, active in if !active { open = false } }
    }
}

private struct ConnectorDiscoveryView: View {
    let linkedOnly: Bool
    let shopOwner: ZaloConnection?
    let retail: [RetailConnection.Link]
    @Environment(\.shopSelection) private var selection
    let openDirect: (Session.ConnectorScope) -> Void
    @EnvironmentObject private var session: Session
    @State private var query = ""
    @State private var reconnecting = false

    private var canReconnect: Bool {
        !session.isMobileAccount && session.canAdminister && session.connection != nil &&
            session.status != .unauthorized && session.status != .unpaired && session.connectorScope == nil
    }

    private func reconnect() {
        guard canReconnect, !reconnecting else { return }
        reconnecting = true
        Task {
            defer { reconnecting = false }
            guard canReconnect else { return }
            await session.refresh()
        }
    }

    var body: some View {
        List {
            if !linkedOnly {
                HStack(spacing: CompanionSpacing.small) {
                    ConnectorSearchField(query: $query)
                    if canReconnect {
                        Button(action: reconnect) {
                            Image(systemName: "arrow.clockwise")
                                .frame(width: CompanionSpacing.tapTarget, height: CompanionSpacing.tapTarget)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(Text("Refresh"))
                        .disabled(reconnecting || session.status == .connecting)
                    }
                }
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets())
                .listRowSeparator(.hidden)
            }
            if let shopOwner, shopOwner.binding != nil, query.isEmpty,
               shopOwner.accounts?.contains(where: { ["active", "paused", "repair"].contains($0.phase) && $0.thread != nil }) == true {
                ZaloLinkedShops(revision: session.clientRevision, owner: shopOwner)
            } else if linkedOnly && session.isMobileAccount {
                Section {
                    Button {
                        selection.wrappedValue = ShopShortcut(id: "zalo", label: "Zalo")
                    } label: {
                        let vi = AppLanguage.currentLocale.language.languageCode?.identifier == "vi"
                        HStack(spacing: CompanionSpacing.row) {
                            Image("shop-zalo").resizable().scaledToFit().frame(width: 28, height: 28).accessibilityHidden(true)
                            VStack(alignment: .leading, spacing: 4) {
                                Text(verbatim: vi ? "Kết nối Zalo" : "Connect Zalo").font(CompanionType.content.weight(.medium))
                                Text(verbatim: vi ? "Nhận tin nhắn, quản lý khách và đơn hàng." : "Manage messages, customers and orders.")
                                    .font(CompanionType.detail).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                            }
                            Spacer(minLength: 0)
                            Image(systemName: "plus").frame(width: 44, height: 44).accessibilityHidden(true)
                        }.contentShape(Rectangle())
                    }.buttonStyle(.plain).accessibilityIdentifier("hub-start-zalo")
                }
            }
            if linkedOnly && !retail.isEmpty {
                Section {
                    ForEach(retail) { item in
                        if let app = ShopShortcut.matches("").first(where: { $0.id == item.provider }) {
                            Button { selection.wrappedValue = app } label: {
                                HStack(spacing: CompanionSpacing.row) {
                                    Image("shop-" + app.id).resizable().scaledToFit().frame(width: 28, height: 28)
                                        .accessibilityHidden(true)
                                    VStack(alignment: .leading) {
                                        Text(verbatim: app.label).font(CompanionType.content.weight(.medium))
                                        Text(verbatim: item.store).font(CompanionType.detail).foregroundStyle(.secondary)
                                    }
                                    Spacer()
                                    Image(systemName: "chevron.right").foregroundStyle(.secondary)
                                }.frame(minHeight: 44).contentShape(Rectangle())
                            }.buttonStyle(.plain).accessibilityIdentifier("hub-shop-" + app.id)
                        }
                    }
                }
            }
            let shortcuts = linkedOnly ? [] : ShopShortcut.matches(query)
            let localZalo = ConnectorDirectory.accountingFirst() || AppLanguage.currentLocale.language.languageCode?.identifier == "vi"
            if localZalo { ShopShortcuts(services: shortcuts.filter { $0.id == "zalo" }) }
            if !linkedOnly { ConnectorAPIRows(query: query, openDirect: openDirect) }
            ShopShortcuts(services: localZalo ? shortcuts.filter { $0.id != "zalo" } : shortcuts)
            let accounting = ConnectorAPIMatches(query).accounting ? session.apiEntryScope : nil
            let accountingFirst = ConnectorDirectory.accountingFirst()
            let exactShop = shortcuts.contains { $0.id == query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
            let groups = ConnectorDirectory.groups(ConnectorDirectory.featured, query: query, includeAccounting: accounting != nil && accountingFirst, exactShop: exactShop)
            let shopSearch = groups.isEmpty && !shortcuts.isEmpty && query.contains { !$0.isWhitespace }
            if !session.isMobileAccount && !shopSearch {
                Section {
                    Label("Connection unknown", systemImage: "questionmark.circle")
                        .font(CompanionType.content.weight(.semibold))
                    if canReconnect {
                        Button(action: reconnect) {
                            Text("Retry").frame(minWidth: 64, minHeight: CompanionSpacing.tapTarget)
                        }
                        .buttonStyle(.bordered)
                        .disabled(reconnecting || session.status == .connecting)
                        .accessibilityIdentifier("retry-connected-apps")
                    }
                }
            }
            if !linkedOnly {
            ForEach(groups, id: \.name) { group in
                Section {
                    if group.name == "Finance", accountingFirst, let accounting {
                        AccountingConnectorRow(scope: accounting).listRowInsets(ConnectorListStyle.rowInsets)
                    }
                    ForEach(group.cards) { card in
                        Group {
                            if session.isMobileAccount,
                               let owner = ConnectorChatOwner(connectionID: session.connection?.id, revision: session.clientRevision, status: session.status),
                               let url = ConnectorDirectory.browserURL(for: card.slug) {
                                NavigationLink {
                                    BrowserConnectorView(card: card, url: url, owner: owner)
                                } label: {
                                    catalogLabel(card, icon: "safari")
                                }
                                .accessibilityValue(Text("Open in browser", tableName: "StartupBotMobile"))
                            } else if session.isMobileAccount {
                                catalogLabel(card, icon: "questionmark.circle").foregroundStyle(.secondary)
                                    .accessibilityValue(Text("Connection unknown"))
                            } else {
                                NavigationLink { ConnectedComputersView() } label: {
                                    catalogLabel(card, icon: "laptopcomputer")
                                }
                                .accessibilityHint(Text("Connect to your computer"))
                                .accessibilityValue(Text("Connection unknown"))
                            }
                        }
                        .accessibilityIdentifier("catalog-card-" + card.slug)
                        .listRowInsets(ConnectorListStyle.rowInsets)
                    }
                } header: { connectorCategory(group.name) }
            }
            if !accountingFirst, let accounting {
                Section {
                    AccountingConnectorRow(scope: accounting).listRowInsets(ConnectorListStyle.rowInsets)
                }
            }
            if groups.isEmpty, shortcuts.isEmpty,
               session.apiEntryScope == nil || !ConnectorAPIMatches(query).any {
                Text("No matches", tableName: "ThreadShortcuts")
            }
            }
        }
        .modifier(ConnectorListStyle())
    }

    private func catalogLabel(_ card: ConnectorCard, icon: String) -> some View {
        HStack(spacing: CompanionSpacing.row) {
            ConnectorMark(card: card)
            Text(verbatim: card.label).font(CompanionType.content.weight(.medium))
            Spacer()
            Image(systemName: icon).foregroundStyle(.secondary).accessibilityHidden(true)
        }
        .frame(minHeight: CompanionSpacing.tapTarget)
        .contentShape(Rectangle())
    }
}

private func connectorCategory(_ name: String) -> some View {
    Text(LocalizedStringKey(name), tableName: "ConnectorDirectory")
        .font(CompanionType.detail.weight(.semibold)).textCase(nil)
        .accessibilityAddTraits(.isHeader)
}

struct ConnectorListStyle: ViewModifier {
    static let rowInsets = EdgeInsets(top: 3, leading: CompanionSpacing.row, bottom: 3, trailing: CompanionSpacing.row)

    func body(content: Content) -> some View {
        content.listStyle(.insetGrouped)
            .listSectionSpacing(CompanionSpacing.row)
            .contentMargins(.top, CompanionSpacing.small, for: .scrollContent)
            .environment(\.defaultMinListRowHeight, CompanionSpacing.tapTarget)
            .scrollDismissesKeyboard(.interactively)
    }
}

enum ConnectorAuthorizationPolicy {
    static func canRefresh(active: UUID?, confirming: UUID? = nil, refreshing: Bool) -> Bool {
        !refreshing && active == confirming
    }

    static func permits(_ card: ConnectorCard, additional: Bool, catalog: ConnectorCatalog?,
                        statuses: [String: ConnectorStatus]?) -> Bool {
        guard let catalog, catalog.configured, let statuses,
              catalog.cards.filter({ $0.slug == card.slug }) == [card] else { return false }
        let status = statuses[card.slug]
        guard status?.pending != true else { return false }
        let accounts = status?.accounts ?? []
        return additional ? (1..<5).contains(accounts.count) : accounts.isEmpty && status?.connected != true
    }
}

struct ConnectorRemovalReadback {
    let nonce = UUID()
    let slug: String
    let accountID: String
    var acknowledged: Bool?
    var confirming: UUID? { acknowledged == nil ? nil : nonce }

    func confirmed(by inventory: ConnectorStatuses?) -> Bool {
        acknowledged == true && inventory?.confirmsDisconnect(slug: slug, accountID: accountID) == true
    }
}

private struct ScopedConnectedAppsView: View {
    struct AliasIntent {
        let scope: Session.ConnectorScope
        let card: ConnectorCard
    }

    struct RemovalIntent {
        let card: ConnectorCard
        let account: ConnectorAccount
        let presentation: UUID
    }

    let scope: Session.ConnectorScope
    let linkedOnly: Bool
    let shopOwner: ZaloConnection?
    let openDirect: (Session.ConnectorScope) -> Void
    @EnvironmentObject private var session: Session
    @Environment(\.scenePhase) private var scenePhase
    @State private var catalog: ConnectorCatalog?
    @State private var inventory: ConnectorStatuses?
    @State private var removing: RemovalIntent?
    private var statuses: [String: ConnectorStatus]? { inventory?.services }
    @State private var credentialStoreUnreadable = false
    @State private var query = ""
    @State private var aliasCard: AliasIntent?
    @State private var presentation = UUID()
    @State private var visible = true
    @State private var authorization: UUID?
    @State private var readback: ConnectorRemovalReadback?
    private var mutation: UUID? { readback?.nonce ?? authorization }
    @State private var alias = ""
    @State private var loading = true
    @State private var refreshing = false
    @State private var expanded = Set<String>()

    private var confirmedInventory: Bool {
        visible && scenePhase == .active && session.connectorScope == scope && catalog?.configured == true
            && statuses != nil && !credentialStoreUnreadable && !refreshing
    }

    private var canAuthorize: Bool { confirmedInventory && mutation == nil }

    private func isCurrent(_ token: UUID) -> Bool {
        !Task.isCancelled && visible && scenePhase == .active && presentation == token && session.connectorScope == scope
    }

    private func permits(_ card: ConnectorCard, additional: Bool) -> Bool {
        confirmedInventory && ConnectorAuthorizationPolicy.permits(card, additional: additional, catalog: catalog, statuses: statuses)
    }

    private func retireInventory() {
        presentation = UUID()
        removing = nil
        authorization = nil
        aliasCard = nil
        alias = ""
        inventory = nil
        credentialStoreUnreadable = false
        refreshing = false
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
                .disabled(refreshing || mutation != nil)
            }
            .listRowBackground(Color.clear)
            .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: 0, trailing: 0))
            .listRowSeparator(.hidden)
            if let shopOwner, query.isEmpty {
                ZaloLinkedShops(revision: session.clientRevision, owner: shopOwner)
            }
            let shortcuts = linkedOnly ? [] : ShopShortcut.matches(query)
            let localZalo = ConnectorDirectory.accountingFirst() || AppLanguage.currentLocale.language.languageCode?.identifier == "vi"
            if localZalo { ShopShortcuts(services: shortcuts.filter { $0.id == "zalo" }) }
            if !linkedOnly { ConnectorAPIRows(query: query, openDirect: openDirect) }
            ShopShortcuts(services: localZalo ? shortcuts.filter { $0.id != "zalo" } : shortcuts)
            let candidates = catalog?.cards ?? ConnectorDirectory.featured
            let cards = linkedOnly ? candidates.filter { card in
                guard let status = statuses?[card.slug] else { return false }
                return status.connected || status.pending == true || !(status.accounts ?? []).isEmpty
            } : candidates
            let accounting = !linkedOnly && ConnectorAPIMatches(query).accounting ? session.apiEntryScope : nil
            let accountingFirst = ConnectorDirectory.accountingFirst()
            let exactShop = shortcuts.contains { $0.id == query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
            let groups = ConnectorDirectory.groups(cards, query: query, includeAccounting: accounting != nil && accountingFirst, exactShop: exactShop)
            let shopSearch = groups.isEmpty && !shortcuts.isEmpty && query.contains { !$0.isWhitespace }
            if !shopSearch, !loading, catalog == nil {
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
                    .disabled(refreshing || mutation != nil)
                    .accessibilityIdentifier("retry-connected-apps")
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.vertical, CompanionSpacing.small)
            }
            if credentialStoreUnreadable {
                Section {
                    Label("Accounts could not be re-checked", systemImage: "exclamationmark.triangle")
                        .foregroundStyle(.orange)
                    Text("Could not confirm this action. Refresh and check the source before trying again.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }

            if !shopSearch, catalog?.configured == false, !credentialStoreUnreadable {
                Section {
                    VStack(alignment: .leading, spacing: CompanionSpacing.small) {
                        Label("App connections need setup", systemImage: "link.badge.plus").font(CompanionType.title)
                        Text("Configure Composio on your computer first. Provider credentials are never returned to this device.")
                            .font(CompanionType.content).foregroundStyle(.secondary)
                    }.padding(.vertical, CompanionSpacing.tight)
                }
            }

            ForEach(groups, id: \.name) { group in
                Section {
                    if group.name == "Finance", accountingFirst, let accounting {
                        AccountingConnectorRow(scope: accounting).listRowInsets(ConnectorListStyle.rowInsets)
                    }
                    ForEach(group.cards) { card in
                        connectorRow(card).listRowInsets(ConnectorListStyle.rowInsets)
                    }
                } header: { connectorCategory(group.name) }
            }
            if !accountingFirst, let accounting {
                Section {
                    AccountingConnectorRow(scope: accounting).listRowInsets(ConnectorListStyle.rowInsets)
                }
            }
            if groups.isEmpty, shortcuts.isEmpty, !loading, linkedOnly || session.apiEntryScope == nil || !ConnectorAPIMatches(query).any {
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
            retireInventory()
            catalog = nil
            loading = true
            expanded = []
        }
        .overlay { if loading && catalog == nil { ProgressView() } }
        .task { await load() }
        .refreshable { await load() }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active {
                Task { await load(statusOnly: catalog != nil) }
            } else {
                retireInventory()
            }
        }
        .alert("Remove", isPresented: Binding(
            get: { removing != nil && visible && session.connectorScope == scope },
            set: { if !$0 { removing = nil } }
        ), presenting: removing) { intent in
            Button("Cancel", role: .cancel) { removing = nil }
            Button("Remove", role: .destructive) {
                removing = nil
                removeAccount(intent)
            }
            .disabled(!canAuthorize || !permitsRemoval(intent))
        } message: { intent in
            Text(verbatim: [intent.card.label, intent.account.nonemptyAlias, intent.account.id]
                .compactMap { $0 }.joined(separator: "\n"))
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
            .disabled(!canAuthorize || aliasCard.map { permits($0.card, additional: true) } != true ||
                      alias.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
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
                if permits(card, additional: false) {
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
                        let intent = RemovalIntent(card: card, account: account, presentation: presentation)
                        if permitsRemoval(intent) {
                            Button(role: .destructive) { removing = intent } label: {
                                Image(systemName: "minus.circle")
                                    .frame(minWidth: CompanionSpacing.tapTarget, minHeight: CompanionSpacing.tapTarget)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .foregroundStyle(Color.red)
                            .disabled(!canAuthorize)
                            .accessibilityLabel(Text("Remove"))
                            .accessibilityValue(Text(verbatim: [card.label, account.nonemptyAlias, account.id]
                                .compactMap { $0 }.joined(separator: ", ")))
                            .accessibilityIdentifier("connector-disconnect-" + card.slug)
                        }
                    }
                }

                Button("Add another account", systemImage: "person.crop.circle.badge.plus") {
                    alias = ""
                    aliasCard = AliasIntent(scope: scope, card: card)
                }
                .buttonStyle(.bordered)
                .frame(minHeight: CompanionSpacing.tapTarget)
                .disabled(!canAuthorize || !permits(card, additional: true))
            }
            }
        }
        .padding(.vertical, 2)
    }

    private func permitsRemoval(_ intent: RemovalIntent) -> Bool {
        confirmedInventory && presentation == intent.presentation &&
            catalog?.cards.filter({ $0.slug == intent.card.slug }) == [intent.card] &&
            inventory?.permitsDisconnect(slug: intent.card.slug, account: intent.account) == true
    }

    private func removeAccount(_ intent: RemovalIntent) {
        guard canAuthorize, permitsRemoval(intent) else { return }
        let pending = ConnectorRemovalReadback(slug: intent.card.slug, accountID: intent.account.id)
        readback = pending
        Task { @MainActor in
            let acknowledged = await session.disconnectConnectorAccount(intent.card, account: intent.account, in: scope) {
                isCurrent(intent.presentation) && readback?.nonce == pending.nonce && permitsRemoval(intent)
            }
            guard session.connectorScope == scope, readback?.nonce == pending.nonce else { return }
            readback?.acknowledged = acknowledged == true
            await load(statusOnly: catalog != nil)
        }
    }

    private func load(statusOnly: Bool = false) async {
        let pending = readback
        guard isCurrent(presentation),
              ConnectorAuthorizationPolicy.canRefresh(active: mutation, confirming: pending?.confirming, refreshing: refreshing)
        else { return }
        retireInventory()
        let token = presentation
        refreshing = true
        defer {
            if presentation == token {
                refreshing = false
                loading = false
                if let pending, isCurrent(token), readback?.nonce == pending.nonce {
                    readback = nil
                    if !pending.confirmed(by: inventory) {
                        inventory = nil
                        if session.actionError == nil {
                            session.actionError = AppLanguage.message("Could not confirm this action. Refresh and check the source before trying again.")
                        }
                    }
                }
            }
        }
        if !statusOnly {
            let fetched = await session.loadConnectorCatalog(in: scope)
            guard isCurrent(token) else { return }
            catalog = fetched
        }
        guard catalog != nil else {
            inventory = nil
            credentialStoreUnreadable = false
            return
        }
        let response = await session.loadAllConnectorStatuses(in: scope)
        guard isCurrent(token) else { return }
        guard let response else {
            aliasCard = nil; alias = ""
            inventory = nil
            credentialStoreUnreadable = false
            return
        }
        credentialStoreUnreadable = !response.isAuthoritative || (response.configured && !response.confirmedInventory)
        guard response.confirmedInventory else {
            inventory = nil
            aliasCard = nil
            alias = ""
            return
        }
        inventory = response
    }

    private func startAuthorization(_ card: ConnectorCard, alias: String?) {
        guard canAuthorize, permits(card, additional: alias != nil) else { return }
        let token = presentation
        let nonce = UUID()
        authorization = nonce
        Task { @MainActor in
            defer { if authorization == nonce { authorization = nil } }
            await session.openConnectorAuthorization(card.slug, alias: alias, in: scope, whilePresented: {
                isCurrent(token) && authorization == nonce && permits(card, additional: alias != nil)
            }, open: { url in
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
