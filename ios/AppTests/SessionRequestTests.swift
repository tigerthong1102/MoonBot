import Foundation
import XCTest
import CompanionCore
@testable import StartupBot

// Session(fixtureClient:) exists only in debug simulator builds.
#if DEBUG && targetEnvironment(simulator)
final class DeferredResponseProtocol: URLProtocol {
    private static let lock = NSLock()
    private static var active: DeferredResponseProtocol?
    static var started: (() -> Void)?
    private static var capturedRequests: [URLRequest] = []

    static func resetRequests() {
        lock.lock(); defer { lock.unlock() }
        capturedRequests = []
    }

    static func requests() -> [URLRequest] {
        lock.lock(); defer { lock.unlock() }
        return capturedRequests
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.lock.lock()
        Self.active = self
        Self.capturedRequests.append(request)
        let notify = Self.started
        Self.lock.unlock()
        notify?()
    }

    static func readBody(from request: URLRequest) -> Data? {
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

    override func stopLoading() {}

    static func loseConnection() throws {
        lock.lock()
        let captured = active
        active = nil
        lock.unlock()
        let pending = try XCTUnwrap(captured)
        pending.client?.urlProtocol(pending, didFailWithError: URLError(.networkConnectionLost))
    }

    static func finish(status: Int, body: String) throws {
        lock.lock()
        let captured = active
        active = nil
        lock.unlock()
        let pending = try XCTUnwrap(captured)
        let response = try XCTUnwrap(HTTPURLResponse(url: pending.request.url!, statusCode: status, httpVersion: nil, headerFields: ["content-type": "application/json"]))
        pending.client?.urlProtocol(pending, didReceive: response, cacheStoragePolicy: .notAllowed)
        pending.client?.urlProtocol(pending, didLoad: Data(body.utf8))
        pending.client?.urlProtocolDidFinishLoading(pending)
    }
}

private final class ReconnectAdminProtocol: URLProtocol {
    private static let lock=NSLock()
    private static var requests=0
    private static var delayed: ReconnectAdminProtocol?
    static func reset() { lock.lock();requests=0;delayed=nil;lock.unlock() }
    static func writes() -> Int { lock.lock();defer { lock.unlock() };return requests }
    static func releaseOld() -> Bool {
        lock.lock();let old=delayed;delayed=nil;lock.unlock()
        guard let old else { return false }
        old.respond(200,#"{"url":"https://fixture.invalid/old-authorization"}"#);return true
    }
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        guard let url=request.url,url.host=="127.0.0.1" else {
            client?.urlProtocol(self,didFailWithError:URLError(.unsupportedURL));return
        }
        if request.httpMethod=="GET",url.path=="/api/events" {
            let response=HTTPURLResponse(url:url,statusCode:200,httpVersion:"HTTP/1.1",headerFields:["Content-Type":"text/event-stream"])!
            client?.urlProtocol(self,didReceive:response,cacheStoragePolicy:.notAllowed)
            let hello = #"data: {"kind":"hello","cursor":"abc12345:0","resumed":true}"# + "\n\n"
            client?.urlProtocol(self,didLoad:Data(hello.utf8))
            return
        }
        if request.httpMethod=="POST",url.path=="/api/connectors/fixture/authorize" {
            Self.lock.lock();Self.requests += 1
            if Self.requests==1 { Self.delayed=self;Self.lock.unlock();return }
            Self.lock.unlock();respond(200,#"{"url":"https://fixture.invalid/new-authorization"}"#);return
        }
        respond(404,#"{"error":"fixture_not_found"}"#)
    }
    private func respond(_ status:Int,_ body:String) {
        let response=HTTPURLResponse(url:request.url!,statusCode:status,httpVersion:"HTTP/1.1",headerFields:["Content-Type":"application/json"])!
        client?.urlProtocol(self,didReceive:response,cacheStoragePolicy:.notAllowed)
        client?.urlProtocol(self,didLoad:Data(body.utf8));client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

final class SessionRequestTests: XCTestCase {
    @MainActor
    func testOversizedMobileMessagesKeepDraftAndCapacityUntilValidSend() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DeferredResponseProtocol.self]
        let transport = URLSession(configuration: config)
        defer { transport.invalidateAndCancel(); DeferredResponseProtocol.started = nil }
        let origin = "https://mobile.example.invalid"
        var connection = try XCTUnwrap(Connection.parse(origin))
        connection.id = UUID().uuidString
        connection.serverEnvironmentId = "startupbot-mobile:" + origin
        defer { LocalChatDrafts.forget(connection.id) }
        let client = CompanionClient(connection: connection, token: "sb_mobile_fixture", session: transport)
        let session = Session(fixtureClient: client, fixtureToken: "sb_mobile_fixture")
        session.allowAI(true, for: session.clientRevision)
        let store = try XCTUnwrap(session.localDrafts)
        try store.setEnabled(true)
        let scope = try JSONDecoder().decode(CompanionClient.DraftScope.self, from: Data("""
        {"account":"alice","historyGeneration":1,"threadInstance":"\(UUID().uuidString)"}
        """.utf8))
        let target = try bot()
        let limit = String(repeating: "🙂", count: 2048)
        try store.save("keep", thread: "thread", scope: scope)
        DeferredResponseProtocol.resetRequests()
        for index in 0..<20 {
            let sent = await session.send(text: limit + String(index), attachments: [], to: .bot(target),
                                          draftScope: scope, prepareScopedSend: { XCTFail("Unexpected clear"); return false })
            XCTAssertFalse(sent)
        }
        XCTAssertTrue(DeferredResponseProtocol.requests().isEmpty)
        XCTAssertFalse(session.needsDraftModeConfirmation)
        XCTAssertEqual(try store.restore("thread", scope: scope), "keep")
        let identity = expectation(description: "Verify gateway")
        DeferredResponseProtocol.started = { identity.fulfill() }
        let pending = Task {
            await session.send(text: limit, attachments: [], to: .bot(target), draftScope: scope,
                               prepareScopedSend: { true })
        }
        await fulfillment(of: [identity], timeout: 5)
        let send = expectation(description: "Send at byte limit")
        DeferredResponseProtocol.started = { send.fulfill() }
        try DeferredResponseProtocol.finish(status: 200, body: """
        {"environmentId":"startupbot-mobile:https://mobile.example.invalid","label":"Fixture"}
        """)
        await fulfillment(of: [send], timeout: 5)
        try DeferredResponseProtocol.finish(status: 200, body: #"{"ok":true,"threadId":"thread"}"#)
        let sent = await pending.value
        XCTAssertTrue(sent)
        XCTAssertFalse(session.needsDraftModeConfirmation)
    }

    @MainActor
    func testQuoteConflictRestoresOnlyAnUnsentDraftInTheSameScope() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DeferredResponseProtocol.self]
        let transport = URLSession(configuration: config)
        defer { transport.invalidateAndCancel(); DeferredResponseProtocol.started = nil }
        let origin = "https://mobile.example.invalid"
        var connection = try XCTUnwrap(Connection.parse(origin))
        connection.id = UUID().uuidString
        connection.serverEnvironmentId = "startupbot-mobile:" + origin
        defer { LocalChatDrafts.forget(connection.id) }
        let client = CompanionClient(connection: connection, token: "sb_mobile_fixture", session: transport)
        let session = Session(fixtureClient: client, fixtureToken: "sb_mobile_fixture")
        session.allowAI(true, for: session.clientRevision)
        let store = try XCTUnwrap(session.localDrafts)
        try store.setEnabled(true)
        let instance = UUID().uuidString
        let page = """
        {"account":"alice","historyGeneration":0,"threadInstance":"\(instance)"}
        """
        let scope = try JSONDecoder().decode(CompanionClient.DraftScope.self, from: Data(page.utf8))
        let target = try bot()
        var personal = target
        personal.modelSelection = ModelSelection(instanceId: "openai-personal", model: "gpt-4o-mini-2024-07-18")
        let quote = "/api/bots/bot/personal-quote", post = "/api/bots/bot/scoped-messages"
        let history = "/api/threads/thread/messages"
        let identity = "/.well-known/openmausbot/environment"
        func attempt(_ text: String, approved: Bool, changedScope: Bool = false) async throws -> [String] {
            DeferredResponseProtocol.resetRequests()
            DeferredResponseProtocol.started = {
                let request = DeferredResponseProtocol.requests().last
                do {
                    switch request?.url?.path {
                    case identity:
                        try DeferredResponseProtocol.finish(status: 200, body: """
                        {"environmentId":"startupbot-mobile:\(origin)","label":"Fixture"}
                        """)
                    case quote:
                        try DeferredResponseProtocol.finish(status: 409, body: #"{"error":"skill_paused"}"#)
                    case post:
                        try DeferredResponseProtocol.loseConnection()
                    case history where request?.url?.query?.contains("around=") == true:
                        try DeferredResponseProtocol.finish(status: 404, body: "{}")
                    case history:
                        let body = changedScope ? page.replacingOccurrences(of: "alice", with: "bob") : page
                        try DeferredResponseProtocol.finish(status: 200, body: body)
                    default:
                        XCTFail("Unexpected dispatch")
                        try DeferredResponseProtocol.finish(status: 500, body: "{}")
                    }
                } catch { XCTFail(String(describing: error)) }
            }
            try store.save(text, thread: "thread", scope: scope)
            var submission: UUID?
            var refused = false
            let sent = await session.send(text: text, attachments: [], to: .bot(approved ? personal : target),
                draftScope: scope, prepareScopedSend: {
                    submission = try? store.excludeForSend(text, thread: "thread", scope: scope)
                    return submission != nil
                }, scopeRefused: { refused = true }, personalApproved: approved, sendUnadmitted: {
                    guard let submission else { return XCTFail("Missing exclusion") }
                    do { try store.restoreUnadmitted(text, thread: "thread", scope: scope, submission: submission) }
                    catch { XCTFail(String(describing: error)) }
                })
            XCTAssertFalse(sent)
            XCTAssertNotNil(submission)
            XCTAssertEqual(refused, changedScope)
            if approved { XCTAssertEqual(session.actionError, "skill_paused") }
            else { XCTAssertNotNil(session.actionError) }
            return DeferredResponseProtocol.requests().compactMap { $0.url?.path }.filter { $0 != identity }
        }

        let first = try await attempt("draft", approved: true)
        XCTAssertEqual(first, [quote, history])
        XCTAssertEqual(try store.restore("thread", scope: scope), "draft")
        XCTAssertFalse(session.needsDraftModeConfirmation)

        let lost = try await attempt("draft", approved: false)
        XCTAssertEqual(lost, [post])
        XCTAssertNil(try store.restore("thread", scope: scope))
        XCTAssertTrue(session.needsDraftModeConfirmation)

        let retry = try await attempt("draft", approved: true)
        XCTAssertEqual(retry, [history, quote, history])
        XCTAssertNil(try store.restore("thread", scope: scope))
        XCTAssertTrue(session.needsDraftModeConfirmation)

        let changed = try await attempt("other", approved: true, changedScope: true)
        XCTAssertEqual(changed, [quote, history])
        XCTAssertNil(try store.restore("thread", scope: scope))
    }

    @MainActor
    func testRemovingLocalMemoryBeforeDispatchRestoresTheDraft() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DeferredResponseProtocol.self]
        let transport = URLSession(configuration: config)
        defer { transport.invalidateAndCancel(); DeferredResponseProtocol.started = nil }
        let origin = "https://mobile.example.invalid"
        var connection = try XCTUnwrap(Connection.parse(origin))
        connection.id = "mobile-" + String(repeating: UUID().uuidString.lowercased().replacingOccurrences(of: "-", with: ""), count: 2)
        connection.serverEnvironmentId = "startupbot-mobile:" + origin
        defer { LocalChatDrafts.forget(connection.id) }
        let client = CompanionClient(connection: connection, token: "sb_mobile_fixture", session: transport)
        let session = Session(fixtureClient: client, fixtureToken: "sb_mobile_fixture")
        session.allowAI(true, for: session.clientRevision)
        let store = try XCTUnwrap(session.localDrafts)
        try store.setEnabled(true)
        let owner = try XCTUnwrap(session.phoneTwinScope?.owner)
        let path = try owner.database(in: .applicationSupportDirectory)
        defer { try? FileManager.default.removeItem(at: path.deletingLastPathComponent()) }
        let memory = try PhoneTwinChat(path: path.path)
        let source = DeviceSource(scope: "personal", name: "Sample", kind: "text", text: "Synthetic apricot notes")
        try memory.saveDeviceSource(source, scope: "personal")
        let text = "Summarize apricot notes"
        XCTAssertEqual(try owner.chatReferences(text, chief: false), [source])
        let page = """
        {"account":"alice","historyGeneration":0,"threadInstance":"\(UUID().uuidString)"}
        """
        let scope = try JSONDecoder().decode(CompanionClient.DraftScope.self, from: Data(page.utf8))
        let target = try bot()
        let identity = expectation(description: "Local references selected")
        DeferredResponseProtocol.resetRequests()
        DeferredResponseProtocol.started = { identity.fulfill() }
        var restored = false
        let sending = Task {
            await session.send(text: text, attachments: [], to: .bot(target), draftScope: scope,
                               prepareScopedSend: { true }, sendUnadmitted: { restored = true })
        }
        await fulfillment(of: [identity], timeout: 5)
        try memory.forgetDeviceSource(XCTUnwrap(memory.deviceSources("personal").first))
        let environment = """
        {"environmentId":"startupbot-mobile:\(origin)","label":"Fixture"}
        """
        DeferredResponseProtocol.started = {
            let request = DeferredResponseProtocol.requests().last
            XCTAssertEqual(request?.httpMethod, "GET")
            let body = request?.url?.path == "/api/threads/thread/messages" ? page : environment
            try? DeferredResponseProtocol.finish(status: 200, body: body)
        }
        try DeferredResponseProtocol.finish(status: 200, body: environment)
        let sent = await sending.value
        XCTAssertFalse(sent)
        XCTAssertTrue(restored)
        XCTAssertFalse(session.needsDraftModeConfirmation)
        XCTAssertNil(session.actionError)
    }

    @MainActor
    func testScopedSendConflictRereadsAuthorityAndKeepsByteExactRetryIDs() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DeferredResponseProtocol.self]
        let transport = URLSession(configuration: config)
        defer { transport.invalidateAndCancel(); DeferredResponseProtocol.started = nil }
        let origin = "https://mobile.example.invalid"
        var connection = try XCTUnwrap(Connection.parse(origin))
        connection.id = UUID().uuidString
        connection.serverEnvironmentId = "startupbot-mobile:" + origin
        defer { LocalChatDrafts.forget(connection.id) }
        let client = CompanionClient(connection: connection, token: "sb_mobile_fixture", session: transport)
        let session = Session(fixtureClient: client, fixtureToken: "sb_mobile_fixture")
        session.allowAI(true, for: session.clientRevision)
        let store = try XCTUnwrap(session.localDrafts)
        try store.setEnabled(true)
        let instance = UUID().uuidString
        func page(_ generation: Int) -> String {
            """
            {"account":"alice","historyGeneration":\(generation),"threadInstance":"\(instance)"}
            """
        }
        let scope = try JSONDecoder().decode(CompanionClient.DraftScope.self, from: Data(page(0).utf8))
        let target = try bot()
        let identityBody = """
        {"environmentId":"startupbot-mobile:https://mobile.example.invalid","label":"Fixture"}
        """
        let texts = ["\u{00e9}", "e\u{0301}", "\u{00e9}", "\u{00e9}", "safe refusal", "safe refusal", "wrong ID"]
        var ids: [String] = []
        for (index, text) in texts.enumerated() {
            DeferredResponseProtocol.resetRequests()
            let identity = expectation(description: "Initial identity")
            DeferredResponseProtocol.started = { identity.fulfill() }
            var refused = false, unavailable = false, unadmitted = false
            let sending = Task {
                await session.send(text: text, attachments: [], to: .bot(target), draftScope: scope,
                                   prepareScopedSend: { true }, scopeRefused: { refused = true },
                                   scopeUnavailable: { unavailable = true }, sendUnadmitted: { unadmitted = true })
            }
            await fulfillment(of: [identity], timeout: 5)
            let post = expectation(description: "Scoped post")
            DeferredResponseProtocol.started = { post.fulfill() }
            try DeferredResponseProtocol.finish(status: 200, body: identityBody)
            await fulfillment(of: [post], timeout: 5)
            let request = try XCTUnwrap(DeferredResponseProtocol.requests().last)
            XCTAssertEqual(request.url?.path, "/api/bots/bot/scoped-messages")
            let json = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(DeferredResponseProtocol.readBody(from: request))) as? [String: Any])
            ids.append(try XCTUnwrap(json["sendId"] as? String))
            let recheck = expectation(description: "Readback identity")
            DeferredResponseProtocol.started = { recheck.fulfill() }
            let echoedID = index == 6 ? UUID().uuidString : ids[index]
            let evidence = """
            {"error":"Conflict","unadmitted":{"sendId":"\(echoedID)","threadId":"thread","scope":\(page(0))}}
            """
            try DeferredResponseProtocol.finish(status: 409, body: index == 0 ? #"{"error":"Conflict"}"# : evidence)
            await fulfillment(of: [recheck], timeout: 5)
            let read = expectation(description: "Readback scope")
            DeferredResponseProtocol.started = { read.fulfill() }
            try DeferredResponseProtocol.finish(status: 200, body: identityBody)
            await fulfillment(of: [read], timeout: 5)
            XCTAssertEqual(DeferredResponseProtocol.requests().last?.url?.path, "/api/threads/thread/messages")
            try DeferredResponseProtocol.finish(status: index == 2 ? 503 : 200, body: page(index == 1 ? 1 : 0))
            let sent = await sending.value
            XCTAssertFalse(sent)
            XCTAssertEqual(refused, index == 1)
            XCTAssertEqual(unavailable, index == 2)
            XCTAssertEqual(unadmitted, index == 4 || index == 5)
        }
        XCTAssertNotEqual(ids[0], ids[1])
        XCTAssertEqual(ids[0], ids[2])
        XCTAssertEqual(ids[0], ids[3])
        XCTAssertEqual(ids[4], ids[5])

        DeferredResponseProtocol.resetRequests()
        let identity = expectation(description: "Draft held during identity check")
        DeferredResponseProtocol.started = { identity.fulfill() }
        var restored = false
        let pending = Task {
            await session.send(text: "Revoked draft", attachments: [], to: .bot(target), draftScope: scope,
                               prepareScopedSend: { true }, sendUnadmitted: { restored = true })
        }
        await fulfillment(of: [identity], timeout: 5)
        session.allowAI(false, for: session.clientRevision)
        DeferredResponseProtocol.started = {
            let request = DeferredResponseProtocol.requests().last
            XCTAssertEqual(request?.httpMethod, "GET")
            try? DeferredResponseProtocol.finish(status: 200, body: request?.url?.path == "/api/threads/thread/messages" ? page(0) : identityBody)
        }
        try DeferredResponseProtocol.finish(status: 200, body: identityBody)
        let posted = await pending.value
        XCTAssertFalse(posted)
        XCTAssertTrue(restored)
        XCTAssertNil(session.actionError)
    }

    @MainActor
    func testDraftRefusalPurgesOnlyForCurrentUnauthorizedClient() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DeferredResponseProtocol.self]
        let transport = URLSession(configuration: config)
        defer { transport.invalidateAndCancel(); DeferredResponseProtocol.started = nil }
        let origin = "https://mobile.example.invalid"
        var connection = try XCTUnwrap(Connection.parse(origin))
        connection.id = UUID().uuidString
        connection.serverEnvironmentId = "startupbot-mobile:" + origin
        defer { LocalChatDrafts.forget(connection.id) }
        let client = CompanionClient(connection: connection, token: "sb_mobile_fixture", session: transport)
        let session = Session(fixtureClient: client, fixtureToken: "sb_mobile_fixture")
        let store = try XCTUnwrap(session.localDrafts)
        try store.setEnabled(true)
        for (status, replace) in [(503, false), (401, true), (401, false)] {
            let identity = expectation(description: "Verify gateway")
            DeferredResponseProtocol.started = { identity.fulfill() }
            let revision = session.clientRevision
            let pending = Task { try await session.verifiedDraftScope(thread: "same", revision: revision) }
            await fulfillment(of: [identity], timeout: 5)
            let page = expectation(description: "Read scope")
            DeferredResponseProtocol.started = { page.fulfill() }
            try DeferredResponseProtocol.finish(status: 200, body: """
            {"environmentId":"startupbot-mobile:https://mobile.example.invalid","label":"Fixture"}
            """)
            await fulfillment(of: [page], timeout: 5)
            if replace { session.replaceFixtureClient(client, restartRuntime: false) }
            try DeferredResponseProtocol.finish(status: status, body: "{}")
            do { _ = try await pending.value; XCTFail("Expected refusal") }
            catch APIError.status(let code, _) { XCTAssertEqual(code, status) }
            XCTAssertEqual(store.enabled, replace || status != 401)
        }
    }

    @MainActor
    func testTemporaryDraftDisappearsOnSameIDClientReplacementBeforeScopeLoads() throws {
        let origin = "https://mobile.example.invalid"
        var connection = try XCTUnwrap(Connection.parse(origin))
        connection.serverEnvironmentId = "startupbot-mobile:" + origin
        let transport = URLSession(configuration: .ephemeral)
        defer { transport.invalidateAndCancel() }
        let client = CompanionClient(connection: connection, token: "fixture", session: transport)
        let session = Session(fixtureClient: client, fixtureToken: "fixture")
        let store = try XCTUnwrap(session.localDrafts)
        let old = TemporaryChatText.Key(store: store, revision: session.clientRevision, thread: "same")
        var buffer = TemporaryChatText()
        buffer.edit("private", key: old, original: nil)
        XCTAssertEqual(buffer.text(for: old), "private")
        session.replaceFixtureClient(CompanionClient(connection: connection, token: "fixture", session: transport),
                                     restartRuntime: false)
        let next = TemporaryChatText.Key(store: session.localDrafts, revision: session.clientRevision, thread: "same")
        XCTAssertEqual(next.store, old.store)
        XCTAssertNotEqual(next.revision, old.revision)
        XCTAssertEqual(buffer.text(for: next), "")
        buffer.retainSession(of: next)
        XCTAssertEqual(buffer.text(for: old), "")
    }

    private func bot() throws -> Bot {
        try JSONDecoder().decode(Bot.self, from: Data("""
        {"id":"bot","threadId":"thread","name":"Fixture","title":"","description":"",
         "notifications":true,"color":"blue","unread":false,"createdAt":1,
         "modelSelection":{"instanceId":"fake","model":"fake"}}
        """.utf8))
    }

    @MainActor
    func testPairedRejectionsFreeOnlyMatchingFreshSendsAcrossRoomsAndBots() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DeferredResponseProtocol.self]
        let transport = URLSession(configuration: config)
        defer { transport.invalidateAndCancel(); DeferredResponseProtocol.started = nil }
        let connection = Connection(id: "fixture", name: "Fixture", host: "127.0.0.1", port: 19991)
        let client = CompanionClient(connection: connection, token: "fixture-only", session: transport)
        let session = Session(fixtureClient: client)
        session.allowAI(true, for: session.clientRevision)
        let direct = Chat.bot(try bot())
        let group = Chat.room(try JSONDecoder().decode(Room.self, from: Data("""
        {"id":"group","threadId":"room","name":"QA","memberIds":["bot"],"defaultResponder":{"kind":"mentions"},
         "bulletin":"","unread":false,"createdAt":1}
        """.utf8)))
        func attempt(_ text: String, to chat: Chat, status: Int = 409, _ reply: @escaping (String) -> String) async -> Bool {
            DeferredResponseProtocol.resetRequests()
            DeferredResponseProtocol.started = {
                do {
                    let request = try XCTUnwrap(DeferredResponseProtocol.requests().last)
                    let data = try XCTUnwrap(DeferredResponseProtocol.readBody(from: request))
                    let fields = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
                    let id = try XCTUnwrap(fields["sendId"] as? String)
                    try DeferredResponseProtocol.finish(status: status, body: reply(id))
                } catch {
                    XCTFail(String(describing: error))
                    try? DeferredResponseProtocol.loseConnection()
                }
            }
            return await session.send(text: text, attachments: [], to: chat)
        }
        func refusal(_ id: String, key: String = "groupId", target: String = "group", thread: String = "room",
                     extra: String = "") -> String {
            """
            {"error":"Refused","pairedUnadmitted":{"sendId":"\(id)","\(key)":"\(target)","threadId":"\(thread)"}\(extra)}
            """
        }
        for index in 0..<22 {
            let sent = await attempt("@AITwin question \(index)", to: group) { refusal($0) }
            XCTAssertFalse(sent)
            XCTAssertEqual(session.actionError, "Refused")
            let busy = await attempt("bot question \(index)", to: direct) {
                refusal($0, key: "botId", target: "bot", thread: "thread", extra: #","code":"restarting""#)
            }
            XCTAssertFalse(busy)
            XCTAssertEqual(session.actionError, "Refused")
        }
        let acknowledged = await attempt("ordinary message", to: direct, status: 202) { _ in #"{"ok":true,"threadId":"thread"}"# }
        XCTAssertTrue(acknowledged)

        let ambiguous: [(Int, (String) -> String)] = [
            (409, { _ in refusal("wrong") }), (409, { refusal($0, key: "botId") }),
            (409, { refusal($0, target: "another") }), (409, { refusal($0, thread: "other") }),
            (500, { refusal($0) }), (409, { refusal($0, extra: #","ok":true"#) }),
            (409, { _ in #"{"error":"Uncertain"}"# }),
        ]
        var firstID: String?
        for index in 0..<20 {
            let (status, response) = ambiguous[index % ambiguous.count]
            let sent = await attempt("ambiguous \(index)", to: group, status: status) { id in
                if index == 0 { firstID = id }
                return response(id)
            }
            XCTAssertFalse(sent)
            XCTAssertEqual(DeferredResponseProtocol.requests().count, 1)
        }
        let retry = await attempt("ambiguous 0", to: group) { id in
            XCTAssertEqual(id, firstID)
            return refusal(id)
        }
        XCTAssertFalse(retry)
        XCTAssertEqual(DeferredResponseProtocol.requests().count, 1)
        let blocked = await attempt("new draft", to: direct) { _ in XCTFail("Uncertain slot released"); return "{}" }
        XCTAssertFalse(blocked)
        XCTAssertTrue(DeferredResponseProtocol.requests().isEmpty)
    }

    @MainActor
    func testAISharingIsOptInRevocableAndDoesNotFollowAReplacementSession() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DeferredResponseProtocol.self]
        let transport = URLSession(configuration: config)
        defer { transport.invalidateAndCancel(); DeferredResponseProtocol.started = nil }
        let connection = Connection(id: "fixture", name: "Fixture", host: "127.0.0.1", port: 19991)
        let client = CompanionClient(connection: connection, token: "fixture-only", session: transport)
        let session = Session(fixtureClient: client)
        let revision = session.clientRevision
        let target = try bot()
        DeferredResponseProtocol.started = { XCTFail("A message was sent without permission") }
        XCTAssertFalse(session.allowsAI)
        let first = await session.send(text: "private draft", attachments: [], to: .bot(target))
        XCTAssertFalse(first)
        session.allowAI(true, for: revision)
        XCTAssertTrue(session.allowsAI)
        session.allowAI(false, for: revision)
        XCTAssertFalse(session.allowsAI)
        session.allowAI(true, for: revision)
        session.replaceFixtureClient(client)
        session.allowAI(true, for: revision)
        XCTAssertFalse(session.allowsAI)
        let second = await session.send(text: "retained draft", attachments: [], to: .bot(target))
        XCTAssertFalse(second)
    }

    @MainActor
    func testInlineApprovalRequiresTheSameLiveConnection() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DeferredResponseProtocol.self]
        let transport = URLSession(configuration: config)
        defer { transport.invalidateAndCancel(); DeferredResponseProtocol.started = nil }
        let connection = Connection(id: "fixture", name: "Fixture", host: "127.0.0.1", port: 19991)
        let client = CompanionClient(connection: connection, token: "fixture-only", session: transport)
        let session = Session(fixtureClient: client)
        let revision = session.clientRevision
        let live = try XCTUnwrap(session.liveChatRevision)
        session.disconnect()
        XCTAssertNil(session.liveChatRevision)
        XCTAssertFalse(session.approveChatSend(for: revision, liveRevision: live))
        XCTAssertFalse(session.allowsAI)
        session.replaceFixtureClient(client, restartRuntime: false)
        let current = try XCTUnwrap(session.liveChatRevision)
        XCTAssertNotEqual(current, live)
        XCTAssertFalse(session.approveChatSend(for: session.clientRevision, liveRevision: live))
        XCTAssertTrue(session.approveChatSend(for: session.clientRevision, liveRevision: current))
        DeferredResponseProtocol.started = { XCTFail("Stale approval dispatched a request") }
        let sent = await session.send(text: "draft", attachments: [], to: .bot(try bot()), approvedLiveRevision: live)
        XCTAssertFalse(sent)
        session.disconnect()
        session.allowAI(false, for: session.clientRevision)
        XCTAssertFalse(session.allowsAI)
    }

    @MainActor
    func testChatRechecksSharingAfterDelayedIdentityBeforeUploadOrSend() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DeferredResponseProtocol.self]
        let transport = URLSession(configuration: config)
        defer { transport.invalidateAndCancel(); DeferredResponseProtocol.started = nil }
        var connection = try XCTUnwrap(Connection.parse("https://paired.example.invalid"))
        connection.serverEnvironmentId = "test-environment"
        let client = CompanionClient(connection: connection, token: "fixture-only", session: transport)
        let session = Session(fixtureClient: client)
        let target = try bot()
        let audio = PendingMessageAttachment(data: Data([1, 2]), name: "sample.weba", mime: "audio/webm", kind: .file)
        let variants: [[PendingMessageAttachment]] = [[], [audio]]
        enum Change: CaseIterable { case revoke, regrant, replace, disconnect }
        for change in Change.allCases {
            for attachments in variants {
                session.allowAI(true, for: session.clientRevision)
                let started = expectation(description: "Waiting for the paired server identity")
                DeferredResponseProtocol.resetRequests()
                DeferredResponseProtocol.started = { started.fulfill() }
                let pending = Task { @MainActor in
                    await session.send(text: "fixture", attachments: attachments, to: .bot(target),
                                       approvedLiveRevision: session.liveChatRevision)
                }
                defer { pending.cancel() }
                await fulfillment(of: [started], timeout: 3)
                let request = try XCTUnwrap(DeferredResponseProtocol.requests().first)
                XCTAssertEqual(request.url?.path, "/.well-known/openmausbot/environment")
                XCTAssertNil(request.value(forHTTPHeaderField: "Authorization"))
                DeferredResponseProtocol.started = {
                    XCTFail("The previous permission must not authorize a POST")
                    try? DeferredResponseProtocol.finish(status: 409, body: "{}")
                }
                switch change {
                case .disconnect:
                    session.disconnect()
                case .revoke: session.allowAI(false, for: session.clientRevision)
                case .regrant:
                    session.allowAI(false, for: session.clientRevision)
                    session.allowAI(true, for: session.clientRevision)
                case .replace:
                    session.replaceFixtureClient(client, restartRuntime: false)
                    session.allowAI(true, for: session.clientRevision)
                }
                try DeferredResponseProtocol.finish(status: 200, body: #"{"environmentId":"test-environment","label":"Fixture"}"#)
                let sent = await pending.value
                XCTAssertFalse(sent)
                XCTAssertEqual(DeferredResponseProtocol.requests().map(\.httpMethod), ["GET"])
                XCTAssertNil(session.actionError)
                if change == .disconnect { session.replaceFixtureClient(client, restartRuntime: false) }
            }
        }
    }

    @MainActor
    private func exercise<Result: Sendable>(status: Int, body: String, replace: Bool, sameID: Bool = false, restartRuntime: Bool = true, fleet: Fleet? = nil, operation: @escaping @MainActor (Session, Bot) async -> Result) async throws -> (Session, Result) {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DeferredResponseProtocol.self]
        let transport = URLSession(configuration: config)
        defer { transport.invalidateAndCancel(); DeferredResponseProtocol.started = nil }
        let old = Connection(id: "old", name: "Old fixture", host: "127.0.0.1", port: 19991)
        let client = CompanionClient(connection: old, token: "fixture-only", session: transport)
        let session = Session(fixtureClient: client, fleet: fleet)
        session.allowAI(true, for: session.clientRevision)
        let target = try bot()
        let started = expectation(description: "The old computer receives the request")
        DeferredResponseProtocol.started = { started.fulfill() }
        let pending = Task { @MainActor in
            await operation(session, target)
        }
        await fulfillment(of: [started], timeout: 5)
        if replace {
            let next = Connection(id: sameID ? "old" : "new", name: "New fixture", host: "127.0.0.1", port: 19992)
            session.replaceFixtureClient(CompanionClient(connection: next, token: "new-fixture-only", session: transport), restartRuntime: restartRuntime)
            session.actionError = "current connection notice"
        }
        try DeferredResponseProtocol.finish(status: status, body: body)
        return (session, await pending.value)
    }

    @MainActor
    private func exerciseSend(status: Int, body: String, replace: Bool, sameID: Bool = false, legacy: Bool = false) async throws -> (Session, Bool) {
        try await exercise(status: status, body: body, replace: replace, sameID: sameID) { session, bot in
            if legacy { await session.send("fixture", to: .bot(bot)); return false }
            return await session.send(text: "fixture", attachments: [], to: .bot(bot))
        }
    }

    @MainActor
    func testLateUnauthorizedSendCannotInvalidateAnotherComputer() async throws {
        let (session, accepted) = try await exerciseSend(status: 401, body: "{}", replace: true)
        XCTAssertFalse(accepted)
        XCTAssertEqual(session.status, .live)
        XCTAssertEqual(session.connection?.id, "new")
        XCTAssertEqual(session.actionError, "current connection notice")
    }

    @MainActor
    func testLateSendCannotInvalidateANewRuntimeForTheSameComputer() async throws {
        let (session, accepted) = try await exerciseSend(status: 401, body: "{}", replace: true, sameID: true)
        XCTAssertFalse(accepted)
        XCTAssertEqual(session.status, .live)
    }

    @MainActor
    func testCurrentUnauthorizedSendStillRequiresReauthentication() async throws {
        let (session, accepted) = try await exerciseSend(status: 401, body: "{}", replace: false)
        XCTAssertFalse(accepted)
        XCTAssertEqual(session.status, .unauthorized)
    }

    @MainActor
    func testLateQueuedReceiptCannotEnterTheNewComputersConversation() async throws {
        let receipt = "{\"queued\":true,\"queueId\":\"old-queue\",\"threadId\":\"thread\"}"
        for legacy in [false, true] {
            let (session, accepted) = try await exerciseSend(status: 202, body: receipt, replace: true, legacy: legacy)
            XCTAssertFalse(accepted)
            XCTAssertTrue(session.state.pendingQueued.isEmpty)
            XCTAssertEqual(session.actionError, "current connection notice")
        }
    }

    @MainActor
    func testCurrentQueuedReceiptRemainsVisible() async throws {
        let (session, accepted) = try await exerciseSend(status: 202, body: "{\"queued\":true,\"queueId\":\"queue\",\"threadId\":\"thread\"}", replace: false)
        XCTAssertTrue(accepted)
        XCTAssertEqual(session.state.pendingQueued["thread"]?.first?.queueId, "queue")
    }

    @MainActor
    func testLateHistoryCannotPopulateAnotherComputersThread() async throws {
        let body = "{\"messages\":[{\"id\":\"old-message\",\"role\":\"user\",\"kind\":\"text\",\"at\":1,\"text\":\"private old history\"}],\"hasMore\":false}"
        let (session, _) = try await exercise(status: 200, body: body, replace: true) { session, _ in
            await session.loadThreadIfNeeded("thread")
        }
        XCTAssertTrue(session.state.transcript(forThread: "thread").isEmpty)
        XCTAssertEqual(session.actionError, "current connection notice")
    }

    @MainActor
    func testCurrentHistoryStillLoads() async throws {
        let body = "{\"messages\":[{\"id\":\"current-message\",\"role\":\"user\",\"kind\":\"text\",\"at\":1,\"text\":\"current history\"}],\"hasMore\":false}"
        let (session, _) = try await exercise(status: 200, body: body, replace: false) { session, _ in
            await session.loadThreadIfNeeded("thread")
        }
        XCTAssertEqual(session.state.transcript(forThread: "thread").first?.text, "current history")
        XCTAssertNil(session.actionError)
    }

    @MainActor
    private func connectorURL(_ session: Session) async -> URL? {
        guard let scope = session.connectorScope else { return nil }
        var result: URL?
        await session.openConnectorAuthorization("fixture", alias: nil, in: scope, whilePresented: { true }) { result = $0 }
        return result
    }

    @MainActor
    func testAccountRemovalNeverCrossesSameIDCredentialReplacement() async throws {
        let body = #"{"configured":true,"credentialStore":"ok","inventoryComplete":true,"accountDisconnectScope":"account-v1","services":{"fixture":{"connected":true,"accounts":[{"id":"ca_work","alias":"Work","status":"ACTIVE"}]}}}"#
        let listing = try JSONDecoder().decode(ConnectorStatuses.self, from: Data(body.utf8))
        let account = try XCTUnwrap(listing.services["fixture"]?.accounts?.first)
        let card = try JSONDecoder().decode(ConnectorCard.self, from: Data(#"{"slug":"fixture","label":"Fixture","blurb":""}"#.utf8))
        DeferredResponseProtocol.resetRequests()
        let (session, result) = try await exercise(status: 200, body: body, replace: true, sameID: true, restartRuntime: false) { session, _ in
            guard let scope = session.connectorScope else { return false }
            let outcome = await session.disconnectConnectorAccount(card, account: account, in: scope, whilePresented: { true })
            return outcome == nil
        }
        XCTAssertTrue(result)
        XCTAssertEqual(DeferredResponseProtocol.requests().map(\.httpMethod), ["GET"])
        XCTAssertEqual(DeferredResponseProtocol.requests().first?.url?.path, "/api/connectors/connected")
        XCTAssertEqual(session.actionError, "current connection notice")
    }

    @MainActor
    func testAccountRemovalDismissedDuringPreflightCancelsBeforeDeleteAndRejectsDuplicate() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DeferredResponseProtocol.self]
        let transport = URLSession(configuration: config)
        defer { transport.invalidateAndCancel(); DeferredResponseProtocol.started = nil }
        let connection = Connection(id: "same", name: "Fixture", host: "127.0.0.1", port: 19991)
        let client = CompanionClient(connection: connection, token: "fixture-only", session: transport)
        let session = Session(fixtureClient: client)
        let scope = try XCTUnwrap(session.connectorScope)
        let body = #"{"configured":true,"credentialStore":"ok","inventoryComplete":true,"accountDisconnectScope":"account-v1","services":{"fixture":{"connected":true,"accounts":[{"id":"ca_work","alias":"Work","status":"ACTIVE"}]}}}"#
        let listing = try JSONDecoder().decode(ConnectorStatuses.self, from: Data(body.utf8))
        let account = try XCTUnwrap(listing.services["fixture"]?.accounts?.first)
        let card = try JSONDecoder().decode(ConnectorCard.self, from: Data(#"{"slug":"fixture","label":"Fixture","blurb":""}"#.utf8))
        var visible = true
        let started = expectation(description: "Reading the current account list")
        DeferredResponseProtocol.resetRequests()
        DeferredResponseProtocol.started = { started.fulfill() }
        let pending = Task { @MainActor in
            await session.disconnectConnectorAccount(card, account: account, in: scope, whilePresented: { visible })
        }
        defer { pending.cancel() }
        await fulfillment(of: [started], timeout: 3)
        let duplicate = await session.disconnectConnectorAccount(card, account: account, in: scope, whilePresented: { true })
        XCTAssertNil(duplicate)
        visible = false
        try DeferredResponseProtocol.finish(status: 200, body: body)
        let outcome = await pending.value
        XCTAssertNil(outcome)
        XCTAssertEqual(DeferredResponseProtocol.requests().map(\.httpMethod), ["GET"])
    }

    @MainActor
    func testConnectorRechecksInventoryDuringIssuerValidationBeforeDispatch() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DeferredResponseProtocol.self]
        let transport = URLSession(configuration: config)
        defer { transport.invalidateAndCancel(); DeferredResponseProtocol.started = nil }
        var connection = try XCTUnwrap(Connection.parse("https://admin.example.invalid"))
        connection.serverEnvironmentId = "test-environment"
        connection.serverScopes = ["admin"]
        let client = CompanionClient(connection: connection, token: "fixture-only", session: transport)
        let session = Session(fixtureClient: client)
        let scope = try XCTUnwrap(session.connectorScope)
        let catalog = try JSONDecoder().decode(ConnectorCatalog.self, from: Data(
            #"{"configured":true,"cards":[{"slug":"fixture","label":"Fixture","blurb":"Test"}]}"#.utf8))
        let card = try XCTUnwrap(catalog.cards.first)
        var statuses = [String: ConnectorStatus]()
        var opened = false
        let started = expectation(description: "Issuer lookup is in flight")
        let finished = expectation(description: "Stale offer is rejected before POST")
        DeferredResponseProtocol.resetRequests()
        DeferredResponseProtocol.started = { started.fulfill() }
        let task = Task { @MainActor in
            defer { finished.fulfill() }
            await session.openConnectorAuthorization(card.slug, alias: nil, in: scope, whilePresented: {
                ConnectorAuthorizationPolicy.permits(card, additional: false, catalog: catalog, statuses: statuses)
            }) { _ in opened = true }
        }
        defer { task.cancel() }
        await fulfillment(of: [started], timeout: 3)
        DeferredResponseProtocol.started = nil
        let request = try XCTUnwrap(DeferredResponseProtocol.requests().first)
        XCTAssertEqual(request.url?.path, "/.well-known/openmausbot/environment")
        XCTAssertNil(request.value(forHTTPHeaderField: "Authorization"))
        statuses[card.slug] = try JSONDecoder().decode(ConnectorStatus.self, from: Data(
            #"{"connected":false,"pending":true}"#.utf8))
        try DeferredResponseProtocol.finish(status: 200, body: #"{"environmentId":"test-environment","label":"Fixture"}"#)
        await fulfillment(of: [finished], timeout: 3)
        XCTAssertEqual(DeferredResponseProtocol.requests().map(\.httpMethod), ["GET"])
        XCTAssertFalse(opened)
        XCTAssertNil(session.actionError)
    }

    @MainActor
    func testConnectorAuthorizationCannotOpenAcrossSameClientDisconnectAndActualReconnect() async throws {
        ReconnectAdminProtocol.reset()
        let config=URLSessionConfiguration.ephemeral;config.protocolClasses=[ReconnectAdminProtocol.self]
        let transport=URLSession(configuration:config)
        let connection=Connection(id:"same",name:"Fixture",host:"127.0.0.1",port:19991)
        let client=CompanionClient(connection:connection,token:"fixture-admin-only",session:transport)
        let session=Session(fixtureClient:client,streamingSession:transport)
        addTeardownBlock { await session.disconnectFixtureAndWait();transport.invalidateAndCancel();ReconnectAdminProtocol.reset() }
        let old=try XCTUnwrap(session.connectorScope)
        var opened: [URL] = []
        let pending=Task { @MainActor in
            await session.openConnectorAuthorization("fixture",alias:"old alias",in:old,whilePresented:{ true }) { opened.append($0) }
        }
        for _ in 0..<100 where ReconnectAdminProtocol.writes()==0 { try await Task.sleep(for:.milliseconds(20)) }
        XCTAssertEqual(ReconnectAdminProtocol.writes(),1)
        session.disconnect()
        XCTAssertNil(session.connectorScope)
        XCTAssertNil(session.workspaceResourceScope)
        await session.openConnectorAuthorization("fixture",alias:"disconnected alias",in:old,whilePresented:{ true }) { opened.append($0) }
        XCTAssertEqual(ReconnectAdminProtocol.writes(),1)
        session.connect()
        for _ in 0..<100 where session.connectorScope == nil { try await Task.sleep(for:.milliseconds(20)) }
        let current=try XCTUnwrap(session.connectorScope)
        XCTAssertEqual(current.clientRevision,old.clientRevision,"Same existing credential, new certified live epoch")
        XCTAssertEqual(current.connectionID,old.connectionID)
        XCTAssertNotEqual(current.liveRevision,old.liveRevision)
        await session.openConnectorAuthorization("fixture",alias:"stale alias",in:old,whilePresented:{ true }) { opened.append($0) }
        XCTAssertEqual(ReconnectAdminProtocol.writes(),1)
        XCTAssertTrue(ReconnectAdminProtocol.releaseOld())
        await pending.value
        XCTAssertTrue(opened.isEmpty,"Late old OAuth URL must not open on the restored live epoch")
        await session.openConnectorAuthorization("fixture",alias:"current alias",in:current,whilePresented:{ true }) { opened.append($0) }
        XCTAssertEqual(ReconnectAdminProtocol.writes(),2)
        XCTAssertEqual(opened.map(\.absoluteString),["https://fixture.invalid/new-authorization"])
    }

    @MainActor
    func testSameIDNewClientDropsOldConnectorInventoryAndOAuthHandoff() async throws {
        let catalog = #"{"configured":true,"cards":[]}"#
        let (_, returnedCatalog) = try await exercise(status: 200, body: catalog, replace: true,
                                                      sameID: true, restartRuntime: false) { session, _ in
            guard let scope = session.connectorScope else { return false }
            return await session.loadConnectorCatalog(in: scope) != nil
        }
        XCTAssertFalse(returnedCatalog)
        let statuses = #"{"configured":true,"services":{}}"#
        let (_, returnedStatus) = try await exercise(status: 200, body: statuses, replace: true,
                                                     sameID: true, restartRuntime: false) { session, _ in
            guard let scope = session.connectorScope else { return false }
            return await session.loadAllConnectorStatuses(in: scope) != nil
        }
        XCTAssertFalse(returnedStatus)
        let (session, url) = try await exercise(status: 200, body: #"{"url":"https://fixture.invalid/authorize"}"#,
                                               replace: true, sameID: true, restartRuntime: false) { session, _ in
            await self.connectorURL(session)
        }
        XCTAssertNil(url)
        XCTAssertEqual(session.actionError, "current connection notice")
    }

    @MainActor
    func testCurrentConnectorRejectionRetiresPairedScopesAndNeverOpensOAuth() async throws {
        let (session, url) = try await exercise(status: 401, body: "{}", replace: false) { session, _ in
            await self.connectorURL(session)
        }
        XCTAssertNil(url)
        XCTAssertEqual(session.status, .unauthorized)
        XCTAssertNil(session.connectorScope)
        XCTAssertNil(session.workspaceResourceScope)
    }

    @MainActor
    func testConnectorRejectionFromReplacedClientDoesNotRetireSameIDPairing() async throws {
        let (session, received) = try await exercise(status: 401, body: "{}", replace: true,
                                                    sameID: true, restartRuntime: false) { session, _ in
            guard let scope = session.connectorScope else { return false }
            return await session.loadAllConnectorStatuses(in: scope) != nil
        }
        XCTAssertFalse(received)
        XCTAssertEqual(session.status, .live)
        XCTAssertNotNil(session.connectorScope)
        XCTAssertEqual(session.actionError, "current connection notice")
    }

    @MainActor
    func testConnectorPolicyDenialKeepsAuthenticatedPairing() async throws {
        let (session, url) = try await exercise(status: 403, body: "{}", replace: false) { session, _ in
            await self.connectorURL(session)
        }
        XCTAssertNil(url)
        XCTAssertEqual(session.status, .live)
        XCTAssertNotNil(session.connectorScope)
        XCTAssertNotNil(session.actionError)
    }

    @MainActor
    func testAliasIntentOnPreviousPairingCannotPostUnderReplacementCredential() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DeferredResponseProtocol.self]
        let transport = URLSession(configuration: config)
        defer { transport.invalidateAndCancel(); DeferredResponseProtocol.started = nil }
        let connection = Connection(id: "same", name: "Fixture", host: "127.0.0.1", port: 19991)
        let oldClient = CompanionClient(connection: connection, token: "fixture-A", session: transport)
        let newClient = CompanionClient(connection: connection, token: "fixture-B", session: transport)
        let session = Session(fixtureClient: oldClient)
        let intent = try XCTUnwrap(session.connectorScope)
        session.replaceFixtureClient(newClient, restartRuntime: false)
        XCTAssertNotEqual(intent, session.connectorScope)
        DeferredResponseProtocol.resetRequests()
        DeferredResponseProtocol.started = {
            try? DeferredResponseProtocol.finish(status: 200, body: #"{"url":"https://fixture.invalid/authorize"}"#)
        }
        var opened = false
        await session.openConnectorAuthorization("fixture", alias: "Fixture alias", in: intent, whilePresented: { true }) { _ in opened = true }
        XCTAssertFalse(opened)
        XCTAssertTrue(DeferredResponseProtocol.requests().isEmpty)
    }

    @MainActor
    func testDismissedAndDuplicateConnectorIntentsDoNotOpenOrPostTwice() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DeferredResponseProtocol.self]
        let transport = URLSession(configuration: config)
        defer { transport.invalidateAndCancel(); DeferredResponseProtocol.started = nil }
        let connection = Connection(id: "same", name: "Fixture", host: "127.0.0.1", port: 19991)
        let client = CompanionClient(connection: connection, token: "fixture-only", session: transport)
        let session = Session(fixtureClient: client)
        let scope = try XCTUnwrap(session.connectorScope)
        var presented = true
        var opened = 0
        let started = expectation(description: "One requested authorization")
        DeferredResponseProtocol.resetRequests()
        DeferredResponseProtocol.started = { started.fulfill() }
        let pending = Task { @MainActor in
            await session.openConnectorAuthorization("fixture", alias: "Fixture alias", in: scope, whilePresented: { presented }) { _ in opened += 1 }
        }
        await fulfillment(of: [started], timeout: 3)
        let duplicateReturned = expectation(description: "Duplicate rejected without sending")
        let duplicate = Task { @MainActor in
            await session.openConnectorAuthorization("fixture", alias: "Fixture alias", in: scope, whilePresented: { true }) { _ in opened += 1 }
            duplicateReturned.fulfill()
        }
        await fulfillment(of: [duplicateReturned], timeout: 2)
        guard DeferredResponseProtocol.requests().map(\.httpMethod) == ["POST"] else {
            pending.cancel(); duplicate.cancel(); transport.invalidateAndCancel()
            return XCTFail("Expected one authorization request")
        }
        presented = false
        try DeferredResponseProtocol.finish(status: 200, body: #"{"url":"https://fixture.invalid/authorize"}"#)
        await pending.value
        XCTAssertEqual(opened, 0)
    }

    @MainActor
    func testLateConnectorAuthorizationCannotOpenForAnotherComputer() async throws {
        let (session, url) = try await exercise(status: 200, body: "{\"url\":\"https://fixture.invalid/authorize\"}", replace: true) { session, _ in
            await self.connectorURL(session)
        }
        XCTAssertNil(url)
        XCTAssertEqual(session.actionError, "current connection notice")
    }

    @MainActor
    func testCurrentConnectorAuthorizationStillReturnsItsURL() async throws {
        let (session, url) = try await exercise(status: 200, body: "{\"url\":\"https://fixture.invalid/authorize\"}", replace: false) { session, _ in
            await self.connectorURL(session)
        }
        XCTAssertEqual(url?.absoluteString, "https://fixture.invalid/authorize")
        XCTAssertNil(session.actionError)
    }

    @MainActor
    func testCreatedBotIsFoldedOnlyIntoItsOriginatingComputer() async throws {
        let botJSON = String(decoding: try JSONEncoder().encode(bot()), as: UTF8.self)
        for replace in [false, true] {
            let (session, created) = try await exercise(status: 201, body: "{\"bot\":\(botJSON)}", replace: replace) { session, _ in
                await session.createBot()
            }
            if replace {
                XCTAssertNil(created)
                XCTAssertNil(session.state.bot("bot"))
                XCTAssertEqual(session.actionError, "current connection notice")
            } else {
                XCTAssertEqual(created?.id, "bot")
                XCTAssertEqual(session.state.bot("bot")?.id, "bot")
                XCTAssertNil(session.actionError)
            }
        }
    }

    @MainActor
    func testRevokedSharingBlocksAllQuestionAnswersButAllowsRefusal() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DeferredResponseProtocol.self]
        let transport = URLSession(configuration: config)
        defer { transport.invalidateAndCancel(); DeferredResponseProtocol.started = nil }
        let connection = Connection(id: "fixture", name: "Fixture", host: "127.0.0.1", port: 19991)
        let client = CompanionClient(connection: connection, token: "fixture-only", session: transport)
        let session = Session(fixtureClient: client)
        let chat = Chat.bot(try bot())
        let revision = session.clientRevision
        let card = try JSONDecoder().decode(OptionCard.self, from: Data("""
        {"title":"Notes","subtitle":"","options":[],"requestId":"ask","requestType":"question","questionRequest":{"version":1,"questions":[{"question":"Notes?","options":[]}]}}
        """.utf8))
        let option = try JSONDecoder().decode(OptionCard.self, from: Data("""
        {"title":"Choice","subtitle":"","options":["Yes","No"],"requestId":"choice","requestType":"question"}
        """.utf8))
        let permission = try JSONDecoder().decode(OptionCard.self, from: Data("""
        {"title":"Approve?","subtitle":"","options":["Allow","Deny"],"requestId":"tool","requestType":"permission"}
        """.utf8))
        var form = QuestionAnswerForm()
        let request = try XCTUnwrap(card.questionRequest)
        form.setCustom("private answer", at: 0, in: request)
        XCTAssertNotNil(form.answer(in: request))
        DeferredResponseProtocol.resetRequests()
        DeferredResponseProtocol.started = { try? DeferredResponseProtocol.finish(status: 200, body: "{}") }
        session.allowAI(true, for: revision)
        session.allowAI(false, for: revision)
        for _ in 0..<2 {
            let sent = await session.answerQuestions(chat: chat, card: card, form: form)
            XCTAssertFalse(sent)
            await session.answer(chat: chat, card: option, choice: "Yes")
            await session.answer(threadId: chat.threadId, requestId: "choice", choice: "Yes", isPermission: false, originConnectionID: "fixture")
            XCTAssertTrue(DeferredResponseProtocol.requests().isEmpty)
            session.replaceFixtureClient(client)
        }
        await session.answer(chat: chat, card: permission, choice: "Deny")
        await session.answer(threadId: chat.threadId, requestId: "tool2", choice: "Cancel", isPermission: true, originConnectionID: "fixture")
        XCTAssertFalse(session.allowsAI)
        let refusals = DeferredResponseProtocol.requests()
        XCTAssertEqual(refusals.count, 2)
        for refusal in refusals {
            let data = try XCTUnwrap(DeferredResponseProtocol.readBody(from: refusal))
            let payload = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
            XCTAssertEqual(payload["behavior"] as? String, "deny")
            XCTAssertNil(payload["message"])
        }
        session.allowAI(true, for: session.clientRevision)
        let stale = await session.answerQuestions(chat: chat, card: card, form: form, expectedRevision: revision)
        XCTAssertFalse(stale)
        XCTAssertEqual(DeferredResponseProtocol.requests().count, 2)
        await session.answer(chat: chat, card: option, choice: "Yes")
        await session.answer(threadId: chat.threadId, requestId: "next", choice: "Yes", isPermission: false, originConnectionID: "fixture")
        XCTAssertEqual(DeferredResponseProtocol.requests().count, 4)
    }

    @MainActor
    func testStructuredAnswersRequireAcknowledgmentFromTheCurrentComputer() async throws {
        let card = try JSONDecoder().decode(OptionCard.self, from: Data("""
        {"title":"Questions","subtitle":"","options":[],"requestId":"ask","tool":"AskUserQuestion","requestType":"question","questionRequest":{"version":1,"questions":[{"question":"Notes?","options":[]}]}}
        """.utf8))
        let request = try XCTUnwrap(card.questionRequest)
        var form = QuestionAnswerForm()
        form.setCustom("fixture answer", at: 0, in: request)
        for replace in [false, true] {
            let (session, accepted) = try await exercise(status: 200, body: "{}", replace: replace) { session, bot in
                await session.answerQuestions(chat: .bot(bot), card: card, form: form)
            }
            XCTAssertEqual(accepted, !replace)
            XCTAssertEqual(session.status, .live)
        }
    }

    @MainActor
    func testNotificationBotSwitchCannotPopulateAnotherComputersRoster() async throws {
        let original = try bot()
        var switched = original
        switched.threadId = "notification-thread"
        let payload = String(decoding: try JSONEncoder().encode(switched), as: UTF8.self)
        let target = try XCTUnwrap(NotificationTarget(botId: original.id, threadId: switched.threadId, connectionID: "old"))
        for replace in [false, true] {
            let (session, _) = try await exercise(status: 200, body: "{\"bot\":\(payload)}", replace: replace, fleet: Fleet(bots: [original], groups: [])) { session, _ in
                await session.openNotification(target)
            }
            if replace {
                XCTAssertNil(session.state.bot(original.id))
                XCTAssertNil(session.notificationChat)
                XCTAssertEqual(session.actionError, "current connection notice")
            } else {
                XCTAssertEqual(session.state.bot(original.id)?.threadId, switched.threadId)
                XCTAssertEqual(session.notificationChat?.threadId, switched.threadId)
                XCTAssertNil(session.actionError)
            }
        }
    }

    @MainActor
    func testNotificationRoomSwitchCannotPopulateAnotherComputersRoster() async throws {
        let original = try JSONDecoder().decode(Room.self, from: Data("""
        {"id":"room","threadId":"room-old","name":"Room fixture","memberIds":["bot"],"defaultResponder":{"kind":"mentions"},"bulletin":"","unread":false,"createdAt":1,"tasks":[{"threadId":"room-new","title":"Other","createdAt":1}]}
        """.utf8))
        var switched = original
        switched.threadId = "room-new"
        let payload = String(decoding: try JSONEncoder().encode(switched), as: UTF8.self)
        let target = try XCTUnwrap(NotificationTarget(botId: "bot", threadId: switched.threadId, connectionID: "old"))
        let fleet = Fleet(bots: [try bot()], groups: [original])
        for replace in [false, true] {
            let (session, _) = try await exercise(status: 200, body: "{\"group\":\(payload)}", replace: replace, fleet: fleet) { session, _ in
                await session.openNotification(target)
            }
            if replace {
                XCTAssertTrue(session.state.rooms.isEmpty)
                XCTAssertNil(session.notificationChat)
                XCTAssertEqual(session.actionError, "current connection notice")
            } else {
                XCTAssertEqual(session.state.rooms.first?.threadId, switched.threadId)
                XCTAssertEqual(session.notificationChat?.threadId, switched.threadId)
                XCTAssertNil(session.actionError)
            }
        }
    }

    @MainActor
    func testFailedNotificationSwitchNeverOpensThePreviouslySelectedConversation() async throws {
        let original = try bot()
        let room = try JSONDecoder().decode(Room.self, from: Data("""
        {"id":"room","threadId":"room-old","name":"Room fixture","memberIds":["bot"],"defaultResponder":{"kind":"mentions"},"bulletin":"","unread":false,"createdAt":1,"tasks":[{"threadId":"room-new","title":"Other","createdAt":1}]}
        """.utf8))
        for isRoom in [false, true] {
            let target = try XCTUnwrap(NotificationTarget(botId: original.id, threadId: isRoom ? "room-new" : "missing-task", connectionID: "old"))
            for status in [404, 503] {
                for replace in [false, true] {
                    let (session, _) = try await exercise(status: status, body: "{\"error\":\"Task unavailable\"}", replace: replace,
                        fleet: Fleet(bots: [original], groups: isRoom ? [room] : [])) { session, _ in
                        await session.openNotification(target)
                    }
                    XCTAssertNil(session.notificationChat)
                    XCTAssertEqual(session.actionError, replace ? "current connection notice" : "Task unavailable")
                    if !replace {
                        XCTAssertEqual(session.state.bot(original.id)?.threadId, original.threadId)
                        if isRoom { XCTAssertEqual(session.state.rooms.first?.threadId, "room-old") }
                    }
                }
            }
        }
    }

    @MainActor
    func testGoneThreadLinkDoesNotOpenTheSelectedConversation() async throws {
        let defaults = UserDefaults.standard
        let previousLanguage = defaults.object(forKey: PrefKey.language)
        defer {
            if let previousLanguage {
                defaults.set(previousLanguage, forKey: PrefKey.language)
            } else {
                defaults.removeObject(forKey: PrefKey.language)
            }
        }
        defaults.set("en", forKey: PrefKey.language)
        let ref = try JSONDecoder().decode(ThreadRef.self, from: Data("{\"botId\":\"bot\",\"threadId\":\"gone\",\"title\":\"Gone\"}".utf8))
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DeferredResponseProtocol.self]
        let transport = URLSession(configuration: config)
        defer { transport.invalidateAndCancel(); DeferredResponseProtocol.started = nil }
        let connection = Connection(id: "old", name: "Old fixture", host: "127.0.0.1", port: 19991)
        let client = CompanionClient(connection: connection, token: "fixture-only", session: transport, requestTimeout: 5)
        let session = Session(fixtureClient: client, fleet: Fleet(bots: [try bot()], groups: []))
        session.allowAI(true, for: session.clientRevision)
        DeferredResponseProtocol.resetRequests()
        DeferredResponseProtocol.started = {
            do { try DeferredResponseProtocol.finish(status: 404, body: "{}") }
            catch { XCTFail("Failed to return the missing-thread response: \(error)") }
        }

        let result = await session.openThread(ref, shownBotId: nil)
        let requests = DeferredResponseProtocol.requests()
        XCTAssertEqual(requests.count, 1)
        let request = try XCTUnwrap(requests.first)
        XCTAssertEqual(request.timeoutInterval, 5)
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.url?.path, "/api/bots/bot/tasks/gone")
        XCTAssertEqual(request.url?.port, connection.port)
        XCTAssertNil(result)
        XCTAssertNil(session.notificationChat)
        XCTAssertEqual(session.actionError, "That thread is no longer on your computer.")
    }

    @MainActor
    func testOldAndUnscopedNotificationsCannotContactTheSelectedComputer() async throws {
        for origin in ["old", nil] as [String?] {
            let config = URLSessionConfiguration.ephemeral
            config.protocolClasses = [DeferredResponseProtocol.self]
            let transport = URLSession(configuration: config)
            defer { transport.invalidateAndCancel(); DeferredResponseProtocol.started = nil }
            let connection = Connection(id: "new", name: "Selected fixture", host: "127.0.0.1", port: 19992)
            let client = CompanionClient(connection: connection, token: "fixture-only", session: transport)
            let session = Session(fixtureClient: client, fleet: Fleet(bots: [try bot()], groups: []))
            let contacted = expectation(description: "A foreign notification must not contact the selected computer")
            contacted.isInverted = true
            DeferredResponseProtocol.started = {
                contacted.fulfill()
                try? DeferredResponseProtocol.finish(status: 404, body: "{}")
            }
            let target = try XCTUnwrap(NotificationTarget(botId: "bot", threadId: "foreign-thread", connectionID: origin))
            await session.openNotification(target)
            await fulfillment(of: [contacted], timeout: 0.2)
            XCTAssertNil(session.notificationChat)
            XCTAssertEqual(session.state.bot("bot")?.threadId, "thread")
            XCTAssertEqual(session.connection?.id, "new")
            XCTAssertEqual(session.status, .live)
            XCTAssertNotNil(session.actionError)
        }
    }
    @MainActor
    func testLiveActivityAnswerCannotContactAnotherComputer() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DeferredResponseProtocol.self]
        let transport = URLSession(configuration: config)
        defer { transport.invalidateAndCancel(); DeferredResponseProtocol.started = nil }
        let connection = Connection(id: "new", name: "Selected fixture", host: "127.0.0.1", port: 19992)
        let session = Session(fixtureClient: CompanionClient(connection: connection, token: "fixture-only", session: transport))
        let contacted = expectation(description: "An activity from another computer must send no request")
        contacted.isInverted = true
        DeferredResponseProtocol.started = { contacted.fulfill(); try? DeferredResponseProtocol.finish(status: 404, body: "{}") }
        await session.answer(threadId: "same-thread", requestId: "same-request", choice: "Allow", isPermission: true, originConnectionID: "old")
        await fulfillment(of: [contacted], timeout: 0.2)
        XCTAssertEqual(session.connection?.id, "new")
        XCTAssertEqual(session.status, .live)
        XCTAssertNotNil(session.actionError)
    }

    @MainActor
    func testMatchingLiveActivityOriginStillSendsItsAnswer() async throws {
        let (session, _) = try await exercise(status: 200, body: "{}", replace: false) { session, _ in
            await session.answer(threadId: "same-thread", requestId: "same-request", choice: "Allow", isPermission: true, originConnectionID: "old")
        }
        XCTAssertNil(session.actionError)
        XCTAssertEqual(session.status, .live)
    }


    @MainActor
    func testStandingPermissionCannotAnswerThroughAnotherComputerOrRuntime() async throws {
        let card = try JSONDecoder().decode(OptionCard.self, from: Data(#"""
        {"title":"Allow fixture?","subtitle":"","options":["Allow","Deny"],"requestId":"approval","tool":"Bash","requestType":"permission","allowKey":"Bash:fixture"}
        """#.utf8))
        for sameID in [false, true] {
            DeferredResponseProtocol.resetRequests()
            let (session, _) = try await exercise(status: 200, body: "{}", replace: true, sameID: sameID) { session, bot in
                await session.answer(chat: .bot(bot), card: card, choice: "Allow", rememberingPermission: true)
            }
            let requests = DeferredResponseProtocol.requests()
            XCTAssertEqual(requests.count, 1)
            XCTAssertEqual(requests.first?.url?.path, "/api/bots/bot/always-allow")
            XCTAssertEqual(requests.first?.url?.port, 19991)
            XCTAssertEqual(session.status, .live)
            XCTAssertEqual(session.actionError, "current connection notice")
        }
    }

    @MainActor
    func testFailedStandingPermissionDoesNotSubmitAnApproval() async throws {
        let card = try JSONDecoder().decode(OptionCard.self, from: Data(#"""
        {"title":"Allow fixture?","subtitle":"","options":["Allow","Deny"],"requestId":"approval","tool":"Bash","requestType":"permission","allowKey":"Bash:fixture"}
        """#.utf8))
        DeferredResponseProtocol.resetRequests()
        let (session, _) = try await exercise(status: 403, body: "{}", replace: false) { session, bot in
            await session.answer(chat: .bot(bot), card: card, choice: "Allow", rememberingPermission: true)
        }
        XCTAssertEqual(DeferredResponseProtocol.requests().count, 1)
        XCTAssertNotNil(session.actionError)
    }

    @MainActor
    func testStandingPermissionAndAnswerKeepTheSameComputerAndThread() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DeferredResponseProtocol.self]
        let transport = URLSession(configuration: config)
        defer { transport.invalidateAndCancel(); DeferredResponseProtocol.started = nil }
        let connection = Connection(id: "old", name: "Fixture", host: "127.0.0.1", port: 19991)
        let session = Session(fixtureClient: CompanionClient(connection: connection, token: "fixture-only", session: transport))
        let card = try JSONDecoder().decode(OptionCard.self, from: Data(#"""
        {"title":"Allow fixture?","subtitle":"","options":["Allow","Deny"],"requestId":"approval","tool":"Bash","requestType":"permission","allowKey":"Bash:fixture"}
        """#.utf8))
        DeferredResponseProtocol.resetRequests()
        DeferredResponseProtocol.started = { try? DeferredResponseProtocol.finish(status: 200, body: "{}") }
        await session.answer(chat: .bot(try bot()), card: card, choice: "Allow", rememberingPermission: true)
        let requests = DeferredResponseProtocol.requests()
        XCTAssertEqual(requests.map { $0.url?.port }, [19991, 19991])
        XCTAssertEqual(requests.map { $0.url?.path }, ["/api/bots/bot/always-allow", "/api/threads/thread/respond"])
        XCTAssertNil(session.actionError)
    }


    @MainActor
    func testRoomSearchPreservesSharedSelectionAndRequiresTheActualTail() async throws {
        let fleet = try JSONDecoder().decode(Fleet.self, from: Data(#"""
        {"bots":[],"groups":[{"id":"studio","threadId":"a","name":"Studio","memberIds":[],
          "defaultResponder":{"kind":"all"},"bulletin":"","unread":false,"createdAt":1,
          "tasks":[{"threadId":"a","title":"Current","createdAt":1},
                   {"threadId":"b","title":"Other","createdAt":2,"unread":true}]}]}
        """#.utf8))
        let hit = try JSONDecoder().decode(SearchHit.self, from: Data(#"""
        {"threadId":"b","messageId":"matched","at":2,"role":"user","kind":"text","snippet":"needle",
         "matchStart":0,"matchLength":6,"groupId":"studio","name":"Studio","onActivePath":true}
        """#.utf8))
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DeferredResponseProtocol.self]
        let transport = URLSession(configuration: config)
        defer { transport.invalidateAndCancel(); DeferredResponseProtocol.started = nil }
        let connection = Connection(id: "fixture", name: "Fixture", host: "127.0.0.1", port: 19991)
        let client = CompanionClient(connection: connection, token: "fixture-only", session: transport)
        let session = Session(fixtureClient: client, fleet: fleet)
        let target = try XCTUnwrap(session.state.room(forThread: "b"))
        XCTAssertNil(session.state.unreadRoomTail(for: .room(target)))
        let loading = expectation(description: "Search opened while history is loading")
        DeferredResponseProtocol.started = { loading.fulfill() }
        var visible = true
        let stale = Task { @MainActor in await session.open(hit, stillVisible: { visible }) }
        await fulfillment(of: [loading], timeout: 5)
        visible = false
        try DeferredResponseProtocol.finish(status: 200, body: #"{"messages":[{"id":"matched","role":"user","kind":"text","at":2,"text":"needle"}],"hasMore":false}"#)
        let dismissed = await stale.value
        XCTAssertNil(dismissed)
        XCTAssertNil(session.focusedMessageId)
        XCTAssertNil(session.actionError)
        XCTAssertNil(session.state.unreadRoomTail(for: .room(target)))
        DeferredResponseProtocol.resetRequests()
        DeferredResponseProtocol.started = { try? DeferredResponseProtocol.finish(status: 503, body: "{}") }
        let failed = await session.open(hit)
        XCTAssertNil(failed)
        XCTAssertNil(session.focusedMessageId)
        XCTAssertNil(session.state.unreadRoomTail(for: .room(target)))
        XCTAssertEqual(session.state.room(forThread: "b")?.unread, true)
        XCTAssertEqual(session.state.rooms.first?.threadId, "a")
        let latest = #"{"messages":[{"id":"latest","role":"bot","kind":"text","at":3,"text":"New reply"}],"hasMore":true}"#
        let match = #"{"messages":[{"id":"matched","role":"user","kind":"text","at":2,"text":"needle"}],"hasMore":false}"#
        DeferredResponseProtocol.started = {
            let query = DeferredResponseProtocol.requests().last?.url?.query ?? ""
            try? DeferredResponseProtocol.finish(status: 200, body: query.contains("around=matched") ? match : latest)
        }
        let result = await session.open(hit)
        let opened = try XCTUnwrap(result)
        XCTAssertEqual(opened.threadId, "b")
        XCTAssertEqual(session.state.rooms.first?.threadId, "a")
        XCTAssertEqual(session.focusedMessageId, "matched")
        XCTAssertEqual(session.state.unreadRoomTail(for: opened), "latest")
        var changed = session.state
        changed.activeLeafIds["b"] = "not-loaded"
        XCTAssertNil(changed.unreadRoomTail(for: opened))
        let requests = DeferredResponseProtocol.requests()
        XCTAssertEqual(requests.count, 3)
        XCTAssertTrue(requests.allSatisfy { $0.httpMethod == "GET" && $0.url?.path == "/api/threads/b/messages" })
    }

    @MainActor
    func testSearchFocusIsPublishedOnlyAfterTheHitJoinsTheRenderedBranch() async throws {
        func page(_ range: ClosedRange<Int>) throws -> String {
            let messages: [[String: Any]] = range.map { index in
                var item: [String: Any] = ["id":"m\(index)", "role":"bot", "kind":"text", "at":index, "text":"Message \(index)"]
                if index > 1 { item["parentId"] = "m\(index - 1)" }
                return item
            }
            return String(decoding: try JSONSerialization.data(withJSONObject: ["messages":messages, "activeLeafId":"m200", "hasMore":true]), as: UTF8.self)
        }
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DeferredResponseProtocol.self]
        let transport = URLSession(configuration: config)
        defer { transport.invalidateAndCancel(); DeferredResponseProtocol.started = nil }
        var shown = try bot()
        shown.activeLeafId = "m200"
        shown.messages = try JSONDecoder().decode(ThreadPage.self, from: Data(page(151...200).utf8)).messages
        let connection = Connection(id: "fixture", name: "Fixture", host: "127.0.0.1", port: 19991)
        let session = Session(fixtureClient: CompanionClient(connection: connection, token: "fixture-only", session: transport), fleet: Fleet(bots: [shown], groups: []))
        let first = try page(1...50), second = try page(101...200), third = try page(51...150)
        DeferredResponseProtocol.resetRequests()
        DeferredResponseProtocol.started = {
            let query = DeferredResponseProtocol.requests().last?.url?.query ?? ""
            let body = query.contains("around=m150") ? second : query.contains("around=m100") ? third : first
            try? DeferredResponseProtocol.finish(status: 200, body: body)
        }
        let hit = try JSONDecoder().decode(SearchHit.self, from: Data(#"""
        {"threadId":"thread","messageId":"m25","at":25,"role":"bot","kind":"text","snippet":"Message 25","matchStart":0,"matchLength":7,"botId":"bot","name":"Fixture","onActivePath":true}
        """#.utf8))
        let opened = await session.open(hit)
        XCTAssertNotNil(opened)
        XCTAssertEqual(session.focusedMessageId, "m25")
        XCTAssertTrue(session.state.visibleTranscript(forThread: "thread").contains { $0.id == "m25" })
        XCTAssertEqual(session.state.activeLeafIds["thread"], "m200")
        XCTAssertEqual(DeferredResponseProtocol.requests().count, 3)
        XCTAssertTrue(DeferredResponseProtocol.requests().allSatisfy { $0.httpMethod == "GET" })
    }

    @MainActor
    func testAccountSearchRetriesFromTheLastConnectedParent() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DeferredResponseProtocol.self]
        let transport = URLSession(configuration: config)
        defer { transport.invalidateAndCancel(); DeferredResponseProtocol.started = nil }
        let origin = "https://mobile.example.invalid"
        var connection = try XCTUnwrap(Connection.parse(origin))
        connection.serverEnvironmentId = "startupbot-mobile:" + origin
        var shown = try bot()
        shown.activeLeafId = "d"
        shown.hasMore = true
        shown.messages = try JSONDecoder().decode([Message].self, from: Data(
            #"[{"id":"d","role":"bot","kind":"text","at":4,"parentId":"c"}]"#.utf8))
        let session = Session(fixtureClient: CompanionClient(connection: connection, token: "sb_mobile_fixture", session: transport),
                              fleet: Fleet(bots: [shown], groups: []))
        let hit = try JSONDecoder().decode(SearchHit.self, from: Data(#"""
        {"threadId":"thread","messageId":"a","at":1,"role":"bot","kind":"text","snippet":"A","matchStart":0,"matchLength":1,"botId":"bot","name":"Fixture","onActivePath":true}
        """#.utf8))
        DeferredResponseProtocol.resetRequests()
        DeferredResponseProtocol.started = {
            let requests = DeferredResponseProtocol.requests()
            if requests.last?.url?.path == "/.well-known/openmausbot/environment" {
                try? DeferredResponseProtocol.finish(status: 200, body: #"{"environmentId":"startupbot-mobile:https://mobile.example.invalid","label":"Fixture"}"#)
                return
            }
            let reads = requests.filter { $0.url?.path == "/api/threads/thread/messages" }.count
            if reads == 2 {
                try? DeferredResponseProtocol.finish(status: 503, body: "{}")
                return
            }
            let page = reads == 1
                ? #"{"messages":[{"id":"c","parentId":"b","role":"bot","kind":"text","at":3}],"hasMore":true,"activeLeafId":"d"}"#
                : #"{"messages":[{"id":"a","role":"bot","kind":"text","at":1},{"id":"b","parentId":"a","role":"bot","kind":"text","at":2}],"hasMore":false,"activeLeafId":"d"}"#
            try? DeferredResponseProtocol.finish(status: 200, body: page)
        }
        let interrupted = await session.open(hit)
        XCTAssertNil(interrupted)
        XCTAssertEqual(session.state.transcript(forThread: "thread").map(\.id), ["c", "d"])
        XCTAssertEqual(session.state.hasMore["thread"], true)
        let retry = await session.open(hit)
        XCTAssertNotNil(retry)
        XCTAssertEqual(session.state.visibleTranscript(forThread: "thread").map(\.id), ["a", "b", "c", "d"])
        XCTAssertEqual(session.state.hasMore["thread"], false)
        XCTAssertEqual(DeferredResponseProtocol.requests().compactMap { request in
            request.url.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false) }?
                .queryItems?.first(where: { $0.name == "around" })?.value
        }, ["c", "b", "b"])
    }

    @MainActor
    func testSearchLandingCannotFocusOrMergeIntoAReplacementRuntime() async throws {
        let target = try bot()
        let hit = try JSONDecoder().decode(SearchHit.self, from: Data(#"""
        {"threadId":"thread","messageId":"old-hit","at":1,"role":"bot","kind":"text","snippet":"Old","matchStart":0,"matchLength":3,"botId":"bot","name":"Fixture","onActivePath":true}
        """#.utf8))
        let body = #"{"messages":[{"id":"old-hit","role":"bot","kind":"text","at":1,"text":"Old"}],"activeLeafId":"old-hit","hasMore":false}"#
        let (session, opened) = try await exercise(status: 200, body: body, replace: true, sameID: true,
            fleet: Fleet(bots: [target], groups: [])) { session, _ in await session.open(hit) }
        XCTAssertNil(opened)
        XCTAssertNil(session.focusedMessageId)
        XCTAssertTrue(session.state.transcript(forThread: "thread").isEmpty)
        XCTAssertEqual(session.actionError, "current connection notice")
    }

    @MainActor
    func testCachedSearchFocusDoesNotRequireAnHttpPage() async throws {
        var shown = try bot()
        shown.messages = try JSONDecoder().decode([Message].self, from: Data(#"[{"id":"cached","role":"bot","kind":"text","at":1,"text":"Cached reply"}]"#.utf8))
        shown.activeLeafId = "cached"
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DeferredResponseProtocol.self]
        let transport = URLSession(configuration: config)
        defer { transport.invalidateAndCancel(); DeferredResponseProtocol.started = nil }
        let connection = Connection(id: "fixture", name: "Fixture", host: "127.0.0.1", port: 19991)
        let session = Session(fixtureClient: CompanionClient(connection: connection, token: "fixture-only", session: transport), fleet: Fleet(bots: [shown], groups: []))
        DeferredResponseProtocol.resetRequests()
        DeferredResponseProtocol.started = { try? DeferredResponseProtocol.finish(status: 404, body: "{}") }
        let hit = try JSONDecoder().decode(SearchHit.self, from: Data(#"{"threadId":"thread","messageId":"cached","at":1,"role":"bot","kind":"text","snippet":"Cached reply","matchStart":0,"matchLength":6,"botId":"bot","name":"Fixture","onActivePath":true}"#.utf8))
        let opened = await session.open(hit)
        XCTAssertNotNil(opened)
        XCTAssertEqual(session.focusedMessageId, "cached")
        XCTAssertEqual(DeferredResponseProtocol.requests().count, 0)
        XCTAssertNil(session.actionError)
    }

}
#endif
