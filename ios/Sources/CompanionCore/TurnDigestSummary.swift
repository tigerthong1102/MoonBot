// Modified for StartupBot; original copyright and license retained.
import Foundation

public struct TurnDigestSummary: Codable, Hashable, Sendable {
    private struct Entry: Codable, Hashable, Sendable {}
    private struct Files: Codable, Hashable, Sendable {
        let changed, added, deleted: [String]?
        let truncated: Int?
        var hasChanges: Bool {
            [changed, added, deleted].contains { $0?.isEmpty == false } || (truncated ?? 0) > 0
        }
    }

    private enum CodingKeys: String, CodingKey {
        case durationMs, toolCalls, tools, toolsDropped, files, memory, memoryDropped
    }
    public let durationMs, toolCalls: Int?
    private let tools, memory: [Entry]?
    private let toolsDropped, memoryDropped: Int?
    private let files: Files?

    public init(from decoder: Decoder) throws {
        let fields = try? decoder.container(keyedBy: CodingKeys.self)
        func positive(_ key: CodingKeys) -> Int? {
            guard let number = try? fields?.decode(Int.self, forKey: key), number > 0 else { return nil }
            return number
        }
        durationMs = positive(.durationMs)
        toolCalls = positive(.toolCalls)
        toolsDropped = positive(.toolsDropped)
        memoryDropped = positive(.memoryDropped)
        tools = try? fields?.decode([Entry].self, forKey: .tools)
        memory = try? fields?.decode([Entry].self, forKey: .memory)
        files = try? fields?.decode(Files.self, forKey: .files)
    }

    public var hasActivity: Bool {
        toolCalls != nil || tools?.isEmpty == false || memory?.isEmpty == false ||
            files?.hasChanges == true || toolsDropped != nil || memoryDropped != nil
    }
    public var isVisible: Bool { durationMs != nil || hasActivity }
}
