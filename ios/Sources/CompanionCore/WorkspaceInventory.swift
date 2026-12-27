import Foundation

public extension Connection {
    var mayReadTeamFileInventory: Bool {
        guard let environment = serverEnvironmentId, !environment.isEmpty, !environment.hasPrefix("startupbot-mobile:") else { return false }
        return serverScopes?.contains("client") == true || serverScopes?.contains("admin") == true
    }
    var mayReadWorkspaceInventory: Bool { pairedWithServer ? mayReadTeamFileInventory : mayReadAppsDashboard }
}

public enum WorkspaceInventoryPath {
    public static func safeName(_ name: String) -> Bool {
        guard !name.isEmpty, name.utf16.count <= 255, name.trimmingCharacters(in: .whitespacesAndNewlines) == name else { return false }
        var decoded = name
        for _ in 0..<2 { decoded = decoded.removingPercentEncoding ?? decoded }
        return decoded != "." && decoded != ".." && decoded.trimmingCharacters(in: .whitespacesAndNewlines) == decoded &&
            decoded.range(of: "^[^/\\\\:?#\\p{Cc}\\p{Cf}]+$", options: .regularExpression) != nil &&
            decoded.range(of: "(%[0-9a-f]{2}|omb_page_code|\\.mausbot\\.page|\\.netlify\\.app)", options: [.caseInsensitive, .regularExpression]) == nil
    }
    public static func isCanonical(_ path: String) -> Bool {
        path.utf16.count <= 1024 && (path.isEmpty || path.components(separatedBy: "/").allSatisfy(safeName))
    }
    public static func joined(_ parent: String, _ name: String) -> String? {
        guard isCanonical(parent), safeName(name) else { return nil }
        let joined = parent.isEmpty ? name : parent + "/" + name
        return isCanonical(joined) ? joined : nil
    }
    public static func isBotID(_ id: String) -> Bool {
        id.utf16.count <= 128 && id.range(of: "^[A-Za-z0-9_-]+$", options: .regularExpression) != nil
    }
}

public struct WorkspaceSharedFile: Decodable, Sendable {
    public let name: String?
    public let sharedAt: Double
    private enum CodingKeys: String, CodingKey { case name, sharedAt }
    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        let proposed = try values.decodeIfPresent(String.self, forKey: .name)
        name = proposed.flatMap { WorkspaceInventoryPath.safeName($0) ? $0 : nil }
        sharedAt = try values.decode(Double.self, forKey: .sharedAt)
    }
}
public struct WorkspaceSharedFiles: Decodable, Sendable {
    public let files: [WorkspaceSharedFile]
    public let limited: Bool
}
struct TeamInventoryWire: Decodable {
    let path: String
    let entries: [Entry]
    struct Entry: Decodable { let name: String; let path: String; let kind: String; let size: Int64 }
    func projected(expected: String) throws -> WorkspaceTeamFiles {
        guard path == expected, WorkspaceInventoryPath.isCanonical(path) else { throw APIError.transport("Invalid team file listing.") }
        var seen = Set<String>()
        var result: [WorkspaceTeamFile] = []
        var limited = entries.count > 200
        for row in entries.prefix(200) {
            guard let full = WorkspaceInventoryPath.joined(path, row.name), full == row.path,
                  let kind = WorkspaceTeamFile.Kind(rawValue: row.kind), row.size >= 0, seen.insert(full).inserted else { limited = true; continue }
            result.append(WorkspaceTeamFile(name: row.name, relativePath: full, kind: kind, size: row.size))
        }
        return WorkspaceTeamFiles(entries: result, limited: limited)
    }
}
public struct WorkspaceTeamFile: Identifiable, Sendable {
    public enum Kind: String, Equatable, Sendable { case file, folder }
    public var id: String { relativePath }
    public let name: String
    public let relativePath: String
    public let kind: Kind
    public let size: Int64
}
public struct WorkspaceTeamFiles: Sendable {
    public let entries: [WorkspaceTeamFile]
    public let limited: Bool
}
