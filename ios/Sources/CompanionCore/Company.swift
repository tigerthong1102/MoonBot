import Foundation

public struct CompanyIndex: Decodable, Sendable {
    public struct Entry: Decodable, Identifiable, Sendable {
        public let id, name: String
    }
    public let version: Int
    public let companies: [Entry]
}

public struct CompanyRecord: Decodable, Sendable, Identifiable {
    public struct KenOffer: Decodable, Sendable {
        public let retryOf: String?
        public let period: String
        public let limit, available: Int64
        public let models: [String]
        public let modelLimits: [String: Int64]?
        public func ceiling(for model: String) -> Int64 {
            guard models.contains(model) else { return 0 }
            return modelLimits?[model] ?? limit
        }
        public let windows: [PlanWindow]

        public var isConsistent: Bool {
            !period.isEmpty && limit == 10_000 && available >= 0 &&
                !models.isEmpty && Set(models).count == models.count &&
                models.allSatisfy { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty } &&
                (modelLimits.map { values in
                    Set(values.keys) == Set(models) && values.values.allSatisfy { (0...min(available, 200_000)).contains($0) }
                } ?? true) &&
                PlanWindow.valid(windows, available: available)
        }
    }
    public let ken: KenOffer?
    public struct Draft: Decodable, Identifiable, Sendable {
        public let id, kind, output, status: String
        public let ken, incomplete: Bool?
        public let model: String?
        public let modelCalls, providerCostMicros: Int?
    }
    public let id, name: String
    public let revision: Int
    public let goal, priority, deadline, blocker, source: String?
    public let updatedAt: Int64?
    public let paused, stale, revoked: Bool
    public let hasRemaining: Bool?
    public let available: [String]
    public let tasks: [Draft]
}

public struct CompanySetup: Sendable {
    public var name = "", goal = "", product = "", audience = "", source = ""
    public var template = "", stage = ""
    public init() {}
    public var complete: Bool {
        [(name,100),(goal,300),(product,300),(audience,200),(source,200)].allSatisfy { value, limit in
            !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
            value.utf16.count <= limit && value.rangeOfCharacter(from: .controlCharacters) == nil
        } && ["saas","agency","shop"].contains(template) && ["new","existing"].contains(stage)
    }
}

public enum CompanyAction: Sendable {
    case kenPlan(CompanyRecord, model: String)
    case visit(String)
    case create(CompanySetup, version: Int, language: String)
    case draft(CompanyRecord, kind: String)
    case decide(CompanyRecord, task: String, accept: Bool)
    case pause(CompanyRecord, paused: Bool)

    func body(account: String) throws -> [String: Any] {
        var body: [String: Any] = ["account": account]
        switch self {
        case let .kenPlan(record, model):
            guard let offer = record.ken, !record.paused, !record.revoked, !record.stale,
                  !record.tasks.contains(where: { $0.ken == true }), offer.models.contains(model), !model.isEmpty,
                  offer.ceiling(for: model) > 0, offer.available >= offer.ceiling(for: model)
            else { throw CocoaError(.coderInvalidValue) }
            guard offer.isConsistent else { throw CocoaError(.coderInvalidValue) }
            body["action"] = "kenPlan"
            body["id"] = record.id
            body["confirm"] = record.id
            body["revision"] = record.revision
            body["period"] = offer.period
            if let retryOf = offer.retryOf { body["retryOf"] = retryOf }
            body["limit"] = offer.ceiling(for: model)
            body["model"] = model
        case let .visit(id):
            body["action"] = "visit"
            body["id"] = id
        case let .create(setup, version, language):
            guard setup.complete else { throw CocoaError(.coderInvalidValue) }
            body["action"] = "create"
            body["version"] = version
            body["profile"] = ["version": 1, "approved": true, "consent": false,
                "locale": language == "vi" ? "vi" : "en", "name": setup.name, "goal": setup.goal,
                "product": setup.product, "audience": setup.audience, "source": setup.source,
                "stage": setup.stage, "template": setup.template] as [String: Any]
        case let .draft(record, kind):
            body["action"] = "draft"
            body["kind"] = kind
            body["id"] = record.id
            body["revision"] = record.revision
        case let .decide(record, task, accept):
            body["action"] = accept ? "accept" : "reject"
            body["task"] = task
            body["id"] = record.id
            body["revision"] = record.revision
        case let .pause(record, paused):
            body["action"] = paused ? "pause" : "resume"
            body["id"] = record.id
            body["revision"] = record.revision
        }
        return body
    }
}
