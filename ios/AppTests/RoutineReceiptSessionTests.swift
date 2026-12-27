import CompanionCore
import Foundation
import XCTest
@testable import StartupBot

#if DEBUG && targetEnvironment(simulator)
final class RoutineReceiptSessionTests: XCTestCase {
    private let receiptJSON = #"{"id":"run-1","routineId":"routine-1","routineName":"Brief","botId":"bot-1","runOn":"maus","scheduledFor":1,"status":"running","manual":true,"createdAt":1}"#
    @MainActor
    func testReplacementSameIdDuringPreflightDoesNotMutate() async throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [DeferredResponseProtocol.self]
        let transport = URLSession(configuration: configuration)
        defer { transport.invalidateAndCancel(); DeferredResponseProtocol.started = nil }
        let origin = Connection(id: "fixture", name: "Fixture", host: "127.0.0.1", port: 19991)
        let session = Session(fixtureClient: CompanionClient(connection: origin, token: "fixture", session: transport))
        let scope = try XCTUnwrap(session.routineRunScope)
        let receipt = try JSONDecoder().decode(RoutineRun.self, from: Data(receiptJSON.utf8))
        DeferredResponseProtocol.resetRequests()
        let started = expectation(description: "Read visible receipts")
        DeferredResponseProtocol.started = { started.fulfill() }
        let pending = Task { @MainActor in await session.changeRoutineRun(receipt, action: .cancel, scope: scope) }
        defer { pending.cancel() }
        await fulfillment(of: [started], timeout: 5)
        session.replaceFixtureClient(CompanionClient(connection: origin, token: "replacement", session: transport))
        DeferredResponseProtocol.started = { try? DeferredResponseProtocol.finish(status: 500, body: "{}") }
        try DeferredResponseProtocol.finish(status: 200, body: #"{"routines":[],"runs":[\#(receiptJSON)]}"#)
        let result = await pending.value
        XCTAssertNil(result); XCTAssertEqual(DeferredResponseProtocol.requests().map { $0.url?.path }, ["/api/routines"])
        XCTAssertNotEqual(scope, session.routineRunScope)
    }
    @MainActor
    func testDisconnectDuringFinalIdentityProbePreventsMutation() async throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [DeferredResponseProtocol.self]
        let transport = URLSession(configuration: configuration)
        defer { transport.invalidateAndCancel(); DeferredResponseProtocol.started = nil }
        var origin = Connection(id: "fixture", name: "Fixture", host: "127.0.0.1", port: 19991)
        origin.serverEnvironmentId = "fixture-env"
        let session = Session(fixtureClient: CompanionClient(connection: origin, token: "fixture", session: transport))
        let scope = try XCTUnwrap(session.routineRunScope)
        let receipt = try JSONDecoder().decode(RoutineRun.self, from: Data(receiptJSON.utf8))
        let environment = #"{"environmentId":"fixture-env","label":"Fixture"}"#
        DeferredResponseProtocol.resetRequests()
        let firstProbe = expectation(description: "Environment before reading receipts")
        DeferredResponseProtocol.started = { firstProbe.fulfill() }
        let pending = Task { @MainActor in await session.changeRoutineRun(receipt, action: .cancel, scope: scope) }
        defer { pending.cancel() }
        await fulfillment(of: [firstProbe], timeout: 5)
        let visible = expectation(description: "Read visible receipts")
        DeferredResponseProtocol.started = { visible.fulfill() }
        try DeferredResponseProtocol.finish(status: 200, body: environment)
        await fulfillment(of: [visible], timeout: 5)
        let finalProbe = expectation(description: "Environment before mutation")
        DeferredResponseProtocol.started = { finalProbe.fulfill() }
        try DeferredResponseProtocol.finish(status: 200, body: #"{"routines":[],"runs":[\#(receiptJSON)]}"#)
        await fulfillment(of: [finalProbe], timeout: 5)
        session.disconnect(); XCTAssertNil(session.routineRunScope)
        DeferredResponseProtocol.started = { try? DeferredResponseProtocol.finish(status: 500, body: #"{"error":"unexpected dispatch"}"#) }
        try DeferredResponseProtocol.finish(status: 200, body: environment)
        let result = await pending.value
        XCTAssertNil(result)
        XCTAssertEqual(DeferredResponseProtocol.requests().map { $0.httpMethod }, ["GET", "GET", "GET"])
        XCTAssertEqual(DeferredResponseProtocol.requests().map { $0.url?.path }, ["/.well-known/openmausbot/environment", "/api/routines", "/.well-known/openmausbot/environment"])
    }
    @MainActor
    func testTerminalReceiptNoLongerEligible() async throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [DeferredResponseProtocol.self]
        let transport = URLSession(configuration: configuration)
        defer { transport.invalidateAndCancel(); DeferredResponseProtocol.started = nil }
        let origin = Connection(id: "fixture", name: "Fixture", host: "127.0.0.1", port: 19991)
        let session = Session(fixtureClient: CompanionClient(connection: origin, token: "fixture", session: transport))
        let scope = try XCTUnwrap(session.routineRunScope)
        let receipt = try JSONDecoder().decode(RoutineRun.self, from: Data(receiptJSON.utf8))
        let terminal = receiptJSON.replacingOccurrences(of: "\"running\"", with: "\"completed\"")
        DeferredResponseProtocol.resetRequests()
        let started = expectation(description: "Read receipts")
        DeferredResponseProtocol.started = { started.fulfill() }
        let pending = Task { @MainActor in await session.changeRoutineRun(receipt, action: .cancel, scope: scope) }
        defer { pending.cancel() }
        await fulfillment(of: [started], timeout: 5)
        DeferredResponseProtocol.started = { try? DeferredResponseProtocol.finish(status: 500, body: "{}") }
        try DeferredResponseProtocol.finish(status: 200, body: #"{"routines":[],"runs":[\#(terminal)]}"#)
        let result = await pending.value
        XCTAssertNil(result); XCTAssertEqual(DeferredResponseProtocol.requests().count, 1)
    }
}
#endif
