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
