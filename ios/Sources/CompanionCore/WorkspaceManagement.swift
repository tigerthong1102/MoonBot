// Read-only phone projection; deliberately omits secret values and memory contents.
import Foundation

public struct WorkspaceSkills: Decodable, Sendable {
    public let skills: [Entry]
    public struct Entry: Decodable, Sendable {
        public let name: String
        public let enabled: Bool
    }
}
public struct WorkspaceMemoryCapacity: Decodable, Sendable {
    public let index: Index
    public struct Index: Decodable, Sendable {
        public let lines: Int
        public let maxLines: Int
        public let bytes: Int
        public let maxBytes: Int
    }
}
public struct WorkspaceVaultIndex: Decodable, Sendable {
    public let secrets: [Item]
    public let logins: [Item]
    public struct Item: Decodable, Sendable {
        public let id: String
    }
}

/// Read-only resources are bound to one live authenticated client lifetime.
public struct WorkspaceResourceScope: Equatable, Sendable {
    public let connectionID: String
    public let clientRevision: UUID
    public let liveRevision: UUID

    public init(connectionID: String, clientRevision: UUID, liveRevision: UUID) {
        self.connectionID = connectionID
        self.clientRevision = clientRevision
        self.liveRevision = liveRevision
    }

    public func permits(current: WorkspaceResourceScope?, botID: String? = nil, visibleBotIDs: Set<String> = []) -> Bool {
        guard current == self else { return false }
        guard let botID else { return true }
        return !botID.isEmpty && botID.utf8.allSatisfy {
            (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || $0 == 45 || $0 == 95
        } && visibleBotIDs.contains(botID)
    }
}
