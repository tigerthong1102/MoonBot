import Foundation
import XCTest
import CompanionCore
@testable import StartupBot

#if DEBUG && targetEnvironment(simulator)
private final class BufferedAccountProtocol: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        let url = request.url!
        let stream = url.path == "/api/events"
        let rejected = url.path == "/api/bots" && url.host == "expired.example.test"
        let response = HTTPURLResponse(url: url, statusCode: rejected ? 401 : 200, httpVersion: nil,
            headerFields: ["Content-Type": stream ? "text/event-stream" : "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        if stream { return }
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
        first.allowAI(true, for: first.clientRevision)
        XCTAssertTrue(try make("sb_mobile_first").allowsAI)
        XCTAssertFalse(try make("sb_mobile_first", host: "other").allowsAI)
        let next = try make("sb_mobile_next")
        next.allowAI(true, for: first.clientRevision)
        XCTAssertFalse(next.allowsAI)
        first.allowAI(false, for: first.clientRevision)
        XCTAssertFalse(try make("sb_mobile_first").allowsAI)
        first.allowAI(true, for: first.clientRevision)
        AccountSharingPreference.forget(id)
        XCTAssertFalse(try make("sb_mobile_first").allowsAI)
    }

    func testBufferedGreetingDoesNotBlockAccountOrUnlockPairedWorkspaces() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [BufferedAccountProtocol.self]
        let transport = URLSession(configuration: config)
        defer { transport.invalidateAndCancel() }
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
        defer { sessions.forEach { $0.disconnect() } }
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
