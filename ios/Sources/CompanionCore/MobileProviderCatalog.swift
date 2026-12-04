import CryptoKit
import Foundation

public struct MobileProviderCatalog: Sendable {
    public enum WalletState: String, Decodable, Sendable {
        case configured, paused, unconfigured
    }

    public struct Model: Decodable, Sendable {
        public let model: String
        public let maxOutput: Int
        public let maxPromptUsdPerMillion: Decimal
        public let maxOutputUsdPerMillion: Decimal

        fileprivate var valid: Bool {
            model.range(of: #"\A[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+\z"#, options: .regularExpression) != nil &&
                (1...32768).contains(maxOutput) &&
                [maxPromptUsdPerMillion, maxOutputUsdPerMillion].allSatisfy { $0 > 0 && $0 <= 100 }
        }
    }

    public enum PersonalState: String, Sendable {
        case connected, connectionRequired
    }

    public let personal: PersonalState?
    public let wallet: WalletState
    public let defaultModel: String
    public let models: [Model]

    private struct Catalog: Decodable {
        let version: Int
        let account: String
        let engines: [Engine]
    }

    private struct Engine: Decodable {
        let instanceId, driverKind, execution, defaultModel: String
        let capabilities: [String]
        let models: [Model]
        let routes: [Route]
    }

    private struct Route: Decodable {
        let provider, payer, credentialScope: String
        let state: String
    }

    init(data: Data, origin: String, connectionID: String) throws {
        let catalog = try JSONDecoder().decode(Catalog.self, from: data)
        try Self.checkAccount(catalog.account, origin: origin, connectionID: connectionID)
        guard catalog.version == 1,
              catalog.engines.count == 1, let engine = catalog.engines.first,
              engine.instanceId == "startupbot-text", engine.driverKind == "openrouter",
              engine.execution == "gateway", engine.capabilities == ["textChat"],
              (1...2).contains(engine.routes.count), let route = engine.routes.first(where: { $0.provider == "managed" }),
              let walletState = WalletState(rawValue: route.state), route.payer == "accountWallet", route.credentialScope == "account",
              (1...32).contains(engine.models.count), engine.models.allSatisfy(\.valid),
              Set(engine.models.map(\.model)).count == engine.models.count,
              engine.models.contains(where: { $0.model == engine.defaultModel }) else { throw APIError.badURL }
        if engine.routes.count == 2 {
            guard let other = engine.routes.first(where: { $0.provider == "openrouter" }),
                  other.payer == "personal", other.credentialScope == "session",
                  let state = PersonalState(rawValue: other.state) else { throw APIError.badURL }
            personal = state
        } else {
            personal = nil
        }
        wallet = walletState
        defaultModel = engine.defaultModel
        models = engine.models
    }

    static func checkAccount(_ account: String, origin: String, connectionID: String) throws {
        // The mobile login contract binds the saved connection to SHA-256 of JSON [origin, account].
        let encoder = JSONEncoder()
        encoder.outputFormatting = .withoutEscapingSlashes
        let identity = try encoder.encode([origin, account])
        let hash = SHA256.hash(data: identity).map { String(format: "%02x", $0) }.joined()
        guard !account.isEmpty, connectionID == "mobile-" + hash else { throw APIError.badURL }
    }
}
