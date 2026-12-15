import Foundation

public struct PlanTeamReview: Sendable {
    public enum Operation: String, Sendable { case step, status, stop }
    public enum Role: String, CaseIterable, Decodable, Sendable {
        case chief, salesDesk, finance, growth, operations, coordinator
    }
    public struct Answer: Sendable {
        public let role: Role
        public let text: String
    }
    struct Response: Decodable {
        let account, task: String
        let steps: Int
        let cost, pending: Int64
        let commercial: CompanionClient.PlanUsage
        let stopped, done: Bool?
        let role: Role?
        let reply, continuation: String?
    }

    public static let budget: Int64 = 50_000
    let account: String
    let task = UUID().uuidString.lowercased()
    public let model, brief: String
    public private(set) var plan: CompanionClient.PlanUsage
    public private(set) var answers: [Answer] = []
    public private(set) var cost: Int64 = 0
    public private(set) var pending: Int64 = 0
    public private(set) var steps = 0
    public private(set) var stopped = false
    public private(set) var uncertain = false
    private var continuation: String?

    public init(account: String, plan: CompanionClient.PlanUsage, model: String, brief: String) {
        self.account = account
        self.plan = plan
        self.model = model
        self.brief = brief
    }

    public var completed: Bool { answers.count == Role.allCases.count }
    public func canAdvance(using current: CompanionClient.PlanUsage) -> Bool {
        !account.isEmpty && !model.isEmpty && current.period == plan.period && current.active && current.valid
            && current.selectedModel(model) == model && current.availableNow > 0 && current.pending == 0
            && !stopped && !uncertain && !completed && pending == 0 && cost < Self.budget
            && steps == answers.count && brief.utf8.count <= 6000
            && !brief.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    public mutating func markUnconfirmed() { uncertain = true }

    func body(_ operation: Operation, account owner: String, plan current: CompanionClient.PlanUsage) throws -> [String: Any] {
        guard account == owner, !owner.isEmpty, current.period == plan.period else { throw URLError(.badURL) }
        var body: [String: Any] = ["account": owner, "period": plan.period, "task": task, "kind": "team",
                                   "operation": operation.rawValue, "budget": Self.budget]
        if operation == .step {
            guard canAdvance(using: current) else { throw URLError(.badURL) }
            body["model"] = model
            body["step"] = steps
            if steps == 0 { body["text"] = brief } else { body["continuation"] = continuation }
        }
        return body
    }

    func applying(_ result: Response, operation: Operation) throws -> Self {
        let invalid = URLError(.cannotParseResponse)
        guard result.task == task, result.account == account, result.commercial.valid,
              result.commercial.period == plan.period, (steps...Role.allCases.count).contains(result.steps),
              (0...Self.budget).contains(result.cost), (0...(Self.budget - result.cost)).contains(result.pending)
        else { throw invalid }
        var next = self
        next.plan = result.commercial
        next.cost = result.cost
        next.pending = result.pending
        next.steps = result.steps
        if operation == .step {
            guard result.steps == answers.count + 1, let role = result.role, role == Role.allCases[answers.count],
                  let reply = result.reply, !reply.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  let done = result.done, done ? result.continuation == nil : result.continuation?.isEmpty == false,
                  done || result.steps < Role.allCases.count else { throw invalid }
            next.answers.append(Answer(role: role, text: reply))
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
