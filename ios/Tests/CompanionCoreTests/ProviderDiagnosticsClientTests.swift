import Foundation
import XCTest
@testable import CompanionCore

private final class DiagnosticsWireStub: URLProtocol {
    static var requests: [URLRequest] = []
    static var body = "{}"
    static var status = 200
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        Self.requests.append(request)
        let identity = request.url?.path == "/.well-known/openmausbot/environment"
        let body = identity ? #"{"environmentId":"fixture-env","label":"Fixture"}"# : Self.body
        let response = HTTPURLResponse(url: request.url!, statusCode: identity ? 200 : Self.status, httpVersion: nil, headerFields: ["content-type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8)); client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}
final class ProviderDiagnosticsClientTests: XCTestCase {
    private let body = #"{"version":1,"cachedAt":1000000,"truncated":false,"providers":[{"provider":"Claude","ordinal":1,"healthState":"available","healthAt":999000,"usageState":"recorded","usageAt":999000,"windows":[{"window":"5-hour","usedPercent":27,"resetsAt":2000000}]}]}"#
    private var connection: Connection { Connection(id: "fixture", name: "Fixture", host: "127.0.0.1", port: 19991) }
    private func transport() -> URLSession {
        let config = URLSessionConfiguration.ephemeral; config.protocolClasses = [DiagnosticsWireStub.self]
        DiagnosticsWireStub.requests = []; DiagnosticsWireStub.body = body; DiagnosticsWireStub.status = 200
        return URLSession(configuration: config)
    }
    func testReadsOnlyBoundedTaggedDiagnosticsAndNeverFallsBack() async throws {
        let transport = transport(); defer { transport.invalidateAndCancel() }
        let client = CompanionClient(connection: connection, token: "fixture", session: transport)
        let result = try await client.providerDiagnostics()
        XCTAssertEqual(result.providers.first?.windows.first?.usedPercent, 27)
        DiagnosticsWireStub.status = 404
        do { _ = try await client.providerDiagnostics(); XCTFail("old host returned diagnostics") } catch {}
        DiagnosticsWireStub.status = 200
        for malformed in [body.replacingOccurrences(of: "Claude", with: "private.example.invalid"), body.replacingOccurrences(of: "\"usedPercent\":27", with: "\"usedPercent\":127"), body.replacingOccurrences(of: "\"version\":1", with: "\"version\":2"), body.replacingOccurrences(of: "\"cachedAt\":1000000", with: "\"cachedAt\":1e200")] {
            DiagnosticsWireStub.body = malformed
            do { _ = try await client.providerDiagnostics(); XCTFail("malformed projection accepted") } catch {}
        }
        XCTAssertEqual(DiagnosticsWireStub.requests.count, 6)
        XCTAssertTrue(DiagnosticsWireStub.requests.allSatisfy { $0.url?.path == "/api/provider-diagnostics" && $0.httpMethod == "GET" })
    }
    func testMemberStandaloneAndStaleScopeDoNotDispatchRead() async throws {
        let transport = transport(); defer { transport.invalidateAndCancel() }
        var denied = connection; denied.serverEnvironmentId = "fixture-env"; denied.serverScopes = ["client"]
        do { _ = try await CompanionClient(connection: denied, token: "fixture", session: transport).providerDiagnostics(); XCTFail("member dispatched") } catch {}
        denied.serverEnvironmentId = "startupbot-mobile:https://fixture.invalid"; denied.serverScopes = ["admin"]
        do { _ = try await CompanionClient(connection: denied, token: "fixture", session: transport).providerDiagnostics(); XCTFail("standalone dispatched") } catch {}
        for deniedToken in ["", " ", "sb_mobile_fixture"] {
            do { _ = try await CompanionClient(connection: connection, token: deniedToken, session: transport).providerDiagnostics(); XCTFail("invalid credential dispatched") } catch {}
        }
        XCTAssertTrue(DiagnosticsWireStub.requests.isEmpty)
        var admin = connection; admin.serverEnvironmentId = "fixture-env"; admin.serverScopes = ["admin"]
        do {
            _ = try await CompanionClient(connection: admin, token: "fixture", session: transport).providerDiagnostics { throw CancellationError() }
            XCTFail("stale scope dispatched")
        } catch is CancellationError {}
        XCTAssertEqual(DiagnosticsWireStub.requests.map { $0.url?.path }, ["/.well-known/openmausbot/environment"])
        XCTAssertNil(DiagnosticsWireStub.requests.first?.value(forHTTPHeaderField: "Authorization"))
    }
}
