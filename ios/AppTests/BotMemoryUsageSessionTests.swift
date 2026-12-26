import CompanionCore
import Foundation
import XCTest
@testable import StartupBot

#if DEBUG && targetEnvironment(simulator)
private final class MemoryUsageSessionProtocol: URLProtocol, @unchecked Sendable {
    static let fleet = #"{"bots":[{"id":"fixture-bot","threadId":"fixture-thread","name":"Fixture","title":"","description":"","notifications":true,"color":"blue","unread":false,"createdAt":1,"modelSelection":{"instanceId":"fake","model":"fake"}},{"id":"hidden-bot","threadId":"hidden-thread","name":"Hidden","title":"","description":"","notifications":true,"color":"blue","unread":false,"createdAt":1,"hidden":true,"modelSelection":{"instanceId":"fake","model":"fake"}}],"groups":[]}"#
    private static let lock = NSLock()
    private static var held: MemoryUsageSessionProtocol?

    static var hasPendingList: Bool {
        lock.lock(); defer { lock.unlock() }
        return held != nil
    }

    static func finishList(status: Int) {
        lock.lock()
        let pending = held
        held = nil
        lock.unlock()
        guard let pending else { return }
        pending.reply(status, body: #"{"index":{"lines":201,"bytes":30000,"maxLines":200,"maxBytes":24000,"loadedLines":190,"loadedBytes":22000,"truncated":true}}"#)
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        guard let url = request.url, ["memory-fixture.example.test", "memory-other.example.test"].contains(url.host ?? "") else {
            XCTFail("Unexpected host in offline memory usage fixture")
            client?.urlProtocol(self, didFailWithError: URLError(.unsupportedURL))
            return
        }
        switch url.path {
        case "/api/events":
            reply(200, body: #"data: {"kind":"hello","cursor":"abc12345:0","resumed":false}"# + "\n\n", stream: true)
        case "/api/bots":
            reply(200, body: Self.fleet)
        case "/api/companion/endpoints":
            reply(404, body: #"{"error":"No endpoint discovery in this fixture"}"#)
        case "/api/instances":
            reply(200, body: #"{"instances":[]}"#)
        case "/api/bots/fixture-bot/memory/capacity-summary":
            Self.lock.lock()
            Self.held = self
            Self.lock.unlock()
        default:
            XCTFail("Unexpected memory usage fixture path")
            reply(404, body: "{}")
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

@MainActor
final class BotMemoryUsageSessionTests: XCTestCase {
    func testLateListCannotReturnAfterDisconnect() async throws {
        try await exercise(.disconnect)
    }

    func testOldUnauthorizedReplyCannotRevokeReplacementConnection() async throws {
        try await exercise(.replace)
    }

    func testCurrentUnauthorizedReplyMakesMemoryUsageUnavailable() async throws {
        try await exercise(.revoke)
    }

    private enum Action: Equatable { case disconnect, replace, revoke }

    private func exercise(_ action: Action) async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [MemoryUsageSessionProtocol.self]
        let transport = URLSession(configuration: config)
        defer { MemoryUsageSessionProtocol.finishList(status: 499) }
        var connection = try XCTUnwrap(Connection.parse("https://memory-fixture.example.test"))
        connection.companionDeviceId = "fixture-device"
        connection = connection.forNewPairing()
        let client = CompanionClient(connection: connection, token: "local-fixture", session: transport)
        let fleet = try JSONDecoder().decode(Fleet.self, from: Data(MemoryUsageSessionProtocol.fleet.utf8))
        let session = Session(fixtureClient: client, fleet: fleet, fixtureToken: "local-fixture", streamingSession: transport)
        addTeardownBlock {
            await session.disconnectFixtureAndWait()
            transport.invalidateAndCancel()
        }
        XCTAssertFalse(session.hasActivePairedReadSession)
        let before = await session.botMemoryUsage(botID: "fixture-bot")
        XCTAssertNil(before)
        session.connect()
        for _ in 0..<200 {
            if session.hasActivePairedReadSession { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertTrue(session.hasActivePairedReadSession)
        let hidden = await session.botMemoryUsage(botID: "hidden-bot")
        let unknown = await session.botMemoryUsage(botID: "absent-bot")
        XCTAssertNil(hidden)
        XCTAssertNil(unknown)
        XCTAssertFalse(MemoryUsageSessionProtocol.hasPendingList)
        let epoch = session.pairedReadStreamEpoch
        let read = Task { await session.botMemoryUsage(botID: "fixture-bot") }
        for _ in 0..<200 {
            if MemoryUsageSessionProtocol.hasPendingList { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        guard MemoryUsageSessionProtocol.hasPendingList else { read.cancel(); XCTFail("No GET started"); return }
        switch action {
        case .disconnect:
            session.disconnect()
            MemoryUsageSessionProtocol.finishList(status: 200)
        case .replace:
            var next = try XCTUnwrap(Connection.parse("https://memory-other.example.test"))
            next.companionDeviceId = "other-device"
            let replacement = CompanionClient(connection: next.forNewPairing(), token: "other-fixture", session: transport)
            session.replaceFixtureClient(replacement)
            MemoryUsageSessionProtocol.finishList(status: 401)
        case .revoke:
            MemoryUsageSessionProtocol.finishList(status: 401)
        }
        let result = await read.value
        XCTAssertNil(result)
        XCTAssertFalse(session.hasActivePairedReadSession)
        XCTAssertEqual(session.pairedReadStreamEpoch, epoch)
        if action == .replace {
            XCTAssertEqual(session.connection?.host, "memory-other.example.test")
            XCTAssertEqual(session.status, .live)
        } else if action == .revoke {
            XCTAssertEqual(session.status, .unauthorized)
        }
        await session.disconnectFixtureAndWait()
    }
}
#endif
