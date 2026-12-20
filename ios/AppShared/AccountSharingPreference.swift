import CompanionCore
import CryptoKit
import Foundation

struct AccountSharingPreference {
    private let key: String
    private let fingerprint: Data

    init(connection: String, origin: String, session: String) {
        key = Self.key(for: connection)
        fingerprint = Data(SHA256.hash(data: Data("account-sharing-v1\0\(origin)\0\(session)".utf8)))
    }

    private static func key(for connection: String) -> String {
        "accountSharing." + Data(SHA256.hash(data: Data(connection.utf8))).base64EncodedString()
    }

    // The app and its Share extension must consult the same decision. A missing
    // group or a new bearer requires a new grant. Never share the bearer here.
    var allowed: Bool {
        OpenMausSharedConfiguration.sharedDefaults?.data(forKey: key) == fingerprint
    }

    func setAllowed(_ value: Bool) {
        UserDefaults.standard.removeObject(forKey: key)
        let defaults = OpenMausSharedConfiguration.sharedDefaults
        if value { defaults?.set(fingerprint, forKey: key) }
        else { defaults?.removeObject(forKey: key) }
    }

    static func forget(_ connection: String) {
        UserDefaults.standard.removeObject(forKey: key(for: connection))
        OpenMausSharedConfiguration.sharedDefaults?.removeObject(forKey: key(for: connection))
    }

    static func permitsShare(to connection: Connection, session: String) -> Bool {
        guard connection.serverEnvironmentId?.hasPrefix("startupbot-mobile:") == true else { return true }
        guard let origin = connection.baseURL, !session.isEmpty else { return false }
        return Self(connection: connection.id, origin: origin.absoluteString, session: session).allowed
    }
}
