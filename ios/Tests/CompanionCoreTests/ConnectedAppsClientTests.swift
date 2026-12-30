// Modified for StartupBot.
import Foundation
import XCTest
@testable import CompanionCore

private final class ConnectorRequestStub: URLProtocol {
    static var responseBody = Data()
    static var statusCode = 200
    static var connectedBody: Data?
    static var catalogBody: Data?
    static var methods: [String] = []
    static var capturedRequest: URLRequest?
    static var capturedBody: Data?

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.capturedRequest = request
        Self.methods.append(request.httpMethod ?? "")
        Self.capturedBody = Self.readBody(from: request)
        let response = HTTPURLResponse(
            url: request.url!,
            statusCode: request.url?.path == "/.well-known/openmausbot/environment" ? 200 : Self.statusCode,
            httpVersion: "HTTP/1.1",
            headerFields: ["Content-Type": "application/json"]
        )!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        let body: Data
        switch request.url?.path {
        case "/.well-known/openmausbot/environment":
            body = Data(#"{"environmentId":"startupbot-mobile:https://mobile.example.test","label":"Fixture"}"#.utf8)
        case "/api/connectors/connected": body = Self.connectedBody ?? Self.responseBody
        case "/api/connectors/catalog": body = Self.catalogBody ?? Self.responseBody
        default: body = Self.responseBody
        }
        client?.urlProtocol(self, didLoad: body)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}

    private static func readBody(from request: URLRequest) -> Data? {
        if let body = request.httpBody { return body }
        guard let stream = request.httpBodyStream else { return nil }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 1_024)
        while stream.hasBytesAvailable {
            let count = stream.read(&buffer, maxLength: buffer.count)
            guard count >= 0 else { return nil }
            if count == 0 { break }
            data.append(buffer, count: count)
        }
        return data
    }
}

final class ConnectedAppsClientTests: XCTestCase {
    private var session: URLSession!
    private var client: CompanionClient!

    override func setUp() {
        super.setUp()
        ConnectorRequestStub.responseBody = Data()
        ConnectorRequestStub.statusCode = 200
        ConnectorRequestStub.capturedRequest = nil
        ConnectorRequestStub.capturedBody = nil
        ConnectorRequestStub.connectedBody = nil
        ConnectorRequestStub.catalogBody = nil
        ConnectorRequestStub.methods = []
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [ConnectorRequestStub.self]
        session = URLSession(configuration: configuration)
        client = CompanionClient(
            connection: Connection(name: "Test", host: "127.0.0.1", port: 8810),
            token: "paired-token",
            session: session
        )
    }

    override func tearDown() {
        session?.invalidateAndCancel()
        session = nil
        client = nil
        super.tearDown()
    }

    func testMobileRetailUsesAccountEndpointAndNeverFallsBackToWorkspace() async throws {
        var cloud = try XCTUnwrap(Connection.parse("https://mobile.example.test"))
        cloud.serverEnvironmentId = "startupbot-mobile:https://mobile.example.test"
        let phone = CompanionClient(connection: cloud, token: "sb_mobile_synthetic", session: session)
        var action = RetailRequest("connect", binding: String(repeating: "b", count: 64))
        action.provider = "sapo"
        action.store = "demo"
        action.secret = "fixture"
        action.key = "fixture"
        action.consent = true
        ConnectorRequestStub.responseBody = Data(#"{"provider":"sapo","store":"demo","id":"sent"}"#.utf8)
        let link = try await phone.retailConnection(action)
        XCTAssertEqual(link.id, "sent")
        let request = try XCTUnwrap(ConnectorRequestStub.capturedRequest)
        XCTAssertEqual(request.url?.absoluteString, "https://mobile.example.test/api/connections/retail")
        XCTAssertEqual(request.cachePolicy, .reloadIgnoringLocalCacheData)
        XCTAssertFalse(request.httpShouldHandleCookies)
        let body = try XCTUnwrap(try JSONSerialization.jsonObject(with: XCTUnwrap(ConnectorRequestStub.capturedBody)) as? [String: Any])
        XCTAssertEqual(body["consent"] as? Bool, true)
        XCTAssertEqual(body["provider"] as? String, "sapo")
        XCTAssertNil(body["order"])
        do { _ = try await client.retailConnection(action); XCTFail("Paired route must not receive store credentials") }
        catch APIError.badURL {}
        XCTAssertEqual(ConnectorRequestStub.methods, ["GET", "POST"])
    }

    func testOnlyExplicitStaleRetailTransferRequiresAnotherPreview() async throws {
        var cloud = try XCTUnwrap(Connection.parse("https://mobile.example.test"))
        cloud.serverEnvironmentId = "startupbot-mobile:https://mobile.example.test"
        let phone = CompanionClient(connection: cloud, token: "sb_mobile_synthetic", session: session)
        for (action, status, code, refused) in [
            ("transfer", 409, "retail_preview_required", true),
            ("transfer", 409, "shop_changed", false),
            ("transfer", 409, "check_destination", false),
            ("transfer", 503, "retail_preview_required", false),
            ("applyPrices", 409, "retail_preview_required", false)
        ] {
            ConnectorRequestStub.statusCode = status
            ConnectorRequestStub.responseBody = try JSONEncoder().encode(["error": code])
            do {
                _ = try await phone.retailConnection(RetailRequest(action))
                XCTFail("A conflict cannot confirm a transfer")
            } catch RetailRequest.TransferError.previewRequired {
                XCTAssertTrue(refused)
            } catch APIError.status(let actual, _) {
                XCTAssertFalse(refused)
                XCTAssertEqual(actual, status)
            }
        }
        XCTAssertEqual(ConnectorRequestStub.methods, Array(repeating: ["GET", "POST"], count: 5).flatMap { $0 })
    }

    func testRetailTransfersRequireEligiblePickupAndRememberTheOriginalDestination() throws {
        let base = #""phase":"kitchen","total":90000,"pickup":true,"fee":0,"id":"DH001""#
        let order: (String) throws -> RetailConnection.Order = { extra in
            try JSONDecoder().decode(RetailConnection.Order.self, from: Data(("{" + base + extra + "}").utf8))
        }
        XCTAssertTrue(try order("").eligible)
        for issue in ["hold", "hasInstruction", "unsupportedQuantity", "paymentReview", "sample"] {
            XCTAssertFalse(try order(",\"" + issue + "\":true").eligible)
        }
        let moved = try order(#","transfer":{"state":"unknown","provider":"sapo","destination":{"store":"previous"}}"#)
        XCTAssertFalse(moved.eligible)
        XCTAssertEqual(moved.transfer?.destination?.store, "previous")
        XCTAssertEqual(moved.transferReference, "DH001")
        let pending = try order(#","transfer":{"state":"unknown","provider":"sapo","shopCode":"B123"}"#)
        XCTAssertEqual(pending.transferReference, "DH001 B123")
        let sent = try order(#","transfer":{"state":"submitted","provider":"kiotviet","shopCode":"B123","remote":"123"}"#)
        XCTAssertEqual(sent.transferReference, "DH001")
    }

    func testLoadsCompleteAccountInventoryRatherThanInferringItFromTheCatalog() async throws {
        ConnectorRequestStub.responseBody = Data(#"{"configured":true,"services":{"slack":{"connected":true,"accounts":[{"id":"ca_work","alias":"Work","status":"ACTIVE"},{"id":"ca_client","alias":"Client","status":"ACTIVE"}]}}}"#.utf8)

        let statuses = try await client.allConnectorStatuses()

        XCTAssertEqual(ConnectorRequestStub.capturedRequest?.url?.path, "/api/connectors/connected")
        XCTAssertEqual(ConnectorRequestStub.capturedRequest?.value(forHTTPHeaderField: "Cache-Control"), "no-cache")
        XCTAssertEqual(statuses.services["slack"]?.accounts?.map(\.alias), ["Work", "Client"])
        XCTAssertEqual(
            ConnectorRequestStub.capturedRequest?.value(forHTTPHeaderField: "Authorization"),
            "Bearer paired-token"
        )
    }

    func testOnlyConfirmedCompleteInventoryAllowsAuthorization() throws {
        func allows(_ fields: String) throws -> Bool {
            let data = Data((#"{"configured":true,"services":{}"# + fields + "}").utf8)
            return try JSONDecoder().decode(ConnectorStatuses.self, from: data).confirmedInventory
        }
        XCTAssertFalse(try allows(""))
        XCTAssertFalse(try allows(#","credentialStore":"ok""#))
        XCTAssertFalse(try allows(#","inventoryComplete":true"#))
        XCTAssertFalse(try allows(#","credentialStore":"ok","inventoryComplete":false"#))
        XCTAssertFalse(try allows(#","credentialStore":"unavailable","inventoryComplete":true"#))
        XCTAssertTrue(try allows(#","credentialStore":"ok","inventoryComplete":true"#))
    }

    func testConnectorDispatchCancellationAndCredentialBearingLinks() async throws {
        do {
            _ = try await client.authorizeConnector(slug: "gmail", alias: nil) { throw CancellationError() }
            XCTFail("A revoked request went to the host")
        } catch is CancellationError {}
        XCTAssertNil(ConnectorRequestStub.capturedRequest)
        for url in ["https://user@auth.example/connect", "https://auth.example:70000/connect"] {
            ConnectorRequestStub.responseBody = try JSONEncoder().encode(["url": url])
            do {
                _ = try await client.authorizeConnector(slug: "gmail", alias: nil)
                XCTFail("Unsafe authorization URL")
            } catch APIError.badURL {}
        }
    }

    func testAuthorizesAnotherAccountWithAnExplicitAlias() async throws {
        ConnectorRequestStub.responseBody = Data(#"{"url":"https://auth.example/connect"}"#.utf8)

        let url = try await client.authorizeConnector(slug: "google-calendar", alias: "  Personal  ")

        XCTAssertEqual(url.absoluteString, "https://auth.example/connect")
        XCTAssertEqual(ConnectorRequestStub.capturedRequest?.httpMethod, "POST")
        XCTAssertEqual(ConnectorRequestStub.capturedRequest?.url?.path, "/api/connectors/google-calendar/authorize")
        let body = try XCTUnwrap(ConnectorRequestStub.capturedBody)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: String])
        XCTAssertEqual(object, ["alias": "Personal"])
    }

    func testOmitsAWhitespaceOnlyAlias() async throws {
        ConnectorRequestStub.responseBody = Data(#"{"url":"https://auth.example/connect"}"#.utf8)

        _ = try await client.authorizeConnector(slug: "gmail", alias: "   \n  ")

        XCTAssertNil(ConnectorRequestStub.capturedBody)
    }

    func testRejectsUnsafeToolkitComponentsAndAuthorizationURLsLocally() async {
        await assertBadURL { _ = try await self.client.authorizeConnector(slug: "café", alias: nil) }
        await assertBadURL { _ = try await self.client.authorizeConnector(slug: "bad/slash", alias: nil) }
        XCTAssertNil(ConnectorRequestStub.capturedRequest)

        ConnectorRequestStub.responseBody = Data(#"{"url":"http://auth.example/connect"}"#.utf8)
        await assertBadURL { _ = try await self.client.authorizeConnector(slug: "gmail", alias: nil) }
    }

    private let gmailCard = ConnectorCard(slug: "gmail", label: "Gmail", blurb: "Mail")

    private var scopedInventory: Data {
        Data(#"{"configured":true,"credentialStore":"ok","inventoryComplete":true,"accountDisconnectScope":"account-v1","services":{"gmail":{"connected":true,"accounts":[{"id":"ca_work","alias":"Work","status":"ACTIVE"},{"id":"ca_keep","alias":"Personal","status":"ACTIVE"}]}}}"#.utf8)
    }

    func testSingleAccountRemovalRequiresExactFreshInventoryAndAnExplicitReceipt() async throws {
        let inventory = try JSONDecoder().decode(ConnectorStatuses.self, from: scopedInventory)
        let account = try XCTUnwrap(inventory.services["gmail"]?.accounts?.first)
        ConnectorRequestStub.connectedBody = scopedInventory
        ConnectorRequestStub.catalogBody = Data(#"{"configured":true,"cards":[{"slug":"gmail","label":"Gmail","blurb":"Mail"}]}"#.utf8)
        ConnectorRequestStub.responseBody = Data(#"{"removed":1,"kept":true}"#.utf8)
        let result = try await client.disconnectConnectorAccount(card: self.gmailCard, account: account) {}
        XCTAssertTrue(result)
        XCTAssertEqual(ConnectorRequestStub.methods, ["GET", "GET", "DELETE"])
        XCTAssertEqual(ConnectorRequestStub.capturedRequest?.url?.path, "/api/connectors/gmail/accounts/ca_work")
        XCTAssertNil(ConnectorRequestStub.capturedBody)
        for count in [0, 2] {
            ConnectorRequestStub.responseBody = try JSONEncoder().encode(["removed": count])
            let confirmed = try await client.disconnectConnectorAccount(card: self.gmailCard, account: account) {}
            XCTAssertFalse(confirmed)
        }
        ConnectorRequestStub.responseBody = Data(#"{"ok":true}"#.utf8)
        do {
            _ = try await client.disconnectConnectorAccount(card: self.gmailCard, account: account) {}
            XCTFail("A service-wide receipt does not confirm an account removal")
        } catch APIError.transport {}
    }

    func testSingleAccountRemovalRejectsUnboundPartialPersonalDuplicateAndChangedRows() async throws {
        let initial = try JSONDecoder().decode(ConnectorStatuses.self, from: scopedInventory)
        let account = try XCTUnwrap(initial.services["gmail"]?.accounts?.first)
        let changes: [(inout ConnectorStatuses) -> Void] = [
            { $0.accountDisconnectScope = nil }, { $0.accountDisconnectScope = "service" },
            { $0.ownApps = true }, { $0.services["gmail"]?.own = true },
            { $0.credentialStore = "unavailable" }, { $0.inventoryComplete = false },
            { $0.services["gmail"]?.accounts?.append(account) },
            { $0.services["other"] = initial.services["gmail"] },
            { $0.services["gmail"]?.accounts?[0].alias = "Changed" },
            { $0.services["gmail"]?.accounts?[0].status = "INACTIVE" },
            { $0.services["gmail"]?.pending = true }, { $0.services.removeAll() },
        ]
        for change in changes {
            var changed = initial
            change(&changed)
            ConnectorRequestStub.connectedBody = try JSONEncoder().encode(changed)
            let result = try await client.disconnectConnectorAccount(card: self.gmailCard, account: account) {}
            XCTAssertFalse(result)
        }
        XCTAssertEqual(ConnectorRequestStub.methods, Array(repeating: "GET", count: changes.count))
        XCTAssertFalse(initial.permitsDisconnect(slug: "other", account: account))
    }

    func testSingleAccountRemovalNeedsReliableFollowUpAfterTheReceipt() throws {
        var fresh = try JSONDecoder().decode(ConnectorStatuses.self, from: scopedInventory)
        func removed() -> Bool { fresh.confirmsDisconnect(slug: "gmail", accountID: "ca_work") }
        XCTAssertFalse(removed())
        fresh.services["gmail"]?.accounts?.removeFirst()
        XCTAssertTrue(removed())
        XCTAssertFalse(fresh.confirmsDisconnect(slug: "gmail", accountID: "ca_keep"))
        fresh.services["gmail"]?.accounts = nil
        XCTAssertFalse(removed())
        fresh.services.removeAll()
        XCTAssertTrue(removed())
        fresh.inventoryComplete = false
        XCTAssertFalse(removed())
    }

    func testRemovedOfferAndWrongServerTokenBlockAccountDeletion() async throws {
        let inventory = try JSONDecoder().decode(ConnectorStatuses.self, from: scopedInventory)
        let account = try XCTUnwrap(inventory.services["gmail"]?.accounts?.first)
        var server = client.connection
        server.serverEnvironmentId = "paired"
        server.serverScopes = ["admin"]
        let invalid = CompanionClient(connection: server, token: "wrong-form", session: session)
        await assertBadURL { _ = try await invalid.disconnectConnectorAccount(card: self.gmailCard, account: account) {} }
        XCTAssertTrue(ConnectorRequestStub.methods.isEmpty)
        ConnectorRequestStub.connectedBody = scopedInventory
        ConnectorRequestStub.catalogBody = Data(#"{"configured":true,"cards":[]}"#.utf8)
        let acknowledged = try await client.disconnectConnectorAccount(card: gmailCard, account: account) {}
        XCTAssertFalse(acknowledged)
        XCTAssertEqual(ConnectorRequestStub.methods, ["GET", "GET"])
        XCTAssertEqual(ConnectorRequestStub.capturedRequest?.cachePolicy, .reloadIgnoringLocalCacheData)
    }

    func testSingleAccountRemovalRejectsMalformedComponentsAndMobileAccountsBeforeAnyRequest() async throws {
        let inventory = try JSONDecoder().decode(ConnectorStatuses.self, from: scopedInventory)
        let account = try XCTUnwrap(inventory.services["gmail"]?.accounts?.first)
        for value in ["", "/other", "_hidden", "an id", "á", String(repeating: "a", count: 129)] {
            var invalid = account
            invalid.id = value
            await assertBadURL { _ = try await self.client.disconnectConnectorAccount(card: self.gmailCard, account: invalid) {} }
        }
        var badCard = gmailCard
        badCard.slug = "a/b"
        await assertBadURL { _ = try await self.client.disconnectConnectorAccount(card: badCard, account: account) {} }
        let mobile = CompanionClient(connection: client.connection, token: "sb_mobile_synthetic", session: session)
        await assertBadURL { _ = try await mobile.disconnectConnectorAccount(card: self.gmailCard, account: account) {} }
        do {
            _ = try await client.disconnectConnectorAccount(card: self.gmailCard, account: account) { throw CancellationError() }
            XCTFail("Dismissed removal reached the network")
        } catch is CancellationError {}
        XCTAssertTrue(ConnectorRequestStub.methods.isEmpty)
    }

    private func assertBadURL(
        _ operation: () async throws -> Void,
        file: StaticString = #filePath,
        line: UInt = #line
    ) async {
        do {
            try await operation()
            XCTFail("expected badURL", file: file, line: line)
        } catch APIError.badURL {

        } catch {
            XCTFail("unexpected error: \(error)", file: file, line: line)
        }
    }
}
