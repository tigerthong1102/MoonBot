import CompanionCore
import Foundation
import XCTest
@testable import StartupBot

#if DEBUG && targetEnvironment(simulator)
private final class DashboardSessionProtocol: URLProtocol, @unchecked Sendable {
    static let fleet = #"{"bots":[],"groups":[]}"#
    private static let lock = NSLock()
    private static var held: DashboardSessionProtocol?
    private static var stream: DashboardSessionProtocol?
    private static var counts = (events: 0, saved: 0, published: 0)

    static func resetFixture() {
        lock.lock(); defer { lock.unlock() }
        held = nil
        stream = nil
        counts = (0, 0, 0)
    }

    static var requests: (events: Int, saved: Int, published: Int) {
        lock.lock(); defer { lock.unlock() }
        return counts
    }

    static var hasOpenStream: Bool {
        lock.lock(); defer { lock.unlock() }
        return stream != nil
    }

    // If cancellation has not yet reached URLProtocol, offer a real late greeting on the
    // old connection. If it already has, the old transport was stopped before any new hello.
    static func offerBufferedGreeting() {
        lock.lock()
        let pending = stream
        lock.unlock()
        guard let pending else { return }
        let hello = #"data: {"kind":"hello","cursor":"abc12345:1","resumed":true}"# + "\n\n"
        pending.client?.urlProtocol(pending, didLoad: Data(hello.utf8))
    }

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
    override func stopLoading() {
        Self.lock.lock(); defer { Self.lock.unlock() }
        if Self.stream === self { Self.stream = nil }
        if Self.held === self { Self.held = nil }
    }

    override func startLoading() {
        guard let url = request.url, ["apps-fixture.example.test", "apps-other.example.test"].contains(url.host ?? "") else {
            XCTFail("Unexpected host in offline dashboard fixture")
            client?.urlProtocol(self, didFailWithError: URLError(.unsupportedURL))
            return
        }
        switch url.path {
        case "/api/events":
            Self.lock.lock()
            Self.stream = self
            Self.counts.events += 1
            Self.lock.unlock()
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
            Self.counts.saved += 1
            Self.lock.unlock()
        case "/api/published-apps":
            Self.lock.lock()
            Self.counts.published += 1
            Self.lock.unlock()
            reply(200, body: #"{"apps":[]}"#)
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

    func testCurrentUnauthorizedStopsOldGreetingUntilExplicitReconnect() async throws {
        DashboardSessionProtocol.resetFixture()
        let (session, transport, connection) = try makeFixture()
        defer { DashboardSessionProtocol.finishList(status: 499); transport.invalidateAndCancel() }
        addTeardownBlock { await session.disconnectFixtureAndWait() }
        session.connect()
        try await waitUntil("authenticate paired session") { session.hasActivePairedReadSession }
        let revision = session.clientRevision
        let epoch = session.pairedReadStreamEpoch
        let read = Task { await session.dashboardSavedApps(connectionID: connection.id, revision: revision, streamEpoch: epoch) }
        try await waitUntil("start current dashboard GET") { DashboardSessionProtocol.hasPendingList }
        DashboardSessionProtocol.finishList(status: 401)
        let result = await read.value
        XCTAssertNil(result)
        XCTAssertEqual(session.status, .unauthorized)
        XCTAssertFalse(session.pairedReadStreamLive)
        // This is the old URLProtocol event connection, never a synthetic direct state mutation.
        DashboardSessionProtocol.offerBufferedGreeting()
        try await waitUntil("cancel revoked transport") { !DashboardSessionProtocol.hasOpenStream }
        XCTAssertEqual(session.pairedReadStreamEpoch, epoch)
        XCTAssertEqual(session.status, .unauthorized)
        XCTAssertFalse(session.hasActivePairedReadSession)
        XCTAssertEqual(DashboardSessionProtocol.requests.events, 1, "no implicit reconnect")
        let stale = await session.dashboardSavedApps(connectionID: connection.id, revision: revision, streamEpoch: epoch)
        XCTAssertNil(stale)
        XCTAssertEqual(DashboardSessionProtocol.requests.saved, 1)

        session.connect()
        try await waitUntil("authenticate explicit new greeting") {
            session.hasActivePairedReadSession && session.pairedReadStreamEpoch == epoch + 1
        }
        XCTAssertEqual(session.clientRevision, revision, "a scope-only revocation does not delete/replace credentials")
        XCTAssertEqual(DashboardSessionProtocol.requests.events, 2)
        XCTAssertFalse(session.isCurrentPairedReadScope(connectionID: connection.id, revision: revision, streamEpoch: epoch))
        let fresh = Task { await session.dashboardSavedApps(connectionID: connection.id, revision: revision, streamEpoch: epoch + 1) }
        try await waitUntil("start fresh dashboard GET") { DashboardSessionProtocol.hasPendingList }
        DashboardSessionProtocol.finishList(status: 200)
        let accepted = await fresh.value
        XCTAssertEqual(accepted?.apps.first?.name, "Late saved app")
        await session.disconnectFixtureAndWait()
    }

    func testOldSameClientUnauthorizedAndDeferredUiKeyCannotCrossFreshGreeting() async throws {
        DashboardSessionProtocol.resetFixture()
        let (session, transport, connection) = try makeFixture()
        defer { DashboardSessionProtocol.finishList(status: 499); transport.invalidateAndCancel() }
        addTeardownBlock { await session.disconnectFixtureAndWait() }
        session.connect()
        try await waitUntil("authenticate first greeting") { session.hasActivePairedReadSession }
        let revision = session.clientRevision
        let epoch = session.pairedReadStreamEpoch
        let old = Task { await session.dashboardSavedApps(connectionID: connection.id, revision: revision, streamEpoch: epoch) }
        try await waitUntil("start held old GET") { DashboardSessionProtocol.hasPendingList }
        // Same client/address and authenticating a new stream, not a different account fixture.
        session.disconnect()
        XCTAssertFalse(session.pairedReadStreamLive)
        session.connect()
        try await waitUntil("authenticate fresh same-client greeting") {
            session.hasActivePairedReadSession && session.pairedReadStreamEpoch == epoch + 1
        }
        XCTAssertEqual(session.clientRevision, revision)
        XCTAssertEqual(DashboardSessionProtocol.requests.events, 2)
        let oldUiSaved = await session.dashboardSavedApps(connectionID: connection.id, revision: revision, streamEpoch: epoch)
        let oldUiPublished = await session.dashboardPublishedSites(connectionID: connection.id, revision: revision, streamEpoch: epoch)
        let wrongAccount = await session.dashboardSavedApps(connectionID: "other-account", revision: revision, streamEpoch: epoch + 1)
        let wrongRevision = await session.dashboardPublishedSites(connectionID: connection.id, revision: UUID(), streamEpoch: epoch + 1)
        XCTAssertNil(oldUiSaved)
        XCTAssertNil(oldUiPublished)
        XCTAssertNil(wrongAccount)
        XCTAssertNil(wrongRevision)
        XCTAssertEqual(DashboardSessionProtocol.requests.saved, 1, "stale rendered scope causes zero new GETs")
        XCTAssertEqual(DashboardSessionProtocol.requests.published, 0)

        DashboardSessionProtocol.finishList(status: 401)
        let refused = await old.value
        XCTAssertNil(refused)
        XCTAssertTrue(session.isCurrentPairedReadScope(connectionID: connection.id, revision: revision, streamEpoch: epoch + 1))
        XCTAssertEqual(session.status, .live, "an old 401 cannot revoke a new greeting")
        let fresh = await session.dashboardPublishedSites(connectionID: connection.id, revision: revision, streamEpoch: epoch + 1)
        XCTAssertEqual(fresh?.apps.count, 0)
        XCTAssertEqual(DashboardSessionProtocol.requests.published, 1)
        await session.disconnectFixtureAndWait()
    }

    private func makeFixture() throws -> (Session, URLSession, Connection) {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DashboardSessionProtocol.self]
        let transport = URLSession(configuration: config)
        var connection = try XCTUnwrap(Connection.parse("https://apps-fixture.example.test"))
        connection.companionDeviceId = "fixture-device"
        connection = connection.forNewPairing()
        let client = CompanionClient(connection: connection, token: "local-fixture", session: transport)
        let fleet = try JSONDecoder().decode(Fleet.self, from: Data(DashboardSessionProtocol.fleet.utf8))
        return (Session(fixtureClient: client, fleet: fleet, fixtureToken: "local-fixture", streamingSession: transport), transport, connection)
    }

    private func waitUntil(_ condition: String, _ ready: () -> Bool) async throws {
        for _ in 0..<200 {
            if ready() { return }
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTFail("Timed out attempting to \(condition)")
        throw URLError(.timedOut)
    }

    private enum Action: Equatable { case disconnect, replace, revoke }

    private func exercise(_ action: Action) async throws {
        DashboardSessionProtocol.resetFixture()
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
