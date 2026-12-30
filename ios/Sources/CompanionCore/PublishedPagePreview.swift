import Foundation

/// A paired transcript can show a receipt. Only a confirmed public page has a portable link;
/// private server paths, browser grants and administrative actions are not part of this model.
public struct PublishedPagePreview: Codable, Equatable, Hashable, Sendable {
    public enum State: String, Sendable, Codable { case live, uncertain, unpublished, limit, unavailable }
    public let state: State
    public let title: String
    public let ownerOnly: Bool
    public let publicURL: URL?

    private enum Keys: String, CodingKey { case state, title, pageId, url, visibility, uncertain }

    public init(from decoder: Decoder) throws {
        let fields = try? decoder.container(keyedBy: Keys.self)
        func string(_ key: Keys) -> String? { try? fields?.decode(String.self, forKey: key) }
        let label = string(.title)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let safeTitle = String(label.prefix(256))
        title = safeTitle.contains("://") || Self.containsOwnerAddress(safeTitle) ? "" : safeTitle
        let visibility = fields?.contains(.visibility) == true ? string(.visibility) : "public"
        ownerOnly = visibility == "owner"
        let uncertain = fields?.contains(.uncertain) == true ? try? fields?.decode(Bool.self, forKey: .uncertain) : false
        var link: URL?
        switch string(.state) {
        case "unpublished": state = .unpublished
        case "limit": state = .limit
        case "live" where uncertain == true: state = .uncertain
        case "live" where uncertain == false && ownerOnly: state = .live
        case "live" where uncertain == false && visibility == "public":
            link = Self.canonicalPublicURL(id: string(.pageId), candidate: string(.url))
            state = link == nil ? .unavailable : .live
        default: state = .unavailable
        }
        publicURL = link
    }

    static func containsOwnerAddress(_ text: String) -> Bool {
        let value = text.lowercased()
        return value.contains("/api/published-pages/") || value.contains("/api/owner-page-files/") || value.contains("omb_page_code=")
    }

    private static func canonicalPublicURL(id: String?, candidate: String?) -> URL? {
        guard let id, (20...63).contains(id.utf8.count), id.utf8.allSatisfy({ (97...122).contains($0) || (48...57).contains($0) }) else { return nil }
        let origin = "https://\(id).mausbot.page"
        guard candidate == origin || candidate == origin + "/" else { return nil }
        return URL(string: origin + "/")
    }

    public func encode(to encoder: Encoder) throws {
        var fields = encoder.container(keyedBy: Keys.self)
        try fields.encode(state == .uncertain ? "live" : state.rawValue, forKey: .state)
        try fields.encode(title, forKey: .title)
        if ownerOnly { try fields.encode("owner", forKey: .visibility) }
        if state == .uncertain { try fields.encode(true, forKey: .uncertain) }
        if let url = publicURL, let id = url.host?.split(separator: ".").first {
            try fields.encode(String(id), forKey: .pageId)
            try fields.encode(url.absoluteString, forKey: .url)
        }
    }
}

extension SearchHit {
    public func displayedPublishedPageSnippet(knownMessage: Message?) -> String {
        if knownMessage?.id == messageId, let receipt = knownMessage?.publishedPage { return receipt.title }
        if knownMessage?.id == messageId, let text = knownMessage?.text, PublishedPagePreview.containsOwnerAddress(text) { return "" }
        return PublishedPagePreview.containsOwnerAddress(snippet) ? "" : snippet
    }
}
