import Foundation

struct DirectModelCatalog {
    var list: [String]?
    private(set) var refreshed: Date?

    mutating func replace(_ items: [String], at date: Date = .now) {
        list = items
        refreshed = date
    }

    mutating func invalidate() {
        refreshed = nil
    }

    func needsRefresh(at date: Date = .now) -> Bool {
        guard let refreshed else { return true }
        let age = date.timeIntervalSince(refreshed)
        return age < 0 || age >= 900
    }

    func options(_ provider: DirectProvider) -> [String] { list ?? provider.models }

    func canChoose(_ value: String) -> Bool {
        list?.contains(value.trimmingCharacters(in: .whitespacesAndNewlines)) != false
    }

    struct Listing {
        let models: [String]
        let recommended: String?
    }

    private struct ReleaseDate: Decodable {
        let milliseconds: Int64?

        init(from decoder: Decoder) throws {
            let field = try decoder.singleValueContainer()
            let raw = (try? field.decode(String.self))?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            guard raw.utf8.count <= 64 else { milliseconds = nil; return }
            let value: Double
            if let number = (try? field.decode(Double.self)) ?? Double(raw) {
                value = number >= 100_000_000_000 ? number : number * 1000
            } else {
                let iso = raw.count == 10 ? raw + "T00:00:00Z" : raw
                let date = (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(iso))
                    ?? (try? Date.ISO8601FormatStyle().parse(iso))
                value = (date?.timeIntervalSince1970 ?? 0) * 1000
            }
            milliseconds = (1...253_402_300_799_999).contains(value) ? Int64(value) : nil
        }
    }

    private struct Page: Decodable {
        struct Entry: Decodable {
            struct Modes: Decodable {
                let input_modalities: [String]?
                let output_modalities: [String]?
            }
            struct Capabilities: Decodable { let completion_chat: Bool? }
            let id: String?
            let name: String?
            let created: ReleaseDate?
            let created_at: ReleaseDate?
            let aliases: [String]?
            let architecture: Modes?
            let capabilities: Capabilities?
            let input_modalities: [String]?
            let output_modalities: [String]?
            let supportedGenerationMethods: [String]?
            let active: Bool?
            let archived: Bool?
            let supported_endpoints: [String]?
            let status: String?

            func chats(on provider: DirectProvider) -> Bool {
                let input = architecture?.input_modalities ?? input_modalities
                let output = architecture?.output_modalities ?? output_modalities
                let unavailable = ["inactive", "retired", "discontinued", "disabled", "removed", "unavailable", "archived", "decommissioned",
                                   "unauthorized", "forbidden", "access_denied", "not_authorized"]
                let route = provider == .claude ? "messages" : "chat/completions"
                func text(_ values: [String]?, _ kind: String) -> Bool {
                    values?.contains { $0.lowercased() == "text" || (provider == .grok && $0.lowercased() == kind) } != false
                }
                return active != false && archived != true && !unavailable.contains(status?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? "") &&
                    text(input, "prompt_modality_text") && text(output, "sampler_modality_text") &&
                    capabilities?.completion_chat != false && supportedGenerationMethods?.contains("generateContent") != false &&
                    supported_endpoints?.contains(where: {
                        let path = $0.lowercased().replacingOccurrences(of: ".", with: "/")
                        return path == route || path.hasSuffix("/" + route)
                    }) != false
            }
        }
        let data: [Entry]?
        let models: [Entry]?
        let has_more: Bool?
        let last_id: String?
        let nextPageToken: String?
    }

    private static func request(_ credential: DirectCredential, next: URLQueryItem?) throws -> URLRequest {
        let provider = credential.provider
        try credential.validate()
        guard let endpoint = URL(string: provider.endpoint) else { throw DirectChatError.invalid }
        let base = provider == .claude ? endpoint.deletingLastPathComponent() :
            endpoint.deletingLastPathComponent().deletingLastPathComponent()
        let path = provider == .grok ? "language-models" : provider == .openRouter ? "models/user" : "models"
        let url = base.appendingPathComponent(path)
        var request = URLRequest(url: next.map { url.appending(queryItems: [$0]) } ?? url)
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        if provider == .claude {
            request.setValue(credential.key, forHTTPHeaderField: "x-api-key")
            request.setValue("2023-06-01", forHTTPHeaderField: "anthropic-version")
        } else {
            request.setValue("Bearer " + credential.key, forHTTPHeaderField: "Authorization")
        }
        return request
    }

    static func collect(_ credential: DirectCredential, fetch: (URLRequest) async throws -> Data) async throws -> [String] {
        try await listing(credential, fetch: fetch).models
    }

    static func listing(_ credential: DirectCredential, fetch: (URLRequest) async throws -> Data) async throws -> Listing {
        let provider = credential.provider
        var dates = [String: Int64]()
        var order = [String]()
        var next: URLQueryItem?
        var owners = [String: String]()
        var ambiguous = Set<String>()
        var denied = Set<String>()
        var cursors = Set<String>()
        var models = Set<String>()
        var bytes = 0
        repeat {
            try Task.checkCancellation()
            let data = try await fetch(request(credential, next: next))
            bytes += data.count
            guard bytes <= 12_000_000 else { throw DirectChatError.failed }
            let decoder = JSONDecoder()
            let page: Page
            if provider == .mistral, let array = try? decoder.decode([Page.Entry].self, from: data) {
                page = Page(data: array, models: nil, has_more: nil, last_id: nil, nextPageToken: nil)
            } else {
                page = try decoder.decode(Page.self, from: data)
            }
            guard let rows = page.data ?? page.models else { throw DirectChatError.failed }
            var hasValidID = false
            for row in rows {
                guard let raw = row.id ?? (provider == .gemini ? row.name : nil),
                      !raw.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw DirectChatError.failed }
                let source = provider == .gemini && raw.hasPrefix("models/") ? String(raw.dropFirst(7)) : raw
                guard (try? DirectCredential(provider: provider, model: source, key: credential.key))?.model == source else { continue }
                hasValidID = true
                let available = row.chats(on: provider) && provider.supportsChat(source)
                if !available { denied.insert(source) }
                if available, let date = row.created?.milliseconds ?? row.created_at?.milliseconds {
                    dates[source] = max(dates[source] ?? 0, date)
                }
                let aliases = provider == .grok || provider == .mistral ? row.aliases ?? [] : []
                for id in [source] + aliases {
                    guard (try? DirectCredential(provider: provider, model: id, key: credential.key))?.model == id else { continue }
                    if let owner = owners[id], owner != source { ambiguous.insert(id) }
                    owners[id] = source
                    if available && provider.supportsChat(id) && models.insert(id).inserted { order.append(id) }
                }
            }
            guard hasValidID || rows.isEmpty else { throw DirectChatError.failed }
            next = nil
            if page.has_more == true {
                guard let last = page.last_id, rows.contains(where: { $0.id == last }) else { throw DirectChatError.failed }
                next = URLQueryItem(name: provider == .claude ? "after_id" : "after", value: last)
            } else if let token = page.nextPageToken, !token.isEmpty {
                next = URLQueryItem(name: "pageToken", value: token)
            }
            if let cursor = next?.value {
                guard !cursor.isEmpty, cursor.utf8.count <= 512, !cursor.contains(credential.key),
                      cursors.count < 64, cursors.insert(cursor).inserted else { throw DirectChatError.failed }
            }
        } while next != nil
        let available = models.subtracting(ambiguous).filter { !denied.contains(owners[$0] ?? $0) }
        func date(_ id: String) -> Int64 { dates[owners[id] ?? id] ?? 0 }
        let latest = available.map(date).max()
        func candidate(_ id: String) -> Bool { available.contains(id) && date(id) == latest }
        let recommended = provider.models.first(where: candidate)
            ?? order.first { owners[$0] == $0 && candidate($0) }
            ?? order.first(where: candidate)
        return Listing(models: available.sorted { $0.localizedStandardCompare($1) == .orderedAscending },
                       recommended: recommended)
    }

    static func read(_ credential: DirectCredential) async throws -> Listing {
        #if DEBUG && MOBILE_CHAT_FIXTURE
        if ProcessInfo.processInfo.arguments.contains("--isolated-api-home-test"), credential.key == "fixture-local-only" {
            return try await listing(credential) { _ in
                Data(#"{"data":[{"id":"gpt-6.3-astra","created":1720000000},{"id":"qa-new-chat-model","created":1790000000}]}"#.utf8)
            }
        }
        #endif
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.urlCredentialStorage = nil
        config.httpCookieStorage = nil
        config.timeoutIntervalForResource = 15
        let session = URLSession(configuration: config, delegate: DirectChatTransport(), delegateQueue: nil)
        let deadline = ContinuousClock.now.advanced(by: .seconds(30))
        let timeout = Task {
            try await Task.sleep(until: deadline, clock: .continuous)
            session.invalidateAndCancel()
        }
        defer {
            timeout.cancel()
            session.invalidateAndCancel()
        }
        return try await listing(credential) { request in
            let remaining = ContinuousClock.now.duration(to: deadline)
            guard remaining > .zero else { throw DirectChatError.failed }
            var request = request
            request.timeoutInterval = min(15, Double(remaining.components.seconds) + Double(remaining.components.attoseconds) / 1e18)
            let (bytes, response) = try await session.bytes(for: request)
            guard let http = response as? HTTPURLResponse, http.url == request.url else { throw DirectChatError.failed }
            if [401, 403].contains(http.statusCode) { throw DirectChatError.invalid }
            guard http.statusCode == 200 else { throw DirectChatError.failed }
            var body = Data()
            for try await byte in bytes {
                guard body.count < 6_000_000, body.count % 4096 != 0 || ContinuousClock.now < deadline else { throw DirectChatError.failed }
                body.append(byte)
            }
            guard ContinuousClock.now < deadline else { throw DirectChatError.failed }
            return body
        }
    }
}
