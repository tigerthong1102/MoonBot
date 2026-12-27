// Modified for StartupBot.
import Foundation

public struct InstalledSkillSummary: Codable, Hashable, Identifiable, Sendable {
    public let name: String
    public let enabled: Bool
    public var id: String { name }

    var isValidName: Bool {
        let bytes = Array(name.utf8)
        guard (1...64).contains(bytes.count), bytes.first != 45, bytes.last != 45 else { return false }
        var priorHyphen = false
        for byte in bytes {
            if byte == 45 {
                if priorHyphen { return false }
                priorHyphen = true
            } else {
                guard (48...57).contains(byte) || (97...122).contains(byte) else { return false }
                priorHyphen = false
            }
        }
        return true
    }
}

public struct InstalledSkillsSummary: Codable, Hashable, Sendable {
    public let botId: String
    public let skills: [InstalledSkillSummary]
    public let truncated: Bool

    public func validated(for botId: String) -> Self? {
        guard self.botId == botId, skills.count <= 500, skills.allSatisfy(\.isValidName),
              Set(skills.map(\.name)).count == skills.count else { return nil }
        return self
    }
}
