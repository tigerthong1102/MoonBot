import Foundation
import XCTest
import CompanionCore
@testable import StartupBot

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

final class SessionRequestTests: XCTestCase {
    @MainActor
    func testFailedSearchIsDistinctFromSuccessfulEmptySearchOnRetry() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DeferredResponseProtocol.self]
        let transport = URLSession(configuration: config)
        defer { DeferredResponseProtocol.started = nil; transport.invalidateAndCancel() }
        let connection = Connection(id: "roster", name: "Fixture", host: "127.0.0.1", port: 19991)
        let session = Session(fixtureClient: CompanionClient(connection: connection, token: nil, session: transport))
        for code in [503, 200] {
            let arrival = expectation(description: "Requested search")
            DeferredResponseProtocol.started = { arrival.fulfill() }
            let pending = Task { try await session.search("query") }
            await fulfillment(of: [arrival], timeout: 5)
            try DeferredResponseProtocol.finish(status: code, body: code == 200 ? #"{"hits":[]}"# : "{}")
            if code == 200 {
                let hits = try await pending.value
                XCTAssertEqual(hits, [])
            } else {
                do {
                    _ = try await pending.value
                    XCTFail("An unavailable search must not look like a successful empty result")
                } catch APIError.status(let status, _) {
                    XCTAssertEqual(status, code)
                }
            }
        }
    }

    @MainActor
    func testAccountSwitchSendsNoPreviousSearchBeforeTypingInTheNewSession() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DeferredResponseProtocol.self]
        let transport = URLSession(configuration: config)
        defer { DeferredResponseProtocol.started = nil; transport.invalidateAndCancel() }
        let connection = Connection(id: "shared", name: "Fixture", host: "127.0.0.1", port: 19991)
        let session = Session(fixtureClient: CompanionClient(connection: connection, token: "first", session: transport))
        let input = RosterSearchInput(revision: session.clientRevision, text: "only-A")
        XCTAssertEqual(input.query(for: session.clientRevision), "only-A")
        session.replaceFixtureClient(CompanionClient(connection: connection, token: "second", session: transport), restartRuntime: false)
        DeferredResponseProtocol.resetRequests()
        let old = try await session.search(input.query(for: session.clientRevision))
        XCTAssertTrue(old.isEmpty)
        XCTAssertTrue(DeferredResponseProtocol.requests().isEmpty)
        let arrival = expectation(description: "New account's explicit query")
        DeferredResponseProtocol.started = { arrival.fulfill() }
        let new = RosterSearchInput(revision: session.clientRevision, text: "only-B")
        let pending = Task { try await session.search(new.query(for: session.clientRevision)) }
        await fulfillment(of: [arrival], timeout: 5)
        XCTAssertEqual(DeferredResponseProtocol.requests().count, 1)
        let url = try XCTUnwrap(DeferredResponseProtocol.requests().last?.url)
        XCTAssertEqual(URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "q" }?.value, "only-B")
        try DeferredResponseProtocol.finish(status: 200, body: #"{"hits":[]}"#)
        _ = try await pending.value
    }

    @MainActor
    func testRosterSearchCannotDisplayThePreviousClientsSnippetDuringAnOutage() throws {
        let hit = try JSONDecoder().decode(SearchHit.self, from: Data(#"""
        {"threadId":"shared","messageId":"m","at":1,"role":"bot","kind":"text","snippet":"Only account A",
         "matchStart":0,"matchLength":4,"name":"Agent","onActivePath":true}
        """#.utf8))
        let a = RosterSearchRequest(revision: UUID(), live: true, query: "same", clearRevisions: [:])
        let b = RosterSearchRequest(revision: UUID(), live: true, query: a.query, clearRevisions: [:])
        let results = RosterSearchResults(request: a, hits: [hit])
        XCTAssertEqual(results.visible(for: a), [hit])
        XCTAssertTrue(results.visible(for: b).isEmpty)
        XCTAssertTrue(results.visible(for: .init(revision: b.revision, live: false, query: a.query, clearRevisions: [:])).isEmpty)
        XCTAssertTrue(results.visible(for: .init(revision: UUID(), live: true, query: a.query, clearRevisions: [:])).isEmpty)
    }

    @MainActor
    func testRosterSeparatesOfflineLoadingAndVerifiedEmpty() {
        func view(_ status: Session.Status, empty: Bool = true, account: Bool = true, query: Bool = false) -> RosterPlaceholder {
            RosterPlaceholder(status: status, empty: empty, standalone: account, searchingForText: query)
        }
        XCTAssertEqual(view(.connecting), .loading)
        XCTAssertEqual(view(.offline("unreachable")), .offline("unreachable"))
        XCTAssertEqual(view(.offline("unreachable"), query: true), .offline("unreachable"))
        XCTAssertEqual(view(.offline("unreachable"), empty: false), .none)
        XCTAssertEqual(view(.connecting, empty: false), .none)
        XCTAssertEqual(view(.live), .emptyAccount)
        XCTAssertEqual(view(.live, account: false), .emptyComputer)
        XCTAssertEqual(view(.live, query: true), .noMatches)
        XCTAssertEqual(view(.unauthorized), .none)
        XCTAssertEqual(view(.unpaired), .none)
    }

    @MainActor
    func testOfflineRosterRetryStartsOneFreshIdentityCheck() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DeferredResponseProtocol.self]
        let transport = URLSession(configuration: config)
        let endpoint = try XCTUnwrap(CompanionEndpoint(url: "https://roster.example.invalid", kind: .hosted, priority: 1))
        let connection = Connection(id: "roster", name: "Account", host: endpoint.host, port: 443, activeEndpoint: endpoint,
                                    serverEnvironmentId: "startupbot-mobile:" + endpoint.url)
        let client = CompanionClient(connection: connection, token: "sb_mobile_fixture", session: transport)
        let session = Session(fixtureClient: client)
        defer { session.disconnect(); DeferredResponseProtocol.started = nil; transport.invalidateAndCancel() }
        DeferredResponseProtocol.resetRequests()
        let first = expectation(description: "Initial environment check")
        DeferredResponseProtocol.started = { first.fulfill() }
        session.connect()
        await fulfillment(of: [first], timeout: 5)
        let second = expectation(description: "Stream identity check")
        DeferredResponseProtocol.started = { second.fulfill() }
        try DeferredResponseProtocol.finish(status: 503, body: "{}")
        await fulfillment(of: [second], timeout: 5)
        let offline = expectation(description: "Connection failed")
        let observation = session.$status.sink { if case .offline = $0 { offline.fulfill() } }
        try DeferredResponseProtocol.finish(status: 503, body: "{}")
        await fulfillment(of: [offline], timeout: 5)
        observation.cancel()
        let retry = expectation(description: "Retry environment check")
        DeferredResponseProtocol.started = { retry.fulfill() }
        session.retryOfflineRoster()
        session.retryOfflineRoster()
        XCTAssertEqual(session.status, .connecting)
        await fulfillment(of: [retry], timeout: 5)
        XCTAssertEqual(DeferredResponseProtocol.requests().count, 3)
    }

    @MainActor
    func testSilentStandaloneRosterDeadlineAndSingleRetry() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DeferredResponseProtocol.self]
        let transport = URLSession(configuration: config)
        let endpoint = try XCTUnwrap(CompanionEndpoint(url: "https://roster.example.invalid", kind: .hosted, priority: 1))
        let connection = Connection(id: "roster", name: "Account", host: endpoint.host, port: 443, activeEndpoint: endpoint,
                                    serverEnvironmentId: "startupbot-mobile:" + endpoint.url)
        let client = CompanionClient(connection: connection, token: "sb_mobile_fixture", session: transport)
        let session = Session(fixtureClient: client)
        defer { session.disconnect(); DeferredResponseProtocol.started = nil; transport.invalidateAndCancel() }
        DeferredResponseProtocol.resetRequests()
        let first = expectation(description: "Initial environment check")
        DeferredResponseProtocol.started = { first.fulfill() }
        session.connect()
        await fulfillment(of: [first], timeout: 5)
        let offline = expectation(description: "Silent connection reaches an actionable deadline")
        let observation = session.$status.sink { if case .offline = $0 { offline.fulfill() } }
        await fulfillment(of: [offline], timeout: 13)
        observation.cancel()
        let retry = expectation(description: "One fresh request after two taps")
        DeferredResponseProtocol.started = { retry.fulfill() }
        session.retryOfflineRoster()
        session.retryOfflineRoster()
        await fulfillment(of: [retry], timeout: 5)
        XCTAssertEqual(DeferredResponseProtocol.requests().count, 2)
    }

    @MainActor
    func testSilentRosterRecoveryPreservesConcurrentUnauthorized() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DeferredResponseProtocol.self]
        let transport = URLSession(configuration: config)
        let endpoint = try XCTUnwrap(CompanionEndpoint(url: "https://roster.example.invalid", kind: .hosted, priority: 1))
        let connection = Connection(id: "roster", name: "Account", host: endpoint.host, port: 443, activeEndpoint: endpoint,
                                    serverEnvironmentId: "startupbot-mobile:" + endpoint.url)
        let client = CompanionClient(connection: connection, token: "sb_mobile_fixture", session: transport)
        let session = Session(fixtureClient: client)
        defer { session.disconnect(); DeferredResponseProtocol.started = nil; transport.invalidateAndCancel() }
        DeferredResponseProtocol.resetRequests()
        let first = expectation(description: "Initial environment check")
        DeferredResponseProtocol.started = { first.fulfill() }
        session.connect()
        await fulfillment(of: [first], timeout: 5)
        let offline = expectation(description: "Silent connection reaches an actionable deadline")
        let observation = session.$status.sink { if case .offline = $0 { offline.fulfill() } }
        await fulfillment(of: [offline], timeout: 13)
        observation.cancel()
        let scopeRequest = expectation(description: "Current account requests draft scope")
        DeferredResponseProtocol.started = { scopeRequest.fulfill() }
        let check = Task { try await session.verifiedDraftScope(thread: UUID().uuidString, revision: session.clientRevision) }
        await fulfillment(of: [scopeRequest], timeout: 5)
        try DeferredResponseProtocol.finish(status: 401, body: "{}")
        _ = await check.result
        XCTAssertEqual(session.status, .unauthorized)
        let unexpected = expectation(description: "Revoked account stays disconnected")
        unexpected.isInverted = true
        DeferredResponseProtocol.started = { unexpected.fulfill() }
        await fulfillment(of: [unexpected], timeout: 11)
        XCTAssertEqual(session.status, .unauthorized)
        XCTAssertEqual(DeferredResponseProtocol.requests().count, 2)
    }

    @MainActor
    func testAccountUsageDiscardsPendingResultAfterAddressChangeWithSameID() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DeferredResponseProtocol.self]
        let transport = URLSession(configuration: config)
        defer { transport.invalidateAndCancel(); DeferredResponseProtocol.started = nil }
        let connection = Connection(id: "same", name: "Fixture", host: "127.0.0.1", port: 19991,
                                    serverEnvironmentId: "startupbot-mobile:fixture")
        let client = CompanionClient(connection: connection, token: nil, session: transport)
        let session = Session(fixtureClient: client, fixtureToken: "sb_mobile_fixture")
        let revision = session.clientRevision
        let scope = expectation(description: "Account scope")
        DeferredResponseProtocol.started = { scope.fulfill() }
        let pending = Task { try await session.accountUsage(connectionID: "same", revision: revision) }
        await fulfillment(of: [scope], timeout: 5)
        let usage = expectation(description: "Usage request")
        DeferredResponseProtocol.started = { usage.fulfill() }
        try DeferredResponseProtocol.finish(status: 200, body: #"{"account":"alice","historyGeneration":0}"#)
        await fulfillment(of: [usage], timeout: 5)
        XCTAssertTrue(session.updateAddress("http://127.0.0.1:19992"))
        session.disconnect()
        XCTAssertEqual(session.connection?.id, "same")
        XCTAssertNotEqual(session.clientRevision, revision)
        try DeferredResponseProtocol.finish(status: 200, body: #"{"account":"alice","unit":"microUSD","available":42,"expires":null,"byokTodayUTC":{"settled":0,"pending":0}}"#)
        do {
            _ = try await pending.value
            XCTFail("The previous address supplied the balance")
        } catch is CancellationError {}
    }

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

    @MainActor
    func testPairedCatalogAndModelWriteDiscardSameIDReplacement() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DeferredResponseProtocol.self]
        let transport = URLSession(configuration: config)
        defer { transport.invalidateAndCancel(); DeferredResponseProtocol.started = nil }
        let connection = Connection(id: "same", name: "Fixture", host: "127.0.0.1", port: 19991)
        func client(_ token: String) -> CompanionClient {
            CompanionClient(connection: connection, token: token, session: transport)
        }
        let json = #"{"id":"bot","threadId":"thread","name":"Scout","title":"Fixture","description":"Fixture","notifications":true,"color":"blue","unread":false,"createdAt":1,"modelSelection":{"instanceId":"a","model":"old"}}"#
        let original = try JSONDecoder().decode(Bot.self, from: Data(json.utf8))
        let session = Session(fixtureClient: client("first"), fleet: Fleet(bots: [original], groups: []))
        let first = session.clientRevision
        let reading = expectation(description: "Catalog request")
        DeferredResponseProtocol.started = { reading.fulfill() }
        let catalog = Task { await session.modelInstances(revision: first) }
        await fulfillment(of: [reading], timeout: 5)
        session.replaceFixtureClient(client("second"), restartRuntime: false)
        try DeferredResponseProtocol.finish(status: 200, body: #"{"instances":[{"instanceId":"a","driverKind":"custom","snapshot":{"state":"available"},"models":{"default":"old","options":[]}}]}"#)
        let discarded = await catalog.value
        XCTAssertTrue(discarded.isEmpty)

        let second = session.clientRevision
        let writing = expectation(description: "Model change")
        DeferredResponseProtocol.started = { writing.fulfill() }
        let selection = ModelSelection(instanceId: "a", model: "new")
        let write = Task { await session.updateModel(selection, for: original, revision: second, confirmThread: true) }
        await fulfillment(of: [writing], timeout: 5)
        session.replaceFixtureClient(client("third"), restartRuntime: false)
        let updated = String(json.dropLast()) + #","tasks":[{"threadId":"thread","title":"Fixture","createdAt":1,"modelSelection":{"instanceId":"a","model":"new"}}]}"#
        try DeferredResponseProtocol.finish(status: 200, body: #"{"bot":\#(updated)}"#)
        let rejected = await write.value
        XCTAssertNil(rejected)
        XCTAssertEqual(session.state.bot("bot")?.currentTaskModelSelection, original.modelSelection)
        XCTAssertNil(session.actionError)

        DeferredResponseProtocol.started = {
            XCTFail("A stale form must not use the new client")
            try? DeferredResponseProtocol.finish(status: 403, body: "{}")
        }
        _ = await session.modelInstances(revision: second)
        _ = await session.updateModel(selection, for: original, revision: second, confirmThread: true)
    }

    @MainActor
    func testCatalogDiscardsResponseAfterSameIDClientRotation() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DeferredResponseProtocol.self]
        let transport = URLSession(configuration: config)
        defer { transport.invalidateAndCancel(); DeferredResponseProtocol.started = nil }
        let origin = "https://mobile.example.invalid"
        var connection = try XCTUnwrap(Connection.parse(origin))
        connection.id = "mobile-880ca4d3990056ebbd7ea0743222fff59447d195f918b2c2932c191c844aed6e"
        connection.serverEnvironmentId = "startupbot-mobile:" + origin
        let session = Session(fixtureClient: CompanionClient(connection: connection, token: "sb_mobile_old", session: transport))
        let identity = expectation(description: "Verify gateway")
        DeferredResponseProtocol.started = { identity.fulfill() }
        let id = connection.id
        let previous = session.clientRevision
        let pending = Task { try await session.mobileProviderCatalog(connectionID: id, revision: previous) }
        await fulfillment(of: [identity], timeout: 5)
        let catalog = expectation(description: "Load account catalog")
        DeferredResponseProtocol.started = { catalog.fulfill() }
        try DeferredResponseProtocol.finish(status: 200, body: """
        {"environmentId":"startupbot-mobile:https://mobile.example.invalid","label":"Fixture"}
        """)
        await fulfillment(of: [catalog], timeout: 5)
        session.replaceFixtureClient(CompanionClient(connection: connection, token: "sb_mobile_new", session: transport),
                                     restartRuntime: false)
        XCTAssertNotEqual(session.clientRevision, previous)
        try DeferredResponseProtocol.finish(status: 200, body: """
        {"version":2,"account":"alice","engines":[]}
        """)
        do { _ = try await pending.value; XCTFail("Discard the previous client's catalog") }
        catch is CancellationError {}

        DeferredResponseProtocol.started = {
            XCTFail("A stale view requested the replacement client's catalog")
            try? DeferredResponseProtocol.finish(status: 500, body: "{}")
        }
        do {
            _ = try await session.mobileProviderCatalog(connectionID: id, revision: previous)
            XCTFail("Reject a request from the previous view")
        } catch is CancellationError {}
    }

    @MainActor
    func testAccountReviewCannotFollowSameIDReplacement() throws {
        var connection = try XCTUnwrap(Connection.parse("https://fixture.invalid"))
        connection.serverEnvironmentId = "startupbot-mobile:https://fixture.invalid"
        let session = Session(fixtureClient: CompanionClient(connection: connection, token: "sb_mobile_first"))
        let original = session.clientRevision
        _ = try session.reviewClient(original)
        session.replaceFixtureClient(CompanionClient(connection: connection, token: "sb_mobile_second"))
        XCTAssertThrowsError(try session.reviewClient(original))
        _ = try session.reviewClient(session.clientRevision)
        connection.serverEnvironmentId = "desktop"
        session.replaceFixtureClient(CompanionClient(connection: connection, token: nil))
        XCTAssertThrowsError(try session.reviewClient(session.clientRevision))
    }

    private func bot() throws -> Bot {
        try JSONDecoder().decode(Bot.self, from: Data("""
        {"id":"bot","threadId":"thread","name":"Fixture","title":"","description":"",
         "notifications":true,"color":"blue","unread":false,"createdAt":1,
         "modelSelection":{"instanceId":"fake","model":"fake"}}
        """.utf8))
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
    func testLateConnectorAuthorizationCannotOpenForAnotherComputer() async throws {
        let (session, url) = try await exercise(status: 200, body: "{\"url\":\"https://fixture.invalid/authorize\"}", replace: true) { session, _ in
            await session.authorizeConnector("fixture", alias: nil)
        }
        XCTAssertNil(url)
        XCTAssertEqual(session.actionError, "current connection notice")
    }

    @MainActor
    func testCurrentConnectorAuthorizationStillReturnsItsURL() async throws {
        let (session, url) = try await exercise(status: 200, body: "{\"url\":\"https://fixture.invalid/authorize\"}", replace: false) { session, _ in
            await session.authorizeConnector("fixture", alias: nil)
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
        let ref = try JSONDecoder().decode(ThreadRef.self, from: Data("{\"botId\":\"bot\",\"threadId\":\"gone\",\"title\":\"Gone\"}".utf8))
        let (session, result) = try await exercise(status: 404, body: "{}", replace: false, fleet: Fleet(bots: [try bot()], groups: [])) { session, _ in
            await session.openThread(ref, shownBotId: nil)
        }
        XCTAssertNil(result)
        XCTAssertNil(session.notificationChat)
        XCTAssertEqual(session.actionError, AppLanguage.message("That thread is no longer on your computer."))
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
    func testSearchLandingCannotFocusOrMergeIntoAReplacementRuntime() async throws {
        let target = try bot()
        let hit = try JSONDecoder().decode(SearchHit.self, from: Data(#"""
        {"threadId":"thread","messageId":"old-hit","at":1,"role":"bot","kind":"text","snippet":"Old","matchStart":0,"matchLength":3,"botId":"bot","name":"Fixture","onActivePath":true}
        """#.utf8))
        let body = #"{"messages":[{"id":"old-hit","role":"bot","kind":"text","at":1,"text":"Old"}],"activeLeafId":"old-hit","hasMore":false}"#
        for restart in [true, false] {
            let (session, opened) = try await exercise(status: 200, body: body, replace: true, sameID: true, restartRuntime: restart,
                fleet: Fleet(bots: [target], groups: [])) { session, _ in await session.open(hit) }
            XCTAssertNil(opened)
            XCTAssertNil(session.focusedMessageId)
            XCTAssertTrue(session.state.transcript(forThread: "thread").isEmpty)
            XCTAssertEqual(session.actionError, "current connection notice")
        }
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

extension SessionRequestTests {
    @MainActor
    func testAccountReviewWarnsAboutContinuedWorkAndCharges() throws {
        let key = ReviewEntry.transferWarning
        XCTAssertTrue(key.contains("may continue and incur charges"))
        for (language, phrase) in [("vi", "tiếp tục chạy và phát sinh phí"), ("pt-BR", "continuar e gerar cobranças")] {
            let path = try XCTUnwrap(Bundle.main.path(forResource: language, ofType: "lproj"))
            let bundle = try XCTUnwrap(Bundle(path: path))
            let warning = bundle.localizedString(forKey: key, value: nil, table: "StartupBotMobile")
            XCTAssertTrue(warning.contains(phrase), language)
        }
    }
}
