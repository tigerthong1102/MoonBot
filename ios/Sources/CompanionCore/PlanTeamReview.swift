import Foundation

public struct PlanTeamReview: Sendable {
    public enum Operation: String, Sendable { case step, status, stop }
    public enum Role: String, Decodable, Sendable {
        case chief, salesDesk, finance, growth, operations, coordinator, specialist, audit
        public static let manualOrder: [Role] = [.chief, .salesDesk, .finance, .growth, .operations, .coordinator]
    }
    public struct Answer: Sendable {
        public let role: Role
        public let text: String
        public let department, usedModel: String?
    }
    struct Response: Decodable {
        let account, task: String
        let steps: Int
        let cost, pending: Int64
        let commercial: CompanionClient.PlanUsage
        let stopped, done: Bool?
        let role: Role?
        let reply, continuation: String?
        var total: Int?
        var model, department: String?
        var incomplete, canCorrect: Bool?
    }

    static let maxTeamSteps = 11
    public static let budget: Int64 = 50_000
    let account: String
    private(set) var task = UUID().uuidString.lowercased()
    public let model, brief: String
    public let adaptive: Bool
    public let saveProgress: Bool
    public var limit: Int64 { adaptive ? 200_000 : Self.budget }
    public private(set) var total: Int
    public private(set) var plan: CompanionClient.PlanUsage
    public private(set) var answers: [Answer] = []
    public private(set) var cost: Int64 = 0
    public private(set) var pending: Int64 = 0
    public private(set) var steps = 0
    public private(set) var stopped = false
    public private(set) var uncertain = false
    public private(set) var canCorrect = false
    public private(set) var corrections: [String] = []
    private var continuation: String?

    public init(account: String, plan: CompanionClient.PlanUsage, model: String, brief: String, adaptive: Bool = false, saveProgress: Bool = false) {
        self.saveProgress = adaptive && saveProgress
        self.adaptive = adaptive
        total = adaptive ? Self.maxTeamSteps : Role.manualOrder.count
        self.account = account
        self.plan = plan
        self.model = model
        self.brief = brief
    }

    public var completed: Bool { !stopped && answers.count == total }
    public func canAdvance(using current: CompanionClient.PlanUsage) -> Bool {
        !account.isEmpty && current.period == plan.period && current.active && current.valid
            && (adaptive ? model.isEmpty && !current.models.isEmpty : !model.isEmpty && current.selectedModel(model) == model) && current.availableNow > 0 && current.pending == 0
            && !stopped && !uncertain && !completed && pending == 0 && cost < limit
            && steps == answers.count && brief.utf8.count <= 6000
            && !brief.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    public struct Approval: Sendable {
        fileprivate let task, owner, period: String
        fileprivate let steps, total: Int
        fileprivate let models: Set<String>
        fileprivate let cost: Int64

        public func allows(_ job: PlanTeamReview, account: String, using current: CompanionClient.PlanUsage) -> Bool {
            job.adaptive && job.account == owner && account == owner && job.task == task && current.period == period
                && job.total == total && (steps..<total).contains(job.steps) && job.cost >= cost
                && Set(current.models) == models && job.canAdvance(using: current)
        }
    }

    public func approveRemaining(account owner: String, using current: CompanionClient.PlanUsage) -> Approval? {
        guard adaptive, owner == account, steps > 0, steps + 1 < total, total <= Self.maxTeamSteps,
              continuation != nil, canAdvance(using: current) else { return nil }
        return Approval(task: task, owner: owner, period: current.period, steps: steps,
                        total: total, models: Set(current.models), cost: cost)
    }

    public mutating func markUnconfirmed() { uncertain = true }

    func body(_ operation: Operation, account owner: String, plan current: CompanionClient.PlanUsage, correction: String? = nil) throws -> [String: Any] {
        guard account == owner, !owner.isEmpty, current.period == plan.period else { throw URLError(.badURL) }
        var body: [String: Any] = ["account": owner, "period": plan.period, "task": task, "kind": adaptive ? "kenTeam" : "team",
                                   "operation": operation.rawValue, "budget": limit]
        if operation == .step {
            guard canAdvance(using: current) else { throw URLError(.badURL) }
            if let correction {
                guard adaptive, steps > 0, canCorrect, correction.utf8.count <= 600,
                      !correction.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                else { throw URLError(.badURL) }
                body["correction"] = correction
            }
            if adaptive && steps == 0 { body["maxTeamSteps"] = Self.maxTeamSteps }
            if saveProgress && steps == 0 { body["saveProgress"] = true }
            if !adaptive { body["model"] = model }
            body["step"] = steps
            if steps == 0 { body["text"] = brief } else { body["continuation"] = continuation }
        }
        return body
    }

    func applying(_ result: Response, operation: Operation, correction: String? = nil) throws -> Self {
        let invalid = URLError(.cannotParseResponse)
        guard result.task == task, result.account == account, result.commercial.valid,
              result.commercial.period == plan.period, (steps...total).contains(result.steps),
              (cost...limit).contains(result.cost), (0...(limit - result.cost)).contains(result.pending)
        else { throw invalid }
        var next = self
        next.plan = result.commercial
        next.cost = result.cost
        next.pending = result.pending
        next.steps = result.steps
        if operation == .step {
            guard result.steps == answers.count + 1, let role = result.role, let done = result.done else { throw invalid }
            if adaptive {
                guard let used = result.model, plan.models.contains(used) else { throw invalid }
                if result.stopped == true && done && result.continuation == nil {
                    next.stopped = true
                    next.continuation = nil
                    return next
                }
                guard let count = result.total, count == 1 || (4...Self.maxTeamSteps).contains(count),
                      answers.isEmpty || count == total, result.stopped == false, result.incomplete != true,
                      done == (result.steps == count) else { throw invalid }
                next.total = count
                next.canCorrect = !done && result.canCorrect == true
                if let correction { next.corrections.append(correction) }
                let expected: Role = steps == 0 ? .chief : done ? .coordinator : result.steps == count - 1 ? .audit : .specialist
                guard role == expected, role != .specialist || result.department?.isEmpty == false else { throw invalid }
            } else {
                guard role == Role.manualOrder[answers.count], done || result.steps < total else { throw invalid }
            }
            guard let reply = result.reply, !reply.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  done ? result.continuation == nil : result.continuation?.isEmpty == false else { throw invalid }
            next.answers.append(Answer(role: role, text: reply, department: result.department, usedModel: result.model))
            next.continuation = result.continuation
            next.stopped = done && !next.completed
        } else {
            guard let stopped = result.stopped, operation != .stop || stopped,
                  !self.stopped || stopped else { throw invalid }
            next.stopped = stopped
            // A status receipt cannot recover a missing answer or authorize replay of a paid step.
            if next.steps != answers.count { next.uncertain = true }
        }
        return next
    }
}

extension PlanTeamReview {
    public struct Saved: Decodable, Identifiable, Sendable {
        public let task, kind: String
        public let budget, expires, cost: Int64
        public let steps: Int
        public internal(set) var preview: String?
        public var id: String { task }
        var valid: Bool {
            kind == "kenTeam" && budget == 200_000 && UUID(uuidString: task) != nil && (0...PlanTeamReview.maxTeamSteps).contains(steps)
                && expires > 0 && (0...budget).contains(cost)
        }
    }

    struct Archive: Decodable, Sendable {
        struct Entry: Decodable, Sendable {
            let role: Role
            let model, reply: String
            let question, department: String?
            let total: Int
        }
        let account: String
        let commercial: CompanionClient.PlanUsage
        let task: String?
        let jobs: [Saved]?
        let log: [Entry]?
        let steps: Int?
        let cost, pending: Int64?
        let done, stopped, incomplete, canCorrect: Bool?
        let continuation: String?
    }

    static func restored(_ a: Archive, owner: String, period: String, saved: Saved) throws -> Self {
        let invalid = URLError(.cannotParseResponse)
        guard saved.valid, a.account == owner, a.task == saved.task, a.commercial.period == period,
              a.commercial.valid, a.incomplete == false, let log = a.log, let first = log.first,
              let brief = first.question, !brief.isEmpty, brief.utf8.count <= 6000,
              let cost = a.cost, (saved.cost...saved.budget).contains(cost),
              let pending = a.pending, (0...(saved.budget - cost)).contains(pending),
              let stopped = a.stopped, let done = a.done, a.steps == log.count, log.count >= saved.steps,
              first.total == 1 || (4...Self.maxTeamSteps).contains(first.total), log.count <= first.total,
              done == (stopped || log.count == first.total),
              done ? a.continuation == nil : a.continuation?.isEmpty == false else { throw invalid }
        var job = Self(account: owner, plan: a.commercial, model: "", brief: brief, adaptive: true, saveProgress: true)
        job.task = saved.task
        job.total = first.total
        job.cost = cost
        job.pending = pending
        job.steps = log.count
        job.stopped = stopped
        job.canCorrect = !done && a.canCorrect == true
        job.continuation = a.continuation
        for (index, entry) in log.enumerated() {
            let role: Role = index == 0 ? .chief : index == job.total - 1 ? .coordinator : index == job.total - 2 ? .audit : .specialist
            guard entry.total == job.total, role == entry.role, !entry.reply.isEmpty, !entry.model.isEmpty,
                  role != .specialist || entry.department?.isEmpty == false else { throw invalid }
            if index > 0, let change = entry.question { job.corrections.append(change) }
            job.answers.append(Answer(role: role, text: entry.reply, department: entry.department, usedModel: entry.model))
        }
        return job
    }
}

public struct KenParagraph: Equatable, Sendable {
    public let label, body: String
    public let rows: [[String]]

    private init(rows: [[String]]) {
        self.rows = rows
        label = ""
        body = ""
    }

    private static func cells(_ line: String) -> [String] {
        guard line.contains("|") else { return [] }
        var content = line[...]
        if content.first == "|" { content.removeFirst() }
        if content.last == "|" { content.removeLast() }
        let cells = content.split(separator: "|", omittingEmptySubsequences: false)
        guard (2...12).contains(cells.count), cells.allSatisfy({ $0.utf16.count <= 96 }) else { return [] }
        return cells.map { $0.trimmingCharacters(in: .whitespaces) }
    }

    public static func read(_ source: String) -> [Self] {
        var parts: [Self] = []
        let lines = source.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline)
            .map { $0.trimmingCharacters(in: .whitespaces) }
        var index = 0
        while index < lines.count {
            let line = lines[index]
            index += 1
            let header = cells(line)
            if !header.isEmpty, header.allSatisfy({ !$0.isEmpty }) {
                var rows = [header]
                for next in lines[index...].prefix(60) {
                    let row = cells(next)
                    guard row.count == header.count else { break }
                    rows.append(row)
                }
                if rows.count >= 3 {
                    index += rows.count - 1
                    if rows[1].allSatisfy({ $0.range(of: #"^:?-{3,}:?$"#, options: .regularExpression) != nil }) {
                        rows.remove(at: 1)
                    }
                    parts.append(Self(rows: rows))
                    continue
                }
            }
            if line.isEmpty { continue }
            if line.range(of: #"^(?:[-*•]|\d+[.)])\s"#, options: .regularExpression) != nil {
                parts.append(Self(line))
                continue
            }
            var fragment = ""
            var length = 0
            for char in line {
                if length >= 96, let end = fragment.last, ".?!。！？".contains(end),
                   char.isWhitespace || "。！？".contains(end) {
                    parts.append(Self(fragment))
                    fragment = ""
                    length = 0
                    if char.isWhitespace { continue }
                }
                fragment.append(char)
                length += char.utf16.count
            }
            if !fragment.isEmpty { parts.append(Self(fragment)) }
        }
        return parts
    }

    private init(_ raw: String) {
        rows = []
        let bullet = ["- ", "* ", "• "].contains(String(raw.prefix(2)))
        let prefix = bullet ? "• " : ""
        let line = bullet ? String(raw.dropFirst(2)) : raw
        var title = ""
        var rest = prefix + line
        if let heading = line.range(of: #"^#{1,4} (?=\S)"#, options: .regularExpression) {
            title = prefix + String(line[heading.upperBound...])
            rest = ""
        } else if line.hasPrefix("**"), let marker = line.dropFirst(2).range(of: "**"), marker.lowerBound > line.index(line.startIndex, offsetBy: 2) {
            title = prefix + String(line[line.index(line.startIndex, offsetBy: 2)..<marker.lowerBound])
            rest = String(line[marker.upperBound...])
        } else if let match = line.range(of: #"^[^:\n：]{1,44}(?:[:：](?!/)| — )"#, options: .regularExpression),
                  line[match].contains(where: \.isLetter) {
            title = prefix + String(line[match])
            rest = String(line[match.upperBound...])
        }
        label = title
        body = rest
    }
}
