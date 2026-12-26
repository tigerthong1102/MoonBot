import Foundation
import XCTest
@testable import CompanionCore

private final class ReceiptWireStub: URLProtocol {
    static var requests: [URLRequest] = []
    static var body = "{}"
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        Self.requests.append(request)
        let body = request.url?.path == "/.well-known/openmausbot/environment"
            ? #"{"environmentId":"fixture-env","label":"Fixture"}"# : Self.body
        let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: ["content-type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

final class RoutineReceiptClientTests: XCTestCase {
    private let shown = #"{"id":"run-1","routineId":"routine-1","routineName":"Brief","botId":"bot-1","runOn":"maus","scheduledFor":1,"status":"running","manual":true,"createdAt":1}"#
    private var connection: Connection { Connection(id: "fixture", name: "Fixture", host: "127.0.0.1", port: 19991) }
    private func transport() -> URLSession {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [ReceiptWireStub.self]
        ReceiptWireStub.requests = []; ReceiptWireStub.body = "{}"
        return URLSession(configuration: configuration)
    }
    func testExactPerRunActionsAndAcknowledgements() async throws {
        let transport = transport(); defer { transport.invalidateAndCancel() }
        let client = CompanionClient(connection: connection, token: "fixture", session: transport)
        let cancelled = shown.replacingOccurrences(of: "\"running\"", with: "\"cancelled\"")
        ReceiptWireStub.body = #"{"run":\#(cancelled)}"#
        let response = try await client.changeRoutineRun(id: "run-1", action: .cancel)
        XCTAssertEqual(response.status, "cancelled")
        let seen = shown.replacingOccurrences(of: "\"running\"", with: "\"failed\"").replacingOccurrences(of: "\"createdAt\":1", with: "\"createdAt\":1,\"seenAt\":2")
        ReceiptWireStub.body = #"{"run":\#(seen)}"#
        let acknowledged = try await client.changeRoutineRun(id: "run-1", action: .seen)
        XCTAssertEqual(acknowledged.seenAt, 2)
        XCTAssertEqual(ReceiptWireStub.requests.map { $0.url?.path }, ["/api/routine-runs/run-1/cancel", "/api/routine-runs/run-1/seen"])
        XCTAssertTrue(ReceiptWireStub.requests.allSatisfy { $0.httpMethod == "POST" && $0.value(forHTTPHeaderField: "Authorization") == "Bearer fixture" })
        ReceiptWireStub.body = #"{"run":\#(shown)}"#
        do { _ = try await client.changeRoutineRun(id: "run-1", action: .cancel); XCTFail("wrong acknowledgement accepted") } catch {}
        for invalid in ["../run", "run/1", "run?x", ""] {
            do { _ = try await client.changeRoutineRun(id: invalid, action: .cancel); XCTFail("invalid id accepted") } catch {}
        }
        var mobile = connection; mobile.serverEnvironmentId = "startupbot-mobile:https://fixture.invalid"
        do { _ = try await CompanionClient(connection: mobile, token: "fixture", session: transport).changeRoutineRun(id: "run-1", action: .cancel); XCTFail("standalone accepted") } catch {}
        for deniedToken in ["", " ", "sb_mobile_fixture"] {
            do { _ = try await CompanionClient(connection: connection, token: deniedToken, session: transport).changeRoutineRun(id: "run-1", action: .cancel); XCTFail("invalid credential dispatched") } catch {}
        }
        XCTAssertEqual(ReceiptWireStub.requests.count, 3)
    }
    func testFinalIdentityProbeStillRequiresCurrentScopeBeforeDispatch() async throws {
        let transport = transport(); defer { transport.invalidateAndCancel() }
        var bound = connection; bound.serverEnvironmentId = "fixture-env"
        let client = CompanionClient(connection: bound, token: "fixture", session: transport)
        do {
            _ = try await client.changeRoutineRun(id: "run-1", action: .cancel, beforeDispatch: { throw CancellationError() })
            XCTFail("stale scope sent mutation")
        } catch is CancellationError {}
        XCTAssertEqual(ReceiptWireStub.requests.map { $0.url?.path }, ["/.well-known/openmausbot/environment"])
        XCTAssertNil(ReceiptWireStub.requests.first?.value(forHTTPHeaderField: "Authorization"))
    }
    func testStaleReportReadAndWriteStopAfterIdentityProbe() async throws {
        let transport = transport()
        defer { transport.invalidateAndCancel() }
        var bound = connection
        bound.serverEnvironmentId = "fixture-env"
        let paired = CompanionClient(connection: bound, token: "fixture", session: transport)
        let deny: @Sendable () async throws -> Void = { throw CancellationError() }
        let draft = BusinessReportDraft(offer: .init(key: "business-offer:test", source: "Gmail", template: "invoices"),
            botID: "bot", name: "Invoices", prompt: "Review", days: 7, hour: 8, minute: 5,
            week: "1-5", zone: "Asia/Ho_Chi_Minh", thread: nil)
        do {
            _ = try await paired.reportOffers(bot: "bot", beforeDispatch: deny)
            XCTFail("stale report lookup dispatched")
        } catch is CancellationError {}
        do {
            _ = try await paired.saveReport(draft, beforeDispatch: deny)
            XCTFail("stale report dispatched")
        } catch is CancellationError {}
        XCTAssertEqual(ReceiptWireStub.requests.map { $0.url?.path }, Array(repeating: "/.well-known/openmausbot/environment", count: 2))
        XCTAssertTrue(ReceiptWireStub.requests.allSatisfy { $0.httpMethod == "GET" })
    }

    func testEligibilityAndStableReceiptIdentity() throws {
        let run = try JSONDecoder().decode(RoutineRun.self, from: Data(shown.utf8))
        for status in ["queued", "running", "waiting", "completed", "cancelled", "failed", "missed", "unknown"] {
            var changed = run; changed.status = status
            XCTAssertEqual(RoutineRunAction.cancel.permits(changed), ["queued", "running", "waiting"].contains(status))
            XCTAssertEqual(RoutineRunAction.seen.permits(changed), ["failed", "missed"].contains(status))
            changed.seenAt = 2; XCTAssertFalse(RoutineRunAction.seen.permits(changed)); XCTAssertTrue(run.sameReceipt(as: changed))
        }
        var reused = run; reused.createdAt = 5; XCTAssertFalse(run.sameReceipt(as: reused))
        reused = run; reused.botId = "other"; XCTAssertFalse(run.sameReceipt(as: reused))
    }
}
