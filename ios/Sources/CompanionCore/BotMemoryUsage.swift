import Foundation

public extension Connection {
    var mayReadBotMemoryUsage: Bool {
        if let environment = serverEnvironmentId { return !environment.isEmpty && !environment.hasPrefix("startupbot-mobile:") && serverScopes?.contains("admin") == true }
        return mayReadAppsDashboard
    }
}
/// Numeric counters only; no content, hash, path, topic or journal.
public struct BotMemoryUsage: Decodable, Sendable {
    public let lines: Int64
    public let bytes: Int64
    public let maxLines: Int64
    public let maxBytes: Int64
    public let loadedLines: Int64
    public let loadedBytes: Int64
    public let truncated: Bool
    public var isValid: Bool {
        [lines, bytes, maxLines, maxBytes, loadedLines, loadedBytes].allSatisfy { $0 >= 0 && $0 <= 9_007_199_254_740_991 } && maxLines > 0 && maxBytes > 0 &&
            loadedLines <= lines && loadedBytes <= bytes && loadedLines <= maxLines && loadedBytes <= maxBytes && truncated == (loadedLines < lines || loadedBytes < bytes)
    }
}
struct BotMemoryUsageWire: Decodable { let index: BotMemoryUsage }
