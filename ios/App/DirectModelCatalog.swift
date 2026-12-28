import Foundation

struct DirectModelCatalog {
    var list: [String]?
    private(set) var refreshed: Date?

    mutating func replace(_ items: [String], at date: Date = .now) {
        list = items
        refreshed = date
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

    private struct Page: Decodable {
        struct Entry: Decodable {
            struct Modes: Decodable {
                let input_modalities: [String]?
                let output_modalities: [String]?
            }
            struct Capabilities: Decodable { let completion_chat: Bool? }
            let id: String?
            let name: String?
            let aliases: [String]?
            let architecture: Modes?
            let capabilities: Capabilities?
            let input_modalities: [String]?
            let output_modalities: [String]?
            let supportedGenerationMethods: [String]?
            let active: Bool?
            let status: String?

            var chat: Bool {
                let input = architecture?.input_modalities ?? input_modalities
                let output = architecture?.output_modalities ?? output_modalities
                let unavailable = ["inactive", "retired", "discontinued", "disabled", "removed", "unavailable"]
                return active != false && !unavailable.contains(status?.lowercased() ?? "") &&
                    input?.contains("text") != false && output?.contains("text") != false &&
                    capabilities?.completion_chat != false && supportedGenerationMethods?.contains("generateContent") != false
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
        let provider = credential.provider
        var next: URLQueryItem?
        var seen = Set<String>()
        var cursors = Set<String>()
        var models = [String]()
        let excluded = #"(?:^|[.:/_-])(?:audio|speech|image|images|realtime|embed[a-z]*|moderation|whisper|transcribe|tts|sora|video|batch|rerank|live|codex|deep-research|computer-use|search-api|guard|instruct-search)(?:[.:/_-]|$)"#
        var bytes = 0
        repeat {
            try Task.checkCancellation()
            let data = try await fetch(request(credential, next: next))
            bytes += data.count
            guard bytes <= 12_000_000 else { throw DirectChatError.failed }
            let page = try JSONDecoder().decode(Page.self, from: data)
            guard let rows = page.data ?? page.models else { throw DirectChatError.failed }
            for row in rows where row.chat {
                guard let raw = row.id ?? row.name else { continue }
                let names = [raw] + (provider == .grok ? row.aliases ?? [] : [])
                for name in names {
                    let id = provider == .gemini && name.hasPrefix("models/") ? String(name.dropFirst(7)) : name
                    guard id.range(of: excluded, options: [.regularExpression, .caseInsensitive]) == nil,
                          (try? DirectCredential(provider: provider, model: id, key: credential.key)) != nil,
                          seen.insert(id).inserted else { continue }
                    models.append(id)
                }
            }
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
        return models.sorted { $0.localizedStandardCompare($1) == .orderedAscending }
    }

    static func read(_ credential: DirectCredential) async throws -> [String] {
        #if DEBUG && MOBILE_CHAT_FIXTURE
        if ProcessInfo.processInfo.arguments.contains("--isolated-api-home-test"), credential.key == "fixture-local-only" {
            return try await collect(credential) { _ in
                Data(#"{"data":[{"id":"gpt-5.4-mini"},{"id":"qa-new-chat-model"}]}"#.utf8)
            }
        }
        #endif
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.urlCredentialStorage = nil
        config.httpCookieStorage = nil
        config.timeoutIntervalForResource = 15
        let session = URLSession(configuration: config, delegate: DirectChatTransport(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        return try await collect(credential) { request in
            let (bytes, response) = try await session.bytes(for: request)
            guard let http = response as? HTTPURLResponse, http.url == request.url else { throw DirectChatError.failed }
            if [401, 403].contains(http.statusCode) { throw DirectChatError.invalid }
            guard http.statusCode == 200 else { throw DirectChatError.failed }
            var body = Data()
            for try await byte in bytes {
                guard body.count < 6_000_000 else { throw DirectChatError.failed }
                body.append(byte)
            }
            return body
        }
    }
}
