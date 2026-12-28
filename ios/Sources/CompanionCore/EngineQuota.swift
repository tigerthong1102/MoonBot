import Foundation

public struct EngineQuota: Decodable, Sendable {
    // Same host IDs and separator as shared/local-inject-id.ts. Do not infer locality from a display name.
    private static let localHosts = ["omlx", "ollama", "local_ollama", "exo", "lmstudio", "unsloth", "unsloth_api", "rapid_mlx"]
    private static let directLocalInstances = Set(localHosts.map { "desktop" + $0.prefix(1).uppercased() + $0.dropFirst() })

    public static func isLocalModel(_ id: String, instanceId: String = "") -> Bool {
        if directLocalInstances.contains(instanceId) { return true }
        guard let separator = id.range(of: "::"), separator.upperBound < id.endIndex else { return false }
        return localHosts.contains(String(id[..<separator.lowerBound]))
    }

    // A phone can open a different thread from the one in the shared bot snapshot.
    public static func visibleSelections(_ bots: [Bot]) -> Set<ModelSelection> {
        var selections = Set<ModelSelection>()
        for bot in bots where bot.hidden != true {
            let models = bot.tasks == nil ? [bot.modelSelection]
                : bot.visibleTasks.map { $0.modelSelection ?? bot.modelSelection }
            for model in models where !isLocalModel(model.model, instanceId: model.instanceId) {
                selections.insert(model)
            }
        }
        return selections
    }

    public struct Window: Decodable, Sendable {
        public let window: String
        public let usedPercent: Double
        public let resetsAt: Int64?
    }

    public struct Engine: Decodable, Sendable {
        public let engine, name, driver: String
        public let window: String?
        public let usedPercent: Double?
        public let blocked: Bool
        public let held: Bool?
        public let meter: String?
        public let checkedAt, resetsAt: Int64?
        public let windows: [Window]?
        public let available, cap, reserved, input, output: Int64?
        public let partial: Bool?

        public func covers(_ model: String) -> Bool { held == true || meterCovers(model) }

        // A refusal can pause the whole account. Go windows still belong to Go models only.
        public func meterCovers(_ model: String) -> Bool {
            if driver == "codex" { return !model.contains("::") || model.hasPrefix("openai::") }
            return driver != "opencode" || model.hasPrefix("opencode-go/") || model.hasPrefix("typed::opencode-go/")
        }
    }

    let account, unit: String?
    public let checkedAt: Int64
    public let engines: [Engine]

    public func left(_ engine: Engine, now: Int64, row: Window? = nil) -> Double? {
        guard engine.driver != "claude", engine.checkedAt == nil, checkedAt > 0,
              checkedAt <= now + 60_000, checkedAt > now - 360_000,
              Self.current(engine.resetsAt, now), Self.current(row?.resetsAt, now) else { return nil }
        if engine.blocked && (row == nil || (engine.held != true && row?.window == engine.window)) { return 0 }
        guard let used = row?.usedPercent ?? engine.usedPercent, (0...100).contains(used) else { return nil }
        return 100 - used
    }

    private static func current(_ reset: Int64?, _ now: Int64) -> Bool {
        guard let reset else { return true }
        return reset > now && reset <= 8_640_000_000_000_000
    }

    public static func percent(_ value: Double) -> String {
        if value > 0 && value < 1 { return "<1%" }
        if value > 99 && value < 100 { return ">99%" }
        return "\(Int(value.rounded()))%"
    }
}

public struct DailyTokens: Decodable, Sendable {
    private let groupBy, splitBy: String?
    private let groups: [Counts]?

    // Only the report total always carries the coverage marker. Complete groups omit zero.
    public var bots: [Counts] {
        guard groupBy == "bot", splitBy == "model", total.unmeasuredTurns != nil else { return [] }
        return (groups ?? []).filter { $0.key?.hasPrefix("bot:") == true && $0.label?.isEmpty == false }
    }

    public struct Counts: Decodable, Sendable {
        public let key, label: String?
        private let segments: [Counts]?
        public var models: [Counts] {
            (segments ?? []).filter { $0.key?.hasPrefix("model:") == true && $0.label?.isEmpty == false }
        }
        public var measuredSum: Int64? {
            let missing = unmeasuredTurns ?? 0
            guard turns > 0, input >= 0, output >= 0, input <= Int64.max - output else { return nil }
            // A tool loop may have a positive lower bound even when no turn is fully measured.
            guard missing >= 0, missing <= turns, missing < turns || hasPartialTokens == true || input + output > 0 else { return nil }
            return input + output
        }
        public let input, output, turns: Int64
        public let unmeasuredTurns: Int64?
        public let hasPartialTokens: Bool?
        public var hasReportedTokens: Bool {
            measuredSum != nil && (unmeasuredTurns != nil || input > 0 || output > 0)
        }
        public var partial: Bool { unmeasuredTurns.map { $0 > 0 } ?? (turns > 1) }
    }
    public struct Caps: Decodable, Sendable {
        public struct Limit: Decodable, Sendable {
            public let id, scope, unit: String
            public var period: String? = nil
            public let limit, used: Double
            public let resetsAt: Int64

            public func tokensLeft(now: Int64) -> Int64? {
                guard scope == "server", unit == "tokens", resetsAt > now, resetsAt <= 8_640_000_000_000_000,
                      limit <= 9_007_199_254_740_991, used <= 9_007_199_254_740_991,
                      let cap = Int64(exactly: limit), cap > 0, let count = Int64(exactly: used), count >= 0 else { return nil }
                return max(0, cap - count)
            }
        }
        public let caps: [Limit]
        public let stops: String?
    }
    public let caps: Caps?
    public let total: Counts
}
