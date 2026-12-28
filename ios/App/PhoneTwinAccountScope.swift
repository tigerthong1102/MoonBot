import Foundation
import CryptoKit
import CompanionCore

/// The gateway returns the stable mobile account ID only after authentication, bound to issuer and account.
struct PhoneTwinOwner: Hashable {
    let directoryKey: String

    init?(connection: Connection) {
        guard connection.id.range(of: "^mobile-[a-f0-9]{64}$", options: .regularExpression) != nil,
              let environment = connection.serverEnvironmentId,
              environment.hasPrefix("startupbot-mobile:"),
              let issuer = URL(string: String(environment.dropFirst("startupbot-mobile:".count))),
              let endpoint = connection.baseURL,
              Self.origin(issuer) != nil, Self.origin(issuer) == Self.origin(endpoint) else { return nil }
        directoryKey = SHA256.hash(data: Data(("phone-twin-account-v1\0" + environment + "\0" + connection.id).utf8))
            .map { String(format: "%02x", $0) }.joined()
    }

    private static func origin(_ url: URL) -> String? {
        guard url.scheme == "https", let host = url.host, url.user == nil, url.password == nil,
              url.query == nil, url.fragment == nil, url.path.isEmpty || url.path == "/" else { return nil }
        return host.lowercased() + ":" + String(url.port ?? 443)
    }

    func database(in applicationSupport: URL) throws -> URL {
        var folder = applicationSupport.appendingPathComponent("PhoneTwin/accounts/" + directoryKey, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true,
                                               attributes: [.protectionKey: FileProtectionType.complete])
        var flags = URLResourceValues()
        flags.isExcludedFromBackup = true
        try folder.setResourceValues(flags)
        return folder.appendingPathComponent("chat.sqlite")
    }

    nonisolated func chatReferences(_ question: String, chief: Bool) throws -> [DeviceSource] {
        let root = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: false)
        let path = root.appendingPathComponent("PhoneTwin/accounts/" + directoryKey + "/chat.sqlite").path
        guard FileManager.default.fileExists(atPath: path) else { return [] }
        return try PhoneTwinChat(path: path).references(for: question, scope: chief ? "ken" : "personal")
    }

    static func hasUnassignedLegacyData(in applicationSupport: URL) -> Bool {
        // Metadata check only; never open, export, migrate or delete this unassigned database.
        FileManager.default.fileExists(atPath:
            applicationSupport.appendingPathComponent("PhoneTwin/chat.sqlite").path)
    }
}

struct PhoneTwinScope: Hashable {
    let owner: PhoneTwinOwner
    let clientRevision: UUID
}
