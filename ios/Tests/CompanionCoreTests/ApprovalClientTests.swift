// Modified for StartupBot; original copyright and license retained.
import Foundation
import XCTest
@testable import CompanionCore

private final class ApprovalRequestStub: URLProtocol {
    static var capturedRequest: URLRequest?
    static var capturedBody: Data?
    static var responseBody = Data()

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.capturedRequest = request
        Self.capturedBody = Self.readBody(from: request)
        let response = HTTPURLResponse(
            url: request.url!,
            statusCode: 200,
            httpVersion: "HTTP/1.1",
            headerFields: ["Content-Type": "application/json"]
        )!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Self.responseBody)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}

    private static func readBody(from request: URLRequest) -> Data? {
        if let body = request.httpBody { return body }
        guard let stream = request.httpBodyStream else { return nil }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 1_024)
        while stream.hasBytesAvailable {
            let count = stream.read(&buffer, maxLength: buffer.count)
            guard count >= 0 else { return nil }
            if count == 0 { break }
            data.append(buffer, count: count)
        }
        return data
    }
}

final class ApprovalClientTests: XCTestCase {
    private var session: URLSession!
    private var client: CompanionClient!

    override func setUp() {
        super.setUp()
        ApprovalRequestStub.capturedRequest = nil
        ApprovalRequestStub.capturedBody = nil
        ApprovalRequestStub.responseBody = Data()
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [ApprovalRequestStub.self]
        session = URLSession(configuration: configuration)
        client = CompanionClient(
            connection: Connection(name: "Test", host: "127.0.0.1", port: 8810),
            token: "paired-token",
            session: session
        )
    }

    func testAccountUsageRequiresOwnerUnitsAndCompleteAmounts() async throws {
        let body = #"{"account":"alice","unit":"microUSD","available":-1,"expires":null,"byokTodayUTC":{"settled":0,"pending":1234567}}"#
        ApprovalRequestStub.responseBody = Data(body.utf8)
        let result = try await client.accountUsage("alice")
        XCTAssertEqual(result.available, -1)
        XCTAssertNil(result.expires)
        XCTAssertEqual(result.byokTodayUTC.pending, 1234567)
        XCTAssertEqual(ApprovalRequestStub.capturedRequest?.httpMethod, "GET")
        XCTAssertEqual(ApprovalRequestStub.capturedRequest?.url?.path, "/api/account-usage")
        XCTAssertEqual(ApprovalRequestStub.capturedRequest?.value(forHTTPHeaderField: "Authorization"), "Bearer paired-token")
        XCTAssertNil(result.byokPendingBeforeTodayUTC)
        func withPrior(_ value: String) -> Data {
            Data((body.dropLast() + #","byokPendingBeforeTodayUTC":"# + value + "}").utf8)
        }
        for amount: Int64 in [0, 1, .max] {
            ApprovalRequestStub.responseBody = withPrior(String(amount))
            let usage = try await client.accountUsage("alice")
            XCTAssertEqual(usage.byokPendingBeforeTodayUTC, amount)
        }
        for value in ["null", "-1", "1.5", "9223372036854775808", #""1""#] {
            ApprovalRequestStub.responseBody = withPrior(value)
            do {
                _ = try await client.accountUsage("alice")
                XCTFail("Invalid earlier reservation accepted")
            } catch {}
        }
        for (key, replacement) in [("alice","bob"),("microUSD","USD"),("expires","missing"),("1234567","null"),("-1","0.5")] {
            ApprovalRequestStub.responseBody = Data(body.replacingOccurrences(of: key, with: replacement).utf8)
            do {
                _ = try await client.accountUsage("alice")
                XCTFail("Unexpected usage accepted for \(key)")
            } catch {}
        }
    }

    override func tearDown() {
        session?.invalidateAndCancel()
        session = nil
        client = nil
        super.tearDown()
    }

    func testSkillApprovalEchoesTheReviewedHash() async throws {
        let hash = "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789"

        try await client.respond(
            threadId: "thread-1",
            requestId: "request-1",
            behavior: "allow",
            reviewedSha256: hash
        )

        XCTAssertEqual(ApprovalRequestStub.capturedRequest?.url?.path, "/api/threads/thread-1/respond")
        let body = try XCTUnwrap(ApprovalRequestStub.capturedBody)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: String])
        XCTAssertEqual(object["reviewedSha256"], hash)
        XCTAssertEqual(object["behavior"], "allow")
    }

    func testDenialDoesNotNeedAReviewedHash() async throws {
        try await client.respond(threadId: "thread-1", requestId: "request-1", behavior: "deny")

        let body = try XCTUnwrap(ApprovalRequestStub.capturedBody)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: String])
        XCTAssertNil(object["reviewedSha256"])
        XCTAssertEqual(object["behavior"], "deny")
    }

    func testTransferSourceIsSeparateFromPreview() throws {
        let data = Data(#"{"title":"Draft","subtitle":"","options":["Choose"],"sourceMessageId":"a","transferSource":"שלום • Việt"}"#.utf8)
        let card = try JSONDecoder().decode(OptionCard.self, from: data)
        XCTAssertEqual(card.transferSource, "שלום • Việt")
        XCTAssertEqual(card.sourceMessageId, "a")
        XCTAssertEqual(card.subtitle, "")
    }

    func testMobileInterruptIncludesTheObservedTurn() async throws {
        let task = try JSONDecoder().decode(BotTask.self, from: Data(
            #"{"threadId":"task-a","title":"First","createdAt":0,"busy":true,"mobileTurnId":"turn-a"}"#.utf8
        ))
        try await client.interrupt(botId: "bot-1", threadId: task.threadId, turnId: task.mobileTurnId, language: "vi")
        XCTAssertEqual(ApprovalRequestStub.capturedRequest?.value(forHTTPHeaderField: "X-StartupBot-Transfer-Source"), "1")
        XCTAssertEqual(ApprovalRequestStub.capturedRequest?.value(forHTTPHeaderField: "Accept-Language"), "vi")
        let data = try XCTUnwrap(ApprovalRequestStub.capturedBody)
        XCTAssertEqual(try JSONDecoder().decode([String:String].self, from: data), ["threadId":"task-a","turnId":"turn-a"])
    }

    func testConversationActionsKeepTheCapturedThread() async throws {
        func assertTarget(_ path: String) throws {
            XCTAssertEqual(ApprovalRequestStub.capturedRequest?.url?.path, path)
            let data = try XCTUnwrap(ApprovalRequestStub.capturedBody)
            let body = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: String])
            XCTAssertEqual(body["threadId"], "thread-a")
        }
        try await client.send(text: "hello", toBot: "bot-1", threadId: "thread-a")
        try assertTarget("/api/bots/bot-1/messages")
        try await client.interrupt(botId: "bot-1", threadId: "thread-a")
        try assertTarget("/api/bots/bot-1/interrupt")
        try await client.markRead(botId: "bot-1", threadId: "thread-a")
        try assertTarget("/api/bots/bot-1/read")
        try await client.markRead(roomId: "channel-1", threadId: "thread-a")
        try assertTarget("/api/groups/channel-1/read")
        try await client.cancelQueued("queued-a", to: .bot(id: "bot-1", threadId: "thread-a"))
        try assertTarget("/api/bots/bot-1/queue/queued-a")
        XCTAssertEqual(ApprovalRequestStub.capturedRequest?.httpMethod, "DELETE")
        try await client.cancelQueued("queued-a", to: .room(id: "channel-1", threadId: "thread-a"))
        try assertTarget("/api/groups/channel-1/queue/queued-a")
        ApprovalRequestStub.responseBody = Data(#"{"ok":true}"#.utf8)
        let question = "Should we launch?\nInclude rollback options."
        XCTAssertEqual(RoomCouncilMode.off.message(question), question)
        XCTAssertEqual(RoomCouncilMode.independent.message(question), "/council " + question)
        _ = try await client.send(
            text: RoomCouncilMode.critique.message(question),
            to: .room(id: "channel-1", threadId: "thread-a"),
            sendId: "native_council_fixture"
        )
        try assertTarget("/api/groups/channel-1/messages")
        let sent = try XCTUnwrap(ApprovalRequestStub.capturedBody)
        XCTAssertEqual(try JSONDecoder().decode([String: String].self, from: sent)["text"], "/council --critique " + question)
        try await client.alwaysAllow(botId: "bot-1", key: "Bash:ls", threadId: "thread-a")
        try assertTarget("/api/bots/bot-1/always-allow")
        try await client.edit(botId: "bot-1", messageId: "message-a", text: "edit", threadId: "thread-a")
        try assertTarget("/api/bots/bot-1/messages/message-a/edit")
        ApprovalRequestStub.responseBody = Data(#"{"activeLeafId":"message-a"}"#.utf8)
        _ = try await client.setActiveBranch(botId: "bot-1", messageId: "message-a", threadId: "thread-a")
        try assertTarget("/api/bots/bot-1/active-branch")
    }
}
