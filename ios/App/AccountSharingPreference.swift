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

    var allowed: Bool {
        UserDefaults.standard.data(forKey: key) == fingerprint
    }

    func setAllowed(_ value: Bool) {
        if value { UserDefaults.standard.set(fingerprint, forKey: key) }
        else { UserDefaults.standard.removeObject(forKey: key) }
    }

    static func forget(_ connection: String) {
        UserDefaults.standard.removeObject(forKey: key(for: connection))
    }
}
