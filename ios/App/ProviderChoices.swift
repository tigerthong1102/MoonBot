import CompanionCore
import SwiftUI

struct AIProviderCatalog: Decodable {
    struct Entry: Decodable, Identifiable {
        let id: String
        let name: String
        let driverKind: String?
        let direct: String?
        var logo: String? = nil
        var access: String? = nil

        var api: DirectProvider? { direct.flatMap(DirectProvider.init(rawValue:)) }

        func matches(_ query: String) -> Bool {
            query.isEmpty || name.localizedStandardContains(query) || id.localizedStandardContains(query)
                || direct?.localizedStandardContains(query) == true
        }
    }

    let featured: [Entry]
    let providers: [Entry]

    static let current: Self = {
        guard let url = Bundle.main.url(forResource: "mobile-ai-providers", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let catalog = try? JSONDecoder().decode(Self.self, from: data) else {
            return Self(featured: [], providers: [])
        }
        return catalog
    }()

    var shortcuts: [Entry] {
        featured.compactMap { shortcut in
            guard let entry = providers.first(where: { $0.id == shortcut.id }) else { return nil }
            return Entry(id: shortcut.id, name: shortcut.name, driverKind: entry.driverKind, direct: entry.direct, logo: entry.logo, access: entry.access)
        }
    }

    var registrationKeys: [Entry] {
        let available = keys
        return shortcuts.compactMap { shortcut in
            let source = shortcut.id == "chatgpt" ? DirectProvider.openAI : shortcut.api
            return available.first { $0.api == source }
        }
    }

    var keys: [Entry] {
        var seen = Set<DirectProvider>()
        let ordered = providers.filter { $0.id == "openai" } + shortcuts + providers
        let known = ordered.compactMap { entry -> Entry? in
            guard let api = entry.api, seen.insert(api).inserted else { return nil }
            return Entry(id: entry.id, name: api.rawValue, driverKind: entry.driverKind, direct: api.rawValue, logo: entry.logo)
        }
        return known + DirectProvider.allCases.filter { !seen.contains($0) }.map {
            Entry(id: $0.rawValue, name: $0 == .glm ? "Z.ai" : $0.rawValue, driverKind: nil, direct: $0.rawValue, logo: $0 == .glm ? "GLM.png" : nil)
        }
    }
}

private typealias Provider = AIProviderCatalog.Entry

private struct SubscriptionGuidance: View {
    var body: some View {
        Text("Using a subscription? Connect on your computer first, then pair your phone.", tableName: "DirectChat")
            .font(CompanionType.detail)
            .foregroundStyle(Color.primary.opacity(0.72))
            .fixedSize(horizontal: false, vertical: true)
    }
}

struct ProviderChoices: View {
    @EnvironmentObject private var session: Session
    let onConnect: () -> Void
    let signIn: () -> Void
    @State private var expanded = false
    @State private var selection: Provider?

    private func pill(_ provider: Provider) -> some View {
        let asset = provider.api == .openAI ? "chatgpt" : provider.name.lowercased()
        let tint: Color = switch provider.api {
        case .claude: Color(red: 0.86, green: 0.44, blue: 0.30)
        case .deepSeek: .blue
        default: .primary
        }
        return Button { selection = provider } label: {
            HStack(spacing: CompanionSpacing.tight) {
                Image("provider_" + asset)
                    .resizable().scaledToFit().frame(width: 14, height: 14)
                    .foregroundStyle(tint).accessibilityHidden(true)
                Text(verbatim: provider.name).font(CompanionType.detail)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .foregroundStyle(.primary)
            .padding(.horizontal, CompanionSpacing.tight)
            .padding(.vertical, CompanionSpacing.tight)
            .frame(maxWidth: .infinity, minHeight: CompanionSpacing.compactControl)
            .background(.primary.opacity(0.045), in: Capsule())
            .overlay(Capsule().strokeBorder(.primary.opacity(0.13)))
            .frame(minHeight: CompanionSpacing.tapTarget)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("mobile-provider-" + provider.name)
    }

    var body: some View {
        VStack(spacing: 0) {
            Text(verbatim: "API").font(CompanionType.detail).foregroundStyle(Color.primary.opacity(0.72))
            ProviderGridLayout {
                ForEach(AIProviderCatalog.current.registrationKeys) { pill($0) }
            }
            Button { expanded = true } label: {
                Text("See more")
                    .font(CompanionType.detail.weight(.medium))
                    .foregroundStyle(ComputerHelp.actionTint)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
            }.buttonStyle(.plain)
            .accessibilityIdentifier("mobile-provider-more")
            SubscriptionGuidance()
                .accessibilityIdentifier("mobile-subscription-help")
                .padding(.bottom, CompanionSpacing.small)
            Button(action: onConnect) {
                HStack(spacing: CompanionSpacing.small) {
                    Image(systemName: "laptopcomputer").accessibilityHidden(true)
                    Text("Connect computer").fixedSize(horizontal: false, vertical: true)
                }
                .font(CompanionType.title.weight(.bold))
                .foregroundStyle(.white)
                .padding(CompanionSpacing.small)
                .frame(maxWidth: .infinity, minHeight: CompanionSpacing.primaryControl)
                .fixedSize(horizontal: false, vertical: true)
                .background(ComputerHelp.buttonBlue,
                            in: RoundedRectangle(cornerRadius: CompanionSpacing.section, style: .continuous))
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("mobile-connect-computer")
        }
        .multilineTextAlignment(.center)
        .accessibilityHidden(expanded || selection != nil)
        .sheet(item: $selection) { provider in
            DirectChatView(store: DirectKeychain(connectionID: session.connection?.id), initialProvider: provider.api)
                .id(session.clientRevision)
        }
        .sheet(isPresented: $expanded) {
            NavigationStack {
                AIConnections(onConnect: { expanded = false; onConnect() }, signIn: { expanded = false; signIn() })
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            SheetCloseButton { expanded = false }
                        }
                    }
            }
        }
    }
}

struct AIProviderLogo: View {
    let name: String
    let file: String?
    var size: CGFloat = 26

    var body: some View {
        Group {
            if name == DirectProvider.gemini.rawValue || name == DirectProvider.openRouter.rawValue {
                Image("provider_" + name.lowercased())
                    .renderingMode(.template).resizable().scaledToFit()
                    .foregroundStyle(.primary).padding(size * 0.12)
            } else if let file, let path = Bundle.main.path(forResource: file, ofType: nil, inDirectory: "mobile-provider-logos"),
               let image = UIImage(contentsOfFile: path) {
                Image(uiImage: image).resizable().scaledToFit()
                    .padding(size * 0.12).background(.white, in: Circle())
            } else {
                Text(verbatim: String(name.prefix(1)).uppercased())
                    .font(.system(size: size * 0.55, weight: .semibold, design: .rounded))
                    .frame(width: size, height: size)
                    .background(.primary.opacity(0.08), in: Circle())
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

struct AIConnectionsLink: View {
    @EnvironmentObject private var session: Session
    @EnvironmentObject private var home: ProviderHome

    var body: some View {
        NavigationLink {
            AIConnections().id(session.clientRevision)
        } label: {
            Label {
                Text("Connect AI", tableName: "DirectChat")
            } icon: { Image(systemName: "sparkles") }
            if let saved = home.available, saved.scope == session.providerHomeScope {
                Spacer()
                Text(verbatim: saved.provider.rawValue).font(CompanionType.detail).foregroundStyle(.secondary)
            }
        }
        .accessibilityIdentifier("connect-ai")
    }
}

struct ProviderGridLayout: Layout {
    static func widths(in width: CGFloat, labels: [CGFloat]) -> [CGFloat] {
        for count in [3, 2] {
            let available = width - CGFloat(count - 1) * CompanionSpacing.small
            var needed = Array(repeating: CompanionSpacing.tapTarget, count: count)
            for (index, label) in labels.enumerated() {
                needed[index % count] = max(needed[index % count], ceil(label))
            }
            guard needed.reduce(0, +) <= available else { continue }
            var remaining = available
            var result = needed
            for (offset, index) in needed.indices.sorted(by: { needed[$0] > needed[$1] }).enumerated() {
                result[index] = max(needed[index], remaining / CGFloat(count - offset))
                remaining -= result[index]
            }
            return result
        }
        return [max(0, width)]
    }

    private func metrics(_ width: CGFloat, _ views: Subviews) -> (widths: [CGFloat], height: CGFloat) {
        let widths = Self.widths(in: width, labels: views.map { $0.sizeThatFits(.unspecified).width })
        let height = views.enumerated().map { index, view in
            view.sizeThatFits(ProposedViewSize(width: widths[index % widths.count], height: nil)).height
        }.max() ?? 0
        return (widths, height)
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width.flatMap { $0.isFinite ? $0 : nil } ?? 460
        let (widths, height) = metrics(width, subviews)
        return CGSize(width: width, height: height * CGFloat((subviews.count + widths.count - 1) / widths.count))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let (widths, height) = metrics(bounds.width, subviews)
        for (index, view) in subviews.enumerated() {
            let column = index % widths.count
            let x = bounds.minX + widths.prefix(column).reduce(0, +) + CGFloat(column) * CompanionSpacing.small
            let y = bounds.minY + CGFloat(index / widths.count) * height
            view.place(at: CGPoint(x: x, y: y), anchor: .topLeading, proposal: ProposedViewSize(width: widths[column], height: height))
        }
    }
}

struct HomeAIChoices: View {
    @EnvironmentObject private var session: Session
    @Binding var enteringKey: Bool
    @Binding var showingComputers: Bool
    let showsHint: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: CompanionSpacing.row) {
            keyButton
            if showsHint {
                Group {
                    if session.connections.contains(where: { $0.serverEnvironmentId?.hasPrefix("startupbot-mobile:") != true }) {
                        Button { showingComputers = true } label: { subscriptionHint }
                    } else {
                        Button { session.beginPairing() } label: { subscriptionHint }
                    }
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("home-subscription-help")
            }
        }
        .padding(.horizontal, CompanionLayout.listInset)
        .frame(maxWidth: 520)
    }

    private var keyButton: some View {
        Button { enteringKey = true } label: {
            HStack(spacing: CompanionSpacing.small) {
                Image(systemName: "key").accessibilityHidden(true)
                Text("API key", tableName: "DirectChat")
                    .font(CompanionType.content.weight(.semibold))
            }
            .frame(maxWidth: .infinity, minHeight: CompanionSpacing.tapTarget)
            .padding(.horizontal, CompanionSpacing.small)
            .background(Color.primary.opacity(0.065), in: RoundedRectangle(cornerRadius: CompanionSpacing.row))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("home-api-key")
    }

    private var subscriptionHint: some View {
        HStack(alignment: .firstTextBaseline, spacing: CompanionSpacing.small) {
            Image(systemName: "laptopcomputer").accessibilityHidden(true)
            SubscriptionGuidance()
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, alignment: .leading)
            Image(systemName: "chevron.forward").font(.caption.weight(.semibold)).accessibilityHidden(true)
        }
        .font(CompanionType.detail)
        .foregroundStyle(Color.primary.opacity(0.72))
        .frame(minHeight: CompanionSpacing.tapTarget)
        .contentShape(Rectangle())
    }
}

struct AIConnections: View {
    var onConnect: (() -> Void)?
    var signIn: (() -> Void)?
    @EnvironmentObject private var session: Session
    @EnvironmentObject private var home: ProviderHome
    @State private var query = ""
    @State private var selection: Provider?
    @State private var paired: [Instance] = []
    @State private var expanded = false
    @State private var computerChoice = false
    private let catalog = AIProviderCatalog.current

    var body: some View {
        let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let providers = catalog.providers.filter { $0.matches(term) }
        let aliases = Set(providers.compactMap(\.api))
        let keys = catalog.keys.filter { $0.matches(term) || $0.api.map(aliases.contains) == true }
        let subscriptions = providers.filter { $0.access == "subscription" }
        let other = providers.filter { $0.access != "subscription" && $0.api == nil }
        let ready = paired.filter { term.isEmpty || ($0.displayName ?? $0.instanceId).localizedStandardContains(term) }
        List {
            if !ready.isEmpty {
                Section("Current computer") {
                    ForEach(ready) { engine in
                        NavigationLink {
                            List(engine.chatChoices(includeDefault: true).sorted(), id: \.self) { model in
                                Text(verbatim: model)
                            }.navigationTitle("Model")
                        } label: {
                            Label { Text(verbatim: engine.displayName ?? engine.instanceId) } icon: { Image(systemName: "desktopcomputer") }
                        }
                    }
                }
            }
            if !keys.isEmpty {
                Section {
                    ForEach(keys) { provider in providerRow(provider, computer: false) }
                } header: {
                    Text("API key", tableName: "DirectChat")
                        .foregroundStyle(Color.primary.opacity(0.72))
                }
            }
            if !subscriptions.isEmpty {
                Section {
                    ForEach(visiblePlans(subscriptions, filtering: !term.isEmpty)) { provider in
                        providerRow(provider, computer: true)
                    }
                    if term.isEmpty && subscriptions.count > 3 {
                        Button { expanded.toggle() } label: {
                            HStack {
                                Text("See more")
                                Spacer()
                                Image(systemName: expanded ? "chevron.up" : "chevron.down")
                            }
                            .frame(maxWidth: .infinity, minHeight: CompanionSpacing.tapTarget)
                            .contentShape(Rectangle())
                        }
                        .foregroundStyle(.secondary)
                        .accessibilityIdentifier("ai-see-more")
                    }
                } header: {
                    (Text("Subscriptions", tableName: "DirectChat") + Text(verbatim: " · ") + Text("Computer only"))
                        .foregroundStyle(Color.primary.opacity(0.72))
                }
            }
            if !other.isEmpty {
                Section {
                    ForEach(other) { provider in providerRow(provider, computer: true) }
                } header: {
                    Text("Computer").foregroundStyle(Color.primary.opacity(0.72))
                }
            }
        }
        .buttonStyle(.plain)
        .listRowSpacing(0)
        .overlay {
            if keys.isEmpty && providers.isEmpty && ready.isEmpty { ContentUnavailableView.search(text: term) }
        }
        .navigationTitle(Text("Connect AI", tableName: "DirectChat"))
        .navigationBarTitleDisplayMode(.inline)
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: Text("Search"))
        .sheet(item: $selection) { provider in
            ProviderSetup(provider: provider, onConnect: onConnect, signIn: signIn, computerChoice: computerChoice)
        }
        .onChange(of: session.providerHomeScope) { _, _ in selection = nil }
        .task(id: session.status == .live) {
            paired = []
            guard session.status == .live, session.connection != nil, !session.isMobileAccount else { return }
            let engines = await session.modelInstances()
            guard !Task.isCancelled else { return }
            paired = engines.filter { $0.hasConfirmedModelCatalog && !$0.chatChoices(includeDefault: true).isEmpty }
        }
    }

    private func visiblePlans(_ entries: [Provider], filtering: Bool) -> [Provider] {
        guard !filtering else { return entries }
        let featured = catalog.featured.map(\.id)
        let first = featured.compactMap { id in entries.first { $0.id == id } }.prefix(3)
        guard expanded else { return Array(first) }
        return Array(first) + entries.filter { entry in !first.contains { $0.id == entry.id } }
    }

    private func providerRow(_ provider: Provider, computer: Bool) -> some View {
        Button {
            computerChoice = computer
            selection = provider
        } label: {
            HStack(spacing: CompanionSpacing.row) {
                AIProviderLogo(name: provider.name, file: provider.logo)
                Text(verbatim: provider.name).foregroundStyle(.primary).multilineTextAlignment(.leading)
                Spacer()
                if !computer, let saved = home.available, saved.scope == session.providerHomeScope, saved.provider == provider.api {
                    Image(systemName: "checkmark.circle.fill").foregroundStyle(.green).accessibilityLabel(Text("Connected"))
                }
                Image(systemName: "chevron.forward").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
            }
            .frame(minHeight: CompanionSpacing.tapTarget)
            .contentShape(Rectangle())
        }
        .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
        .accessibilityIdentifier(computer ? "desktop-provider-" + provider.id : "mobile-provider-" + provider.name)
    }
}

struct ProviderSetup: View {
    let provider: AIProviderCatalog.Entry
    let onConnect: (() -> Void)?
    let signIn: (() -> Void)?
    var computerChoice = false
    @EnvironmentObject private var providerHome: ProviderHome
    @EnvironmentObject private var session: Session
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        if !computerChoice, let source = provider.api, source != .openRouter {
            DirectChatView(store: DirectKeychain(connectionID: session.connection?.id), initialProvider: source)
                .id(session.clientRevision)
        } else {
            NavigationStack {
                List {
                    if !computerChoice, let source = provider.api {
                        Section {
                            DirectChatButton(initialProvider: source) {
                                Label { Text("API key", tableName: "DirectChat") } icon: { Image(systemName: "key") }
                                    .frame(minHeight: CompanionSpacing.tapTarget)
                            }
                            if source == .openRouter {
                                if session.isMobileAccount, !session.state.planOnly, let id = session.connection?.id {
                                    NavigationLink { PersonalRouterView(connectionID: id) } label: {
                                        Label {
                                            if let scope = session.providerHomeScope, providerHome.routerConnected(for: scope) {
                                                Text("Connected")
                                            } else { Text("Sign in to your account", tableName: "StartupBotMobile") }
                                        } icon: { Image(systemName: "person.crop.circle") }
                                            .frame(minHeight: CompanionSpacing.tapTarget)
                                    }
                                    .accessibilityIdentifier("hub-openrouter")
                                } else if let signIn {
                                    Button { dismiss(); signIn() } label: {
                                        Text("Sign up or sign in", tableName: "StartupBotMobile")
                                    }
                                }
                            }
                        }
                    }
                    Section {
                        Button {
                            dismiss()
                            if let onConnect { onConnect() } else { session.beginPairing() }
                        } label: { Label("Connect computer", systemImage: "laptopcomputer") }
                        .frame(minHeight: CompanionSpacing.tapTarget)
                        .accessibilityIdentifier("provider-pair")
                        ComputerHelp()
                    } header: {
                        Text("Computer").foregroundStyle(Color.primary.opacity(0.72))
                    }
                }
                .tint(ComputerHelp.actionTint)
                .navigationTitle(Text(verbatim: provider.name))
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        SheetCloseButton { dismiss() }.accessibilityIdentifier("provider-setup-close")
                    }
                }
            }
            .presentationDetents([.large])
            .presentationDragIndicator(.visible)
        }
    }
}
