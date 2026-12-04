import Foundation

public enum MobileProviderDirectory: Sendable {
    case registry(MobileProviderRegistry)
    case legacy(MobileProviderCatalog)
}

public struct MobileProviderRegistry: Sendable {
    public struct Engine: Decodable, Sendable {
        public let instanceId, driverKind, displayName, execution: String
        public let routes: [Route]
    }

    public struct Route: Decodable, Sendable {
        public let routeId, provider, payer, credentialScope, auth, state, selection, defaultModel: String
        public let capabilities: [String]
        public let models: [MobileProviderCatalog.Model]
        private let action: Action

        private enum Action: Decodable, Sendable {
            case none, named(String)

            init(from decoder: Decoder) throws {
                let value = try decoder.singleValueContainer()
                self = value.decodeNil() ? .none : .named(try value.decode(String.self))
            }
        }

        fileprivate func valid(driver: String) -> Bool {
            guard [routeId, provider, defaultModel].allSatisfy(validLabel),
                  capabilities == ["textChat"], (1...128).contains(models.count),
                  Set(models.map(\.model)).count == models.count,
                  models.contains(where: { $0.model.utf8.elementsEqual(defaultModel.utf8) }),
                  models.allSatisfy({ validLabel($0.model) && (1...9_007_199_254_740_991).contains($0.maxOutput) &&
                      $0.maxPromptUsdPerMillion > 0 && $0.maxOutputUsdPerMillion > 0 }) else { return false }
            switch (payer, credentialScope, auth) {
            case ("accountWallet", "account", "accountSession") where provider == "managed": break
            case ("personal", "session", "openRouterOAuth") where provider == "openrouter" && driver == provider: break
            default: return false
            }
            switch (payer, state, action, selection) {
            case ("accountWallet", "configured", .named("reviewWallet"), "reviewRequired"),
                 ("personal", "connected", .named("reviewConnection"), "reviewRequired"),
                 ("personal", "connectionRequired", .named("connect"), "unavailable"),
                 (_, "paused", .none, "unavailable"), ("accountWallet", "unconfigured", .none, "unavailable"): return true
            default: return false
            }
        }
    }

    private struct Response: Decodable {
        let version: Int
        let account: String
        let engines: [Engine]
    }

    public let engines: [Engine]

    init(data: Data, origin: String, connectionID: String) throws {
        let response = try JSONDecoder().decode(Response.self, from: data)
        try MobileProviderCatalog.checkAccount(response.account, origin: origin, connectionID: connectionID)
        guard response.version == 2, response.engines.count <= 64,
              Set(response.engines.map(\.instanceId)).count == response.engines.count else { throw APIError.badURL }
        for engine in response.engines {
            guard [engine.instanceId, engine.driverKind, engine.displayName].allSatisfy(validLabel),
                  engine.execution == "gateway", (1...64).contains(engine.routes.count),
                  Set(engine.routes.map(\.routeId)).count == engine.routes.count,
                  engine.routes.allSatisfy({ $0.valid(driver: engine.driverKind) }) else { throw APIError.badURL }
        }
        engines = response.engines
    }
}

private func validLabel(_ value: String) -> Bool {
    !value.isEmpty && value.utf16.count <= 256 &&
        value == value.trimmingCharacters(in: .whitespacesAndNewlines) &&
        !value.unicodeScalars.contains { CharacterSet.controlCharacters.contains($0) ||
            CharacterSet.newlines.contains($0) || $0.value == 0xfffd }
}
