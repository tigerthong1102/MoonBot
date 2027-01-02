import Foundation
import CoreFoundation

struct AIUsageCounts: Equatable, Sendable {
    var input: Int?
    var cached: Int?
    var output: Int?
    var microUSD: Int?

    private static func number(_ value: Any?, limit: Double = 1_000_000_000) -> Double? {
        guard let n = value as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(),
              (0...limit).contains(n.doubleValue) else { return nil }
        return n.doubleValue
    }

    private static func tokens(_ value: Any?) -> Int? {
        number(value).flatMap { Int(exactly: $0) }
    }

    static func parse(_ usage: [String: Any], anthropic: Bool, router: Bool) -> Self {
        var result = Self()
        if anthropic {
            let read = tokens(usage["cache_read_input_tokens"])
            let write = tokens(usage["cache_creation_input_tokens"])
            if let base = tokens(usage["input_tokens"]),
               usage["cache_read_input_tokens"] == nil || read != nil,
               usage["cache_creation_input_tokens"] == nil || write != nil {
                result.input = base + (read ?? 0) + (write ?? 0)
                result.cached = read
            }
            result.output = tokens(usage["output_tokens"])
        } else {
            result.input = tokens(usage["prompt_tokens"])
            result.output = tokens(usage["completion_tokens"])
            if let raw = usage["total_tokens"], !(raw is NSNull) {
                let total = number(raw, limit: 2_000_000_000).flatMap { Int(exactly: $0) }
                let known = (result.input ?? 0) + (result.output ?? 0)
                if total == nil || (total ?? 0) < known ||
                    (result.input != nil && result.output != nil && total != known) {
                    result.input = nil
                    result.output = nil
                }
            }
            let details = usage["prompt_tokens_details"] as? [String: Any]
            if let cached = tokens(details?["cached_tokens"] ?? usage["prompt_cache_hit_tokens"]),
               let input = result.input, cached <= input { result.cached = cached }
            if router, let usd = number(usage["cost"], limit: 100_000) {
                result.microUSD = Int((usd * 1_000_000).rounded())
            }
        }
        return result
    }
}

struct AIUsageConsent {
    struct Ticket {
        fileprivate let session: UUID
        fileprivate let source: AIUsageEvent.Source?
        let detail: AIUsageEvent?

        func recordsMessage(_ outcome: AIUsageEvent.Outcome) -> Bool {
            if case .planDraft? = source { return false }
            return outcome != .error
        }
    }

    private var session = UUID()
    private(set) var generation = UUID()
    private(set) var enabled = false

    func beginMessage(analyticsEnabled: Bool) -> Ticket? {
        analyticsEnabled ? Ticket(session: session, source: nil, detail: nil) : nil
    }

    func begin(_ source: AIUsageEvent.Source, analyticsEnabled: Bool) -> Ticket? {
        guard analyticsEnabled else { return nil }
        return Ticket(session: session, source: source,
                      detail: enabled ? AIUsageEvent(source: source, generation: generation) : nil)
    }

    func accepts(_ ticket: Ticket) -> Bool { ticket.session == session }

    mutating func set(_ value: Bool) {
        if value != enabled { generation = UUID() }
        enabled = value
    }

    mutating func invalidate() {
        session = UUID()
        generation = UUID()
    }

    func permits(_ ticket: UUID) -> Bool { enabled && generation == ticket }
}

struct AIUsageEvent {
    enum Outcome: String { case ok, error, interrupted }
    enum Source {
        case direct(DirectProvider)
        case plus
        case plan
        case planDraft

        var engine: String {
            switch self {
            case .direct(let provider): return provider.rawValue.lowercased()
            case .plus: return "mobile_plus"
            case .plan, .planDraft: return "startupbot_plan"
            }
        }

        func publicModel(_ model: String) -> String {
            // Never emit a private deployment name or a value taken from a remote catalog.
            guard model.utf8.count <= 100 else { return "other" }
            let providers: [DirectProvider]
            if case let .direct(provider) = self { providers = [provider] }
            else { providers = DirectProvider.allCases }
            for provider in providers {
                if let name = provider.models.first(where: { $0 == model }) { return name }
            }
            return "other"
        }
    }

    let source: Source
    let generation: UUID
    private let start = ContinuousClock.now

    init(source: Source, generation: UUID) {
        self.source = source
        self.generation = generation
    }

    func parameters(model: String, outcome: Outcome, counts: AIUsageCounts) -> [String: Any] {
        let elapsed = start.duration(to: .now).components
        let ms = elapsed.seconds * 1_000 + elapsed.attoseconds / 1_000_000_000_000_000
        var billing = "subscription"
        if case .direct = source { billing = counts.microUSD == nil ? "unknown" : "metered" }
        let coverage = counts.input == nil && counts.output == nil ? "unavailable"
            : (counts.input != nil && counts.output != nil ? "complete" : "partial")
        var result: [String: Any] = [
            "ai_model": source.publicModel(model), "ai_engine": source.engine,
            "ai_trigger": "owner", "ai_outcome": outcome.rawValue,
            "ai_billing": billing, "ai_tokens": coverage,
            "ai_price_source": counts.microUSD == nil ? "unknown" : "reported",
            "ai_duration_ms": ms
        ]
        if let input = counts.input { result["ai_input"] = input }
        if let cached = counts.cached { result["ai_cached"] = cached }
        if let output = counts.output { result["ai_output"] = output }
        if let price = counts.microUSD { result["ai_cost_microusd"] = price }
        return result
    }
}
