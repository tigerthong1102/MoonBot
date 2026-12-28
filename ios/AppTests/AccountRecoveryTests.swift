import Combine
import Foundation
import os
import XCTest
import CompanionCore
@testable import StartupBot

#if DEBUG && targetEnvironment(simulator)
private final class BufferedAccountProtocol: URLProtocol {
    private static let loaded = OSAllocatedUnfairLock(initialState: Set<String>())
    static let pendingInstances = OSAllocatedUnfairLock(initialState: [String: Bool]())

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {
        guard let url = request.url, url.path == "/api/instances", let host = url.host,
              host.hasPrefix("pending-") else { return }
        Self.pendingInstances.withLock { $0[host] = false }
    }

    override func startLoading() {
        let url = request.url!
        let stream = url.path == "/api/events"
        let rejected = url.path == "/api/bots" && url.host == "expired.example.test"
        let host = url.host ?? ""
        if url.path == "/api/instances", host.hasPrefix("pending-") {
            Self.pendingInstances.withLock { $0[host] = true }
            return
        }
        let retry = stream && url.query?.contains("since=") == true
        let lostRead = url.path == "/api/bots" && host.hasPrefix("outage-") &&
            !Self.loaded.withLock { $0.insert(host).inserted }
        let expired = rejected || (retry && host.hasPrefix("revoked-"))
        let failed = lostRead || (retry && (host.hasPrefix("outage-") || host.hasPrefix("reads-")))
        let code = expired ? 401 : (failed ? 503 : 200)
        let response = HTTPURLResponse(url: url, statusCode: code, httpVersion: nil,
            headerFields: ["Content-Type": stream ? "text/event-stream" : "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        if code != 200 {
            client?.urlProtocolDidFinishLoading(self)
            return
        }
        if stream {
            if ["cycle-", "outage-", "reads-", "revoked-"].contains(where: { host.hasPrefix($0) }) {
                let hello = #"data: {"kind":"hello","cursor":"abc12345:0","resumed":false}"# + "\n\n"
                client?.urlProtocol(self, didLoad: Data(hello.utf8))
                if !retry { client?.urlProtocolDidFinishLoading(self) }
            }
            return
        }
        let body: String
        switch url.path {
        case "/.well-known/openmausbot/environment":
            let prefix = url.host == "paired.example.test" ? "" : "startupbot-mobile:"
            body = #"{"environmentId":"\#(prefix)https://\#(url.host!)","label":"Fixture"}"#
        case "/api/bots":
            body = """
            {"bots":[{"id":"bot","threadId":"thread","name":"Fixture","title":"","description":"",
            "notifications":true,"color":"blue","unread":false,"createdAt":1,
            "modelSelection":{"instanceId":"fake","model":"fake"}}],"groups":[]}
            """
        case "/api/instances": body = #"{"instances":[]}"#
        default: XCTFail("Unexpected account request"); body = "{}"
        }
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}

@MainActor
final class AccountRecoveryTests: XCTestCase {
    func testDisconnectCancelsPendingInstanceReadBeforeTransportCloses() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [BufferedAccountProtocol.self]
        let transport = URLSession(configuration: config)
        let host = "pending-\(UUID().uuidString.lowercased()).example.test"
        let origin = "https://\(host)"
        var connection = try XCTUnwrap(Connection.parse(origin))
        connection.id = UUID().uuidString
        connection.serverEnvironmentId = "startupbot-mobile:" + origin
        let client = CompanionClient(connection: connection, token: "sb_mobile_fixture", session: transport)
        let session = Session(fixtureClient: client, streamingSession: transport)
        addTeardownBlock {
            await session.disconnectFixtureAndWait()
            transport.invalidateAndCancel()
            BufferedAccountProtocol.pendingInstances.withLock { $0[host] = nil }
        }
        func pending() -> Bool? { BufferedAccountProtocol.pendingInstances.withLock { $0[host] } }
        session.connect()
        for _ in 0..<160 where pending() == nil { try await Task.sleep(for: .milliseconds(50)) }
        XCTAssertEqual(pending(), true)
        session.disconnect()
        for _ in 0..<40 where pending() == true { try await Task.sleep(for: .milliseconds(50)) }
        XCTAssertEqual(pending(), false)
    }

    func testAccountSharingIsBoundToOneApprovedLogin() throws {
        let id = UUID().uuidString
        defer { AccountSharingPreference.forget(id) }
        func make(_ token: String, host: String = "account") throws -> Session {
            let origin = "https://\(host).example.test"
            var connection = try XCTUnwrap(Connection.parse(origin))
            connection.id = id
            connection.serverEnvironmentId = "startupbot-mobile:" + origin
            return Session(fixtureClient: CompanionClient(connection: connection, token: token), fixtureToken: token)
        }
        let first = try make("sb_mobile_first")
        XCTAssertFalse(first.allowsAI)
        XCTAssertThrowsError(try first.requirePlanPermission(requiresAI: true))
        XCTAssertNoThrow(try first.requirePlanPermission(requiresAI: false))
        first.allowAI(true, for: first.clientRevision)
        XCTAssertNoThrow(try first.requirePlanPermission(requiresAI: true))
        let destination = try XCTUnwrap(first.connection)
        XCTAssertTrue(AccountSharingPreference.permitsShare(to: destination, session: "sb_mobile_first"))
        XCTAssertFalse(AccountSharingPreference.permitsShare(to: destination, session: "sb_mobile_next"))
        XCTAssertTrue(try make("sb_mobile_first").allowsAI)
        XCTAssertFalse(try make("sb_mobile_first", host: "other").allowsAI)
        let next = try make("sb_mobile_next")
        next.allowAI(true, for: first.clientRevision)
        XCTAssertFalse(next.allowsAI)
        first.allowAI(false, for: first.clientRevision)
        XCTAssertFalse(AccountSharingPreference.permitsShare(to: destination, session: "sb_mobile_first"))
        XCTAssertFalse(try make("sb_mobile_first").allowsAI)
        first.allowAI(true, for: first.clientRevision)
        AccountSharingPreference.forget(id)
        XCTAssertFalse(try make("sb_mobile_first").allowsAI)
    }

    func testAccountStreamEndUsesAccountAvailabilityAndStillHonorsRevocation() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [BufferedAccountProtocol.self]
        let transport = URLSession(configuration: config)
        func account(_ scenario: String) throws -> Session {
            let origin = "https://\(scenario)-\(UUID().uuidString.lowercased()).example.test"
            var connection = try XCTUnwrap(Connection.parse(origin))
            connection.serverEnvironmentId = "startupbot-mobile:" + origin
            connection.id = UUID().uuidString
            return Session(fixtureClient: CompanionClient(connection: connection, token: "sb_mobile_fixture",
                                                           session: transport), streamingSession: transport)
        }
        let cycle = try account("cycle")
        let reads = try account("reads")
        let outage = try account("outage")
        let revoked = try account("revoked")
        let sessions = [cycle, reads, outage, revoked]
        var traces = Array(repeating: [Session.Status](), count: sessions.count)
        let observers = sessions.enumerated().map { index, session in
            session.$status.dropFirst().sink { traces[index].append($0) }
        }
        defer { observers.forEach { $0.cancel() } }
        addTeardownBlock {
            for session in sessions { await session.disconnectFixtureAndWait() }
            transport.invalidateAndCancel()
        }
        // URLSession's first load on a cold Intel simulator can outlast the connection deadline.
        let url = try XCTUnwrap(URL(string: "https://warmup.example.test/api/instances"))
        let (_, response) = try await transport.data(from: url)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        revoked.allowAI(true, for: revoked.clientRevision)
        sessions.forEach { $0.connect() }
        func allAccountsConnected() -> Bool { traces.allSatisfy { $0.contains(.live) } }
        for _ in 0..<200 {
            if allAccountsConnected() { break }
            try await Task.sleep(for: .milliseconds(75))
        }
        guard allAccountsConnected() else { return XCTFail("Each account must connect before recovery is tested") }
        for _ in 0..<200 {
            if case .offline = outage.status, revoked.status == .unauthorized,
               traces.prefix(2).allSatisfy({ $0.filter { $0 == .live }.count >= 2 }) { break }
            try await Task.sleep(for: .milliseconds(75))
        }
        for trace in traces.prefix(2) {
            let established = trace.drop(while: { $0 != .live })
            XCTAssertGreaterThanOrEqual(established.count, 2)
            XCTAssertTrue(established.allSatisfy { $0 == .live }, "A usable account must not flash offline or connecting")
        }
        XCTAssertEqual(reads.state.bots.map(\.name), ["Fixture"])
        guard case .offline = outage.status else { return XCTFail("A sustained outage needs a warning") }
        XCTAssertEqual(revoked.status, .unauthorized)
        XCTAssertFalse(revoked.allowsAI)
        XCTAssertFalse(traces[3].contains { if case .offline = $0 { return true }; return false })
    }

    func testBufferedGreetingDoesNotBlockAccountOrUnlockPairedWorkspaces() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [BufferedAccountProtocol.self]
        let transport = URLSession(configuration: config)
        func make(_ name: String) throws -> Session {
            let origin = "https://\(name).example.test"
            var connection = try XCTUnwrap(Connection.parse(origin))
            connection.id = UUID().uuidString
            connection.serverEnvironmentId = name == "paired" ? origin : "startupbot-mobile:" + origin
            let client = CompanionClient(connection: connection, token: name == "paired" ? "paired-fixture" : "sb_mobile_fixture", session: transport)
            return Session(fixtureClient: client, streamingSession: transport)
        }
        let live = try make("active")
        let revoked = try make("expired")
        let paired = try make("paired")
        let disconnected = try make("stopped")
        let sessions = [live, revoked, paired, disconnected]
        addTeardownBlock {
            for session in sessions { await session.disconnectFixtureAndWait() }
            transport.invalidateAndCancel()
        }
        revoked.allowAI(true, for: revoked.clientRevision)
        XCTAssertTrue(revoked.allowsAI)
        for session in sessions { session.connect() }
        try await Task.sleep(for: .milliseconds(250))
        disconnected.disconnect()
        for _ in 0..<100 where live.state.bots.isEmpty || revoked.status != .unauthorized {
            try await Task.sleep(for: .milliseconds(75))
        }
        XCTAssertEqual(live.status, .live)
        XCTAssertEqual(live.state.bots.map(\.name), ["Fixture"])
        XCTAssertNil(live.state.cursor)
        XCTAssertEqual(revoked.status, .unauthorized)
        XCTAssertFalse(revoked.allowsAI)
        XCTAssertTrue(revoked.state.bots.isEmpty)
        XCTAssertEqual(paired.status, .connecting)
        XCTAssertTrue(paired.state.bots.isEmpty)
        XCTAssertTrue(disconnected.state.bots.isEmpty)
    }
}
#endif
