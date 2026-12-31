import Foundation

public struct PlanModelGroup: Identifiable, Equatable, Sendable {
    public let id: String
    public let models: [String]

    public static let auto = "openrouter/auto"
    public static let attribution = "OpenRouter Auto Router"
    private static let featured = [
        ("openai/gpt-6.3-astra", "GPT-6.3 Astra"),
        ("openai/gpt-6.2-sol", "GPT-6.2 Sol"),
        ("openai/gpt-6.1-terra", "GPT-6.1 Terra"),
        ("anthropic/claude-opus-5.6", "Claude Opus 5.6"),
        ("anthropic/claude-sonnet-5.6", "Claude Sonnet 5.6"),
        ("anthropic/claude-fable-5.2", "Claude Fable 5.2"),
        ("google/gemini-4-neon", "Gemini 4 Neon"),
        ("google/gemini-4-carbon", "Gemini 4 Carbon"),
        ("google/gemini-4-argon", "Gemini 4 Argon"),
        ("deepseek/deepseek-v4.1-flash-1214", "DeepSeek V4.1 Flash 1214"),
        ("qwen/qwen4-max", "Qwen 4 Max"),
        ("x-ai/grok-4.7", "Grok 4.7"),
        ("moonshotai/kimi-k3.2-flash", "Kimi K3.2 Flash"),
        ("z-ai/glm-5.4", "GLM 5.4"),
        ("minimax/minimax-m4", "MiniMax M4"),
        ("tencent/hy4.1-flash", "Tencent HY4.1 Flash")
    ]
    private static let names = Dictionary(uniqueKeysWithValues: featured + [
        ("deepseek/deepseek-v4-flash", "DeepSeek V4 Flash"),
        ("openai/gpt-6-luna", "GPT-6 Luna")
    ])
    private static let pinned = Set(featured.map(\.0))

    public static func label(_ model: String) -> String {
        model == auto ? "Smart Auto" : names[model] ?? model
    }

    public static func spokenLabel(_ model: String) -> String {
        if model == auto { return "\(label(model)), \(attribution)" }
        return names[model].map { "\($0), \(model)" } ?? model
    }

    public static func manualCount(_ models: [String]) -> Int {
        Set(models).subtracting([auto]).count
    }

    private static func compact(_ value: String) -> String {
        value.lowercased().filter { !$0.isPunctuation && !$0.isWhitespace }
    }

    private static func searchAlias(_ model: String) -> String {
        if model == auto { return attribution }
        guard model.hasPrefix("openai/gpt-") else { return "" }
        return "ChatGPT" + String(model.dropFirst("openai/gpt".count))
    }

    public static func matching(_ models: [String], query: String) -> [Self] {
        let terms = query.split(whereSeparator: \.isWhitespace).map { compact(String($0)) }
        guard !terms.contains(where: \.isEmpty) else { return [] }
        var providers: [String: [String]] = [:]
        var seen = Set<String>()
        var top = Set<String>()
        var hasAuto = false
        for model in models where seen.insert(model).inserted {
            let provider = model.firstIndex(of: "/").map { String(model[..<$0]) } ?? "StartupBot"
            let name = provider == "openrouter" ? "OpenRouter" : provider
            if !terms.isEmpty {
                let text = compact("\(name) \(label(model)) \(model) \(searchAlias(model))")
                guard terms.allSatisfy({ text.contains($0) }) else { continue }
            }
            if model == auto { hasAuto = true }
            else if pinned.contains(model) { top.insert(model) }
            else { providers[name, default: []].append(model) }
        }
        let ordered = providers.keys.sorted { lhs, rhs in
            if lhs == "OpenRouter" || rhs == "OpenRouter" { return rhs != "OpenRouter" }
            return lhs.lowercased() < rhs.lowercased()
        }
        let first = featured.map(\.0).filter { top.contains($0) }
        var result = hasAuto ? [Self(id: "Smart Auto", models: [auto])] : []
        if !first.isEmpty { result.append(Self(id: "Startup AI Plan", models: first)) }
        for name in ordered {
            result.append(Self(id: name, models: providers[name] ?? []))
        }
        return result
    }
}

extension MobilePlusPlan {
    /// An unavailable manual route must never redirect an existing draft to another model.
    public func selectedModel(_ manual: String?) -> String {
        let choice = manual ?? PlanModelGroup.auto
        return ends > .now && models.contains(choice) ? choice : ""
    }
}

extension CompanionClient.PlanUsage {
    private var tier: StartupBotPlanTier? {
        let lower = name.lowercased()
        let prefix = lower.hasPrefix("startup ai ") ? "startup ai " : "startupbot "
        return StartupBotPlanTier(rawValue: String(lower.trimmingPrefix(prefix)))
    }

    public var displayName: String {
        tier?.displayName ?? (name.lowercased().hasPrefix("startupbot ") ? name : "StartupBot " + name)
    }

    public func chatModel(_ manual: String?) -> String {
        selectedModel(manual ?? (tier == nil ? "" : PlanModelGroup.auto))
    }
}
