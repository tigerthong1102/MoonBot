// Modified for StartupBot.
import CompanionCore
import Foundation
import XCTest
@testable import StartupBot

#if DEBUG && targetEnvironment(simulator)
private final class NativeDataSessionProtocol: URLProtocol, @unchecked Sendable {
    static let fleet = #"{"bots":[{"id":"bot-a","threadId":"thread-a","name":"Reports","title":"","description":"","notifications":false,"color":"blue","unread":false,"modelSelection":{"instanceId":"fixture","model":"fake"},"createdAt":1}],"groups":[]}"#
    static let lock = NSLock()
    static var requests = 0
    private static var pending: NativeDataSessionProtocol?
    private static weak var eventFeed: NativeDataSessionProtocol?
    static func resumeGreeting() throws {
        lock.lock(); let feed = eventFeed; lock.unlock()
        let stream = try XCTUnwrap(feed)
        let hello = #"data: {"kind":"hello","cursor":"abc12345:1","resumed":true}"# + "\n\n"
        stream.client?.urlProtocol(stream, didLoad: Data(hello.utf8))
    }
    private static var holdNext = false
    static var hasPending: Bool { lock.lock(); defer { lock.unlock() }; return pending != nil }
    static func hold() { lock.lock(); defer { lock.unlock() }; holdNext = true }
    static func finish(_ status: Int) {
        lock.lock(); let request = pending; pending = nil; lock.unlock()
        request?.reply(status, body: #"{"botId":"bot-a","tables":[],"limited":false}"#)
    }
    static func count() -> Int { lock.lock(); defer { lock.unlock() }; return requests }
    static func reset() { lock.lock(); defer { lock.unlock() }; requests = 0; pending = nil; holdNext = false }
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() { Self.lock.lock(); defer { Self.lock.unlock() }; if Self.pending === self { Self.pending = nil } }
    override func startLoading() {
        let path = request.url?.path ?? ""
        let status: Int; let body: String; var stream = false
        switch path {
        case "/api/events":
            Self.lock.lock(); Self.eventFeed = self; Self.lock.unlock()
            status = 200; body = #"data: {"kind":"hello","cursor":"abc12345:0","resumed":false}"# + "\n\n"; stream = true
        case "/api/bots":
            status = 200
            body = Self.fleet.replacingOccurrences(of: #""groups":[]"#, with: #"""
            "groups":[{"id":"studio","threadId":"room","name":"Studio","memberIds":["bot-a"],
              "defaultResponder":{"kind":"all"},"bulletin":"","unread":true,"createdAt":1,
              "messages":[{"id":"latest","role":"bot","kind":"text","at":3,"text":"Reply"}]}]
            """#)
        case "/api/instances": status = 200; body = #"{"instances":[]}"#
        case "/api/companion/endpoints": status = 404; body = "{}"
        case "/api/bots/bot-a/data-summary", "/api/groups/studio/read":
            Self.lock.lock(); Self.requests += 1
            if Self.holdNext { Self.holdNext = false; Self.pending = self; Self.lock.unlock(); return }
            Self.lock.unlock(); status = 200; body = #"{"botId":"bot-a","tables":[],"limited":false}"#
        default: status = 404; body = "{}"
        }
        reply(status, body: body, stream: stream)
    }
    private func reply(_ status: Int, body: String, stream: Bool = false) {
        let res = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: ["Content-Type": stream ? "text/event-stream" : "application/json"])!
        client?.urlProtocol(self, didReceive: res, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        if !stream { client?.urlProtocolDidFinishLoading(self) }
    }
}
@MainActor final class NativeDataSessionTests: XCTestCase {
    func testRoomReadRejectionIsBoundToTheGreetingThatSentIt() async throws {
        NativeDataSessionProtocol.reset()
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [NativeDataSessionProtocol.self]
        let transport = URLSession(configuration: config)
        var connection = try XCTUnwrap(Connection.parse("https://data-fixture.example.test"))
        connection.companionDeviceId = "fixture-device"
        let client = CompanionClient(connection: connection.forNewPairing(), token: "fixture-local", session: transport)
        let fleet = try JSONDecoder().decode(Fleet.self, from: Data(NativeDataSessionProtocol.fleet.utf8))
        let session = Session(fixtureClient: client, fleet: fleet, fixtureToken: "fixture-local", streamingSession: transport)
        addTeardownBlock {
            NativeDataSessionProtocol.finish(499)
            await session.disconnectFixtureAndWait()
            transport.invalidateAndCancel()
        }
        session.connect()
        for _ in 0..<200 {
            if session.hasActivePairedReadSession { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        let room = try XCTUnwrap(session.state.rooms.first)
        let revision = session.clientRevision
        let greeting = session.pairedReadStreamEpoch
        for stale in [true, false] {
            let chat = Chat.room(room)
            let receipt = try XCTUnwrap(ChatView.PairedReceipt(chat, state: session.state, revision: revision,
                streamEpoch: session.pairedReadStreamEpoch, mobile: false, phase: .active))
            NativeDataSessionProtocol.hold()
            let read = Task { await session.markRead(chat, throughId: receipt.throughID) }
            for _ in 0..<200 {
                if NativeDataSessionProtocol.hasPending { break }
                try await Task.sleep(for: .milliseconds(10))
            }
            guard NativeDataSessionProtocol.hasPending else { read.cancel(); XCTFail("Missing room read"); return }
            if stale {
                try NativeDataSessionProtocol.resumeGreeting()
                for _ in 0..<200 {
                    if session.pairedReadStreamEpoch > greeting { break }
                    try await Task.sleep(for: .milliseconds(10))
                }
                XCTAssertGreaterThan(session.pairedReadStreamEpoch, greeting)
                XCTAssertEqual(session.clientRevision, revision)
            }
            NativeDataSessionProtocol.finish(401)
            await read.value
            XCTAssertEqual(session.status, stale ? .live : .unauthorized)
        }
    }

    func testLateOldSuccessAndUnauthorizedCannotCrossGreeting() async throws {
        try await exerciseOldReply(200)
        try await exerciseOldReply(401)
    }
    private func exerciseOldReply(_ code: Int) async throws {
        NativeDataSessionProtocol.reset()
        let cfg = URLSessionConfiguration.ephemeral; cfg.protocolClasses = [NativeDataSessionProtocol.self]
        let transport = URLSession(configuration: cfg); defer { NativeDataSessionProtocol.finish(499) }
        var connection = try XCTUnwrap(Connection.parse("https://data-fixture.example.test")); connection.companionDeviceId = "fixture-device"; connection = connection.forNewPairing()
        let fleet = try JSONDecoder().decode(Fleet.self, from: Data(NativeDataSessionProtocol.fleet.utf8))
        let client = CompanionClient(connection: connection, token: "fixture-local", session: transport)
        let session = Session(fixtureClient: client, fleet: fleet, fixtureToken: "fixture-local", streamingSession: transport)
        addTeardownBlock {
            await session.disconnectFixtureAndWait()
            transport.invalidateAndCancel()
        }
        XCTAssertNil(session.nativeDataScope(botID: "bot-a"))
        session.connect()
        for _ in 0..<200 { if session.hasActivePairedReadSession { break }; try await Task.sleep(for: .milliseconds(10)) }
        let rendered = try XCTUnwrap(session.nativeDataScope(botID: "bot-a"))
        XCTAssertNil(session.nativeDataScope(botID: "bot-invisible"))
        let first = await session.nativeDataSummary(rendered)
        XCTAssertEqual(first?.botId,"bot-a"); XCTAssertEqual(NativeDataSessionProtocol.count(),1)
        NativeDataSessionProtocol.hold()
        let pending = Task { await session.nativeDataSummary(rendered) }
        for _ in 0..<200 { if NativeDataSessionProtocol.hasPending { break }; try await Task.sleep(for: .milliseconds(10)) }
        guard NativeDataSessionProtocol.hasPending else { pending.cancel(); XCTFail("Old data request did not start"); return }
        session.disconnect()
        session.connect()
        for _ in 0..<200 { if session.hasActivePairedReadSession && session.pairedReadStreamEpoch > rendered.streamEpoch { break }; try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertFalse(session.nativeDataIsCurrent(rendered))
        let stale = await session.nativeDataSummary(rendered)
        XCTAssertNil(stale); XCTAssertEqual(NativeDataSessionProtocol.count(),2)
        NativeDataSessionProtocol.finish(code)
        let oldResult = await pending.value
        XCTAssertNil(oldResult); XCTAssertEqual(session.status,.live)
        let fresh = try XCTUnwrap(session.nativeDataScope(botID: "bot-a"))
        let second = await session.nativeDataSummary(fresh)
        XCTAssertEqual(second?.botId,"bot-a"); XCTAssertEqual(NativeDataSessionProtocol.count(),3)
        NativeDataSessionProtocol.hold()
        let current = Task { await session.nativeDataSummary(fresh) }
        for _ in 0..<200 { if NativeDataSessionProtocol.hasPending { break }; try await Task.sleep(for: .milliseconds(10)) }
        guard NativeDataSessionProtocol.hasPending else { current.cancel(); XCTFail("Current data request did not start"); return }
        NativeDataSessionProtocol.finish(401)
        let revoked = await current.value
        XCTAssertNil(revoked); XCTAssertEqual(session.status,.unauthorized); XCTAssertFalse(session.hasActivePairedReadSession)
        let denied = await session.nativeDataSummary(fresh)
        XCTAssertNil(denied); XCTAssertEqual(NativeDataSessionProtocol.count(),4)
        await session.disconnectFixtureAndWait()
    }
}
#endif
