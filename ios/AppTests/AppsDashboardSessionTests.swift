import CompanionCore
import Foundation
import XCTest
@testable import StartupBot

#if DEBUG && targetEnvironment(simulator)
private final class DashboardSessionProtocol: URLProtocol, @unchecked Sendable {
    static let fleet = #"{"bots":[],"groups":[]}"#
    private static let lock = NSLock()
    private static var held: DashboardSessionProtocol?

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
        pending.reply(status, body: #"{"apps":[{"id":"fixture","name":"Late saved app","bot":null,"manifest":{}}]}"#)
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        guard let url = request.url, ["apps-fixture.example.test", "apps-other.example.test"].contains(url.host ?? "") else {
            XCTFail("Unexpected host in offline dashboard fixture")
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
        case "/api/local-apps":
            Self.lock.lock()
            Self.held = self
            Self.lock.unlock()
        default:
            XCTFail("Unexpected dashboard fixture path")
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
final class AppsDashboardSessionTests: XCTestCase {
    func testLateListCannotReturnAfterDisconnect() async throws {
        try await exercise(.disconnect)
    }

    func testOldUnauthorizedReplyCannotRevokeReplacementConnection() async throws {
        try await exercise(.replace)
    }

    func testCurrentUnauthorizedReplyMakesDashboardUnavailable() async throws {
        try await exercise(.revoke)
    }

    private enum Action: Equatable { case disconnect, replace, revoke }

    private func exercise(_ action: Action) async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DashboardSessionProtocol.self]
        let transport = URLSession(configuration: config)
        defer { DashboardSessionProtocol.finishList(status: 499); transport.invalidateAndCancel() }
        var connection = try XCTUnwrap(Connection.parse("https://apps-fixture.example.test"))
        connection.companionDeviceId = "fixture-device"
        connection = connection.forNewPairing()
        let client = CompanionClient(connection: connection, token: "local-fixture", session: transport)
        let fleet = try JSONDecoder().decode(Fleet.self, from: Data(DashboardSessionProtocol.fleet.utf8))
        let session = Session(fixtureClient: client, fleet: fleet, fixtureToken: "local-fixture", streamingSession: transport)
        addTeardownBlock { await session.disconnectFixtureAndWait() }
        XCTAssertFalse(session.hasActivePairedReadSession)
        let before = await session.dashboardSavedApps()
        XCTAssertNil(before)
        session.connect()
        for _ in 0..<200 {
            if session.hasActivePairedReadSession { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertTrue(session.hasActivePairedReadSession)
        let epoch = session.pairedReadStreamEpoch
        let read = Task { await session.dashboardSavedApps() }
        for _ in 0..<200 {
            if DashboardSessionProtocol.hasPendingList { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        guard DashboardSessionProtocol.hasPendingList else { read.cancel(); XCTFail("No GET started"); return }
        switch action {
        case .disconnect:
            session.disconnect()
            DashboardSessionProtocol.finishList(status: 200)
        case .replace:
            var next = try XCTUnwrap(Connection.parse("https://apps-other.example.test"))
            next.companionDeviceId = "other-device"
            let replacement = CompanionClient(connection: next.forNewPairing(), token: "other-fixture", session: transport)
            session.replaceFixtureClient(replacement)
            DashboardSessionProtocol.finishList(status: 401)
        case .revoke:
            DashboardSessionProtocol.finishList(status: 401)
        }
        let result = await read.value
        XCTAssertNil(result)
        XCTAssertFalse(session.hasActivePairedReadSession)
        XCTAssertEqual(session.pairedReadStreamEpoch, epoch)
        if action == .replace {
            XCTAssertEqual(session.connection?.host, "apps-other.example.test")
            XCTAssertEqual(session.status, .live)
        } else if action == .revoke {
            XCTAssertEqual(session.status, .unauthorized)
        }
        await session.disconnectFixtureAndWait()
    }
}
#endif
