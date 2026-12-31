// Modified for StartupBot; original copyright and license retained.
import CompanionCore
import CryptoKit
import SwiftUI

struct ThreadShortcuts {
    private let defaults: UserDefaults
    private let scope: String

    init(_ connection: Connection, defaults: UserDefaults = .standard) {
        self.defaults = defaults
        scope = Self.digest([connection.id, connection.serverEnvironmentId ?? "", connection.localPairingId].compactMap { $0 })
    }

    private static func digest(_ parts: [String]) -> String {
        let data = parts.map { "\($0.utf8.count):\($0)" }.joined().utf8
        return Data(SHA256.hash(data: Data(data))).base64EncodedString()
    }

    func key(_ chat: Chat, thread: String) -> String {
        Self.digest([scope, chat.isBot ? "bot" : "room", chat.id, thread])
    }

    private var recentKey: String { "switch.recent." + scope }
    private var savedKey: String { "switch.saved." + scope }
    var recent: [String] { defaults.stringArray(forKey: recentKey) ?? [] }
    var saved: [String] { defaults.stringArray(forKey: savedKey) ?? [] }

    func visited(_ chat: Chat) {
        let id = key(chat, thread: chat.threadId)
        let old = recent
        guard old.first != id else { return }
        defaults.set(Array(([id] + old.filter { $0 != id }).prefix(8)), forKey: recentKey)
    }

    func toggle(_ id: String) {
        let old = saved
        defaults.set(old.contains(id) ? old.filter { $0 != id } : [id] + old, forKey: savedKey)
    }

    func clearRecent() { defaults.removeObject(forKey: recentKey) }

    func forget() {
        clearRecent()
        defaults.removeObject(forKey: savedKey)
    }

    struct Entry: Identifiable {
        let id: String
        let parent: Chat
        let thread: String
        let title: String
        let created: Double
        let lastActivity: Double

        func displayedTitle(mobile: Bool) -> String {
            guard case let .bot(bot) = parent else { return title }
            return HomeChatLaunch.displayThreadTitle(title, threadID: thread, bot: bot, mobile: mobile)
        }
    }

    func entries(_ state: CompanionState, includeRooms: Bool = true) -> [Entry] {
        snapshot(state, includeRooms: includeRooms).entries
    }

    struct Snapshot {
        var entries: [Entry] = []
        var nextSnooze: Double?

        var recentChats: [Entry] {
            entries.sorted { $0.lastActivity > $1.lastActivity }
        }
    }

    func snapshot(_ state: CompanionState, includeRooms: Bool = true,
                  now: Double = Date.now.timeIntervalSince1970 * 1_000) -> Snapshot {
        var result = Snapshot()
        var seen = Set<String>()
        func add(_ parent: Chat, tasks: [BotTask]?, created: Double) {
            func append(_ thread: String, _ title: String, _ stamp: Double, updated: Double? = nil) {
                guard !thread.isEmpty else { return }
                let id = key(parent, thread: thread)
                guard seen.insert(id).inserted else { return }
                let last = max(stamp, updated ?? 0, state.visibleTranscript(forThread: thread).last?.at ?? 0)
                result.entries.append(Entry(id: id, parent: parent, thread: thread, title: title,
                                            created: stamp, lastActivity: last))
            }
            guard let tasks else {
                append(parent.threadId, parent.name, created)
                return
            }
            for task in tasks where task.routineRunId == nil && task.archivedAt == nil {
                if task.pinned != true {
                    guard task.closedBy == nil, task.closedAt == nil else { continue }
                    // A zero snooze lasts until new activity.
                    if let until = task.snoozedUntil {
                        if until == 0 { continue }
                        if until > now {
                            result.nextSnooze = min(result.nextSnooze ?? until, until)
                            continue
                        }
                    }
                }
                append(task.threadId, task.localizedDisplayTitle, task.createdAt, updated: task.updatedAt)
            }
        }
        for bot in state.bots where bot.hidden != true {
            add(.bot(bot), tasks: bot.tasks, created: bot.createdAt)
        }
        guard includeRooms else { return result }
        for room in state.rooms {
            add(.room(room), tasks: room.dm == true ? nil : room.tasks, created: room.createdAt)
        }
        return result
    }
}

struct RosterShortcuts: View {
    @EnvironmentObject private var session: Session
    @EnvironmentObject private var homeSpeech: SpeechDictation
    @State private var showing = false
    @State private var detent: PresentationDetent = .large
    let open: (Chat) -> Void

    var body: some View {
        Button {
            homeSpeech.stop()
            detent = .large
            showing = true
        } label: {
            Image(systemName: "clock.arrow.circlepath")
                .font(.system(size: 18, weight: .medium))
                .foregroundStyle(Color.primary)
                .frame(width: 44, height: 44)
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .glassCapsule()
        .disabled(session.connection == nil || session.status == .unauthorized)
        .accessibilityLabel(Text("Quick switch", tableName: "ThreadShortcuts"))
        .accessibilityValue(Text(verbatim: session.connection?.name ?? ""))
        .accessibilityIdentifier("roster-shortcuts")
        .sheet(isPresented: $showing) {
            if let connection = session.connection {
                ThreadSwitchSheet(connection: connection, revision: session.clientRevision) { chat in
                    showing = false
                    open(chat)
                }
                .presentationDetents([.medium, .large], selection: $detent)
                .presentationDragIndicator(.visible)
            }
        }
        .onChange(of: session.clientRevision) { showing = false }
    }
}

private struct ThreadSwitchSheet: View {
    @EnvironmentObject private var session: Session
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @State private var now = Date.now
    @State private var starred: [String]
    @State private var recent: [String]
    @State private var expanded = false
    @State private var query = ""
    let store: ThreadShortcuts
    let connection: Connection
    let revision: UUID
    let open: (Chat) -> Void

    init(connection: Connection, revision: UUID, open: @escaping (Chat) -> Void) {
        self.connection = connection
        self.revision = revision
        self.open = open
        let shortcuts = ThreadShortcuts(connection)
        store = shortcuts
        _starred = State(initialValue: shortcuts.saved)
        _recent = State(initialValue: shortcuts.recent)
    }

    private var current: Bool {
        session.clientRevision == revision && session.connection?.id == connection.id &&
            session.connection?.serverEnvironmentId == connection.serverEnvironmentId &&
            session.connection?.localPairingId == connection.localPairingId && session.status != .unauthorized
    }

    var body: some View {
        let snapshot = current
            ? store.snapshot(session.state, includeRooms: !session.isMobileAccount, now: now.timeIntervalSince1970 * 1_000)
            : ThreadShortcuts.Snapshot()
        let all = snapshot.entries
        let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let savedIDs = Set(starred)
        let browsing = expanded || !all.contains { savedIDs.contains($0.id) || recent.contains($0.id) }
        let matches = term.isEmpty ? all : all.filter {
            $0.displayedTitle(mobile: session.isMobileAccount).localizedCaseInsensitiveContains(term) || $0.parent.name.localizedCaseInsensitiveContains(term)
        }
        let byID = Dictionary(uniqueKeysWithValues: matches.map { ($0.id, $0) })
        let favorites = starred.compactMap { byID[$0] }
        let history = recent.filter { !savedIDs.contains($0) }.compactMap { byID[$0] }
        let visited = browsing ? history : Array(history.prefix(favorites.isEmpty ? 4 : 2))
        let others = browsing ? matches.filter { !savedIDs.contains($0.id) && !recent.contains($0.id) }
            .sorted { $0.created > $1.created } : []
        let hasWebHistory = current && session.isMobileAccount && !session.state.planOnly && term.isEmpty
        NavigationStack {
            List {
                if hasWebHistory {
                    NavigationLink {
                        AccountTranscriptView(connectionID: connection.id, revision: revision)
                    } label: {
                        Label {
                            Text("Web chats", tableName: "ThreadShortcuts")
                                .font(.body.weight(.medium))
                                .foregroundStyle(Color.primary)
                        } icon: {
                            Image(systemName: "globe")
                                .foregroundStyle(Color.primary.opacity(0.78))
                        }
                        .frame(minHeight: 44)
                    }
                    .accessibilityIdentifier("switch.web-history")
                }
                if current && term.isEmpty && (session.isMobileAccount ? !session.state.planOnly : session.canAdminister) {
                    ReviewShelfButton(connectionID: connection.id) { chat in
                        guard current else { return }
                        open(chat)
                    }
                    .id(revision)
                    .accessibilityIdentifier("review-shelf")
                }
                if !visited.isEmpty {
                    Section {
                        rows(visited, saved: false)
                    } header: {
                        HStack {
                            Text("Recently opened", tableName: "ThreadShortcuts")
                            Spacer()
                            if term.isEmpty {
                                Menu {
                                    Button {
                                        guard current else { return }
                                        store.clearRecent()
                                        recent = []
                                    } label: { Text("Clear recents", tableName: "ThreadShortcuts") }
                                } label: {
                                    Image(systemName: "ellipsis")
                                        .frame(width: 44, height: 44)
                                        .contentShape(Rectangle())
                                }
                                .accessibilityLabel("More")
                                .accessibilityIdentifier("switch.recent.menu")
                                .textCase(nil)
                            }
                        }
                    }
                }
                if !favorites.isEmpty {
                    Section {
                        rows(favorites, saved: true)
                    } header: { Text("Favorites on this device", tableName: "ThreadShortcuts") }
                }
                if !others.isEmpty {
                    Section("Threads") { rows(others, saved: false, keepExpanded: true) }
                } else if !browsing && all.count > favorites.count + visited.count {
                    Button {
                        expanded = true
                    } label: {
                        Label {
                            Text("More threads", tableName: "ThreadShortcuts")
                        } icon: {
                            Image(systemName: "chevron.down")
                        }
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    }
                    .accessibilityIdentifier("switch.more")
                }
            }
            .overlay {
                if matches.isEmpty && !hasWebHistory {
                    ContentUnavailableView {
                        Label { Text(term.isEmpty ? "No threads yet" : "No matches", tableName: "ThreadShortcuts") }
                        icon: { Image(systemName: "text.bubble") }
                    }
                }
            }
            .navigationTitle(Text("Quick switch", tableName: "ThreadShortcuts"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { SheetDoneButton { dismiss() } } }
            .modifier(ThreadFilter(query: $query, visible: browsing && (all.count > 6 || !query.isEmpty)))
        }
        .onChange(of: scenePhase) { if scenePhase == .active { now = .now } }
        .task(id: snapshot.nextSnooze) {
            guard let deadline = snapshot.nextSnooze else { return }
            let date = Date(timeIntervalSince1970: deadline / 1_000)
            do {
                while date.timeIntervalSinceNow > 0 {
                    let delay = min(86_400, max(0.001, date.timeIntervalSinceNow))
                    try await Task.sleep(for: .seconds(delay))
                }
                try Task.checkCancellation()
                now = .now
            } catch { return }
        }
    }

    private func rows(_ entries: [ThreadShortcuts.Entry], saved: Bool, keepExpanded: Bool = false) -> some View {
        ForEach(entries) { entry in
            let title = entry.displayedTitle(mobile: session.isMobileAccount)
            HStack(spacing: 4) {
                Button {
                    guard current, let fresh = store.entries(session.state, includeRooms: !session.isMobileAccount).first(where: { $0.id == entry.id }),
                          let chat = fresh.parent.projected(in: session.state, forThread: fresh.thread) else { return }
                    open(chat)
                } label: {
                    VStack(alignment: .leading, spacing: 3) {
                        if let chat = entry.parent.projected(in: session.state, forThread: entry.thread) {
                            let line = session.state.messageLine(for: chat)
                            ConversationHeading(title: title, line: line)
                            ConversationExcerpt(line: line)
                        } else {
                            Text(verbatim: title).font(.body.weight(.medium)).lineLimit(2)
                        }
                        if title != entry.parent.name {
                            Text(verbatim: entry.parent.name).font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
                        }
                    }
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("switch.open." + entry.thread)
                Button {
                    guard current else { return }
                    if keepExpanded { expanded = true }
                    store.toggle(entry.id)
                    starred = store.saved
                    Haptics.selection()
                } label: {
                    Image(systemName: saved ? "star.fill" : "star")
                        .foregroundStyle(saved ? Color.orange : Color.secondary)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Text(saved ? "Remove from favorites" : "Add to favorites", tableName: "ThreadShortcuts") + Text(verbatim: ", " + title))
                .accessibilityIdentifier("switch.star." + entry.thread)
            }
        }
    }
}

private struct ThreadFilter: ViewModifier {
    @Binding var query: String
    let visible: Bool

    @ViewBuilder
    func body(content: Content) -> some View {
        if visible {
            content.searchable(text: $query, prompt: "Search threads")
        } else {
            content
        }
    }
}
