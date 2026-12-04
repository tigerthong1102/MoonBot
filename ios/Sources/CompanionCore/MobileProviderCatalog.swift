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
        let state: WalletState
    }

    init(data: Data, origin: String, connectionID: String) throws {
        let catalog = try JSONDecoder().decode(Catalog.self, from: data)
        // The mobile login contract binds the saved connection to SHA-256 of JSON [origin, account].
        let encoder = JSONEncoder()
        encoder.outputFormatting = .withoutEscapingSlashes
        let identity = try encoder.encode([origin, catalog.account])
        let hash = SHA256.hash(data: identity).map { String(format: "%02x", $0) }.joined()
        guard catalog.version == 1, !catalog.account.isEmpty, connectionID == "mobile-" + hash,
              catalog.engines.count == 1, let engine = catalog.engines.first,
              engine.instanceId == "startupbot-text", engine.driverKind == "openrouter",
              engine.execution == "gateway", engine.capabilities == ["textChat"],
              engine.routes.count == 1, let route = engine.routes.first,
              route.provider == "managed", route.payer == "accountWallet", route.credentialScope == "account",
              (1...32).contains(engine.models.count), engine.models.allSatisfy(\.valid),
              Set(engine.models.map(\.model)).count == engine.models.count,
              engine.models.contains(where: { $0.model == engine.defaultModel }) else { throw APIError.badURL }
        wallet = route.state
        defaultModel = engine.defaultModel
        models = engine.models
    }
}
