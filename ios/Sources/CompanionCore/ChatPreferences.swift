// Modified for StartupBot; original copyright and license retained.
import Foundation

public enum ActivityDetail: String, CaseIterable, Codable, Sendable {
    case full
    case reduced
    case hidden

    public var label: String {
        switch self {
        case .full: "Full"
        case .reduced: "Reduced"
        case .hidden: "Hidden"
        }
    }

    public var caption: String {
        switch self {
        case .full: "Every step a bot takes."
        case .reduced: "Steps fold into one line. Failures always show."
        case .hidden: "No activity, only messages."
        }
    }
}

public enum IslandIntro: String, CaseIterable, Codable, Sendable {
    case always
    case oncePerBot
    case never

    public static let defaultValue: Self = .never

    public var label: String {
        switch self {
        case .always: "Always"
        case .oncePerBot: "First time per bot"
        case .never: "Never"
        }
    }
}

public struct QuickReply: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var title: String
    public var prompt: String
    public var icon: String

    public init(id: String = UUID().uuidString, title: String, prompt: String, icon: String) {
        self.id = id
        self.title = title
        self.prompt = prompt
        self.icon = icon
    }

    private static let desktopDefaults: [QuickReply] = [
        QuickReply(id: "default.diff", title: "Show diff", prompt: "Show latest git diff", icon: "arrow.triangle.pull"),
        QuickReply(id: "default.tests", title: "Run tests", prompt: "Run all automated tests", icon: "checkmark.seal"),
    ]

    public static let defaults: [QuickReply] = desktopDefaults + [
        QuickReply(id: "default.explain", title: "Explain steps", prompt: "Explain the changes in detail", icon: "text.bubble"),
        QuickReply(id: "default.next", title: "What's next?", prompt: "What should we do next?", icon: "sparkles"),
    ]

    public static func composerReplies(_ json: String, standalone: Bool) -> [QuickReply] {
        let replies = decode(json)
        guard standalone else { return replies }
        return replies.filter { !desktopDefaults.contains($0) }
    }

    public static let iconChoices = [
        "sparkles", "arrow.triangle.pull", "checkmark.seal", "text.bubble",
        "hammer", "ladybug", "doc.text", "terminal",
        "paperplane", "magnifyingglass", "clock.arrow.circlepath", "list.bullet",
    ]

    public static func encode(_ replies: [QuickReply]) -> String {
        guard let data = try? JSONEncoder().encode(replies) else { return "" }
        return String(decoding: data, as: UTF8.self)
    }

    public static func decode(_ json: String) -> [QuickReply] {
        guard !json.isEmpty, let data = json.data(using: .utf8) else { return defaults }
        guard let decoded = try? JSONDecoder().decode([QuickReply].self, from: data) else { return defaults }
        let ids = decoded.map { $0.id.trimmingCharacters(in: .whitespacesAndNewlines) }
        guard ids.allSatisfy({ !$0.isEmpty }), Set(ids).count == ids.count else { return defaults }
        return decoded
    }
}

public enum TranscriptRow: Identifiable, Hashable, Sendable {
    case message(Message)
    case activityRun([Message])

    public var head: Message {
        switch self {
        case let .message(message): message
        case let .activityRun(items): items[0]
        }
    }

    public var id: String {
        switch self {
        case let .message(message): message.id
        case let .activityRun(items): "run.\(items[0].id)"
        }
    }

    public var at: Double { head.at }
    public var endAt: Double {
        switch self {
        case let .message(message): message.at
        case let .activityRun(items): items.last?.at ?? head.at
        }
    }
    public var role: Message.Role { head.role }
    public var kind: Message.Kind { head.kind }
    public var senderName: String? { head.from?.name }
}

public func rosterPreview(_ messages: [Message], detail: ActivityDetail) -> String {
    guard let last = messages.last(where: { $0.kind != .digest && (detail != .hidden || $0.kind != .activity) }) else { return "" }
    guard detail == .reduced, last.kind == .activity, last.tool?.ok != false else { return previewText(of: last) }
    guard let row = transcriptRows(messages, detail: detail).last(where: { $0.kind != .digest }) else { return "" }
    switch row {
    case let .message(message):
        return previewText(of: message)
    case let .activityRun(items):
        let running = items.contains { $0.tool?.ok == nil }
        return "\(running ? "Running" : "Ran") \(items.count) steps"
    }
}

func previewText(of message: Message) -> String {
    if let receipt = message.publishedPage { return receipt.title }
    switch message.kind {
    case .text:
        let text = message.text ?? ""
        return PublishedPagePreview.containsOwnerAddress(text) ? "" : text
    case .options:
        guard let card = message.card else { return "" }
        return card.isPending && !card.subtitle.isEmpty ? card.subtitle : card.title
    case .secret:
        return message.secret?.label ?? message.text ?? "Credential required"
    case .activity: return message.tool?.name ?? ""
    case .digest: return ""
    case .screen: return "Screenshot"
    case .app, .unknown: return message.text ?? ""
    }
}

public func transcriptRows(_ input: [Message], detail: ActivityDetail, revealing: String? = nil) -> [TranscriptRow] {
    let messages = input.filter { $0.kind != .digest || (detail != .hidden && $0.digest?.isVisible == true) }
    switch detail {
    case .full:
        return messages.map(TranscriptRow.message)
    case .hidden:
        return messages.filter { $0.kind != .activity || $0.id == revealing }.map(TranscriptRow.message)
    case .reduced:
        var rows: [TranscriptRow] = []
        var run: [Message] = []

        func flush() {
            if run.count > 1 {
                rows.append(.activityRun(run))
            } else {
                rows.append(contentsOf: run.map(TranscriptRow.message))
            }
            run.removeAll()
        }

        for message in messages {
            guard message.kind == .activity, message.id != revealing else {
                flush()
                rows.append(.message(message))
                continue
            }
            if message.tool?.ok == false {
                flush()
                rows.append(.message(message))
                continue
            }
            run.append(message)
        }
        flush()
        return rows
    }
}

public enum MessageNotice: Hashable, Sendable {
    case read
    case unread(Int?)

    public var isUnread: Bool { self != .read }

    public func badgeCount(unreadConversations: @autoclosure () -> Int) -> Int {
        guard isUnread else { return 0 }
        return count ?? max(1, unreadConversations())
    }

    public var count: Int? {
        if case let .unread(value) = self { return value }
        return nil
    }

    public mutating func include(_ notice: MessageNotice) {
        guard notice.isUnread else { return }
        if !isUnread { self = notice }
        else if let total = count, let extra = notice.count { self = .unread(total + extra) }
        else { self = .unread(nil) }
    }
}

extension Message {
    private var conversationText: String? {
        guard kind == .text, role != .unknown, at.isFinite, at > 0,
              draftBlock == nil, threadRef == nil, comm == nil, inbox == nil, relay == nil,
              peerAsk == nil, peerPost == nil, reaction == nil, webhookContent == nil,
              automated != true, relayed != true, aside != true, webhookPost != true,
              role != .bot || turnId == nil || turnTerminal == true,
              let text, !text.isEmpty else { return nil }
        return text
    }

    public var canAcknowledgeReply: Bool {
        role == .bot && conversationText != nil
    }

    public var canPreviewInList: Bool {
        guard let text = conversationText else { return false }
        return !text.localizedCaseInsensitiveContains("<attached-") && !text.localizedCaseInsensitiveContains("<file-ref")
    }
}

public struct LiveReplyNotices {
    private static let clockSkewMilliseconds: Double = 5_000

    private struct Snapshot {
        let bot: String
        let reply: String?
        let snoozedUntil: Double?
    }
    private var previous: [String: Snapshot] = [:]
    private var started: Double?
    private var delivered: [String] = []

    public init() {}

    public mutating func refresh(_ state: CompanionState, now: Double) -> Bool {
        if started == nil { started = now }
        var next: [String: Snapshot] = [:]
        var arrived = false
        for bot in state.bots where bot.hidden != true {
            let tasks = Dictionary(grouping: bot.visibleTasks, by: \.threadId)
            for (thread, matches) in tasks {
                guard matches.count == 1, !thread.isEmpty, let task = matches.first,
                      task.archivedAt == nil, task.heldUnread == nil, task.private != true, task.shopReadOnly != true else { continue }
                let until = task.snoozedUntil
                next[thread] = Snapshot(bot: bot.id, reply: task.unreadThroughId, snoozedUntil: until)
                guard let prior = previous[thread], prior.bot == bot.id,
                      task.unread == true, (task.unreadCount ?? 0) > 0,
                      let id = task.unreadThroughId, id.hasSuffix("-answer"), id.count > 7,
                      prior.reply != id, !delivered.contains(id), until != 0 else { continue }
                let at: Double
                if thread == bot.threadId || state.messages[thread] != nil || state.hasLoadedPage(forThread: thread) ||
                    state.activeLeafIds[thread] != nil {
                    let rows = state.visibleTranscript(forThread: thread)
                    let leaf = state.activeLeafIds[thread] ?? (thread == bot.threadId ? bot.activeLeafId : nil)
                    guard leaf == nil || rows.last?.id == leaf,
                          let reply = rows.last(where: { $0.id == id }), reply.canAcknowledgeReply,
                          task.unreadThroughAt.map({ $0 == reply.at }) ?? true else { continue }
                    at = reply.at
                } else {
                    guard let timestamp = task.unreadThroughAt else { continue }
                    at = timestamp
                }
                guard at.isFinite, at > 0, at >= (started ?? now) - Self.clockSkewMilliseconds,
                      at <= now + Self.clockSkewMilliseconds,
                      (until ?? 0) <= at, (prior.snoozedUntil ?? 0) <= at else { continue }
                delivered.append(id)
                if delivered.count > 128 { delivered.removeFirst() }
                arrived = true
            }
        }
        previous = next
        return arrived
    }

    public static func isLive(sequence: Int?, after snapshot: Int?) -> Bool {
        guard let snapshot, let sequence else { return false }
        return sequence > snapshot
    }
}

public struct MessageLine: Hashable, Sendable {
    public let text: String
    public let at: Double
    public let notice: MessageNotice

    public init(messages: [Message], unread: Bool, lastReadID: String?, held: Bool = false, reported: Int? = nil) {
        let last = messages.last(where: \.canPreviewInList)
        let body = last.map { message in
            if let receipt = message.publishedPage { return receipt.title }
            return PublishedPagePreview.containsOwnerAddress(message.text ?? "") ? "" : message.selectableText
        } ?? ""
        text = body.prefix(320).split(whereSeparator: \.isWhitespace).joined(separator: " ")
        at = last?.at ?? 0
        guard unread else { notice = .read; return }
        if !held, let reported, (1...Int(Int32.max)).contains(reported) {
            notice = .unread(reported)
            return
        }
        guard !held, let lastReadID, !lastReadID.isEmpty,
              let boundary = messages.lastIndex(where: { $0.id == lastReadID }) else {
            notice = .unread(nil)
            return
        }
        let total = messages[(boundary + 1)...].reduce(0) {
            $0 + ($1.role == .bot && $1.canPreviewInList ? 1 : 0)
        }
        notice = .unread(total > 0 ? total : nil)
    }
}

extension CompanionState {
    public func allowsSearchTarget(_ hit: SearchHit) -> Bool {
        guard hit.kind != .digest, !hit.threadId.isEmpty, !hit.messageId.isEmpty else { return false }
        let tasks: [BotTask]?
        switch (hit.botId, hit.groupId) {
        case let (.some(id), nil):
            guard let owner = bot(forThread: hit.threadId), owner.id == id, owner.hidden != true else { return false }
            tasks = owner.tasks
        case let (nil, .some(id)):
            guard let room = room(forThread: hit.threadId), room.id == id else { return false }
            tasks = room.tasks
        default: return false
        }
        guard let tasks, !tasks.isEmpty else { return true }
        let matches = tasks.filter { $0.threadId == hit.threadId }
        guard matches.count == 1, let task = matches.first else { return false }
        return task.private != true && task.shopReadOnly != true && task.routineRunId == nil
    }

    public func searchPreview(for hit: SearchHit) -> String {
        guard allowsSearchTarget(hit), hit.previewSafe != false, hit.role != .unknown else { return "" }
        let matches = messages[hit.threadId]?.filter { $0.id == hit.messageId } ?? []
        guard matches.count <= 1, hit.previewSafe == true || !matches.isEmpty else { return "" }
        let known = matches.first
        if let known {
            guard known.role == hit.role, known.kind == hit.kind else { return "" }
            if hit.kind == .text && !known.canPreviewInList { return "" }
        }
        let text = hit.displayedPublishedPageSnippet(knownMessage: known)
        return text.localizedCaseInsensitiveContains("<attached-") || text.localizedCaseInsensitiveContains("<file-ref") ? "" : text
    }

    public func messageLine(threadID: String, task: BotTask?, unread: Bool, roomCursor: String? = nil) -> MessageLine {
        let task = task?.threadId == threadID ? task : nil
        guard task?.shopReadOnly != true, task?.private != true, task?.routineRunId == nil else {
            return MessageLine(messages: [], unread: false, lastReadID: nil)
        }
        let visible = visibleTranscript(forThread: threadID)
        let leaf = activeLeafIds[threadID] ?? bot(forThread: threadID)?.activeLeafId
        var previous: String?
        var seen = Set<String>()
        let resolved = (leaf == nil || visible.last?.id == leaf) && visible.allSatisfy { message in
            defer { previous = message.id }
            return !message.id.isEmpty && seen.insert(message.id).inserted &&
                (previous == nil || message.parentId == nil || message.parentId == previous)
        }
        let boundary = (task?.updatedAt ?? 0) <= (visible.last?.at ?? 0) ? roomCursor ?? task?.lastReadMessageId : nil
        return MessageLine(messages: resolved ? visible : [], unread: task?.unread ?? unread,
                           lastReadID: boundary, held: task?.heldUnread != nil, reported: task?.unreadCount)
    }

    public func notices(tasks: [BotTask]?, threadID: String, unread: Bool, roomCursor: String? = nil,
                        excluding: String? = nil) -> MessageNotice {
        var result = MessageNotice.read
        if let tasks, tasks.contains(where: { $0.unread != nil }) {
            for task in tasks where task.unread == true && task.routineRunId == nil && task.threadId != excluding {
                let line = messageLine(threadID: task.threadId, task: task, unread: true,
                                       roomCursor: task.threadId == threadID ? roomCursor : nil)
                result.include(line.notice)
            }
        } else if unread && threadID != excluding && (tasks?.contains { $0.routineRunId == nil } ?? true) {
            result = messageLine(threadID: threadID, task: nil, unread: true, roomCursor: roomCursor).notice
        }
        return result
    }

    public func messageNotices(excluding: String? = nil) -> MessageNotice {
        var result = MessageNotice.read
        for bot in bots where bot.hidden != true {
            result.include(notices(tasks: bot.tasks, threadID: bot.threadId, unread: bot.unread, excluding: excluding))
        }
        for room in rooms {
            result.include(notices(tasks: room.tasks, threadID: room.threadId, unread: room.unread,
                                   roomCursor: room.lastReadMessageId, excluding: excluding))
        }
        return result
    }
}
