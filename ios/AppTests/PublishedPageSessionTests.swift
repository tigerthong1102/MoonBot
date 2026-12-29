import CompanionCore
import Foundation
import XCTest
@testable import StartupBot

#if DEBUG && targetEnvironment(simulator)
private final class PairedReceiptProtocol: URLProtocol, @unchecked Sendable {
    static let url = "https://abcdefghijklmnopqrstuvwx12.mausbot.page/"
    static let fleet = #"{"bots":[{"id":"bot","threadId":"thread","name":"Fixture","title":"","description":"","notifications":false,"color":"blue","unread":false,"createdAt":1,"modelSelection":{"instanceId":"fixture","model":"fixture"},"messages":[{"id":"receipt","kind":"text","role":"bot","at":1,"text":"raw fallback","publishedPage":{"state":"live","title":"Ready","pageId":"abcdefghijklmnopqrstuvwx12","url":"https://abcdefghijklmnopqrstuvwx12.mausbot.page/"}}]}],"groups":[]}"#
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        guard let url = request.url, url.host == "receipt-fixture.example.test" else {
            XCTFail("Unexpected host in offline receipt fixture")
            client?.urlProtocol(self, didFailWithError: URLError(.unsupportedURL))
            return
        }
        let stream = url.path == "/api/events"
        let status = url.path == "/api/companion/endpoints" ? 404 : 200
        let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: ["Content-Type": stream ? "text/event-stream" : "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        let body: String
        switch url.path {
        case "/api/events": body = #"data: {"kind":"hello","cursor":"abc12345:0","resumed":false}"# + "\n\n"
        case "/api/bots": body = Self.fleet
        case "/api/companion/endpoints": body = #"{"error":"No endpoint discovery in this fixture"}"#
        case "/api/instances": body = #"{"instances":[]}"#
        case "/.well-known/openmausbot/environment": body = #"{"environmentId":"paired-fixture","label":"Fixture"}"#
        default: XCTFail("Unexpected fixture path"); body = "{}"
        }
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        if !stream { client?.urlProtocolDidFinishLoading(self) }
    }
}

@MainActor final class PublishedPageSessionTests: XCTestCase {
    func testCachedPairingAndStaleRevisionCannotOpenAfterDisconnect() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [PairedReceiptProtocol.self]
        let transport = URLSession(configuration: config)
        let connection = try XCTUnwrap(Connection.parse("https://receipt-fixture.example.test"))
        let fleet = try JSONDecoder().decode(Fleet.self, from: Data(PairedReceiptProtocol.fleet.utf8))
        let client = CompanionClient(connection: connection, token: "local-fixture", session: transport)
        let session = Session(fixtureClient: client, fleet: fleet, fixtureToken: "local-fixture", streamingSession: transport)
        let receipt = try XCTUnwrap(session.state.messages["thread"]?.first?.publishedPage)
        let revision = session.clientRevision
        let resolve = { (epoch: UInt64) in session.livePublishedPageURL(receipt, threadID: "thread", messageID: "receipt", connectionID: connection.id, revision: revision, streamEpoch: epoch) }
        XCTAssertNil(resolve(session.pairedReadStreamEpoch), "A saved connection and cached receipt are not an active stream")
        session.connect()
        for _ in 0..<200 {
            if resolve(session.pairedReadStreamEpoch) != nil { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        let streamEpoch = session.pairedReadStreamEpoch
        XCTAssertEqual(resolve(streamEpoch)?.absoluteString, PairedReceiptProtocol.url)
        XCTAssertNil(resolve(streamEpoch &- 1), "The previous handshake cannot authorize the same row")
        XCTAssertNil(session.livePublishedPageURL(receipt, threadID: "another-thread", messageID: "receipt", connectionID: connection.id, revision: revision, streamEpoch: streamEpoch))
        await session.disconnectFixtureAndWait()
        XCTAssertNotNil(session.connection)
        XCTAssertNil(resolve(streamEpoch), "Recheck at tap time even if the rendered row still has the old URL")
        session.replaceFixtureClient(client)
        XCTAssertNil(resolve(streamEpoch), "A reconnected runtime must never revive a stale closure")
        transport.invalidateAndCancel()
    }
}
#endif
