import Foundation

public struct PersonalRouter: Decodable, Sendable {
    public struct Model: Decodable, Sendable, Identifiable, Equatable {
        public let model: String
        public var id: String { model }
        public let unavailable: Bool?
        public let maxPromptUsdPerMillion, maxOutputUsdPerMillion: Double?
        public let maxOutput: Int?
        let quote: String?

        public var selectable: Bool {
            guard unavailable != true, let quote, quote.count == 64, quote.allSatisfy(\.isHexDigit),
                  let input = maxPromptUsdPerMillion, let output = maxOutputUsdPerMillion,
                  (0...1_000_000).contains(input), (0...1_000_000).contains(output),
                  let maxOutput, maxOutput > 0 else { return false }
            return true
        }
    }

    public struct ComputerNeeded: Error {}
    public enum Operation: Sendable {
        case status, start, complete(authorization: URL, callback: URL), disconnect, models
        case ask(Model, generation: Int, prompt: String, id: UUID)
    }

    public let account: String
    let payer, provider: String
    public let enabled, connected: Bool?
    public let url: URL?
    public let models: [Model]?
    public let historyGeneration: Int?
    public let id, model, threadId, state, answer: String?
    public let cost, reserved: Int64?

    private static func parameters(_ url: URL) throws -> [String: String] {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              parts.user == nil, parts.password == nil, parts.port == nil, parts.fragment == nil else {
            throw URLError(.badURL)
        }
        var fields: [String: String] = [:]
        for item in parts.queryItems ?? [] {
            guard let value = item.value, !value.isEmpty, fields[item.name] == nil else { throw URLError(.badURL) }
            fields[item.name] = value
        }
        return fields
    }

    static func state(_ url: URL, origin: String) throws -> String {
        let fields = try parameters(url)
        guard url.scheme == "https", url.host == "openrouter.ai", url.path == "/auth",
              fields["callback_url"] == origin + "/mobile/openrouter-return",
              fields["code_challenge_method"] == "S256", fields["code_challenge"]?.count == 43,
              let state = fields["state"], state.count == 43 else { throw URLError(.badURL) }
        return state
    }

    static func request(_ operation: Operation, account: String, origin: String) throws -> [String: Any] {
        var body: [String: Any] = ["account": account]
        switch operation {
        case .status: body["action"] = "status"
        case .start: body["action"] = "start"
        case .models: body["action"] = "models"
        case .disconnect: body["action"] = "disconnect"
        case let .complete(authorization, callback):
            let fields = try parameters(callback)
            let expected = try state(authorization, origin: origin)
            guard callback.scheme == "startupbot-openrouter", callback.host == "oauth", callback.path == "/complete",
                  fields.count == 2, fields["state"] == expected, let code = fields["code"],
                  code.utf8.count <= 1024 else { throw URLError(.badURL) }
            body["action"] = "complete"
            body["state"] = expected
            body["code"] = code
        case let .ask(choice, generation, prompt, id):
            guard choice.selectable, let quote = choice.quote, generation >= 0, prompt.utf8.count <= 8192,
                  !prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw URLError(.badURL) }
            body["action"] = "ask"
            body["id"] = id.uuidString.lowercased()
            body["model"] = choice.id
            body["modelQuote"] = quote
            body["provider"] = "openrouter"
            body["payer"] = "personal"
            body["historyGeneration"] = generation
            body["save"] = true
            body["prompt"] = prompt
        }
        return body
    }

    func validate(_ operation: Operation, owner: String, origin: String) throws {
        let bad = URLError(.cannotParseResponse)
        guard !owner.isEmpty, account == owner, provider == "openrouter", payer == "personal" else { throw bad }
        switch operation {
        case .status:
            guard enabled != nil, connected != nil else { throw bad }
        case .start:
            guard let url else { throw bad }
            _ = try Self.state(url, origin: origin)
        case .complete:
            guard enabled == true, connected == true else { throw bad }
        case .disconnect:
            guard connected == false else { throw bad }
        case .models:
            guard enabled == true, connected == true, let historyGeneration, historyGeneration >= 0,
                  let models, models.count <= 8192, Set(models.map(\.id)).count == models.count,
                  models.allSatisfy({ !$0.id.isEmpty && $0.id.utf8.count <= 256 &&
                      $0.id.range(of: #"[^a-zA-Z0-9_.~:+/-]"#, options: .regularExpression) == nil }) else { throw bad }
        case let .ask(choice, _, _, requestID):
            guard model == choice.id, id == requestID.uuidString.lowercased(), UUID(uuidString: threadId ?? "") != nil,
                  state == "complete" || state == "limited", let answer, !answer.isEmpty,
                  let reserved, reserved >= 0, (cost ?? 0) >= 0 else { throw bad }
        }
    }
}
