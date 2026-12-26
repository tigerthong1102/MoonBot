import CompanionCore
import Foundation
import XCTest
@testable import StartupBot

#if DEBUG && targetEnvironment(simulator)
final class ProviderDiagnosticsSessionTests: XCTestCase {
    @MainActor func testDelayedReadIsDiscardedAfterDisconnect() async throws {
        let config = URLSessionConfiguration.ephemeral; config.protocolClasses = [DeferredResponseProtocol.self]
        let transport = URLSession(configuration: config)
        defer { transport.invalidateAndCancel(); DeferredResponseProtocol.started = nil }
        let connection = Connection(id: "fixture", name: "Fixture", host: "127.0.0.1", port: 19991)
        let session = Session(fixtureClient: CompanionClient(connection: connection, token: "fixture", session: transport))
        let scope = try XCTUnwrap(session.providerDiagnosticScope)
        DeferredResponseProtocol.resetRequests()
        let started = expectation(description: "Explicit diagnostics read")
        DeferredResponseProtocol.started = { started.fulfill() }
        let pending = Task { @MainActor in await session.loadProviderDiagnostics(scope: scope) }
        defer { pending.cancel() }
        await fulfillment(of: [started], timeout: 5)
        session.disconnect(); XCTAssertNil(session.providerDiagnosticScope)
        try DeferredResponseProtocol.finish(status: 200, body: #"{"version":1,"cachedAt":1000000,"truncated":false,"providers":[]}"#)
        let result = await pending.value
        XCTAssertNil(result); XCTAssertEqual(DeferredResponseProtocol.requests().map { $0.url?.path }, ["/api/provider-diagnostics"])
    }
}
#endif
