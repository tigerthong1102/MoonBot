import Foundation

/// Narrow, versioned cached diagnostics. Names are fixed provider labels, not account/instance labels.
public struct ProviderDiagnostics: Decodable, Hashable, Sendable {
    public let version: Int
    public let cachedAt: Double
    public let truncated: Bool
    public let providers: [ProviderDiagnostic]
    var valid: Bool {
        version == 1 && cachedAt.isFinite && cachedAt > 0 && cachedAt <= 7_258_118_400_000 &&
        cachedAt.rounded(.towardZero) == cachedAt && providers.count <= 100 &&
        Set(providers.map(\.id)).count == providers.count && providers.allSatisfy { $0.valid(cachedAt: cachedAt) }
    }
}
public struct ProviderDiagnostic: Decodable, Hashable, Sendable, Identifiable {
    public enum Health: String, Decodable, Hashable, Sendable { case available, unavailable, stale, unknown }
    public enum Usage: String, Decodable, Hashable, Sendable { case recorded, stale, unknown }
    public struct Window: Decodable, Hashable, Sendable, Identifiable {
        public enum Kind: String, Decodable, Hashable, Sendable { case fiveHour = "5-hour", weekly, other }
        public let window: Kind
        public let usedPercent: Double
        public let resetsAt: Double?
        public var id: Kind { window }
    }
    public let provider: String
    public let ordinal: Int
    public let healthState: Health
    public let healthAt: Double?
    public let usageState: Usage
    public let usageAt: Double?
    public let windows: [Window]
    public var id: String { "\(provider)-\(ordinal)" }
    private static let labels: Set<String> = ["Claude", "Codex", "Grok", "Antigravity", "OpenCode", "Gemini", "Kimi", "Droid", "Qwen", "Hermes", "Cline", "Copilot", "Command Code", "MiniMax", "Qoder", "Kiro", "Devin", "OMP", "Mistral", "ACP", "Pi", "OpenAI-compatible", "Ollama", "Cerebras", "Groq", "Greenference", "ModelGo", "Meta", "Muse Code", "DeepSeek", "Other"]
    fileprivate func valid(cachedAt: Double) -> Bool {
        let timestamps = [healthAt, usageAt].compactMap { $0 }
        return Self.labels.contains(provider) && (1...100).contains(ordinal) &&
            timestamps.allSatisfy { $0.isFinite && $0.rounded(.towardZero) == $0 && $0 > 0 && $0 <= cachedAt } &&
            (healthState == .unknown || healthAt != nil) && (usageState == .unknown || usageAt != nil) &&
            (usageState == .recorded ? !windows.isEmpty : windows.isEmpty) && windows.count <= 3 &&
            Set(windows.map(\.id)).count == windows.count && windows.allSatisfy { window in
                window.usedPercent.isFinite && (0...100).contains(window.usedPercent) &&
                (window.resetsAt.map { $0.isFinite && $0.rounded(.towardZero) == $0 && $0 > cachedAt && $0 <= min(7_258_118_400_000, cachedAt + 366 * 86_400_000) } ?? true)
            }
    }
}
