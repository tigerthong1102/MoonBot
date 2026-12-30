// Modified for StartupBot; original copyright and license retained.
import Foundation

public struct BotThreadGroup: Identifiable, Hashable, Sendable {
    public let project: BotProject?
    public let tasks: [BotTask]

    public var id: String { project.map { "project:\($0.id)" } ?? "unfiled" }
}

public enum ThreadPreference: Sendable {
    case pin(Bool)
    case archive(Bool)

    var patch: [String: Any] {
        switch self {
        case .pin(let value): return ["pinned": value]
        case .archive(false): return ["archivedAt": NSNull()]
        case .archive(true): return ["archivedAt": Int64(Date().timeIntervalSince1970 * 1000)]
        }
    }
}

extension BotTask {
    fileprivate var listOrder: Int {
        if archivedAt != nil { return 2 }
        return pinned == true ? 0 : 1
    }

    public var displayTitle: String { displayTitle(untitled: "Untitled thread") }

    public func displayTitle(untitled: String) -> String {
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? untitled : trimmed
    }
}

public struct ThreadFolderMoveScope: Equatable, Sendable {
    public let connectionId: String?
    public let revision: UUID
    public let streamEpoch: UInt64

    public init(connectionId: String?, revision: UUID, streamEpoch: UInt64) {
        self.connectionId = connectionId
        self.revision = revision
        self.streamEpoch = streamEpoch
    }

    public func authorizes(_ current: Self) -> Bool {
        connectionId != nil && self == current
    }
}

public enum ThreadFolderMovePolicy {
    public static func confirms(bot: Bot, threadId: String, projectId: String?) -> Bool {
        let matches = (bot.tasks ?? []).filter { $0.threadId == threadId }
        guard matches.count == 1, let task = matches.first,
              bot.mainThreadId?.isEmpty == false, threadId != bot.mainThreadId, task.routineRunId == nil,
              task.projectId == projectId else { return false }
        return projectId == nil || bot.projects?.contains { $0.id == projectId } == true
    }

    public static func canOffer(bot: Bot, task: BotTask) -> Bool {
        bot.mainThreadId?.isEmpty == false &&
        task.threadId != bot.mainThreadId &&
        task.routineRunId == nil &&
        bot.projects?.isEmpty == false &&
        bot.visibleTasks.contains(where: { $0.threadId == task.threadId && $0.projectId == task.projectId })
    }

    public static func accepts(bot: Bot, task: BotTask, projectId: String?) -> Bool {
        canOffer(bot: bot, task: task) &&
        projectId != task.projectId &&
        (projectId == nil || bot.projects?.contains(where: { $0.id == projectId }) == true)
    }
}

extension Bot {
    public func threadGroups(matching query: String = "", untitled: String = "Untitled thread",
                             titleForSearch: ((BotTask) -> String)? = nil) -> [BotThreadGroup] {
        let threads: [BotTask]
        if tasks == nil {
            threads = [BotTask(
                threadId: threadId, title: "", createdAt: createdAt,
                modelSelection: modelSelection, busy: busy, unread: unread,
                approvalMode: approvalMode, autoApprove: autoApprove, alwaysAllow: alwaysAllow
            )]
        } else {
            threads = visibleTasks.sorted { $0.listOrder < $1.listOrder }
        }

        var projectIDs = Set<String>()
        var groups = (projects ?? []).compactMap { project -> BotThreadGroup? in
            guard projectIDs.insert(project.id).inserted else { return nil }
            let filed = threads.filter { $0.projectId == project.id }
            return filed.isEmpty ? nil : BotThreadGroup(project: project, tasks: filed)
        }
        let unfiled = threads.filter { task in
            task.projectId.map { !projectIDs.contains($0) } ?? true
        }
        if !unfiled.isEmpty {
            groups.append(BotThreadGroup(project: nil, tasks: unfiled))
        }

        let search = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !search.isEmpty else { return groups }
        return groups.compactMap { group in
            if group.project?.name.localizedStandardContains(search) == true { return group }
            let matches = group.tasks.filter {
                (titleForSearch?($0) ?? $0.displayTitle(untitled: untitled)).localizedStandardContains(search)
            }
            return matches.isEmpty ? nil : BotThreadGroup(project: group.project, tasks: matches)
        }
    }
}

extension Fleet {
    /// Read-only labels while approval pages are pending. No partially hydrated chat is actionable.
    public var loadingWork: [String] {
        func labels(_ name: String, _ selected: String, _ tasks: [BotTask]?) -> [String] {
            let shown = (tasks ?? []).filter {
                $0.routineRunId == nil && ($0.threadId == selected || $0.busy == true ||
                    ["working", "queued", "waiting-on-you"].contains($0.activity ?? ""))
            }
            return shown.isEmpty ? [name] : shown.map { $0.title.isEmpty ? name : name + " · " + $0.title }
        }
        return bots.filter { $0.hidden != true }.flatMap { labels($0.name, $0.threadId, $0.tasks) }
            + groups.flatMap { labels($0.name, $0.threadId, $0.tasks) }
    }
}
