import Foundation

public extension Connection {
    var mayReadAppsDashboard: Bool {
        if let environment = serverEnvironmentId {
            return !environment.hasPrefix("startupbot-mobile:") && serverScopes?.contains("admin") == true
        }
        guard let localPairingId, UUID(uuidString: localPairingId) != nil else { return false }
        return serverScopes == nil &&
            companionDeviceId?.range(of: "^[A-Za-z0-9_-]{1,128}$", options: .regularExpression) != nil
    }
}

private let dashboardLinkMarkers = ["://", "/api/published-pages", "/api/owner-page-files", "omb_page_code", ".mausbot.page", ".netlify.app"]

/// Metadata may contain links, including one-time owner-page grants. It is not an alternate URL channel.
private func dashboardLabel(_ value: String) -> String {
    var inspected = value
    for _ in 0..<2 { inspected = inspected.removingPercentEncoding ?? inspected }
    let normalized = inspected.lowercased().replacingOccurrences(of: "[\\s\\p{Cf}]+", with: "", options: .regularExpression)
    return dashboardLinkMarkers.contains(where: { normalized.contains($0) }) ? "" : value
}

public struct DashboardSavedApp: Decodable, Identifiable, Sendable {
    public let id: String
    public let name: String
    public let bot: DashboardAppBot?
    public let manifest: Manifest

    private enum CodingKeys: String, CodingKey { case id, name, bot, manifest }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        id = try values.decode(String.self, forKey: .id)
        name = dashboardLabel(try values.decode(String.self, forKey: .name))
        bot = try values.decodeIfPresent(DashboardAppBot.self, forKey: .bot)
        manifest = try values.decode(Manifest.self, forKey: .manifest)
    }

    public struct Manifest: Decodable, Sendable {
        public let description: String?
        private enum CodingKeys: String, CodingKey { case description }

        public init(from decoder: Decoder) throws {
            let values = try decoder.container(keyedBy: CodingKeys.self)
            description = try values.decodeIfPresent(String.self, forKey: .description).map(dashboardLabel)
        }
    }
}

public struct DashboardAppBot: Decodable, Sendable {
    public let name: String
    private enum CodingKeys: String, CodingKey { case name }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        name = dashboardLabel(try values.decode(String.self, forKey: .name))
    }
}

public struct DashboardSavedApps: Decodable, Sendable {
    public let apps: [DashboardSavedApp]
}

/// The wire field "url" is discarded unless the site is eligible for an explicit public-browser open.
public struct DashboardPublishedSite: Decodable, Identifiable, Sendable {
    public let id: String
    public let title: String
    public let bot: DashboardAppBot
    public let status: String?
    public let safeOpenURL: URL?

    private enum CodingKeys: String, CodingKey { case id, title, bot, status, source, access, url }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        id = try values.decode(String.self, forKey: .id)
        title = dashboardLabel(try values.decode(String.self, forKey: .title))
        bot = try values.decode(DashboardAppBot.self, forKey: .bot)
        status = try values.decodeIfPresent(String.self, forKey: .status)
        let url = try values.decode(String.self, forKey: .url)
        let source = try values.decode(String.self, forKey: .source)
        let access = try values.decode(String.self, forKey: .access)
        safeOpenURL = Self.publicURL(url, id: id, source: source, access: access, status: status)
    }

    private static func publicURL(_ raw: String, id: String, source: String, access: String, status: String?) -> URL? {
        guard status == nil, ["public", "link"].contains(access),
              raw.utf8.count <= 2048, raw.utf8.allSatisfy({ $0 >= 0x21 && $0 <= 0x7e }),
              !raw.contains("\\"),
              let parts = URLComponents(string: raw),
              parts.scheme == "https", parts.user == nil, parts.password == nil, parts.port == nil,
              parts.query == nil, parts.fragment == nil, let host = parts.host, parts.percentEncodedHost == host,
              let url = parts.url else { return nil }
        let authority = "https://" + host
        guard raw == authority || raw == authority + "/" else { return nil }
        switch source {
        case "page":
            guard id.hasPrefix("page-") else { return nil }
            let pageID = String(id.dropFirst(5))
            guard pageID.range(of: "^[a-z0-9]{20,63}$", options: .regularExpression) != nil,
                  host == pageID + ".mausbot.page" else { return nil }
        case "netlify":
            guard access == "public",
                  host.range(of: "^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.netlify\\.app$", options: .regularExpression) != nil else { return nil }
        default:
            return nil
        }
        return url
    }
}

public struct DashboardPublishedSites: Decodable, Sendable {
    public let apps: [DashboardPublishedSite]
}
