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

    public static let budget: Int64 = 50_000
    let account: String
    let task = UUID().uuidString.lowercased()
    public let model, brief: String
    public let adaptive: Bool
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

    public init(account: String, plan: CompanionClient.PlanUsage, model: String, brief: String, adaptive: Bool = false) {
        self.adaptive = adaptive
        total = adaptive ? 7 : Role.manualOrder.count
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
                guard let count = result.total, count == 1 || (4...7).contains(count),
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
