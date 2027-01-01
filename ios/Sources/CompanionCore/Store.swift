// Modified for StartupBot; original copyright and license retained.
import Foundation

public struct SidebarSection: Identifiable, Hashable, Sendable {
    public var name: String
    public var chiefs: [Bot]
    public var bots: [Bot]
    public var channels: [Room]

    public var id: String { name }
}

public struct QueuedSend: Decodable, Identifiable, Hashable, Sendable {
    public var queueId: String
    public var text: String

    public var id: String { queueId }

    public init(queueId: String, text: String) {
        self.queueId = queueId
        self.text = text
    }
}

public struct CompanionState: Sendable {
    public var bots: [Bot] = []
    private var sectionOrder: [String] = []
    public private(set) var planOnly = false
    public var rooms: [Room] = []
    public var messages: [String: [Message]] = [:]
    public var hasMore: [String: Bool] = [:]
    public private(set) var clearRevisions: [String: Int] = [:]
    public var activeLeafIds: [String: String] = [:]
    public var cursor: String?
    public var notifications: [NotificationFrame] = []
    public private(set) var liveTurns: [String: String] = [:]
    public var streaming: [String: String] = [:]
    public var reasoning: [String: String] = [:]
    public var screens: [String: ScreenFrame] = [:]
    public var pendingQueued: [String: [QueuedSend]] = [:]
    public private(set) var botQueueRevision = 0
    private(set) var drainedQueueIds: [String] = []

    public init() {}

    public func transcript(forThread threadId: String) -> [Message] {
        messages[threadId] ?? []
    }

    public func hasLoadedPage(forThread threadId: String) -> Bool {
        hasMore[threadId] != nil
    }

    public func visibleTranscript(forThread threadId: String) -> [Message] {
        let all = transcript(forThread: threadId)
        guard let leafId = activeLeafIds[threadId] ?? bot(forThread: threadId)?.activeLeafId else { return all }
        let byId = Dictionary(all.map { ($0.id, $0) }, uniquingKeysWith: { _, newest in newest })
        guard var current = byId[leafId] else { return all }
        var visible: [Message] = []
        var visited = Set<String>()
        while visited.insert(current.id).inserted {
            visible.append(current)
            guard let parentId = current.parentId, let parent = byId[parentId] else { break }
            current = parent
        }
        return visible.reversed()
    }

    public func bot(_ id: String) -> Bot? {
        bots.first { $0.id == id }
    }

    public func bot(forThread threadId: String) -> Bot? {
        guard let owner = bots.first(where: { $0.threadId == threadId || $0.tasks?.contains(where: { $0.threadId == threadId }) == true }),
              var view = owner.projected(forThread: threadId) else { return nil }
        view.activeLeafId = activeLeafIds[threadId] ?? view.activeLeafId
        return view
    }

    public func room(forThread threadId: String) -> Room? {
        rooms.lazy.compactMap { $0.projected(forThread: threadId) }.first
    }

    public func hasSameSectionOrder(as fleet: Fleet) -> Bool {
        sectionOrder == fleet.sections
    }

    public var sidebarSections: [SidebarSection] {
        var names: [String] = []
        var groups: [String: SidebarSection] = [:]
        func include(_ raw: String?) -> String? {
            guard let name = Self.sectionName(raw) else { return nil }
            if groups[name] == nil {
                names.append(name)
                groups[name] = SidebarSection(name: name, chiefs: [], bots: [], channels: [])
            }
            return name
        }
        for bot in bots where bot.hidden != true && bot.chiefOfStaff != true && !Self.isSidebarPinned(bot) {
            if let name = include(bot.section) { groups[name]?.bots.append(bot) }
        }
        for chief in bots where chief.hidden != true && chief.chiefOfStaff == true {
            if let name = include(chief.section) { groups[name]?.chiefs.append(chief) }
        }
        for channel in rooms where channel.dm != true {
            if let name = include(channel.section) { groups[name]?.channels.append(channel) }
        }
        if !sectionOrder.isEmpty {
            var rank: [String: Int] = [:]
            for (index, raw) in sectionOrder.enumerated() {
                if let name = Self.sectionName(raw) { rank[name] = index }
            }
            let slots = names.indices.filter { rank[names[$0]] != nil }
            let ordered = slots.map { names[$0] }.sorted { rank[$0, default: 0] < rank[$1, default: 0] }
            for (index, name) in zip(slots, ordered) { names[index] = name }
        }
        return names.compactMap { groups[$0] }
    }

    public var unsectionedChief: Bot? {
        bots.first {
            $0.hidden != true
                && $0.chiefOfStaff == true
                && Self.sectionName($0.section) == nil
        }
    }

    public var homeChatChief: Bot? {
        let candidates = bots.filter {
            $0.hidden != true && $0.chiefOfStaff == true && Self.sectionName($0.section) == nil
        }
        guard candidates.count == 1,
              let chief = candidates.first, !chief.id.isEmpty, !chief.threadId.isEmpty else { return nil }
        return chief
    }

    public var unsectionedBots: [Bot] {
        bots.filter {
            $0.hidden != true
                && $0.chiefOfStaff != true
                && !Self.isSidebarPinned($0)
                && Self.sectionName($0.section) == nil
        }
    }

    public var pinnedBots: [Bot] {
        bots.filter { $0.hidden != true && Self.isSidebarPinned($0) }
    }

    public var unsectionedChannels: [Room] {
        rooms.filter { $0.dm != true && Self.sectionName($0.section) == nil }
    }

    public var botChats: [Room] {
        rooms.filter { $0.dm == true }
    }

    private static func sectionName(_ raw: String?) -> String? {
        guard let name = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty else {
            return nil
        }
        return name
    }

    private static func isSidebarPinned(_ bot: Bot) -> Bool {
        bot.pinned == true && bot.chiefOfStaff != true
    }

    public var pendingApprovals: [(threadId: String, message: Message)] {
        var out: [(threadId: String, message: Message)] = []
        let botThreads = bots.flatMap { [$0.threadId] + ($0.tasks ?? []).map(\.threadId) }
        let roomThreads = rooms.flatMap { [$0.threadId] + ($0.tasks ?? []).map(\.threadId) }
        let activeThreads = Set(botThreads + roomThreads)
        for threadId in activeThreads {
            for message in visibleTranscript(forThread: threadId) where message.card?.isPending == true {
                out.append((threadId: threadId, message: message))
            }
        }
        return out.sorted { $0.message.at > $1.message.at }
    }

    public var unreadCount: Int {
        let botCount = bots.filter { $0.hidden != true }.reduce(0) { count, bot in
            if bot.tasks?.contains(where: { $0.unread != nil }) == true {
                return count + bot.visibleTasks.filter { $0.unread == true }.count
            }
            let hasConversation = bot.tasks == nil || !bot.visibleTasks.isEmpty
            return count + (hasConversation && bot.unread ? 1 : 0)
        }
        return botCount + rooms.filter(\.unread).count
    }

    public mutating func hydrate(
        _ fleet: Fleet,
        waitingThreads: [String: ThreadPage] = [:],
        ifCursorMatches expectedCursor: String?,
        retainingAccountHistory: Bool = false,
        preservingLiveDraftEdits: Bool = false
    ) -> Bool {
        guard cursor == expectedCursor else { return false }
        let previous = retainingAccountHistory || preservingLiveDraftEdits ? self : nil
        hydrate(fleet, waitingThreads: waitingThreads)
        if retainingAccountHistory, let previous { retainAccountPages(from: previous) }
        if preservingLiveDraftEdits, !retainingAccountHistory, let previous {
            retainNewerDrafts(from: previous)
        }
        return true
    }

    private mutating func retainNewerDrafts(from previous: Self) {
        for (thread, fresh) in messages where fresh.contains(where: { $0.draftBlock != nil }) {
            guard let owner = bot(forThread: thread), owner.hidden != true,
                  previous.bot(forThread: thread)?.id == owner.id,
                  room(forThread: thread) == nil, previous.room(forThread: thread) == nil,
                  let cached = previous.messages[thread] else { continue }
            let previousRows = cached.reduce(into: [String: Message]()) { rows, row in
                if row.draftBlock?.botId == owner.id { rows[row.id] = row }
            }
            guard !previousRows.isEmpty else { continue }
            messages[thread] = fresh.map { Self.updatedRow($0, over: previousRows[$0.id]) }
            if let index = bots.firstIndex(where: { $0.id == owner.id && $0.threadId == thread }),
               let snapshot = bots[index].messages {
                bots[index].messages = snapshot.map { Self.updatedRow($0, over: previousRows[$0.id]) }
            }
        }
    }

    private mutating func retainAccountPages(from previous: Self) {
        for (thread, more) in previous.hasMore {
            guard let cached = previous.messages[thread], !cached.isEmpty,
                  let owner = bot(forThread: thread), previous.bot(forThread: thread)?.id == owner.id else { continue }
            guard more || cached.first?.parentId == nil,
                  zip(cached, cached.dropFirst()).allSatisfy({ $0.id == $1.parentId }) else { continue }
            if hasLoadedPage(forThread: thread) {
                guard hasMore[thread] == true, let first = messages[thread]?.first,
                      let overlap = cached.firstIndex(where: { $0.id == first.id }), overlap > 0,
                      cached[overlap - 1].id == first.parentId else { continue }
                let prefix = cached.prefix(overlap)
                guard prefix.allSatisfy({ $0.kind == .text }) else { continue }
                prepend(ThreadPage(messages: Array(prefix), hasMore: more), toThread: thread)
            } else if !planOnly, owner.hidden != true, room(forThread: thread) == nil,
                      owner.threadId != thread || (owner.activeLeafId == nil && owner.hasMore == nil),
                      let task = owner.visibleTasks.first(where: { $0.threadId == thread }),
                      var prior = previous.bot(forThread: thread)?.tasks?.first(where: { $0.threadId == thread }),
                      cached.allSatisfy({ $0.kind == .text }) {
                if let reply = task.unreadThroughId, reply != prior.unreadThroughId,
                   !cached.contains(where: { $0.id == reply }) { continue }
                prior.unread = task.unread
                prior.lastReadMessageId = task.lastReadMessageId
                prior.heldUnread = task.heldUnread
                prior.unreadCount = task.unreadCount
                prior.unreadThroughId = task.unreadThroughId
                prior.unreadThroughAt = task.unreadThroughAt
                guard task == prior else { continue }
                messages[thread] = cached
                hasMore[thread] = more
                activeLeafIds[thread] = previous.activeLeafIds[thread]
            }
        }
    }

    public mutating func hydrate(_ fleet: Fleet, waitingThreads: [String: ThreadPage] = [:]) {
        planOnly = fleet.planOnly
        sectionOrder = fleet.sections
        bots = fleet.bots
        rooms = fleet.groups
        messages.removeAll()
        hasMore.removeAll()
        activeLeafIds.removeAll()
        for bot in fleet.bots {
            messages[bot.threadId] = bot.messages ?? []
            if bot.messages != nil { hasMore[bot.threadId] = bot.hasMore ?? false }
            activeLeafIds[bot.threadId] = bot.activeLeafId
        }
        for room in fleet.groups {
            messages[room.threadId] = room.messages ?? []
            if room.messages != nil { hasMore[room.threadId] = room.hasMore ?? false }
        }
        for (threadId, page) in waitingThreads where bot(forThread: threadId) != nil || room(forThread: threadId) != nil {
            merge(page, intoThread: threadId)
        }
        if let queues = fleet.botQueuedMessages { replaceBotQueues(queues) }
        for threadId in Array(pendingQueued.keys) { reconcileQueued(inThread: threadId) }
    }

    public func workspacePreviews(limit: Int = 16) -> [String] {
        let tasks = bots.filter { $0.hidden != true }.flatMap(\.visibleTasks)
            + rooms.filter { $0.dm != true }.flatMap { $0.tasks ?? [] }
        var seen = Set<String>()
        let eligible = tasks.filter {
            !$0.threadId.isEmpty && $0.routineRunId == nil && !hasLoadedPage(forThread: $0.threadId)
                && seen.insert($0.threadId).inserted
        }
        func priority(_ task: BotTask) -> Int {
            if task.activity == "waiting-on-you" { return 0 }
            if task.busy == true || task.activity == "working" { return 1 }
            return task.unread == true ? 2 : 3
        }
        return eligible.sorted {
            let a = priority($0), b = priority($1)
            return a == b ? $0.createdAt > $1.createdAt : a < b
        }.prefix(max(0, limit)).map(\.threadId)
    }

    public mutating func installWorkspacePreview(_ page: ThreadPage, threadId: String) {
        guard !hasLoadedPage(forThread: threadId), messages[threadId]?.isEmpty != false,
              activeLeafIds[threadId] == nil, workspacePreviews().contains(threadId) else { return }
        merge(page, intoThread: threadId)
    }

    public mutating func prepend(_ page: ThreadPage, toThread threadId: String) {
        let existing = messages[threadId] ?? []
        let known = Set(existing.map(\.id))
        messages[threadId] = page.messages.filter { !known.contains($0.id) } + existing
        hasMore[threadId] = page.hasMore ?? false
    }

    private func roomTail(_ initial: String, in thread: String, excluding incoming: Set<String> = []) -> String {
        let rows = messages[thread] ?? []
        guard rows.contains(where: { $0.parentId == initial && !incoming.contains($0.id) }) else { return initial }
        let children = Dictionary(grouping: rows.filter { !incoming.contains($0.id) }, by: \.parentId)
        var visited = Set<String>()
        var leaf = initial
        while visited.insert(leaf).inserted {
            guard let next = children[leaf], next.count == 1 else { return leaf }
            leaf = next[0].id
        }
        return initial
    }

    public mutating func merge(_ page: ThreadPage, intoThread threadId: String) {
        var byId = Dictionary(
            uniqueKeysWithValues: (messages[threadId] ?? []).map { ($0.id, $0) }
        )
        for message in page.messages {
            byId[message.id] = Self.updatedRow(message, over: byId[message.id])
        }
        messages[threadId] = byId.values.sorted {
            $0.at == $1.at ? $0.id < $1.id : $0.at < $1.at
        }
        hasMore[threadId] = page.hasMore ?? hasMore[threadId] ?? false
        if var leaf = page.activeLeafId {
            if room(forThread: threadId) != nil {
                leaf = roomTail(leaf, in: threadId, excluding: Set(page.messages.map(\.id)))
            }
            activeLeafIds[threadId] = leaf
        }
        reconcileQueued(inThread: threadId)
    }

    public func versions(of message: Message, inThread threadId: String) -> [Message] {
        guard message.role == .user, message.kind == .text else { return [] }
        return transcript(forThread: threadId)
            .filter { $0.role == .user && $0.kind == .text && $0.parentId == message.parentId }
            .sorted { $0.at == $1.at ? $0.id < $1.id : $0.at < $1.at }
    }


    private static func updatedRow(_ incoming: Message, over previous: Message?) -> Message {
        guard let previous, incoming.id == previous.id,
              incoming.role == .bot, previous.role == .bot,
              incoming.kind == .text, previous.kind == .text,
              let newer = previous.draftBlock, let older = incoming.draftBlock,
              newer.botId == older.botId, let revision = newer.editedAt,
              revision > (older.editedAt ?? 0) else { return incoming }
        var merged = incoming
        merged.draftBlock = newer
        merged.text = previous.text
        return merged
    }

    public mutating func acceptDraftReceipt(_ receipt: DraftBlockSaveReceipt, threadId: String, messageId: String) {
        guard let block = receipt.draftBlock, var rows = messages[threadId],
              let index = rows.firstIndex(where: { $0.id == messageId }),
              rows.lastIndex(where: { $0.id == messageId }) == index,
              rows[index].role == .bot, rows[index].kind == .text,
              let previous = rows[index].draftBlock,
              receipt.matches(botID: previous.botId, after: previous.editedAt) else { return }
        rows[index].draftBlock = block
        rows[index].text = block.title.flatMap { $0.isEmpty ? nil : $0 + "\n\n" }.map { $0 + block.text } ?? block.text
        messages[threadId] = rows
    }

    public mutating func apply(_ streamFrame: StreamFrame) {
        apply(streamFrame.frame)
    }

    public mutating func apply(_ frame: Frame) {
        switch frame {
        case .hello:
            break

        case let .sections(names):
            sectionOrder = names

        case let .message(threadId, message):
            append(message, to: threadId)
            if let bot = bot(forThread: threadId), message.parentId == bot.activeLeafId {
                activeLeafIds[threadId] = message.id
                if let index = bots.firstIndex(where: { $0.threadId == threadId }) {
                    bots[index].activeLeafId = message.id
                }
            } else if room(forThread: threadId) != nil,
                      let leaf = activeLeafIds[threadId], message.parentId == leaf {
                activeLeafIds[threadId] = roomTail(message.id, in: threadId)
            }
            if message.role == .bot, message.kind == .text {
                clearStream(threadId)
            }

        case let .messagePatch(threadId, message):
            var thread = messages[threadId] ?? []
            if let index = thread.firstIndex(where: { $0.id == message.id }) {
                thread[index] = Self.updatedRow(message, over: thread[index])
                messages[threadId] = thread
            } else {
                append(message, to: threadId)
            }

        case let .messagesCleared(threadId):
            clearRevisions[threadId, default: 0] += 1
            messages[threadId] = []
            activeLeafIds[threadId] = nil
            hasMore[threadId] = false
            notifications.removeAll { $0.threadId == threadId }
            clearStream(threadId)
            if let index = bots.firstIndex(where: { $0.threadId == threadId }) {
                bots[index].messages = []
                bots[index].activeLeafId = nil
                bots[index].hasMore = false
            }

        case let .thread(threadId, activeLeafId):
            activeLeafIds[threadId] = activeLeafId
            if let index = bots.firstIndex(where: { $0.threadId == threadId }) {
                bots[index].activeLeafId = activeLeafId
            }
            clearStream(threadId)

        case let .bot(bot):
            if let leaf = bot.activeLeafId { activeLeafIds[bot.threadId] = leaf }
            if let index = bots.firstIndex(where: { $0.id == bot.id }) {
                var merged = bot
                if let snapshot = bot.messages {
                    let existing = (messages[bot.threadId] ?? []).reduce(into: [String: Message]()) { rows, item in
                        if item.draftBlock?.botId == bot.id { rows[item.id] = item }
                    }
                    let replacement = existing.isEmpty ? snapshot : snapshot.map { Self.updatedRow($0, over: existing[$0.id]) }
                    messages[bot.threadId] = replacement
                    hasMore[bot.threadId] = bot.hasMore ?? false
                    merged.messages = replacement
                    if bot.currentTaskBusy != true { clearStream(bot.threadId) }
                    reconcileQueued(inThread: bot.threadId)
                } else {
                    merged.messages = messages[bot.threadId]
                    merged.activeLeafId = activeLeafIds[bot.threadId]
                }
                bots[index] = merged
                if bot.currentTaskBusy != true { clearStream(bot.threadId) }
            } else {
                bots.append(bot)
                if let page = bot.messages {
                    merge(ThreadPage(messages: page, hasMore: bot.hasMore ?? false), intoThread: bot.threadId)
                } else if messages[bot.threadId] == nil {
                    messages[bot.threadId] = []
                }
            }

        case let .botQueued(queues):
            replaceBotQueues(queues)

        case let .botDeleted(botId):
            if let index = bots.firstIndex(where: { $0.id == botId }) {
                let threadIds = Set([bots[index].threadId] + (bots[index].tasks ?? []).map(\.threadId))
                for threadId in threadIds {
                    messages.removeValue(forKey: threadId)
                    hasMore.removeValue(forKey: threadId)
                    activeLeafIds.removeValue(forKey: threadId)
                    clearStream(threadId)
                }
                clearScreen(botId)
                bots.remove(at: index)
            }

        case let .room(room):
            if let index = rooms.firstIndex(where: { $0.id == room.id }) {
                var merged = room
                let previous = rooms[index]
                if let replacement = room.messages {
                    messages[room.threadId] = replacement
                    hasMore[room.threadId] = room.hasMore ?? false
                    merged.messages = replacement
                    clearStream(previous.threadId)
                    if previous.threadId != room.threadId { clearStream(room.threadId) }
                } else {
                    merged.messages = previous.messages
                }
                rooms[index] = merged
            } else {
                rooms.append(room)
                if let page = room.messages {
                    merge(ThreadPage(messages: page, hasMore: room.hasMore ?? false), intoThread: room.threadId)
                } else if messages[room.threadId] == nil {
                    messages[room.threadId] = []
                }
            }

        case let .roomDeleted(groupId):
            if let index = rooms.firstIndex(where: { $0.id == groupId }) {
                let room = rooms.remove(at: index)
                let removed = Set([room.threadId] + (room.tasks ?? []).map(\.threadId))
                for threadId in removed {
                    messages.removeValue(forKey: threadId)
                    hasMore.removeValue(forKey: threadId)
                    activeLeafIds.removeValue(forKey: threadId)
                    clearRevisions.removeValue(forKey: threadId)
                    pendingQueued.removeValue(forKey: threadId)
                    clearStream(threadId)
                }
            }

        case let .notify(notification):
            notifications.append(notification)
            if notifications.count > 100 {
                notifications.removeFirst(notifications.count - 100)
            }

        case let .runtime(event):
            apply(runtime: event)

        case let .screen(botId, png, mime):
            screens[botId] = ScreenFrame(png: png, mime: mime)

        case .computer, .config, .unknown:
            break
        }
    }

    private mutating func apply(runtime event: RuntimeEvent) {
        if let turn = event.mobileTurnId,
           bot(forThread: event.threadId)?.tasks?.first(where: { $0.threadId == event.threadId })?.mobileTurnId != turn { return }
        switch event.type {
        case "turn.started":
            if let previous = liveTurns[event.threadId], let next = event.turnId, previous != next {
                clearStream(event.threadId)
            }
            liveTurns[event.threadId] = event.turnId
        case "content.delta":
            if let current = liveTurns[event.threadId], let turn = event.turnId, current != turn { return }
            guard let delta = event.delta, !delta.isEmpty else { return }
            switch event.streamKind {
            case "assistant_text":
                streaming[event.threadId, default: ""] += delta
            case "reasoning_text":
                reasoning[event.threadId, default: ""] += delta
            default:
                break
            }
        case "turn.completed", "turn.failed", "turn.aborted":
            if let current = liveTurns[event.threadId], let turn = event.turnId, current != turn { return }
            liveTurns.removeValue(forKey: event.threadId)
            clearStream(event.threadId)
        default:
            break
        }
    }

    public mutating func clearScreen(_ botId: String) {
        screens.removeValue(forKey: botId)
    }

    public mutating func clearStream(_ threadId: String) {
        streaming.removeValue(forKey: threadId)
        reasoning.removeValue(forKey: threadId)
    }

    private mutating func append(_ message: Message, to threadId: String) {
        var thread = messages[threadId] ?? []
        if let index = thread.firstIndex(where: { $0.id == message.id }) {
            thread[index] = Self.updatedRow(message, over: thread[index])
        } else {
            thread.append(message)
        }
        messages[threadId] = thread
        if let queueId = message.queueId { retireQueued(queueId, inThread: threadId) }
    }

    private static let maxDrainedQueueIds = 64

    public mutating func rememberQueued(_ send: QueuedSend, inThread threadId: String, ifBotQueueRevisionMatches expectedRevision: Int? = nil) {
        if let expectedRevision, expectedRevision != botQueueRevision {
            return
        }
        if let index = drainedQueueIds.firstIndex(of: send.queueId) {
            drainedQueueIds.remove(at: index)
            return
        }
        var waiting = pendingQueued[threadId] ?? []
        guard !waiting.contains(where: { $0.queueId == send.queueId }) else { return }
        waiting.append(send)
        pendingQueued[threadId] = waiting
    }

    public mutating func replaceBotQueues(_ queues: [String: [QueuedSend]]) {
        botQueueRevision &+= 1
        let roomThreads = Set(rooms.flatMap { [$0.threadId] + ($0.tasks ?? []).map(\.threadId) })
        let liveIDs = Set(queues.values.flatMap { $0.map(\.queueId) })
        var next = queues.filter { !$0.value.isEmpty }
        for (threadId, entries) in pendingQueued {
            if roomThreads.contains(threadId) {
                next[threadId] = entries
            } else {
                drainedQueueIds.append(contentsOf: entries.filter { !liveIDs.contains($0.queueId) }.map(\.queueId))
            }
        }
        drainedQueueIds = Array(drainedQueueIds.suffix(Self.maxDrainedQueueIds))
        pendingQueued = next
    }

    private mutating func retireQueued(_ queueId: String, inThread threadId: String) {
        forgetQueued(queueId, inThread: threadId)
        drainedQueueIds.append(queueId)
        if drainedQueueIds.count > Self.maxDrainedQueueIds {
            drainedQueueIds.removeFirst(drainedQueueIds.count - Self.maxDrainedQueueIds)
        }
    }

    public mutating func forgetQueued(_ queueId: String, inThread threadId: String) {
        guard var waiting = pendingQueued[threadId] else { return }
        waiting.removeAll { $0.queueId == queueId }
        if waiting.isEmpty { pendingQueued.removeValue(forKey: threadId) }
        else { pendingQueued[threadId] = waiting }
    }

    private mutating func reconcileQueued(inThread threadId: String) {
        guard pendingQueued[threadId] != nil else { return }
        let landed = Set((messages[threadId] ?? []).compactMap(\.queueId))
        guard !landed.isEmpty else { return }
        for queueId in landed { retireQueued(queueId, inThread: threadId) }
    }
}

extension CompanionState {
    public mutating func resetCursor(_ cursor: String, replayMobileText: Bool = false) {
        self.cursor = cursor
        liveTurns.removeAll()
        if replayMobileText { streaming.removeAll() }
    }

    public mutating func advance(to seq: Int?) {
        guard let seq, let cursor, let streamId = cursor.split(separator: ":").first else { return }
        self.cursor = "\(streamId):\(seq)"
    }
}
