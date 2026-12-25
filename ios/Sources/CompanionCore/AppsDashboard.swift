import Foundation

public extension Connection {
    var mayReadAppsDashboard: Bool {
        !((serverEnvironmentId ?? "").hasPrefix("startupbot-mobile:")) && canAdminister
    }
}

public struct DashboardSavedApp: Decodable, Identifiable, Sendable {
    public let id: String
    public let name: String
    public let bot: DashboardAppBot?
    public let manifest: Manifest

    public struct Manifest: Decodable, Sendable {
        public let description: String?
    }
}

public struct DashboardAppBot: Decodable, Sendable {
    public let name: String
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

    private enum CodingKeys: String, CodingKey {
        case id, title, bot, status, source, access, url
    }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        id = try values.decode(String.self, forKey: .id)
        title = try values.decode(String.self, forKey: .title)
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
        guard raw == authority || raw.hasPrefix(authority + "/") else { return nil }
        switch source {
        case "page":
            guard id.hasPrefix("page-") else { return nil }
            let pageID = String(id.dropFirst(5))
            guard pageID.range(of: "^[a-z0-9]{20,63}$", options: .regularExpression) != nil,
                  host == pageID + ".mausbot.page", parts.percentEncodedPath.isEmpty || parts.percentEncodedPath == "/" else { return nil }
        case "netlify":
            guard host.range(of: "^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.netlify\\.app$", options: .regularExpression) != nil else { return nil }
        default:
            return nil
        }
        return url
    }
}

public struct DashboardPublishedSites: Decodable, Sendable {
    public let apps: [DashboardPublishedSite]
}
