import Foundation

public struct CompanyIndex: Decodable, Sendable {
    public struct Entry: Decodable, Identifiable, Sendable {
        public let id, name: String
    }
    public let version: Int
    public let companies: [Entry]
}

public struct CompanyRecord: Decodable, Sendable, Identifiable {
    public struct Draft: Decodable, Identifiable, Sendable {
        public let id, kind, output, status: String
        public let modelCalls, providerCostMicros: Int?
    }
    public let id, name: String
    public let revision: Int
    public let goal, priority, deadline, blocker, source: String?
    public let updatedAt: Int64?
    public let paused, stale, revoked: Bool
    public struct EarlierUsage: Decodable, Sendable {
        public let modelCalls, providerCostMicros: Int?
        public var measured: (calls: Int, dollars: Decimal)? {
            guard let calls = modelCalls, calls >= 0, let cost = providerCostMicros, cost >= 0,
                  calls > 0 || cost == 0 else { return nil }
            return (calls, Decimal(cost) / 1_000_000)
        }
    }
    public let earlierUsage: EarlierUsage?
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
    case visit(String)
    case create(CompanySetup, version: Int, language: String)
    case draft(CompanyRecord, kind: String)
    case decide(CompanyRecord, task: String, accept: Bool)
    case pause(CompanyRecord, paused: Bool)

    func body(account: String) throws -> [String: Any] {
        var body: [String: Any] = ["account": account]
        switch self {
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
