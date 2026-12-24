import Foundation
import CompanionCore

enum AccountDeletion {
    static func destination(configured: String?, active: String?, environment: String?) -> URL? {
        guard let configured,
              let gateway = CompanionEndpoint(url: configured, kind: .hosted, priority: 0),
              active == gateway.url, environment == "startupbot-mobile:" + gateway.url,
              let url = URL(string: gateway.url) else { return nil }
        return url.appending(path: "native-account", directoryHint: .isDirectory)
    }
}
