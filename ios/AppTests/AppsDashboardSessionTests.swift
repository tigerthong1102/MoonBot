import CompanionCore
import Foundation
import XCTest
@testable import StartupBot

#if DEBUG && targetEnvironment(simulator)
private final class DashboardSessionProtocol: URLProtocol, @unchecked Sendable {
    static let fleet = #"{"bots":[],"groups":[]}"#
    private static let lock = NSLock()
    private static var held: DashboardSessionProtocol?
    private static var heldScoped: DashboardSessionProtocol?
    private static var scopedCount = 0
    private static var stream: DashboardSessionProtocol?
    private static var counts = (events: 0, saved: 0, published: 0)

    private static var nextHelloPaused = false
    private static var waitingSwitch: DashboardSessionProtocol?
    private static var switchCount = 0
    private static var expectedPath = ""
    private static var switchPath: String {
        lock.lock(); defer { lock.unlock() }
        return expectedPath
    }
    private static var delayedSnapshot: String?
    private static var waitingFleet: DashboardSessionProtocol?

    private static var freshFleet = fleet
    static func resetFixture(holding snapshot: String? = nil, then fresh: String = fleet, switchPath: String = "") {
        lock.lock(); defer { lock.unlock() }
        nextHelloPaused = false
        waitingSwitch = nil
        switchCount = 0
        expectedPath = switchPath
        delayedSnapshot = snapshot
        freshFleet = fresh
        waitingFleet = nil
        held = nil
        heldScoped = nil
        scopedCount = 0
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
    static func holdNextGreeting() {
        lock.lock(); defer { lock.unlock() }
        nextHelloPaused = true
    }

    static func sendEvent(_ event: String) {
        lock.lock()
        let pending = stream
        lock.unlock()
        guard let pending else { XCTFail("Missing event stream"); return }
        pending.client?.urlProtocol(pending, didLoad: Data(("data: " + event + "\n\n").utf8))
    }

    static var switches: Int {
        lock.lock(); defer { lock.unlock() }
        return switchCount
    }

    static func finishSwitch(_ body: String) {
        lock.lock()
        let pending = waitingSwitch
        waitingSwitch = nil
        lock.unlock()
        pending?.reply(200, body: body)
    }

    static func offerBufferedGreeting() {
        lock.lock()
        let pending = stream
        lock.unlock()
        guard let pending else { return }
        let hello = #"data: {"kind":"hello","cursor":"abc12345:1","resumed":true}"# + "\n\n"
        pending.client?.urlProtocol(pending, didLoad: Data(hello.utf8))
    }

    static var hasPendingFleet: Bool {
        lock.lock(); defer { lock.unlock() }
        return waitingFleet != nil
    }

    static func finishFleet(networkFailure: Bool = false) {
        lock.lock()
        let pending = waitingFleet
        let body = delayedSnapshot
        waitingFleet = nil
        delayedSnapshot = nil
        lock.unlock()
        if networkFailure, let pending {
            pending.client?.urlProtocol(pending, didFailWithError: URLError(.networkConnectionLost))
        } else if let body { pending?.reply(200, body: body) }
    }

    static var hasPendingList: Bool {
        lock.lock(); defer { lock.unlock() }
        return held != nil
    }

    static var scopedRequest: (path: String?, count: Int) {
        lock.lock(); defer { lock.unlock() }
        return (heldScoped?.request.url?.path, scopedCount)
    }

    static func finishScoped(_ status: Int) {
        lock.lock()
        let pending = heldScoped
        heldScoped = nil
        lock.unlock()
        pending?.reply(status, body: #"{"ok":true,"threadId":"t1","queued":true,"queueId":"q1"}"#)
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
        if Self.heldScoped === self { Self.heldScoped = nil }
        if Self.waitingFleet === self { Self.waitingFleet = nil }
        if Self.waitingSwitch === self { Self.waitingSwitch = nil }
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
            let holdHello = Self.delayedSnapshot != nil || Self.nextHelloPaused
            Self.nextHelloPaused = false
            Self.lock.unlock()
            if holdHello {
                reply(200, body: ": ready\n\n", stream: true)
                return
            }
            reply(200, body: #"data: {"kind":"hello","cursor":"abc12345:0","resumed":false}"# + "\n\n", stream: true)
        case "/api/bots":
            Self.lock.lock()
            let hold = Self.delayedSnapshot != nil
            if hold { Self.waitingFleet = self }
            let fresh = Self.freshFleet
            Self.lock.unlock()
            if !hold { reply(200, body: fresh) }
        case "/api/threads/t2/messages", "/api/threads/t3/messages":
            XCTAssertEqual(request.httpMethod, "GET")
            reply(200, body: #"{"messages":[],"hasMore":false}"#)
        case "/api/groups/room/tasks/t2", "/api/bots/writer/tasks/t2", "/api/groups/room/tasks/t3":
            XCTAssertEqual(url.path, Self.switchPath)
            XCTAssertEqual(request.httpMethod, "POST")
            Self.lock.lock()
            Self.waitingSwitch = self
            Self.switchCount += 1
            Self.lock.unlock()
        case "/api/draft-block":
            XCTAssertEqual(request.httpMethod, "POST")
            reply(200, body: #"{"ok":true,"draftBlock":{"botId":"writer","text":"After","editedAt":12}}"#)
        case "/api/bots/writer/skills-summary", "/api/bots/writer/data-summary",
             "/api/threads/t1/messages/m1/file", "/api/bots/writer/messages/file-comment":
            XCTAssertEqual(request.httpMethod, url.path.hasSuffix("-summary") ? "GET" : "POST")
            Self.lock.lock()
            Self.heldScoped = self
            Self.scopedCount += 1
            Self.lock.unlock()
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
        defer { DashboardSessionProtocol.finishList(status: 499) }
        addTeardownBlock {
            await session.disconnectFixtureAndWait()
            transport.invalidateAndCancel()
        }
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

        session.disconnect()
        session.connectOnActivation()
        XCTAssertEqual(session.status, .unauthorized)
        DashboardSessionProtocol.holdNextGreeting()
        session.connect()
        try await waitUntil("hold explicit reconnect before greeting") {
            DashboardSessionProtocol.requests.events == 2 && DashboardSessionProtocol.hasOpenStream
        }
        XCTAssertEqual(session.status, .unauthorized)
        XCTAssertFalse(session.hasActivePairedReadSession)
        DashboardSessionProtocol.offerBufferedGreeting()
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
        defer { DashboardSessionProtocol.finishList(status: 499) }
        addTeardownBlock {
            await session.disconnectFixtureAndWait()
            transport.invalidateAndCancel()
        }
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

    func testNotificationListFromBeforeResumedHelloCannotReplaceAcknowledgedDraft() async throws {
        try await resumeNotification(networkFailure: false)
    }

    func testOfflineListFailureAfterHelloCanStillOpenTheRequestedBot() async throws {
        try await resumeNotification(networkFailure: true)
    }

    private func resumeNotification(networkFailure: Bool) async throws {
        let snapshot = #"""
        {"bots":[{"id":"writer","name":"QA Writer","threadId":"t1","title":"Writer","description":"Test",
        "notifications":false,"color":"purple","unread":true,"busy":false,"modelSelection":{"instanceId":"preview","model":"preview"},
        "createdAt":1,"tasks":[{"threadId":"t1","title":"QA article","createdAt":1,"busy":false,"unread":false,
        "modelSelection":{"instanceId":"preview","model":"preview"}}],
        "messages":[{"role":"bot","id":"m1","at":1,"text":"Before","kind":"text",
        "draftBlock":{"botId":"writer","text":"Before","editedAt":11}}],"activeLeafId":"m1"}],"groups":[]}
        """#
        let destination = #"""
        {"id":"reviewer","name":"Reviewer","threadId":"t2","title":"Review","description":"Test",
        "notifications":false,"color":"purple","unread":false,"busy":false,"modelSelection":{"instanceId":"preview","model":"preview"},
        "createdAt":1,"messages":[]}
        """#
        let fresh = snapshot.replacingOccurrences(of: #"],"groups":[]"#, with: "," + destination + #"],"groups":[]"#)
        DashboardSessionProtocol.resetFixture(holding: snapshot, then: fresh)
        let (session, transport, connection) = try makeFixture(snapshot: snapshot)
        defer { DashboardSessionProtocol.finishFleet() }
        addTeardownBlock {
            await session.disconnectFixtureAndWait()
            transport.invalidateAndCancel()
        }
        session.connect()
        try await waitUntil("open stream without a greeting") { DashboardSessionProtocol.hasOpenStream }
        XCTAssertFalse(session.hasActivePairedReadSession)
        let cursor = session.state.cursor
        let target = try XCTUnwrap(NotificationTarget(botId: "reviewer", threadId: "t2", connectionID: connection.id))
        let pending = Task { await session.openNotification(target) }
        defer { pending.cancel() }
        try await waitUntil("hold the notification fleet") { DashboardSessionProtocol.hasPendingFleet }
        DashboardSessionProtocol.offerBufferedGreeting()
        try await waitUntil("resume the live session") { session.hasActivePairedReadSession }
        let scope = DraftBlockRequestScope(connectionID: connection.id, revision: session.clientRevision,
                                           streamEpoch: session.pairedReadStreamEpoch)
        let saved = try await session.saveDraftBlock(threadId: "t1", messageId: "m1", botId: "writer", text: "After", scope: scope)
        XCTAssertEqual(saved.draftBlock?.editedAt, 12)
        XCTAssertEqual(session.state.cursor, cursor)
        DashboardSessionProtocol.finishFleet(networkFailure: networkFailure)
        await pending.value
        XCTAssertEqual(session.notificationChat?.conversationID, "bot:reviewer:t2")
        XCTAssertEqual(session.state.cursor, cursor)
        XCTAssertEqual(session.state.transcript(forThread: "t1").first?.draftBlock, saved.draftBlock)
        XCTAssertTrue(session.hasActivePairedReadSession)
    }

    func testRoomSwitchCannotReopenAfterDashboardRevocation() async throws {
        try await staleSwitch(room: true, delete: false)
    }

    func testBotSwitchCannotCrossNewGreeting() async throws {
        try await staleSwitch(room: false, delete: false)
    }

    func testBotSwitchCannotReinsertDeletedBot() async throws {
        try await staleSwitch(room: false, delete: true)
    }

    func testProjectedRoomCanSwitchToSiblingWhileAnotherBotIsDeleted() async throws {
        let other = #"""
        {"id":"other","name":"Other","threadId":"u1","title":"Other","description":"Test",
        "notifications":false,"color":"purple","unread":false,"busy":false,"modelSelection":{"instanceId":"preview","model":"preview"},
        "createdAt":1,"messages":[]}
        """#
        let room = #"""
        {"id":"room","threadId":"r1","name":"Room","memberIds":["writer"],"defaultResponder":{"kind":"mentions"},
        "bulletin":"","unread":false,"createdAt":1,"tasks":[{"threadId":"t2","title":"Two","createdAt":1},
        {"threadId":"t3","title":"Three","createdAt":2}]}
        """#
        let writer = other.replacingOccurrences(of: "other", with: "writer").replacingOccurrences(of: "u1", with: "t1")
        let snapshot = "{\"bots\":[\(other),\(writer)],\"groups\":[\(room)]}"
        DashboardSessionProtocol.resetFixture(then: snapshot, switchPath: "/api/groups/room/tasks/t3")
        let (session, transport, _) = try makeFixture(snapshot: snapshot)
        defer { DashboardSessionProtocol.finishSwitch("{}") }
        addTeardownBlock {
            await session.disconnectFixtureAndWait()
            transport.invalidateAndCancel()
        }
        session.connect()
        try await waitUntil("authenticate room") { session.hasActivePairedReadSession }
        XCTAssertEqual(session.state.rooms.first?.threadId, "r1")
        let projected = try XCTUnwrap(session.state.rooms.first?.projected(forThread: "t2"))
        let third = try XCTUnwrap(projected.tasks?.first { $0.threadId == "t3" })
        XCTAssertNotNil(session.state.bot("other"))
        let request = Task { await session.switchTask(third, for: projected) }
        defer { request.cancel() }
        try await waitUntil("switch from projected room") { DashboardSessionProtocol.switches == 1 }
        DashboardSessionProtocol.sendEvent(#"{"kind":"bot.deleted","botId":"other"}"#)
        try await waitUntil("remove unrelated bot") { session.state.bot("other") == nil }
        let updated = room.replacingOccurrences(of: "\"r1\"", with: "\"t3\"")
        DashboardSessionProtocol.finishSwitch("{\"group\":\(updated)}")
        let accepted = await request.value
        XCTAssertTrue(accepted)
        XCTAssertEqual(session.state.rooms.first?.threadId, "t3")
        XCTAssertEqual(DashboardSessionProtocol.switches, 1)
    }

    private func staleSwitch(room: Bool, delete: Bool) async throws {
        let bot = #"""
        {"id":"writer","name":"Writer","threadId":"t1","title":"Writer","description":"Test",
        "notifications":false,"color":"purple","unread":false,"busy":false,"modelSelection":{"instanceId":"preview","model":"preview"},
        "createdAt":1,"messages":[]}
        """#
        let group = #"""
        {"id":"room","threadId":"r1","name":"Room","memberIds":["writer"],"defaultResponder":{"kind":"mentions"},
        "bulletin":"","unread":false,"createdAt":1,"tasks":[{"threadId":"t2","title":"Other","createdAt":1}]}
        """#
        let snapshot = "{\"bots\":[\(bot)],\"groups\":[\(room ? group : "")]}"
        DashboardSessionProtocol.resetFixture(then: snapshot, switchPath: room ? "/api/groups/room/tasks/t2" : "/api/bots/writer/tasks/t2")
        let (session, transport, connection) = try makeFixture(snapshot: snapshot)
        defer { DashboardSessionProtocol.finishSwitch("{}") }
        addTeardownBlock {
            await session.disconnectFixtureAndWait()
            transport.invalidateAndCancel()
        }
        session.connect()
        try await waitUntil("authenticate before switching") { session.hasActivePairedReadSession }
        if room { XCTAssertEqual(session.state.rooms.first?.id, "room") }
        let epoch = session.pairedReadStreamEpoch
        let target = try XCTUnwrap(NotificationTarget(botId: "writer", threadId: "t2", connectionID: connection.id))
        let request = Task { await session.openNotification(target) }
        defer { request.cancel() }
        try await waitUntil("hold a single switch") { DashboardSessionProtocol.switches == 1 }
        if room {
            let read = Task { await session.dashboardSavedApps(connectionID: connection.id, revision: session.clientRevision, streamEpoch: epoch) }
            try await waitUntil("hold dashboard GET") { DashboardSessionProtocol.hasPendingList }
            DashboardSessionProtocol.finishList(status: 401)
            let list = await read.value
            XCTAssertNil(list)
            XCTAssertEqual(session.status, .unauthorized)
            let updated = group.replacingOccurrences(of: "\"r1\"", with: "\"t2\"")
            DashboardSessionProtocol.finishSwitch("{\"group\":\(updated)}")
        } else {
            if delete {
                DashboardSessionProtocol.sendEvent(#"{"kind":"bot.deleted","botId":"writer"}"#)
                try await waitUntil("delete the bot on this stream") { session.state.bot("writer") == nil }
            } else {
                DashboardSessionProtocol.offerBufferedGreeting()
                try await waitUntil("advance greeting") { session.pairedReadStreamEpoch > epoch }
            }
            let updated = bot.replacingOccurrences(of: "\"t1\"", with: "\"t2\"")
            DashboardSessionProtocol.finishSwitch("{\"bot\":\(updated)}")
        }
        await request.value
        XCTAssertEqual(DashboardSessionProtocol.switches, 1)
        XCTAssertNil(session.notificationChat)
        XCTAssertEqual(session.state.bot("writer")?.threadId, delete ? nil : "t1")
        if room {
            XCTAssertEqual(session.state.rooms.first?.threadId, "r1")
            XCTAssertEqual(session.status, .unauthorized)
        }
    }

    private enum ScopedOperation: String, CaseIterable {
        case comment = "/api/bots/writer/messages/file-comment"
        case file = "/api/threads/t1/messages/m1/file"
        case skills = "/api/bots/writer/skills-summary"
        case data = "/api/bots/writer/data-summary"
    }

    private enum ScopeChange { case deleteBot, newGreeting, replaceClient, hideAndReturn }

    func testUnauthorizedStillRevokesCurrentGreetingAfterBotDeletion() async throws {
        for operation in ScopedOperation.allCases {
            try await exerciseScopedReply(operation, change: .deleteBot)
        }
    }

    func testLateFileCommentUnauthorizedCannotRevokeReplacement() async throws {
        try await exerciseScopedReply(.comment, change: .newGreeting)
        try await exerciseScopedReply(.comment, change: .replaceClient)
    }

    func testFileCommentCanRetryAfterSourceBranchReturns() async throws {
        try await exerciseScopedReply(.comment, change: .hideAndReturn)
    }

    private func exerciseScopedReply(_ operation: ScopedOperation, change: ScopeChange) async throws {
        let snapshot = #"""
        {"bots":[{"id":"writer","threadId":"t1","name":"Writer","title":"","description":"",
        "notifications":false,"color":"blue","unread":false,"modelSelection":{"instanceId":"fixture","model":"fake"},
        "createdAt":1,"activeLeafId":"m1","messages":[{"id":"m1","role":"bot","kind":"text","at":1,"text":"article.md"},
        {"id":"other","role":"bot","kind":"text","at":2,"text":"Other branch"}]}],"groups":[]}
        """#
        DashboardSessionProtocol.resetFixture(then: snapshot)
        let (session, transport, connection) = try makeFixture(snapshot: snapshot)
        defer { DashboardSessionProtocol.finishScoped(499) }
        addTeardownBlock {
            await session.disconnectFixtureAndWait()
            transport.invalidateAndCancel()
        }
        session.connect()
        try await waitUntil("authenticate the file owner") { session.hasActivePairedReadSession }
        let revision = session.clientRevision
        let epoch = session.pairedReadStreamEpoch
        session.allowAI(true, for: revision)
        let target = try XCTUnwrap(NativeFileReviewTarget(botId: "writer", threadId: "t1", messageId: "m1", path: "/workspace/article.md"))
        let file = try XCTUnwrap(NativeFileReviewSnapshot(target: target, data: Data("First line".utf8),
                                                         filename: "article.md", contentType: "text/markdown"))
        let review = try XCTUnwrap(file.stage(start: 0, end: 5, note: "Edit"))
        let source = try XCTUnwrap(session.nativeFileReviewScope(target: target))
        let skills = try XCTUnwrap(session.installedSkillsScope(botId: "writer"))
        let data = try XCTUnwrap(session.nativeDataScope(botID: "writer"))
        let pending = Task {
            switch operation {
            case .comment: return await session.sendNativeFileReview(review, scope: source)
            case .file: return await session.loadNativeFileReview(source) != nil
            case .skills: return await session.loadInstalledSkills(skills) != nil
            case .data: return await session.nativeDataSummary(data) != nil
            }
        }
        defer { pending.cancel() }
        try await waitUntil("hold the scoped request") { DashboardSessionProtocol.scopedRequest.path == operation.rawValue }
        switch change {
        case .deleteBot:
            DashboardSessionProtocol.sendEvent(#"{"kind":"bot.deleted","botId":"writer"}"#)
            try await waitUntil("delete the source bot") { session.state.bot("writer") == nil }
        case .hideAndReturn:
            DashboardSessionProtocol.sendEvent(#"{"kind":"thread","threadId":"t1","activeLeafId":"other"}"#)
            try await waitUntil("hide the reviewed row") { !session.nativeFileReviewIsCurrent(source) }
        case .newGreeting, .replaceClient:
            await session.disconnectFixtureAndWait()
            if change == .replaceClient {
                session.replaceFixtureClient(CompanionClient(connection: connection, token: "replacement", session: transport))
            }
            session.connect()
            try await waitUntil("authenticate the replacement") {
                session.hasActivePairedReadSession && session.pairedReadStreamEpoch > epoch
            }
            XCTAssertEqual(session.clientRevision == revision, change == .newGreeting)
        }
        XCTAssertTrue(session.hasActivePairedReadSession)
        DashboardSessionProtocol.finishScoped(change == .hideAndReturn ? 200 : 401)
        let accepted = await pending.value
        XCTAssertFalse(accepted)
        XCTAssertEqual(session.status, change == .deleteBot ? .unauthorized : .live)
        XCTAssertEqual(session.hasActivePairedReadSession, change != .deleteBot)
        XCTAssertEqual(DashboardSessionProtocol.scopedRequest.count, 1)
        if change == .hideAndReturn {
            XCTAssertTrue(session.state.pendingQueued["t1"]?.isEmpty ?? true)
            DashboardSessionProtocol.sendEvent(#"{"kind":"thread","threadId":"t1","activeLeafId":"m1"}"#)
            try await waitUntil("restore the reviewed row") { session.nativeFileReviewIsCurrent(source) }
            XCTAssertEqual(session.nativeFileReviewAttempts(review, scope: source), 1)
            let retry = Task { await session.sendNativeFileReview(review, scope: source) }
            defer { retry.cancel() }
            try await waitUntil("dispatch the manual retry") { DashboardSessionProtocol.scopedRequest.path == operation.rawValue }
            DashboardSessionProtocol.finishScoped(200)
            let retried = await retry.value
            XCTAssertTrue(retried)
            XCTAssertEqual(DashboardSessionProtocol.scopedRequest.count, 2)
        }
        await session.disconnectFixtureAndWait()
    }

    private func makeFixture(snapshot: String = DashboardSessionProtocol.fleet) throws -> (Session, URLSession, Connection) {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DashboardSessionProtocol.self]
        let transport = URLSession(configuration: config)
        var connection = try XCTUnwrap(Connection.parse("https://apps-fixture.example.test"))
        connection.companionDeviceId = "fixture-device"
        connection = connection.forNewPairing()
        let client = CompanionClient(connection: connection, token: "local-fixture", session: transport)
        let fleet = try JSONDecoder().decode(Fleet.self, from: Data(snapshot.utf8))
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
        defer { DashboardSessionProtocol.finishList(status: 499) }
        var connection = try XCTUnwrap(Connection.parse("https://apps-fixture.example.test"))
        connection.companionDeviceId = "fixture-device"
        connection = connection.forNewPairing()
        let client = CompanionClient(connection: connection, token: "local-fixture", session: transport)
        let fleet = try JSONDecoder().decode(Fleet.self, from: Data(DashboardSessionProtocol.fleet.utf8))
        let session = Session(fixtureClient: client, fleet: fleet, fixtureToken: "local-fixture", streamingSession: transport)
        addTeardownBlock {
            await session.disconnectFixtureAndWait()
            transport.invalidateAndCancel()
        }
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
