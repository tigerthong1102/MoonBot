// Modified for StartupBot; original copyright and license retained.
import SwiftUI
import CompanionCore

private struct SearchRequest: Equatable {
    let query: String
    let clearRevisions: [String: Int]
}

struct ChatListView: View {
    @EnvironmentObject private var session: Session
    @State private var query = ""
    @AppStorage(PrefKey.activityDetail) private var activityDetail = ActivityDetail.full.rawValue
    @State private var path = NavigationPath()
    @State private var searchHits: [SearchHit] = []
    @State private var searching = false
    @State private var searchOpen = false
    @State private var showingUpdates = false
    @State private var showingNewGroup = false
    @State private var creatingBot = false
    @State private var showingNewSection = false
    @State private var expandedBots = Set<String>()
    @State private var collapsedFolders = Set<String>()
    @State private var creatingThreads = Set<String>()
    @State private var managingThreads: Chat?
    @FocusState private var searchFocused: Bool

    var body: some View {
        NavigationStack(path: $path) {
            GeometryReader { geo in
            VStack(spacing: 0) {
                header
                StatusBanner()
                MobileChatButton(visible: offerStandalone, offerSavedAccounts: true)
                    .padding(.horizontal, 16)

                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        if query.isEmpty {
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
                            if !searchHits.isEmpty {
                                HStack {
                                    sectionLabel(Text("Messages"))
                                    Spacer()
                                    if searching { ProgressView().controlSize(.small) }
                                }
                                .padding(.top, 10)
                                .padding(.bottom, 4)

                                ForEach(searchHits) { hit in
                                    Button {
                                        Task {
                                            if let chat = await session.open(hit) {
                                                Haptics.selection()
                                                path.append(chat)
                                            }
                                        }
                                    } label: {
                                        SearchHitRow(hit: hit)
                                    }
                                    .buttonStyle(.plain)
                                    .padding(.horizontal, 16)
                                }
                                sectionLabel(Text("Threads"))
                                    .padding(.top, 14)
                                    .padding(.bottom, 4)
                            } else if searching {
                                ProgressView()
                                    .controlSize(.small)
                                    .frame(maxWidth: .infinity)
                                    .padding(.top, 24)
                            }

                            botRows(chats)
                        }
                    }
                    .padding(.bottom, 12)
                }
                .scrollDismissesKeyboard(.immediately)
                .refreshable { await session.refresh() }
                .overlay {
                    if rosterIsEmpty && (!query.isEmpty || session.status == .live) {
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
                bottomBar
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
            .toolbar(.hidden, for: .navigationBar)
            .navigationDestination(for: Chat.self) { ChatView(chat: $0).id(session.localDrafts).id(session.localDrafts?.enabled == true ? session.clientRevision : nil) }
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
                guard expected.trimmingCharacters(in: .whitespacesAndNewlines).count >= 2 else {
                    searching = false
                    return
                }
                searching = true
                defer {
                    if query == expected { searching = false }
                }
                try? await Task.sleep(for: .milliseconds(250))
                guard !Task.isCancelled, query == expected else { return }
                let hits = await session.search(expected)
                guard !Task.isCancelled, query == expected else { return }
                searchHits = hits
            }
        }
    }

    private var header: some View {
        HStack(alignment: .center) {
            RosterShortcuts { path.append($0) }

            Spacer(minLength: 8)

            VStack(spacing: 2) {
                Text("Threads")
                    .font(CompanionType.title)
                    .foregroundStyle(Color.primary)
                if !session.isMobileAccount {
                    headerSubtitle
                        .font(CompanionType.detail)
                        .foregroundStyle(Color.secondary)
                        .lineLimit(1)
                        .accessibilityIdentifier("paired-computer-status")
                }
            }

            Spacer(minLength: 8)

            if let origin = PersonalInboxView.origin {
                NavigationLink {
                    PersonalInboxView(origin: origin).background { ChatPaperView() }.navigationTitle("Messages").navigationBarTitleDisplayMode(.inline)
                } label: {
                    Image(systemName: "bubble.left.and.bubble.right").frame(width: 44, height: 44)
                }
                .accessibilityLabel("Messages")
                .accessibilityIdentifier("open-personal-inbox")
            }

            NavigationLink { SettingsView() } label: {
                Image(systemName: "gearshape")
                    .font(.system(size: 18, weight: .medium))
                    .foregroundStyle(Color.primary)
                    .frame(width: 44, height: 44)
            }
            .buttonStyle(.plain)
            .glassCapsule()
            .accessibilityLabel("Settings")
        }
        .padding(.horizontal, CompanionSpacing.row)
        .padding(.top, CompanionSpacing.tight)
        .padding(.bottom, CompanionSpacing.row)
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
            ForEach([ChatUpdate.Kind.needsYou, .working], id: \.rawValue) { kind in
                let items = work.filter { $0.kind == kind }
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

        if !session.state.botChats.isEmpty {
            channelsStrip(title: "Bot threads", rooms: session.state.botChats, showsCreate: false)
        }

        let unsectioned = summaries(for: session.state.unsectionedBots)
        if !unsectioned.isEmpty {
            sectionLabel(Text("Bots"))
                .padding(.top, CompanionSpacing.section)
                .padding(.bottom, 4)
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
                if case let .bot(bot) = summary.chat {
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


    private var bottomBar: some View {
        GlassGroup(spacing: 8) {
            HStack(spacing: 8) {
                if searchOpen {
                    HStack(spacing: 8) {
                        Image(systemName: "magnifyingglass")
                            .font(CompanionType.content.weight(.semibold))
                            .foregroundStyle(Color.secondary)
                        TextField("Search threads", text: $query)
                            .font(CompanionType.content)
                            .submitLabel(.search)
                            .onSubmit { searchFocused = false }
                            .autocorrectionDisabled()
                            .focused($searchFocused)
                        if !query.isEmpty {
                            Button {
                                query = ""
                            } label: {
                                Image(systemName: "xmark.circle.fill").foregroundStyle(Color.secondary)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .padding(.horizontal, 16)
                    .frame(minHeight: 52)
                    .glassCapsule()

                    Button("Cancel") {
                        query = ""
                        searchOpen = false
                        searchFocused = false
                    }
                    .font(CompanionType.content)
                    .foregroundStyle(Color.primary)
                    .padding(.horizontal, 16)
                    .frame(minHeight: 52)
                    .glassCapsule()
                } else {
                    ViewThatFits(in: .horizontal) {
                        expandedBottomActions
                        compactBottomActions
                    }
                }
            }
        }
        .padding(.horizontal, 16)
        .padding(.bottom, 8)
        .animation(.snappy(duration: 0.25), value: searchOpen)
    }

    private var expandedBottomActions: some View {
        HStack(spacing: 8) {
            updatesButton
                .frame(width: 180)
            searchButton
            if session.canAdminister {
                sectionButton
            }
            if session.canAdminister || session.isMobileAccount {
                newBotButton
            }
        }
    }

    private var compactBottomActions: some View {
        HStack(spacing: 8) {
            updatesButton
                .frame(minWidth: 148)
            searchButton
            if session.canAdminister {
                Menu {
                    Button("New section", systemImage: "folder.badge.plus", action: openNewSection)
                        .disabled(!hasVisibleBots)
                    Button("New bot", systemImage: "square.and.pencil", action: createBot)
                } label: {
                    Image(systemName: "plus")
                        .font(.system(size: 20, weight: .medium))
                        .foregroundStyle(Color.primary)
                        .frame(width: 48, height: 48)
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .glassCapsule()
                .accessibilityLabel("Create")
            } else if session.isMobileAccount {
                newBotButton
            }
        }
    }

    private var updatesButton: some View {
        UpdatesPill(updates: session.state.updates) {
            Haptics.selection()
            showingUpdates = true
        }
    }

    private var searchButton: some View {
        GlassButton(systemImage: "magnifyingglass", size: 48, weight: .semibold) {
            Haptics.selection()
            searchOpen = true
            searchFocused = true
        }
        .accessibilityLabel("Search")
    }

    private var sectionButton: some View {
        GlassButton(systemImage: "folder.badge.plus", size: 48, weight: .medium, action: openNewSection)
            .disabled(!hasVisibleBots)
            .opacity(hasVisibleBots ? 1 : 0.45)
            .accessibilityLabel("New section")
    }

    private var newBotButton: some View {
        GlassButton(systemImage: "square.and.pencil", size: 48, weight: .medium, action: createBot)
            .disabled(creatingBot)
            .accessibilityLabel(session.isMobileAccount ? Text("New thread") : Text("New bot"))
    }

    private var hasVisibleBots: Bool {
        session.state.bots.contains { $0.hidden != true }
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
        return all.filter {
            $0.chat.name.localizedCaseInsensitiveContains(query)
                || $0.chat.subtitle.localizedCaseInsensitiveContains(query)
                || $0.preview.localizedCaseInsensitiveContains(query)
                || matchesThread($0.chat)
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
            return session.state.bots.allSatisfy { $0.hidden == true } && session.state.rooms.isEmpty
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
                            .font(CompanionType.detail)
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

struct UpdatesPill: View {
    let updates: [ChatUpdate]
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                if !updates.isEmpty {
                    MascotStack(colors: Array(updates.prefix(3).map(\.chat.color)))
                }
                VStack(alignment: .leading, spacing: 1) {
                    HStack(spacing: 4) {
                        if let first = updates.first {
                            switch first.kind {
                            case .needsYou:
                                Image(systemName: "hand.raised.fill")
                                    .font(.system(size: 11, weight: .bold))
                                    .foregroundStyle(MausPalette.color(first.chat.color))
                                Text("\(first.chat.name) needs you")
                            case .working:
                                Text("\(first.chat.name) is working")
                            case .toReview:
                                Text("\(first.chat.name) has an update")
                            }
                        } else {
                            Text("All quiet")
                        }
                    }
                    .font(CompanionType.content.weight(.semibold))
                    .foregroundStyle(updates.isEmpty ? Color.secondary : Color.primary)
                    .lineLimit(updates.isEmpty ? 2 : 1)

                    if !updates.isEmpty {
                        subline
                            .font(CompanionType.detail)
                            .foregroundStyle(Color.secondary)
                            .lineLimit(1)
                    }
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.up")
                    .font(CompanionType.detail.weight(.bold))
                    .foregroundStyle(Color.secondary)
            }
            .padding(.leading, updates.isEmpty ? 16 : 7)
            .padding(.trailing, 12)
            .padding(.vertical, CompanionSpacing.tight)
            .frame(maxWidth: .infinity, minHeight: 52)
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .glassCapsule()
        .accessibilityLabel("Updates")
        .accessibilityIdentifier("updates-button")
    }

    private var subline: Text {
        guard let first = updates.first else { return Text("Nothing needs you") }
        let rest = updates.count - 1
        if rest == 0 { return Text(verbatim: first.line.isEmpty ? " " : first.line) }
        return rest == 1 ? Text("1 more update") : Text("\(rest) more updates")
    }
}

struct MascotStack: View {
    let colors: [String]
    var size: CGFloat = 28
    var overlap: CGFloat = 12

    var body: some View {
        HStack(spacing: -overlap) {
            ForEach(Array(colors.enumerated()), id: \.offset) { _, color in
                MausAvatar(color: color, size: size, state: .idle, animated: false)
                    .padding(2)
                    .background(Circle().fill(Color(uiColor: .systemBackground)))
            }
        }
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
            .font(CompanionType.detail)
            .foregroundStyle(tint)
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .glassCapsule(interactive: false)
            .padding(.bottom, 8)
    }
}

struct SearchHitRow: View {
    let hit: SearchHit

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
                Text(hit.snippet)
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
