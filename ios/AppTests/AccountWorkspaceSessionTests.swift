#if DEBUG && targetEnvironment(simulator)
import Foundation
import XCTest
import CompanionCore
@testable import StartupBot

private final class AccountWorkspaceFixture: URLProtocol {
    static let chief = "11111111-1111-4111-8111-111111111111"
    static let agent = "22222222-2222-4222-8222-222222222222"
    static let group = "33333333-3333-4333-8333-333333333333"
    static let thread = "44444444-4444-4444-8444-444444444444"
    static let rotatedThread = "55555555-5555-4555-8555-555555555555"
    static let createdAgent = "66666666-6666-4666-8666-666666666666"
    struct Capture {
        let method: String
        let path: String
        let body: [String: Any]
        let authorized: Bool
    }
    private static let lock = NSLock()
    private static var calls: [Capture] = []
    private static var oldGateway = false
    private static var legacyGroupContract = false
    private static var deferRoster = false
    private static var deferred: AccountWorkspaceFixture?
    private static var rotate = false
    private static var agentFailures = 0
    private static var groupFailures = 0
    private static var sendFailures = 0
    private static var admitted: [String: Any]?
    private static var busy = false
    private static var admitUnconfirmed = false
    private static var turnField = 0
    private static var handshakeCount = 0
    private static var handshakeLeakedBearer = false
    private static var deferRunningSend = false
    private static var runningOnSuccess = false
    private static var heldSend: AccountWorkspaceFixture?
    private static var holdNextRead = false
    private static var omitTurnState = false
    private static var overrideTurnState: String?
    private static var heldRead: (AccountWorkspaceFixture, [String: Any])?
    static func reset(old: Bool = false, deferredRoster: Bool = false, failOnce: Bool = false, admitOnFailure: Bool = false,
                      delayedRunningFailure: Bool = false, oldGroup: Bool = false) {
        lock.lock(); defer { lock.unlock() }
        calls = []; oldGateway = old; legacyGroupContract = oldGroup; deferRoster = deferredRoster; deferred = nil; rotate = false
        agentFailures = failOnce ? 1 : 0; groupFailures = failOnce ? 1 : 0; sendFailures = failOnce ? 1 : 0; admitted = nil
        busy = false; admitUnconfirmed = admitOnFailure; turnField = 0
        handshakeCount = 0; handshakeLeakedBearer = false
        deferRunningSend = delayedRunningFailure; runningOnSuccess = delayedRunningFailure; heldSend = nil
        holdNextRead = false; heldRead = nil; omitTurnState = false; overrideTurnState = nil
    }
    static func captures() -> [Capture] { lock.lock(); defer { lock.unlock() }; return calls }
    static func rotateThread() { lock.lock(); rotate = true; admitted = nil; busy = false; lock.unlock() }
    static func setTurnField(_ mode: Int) { lock.lock(); turnField = mode; lock.unlock() }
    static func dropAcknowledgedRunningTurn() {
        lock.lock(); busy = false; admitted = nil; runningOnSuccess = false; turnField = 0; omitTurnState = false; overrideTurnState = nil; lock.unlock()
    }
    static func identityChecks() -> (Int, Bool) { lock.lock(); defer { lock.unlock() }; return (handshakeCount, handshakeLeakedBearer) }
    static func holdNextGroupRead() { lock.lock(); holdNextRead = true; lock.unlock() }
    static func exposeIdlePersistedRow(state: String?) {
        lock.lock(); busy = false; overrideTurnState = state; omitTurnState = state == nil; lock.unlock()
    }
    static func exposeBusyPersistedRow(state: String?) {
        lock.lock(); busy = true; overrideTurnState = state; omitTurnState = state == nil; lock.unlock()
    }
    static func releaseDelayedRead() -> Bool {
        lock.lock(); let held = heldRead; heldRead = nil; lock.unlock()
        guard let held else { return false }
        held.0.respond(200, payload: held.1); return true
    }
    static func failRunningSend() -> Bool {
        lock.lock(); let held = heldSend; heldSend = nil; deferRunningSend = false
        busy = false; admitted = nil; lock.unlock()
        guard let held else { return false }
        held.respond(503, payload: ["error":"fixture_retryable_no_charge"]); return true
    }
    static func releaseRoster() -> Bool {
        lock.lock(); let pending = deferred; deferred = nil; deferRoster = false; lock.unlock()
        guard let pending else { return false }
        pending.respond(200, payload: agents()); return true
    }
    private static func bot(_ id: String, _ name: String, chief: Bool = false) -> [String: Any] {
        ["id":id,"threadId":id,"name":name,"title":chief ? "CEO" : "","description":"","notifications":false,
         "color":"cyan","unread":false,"createdAt":1,"chiefOfStaff":chief,
         "modelSelection":["instanceId":"managed-fixture","model":"fixture"]]
    }
    private static func agents() -> [String: Any] {
        var result: [String: Any] = ["contractVersion":1,"bots":[bot(chief,"Ken",chief:true),bot(agent,"Research")],"separateAgentCreation":true,
         "groupConversationSupported":true,"groupResponderModes":["member"],"legacyFleetGroups":false]
        if !legacyGroupContract { result["durableGroupTurnState"] = true }
        return result
    }
    private static func descriptor() -> [String: Any] {
        var result: [String: Any] = ["id":group,"name":"Fixture group","createdAt":1,"memberIds":[chief,agent],"threadId":rotate ? rotatedThread : thread,
         "defaultResponder":["kind":"member","botId":chief],"conversationSupported":true,"responderModes":["member"],"durableGroupTurnState":true,"busy":busy]
        if busy {
            result["busyBotId"] = admitted?["responderId"]
            if turnField == 1 { result["mobileTurnId"] = "77777777-7777-4777-8777-777777777777" }
            else if turnField == 2 { result["mobileTurnId"] = admitted?["sendId"] }
        }
        return result
    }
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        guard let url = request.url, url.host == "account-workspace-fixture.example.invalid" else {
            client?.urlProtocol(self, didFailWithError: URLError(.unsupportedURL)); return
        }
        let method = request.httpMethod ?? "?"
        // The production client first verifies the exact issuer without a
        // bearer. Keep this handshake genuine in the synthetic protocol.
        if method == "GET", url.path == "/.well-known/openmausbot/environment" {
            let leaked = request.value(forHTTPHeaderField: "Authorization") != nil
            Self.lock.lock(); Self.handshakeCount += 1; Self.handshakeLeakedBearer = Self.handshakeLeakedBearer || leaked; Self.lock.unlock()
            respond(leaked ? 401 : 200, payload: leaked ? ["error":"unexpected_auth"] :
                ["environmentId":"startupbot-mobile:https://account-workspace-fixture.example.invalid","label":"Fixture"])
            return
        }
        let raw: Data? = {
            if let body = request.httpBody { return body }
            guard let stream = request.httpBodyStream else { return nil }
            stream.open(); defer { stream.close() }
            var data = Data(); var buffer = [UInt8](repeating: 0, count: 1024)
            while stream.hasBytesAvailable {
                let count = stream.read(&buffer, maxLength: buffer.count)
                if count <= 0 { break }
                data.append(buffer, count: count)
            }
            return data
        }()
        let body = raw.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
        let authorized = request.value(forHTTPHeaderField: "Authorization")?.hasPrefix("Bearer sb_mobile_fixture_") == true
        Self.lock.lock()
        Self.calls.append(.init(method:method,path:url.path,body:body,authorized:authorized))
        guard authorized else { Self.lock.unlock(); respond(401,payload:["error":"signed_out"]); return }
        var status = 200; var payload: [String: Any] = [:]
        switch (method,url.path) {
        case ("GET","/api/account-agents"):
            if Self.oldGateway { status=404; payload=["error":"not_found"] }
            else if Self.deferRoster { Self.deferred = self; Self.lock.unlock(); return }
            else { payload=Self.agents() }
        case ("POST","/api/account-agents"):
            if Self.agentFailures > 0 { Self.agentFailures -= 1;status=500;payload=["error":"fixture_failure"] }
            else { status=201;payload=["bot":Self.bot(Self.createdAgent, body["name"] as? String ?? "") ] }
        case ("POST","/api/bots"):
            status=201;payload=["bot":Self.bot(Self.chief,"Ken",chief:true)]
        case ("GET","/api/account-groups"):
            payload=["contractVersion":1,"groups":[Self.descriptor()],"conversationSupported":true,"responderModes":["member"],"legacyFleetGroups":false,"durableGroupTurnState":true]
        case ("POST","/api/account-groups"):
            if Self.groupFailures > 0 { Self.groupFailures -= 1;status=500;payload=["error":"fixture_failure"] }
            else { status=201;payload=["group":Self.descriptor()] }
        case ("GET","/api/account-groups/\(Self.group)/messages"):
            var rows: [[String: Any]] = []
            if let admitted=Self.admitted, let id=admitted["sendId"] as? String, let text=admitted["text"] as? String {
                var user: [String: Any] = ["id":id,"role":"user","kind":"text","at":1,"text":text]
                if !Self.omitTurnState { user["mobileTurnState"] = Self.overrideTurnState ?? (Self.busy ? "running" : "complete") }
                rows=[user]
                let replyAvailable = !Self.busy && !Self.omitTurnState && (Self.overrideTurnState == nil || Self.overrideTurnState == "complete")
                if replyAvailable { rows.append(["id":id+"-answer","role":"bot","kind":"text","at":1,"text":"Fixture reply",
                        "from":["botId":Self.agent,"name":"Research","color":"cyan"]]) }
            }
            payload=["group":Self.descriptor(),"messages":rows,"hasMore":false]
            if Self.holdNextRead { Self.holdNextRead = false; Self.heldRead = (self,payload); Self.lock.unlock(); return }
        case ("POST","/api/account-groups/\(Self.group)/messages"):
            if Self.deferRunningSend { Self.admitted=body;Self.busy=true;Self.turnField=2;Self.heldSend=self;Self.lock.unlock();return }
            else if Self.admitUnconfirmed { Self.admitted=body;Self.busy=true;status=500;payload=["error":"fixture_lost_response"] }
            else if Self.sendFailures > 0 { Self.sendFailures -= 1;status=500;payload=["error":"fixture_failure"] }
            else {
                Self.admitted=body
                if Self.runningOnSuccess { Self.busy=true;Self.turnField=2 }
                payload=["ok":true,"threadId":body["threadId"] ?? ""]
            }
        case ("POST","/api/account-groups/\(Self.group)/interrupt"):
            if Self.busy && Self.turnField == 2 && body["turnId"] as? String == Self.admitted?["sendId"] as? String && body["threadId"] as? String == Self.thread {
                Self.busy=false;Self.overrideTurnState="stopped";payload=["ok":true]
            } else { status=409;payload=["error":"turn_changed"] }
        default: status=404;payload=["error":"not_found"]
        }
        Self.lock.unlock(); respond(status,payload:payload)
    }
    private func respond(_ status: Int, payload: [String: Any]) {
        let response = HTTPURLResponse(url: request.url!,statusCode:status,httpVersion:"HTTP/1.1",headerFields:["Content-Type":"application/json"])!
        let body = try! JSONSerialization.data(withJSONObject: payload)
        client?.urlProtocol(self,didReceive:response,cacheStoragePolicy:.notAllowed)
        client?.urlProtocol(self,didLoad:body);client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

@MainActor
final class AccountWorkspaceSessionTests: XCTestCase {
    private let origin="https://account-workspace-fixture.example.invalid"
    private func newClient() throws -> (Connection, URLSession, CompanionClient) {
        let cfg=URLSessionConfiguration.ephemeral;cfg.protocolClasses=[AccountWorkspaceFixture.self]
        let transport=URLSession(configuration:cfg)
        var connection=try XCTUnwrap(Connection.parse(origin));connection.id=UUID().uuidString
        connection.serverEnvironmentId="startupbot-mobile:"+origin
        return (connection,transport,CompanionClient(connection:connection,token:"sb_mobile_fixture_synthetic",session:transport))
    }
    func testOldGatewayKeepsLegacyNewThreadAndDoesNotAdvertiseOrWriteNewRoutes() async throws {
        AccountWorkspaceFixture.reset(old:true)
        let (connection,transport,client)=try newClient()
        defer { transport.invalidateAndCancel(); AccountSharingPreference.forget(connection.id) }
        let session=Session(fixtureClient:client,fixtureToken:"sb_mobile_fixture_synthetic")
        let directory=AccountAgentDirectory();let scope=try XCTUnwrap(session.accountWorkspaceScope)
        await directory.refresh(session,scope:scope)
        XCTAssertNil(directory.current(session))
        do { _ = try await directory.createAgent(name:"Research",session,scope:scope);XCTFail("Unsupported mutation") }
        catch { XCTAssertTrue(error is CancellationError) }
        XCTAssertEqual(AccountWorkspaceFixture.captures().map(\.path),["/api/account-agents"])
        let legacy = await session.createBot()
        XCTAssertEqual(legacy?.name,"Ken")
        XCTAssertEqual(AccountWorkspaceFixture.captures().last?.path,"/api/bots")
    }
    func testOnlyExplicitLedgerTerminalStatesAreDurable() throws {
        let id="88888888-8888-4888-8888-888888888888"
        let descriptor: [String: Any] = ["id":AccountWorkspaceFixture.group,"name":"Fixture group","createdAt":1,
            "memberIds":[AccountWorkspaceFixture.chief,AccountWorkspaceFixture.agent],"threadId":AccountWorkspaceFixture.thread,
            "defaultResponder":["kind":"member","botId":AccountWorkspaceFixture.chief],"conversationSupported":true,
            "responderModes":["member"],"durableGroupTurnState":true,"busy":false]
        for state in ["complete","limited","stopped","interrupted","running","stopping","future-state",nil] as [String?] {
            var row: [String: Any] = ["id":id,"role":"user","kind":"text","at":1,"text":"Fixture"]
            row["mobileTurnState"] = state
            let raw = try JSONSerialization.data(withJSONObject:["group":descriptor,"messages":[row],"hasMore":false])
            let page = try JSONDecoder().decode(AccountGroupPage.self,from:raw)
            XCTAssertEqual(page.isTerminalUserTurn(id),state.map { ["complete","limited","stopped","interrupted"].contains($0) } == true)
            XCTAssertFalse(page.isTerminalUserTurn("different"))
        }
    }
    func testOlderAgentContractCannotAdvertiseGroupConversationWithoutDurableStateCapability() async throws {
        AccountWorkspaceFixture.reset(oldGroup:true)
        let (connection,transport,client)=try newClient()
        defer { transport.invalidateAndCancel(); AccountSharingPreference.forget(connection.id) }
        let session=Session(fixtureClient:client,fixtureToken:"sb_mobile_fixture_synthetic")
        let directory=AccountAgentDirectory();let scope=try XCTUnwrap(session.accountWorkspaceScope)
        await directory.refresh(session,scope:scope)
        XCTAssertEqual(directory.current(session)?.agents.separateAgentCreation,true)
        XCTAssertNil(directory.current(session)?.groups)
        XCTAssertEqual(AccountWorkspaceFixture.captures().map(\.path),["/api/account-agents"],"Do not discover or advertise the unsafe older group contract")
    }
    func testScopedCreationAndGroupChatRetryConsentAndThreadRotation() async throws {
        AccountWorkspaceFixture.reset(failOnce:true)
        let (connection,transport,client)=try newClient()
        defer { transport.invalidateAndCancel(); AccountSharingPreference.forget(connection.id) }
        let session=Session(fixtureClient:client,fixtureToken:"sb_mobile_fixture_synthetic")
        let scope=try XCTUnwrap(session.accountWorkspaceScope);let directory=AccountAgentDirectory()
        await directory.refresh(session,scope:scope)
        XCTAssertEqual(directory.current(session)?.agents.separateAgentCreation,true)
        XCTAssertEqual(directory.current(session)?.groups?.groups.first?.id,AccountWorkspaceFixture.group)
        do { _ = try await directory.createAgent(name:"New Research",session,scope:scope);XCTFail("Expected uncertain response") } catch {}
        let agentIntent=try XCTUnwrap(directory.pendingAgent)
        let bot=try await directory.createAgent(name:"New Research",session,scope:scope)
        XCTAssertEqual(bot.id,AccountWorkspaceFixture.createdAgent);XCTAssertNil(directory.pendingAgent)
        let agentWrites=AccountWorkspaceFixture.captures().filter { $0.method=="POST" && $0.path=="/api/account-agents" }
        XCTAssertEqual(agentWrites.count,2)
        XCTAssertTrue(agentWrites.allSatisfy { $0.body["requestId"] as? String == agentIntent.requestID.uuidString.lowercased() })
        let members=[AccountWorkspaceFixture.chief,AccountWorkspaceFixture.agent]
        do { _ = try await directory.createGroup(name:"Fixture group",members:members,responder:members[0],session,scope:scope);XCTFail("Expected uncertain response") } catch {}
        let groupIntent=try XCTUnwrap(directory.pendingGroup)
        let group=try await directory.createGroup(name:"Fixture group",members:members,responder:members[0],session,scope:scope)
        XCTAssertNil(directory.pendingGroup)
        let groupWrites=AccountWorkspaceFixture.captures().filter { $0.method=="POST" && $0.path=="/api/account-groups" }
        XCTAssertEqual(groupWrites.count,2)
        XCTAssertTrue(groupWrites.allSatisfy { $0.body["requestId"] as? String == groupIntent.requestID.uuidString.lowercased() && $0.body["memberIds"] as? [String] == members })
        let chat=directory.conversation(group.id)
        await chat.refresh(session,scope:scope)
        chat.draft="Synthetic test message";chat.responder=members[1]
        let intent=try XCTUnwrap(chat.prepare(session,scope:scope));XCTAssertFalse(session.allowsAI)
        let prior=AccountWorkspaceFixture.captures().count
        await chat.send(intent,session,scope:scope)
        XCTAssertEqual(AccountWorkspaceFixture.captures().count,prior,"A denied AI sharing scope cannot POST")
        session.allowAI(true,for:scope.identity.clientRevision)
        await chat.send(intent,session,scope:scope)
        XCTAssertEqual(chat.pending,intent);XCTAssertEqual(chat.draft,intent.text)
        let retry=try XCTUnwrap(chat.prepare(session,scope:scope));XCTAssertEqual(retry,intent)
        await chat.send(retry,session,scope:scope)
        XCTAssertNil(chat.pending);XCTAssertTrue(chat.draft.isEmpty)
        XCTAssertEqual(chat.messages.last?.from?.botId,members[1])
        XCTAssertEqual(chat.messages.last?.text,"Fixture reply")
        let sends=AccountWorkspaceFixture.captures().filter { $0.method=="POST" && $0.path.hasSuffix("/messages") }
        XCTAssertEqual(sends.count,2)
        XCTAssertTrue(sends.allSatisfy { $0.body["sendId"] as? String == intent.sendID.uuidString.lowercased() &&
            $0.body["threadId"] as? String == group.threadId && $0.body["responderId"] as? String == members[1] &&
            $0.body["text"] as? String == intent.text })
        XCTAssertTrue(AccountWorkspaceFixture.captures().allSatisfy(\.authorized))
        let checks = AccountWorkspaceFixture.identityChecks()
        XCTAssertGreaterThanOrEqual(checks.0, AccountWorkspaceFixture.captures().count)
        XCTAssertFalse(checks.1,"Bearer must not be sent to issuer identity discovery")
        XCTAssertFalse(AccountWorkspaceFixture.captures().contains { $0.path.hasPrefix("/api/threads/") })
        chat.draft="Unsaved local group text"
        chat.invalidatePresentation()
        XCTAssertNil(chat.verifiedScope)
        XCTAssertNil(chat.prepare(session,scope:scope),"A cached thread cannot send before a fresh owner-scoped read")
        await chat.refresh(session,scope:scope)
        XCTAssertEqual(chat.verifiedScope,scope)
        XCTAssertEqual(chat.draft,"Unsaved local group text")
        chat.draft="Must not replay into a rotated history"
        chat.invalidatePresentation()
        AccountWorkspaceFixture.rotateThread();await chat.refresh(session,scope:scope)
        XCTAssertEqual(chat.group?.threadId,AccountWorkspaceFixture.rotatedThread)
        XCTAssertTrue(chat.draft.isEmpty);XCTAssertTrue(chat.messages.isEmpty);XCTAssertTrue(chat.threadChanged)
        let before=AccountWorkspaceFixture.captures().count
        await chat.send(intent,session,scope:scope);await chat.stop(session,scope:scope)
        XCTAssertEqual(AccountWorkspaceFixture.captures().count,before,"Stale intent or unknown turn must not write")
    }
    func testStopRequiresOwnAdmittedTurnAndAuthoritativeMatchingActiveID() async throws {
        AccountWorkspaceFixture.reset(admitOnFailure:true)
        let (connection,transport,client)=try newClient()
        defer { transport.invalidateAndCancel();AccountSharingPreference.forget(connection.id) }
        let session=Session(fixtureClient:client,fixtureToken:"sb_mobile_fixture_synthetic")
        let scope=try XCTUnwrap(session.accountWorkspaceScope);let directory=AccountAgentDirectory()
        await directory.refresh(session,scope:scope)
        let chat=directory.conversation(AccountWorkspaceFixture.group)
        await chat.refresh(session,scope:scope)
        chat.draft="Synthetic admitted turn";chat.responder=AccountWorkspaceFixture.agent
        let intent=try XCTUnwrap(chat.prepare(session,scope:scope))
        session.allowAI(true,for:scope.identity.clientRevision)
        await chat.send(intent,session,scope:scope)
        XCTAssertEqual(chat.pending,intent,"A running history row is not a durable send receipt")
        XCTAssertEqual(chat.draft,intent.text)
        XCTAssertEqual(chat.confirmedOwnTurn,intent)
        XCTAssertTrue(chat.group?.busy == true)
        XCTAssertNil(chat.group?.mobileTurnId)
        await chat.stop(session,scope:scope)
        XCTAssertFalse(AccountWorkspaceFixture.captures().contains { $0.path.hasSuffix("/interrupt") })
        AccountWorkspaceFixture.setTurnField(1);await chat.refresh(session,scope:scope)
        await chat.stop(session,scope:scope)
        XCTAssertFalse(AccountWorkspaceFixture.captures().contains { $0.path.hasSuffix("/interrupt") })
        AccountWorkspaceFixture.setTurnField(2)
        for state in [nil, "future-state", "complete", "limited", "stopped", "interrupted"] as [String?] {
            AccountWorkspaceFixture.exposeBusyPersistedRow(state:state);await chat.refresh(session,scope:scope)
            XCTAssertFalse(chat.canStop(session,scope:scope),"Matching active descriptor alone is insufficient without running/stopping ledger evidence")
            await chat.stop(session,scope:scope)
            XCTAssertFalse(AccountWorkspaceFixture.captures().contains { $0.path.hasSuffix("/interrupt") })
        }
        AccountWorkspaceFixture.exposeBusyPersistedRow(state:"running");await chat.refresh(session,scope:scope)
        XCTAssertTrue(chat.canStop(session,scope:scope))
        AccountWorkspaceFixture.exposeBusyPersistedRow(state:"stopping");await chat.refresh(session,scope:scope)
        XCTAssertTrue(chat.canStop(session,scope:scope))
        chat.invalidatePresentation()
        XCTAssertFalse(chat.canStop(session,scope:scope),"A previous presentation's row cannot authorize Stop")
        await chat.refresh(session,scope:scope)
        XCTAssertTrue(chat.canStop(session,scope:scope))
        await chat.stop(session,scope:scope)
        let stop=try XCTUnwrap(AccountWorkspaceFixture.captures().last(where:{ $0.path.hasSuffix("/interrupt") }))
        XCTAssertEqual(stop.body["turnId"] as? String,intent.sendID.uuidString.lowercased())
        XCTAssertEqual(stop.body["threadId"] as? String,intent.threadID)
        XCTAssertFalse(chat.group?.busy == true)
        XCTAssertNil(chat.confirmedOwnTurn)
        XCTAssertNil(chat.pending,"An authenticated nonbusy row settles the stopped turn")
        XCTAssertTrue(chat.draft.isEmpty)
    }
    func testRunningRowThenRetryableFailureKeepsDraftAndLateIdleReadCannotEraseAcknowledgedTurn() async throws {
        AccountWorkspaceFixture.reset(delayedRunningFailure:true)
        let (connection,transport,client)=try newClient()
        defer { transport.invalidateAndCancel();AccountSharingPreference.forget(connection.id) }
        let session=Session(fixtureClient:client,fixtureToken:"sb_mobile_fixture_synthetic")
        let scope=try XCTUnwrap(session.accountWorkspaceScope);let directory=AccountAgentDirectory()
        await directory.refresh(session,scope:scope)
        let chat=directory.conversation(AccountWorkspaceFixture.group)
        await chat.refresh(session,scope:scope)
        chat.draft="Synthetic request that can be retried";chat.responder=AccountWorkspaceFixture.agent
        let intent=try XCTUnwrap(chat.prepare(session,scope:scope))
        session.allowAI(true,for:scope.identity.clientRevision)
        let running=Task { await chat.send(intent,session,scope:scope) }
        for _ in 0..<100 {
            if AccountWorkspaceFixture.captures().contains(where: { $0.method=="POST" && $0.path.hasSuffix("/messages") }) { break }
            try await Task.sleep(for:.milliseconds(20))
        }
        await chat.refresh(session,scope:scope)
        XCTAssertEqual(chat.confirmedOwnTurn,intent)
        XCTAssertEqual(chat.pending,intent)
        XCTAssertEqual(chat.draft,intent.text)
        XCTAssertTrue(chat.group?.busy == true)
        XCTAssertTrue(AccountWorkspaceFixture.failRunningSend())
        await running.value
        XCTAssertEqual(chat.pending,intent,"A retryable failed running row must not lose its immutable message/id")
        XCTAssertEqual(chat.draft,intent.text)
        XCTAssertTrue(chat.messages.isEmpty)
        XCTAssertNil(chat.confirmedOwnTurn)
        XCTAssertTrue(chat.failedSend)
        let retry=try XCTUnwrap(chat.prepare(session,scope:scope));XCTAssertEqual(retry,intent)
        // A GET captured idle before the retry is deliberately delayed until
        // after the actual POST receipt and fresh active-state verification.
        let readsBefore=AccountWorkspaceFixture.captures().filter { $0.method=="GET" && $0.path.hasSuffix("/messages") }.count
        AccountWorkspaceFixture.holdNextGroupRead()
        let oldRead=Task { await chat.refresh(session,scope:scope) }
        for _ in 0..<100 {
            if AccountWorkspaceFixture.captures().filter({ $0.method=="GET" && $0.path.hasSuffix("/messages") }).count > readsBefore { break }
            try await Task.sleep(for:.milliseconds(20))
        }
        await chat.send(retry,session,scope:scope)
        XCTAssertEqual(chat.pending,intent,"HTTP 200 with an active own turn is not a durable send receipt")
        XCTAssertEqual(chat.draft,intent.text)
        XCTAssertEqual(chat.confirmedOwnTurn,intent)
        XCTAssertEqual(chat.group?.mobileTurnId,intent.sendID.uuidString.lowercased())
        XCTAssertTrue(AccountWorkspaceFixture.releaseDelayedRead());await oldRead.value
        XCTAssertTrue(chat.group?.busy == true,"Late idle response must not overwrite the newer active state")
        XCTAssertEqual(chat.confirmedOwnTurn,intent)
        XCTAssertNil(chat.prepare(session,scope:scope),"Do not retry an acknowledged but still running turn")
        // A restarted gateway can report no live turn while a persisted row
        // is still running. Missing/unknown states also cannot settle it.
        for state in ["running", "stopping", "future-state", nil] as [String?] {
            AccountWorkspaceFixture.exposeIdlePersistedRow(state:state)
            await chat.refresh(session,scope:scope)
            XCTAssertFalse(chat.group?.busy == true)
            XCTAssertEqual(chat.pending,intent,"Only an explicitly terminal ledger row is durable")
            XCTAssertEqual(chat.draft,intent.text)
            XCTAssertTrue(chat.pendingAwaitingLedger)
            XCTAssertFalse(chat.failedSend,"Present unresolved ledger row is waiting, not a failed send")
            XCTAssertNil(chat.prepare(session,scope:scope),"Do not offer Retry while the exact own unresolved row still exists")
            let requests = AccountWorkspaceFixture.captures().count
            await chat.send(intent,session,scope:scope)
            XCTAssertEqual(AccountWorkspaceFixture.captures().count,requests,"Direct model dispatch must enforce the same waiting guard")
        }
        AccountWorkspaceFixture.dropAcknowledgedRunningTurn()
        await chat.refresh(session,scope:scope)
        XCTAssertEqual(chat.pending,intent,"A successful duplicate-running receipt can still disappear without charge")
        XCTAssertEqual(chat.draft,intent.text)
        XCTAssertTrue(chat.failedSend)
        XCTAssertFalse(chat.pendingAwaitingLedger,"A fresh page with the missing own row permits exact-id Retry")
        XCTAssertTrue(chat.messages.isEmpty)
        XCTAssertNil(chat.confirmedOwnTurn)
        let finalRetry=try XCTUnwrap(chat.prepare(session,scope:scope));XCTAssertEqual(finalRetry,intent)
        await chat.send(finalRetry,session,scope:scope)
        XCTAssertNil(chat.pending,"Only durable idle exact history settles the pending group message")
        XCTAssertTrue(chat.draft.isEmpty)
        XCTAssertEqual(chat.messages.last?.text,"Fixture reply")
        let writes=AccountWorkspaceFixture.captures().filter { $0.method=="POST" && $0.path.hasSuffix("/messages") }
        XCTAssertEqual(writes.count,3)
        XCTAssertTrue(writes.allSatisfy { $0.body["sendId"] as? String == intent.sendID.uuidString.lowercased() && $0.body["text"] as? String == intent.text })
    }
    func testSameIDReplacementDiscardsOldCapabilityAndCannotDispatchOldIntent() async throws {
        AccountWorkspaceFixture.reset(deferredRoster:true)
        let (connection,transport,client)=try newClient()
        defer { transport.invalidateAndCancel();AccountSharingPreference.forget(connection.id) }
        let session=Session(fixtureClient:client,fixtureToken:"sb_mobile_fixture_synthetic")
        let directory=AccountAgentDirectory();let old=try XCTUnwrap(session.accountWorkspaceScope)
        let waiting=Task { await directory.refresh(session,scope:old) }
        for _ in 0..<100 {
            if !AccountWorkspaceFixture.captures().isEmpty { break }
            try await Task.sleep(for:.milliseconds(20))
        }
        XCTAssertEqual(AccountWorkspaceFixture.captures().count,1)
        session.replaceFixtureClient(CompanionClient(connection:connection,token:"sb_mobile_fixture_replaced",session:transport),restartRuntime:false,fixtureToken:"sb_mobile_fixture_replaced")
        let fresh=try XCTUnwrap(session.accountWorkspaceScope);XCTAssertNotEqual(old,fresh)
        XCTAssertTrue(AccountWorkspaceFixture.releaseRoster());await waiting.value
        XCTAssertNil(directory.current(session))
        do { _ = try await directory.createAgent(name:"Stale",session,scope:old);XCTFail("Old scope must not POST") } catch {}
        XCTAssertEqual(AccountWorkspaceFixture.captures().count,1)
        await directory.refresh(session,scope:fresh)
        XCTAssertEqual(directory.current(session)?.agents.separateAgentCreation,true)
    }
}
#endif
