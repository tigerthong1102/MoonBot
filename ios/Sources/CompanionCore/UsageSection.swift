import Foundation

public struct UsageSection: Decodable, Sendable {
    public enum Source: String, Decodable, Sendable {
        case plan, wallet, openrouter
        case openai = "openai-direct"
    }

    public struct Metrics: Decodable, Sendable {
        public let model: String?
        public let input, output, tokens: UInt64?
        public let cost: Int64
    }

    public let source: Source
    public let total: Metrics
    public let models: [Metrics]

    private enum Keys: CodingKey { case source, models }

    public init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: Keys.self)
        source = try fields.decode(Source.self, forKey: .source)
        total = try Metrics(from: decoder)
        models = try fields.decode([Metrics].self, forKey: .models)
        guard total.cost >= 0, models.allSatisfy({ $0.cost >= 0 }) else { throw URLError(.cannotParseResponse) }
    }
}

public struct PendingOpenAIUsage: Decodable, Sendable {
    public let model: String
    public let reserved: Int64
    public let input, output, tokens: UInt64?
}
