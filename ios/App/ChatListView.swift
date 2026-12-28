// Modified for StartupBot; original copyright and license retained.
import SwiftUI
import UIKit
import CompanionCore

private struct RosterSearchScope: Equatable {
    let revision: UUID
    let history: UUID
}

private struct SearchRequest: Equatable {
    let query: String
    let clearRevisions: [String: Int]
}

private enum RosterTab { case home, bots, messages, connect }
private enum RosterPage { case home, bots, search }

struct ChatListView: View {
    @EnvironmentObject private var providerHome: ProviderHome
    @EnvironmentObject private var session: Session
    @Environment(\.colorScheme) private var colorScheme
    @AppStorage(RegionalHomeCatalog.regionKey) private var homeIconRegion = RegionalHomeCatalog.automatic
    @AppStorage(RegionalHomeCatalog.variantKey) private var homeIconVariant = RegionalHomeCatalog.automatic
    @Environment(\.scenePhase) private var iconPhase
    @State private var deviceRegion = Locale.current.region?.identifier
    @ObservedObject private var chiefAvatarPreferences = ChiefAvatarPreferences.shared
    @State private var chiefTabAvatar: ChiefTabAvatarSnapshot?
    @State private var query = ""
    private var searchTerm: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var findingBot: Bool { searchTerm.hasPrefix("@") }
    @AppStorage(PrefKey.activityDetail) private var activityDetail = ActivityDetail.full.rawValue
    @State private var path = NavigationPath()
    @State private var homeDraft = ""
    @State private var homeDraftContext: HomeChatLaunch.Context?
    @State private var searchHits: [SearchHit] = []
    @State private var searching = false
    @State private var tab = RosterTab.home
    @State private var searchOrigin: RosterTab?
    @State private var searchScope: RosterSearchScope?
    private var currentScope: RosterSearchScope {
        RosterSearchScope(revision: session.clientRevision, history: session.accountWorkspaceHistoryRevision)
    }
    @State private var expandWork = false
    @State private var showingUpdates = false
    @State private var showingNewGroup = false
    @StateObject private var accountDirectory = AccountAgentDirectory()
    @State private var accountAgentSheet: AccountWorkspaceScope?
    @State private var accountGroupSheet: AccountWorkspaceScope?
    @State private var creatingBot = false
    @State private var showingNewSection = false
    @State private var expandedBots = Set<String>()
    @State private var collapsedFolders = Set<String>()
    @State private var creatingThreads = Set<String>()
    @State private var managingThreads: Chat?
    @FocusState private var searchFocused: Bool
    @FocusState private var homeComposerFocused: Bool

    var body: some View {
        NavigationStack(path: $path) {
            presentedRoster
        }
        .onChange(of: providerHome.opening) { _, _ in
            guard providerHome.active?.scope == session.providerHomeScope, providerHome.active != nil else { return }
            closeSearch()
            path = NavigationPath()
            tab = .home
        }
    }

    private var rosterTabs: some View {
        TabView(selection: $tab) {
            searchablePage(.home) { roster(.home) }
                .tabItem {
                    Label { Text("Home", tableName: "ThreadShortcuts") } icon: {
                        Image(uiImage: regionalHomeTabImage).renderingMode(.original)
                    }
                        .labelStyle(.iconOnly)
                        .accessibilityLabel(Text("Home", tableName: "ThreadShortcuts"))
                        .accessibilityIdentifier("home-tab")
                }
                .tag(RosterTab.home)
            searchablePage(.bots) { roster(.bots) }
                .tabItem {
                    Label {
                        Text(verbatim: "AI Agents")
                    } icon: {
                        if let image = chiefTabImage { Image(uiImage: image).renderingMode(.original) }
                        else { Image(systemName: "person.crop.circle") }
                    }
                }
                .tag(RosterTab.bots)
            if let origin = PersonalInboxView.origin {
                searchablePage(.messages) {
                    VStack(spacing: 0) {
                        sectionHeader(Text("Messages"))
                        PersonalInboxView(origin: origin).background { ChatPaperView() }
                    }
                }
                    .tabItem {
                        Label("Messages", image: "MessagesCrest")
                            .labelStyle(.iconOnly)
                            .accessibilityLabel("Messages")
                            .accessibilityIdentifier("messages-tab")
                    }
                    .tag(RosterTab.messages)
            }
            searchablePage(.connect) {
                VStack(spacing: 0) {
                    sectionHeader(Text("Connect"))
                    ConnectionHub {
                        Haptics.selection()
                        showingUpdates = true
                    }
                    .id(session.connection?.id)
                }
            }
            .tabItem {
                Label { Text("Connect") } icon: {
                    Image(uiImage: RegionalHomeIconRenderer.link).renderingMode(.template)
                }
                    .labelStyle(.iconOnly)
                    .accessibilityLabel("Connect")
                    .accessibilityIdentifier("utility-hub-tab")
            }
            .tag(RosterTab.connect)
        }
    }

    private var rosterWithShopNotices: some View {
        VStack(spacing: 0) {
            if session.isMobileAccount && session.status != .unauthorized && session.status != .unpaired {
                ZaloAttentionBanner(revision: session.clientRevision).id(session.clientRevision)
            }
            rosterTabs
        }
    }

    private var activeRoster: some View {
        rosterWithShopNotices
            .toolbar(.hidden, for: .navigationBar)
            .onReceive(NotificationCenter.default.publisher(for: NSLocale.currentLocaleDidChangeNotification)) { _ in
                deviceRegion = Locale.current.region?.identifier
            }
            .task(id: iconPhase == .active && session.status == .live && session.isMobileAccount ? session.clientRevision : nil) {
                guard iconPhase == .active, session.status == .live, session.isMobileAccount else { return }
                while !Task.isCancelled {
                    await session.refreshIcons()
                    do { try await Task.sleep(for: .seconds(60)) } catch { return }
                }
            }
            .task(id: chiefTabScope) { [scope = chiefTabScope] in await loadChiefTabAvatar(scope) }
            .task(id: session.accountWorkspaceScope) { [scope = session.accountWorkspaceScope] in
                await accountDirectory.refresh(session, scope: scope)
            }
            .onChange(of: session.accountWorkspaceIdentity) { _, identity in
                accountDirectory.updateIdentity(identity)
                accountAgentSheet = nil; accountGroupSheet = nil
            }
            .onChange(of: tab) { _, _ in
                homeComposerFocused = false
                closeSearch()
            }
            .onChange(of: searchOrigin) { _, next in
                if next != nil { homeComposerFocused = false }
            }
            .onChange(of: session.connection?.id) { _, _ in closeSearch() }
    }

    private var routedRoster: some View {
        activeRoster
            .navigationDestination(for: Chat.self) { ChatView(chat: $0).id(session.localDrafts).id(session.localDrafts?.enabled == true ? session.clientRevision : nil) }
            .navigationDestination(for: HomeChatLaunch.self) { HomeChatDestination(launch: $0) }
            .navigationDestination(for: AccountGroupRoute.self) { route in
                AccountGroupDestination(directory: accountDirectory, route: route)
            }
            .onChange(of: homeDraft) { previous, next in
                if next.isEmpty { homeDraftContext = nil }
                else if previous.isEmpty { homeDraftContext = session.homeLaunchContext }
            }
            .onChange(of: currentScope) { _, _ in
                closeSearch()
                homeDraft = ""
                homeDraftContext = nil
            }
            .onChange(of: session.connection?.id) { _, _ in homeDraft = ""; homeDraftContext = nil }
            .onChange(of: session.status) { _, status in
                if status == .unauthorized || status == .unpaired { homeDraft = ""; homeDraftContext = nil }
            }
            .onChange(of: session.notificationChat) { _, chat in
                guard let chat else { return }
                path.append(chat)
                session.consumeNotificationChat()
            }
            .task {
                if let chat = session.notificationChat {
                    path.append(chat)
                    session.consumeNotificationChat()
                }
            }
#if DEBUG
            .task {
                if ProcessInfo.processInfo.arguments.contains("-open-new-section") {
                    showingNewSection = true
                }
                if ProcessInfo.processInfo.arguments.contains("-open-first"),
                   path.isEmpty, let first = chats.first {
                    path.append(first.chat)
                }
            }
#endif
    }

    private var presentedRoster: some View {
        routedRoster
            .sheet(isPresented: $showingUpdates) {
                UpdatesSheet { chat in
                    showingUpdates = false
                    path.append(chat)
                }
            }
            .sheet(isPresented: $showingNewGroup) {
                NewGroupSheet { room in
                    showingNewGroup = false
                    path.append(Chat.room(room))
                }
            }
            .sheet(item: $accountAgentSheet) { scope in
                AccountAgentCreateSheet(directory: accountDirectory, scope: scope) { bot in
                    guard scope == session.accountWorkspaceScope else { return }
                    accountAgentSheet = nil
                    path.append(Chat.bot(bot))
                }
            }
            .sheet(item: $accountGroupSheet) { scope in
                AccountGroupCreateSheet(directory: accountDirectory, scope: scope) { group in
                    guard scope == session.accountWorkspaceScope else { return }
                    accountGroupSheet = nil
                    path.append(AccountGroupRoute(scope: scope, id: group.id, threadID: group.threadId))
                }
            }
            .sheet(isPresented: $showingNewSection) {
                NewSectionSheet()
            }
            .sheet(item: $managingThreads) { chat in
                TaskManagerView(chat: chat) { threadId in
                    guard let bot = session.state.bot(forThread: threadId) else { return }
                    managingThreads = nil
                    path.append(Chat.bot(bot))
                }
            }
            .task(id: SearchRequest(query: query, clearRevisions: session.state.clearRevisions)) {
                searchHits = []
                let expected = query
                guard let scope = searchScope, scope == currentScope, !findingBot, searchTerm.count >= 2 else {
                    searching = false
                    return
                }
                searching = true
                defer {
                    if query == expected { searching = false }
                }
                try? await Task.sleep(for: .milliseconds(250))
                guard !Task.isCancelled, scope == currentScope, searchScope == scope, query == expected else { return }
                let hits = await session.search(searchTerm)
                guard !Task.isCancelled, scope == currentScope, searchScope == scope, query == expected else { return }
                searchHits = hits
            }
    }

    private var regionalHomeTabImage: UIImage {
        let catalog = RegionalHomeCatalog.bundled
        let variant = session.accountHome ?? homeIconVariant
        let region = session.accountHomeRegion ?? homeIconRegion
        return RegionalHomeIconRenderer.home(catalog.design(override: region, deviceRegion: deviceRegion,
                                                              variant: variant),
                                             dark: colorScheme == .dark)
    }

    private var chiefTabScope: AvatarImageScope? {
        guard let chief = session.homeChief,
              let identity = session.chiefAvatarIdentity(for: chief) else { return nil }
        let style = chiefAvatarPreferences.style(for: chief, identity: identity, mobile: session.isMobileAccount)
        return session.avatarScope(for: chief, style: style)
    }

    private var chiefTabImage: UIImage? {
        if session.homeChief == nil, let body = session.accountMascot {
            return ChiefTabAvatarRenderer.mascot(.init(crop: .mascot, url: nil, body: body, color: "chrome"))
        }
        if let scope = chiefTabScope, chiefTabAvatar?.scope == scope { return chiefTabAvatar?.image }
        return ChiefTabAvatarRenderer.brand
    }

    private func loadChiefTabAvatar(_ scope: AvatarImageScope?) async {
        chiefTabAvatar = nil
        guard let scope, scope == chiefTabScope, let chief = session.homeChief else { return }
        if let fallback = ChiefTabAvatarRenderer.mascot(scope.style) {
            chiefTabAvatar = ChiefTabAvatarSnapshot(scope: scope, image: fallback)
        }
        guard scope.style.crop != .mascot, scope.style.url != nil else { return }
        let data = await session.avatarData(for: chief)
        guard !Task.isCancelled, scope == chiefTabScope, let data,
              let image = ChiefTabAvatarRenderer.attachment(data, crop: scope.style.crop) else { return }
        chiefTabAvatar = ChiefTabAvatarSnapshot(scope: scope, image: image)
    }

    private func roster(_ page: RosterPage) -> some View {
        GeometryReader { geo in
            VStack(spacing: 0) {
                if page == .search { searchBar } else { header(page) }
                if page != .home || session.homeChief != nil { StatusBanner() }
                MobileChatButton(visible: offerStandalone, offerSavedAccounts: true)
                    .padding(.horizontal, 16)

                if page == .home, let active = providerHome.active, active.scope == session.providerHomeScope {
                    ProviderHomeContent(source: active)
                } else if page == .home {
                    homePage
                } else {
                    ScrollView {
                        LazyVStack(alignment: .leading, spacing: 0) {
                            if page != .search || query.isEmpty {
                                if awaitingWorkspace {
                                    if session.status == .connecting {
                                        ProgressView("Connecting…").frame(maxWidth: .infinity).padding()
                                    }
                                    ForEach(Array(session.loadingWork.enumerated()), id: \.offset) { _, label in
                                        Text(verbatim: label).lineLimit(2).padding(.vertical, 6).padding(.horizontal, CompanionSpacing.section)
                                    }
                                } else {
                                    rosterSections
                                }
                            } else {
                                if !findingBot && !searchHits.isEmpty {
                                    HStack {
                                        sectionLabel(Text("Messages"))
                                        Spacer()
                                        if searching { ProgressView().controlSize(.small) }
                                    }
                                    .padding(.top, 10)
                                    .padding(.bottom, 4)

                                    ForEach(searchHits) { hit in
                                        Button {
                                            guard let scope = searchScope, scope == currentScope else { return }
                                            Task {
                                                guard scope == currentScope, searchScope == scope else { return }
                                                if let chat = await session.open(hit), scope == currentScope, searchScope == scope {
                                                    Haptics.selection()
                                                    path.append(chat)
                                                }
                                            }
                                        } label: {
                                            SearchHitRow(
                                                hit: hit,
                                                knownMessage: session.state.messages[hit.threadId]?.first { $0.id == hit.messageId }
                                            )
                                        }
                                        .buttonStyle(.plain)
                                        .padding(.horizontal, 16)
                                    }
                                } else if searching && !findingBot {
                                    ProgressView()
                                        .controlSize(.small)
                                        .frame(maxWidth: .infinity)
                                        .padding(.top, 24)
                                }

                                if !chats.isEmpty {
                                    sectionLabel(findingBot ? Text("Bots") : Text("Threads"))
                                        .padding(.top, 14)
                                        .padding(.bottom, 4)
                                    botRows(chats)
                                }
                            }
                        }
                        .padding(.bottom, 12)
                    }
                    .scrollDismissesKeyboard(.immediately)
                    .refreshable {
                        await session.refresh()
                        if session.isMobileAccount { await accountDirectory.refresh(session, scope: session.accountWorkspaceScope) }
                    }
                    .overlay {
                        if page != .home && query.isEmpty && session.isMobileAccount && session.state.planOnly,
                           let id = session.connection?.id {
                            PlanChatLink(connectionID: id).buttonStyle(.borderedProminent)
                        } else if page != .home && rosterIsEmpty && (!query.isEmpty || session.status == .live) {
                            ContentUnavailableView(
                                query.isEmpty ? "No bots yet" : "Nothing matches",
                                systemImage: query.isEmpty ? "bubble.left.and.bubble.right" : "magnifyingglass",
                                description: Text(
                                    query.isEmpty
                                        ? "Bots you create on your computer show up here."
                                        : "No thread matches \u{201C}\(query)\u{201D}."
                                )
                            )
                        }
                    }
                }
            }
            .frame(maxWidth: CompanionLayout.rosterWidth, maxHeight: .infinity, alignment: .top)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            .overlay(alignment: .top) {
                if CompanionLayout.supportsIslandPresentation {
                    NeedsYouIsland(
                        update: session.status == .live ? session.state.updates.first { $0.kind == .needsYou } : nil,
                        hasIsland: IslandGeometry.hasIsland(topInset: geo.safeAreaInsets.top)
                    ) { chat in path.append(chat) }
                }
            }
        }
    }

    private var homePage: some View {
        Group {
            if let connection = session.connection, !awaitingWorkspace {
                HomeChats(store: ThreadShortcuts(connection), activity: activity)
            } else {
                GeometryReader { geometry in
                    ScrollView {
                        VStack(spacing: CompanionSpacing.small) {
                            HomeChiefWelcome()
                            ForEach(Array(session.loadingWork.enumerated()), id: \.offset) { _, label in
                                Text(verbatim: label).font(.footnote).foregroundStyle(.secondary)
                                    .lineLimit(2).padding(.horizontal, CompanionLayout.listInset)
                            }
                        }
                        .frame(minHeight: geometry.size.height)
                    }
                    .scrollDismissesKeyboard(.interactively)
                    .refreshable { await session.refresh() }
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .contentShape(Rectangle())
        .simultaneousGesture(TapGesture().onEnded { homeComposerFocused = false })
        .safeAreaInset(edge: .bottom, spacing: 0) {
            HomeChatStarter(focused: $homeComposerFocused, draft: $homeDraft, draftContext: $homeDraftContext) { path.append($0) }
        }
    }

    private func header(_ page: RosterPage) -> some View {
        return HStack(spacing: 8) {
            RosterShortcuts { path.append($0) }
            if page == .home, providerHome.active == nil { HomeSourceButton() }
            VStack(spacing: 2) {
                if page != .home {
                    Text(verbatim: "AI Agents")
                        .font(CompanionType.title)
                        .lineLimit(1)
                }
                if page != .home && !session.isMobileAccount {
                    headerSubtitle
                        .font(CompanionType.detail)
                        .foregroundStyle(Color.secondary)
                        .lineLimit(1)
                        .accessibilityIdentifier("paired-computer-status")
                }
            }
            .frame(maxWidth: .infinity)
            createButton
            searchButton
            NavigationLink { SettingsView() } label: {
                Image(systemName: "gearshape")
                    .font(.system(size: 18, weight: .medium))
                    .foregroundStyle(Color.primary)
                    .frame(width: 44, height: 44)
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .glassCapsule()
            .accessibilityLabel("Settings")
        }
        .padding(.horizontal, CompanionSpacing.row)
        .padding(.top, CompanionSpacing.tight)
        .padding(.bottom, CompanionSpacing.row)
    }

    @ViewBuilder
    private func searchablePage<Content: View>(_ page: RosterTab, @ViewBuilder content: () -> Content) -> some View {
        let active = searchOrigin == page && searchScope == currentScope
        ZStack {
            content()
                .opacity(active ? 0 : 1)
                .allowsHitTesting(!active)
                .accessibilityHidden(active)
            if active {
                roster(.search)
                    .onAppear { searchFocused = true }
            }
        }
    }

    private var searchButton: some View {
        GlassButton(systemImage: "magnifyingglass") {
            Haptics.selection()
            searchScope = currentScope
            searchOrigin = tab
        }
        .accessibilityLabel("Search threads")
        .accessibilityIdentifier("open-roster-search")
    }

    private func closeSearch() {
        searchFocused = false
        searchOrigin = nil
        searchScope = nil
        query = ""
        searchHits = []
        searching = false
    }

    private func sectionHeader(_ title: Text) -> some View {
        HStack {
            title.font(CompanionType.title).accessibilityAddTraits(.isHeader)
            Spacer()
            searchButton
        }
        .padding(.horizontal, CompanionLayout.listInset)
        .padding(.vertical, CompanionSpacing.tight)
        .frame(maxWidth: CompanionLayout.rosterWidth)
    }

    private var offerStandalone: Bool {
        guard !session.isMobileAccount else { return false }
        switch session.status {
        case .connecting: return session.state.cursor == nil
        case .offline: return true
        default: return false
        }
    }

    private var headerSubtitle: Text {
        let name = Text(verbatim: session.connection?.name ?? "")
        let separator = Text(verbatim: " · ")
        switch session.status {
        case .live: return name + separator + Text("Connected")
        case .connecting: return name + separator + Text("Connecting…")
        case .offline: return name + separator + Text("Offline")
        case .unauthorized, .unpaired: return Text("Not paired")
        }
    }


    private var awaitingWorkspace: Bool {
        session.state.cursor == nil && rosterIsEmpty && session.status != .live
    }

    @ViewBuilder
    private var rosterSections: some View {
        if !session.isMobileAccount {
            let work = session.state.updates.filter { $0.kind != .toReview }
            let overview = reviewOverview(work) { update -> String? in
                if update.kind == .needsYou { return nil }
                switch update.chat {
                case let .bot(bot): return "bot:\(bot.id)"
                case let .room(room): return "room:\(room.id)"
                }
            }
            ForEach([ChatUpdate.Kind.needsYou, .working], id: \.rawValue) { kind in
                let items = (expandWork ? work : overview).filter { $0.kind == kind }
                if !items.isEmpty {
                    sectionLabel(kind == .needsYou ? Text("Needs you") : Text("Working"))
                        .padding(.vertical, 6)
                    ForEach(items) { update in
                        NavigationLink(value: update.chat) {
                            HStack(spacing: CompanionSpacing.row) {
                                VStack(alignment: .leading, spacing: 3) {
                                    let title = update.chat.threadTitle
                                    Text(verbatim: title.isEmpty ? update.chat.name : title)
                                        .font(CompanionType.content.weight(.medium))
                                        .lineLimit(2)
                                    if !title.isEmpty && title != update.chat.name {
                                        Text(verbatim: update.chat.name)
                                            .font(CompanionType.content)
                                            .foregroundStyle(Color.primary.opacity(0.68))
                                            .lineLimit(1)
                                    }
                                }
                                .multilineTextAlignment(.leading)
                                Spacer(minLength: 0)
                                Image(systemName: "chevron.forward")
                                    .font(CompanionType.detail.weight(.semibold))
                                    .foregroundStyle(Color.secondary)
                                    .accessibilityHidden(true)
                            }
                            .padding(.vertical, 8)
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .padding(.horizontal, CompanionSpacing.section)
                    }
                }
            }
            if overview.count < work.count {
                Button { expandWork.toggle() } label: {
                    Label("More", systemImage: expandWork ? "chevron.up" : "chevron.down")
                }.padding(.horizontal, CompanionSpacing.section)
            }
        }
        if let chief = session.state.unsectionedChief {
            botRows(summaries(for: [chief]))
        }

        let pinned = summaries(for: session.state.pinnedBots)
        if !pinned.isEmpty {
            sectionLabel(Text("Pinned"))
                .padding(.top, 2)
                .padding(.bottom, 4)
            botRows(pinned)
        }

        if !session.isMobileAccount {
            channelsStrip(
                title: "Groups",
                rooms: session.state.unsectionedChannels,
                showsCreate: true
            )
        }
        else if let certified = accountDirectory.current(session), let groups = certified.groups?.groups, !groups.isEmpty {
            VStack(alignment: .leading, spacing: CompanionSpacing.tight) {
                sectionLabel(Text("Groups"))
                ForEach(groups) { group in
                    NavigationLink(value: AccountGroupRoute(scope: certified.scope, id: group.id, threadID: group.threadId)) {
                        HStack(spacing: CompanionSpacing.row) {
                            Image(systemName: "person.2.fill")
                                .font(.body.weight(.medium))
                                .frame(width: CompanionSpacing.tapTarget)
                                .foregroundStyle(.secondary)
                            VStack(alignment: .leading, spacing: 3) {
                                Text(verbatim: group.name).font(CompanionType.content.weight(.semibold)).foregroundStyle(.primary)
                                let names = group.memberIds.compactMap { id in certified.agents.bots.first(where: { $0.id == id })?.name }
                                if !names.isEmpty { Text(verbatim: names.joined(separator: " · ")).font(CompanionType.detail).foregroundStyle(Color.primary.opacity(0.68)).lineLimit(1) }
                            }
                            Spacer()
                            if group.busy { ProgressView().controlSize(.small) }
                            Image(systemName: "chevron.forward").font(CompanionType.detail).foregroundStyle(.secondary).accessibilityHidden(true)
                        }
                        .frame(minHeight: CompanionSpacing.primaryControl)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("account-group-" + group.id)
                    .padding(.horizontal, CompanionLayout.listInset)
                }
            }
        }

        if !session.state.botChats.isEmpty {
            channelsStrip(title: "Bot threads", rooms: session.state.botChats, showsCreate: false)
        }

        let unsectioned = summaries(for: session.state.unsectionedBots)
        if !unsectioned.isEmpty {
            if !session.state.pinnedBots.isEmpty || !session.state.botChats.isEmpty || !session.isMobileAccount {
                sectionLabel(Text("Bots"))
                    .padding(.top, CompanionSpacing.section)
                    .padding(.bottom, 4)
            }
            botRows(unsectioned)
        }

        ForEach(session.state.sidebarSections) { section in
            VStack(alignment: .leading, spacing: 0) {
                sectionLabel(Text(verbatim: section.name))
                    .padding(.top, CompanionSpacing.section)
                    .padding(.bottom, section.chiefs.isEmpty && !section.channels.isEmpty ? 10 : 4)
                if !section.chiefs.isEmpty {
                    botRows(summaries(for: section.chiefs))
                }
                if !section.channels.isEmpty {
                    channelTiles(section.channels, showsCreate: false)
                        .padding(.top, section.chiefs.isEmpty ? 0 : 8)
                        .padding(.bottom, section.bots.isEmpty ? 4 : 8)
                }
                botRows(summaries(for: section.bots))
            }
        }
    }

    private func channelsStrip(title: LocalizedStringKey, rooms: [Room], showsCreate: Bool) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            sectionLabel(Text(title))
            channelTiles(rooms, showsCreate: showsCreate)
        }
        .padding(.top, 2)
    }

    private func channelTiles(_ rooms: [Room], showsCreate: Bool) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(rooms) { room in
                    NavigationLink(value: Chat.room(room)) {
                        GroupTile(room: room)
                    }
                    .buttonStyle(.plain)
                }
                if showsCreate {
                    Button {
                        Haptics.selection()
                        showingNewGroup = true
                    } label: {
                        GroupTile(room: nil)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("New group")
                }
            }
            .padding(.horizontal, 16)
        }
    }

    @ViewBuilder
    private func botRows(_ rows: [ChatSummary]) -> some View {
        ForEach(Array(rows.enumerated()), id: \.element.id) { index, summary in
            VStack(spacing: 0) {
                NavigationLink(value: summary.chat) {
                    ChatRow(
                        chat: summary.chat,
                        preview: summary.preview,
                        at: summary.lastActivity,
                        state: MausState.forChat(summary.chat, in: session.state),
                        waiting: waitingChats.contains(summary.chat.id),
                        last: index == rows.count - 1
                    )
                }
                .buttonStyle(.plain)
                if !findingBot, case let .bot(bot) = summary.chat {
                    BotThreadTree(
                        botID: bot.id, query: $query,
                        expanded: Binding(
                            get: { expandedBots.contains(bot.id) },
                            set: { value in
                                if value { expandedBots.insert(bot.id) } else { expandedBots.remove(bot.id) }
                            }
                        ),
                        collapsedFolders: $collapsedFolders,
                        creating: Binding(
                            get: { creatingThreads.contains(bot.id) },
                            set: { value in
                                if value { creatingThreads.insert(bot.id) } else { creatingThreads.remove(bot.id) }
                            }
                        )
                    ) { chat in
                        path.append(chat)
                    } manage: { chat in
                        managingThreads = chat
                    }
                }
            }
        }
    }


    private var searchBar: some View {
        HStack(spacing: 8) {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                TextField("Search threads", text: $query, prompt: Text("Search · @ for bots"))
                    .accessibilityIdentifier("roster-search")
                    .submitLabel(.search)
                    .onSubmit { searchFocused = false }
                    .autocorrectionDisabled()
                    .focused($searchFocused)
                if !query.isEmpty {
                    Button { query = "" } label: {
                        Image(systemName: "xmark.circle.fill")
                            .foregroundStyle(.secondary)
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .accessibilityLabel("Clear")
                }
            }
            .padding(.leading, 16)
            .padding(.trailing, query.isEmpty ? 16 : 0)
            .frame(minHeight: 48)
            .glassCapsule()

            Button(action: closeSearch) {
                Text("Cancel").padding(.horizontal, 12)
                    .frame(minHeight: 48)
                    .contentShape(Capsule())
            }
            .glassCapsule()
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
    }

    @ViewBuilder
    private var createButton: some View {
        if (session.isMobileAccount ? !session.state.planOnly : session.canAdminister) {
            Menu {
                if session.isMobileAccount {
                    Button("New thread", systemImage: "square.and.pencil", action: createBot)
                        .disabled(creatingBot)
                    if let certified = accountDirectory.current(session) {
                        if certified.agents.separateAgentCreation {
                            Button { accountAgentSheet = certified.scope } label: {
                                Label { Text("New AI Agent", tableName: "AccountWorkspace") } icon: { Image(systemName: "person.crop.circle.badge.plus") }
                            }
                            .accessibilityIdentifier("account-agent-new")
                        }
                        if certified.groups?.supported == true {
                            Button("New group", systemImage: "person.2") { accountGroupSheet = certified.scope }
                                .disabled(certified.agents.bots.filter { $0.hidden != true }.count < 2 && accountDirectory.pendingGroup == nil)
                                .accessibilityIdentifier("account-group-new")
                        }
                    }
                } else {
                    Button("New bot", systemImage: "person.crop.circle.badge.plus", action: createBot)
                        .disabled(creatingBot)
                    Button("New group", systemImage: "person.2") { showingNewGroup = true }
                    Menu {
                        ForEach(session.state.bots.filter { $0.hidden != true }) { bot in
                            Button(bot.name) { createConversation(for: bot) }
                                .disabled(creatingThreads.contains(bot.id))
                        }
                    } label: {
                        Label("New thread", systemImage: "bubble.left")
                    }
                    .disabled(!hasVisibleBots)
                    Button("New section", systemImage: "folder.badge.plus", action: openNewSection)
                        .disabled(!hasVisibleBots)
                }
            } label: {
                Image(systemName: "plus")
                    .font(.system(size: 18, weight: .medium))
                    .foregroundStyle(.primary)
                    .frame(width: 44, height: 44)
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .glassCapsule()
            .accessibilityLabel("Create")
            .accessibilityIdentifier("agents-create-menu")
        }
    }

    private var hasVisibleBots: Bool {
        session.state.bots.contains { $0.hidden != true }
    }

    private func createConversation(for bot: Bot) {
        guard !creatingThreads.contains(bot.id) else { return }
        creatingThreads.insert(bot.id)
        Task {
            defer { creatingThreads.remove(bot.id) }
            if let created = await session.createTask(for: bot, title: nil) {
                Haptics.success()
                path.append(Chat.bot(created))
            }
        }
    }

    private func openNewSection() {
        Haptics.selection()
        showingNewSection = true
    }

    private func createBot() {
        guard !creatingBot else { return }
        creatingBot = true
        Task {
            defer { creatingBot = false }
            if let bot = await session.createBot() {
                Haptics.success()
                path.append(Chat.bot(bot))
            }
        }
    }

    private var activity: ActivityDetail { ActivityDetail(rawValue: activityDetail) ?? .full }

    private var chats: [ChatSummary] {
        let all = session.state.chatSummaries(activity: activity)
        guard !query.isEmpty else {
            return all.filter { if case .bot = $0.chat { return true } else { return false } }
        }
        let options: String.CompareOptions = [.caseInsensitive, .diacriticInsensitive]
        if findingBot {
            let name = String(searchTerm.dropFirst()).trimmingCharacters(in: .whitespaces)
            return all.compactMap { row -> (ChatSummary, Int)? in
                guard case .bot = row.chat else { return nil }
                if name.isEmpty { return (row, 0) }
                guard let range = row.chat.name.range(of: name, options: options) else { return nil }
                let score = range.lowerBound == row.chat.name.startIndex ? (range.upperBound == row.chat.name.endIndex ? 0 : 1) : 2
                return (row, score)
            }.sorted { $0.1 < $1.1 }.map { $0.0 }
        }
        return all.filter { row in
            if case .room = row.chat, row.chat.name.range(of: searchTerm, options: options) != nil { return true }
            return row.chat.subtitle.localizedCaseInsensitiveContains(searchTerm)
                || row.preview.localizedCaseInsensitiveContains(searchTerm)
                || matchesThread(row.chat)
        }
    }

    private func matchesThread(_ chat: Chat) -> Bool {
        guard case let .bot(bot) = chat else { return false }
        return !bot.localizedThreadGroups(matching: query).isEmpty
    }

    private func summaries(for bots: [Bot]) -> [ChatSummary] {
        let ids = Set(bots.map(\.id))
        return session.state.chatSummaries(activity: activity).filter { summary in
            if case let .bot(bot) = summary.chat { return ids.contains(bot.id) }
            return false
        }
    }

    private var waitingChats: Set<String> {
        Set(session.state.pendingApprovals.compactMap { session.state.chat(forThread: $0.threadId)?.id })
    }

    private var rosterIsEmpty: Bool {
        if query.isEmpty {
            return session.state.bots.allSatisfy { $0.hidden == true } && session.state.rooms.isEmpty && (accountDirectory.current(session)?.groups?.groups.isEmpty != false)
        }
        return chats.isEmpty && searchHits.isEmpty && !searching
    }

    private func sectionLabel(_ text: Text) -> some View {
        text
            .textCase(.uppercase)
            .font(CompanionType.detail.weight(.semibold))
            .tracking(0.4)
            .foregroundStyle(Color.secondary)
            .padding(.horizontal, CompanionSpacing.section)
    }
}

struct GroupTile: View {
    let room: Room?
    @EnvironmentObject private var session: Session

    var body: some View {
        VStack(spacing: 7) {
            ZStack {
                if let room {
                    Circle().fill(Color.secondary.opacity(0.14))
                    let bots = memberBots(room)
                    if let first = bots.first {
                        BotAvatarView(bot: first, size: 34, state: .happy, animated: false)
                            .offset(x: -9, y: -6)
                    }
                    if bots.count > 1 {
                        BotAvatarView(bot: bots[1], size: 30, state: .happy, animated: false)
                            .padding(2)
                            .background(Circle().fill(Color(uiColor: .systemBackground)))
                            .offset(x: 11, y: 9)
                    }
                    if room.unread {
                        Circle()
                            .fill(MausPalette.color("blue"))
                            .frame(width: 10, height: 10)
                            .overlay(Circle().stroke(Color(uiColor: .systemBackground), lineWidth: 2))
                            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topTrailing)
                            .padding(3)
                    }
                } else {
                    Circle()
                        .strokeBorder(style: StrokeStyle(lineWidth: 1.5, dash: [4, 4]))
                        .foregroundStyle(Color.secondary.opacity(0.6))
                    Image(systemName: "plus")
                        .font(.system(size: 22, weight: .medium))
                        .foregroundStyle(Color.secondary)
                }
            }
            .frame(width: 64, height: 64)

            (room.map { Text(verbatim: $0.name) } ?? Text("New group"))
                .font(CompanionType.detail.weight(.medium))
                .foregroundStyle(room == nil ? Color.secondary : Color.primary)
                .lineLimit(1)
        }
        .frame(width: 76)
        .contentShape(Rectangle())
    }

    private func memberBots(_ room: Room) -> [Bot] {
        room.memberIds.compactMap { session.state.bot($0) }
    }
}

struct ChatRow: View {
    let chat: Chat
    let preview: String
    let at: Double
    var state: MausState = .idle
    var waiting = false
    var last = false

    var body: some View {
        HStack(alignment: .top, spacing: 0) {
            ZStack {
                if chat.unread && !chat.busy {
                    Circle()
                        .fill(MausPalette.color(chat.color))
                        .frame(width: 10, height: 10)
                }
            }
            .frame(width: 22)
            .frame(maxHeight: .infinity)

            HStack(alignment: .top, spacing: CompanionSpacing.row) {
                ChatAvatarView(chat: chat, size: 52, state: state, animated: state.showsActivity)
                    .padding(.top, 12)

                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 8) {
                        Text(chat.name)
                            .font(CompanionType.title)
                            .foregroundStyle(Color.primary)
                            .lineLimit(1)
                            .layoutPriority(1)

                        if !chat.subtitle.isEmpty {
                            Text(chat.subtitle)
                                .font(CompanionType.detail)
                                .foregroundStyle(Color.secondary)
                                .lineLimit(1)
                                .padding(.horizontal, 8)
                                .padding(.vertical, 3)
                                .background(Capsule().fill(Color.secondary.opacity(0.15)))
                        }

                        Spacer(minLength: 4)

                        Text(RelativeStamp.list(at))
                            .font(CompanionType.content)
                            .foregroundStyle(Color.secondary)
                            .fixedSize()
                        Image(systemName: "chevron.right")
                            .font(CompanionType.detail.weight(.semibold))
                            .foregroundStyle(Color.secondary.opacity(0.5))
                    }

                    HStack(alignment: .top, spacing: 8) {
                        Text(preview.isEmpty ? " " : preview)
                            .font(CompanionType.content)
                            .foregroundStyle(Color.secondary)
                            .lineLimit(1)

                        Spacer(minLength: 0)

                        if chat.busy {
                            ProgressView().controlSize(.mini).padding(.top, 3)
                        }
                    }

                    if waiting {
                        Label("Waiting on you", systemImage: "hand.raised.fill")
                            .font(CompanionType.detail.weight(.semibold))
                            .foregroundStyle(.white)
                            .padding(.horizontal, 9)
                            .padding(.vertical, 4)
                            .background(Capsule().fill(MausPalette.color(chat.color)))
                            .padding(.top, 4)
                    }
                }
                .padding(.vertical, 12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .overlay(alignment: .bottom) {
                    if !last { Divider() }
                }
            }
            .padding(.trailing, 16)
        }
        .padding(.leading, 6)
        .contentShape(Rectangle())
    }
}

struct StatusBanner: View {
    @EnvironmentObject private var session: Session

    var body: some View {
        Group {
            switch session.status {
            case .live, .unpaired:
                EmptyView()
            case .connecting:
                banner("Connecting…", systemImage: "arrow.triangle.2.circlepath", tint: .secondary)
            case let .offline(reason):
                banner(reason, systemImage: "wifi.slash", tint: .orange)
            case .unauthorized:
                banner("This device was unpaired on the computer.", systemImage: "lock.slash", tint: .red)
            }
        }
        .animation(.default, value: session.status)
    }

    private func banner(_ text: String, systemImage: String, tint: Color) -> some View {
        Label(text, systemImage: systemImage)
            .font(.footnote)
            .foregroundStyle(tint)
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .glassCapsule(interactive: false)
            .padding(.bottom, 8)
    }
}

struct SearchHitRow: View {
    let hit: SearchHit
    var knownMessage: Message? = nil

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: hit.role == .user ? "person.fill" : "bubble.left.fill")
                .foregroundStyle(Color.secondary)
                .frame(width: 26, height: 26)
                .background(Circle().fill(Color.secondary.opacity(0.13)))

            VStack(alignment: .leading, spacing: 4) {
                HStack {
                    Text(hit.name).font(CompanionType.content.weight(.semibold))
                    if let task = hit.task, !task.isEmpty {
                        Text(task).font(CompanionType.detail).foregroundStyle(Color.secondary)
                    }
                    Spacer()
                    Text(RelativeStamp.list(hit.at))
                        .font(CompanionType.detail)
                        .foregroundStyle(Color.secondary)
                }
                Text(verbatim: hit.displayedPublishedPageSnippet(knownMessage: knownMessage))
                    .font(CompanionType.content)
                    .foregroundStyle(Color.secondary)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)
            }
        }
        .padding(.vertical, 10)
        .contentShape(Rectangle())
    }
}

enum RelativeStamp {
    static func list(_ at: Double) -> String {
        guard at.isFinite, at > 0 else { return "" }
        let locale = AppLanguage.currentLocale
        let date = Date(timeIntervalSince1970: at / 1000)
        let calendar = Calendar.current
        if calendar.isDateInToday(date) {
            return date.formatted(.dateTime.hour().minute().locale(locale))
        }
        if calendar.isDateInYesterday(date) { return AppLanguage.message("Yesterday") }
        if let week = calendar.date(byAdding: .day, value: -6, to: Date()), date > week {
            return date.formatted(.dateTime.weekday(.wide).locale(locale))
        }
        return date.formatted(.dateTime.day().month(.abbreviated).locale(locale))
    }

    static func separator(_ date: Date) -> String {
        let locale = AppLanguage.currentLocale
        let calendar = Calendar.current
        let time = date.formatted(.dateTime.hour().minute().locale(locale))
        if calendar.isDateInToday(date) { return AppLanguage.message("Today \(time)") }
        if calendar.isDateInYesterday(date) { return AppLanguage.message("Yesterday \(time)") }
        return "\(date.formatted(.dateTime.day().month(.abbreviated).locale(locale))) \(time)"
    }
}
