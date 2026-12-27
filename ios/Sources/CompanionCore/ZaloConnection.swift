import Foundation

public struct ZaloConnection: Decodable, Sendable {
    public struct Shop: Decodable, Sendable {
        public let slot: String
        public let name: String?
        public let phase: String
        public let messages: Int?
    }

    public let phase: String
    public let account, binding, slot, name, id, accountId, termsVersion: String?
    public let accounts: [Shop]?
    public let providerPlan: Bool?
    public let limit: Int?
    public let terms: [String]?

    public enum Request: Sendable {
        case list
        case verify(owner: ZaloConnection, token: String, language: String)
        case approve(owner: ZaloConnection, candidate: ZaloConnection)

        func body() throws -> [String: Any] {
            switch self {
            case .list:
                return ["action": "list"]
            case let .verify(owner, token, language):
                guard let binding = owner.binding, let slot = owner.slot,
                      token.utf8.count <= 289,
                      token.range(of: #"^[0-9]{1,32}:[a-zA-Z0-9_-]{1,256}\z"#, options: .regularExpression) != nil
                else { throw APIError.badURL }
                return ["action": "begin", "binding": binding, "slot": slot, "language": language, "token": token]
            case let .approve(owner, candidate):
                guard let binding = owner.binding, let slot = owner.slot, slot == candidate.slot,
                      candidate.phase == "candidate", let id = candidate.id, let bot = candidate.accountId,
                      let version = candidate.termsVersion, candidate.terms?.isEmpty == false,
                      let plan = candidate.providerPlan else { throw APIError.badURL }
                return ["action": "activate", "binding": binding, "slot": slot, "id": id, "accountId": bot,
                        "termsVersion": version, "providerPlan": plan, "consent": true]
            }
        }
    }
}
