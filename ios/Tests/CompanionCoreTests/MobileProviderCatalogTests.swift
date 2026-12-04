import Foundation
import XCTest
@testable import CompanionCore

private let origin = "https://mobile.example.invalid"
private let connectionID = "mobile-880ca4d3990056ebbd7ea0743222fff59447d195f918b2c2932c191c844aed6e"
private let catalogJSON = """
{"version":1,"account":"alice","engines":[{"instanceId":"startupbot-text","driverKind":"openrouter",
"execution":"gateway","capabilities":["textChat"],"defaultModel":"openai/example",
"models":[{"model":"openai/example","maxOutput":200,"maxPromptUsdPerMillion":0.25,"maxOutputUsdPerMillion":1}],
"routes":[{"provider":"managed","payer":"accountWallet","credentialScope":"account","state":"configured"}]}]}
"""

private final class CatalogStub: URLProtocol {
    static var requests: [URLRequest] = []
    static var status = 200
    static var registryStatus = 200
    static var registryBody = catalogJSON
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        Self.requests.append(request)
        let identity = request.url!.path == "/.well-known/openmausbot/environment"
        let body = identity ? """
        {"environmentId":"startupbot-mobile:https://mobile.example.invalid","label":"Fixture"}
        """ : (request.url!.path.hasSuffix("/v2") ? Self.registryBody : catalogJSON)
        let response = HTTPURLResponse(url: request.url!, statusCode: identity ? 200 : (request.url!.path.hasSuffix("/v2") ? Self.registryStatus : Self.status),
                                       httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}

final class MobileProviderCatalogTests: XCTestCase {
    private func decode(_ json: String) throws -> MobileProviderCatalog {
        try MobileProviderCatalog(data: Data(json.utf8), origin: origin, connectionID: connectionID)
    }

    func testAccountWalletStatesAndPublishedLimits() throws {
        for state in ["configured", "paused", "unconfigured"] {
            let catalog = try decode(catalogJSON.replacingOccurrences(of: "configured", with: state))
            XCTAssertNil(catalog.personal)
            XCTAssertEqual(catalog.wallet.rawValue, state)
            XCTAssertEqual(catalog.defaultModel, "openai/example")
            XCTAssertEqual(catalog.models.first?.maxOutput, 200)
            XCTAssertEqual(catalog.models.first?.maxPromptUsdPerMillion, Decimal(string: "0.25"))
        }
    }

    func testPersonalRouteIsOptionalSessionScopedAndIndependentOfWallet() throws {
        let wallet = #"{"provider":"managed","payer":"accountWallet","credentialScope":"account","state":"configured"}"#
        let personal = #"{"provider":"openrouter","payer":"personal","credentialScope":"session","state":"connected"}"#
        func response(_ routes: String) -> String {
            catalogJSON.replacingOccurrences(of: wallet, with: routes)
        }
        let connected = try decode(response(wallet + "," + personal))
        XCTAssertEqual(connected.wallet, .configured)
        XCTAssertEqual(connected.personal, .connected)
        let reversed = response(personal + "," + wallet)
            .replacingOccurrences(of: "connected", with: "connectionRequired")
            .replacingOccurrences(of: "configured", with: "paused")
        XCTAssertEqual(try decode(reversed).wallet, .paused)
        XCTAssertEqual(try decode(reversed).personal, .connectionRequired)
        for routes in ["", personal, wallet + "," + wallet, personal + "," + personal,
                       wallet + "," + personal + "," + personal] {
            XCTAssertThrowsError(try decode(response(routes)))
        }
        for (field, value) in [("openrouter", "unknown"), ("personal", "accountWallet"),
                               ("session", "account"), ("connected", "configured"), ("connected", "unknown")] {
            let invalid = personal.replacingOccurrences(of: field, with: value)
            XCTAssertThrowsError(try decode(response(wallet + "," + invalid)), field)
        }
        XCTAssertThrowsError(try decode(reversed.replacingOccurrences(of: "alice", with: "bob")))
    }

    func testRejectsWrongIdentityAndUnsupportedRoutesInsteadOfInferringFromModel() {
        for (field, value) in [("alice", "bob"), ("openrouter", "openai"), ("gateway", "desktop"),
                               ("textChat", "tools"), ("managed", "openrouter"), ("accountWallet", "personal"),
                               ("configured", "connected"), ("\"account\"", "\"session\""), ("0.25", "-1"),
                               ("\"version\":1", "\"version\":2"), ("\"defaultModel\":\"openai/example\"", "\"defaultModel\":\"other/model\"")] {
            XCTAssertThrowsError(try decode(catalogJSON.replacingOccurrences(of: field, with: value)), field)
        }
        XCTAssertThrowsError(try MobileProviderCatalog(data: Data(catalogJSON.utf8), origin: origin + ":8443", connectionID: connectionID))
    }

    func testOnlyReadsStandaloneCatalogAndHandlesOlderGateway() async throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [CatalogStub.self]
        let transport = URLSession(configuration: configuration)
        CatalogStub.requests = []
        CatalogStub.status = 200
        defer { transport.invalidateAndCancel(); CatalogStub.requests = []; CatalogStub.status = 200; CatalogStub.registryStatus = 200; CatalogStub.registryBody = catalogJSON }
        var connection = try XCTUnwrap(Connection.parse(origin))
        connection.id = connectionID
        connection.serverEnvironmentId = "startupbot-mobile:" + origin
        let client = CompanionClient(connection: connection, token: "sb_mobile_fixture", session: transport)
        let catalog = try await client.mobileProviderCatalog()
        XCTAssertEqual(catalog.wallet, .configured)
        XCTAssertEqual(CatalogStub.requests.map { $0.url!.path }, ["/.well-known/openmausbot/environment", "/api/mobile-providers"])
        XCTAssertTrue(CatalogStub.requests.allSatisfy { $0.httpMethod == "GET" && $0.httpBody == nil })
        XCTAssertNil(CatalogStub.requests.first?.value(forHTTPHeaderField: "Authorization"))
        XCTAssertEqual(CatalogStub.requests.last?.value(forHTTPHeaderField: "Authorization"), "Bearer sb_mobile_fixture")
        CatalogStub.registryBody = #"{"version":2,"account":"alice","engines":[]}"#
        guard case .registry(let directory) = try await client.mobileProviderDirectory() else { return XCTFail("Expected registry") }
        XCTAssertTrue(directory.engines.isEmpty)
        CatalogStub.registryBody = #"{"version":2,"account":"bob","engines":[]}"#
        do { _ = try await client.mobileProviderDirectory(); XCTFail("Reject another account") }
        catch APIError.badURL {}
        CatalogStub.registryBody = catalogJSON
        for status in [200, 403, 503] {
            CatalogStub.requests = []
            CatalogStub.registryStatus = status
            do { _ = try await client.mobileProviderDirectory(); XCTFail("Reject invalid or denied registries") }
            catch {}
            XCTAssertEqual(CatalogStub.requests.compactMap { $0.url?.path }.filter { $0.hasPrefix("/api/") }, ["/api/mobile-providers/v2"])
        }
        CatalogStub.registryStatus = 404
        guard case .legacy(let legacy) = try await client.mobileProviderDirectory() else { return XCTFail("Expected older catalog") }
        XCTAssertEqual(legacy.wallet, .configured)
        CatalogStub.status = 404
        do { _ = try await client.mobileProviderCatalog(); XCTFail("An older gateway cannot confirm a catalog") }
        catch APIError.status(let code, _) { XCTAssertEqual(code, 404) }
        CatalogStub.requests = []
        connection.serverEnvironmentId = nil
        for token in ["fixture-desktop", "sb_mobile_fixture"] {
            do {
                _ = try await CompanionClient(connection: connection, token: token, session: transport).mobileProviderCatalog()
                XCTFail("Pairing must not request the standalone catalog")
            } catch APIError.badURL {}
        }
        XCTAssertTrue(CatalogStub.requests.isEmpty)
    }
}

final class MobileProviderRegistryTests: XCTestCase {
    private let wallet = """
    {"routeId":"wallet","provider":"managed","payer":"accountWallet","credentialScope":"account","auth":"accountSession",
    "state":"configured","action":"reviewWallet","selection":"reviewRequired","capabilities":["textChat"],
    "defaultModel":"model-a","models":[{"model":"model-a","maxOutput":50,"maxPromptUsdPerMillion":1,"maxOutputUsdPerMillion":2}]}
    """

    private func engine(_ routes: String) -> String {
        #"{"instanceId":"first","driverKind":"openrouter","displayName":"Example","execution":"gateway","routes":[\#(routes)]}"#
    }

    private func decode(_ engines: String) throws -> MobileProviderRegistry {
        let json = #"{"version":2,"account":"alice","engines":[\#(engines)]}"#
        return try MobileProviderRegistry(data: Data(json.utf8), origin: origin, connectionID: connectionID)
    }

    func testInstanceScopedRoutesAndPausedNullAction() throws {
        let paused = engine(wallet).replacingOccurrences(of: "configured", with: "paused")
            .replacingOccurrences(of: #""reviewWallet""#, with: "null")
            .replacingOccurrences(of: "reviewRequired", with: "unavailable")
            .replacingOccurrences(of: "first", with: "second")
        XCTAssertEqual(try decode(engine(wallet) + "," + paused).engines.map(\.instanceId), ["first", "second"])
        for driver in ["unknown", "openai", "desktop-cli"] {
            for source in [engine(wallet), paused] {
                XCTAssertThrowsError(try decode(source.replacingOccurrences(of: "openrouter", with: driver)))
            }
        }
        XCTAssertTrue(try decode("").engines.isEmpty)
    }

    func testSessionRouteAndAmbiguousOrInconsistentRegistry() throws {
        let personal = wallet.replacingOccurrences(of: "wallet", with: "session-route")
            .replacingOccurrences(of: "managed", with: "openrouter")
            .replacingOccurrences(of: "accountWallet", with: "personal")
            .replacingOccurrences(of: "accountSession", with: "openRouterOAuth")
            .replacingOccurrences(of: #""account""#, with: #""session""#)
            .replacingOccurrences(of: "configured", with: "connected")
            .replacingOccurrences(of: "reviewWallet", with: "reviewConnection")
        let both = engine(wallet + "," + personal)
        XCTAssertEqual(try decode(both).engines.first?.routes.count, 2)
        XCTAssertThrowsError(try decode(both + "," + both))
        XCTAssertThrowsError(try decode(engine(wallet + "," + wallet)))
        for (from, to) in [("gateway","desktop"), ("textChat","tools"), ("reviewWallet","connect"),
                           ("reviewRequired","ready"), ("openRouterOAuth","unknown"), ("first","first\u{202e}"),
                           ("accountWallet","personal"), ("managed","unknown"), ("maxOutput","missing"),
                           (#""action":"reviewWallet","#,""), (#""defaultModel":"model-a""#,#""defaultModel":"missing""#)] {
            XCTAssertThrowsError(try decode(both.replacingOccurrences(of: from, with: to)), from)
        }
    }
}
