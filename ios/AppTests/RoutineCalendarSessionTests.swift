import CompanionCore
import Foundation
import XCTest
@testable import StartupBot

#if DEBUG && targetEnvironment(simulator)
private final class CalendarReadProtocol: URLProtocol, @unchecked Sendable {
    private static let lock = NSLock()
    private static var held: CalendarReadProtocol?
    static var isWaiting: Bool { lock.lock(); defer { lock.unlock() }; return held != nil }
    static func finish() {
        lock.lock()
        let pending = held
        held = nil
        lock.unlock()
        pending?.reply(401, body: #"{"error":"signed_out"}"#)
    }
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        switch request.url?.path {
        case "/api/events":
            reply(200, body: #"data: {"kind":"hello","cursor":"abc12345:0","resumed":false}"# + "\n\n", stream: true)
        case "/api/bots": reply(200, body: #"{"bots":[],"groups":[]}"#)
        case "/api/instances": reply(200, body: #"{"instances":[]}"#)
        case "/api/companion/endpoints": reply(404, body: "{}")
        case "/api/routines":
            XCTAssertEqual(request.httpMethod, "GET")
            Self.lock.lock()
            let duplicate = Self.held != nil
            if !duplicate { Self.held = self }
            Self.lock.unlock()
            if duplicate { XCTFail("Duplicate calendar request"); reply(409, body: "{}") }
        default: XCTFail("Unexpected calendar request"); reply(404, body: "{}")
        }
    }
    private func reply(_ status: Int, body: String, stream: Bool = false) {
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil,
            headerFields: ["Content-Type": stream ? "text/event-stream" : "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        if !stream { client?.urlProtocolDidFinishLoading(self) }
    }
}

final class RoutineCalendarSessionTests: XCTestCase {
    @MainActor func testOnlyCurrentCalendarUnauthorizedRevokesAccess() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [CalendarReadProtocol.self]
        let transport = URLSession(configuration: config)
        defer { CalendarReadProtocol.finish() }
        var connection = try XCTUnwrap(Connection.parse("https://calendar.example.test"))
        connection.companionDeviceId = "fixture"
        let client = CompanionClient(connection: connection.forNewPairing(), token: "fixture", session: transport)
        let session = Session(fixtureClient: client, fixtureToken: "fixture", streamingSession: transport)
        addTeardownBlock {
            await session.disconnectFixtureAndWait()
            transport.invalidateAndCancel()
        }
        let range = try XCTUnwrap(RoutineCalendarRange(from: 1000, endExclusive: 10_000))
        session.connect()
        for stale in [true, false] {
            for _ in 0..<200 {
                if session.hasActivePairedReadSession { break }
                try await Task.sleep(for: .milliseconds(10))
            }
            XCTAssertTrue(session.hasActivePairedReadSession)
            let scope = try XCTUnwrap(session.routineRunScope)
            let read = Task { await session.loadRoutineCalendar(range: range, scope: scope) }
            for _ in 0..<200 {
                if CalendarReadProtocol.isWaiting { break }
                try await Task.sleep(for: .milliseconds(10))
            }
            guard CalendarReadProtocol.isWaiting else { read.cancel(); XCTFail("No calendar request"); return }
            if stale {
                let epoch = session.pairedReadStreamEpoch
                session.disconnect()
                session.connect()
                for _ in 0..<200 {
                    if session.hasActivePairedReadSession && session.pairedReadStreamEpoch > epoch { break }
                    try await Task.sleep(for: .milliseconds(10))
                }
                XCTAssertGreaterThan(session.pairedReadStreamEpoch, epoch)
            }
            CalendarReadProtocol.finish()
            let result = await read.value
            XCTAssertNil(result)
            XCTAssertEqual(session.status, stale ? .live : .unauthorized)
            XCTAssertEqual(session.hasActivePairedReadSession, stale)
            XCTAssertNotEqual(scope, session.routineRunScope)
        }
        await session.disconnectFixtureAndWait()
    }

    @MainActor func testDelayedCalendarReadDiscardedAfterSameIdClientChange() async throws {
        let config = URLSessionConfiguration.ephemeral; config.protocolClasses = [DeferredResponseProtocol.self]
        let transport = URLSession(configuration: config)
        defer { transport.invalidateAndCancel(); DeferredResponseProtocol.started = nil }
        let connection = Connection(id: "fixture", name: "Fixture", host: "127.0.0.1", port: 19991)
        let session = Session(fixtureClient: CompanionClient(connection: connection, token: "fixture", session: transport))
        let scope = try XCTUnwrap(session.routineRunScope)
        let range = try XCTUnwrap(RoutineCalendarRange(from: 1000,endExclusive: 10_000))
        DeferredResponseProtocol.resetRequests()
        let started = expectation(description: "Read bounded calendar")
        DeferredResponseProtocol.started = { started.fulfill() }
        let pending = Task { @MainActor in await session.loadRoutineCalendar(range: range, scope: scope) }
        defer { pending.cancel() }
        await fulfillment(of: [started], timeout: 5)
        session.replaceFixtureClient(CompanionClient(connection: connection, token: "replacement", session: transport))
        try DeferredResponseProtocol.finish(status: 200, body: #"{"routines":[{"id":"old","name":"Old","enabled":true,"nextRunAt":3000}],"runs":[]}"#)
        let result = await pending.value
        XCTAssertNil(result); XCTAssertNotEqual(scope, session.routineRunScope)
        XCTAssertEqual(DeferredResponseProtocol.requests().map { $0.url?.path }, ["/api/routines"])
    }
}
#endif
