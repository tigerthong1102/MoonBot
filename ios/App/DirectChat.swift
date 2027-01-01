import Foundation
import Security
import CryptoKit

enum DirectProvider: String, CaseIterable, Codable {
    case openAI = "OpenAI"
    case gemini = "Gemini"
    case claude = "Claude"
    case deepSeek = "DeepSeek"
    case openRouter = "OpenRouter"

    case grok = "Grok"
    case mistral = "Mistral"
    case qwen = "Qwen"
    case kimi = "Kimi"
    case minimax = "MiniMax"
    case groq = "Groq"
    case glm = "GLM"

    static func detected(in input: String) -> DirectProvider? {
        let value = input.trimmingCharacters(in: .whitespacesAndNewlines)
        let formats: [(String, DirectProvider)] = [
            ("sk-or-", .openRouter), ("sk-ant-", .claude), ("sk-proj-", .openAI), ("sk-svcacct-", .openAI),
            ("sk-api-", .minimax), ("xai-", .grok), ("AIza", .gemini), ("gsk_", .groq)
        ]
        return formats.first(where: { value.hasPrefix($0.0) })?.1
    }

    var endpoint: String {
        switch self {
        case .openAI: "https://api.openai.com/v1/chat/completions"
        case .gemini: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"
        case .claude: "https://api.anthropic.com/v1/messages"
        case .deepSeek: "https://api.deepseek.com/chat/completions"
        case .grok: "https://api.x.ai/v1/chat/completions"
        case .mistral: "https://api.mistral.ai/v1/chat/completions"
        case .qwen: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions"
        case .kimi: "https://api.moonshot.ai/v1/chat/completions"
        case .minimax: "https://api.minimax.io/v1/chat/completions"
        case .groq: "https://api.groq.com/openai/v1/chat/completions"
        case .glm: "https://api.z.ai/api/paas/v4/chat/completions"
        case .openRouter: "https://openrouter.ai/api/v1/chat/completions"
        }
    }

    private static let catalog: [String: [String]] = {
        guard let url = Bundle.main.url(forResource: "direct-models", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let entries = try? JSONDecoder().decode([String: [String]].self, from: data)
        else { return [:] }
        return Dictionary(uniqueKeysWithValues: allCases.map { provider in
            let id = provider == .claude ? "anthropic" : provider.rawValue.lowercased()
            return (id, (entries[id] ?? [provider.fallback]).filter(provider.supportsChat))
        })
    }()

    var models: [String] {
        Self.catalog[self == .claude ? "anthropic" : rawValue.lowercased()] ?? [fallback]
    }

    private static let notChat = try! NSRegularExpression(pattern: #"(?:^|[.:/_-])(?:audio|speech|images?|dall-e|realtime|embed[a-z]*|moderation|whisper|transcrib[a-z]*|transcription|tts|sora|video|batch|rerank[a-z]*|live|codex|deep-research|computer-use|search-api|guard|instruct-search|asr|ocr|voice)(?:[.:/_-]|$)"#)
    private static let unsupportedOpenAI = try! NSRegularExpression(pattern: #"(?:-pro\b|-(?:turbo-instruct|search-preview|preview-search)(?:-|$))"#)

    func supportsChat(_ model: String) -> Bool {
        let name = model.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let id = self == .openAI && name.hasPrefix("ft:") ? String(name.dropFirst(3).prefix { $0 != ":" }) : name
        let range = NSRange(id.startIndex..., in: id)
        guard !id.isEmpty, Self.notChat.firstMatch(in: id, range: range) == nil else { return false }
        switch self {
        case .openAI: return Self.unsupportedOpenAI.firstMatch(in: id, range: range) == nil
        case .gemini:
            return !["imagen-", "veo-", "lyria-", "gemini-omni-"].contains(where: id.hasPrefix)
                && id != "aqa" && id != "gemini-2.5-flash"
        case .openRouter: return !id.hasPrefix("google/gemini-omni-")
        case .grok: return !id.hasPrefix("grok-imagine")
        case .deepSeek: return id != "deepseek-v4-flash" && id != "deepseek-v4-flash-vision-exp"
        case .groq: return !id.hasPrefix("canopylabs/orpheus")
        case .kimi: return id != "kimi-k2.5"
        case .minimax: return !id.hasPrefix("music-") && !id.hasPrefix("hailuo-")
        case .qwen: return !id.hasPrefix("wan2.") && !id.hasPrefix("wanx-")
        case .glm: return !["cogview", "cogvideo", "vidu"].contains(where: id.hasPrefix)
        case .claude, .mistral: return true
        }
    }

    var example: String { models.first ?? fallback }

    private var fallback: String {
        switch self {
        case .openAI: "gpt-6.3-astra"
        case .gemini: "gemini-4-carbon"
        case .claude: "claude-opus-5-6"
        case .deepSeek: "deepseek-v4-pro"
        case .grok: "grok-4.7"
        case .mistral: "mistral-large-latest"
        case .qwen: "qwen4-max"
        case .kimi: "kimi-k3.1-pro"
        case .minimax: "MiniMax-M4"
        case .groq: "qwen/qwen3.8-27b"
        case .glm: "glm-5.4"
        case .openRouter: "openai/gpt-6.3-astra"
        }
    }
}

struct DirectModelSelection {
    private(set) var preset: String
    private var automatic: Bool
    var custom: String
    var value: String { preset.isEmpty ? custom : preset }

    init(_ provider: DirectProvider, saved: String? = nil) {
        let models = provider.models
        automatic = saved == nil
        let initial = saved ?? provider.example
        preset = models.contains(initial) ? initial : ""
        custom = preset.isEmpty ? initial : ""
    }

    mutating func select(_ model: String) {
        automatic = false
        preset = model
    }

    mutating func apply(_ listing: DirectModelCatalog.Listing) {
        if automatic, let recommended = listing.recommended {
            preset = recommended
        } else if preset.isEmpty, listing.models.contains(value) {
            preset = value
        }
    }
}

enum DirectChatError: Error {
    case invalid, unavailable, tooLong, failed, incomplete, cancelled, refreshModels, rejected
}

struct DirectCredential: Codable {
    let provider: DirectProvider
    let model: String
    let key: String
    let id: UUID

    init(provider: DirectProvider, model: String, key: String) throws {
        self.provider = provider
        self.model = model.trimmingCharacters(in: .whitespacesAndNewlines)
        self.key = key.trimmingCharacters(in: .whitespacesAndNewlines)
        id = UUID()
        try validate()
    }

    func matches(_ other: DirectCredential) -> Bool {
        provider == other.provider && model == other.model && key == other.key
    }

    func validate() throws {
        guard DirectProvider.detected(in: key).map({ $0 == provider }) != false,
              (8...2048).contains(key.utf8.count), key.utf8.allSatisfy({ (33...126).contains($0) }),
              (1...160).contains(model.utf8.count), !model.contains(key),
              !model.split(separator: "/").contains(where: { $0.hasPrefix("sk-") || $0.hasPrefix("AIza") }),
              model.range(of: #"^[a-zA-Z0-9][a-zA-Z0-9._:-]*(/[a-zA-Z0-9][a-zA-Z0-9._:-]*)*\z"#, options: .regularExpression) != nil,
              provider == .openRouter || provider == .groq || !model.contains("/"),
              provider != .gemini || !model.contains(":") else { throw DirectChatError.invalid }
    }
}

struct DirectKeychain {
    let service: String
    init(service: String = "ai.startupbot.ios.direct-chat") { self.service = service }

    #if DEBUG && MOBILE_CHAT_FIXTURE
    private static let freshProviderFixture: Self = {
        let fixture = Self(service: "ai.startupbot.ios.test.provider-home")
        if ProcessInfo.processInfo.arguments.contains("--startupbot-test-fresh-welcome") {
            try? fixture.delete()
        }
        return fixture
    }()
    private static let accountFixture: Self = {
        let fixture = Self(service: "ai.startupbot.ios.test.account-home")
        if ProcessInfo.processInfo.arguments.contains("--fresh-account-provider-fixture") {
            try? fixture.delete()
        }
        return fixture
    }()
    #endif

    init(connectionID: String?) {
        #if DEBUG && MOBILE_CHAT_FIXTURE
        if ProcessInfo.processInfo.arguments.contains("--isolated-api-home-test") {
            if connectionID == nil {
                self = Self.freshProviderFixture
                return
            }
            if connectionID == "preview-current", ProcessInfo.processInfo.arguments.contains("-store-preview") {
                self = Self.accountFixture
                return
            }
        }
        #endif
        if let connectionID {
            let hash = SHA256.hash(data: Data(connectionID.utf8))
            self.init(service: "ai.startupbot.ios.direct-chat." + Data(hash).base64EncodedString())
        } else {
            self.init()
        }
    }

    private var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: service,
         kSecAttrAccount as String: "personal",
         kSecAttrSynchronizable as String: false]
    }

    func read() throws -> DirectCredential? {
        let value = try record()
        try value?.validate()
        return value
    }

    func invalidID() throws -> UUID? {
        guard let value = try record() else { return nil }
        do { try value.validate(); return nil } catch { return value.id }
    }

    private func record() throws -> DirectCredential? {
        var lookup = query
        lookup[kSecReturnData as String] = true
        var item: CFTypeRef?
        let status = SecItemCopyMatching(lookup as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = item as? Data,
              let credential = try? JSONDecoder().decode(DirectCredential.self, from: data)
        else { throw DirectChatError.unavailable }
        return credential
    }

    func save(_ credential: DirectCredential) throws {
        try credential.validate()
        let fields: [String: Any] = [
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
            kSecValueData as String: try JSONEncoder().encode(credential)
        ]
        let status = SecItemUpdate(query as CFDictionary, fields as CFDictionary)
        if status == errSecItemNotFound {
            let item = query.merging(fields) { _, new in new }
            guard SecItemAdd(item as CFDictionary, nil) == errSecSuccess else { throw DirectChatError.unavailable }
        } else if status != errSecSuccess { throw DirectChatError.unavailable }
    }

    func delete() throws {
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw DirectChatError.unavailable }
    }
}

struct DirectTokens: Decodable {
    let input: Int64
    let output: Int64

    private enum CodingKeys: String, CodingKey {
        case input = "prompt_tokens", output = "completion_tokens", total = "total_tokens"
    }

    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        input = try fields.decode(Int64.self, forKey: .input)
        output = try fields.decode(Int64.self, forKey: .output)
        let total = try fields.decodeIfPresent(Int64.self, forKey: .total)
        guard input >= 0, output >= 0, input <= Int64.max - output,
              total == nil || total == input + output else { throw DirectChatError.invalid }
    }

    static func read(_ data: Data) -> DirectTokens? {
        struct Response: Decodable { let usage: DirectTokens }
        return try? JSONDecoder().decode(Response.self, from: data).usage
    }
}

struct DirectMessage: Identifiable {
    let id = UUID()
    let fromUser: Bool
    let text: String
    var usage: DirectTokens?
}

struct DirectTranscript {
    private(set) var visible: [DirectMessage] = []
    private(set) var boundaries: Set<UUID> = []
    private var start = 0

    private(set) var pendingNewThread = false
    var nextCount: Int { pendingNewThread ? 1 : visible.count - start + 1 }
    var historyBytes: Int { pendingNewThread ? 0 : visible[start...].reduce(0) { $0 + $1.text.utf8.count } }

    mutating func begin(newThread: Bool) {
        if newThread && !visible.isEmpty { pendingNewThread = true }
    }

    func canIncludeHistory(_ text: String) -> Bool {
        !pendingNewThread && nextCount <= 101 && historyBytes + text.utf8.count <= 128_000
    }

    func request(_ turn: DirectMessage, newThread: Bool) -> [DirectMessage] {
        newThread || pendingNewThread ? [turn] : Array(visible[start...]) + [turn]
    }

    mutating func accept(_ turn: DirectMessage, reply: String, newThread: Bool, usage: DirectTokens? = nil) {
        if (newThread || pendingNewThread) && !visible.isEmpty {
            boundaries.insert(turn.id)
            start = visible.count
        }
        pendingNewThread = false
        visible.append(turn)
        visible.append(DirectMessage(fromUser: false, text: reply, usage: usage))
    }
}

final class DirectChatTransport: NSObject, URLSessionTaskDelegate {
    struct Answer {
        let text: String
        let incomplete: Bool
        let usage: DirectTokens?
        let metrics: AIUsageCounts
    }

    struct Prepared {
        fileprivate let credential: DirectCredential
        fileprivate let request: URLRequest
    }

    struct EmptyLimit: Error {
        let usage: AIUsageCounts
    }

    func prepare(_ credential: DirectCredential, messages: [DirectMessage]) throws -> Prepared {
        try Prepared(credential: credential, request: request(credential, messages: messages))
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    func request(_ credential: DirectCredential, messages: [DirectMessage]) throws -> URLRequest {
        try credential.validate()
        guard credential.provider.supportsChat(credential.model),
              let url = URL(string: credential.provider.endpoint),
              messages.last?.fromUser == true,
              !messages.contains(where: { $0.text.contains(credential.key) }) else { throw DirectChatError.invalid }
        guard messages.count <= 101, messages.reduce(0, { $0 + $1.text.utf8.count }) <= 128_000
        else { throw DirectChatError.tooLong }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        let turns = messages.map { ["role": $0.fromUser ? "user" : "assistant", "content": $0.text] }
        var body: [String: Any] = ["model": credential.model, "messages": turns]
        if credential.provider == .claude {
            request.setValue(credential.key, forHTTPHeaderField: "x-api-key")
            request.setValue("2023-06-01", forHTTPHeaderField: "anthropic-version")
            body["max_tokens"] = 4096
        } else {
            request.setValue("Bearer " + credential.key, forHTTPHeaderField: "Authorization")
            body[credential.provider == .openAI ? "max_completion_tokens" : "max_tokens"] = 4096
            if credential.provider == .openAI { body["store"] = false }
        }
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        return request
    }

    func reply(_ data: Data, status: Int, credential: DirectCredential, includeUsage: Bool = false)
        throws -> DirectChatTransport.Answer {
        if [400, 403, 404, 410, 422].contains(status) { throw DirectChatError.refreshModels }
        if status == 401 { throw DirectChatError.rejected }
        guard status == 200, let body = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              body["error"] == nil else { throw DirectChatError.failed }
        let answer: String
        let incomplete: Bool
        if credential.provider == .claude {
            guard let stop = body["stop_reason"] as? String, ["end_turn", "max_tokens"].contains(stop),
                  let blocks = body["content"] as? [[String: Any]] else { throw DirectChatError.incomplete }
            incomplete = stop == "max_tokens"
            answer = blocks.compactMap {
                ($0["type"] as? String) == "text" ? $0["text"] as? String : nil
            }.joined(separator: "\n")
        } else {
            guard let choices = body["choices"] as? [[String: Any]], let first = choices.first,
                  let stop = first["finish_reason"] as? String, ["stop", "length"].contains(stop),
                  let message = first["message"] as? [String: Any] else { throw DirectChatError.incomplete }
            incomplete = stop == "length"
            if let text = message["content"] as? String {
                answer = text
            } else if incomplete && (message["content"] == nil || message["content"] is NSNull) {
                answer = ""
            } else if credential.provider == .mistral, let blocks = message["content"] as? [[String: Any]] {
                answer = blocks.compactMap {
                    ($0["type"] as? String) == "text" ? $0["text"] as? String : nil
                }.joined(separator: "\n")
            } else { throw DirectChatError.incomplete }
        }
        guard !answer.contains(credential.key) else { throw DirectChatError.failed }
        var counts = AIUsageCounts()
        if includeUsage, let usage = body["usage"] as? [String: Any] {
            counts = .parse(usage, anthropic: credential.provider == .claude, router: credential.provider == .openRouter)
        }
        if answer.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            if incomplete { throw EmptyLimit(usage: counts) }
            throw DirectChatError.failed
        }
        return Answer(text: answer, incomplete: incomplete,
                      usage: credential.provider == .openAI ? DirectTokens.read(data) : nil, metrics: counts)
    }

    func send(_ prepared: Prepared, includeUsage: Bool = false)
        async throws -> DirectChatTransport.Answer {
        let request = prepared.request
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.timeoutIntervalForRequest = 120
        config.timeoutIntervalForResource = 120
        let session = URLSession(configuration: config, delegate: self, delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        do {
            try Task.checkCancellation()
            let (bytes, response) = try await session.bytes(for: request)
            guard let http = response as? HTTPURLResponse, http.url == request.url else { throw DirectChatError.failed }
            var data = Data()
            if http.statusCode == 200 {
                for try await byte in bytes {
                    guard data.count < 512_000 else { throw DirectChatError.incomplete }
                    data.append(byte)
                }
            }
            return try reply(data, status: http.statusCode, credential: prepared.credential, includeUsage: includeUsage)
        } catch let limit as EmptyLimit {
            throw limit
        } catch let failure as DirectChatError {
            throw failure
        } catch {
            throw DirectChatError.failed
        }
    }
}
